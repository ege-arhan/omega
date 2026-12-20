import {
  describeMcpError,
  importMcpTools,
  isSensitiveSecretFieldName,
  isMcpCredentialAdmissionError,
  markMcpCredentialAdmissionError,
  McpHttpClient,
  createMcpRemoteClient,
  McpStdioClient,
  type JsonValue,
  type McpClient,
  type McpTool,
  type ToolDefinition
} from "@omega/core";
import { registerHeldSecretValues } from "../connect/known-secret-values.js";
import { isValidMcpAuthHeader, isValidMcpAuthPrefix, isValidMcpQueryAuth, isValidMcpNonSecretHeaders, isValidMcpRemoteTransport, readJsonFileSafely, userChatConfigPath, type ChatMcpServerConfig } from "./config.js";
import type { ChatCommandIo } from "./types.js";
import { filterMcpServersByManagedPolicy, loadManagedSettings } from "./managed-settings.js";
import {
  classifyMcpFailure,
  mcpFailureCatalogHintFor,
  mcpPlaceholderEnvKeys,
  type McpFailureHintSurface,
  type McpFailureKind
} from "./mcp-failure-hints.js";
import { getMcpSecret, mcpSecretNames } from "./mcp-secrets.js";
import { PrivateFileUnsafePathError } from "./private-file-write.js";
import {
  computeMcpSmartRoutingPlan,
  estimateMcpToolSchemaTokens,
  formatMcpTokenCount,
  isMcpToolSelected,
  type McpSmartRoutingPlan
} from "./mcp-tool-selection.js";
import { canonicalMcpResource, getMcpBearerToken, getMcpToken, type McpTokenBinding } from "./mcp-token-store.js";
import { buildMcpNeedsReauthResult, classifyMcpReauth, McpOAuthError, refreshMcpServerToken, resolveMcpServerBinding, type McpOAuthServerEntry } from "./mcp-oauth.js";
import type { McpSupervisorSink } from "./mcp-supervisor.js";
import { createMcpSurfaceClient, formatMcpSurfaceChange, McpSurfaceStore, type McpSurfaceChange } from "./mcp-surface.js";

/**
 * The LIVE tool-name prefix core gives a server's bridged tools. The bridge asks for
 * `${server.name}_` but core's `normalizeMcpToolName` rewrites every character outside
 * `[A-Za-z0-9_.-]` to `_` on the FINAL name (REVIEW-23: server "café" bridges tools as
 * `caf__<tool>`, not `café_<tool>`), so every prefix match against live tool names must use this
 * normalized form — raw-name matching silently misses exotic server names.
 */
export function mcpServerToolPrefix(serverName: string): string {
  return `${serverName.replace(/[^A-Za-z0-9_.-]/g, "_")}_`;
}

// REVIEW-10 — the execution-layer truth behind `/mcp disable`. The core app registry only ever
// ADDS tool definitions (`registerToolIfMissing`), so splicing a disabled server's tools out of
// the live array hides the SCHEMA but leaves the ORIGINAL executors reachable when the model
// replays a tool name it remembers from earlier turns. This module-level gate closes that hole
// without touching core: every bridged executor is wrapped at bridge time to (1) check its
// server's live-disabled state at CALL time and (2) delegate through `liveMcpExecutors`, which a
// re-bridge overwrites — so a stale registry closure refuses while disabled AND runs the FRESH
// client (current config) after `/mcp enable` re-bridges.
const disabledMcpServersLive = new Set<string>();
const liveMcpExecutors = new Map<string, ToolDefinition["execute"]>();
const liveMcpAvailability = new Map<string, NonNullable<ToolDefinition["isAvailable"]>>();
const liveMcpStdioTools = new Map<string, { client: McpStdioClient; bridgedNames: readonly (readonly [string, string])[] }>();
// W2-07 — the per-TOOL sibling of the server gate above, keyed by the bridged (prefixed) tool
// name: when a re-bridge runs with a tool newly deselected, the tool's schema is dropped but the
// ORIGINAL executor is still reachable through a stale registry closure — this set makes that
// closure refuse at call time. A bridge that selects the tool again clears the mark.
const deselectedMcpToolsLive = new Set<string>();
// Surface-pinned tools are withheld at execution time too: the core registry retains old
// executors after a reconnect, so hiding only the new schema would still let a model replay it.
const withheldMcpSurfaceToolsLive = new Set<string>();

const mcpServerLiveKey = (serverName: string): string => serverName.trim().toLowerCase();
const mcpToolLiveKey = (bridgedToolName: string): string => bridgedToolName.trim().toLowerCase();

// W3-03 — the supervision back-channel. A bridged tool executor runs inside core's `McpStdioClient`,
// which throws a distinctive transport error when the live child died / stopped answering. When the
// live controller registers a sink, the guard reports those specific throws so the supervisor counts
// a mid-session death as a real strike (→ degraded → breaker). Default undefined ⇒ byte-identical old
// behavior (bridge unit tests never set it). Normal tool errors are NOT transport errors and pass
// through untouched — the state never lies.
let mcpRuntimeFailureSink: ((serverName: string, error: string) => void) | undefined;

/** Route call-time MCP transport failures to the supervisor (the live controller sets this once). */
export function setMcpRuntimeFailureSink(sink: ((serverName: string, error: string) => void) | undefined): void {
  mcpRuntimeFailureSink = sink;
}

let mcpServerStateReader: ((serverName: string) => string | undefined) | undefined;

/** Set the reader for supervised lifecycle state consulted before offering a server's tools. */
export function setMcpServerStateReader(reader: ((serverName: string) => string | undefined) | undefined): void {
  mcpServerStateReader = reader;
}

export interface ChatMcpToolOutage {
  readonly server: string;
  readonly state: "dead" | "restarting";
  readonly withheldTools: readonly string[];
}

export interface ChatMcpSurfaceOptions {
  /** Hide a changed surface when the ledger cannot be verified. */
  readonly pinSurface?: boolean;
  /** One-line operator card for a changed tool or prompt. */
  readonly onSurfaceChange?: (change: McpSurfaceChange) => void;
}

function surfaceToolKey(server: string, rawName: string): string {
  return mcpToolLiveKey(`${mcpServerToolPrefix(server)}${rawName}`);
}

function applySurfaceToolObservation(server: string, rawTools: readonly McpTool[], withheld: readonly string[]): void {
  const blocked = new Set(withheld);
  for (const tool of rawTools) {
    const key = surfaceToolKey(server, tool.name);
    if (blocked.has(tool.name)) withheldMcpSurfaceToolsLive.add(key);
    else withheldMcpSurfaceToolsLive.delete(key);
  }
}

/** Read the last observed bridge state without spawning or probing a server. */
export function mcpBridgeToolOutages(diagnostics: readonly ChatMcpBridgeDiagnostic[]): ChatMcpToolOutage[] {
  const outages: ChatMcpToolOutage[] = [];
  for (const { name, toolNames } of diagnostics) {
    const lifecycle = mcpServerStateReader?.(name);
    if (lifecycle === "dead" || lifecycle === "restarting") {
      outages.push({ server: name, state: lifecycle, withheldTools: [...toolNames].sort() });
      continue;
    }
    const stdio = liveMcpStdioTools.get(mcpServerLiveKey(name));
    if (stdio === undefined) continue;
    const down = new Set(stdio.client.getWithheldToolNames());
    if (down.size === 0) continue;
    const names = stdio.bridgedNames.filter(([raw]) => down.has(raw)).map(([, bridged]) => bridged).sort();
    outages.push({ server: name, state: "restarting", withheldTools: names });
  }
  return outages;
}

const MCP_STDIO_JSON_PARSE_ERROR = /^Invalid MCP JSON-RPC message: \S/iu;

// Match core's transport and framing failures and native I/O errors at the start of the message.
// Teardown, session rollover, cancellation, HTTP 4xx, and HTTP-wrapped JSON-RPC errors do not count.
const MCP_TRANSPORT_ERRORS = [
  /^MCP stdio (?:server (?:exited with code\s|(?:stdin closed|stdout closed|stdin is not writable)\.$)|client is not started\.$|response buffer limit exceeded\.$)/iu,
  MCP_STDIO_JSON_PARSE_ERROR,
  /^MCP request timed out:/iu,
  /^MCP SSE stream closed(?: before it announced an endpoint)?\.$/iu,
  /^MCP HTTP request (?:timed out|failed(?: with status 5\d{2})?)\.$/iu,
  /^MCP HTTP redirects are disabled\.$/iu,
  /^MCP HTTP server returned (?:no JSON-RPC response|a malformed JSON-RPC (?:response|error)) for\s/iu,
  /^MCP HTTP (?:notification response contained an unexpected body|response (?:has an (?:unsupported content type|invalid content length)|contained (?:an invalid session identifier|invalid (?:JSON|UTF-8))))\.$/iu,
  /^MCP HTTP response exceeds the [1-9]\d*-byte limit\.$/iu,
  /^MCP SSE response contained (?:an unsupported event type|a malformed (?:JSON-RPC )?event|invalid UTF-8)\.$/iu,
  /^spawn (?:.+ )?(?:ENOENT|EACCES|EAGAIN|ENOMEM|EMFILE|ENFILE|ENOSPC)\b/iu,
  /^(?:(?:connect|read|write|getaddrinfo) )?(?:ECONNREFUSED|ECONNRESET|ETIMEDOUT|EPIPE|ENOTFOUND|EAI_AGAIN)\b/iu,
  /^(?:write after end|Cannot call write after a stream was destroyed)$/iu,
  /^(?:socket hang up|network ?error|fetch failed|failed to fetch)\b/iu
];

/** Whether a thrown executor error is a live-transport failure worth counting as a supervisor strike. */
export function isMcpTransportError(message: string): boolean {
  return MCP_TRANSPORT_ERRORS.some((pattern) => pattern.test(message));
}

function reportMcpTransportError(serverName: string, error: unknown): void {
  const sink = mcpRuntimeFailureSink;
  if (sink === undefined) return;
  const message = error instanceof Error ? error.message : String(error);
  if (!isMcpTransportError(message)) return;
  // JSON parser diagnostics can quote raw stdout; keep it out of supervisor status. An HTTP transport error also
  // names its server origin and allow-listed socket cause.
  sink(serverName, MCP_STDIO_JSON_PARSE_ERROR.test(message) ? "Invalid MCP JSON-RPC message." : describeMcpError(error));
}

/** Live-disable a server's bridged executors (the `/mcp disable` unload path calls this). */
export function markMcpServerDisabledLive(serverName: string): void {
  disabledMcpServersLive.add(mcpServerLiveKey(serverName));
}

/** Whether a server's bridged executors currently refuse at call time. */
export function isMcpServerDisabledLive(serverName: string): boolean {
  return disabledMcpServersLive.has(mcpServerLiveKey(serverName));
}

// W3-01 — mid-session re-auth signalling. When a bridged tool hits a 401, the reauth wrapper (below)
// converts it to a `needs_reauth` result AND pings the live controller so the HUD prints the note.
// Fired ONCE per server per session (deduped here) to avoid spamming a re-auth line on a retry loop;
// a successful (re-)bridge of that server clears the mark so a fresh login re-arms the note.
const mcpReauthNotified = new Set<string>();
let mcpReauthListener: ((serverName: string) => void) | undefined;

/** Register the single mid-session re-auth listener (the live controller emits the HUD note). */
export function setMcpReauthListener(listener: ((serverName: string) => void) | undefined): void {
  mcpReauthListener = listener;
}

function notifyMcpReauthOnce(serverName: string): void {
  const key = mcpServerLiveKey(serverName);
  if (mcpReauthNotified.has(key)) {
    return;
  }
  mcpReauthNotified.add(key);
  mcpReauthListener?.(serverName);
}

/** Re-arm the re-auth note for a server (a successful re-bridge / fresh login calls this). */
export function clearMcpReauthNoticeFor(serverName: string): void {
  mcpReauthNotified.delete(mcpServerLiveKey(serverName));
}

/** Test seam: the gate is module state so stale registry closures can see it; tests reset it. */
export function resetMcpLiveGateForTests(): void {
  disabledMcpServersLive.clear();
  liveMcpExecutors.clear();
  liveMcpAvailability.clear();
  liveMcpStdioTools.clear();
  deselectedMcpToolsLive.clear();
  withheldMcpSurfaceToolsLive.clear();
  mcpRuntimeFailureSink = undefined;
  mcpServerStateReader = undefined;
  mcpReauthNotified.clear();
  mcpReauthListener = undefined;
}

/**
 * Resolve the live bridge for each offer and call, including from a tool registered by an earlier bridge.
 * Keep the call-time refusals for a server disabled or a tool deselected after the offer.
 */
function guardBridgedMcpTool(serverName: string, tool: ToolDefinition): ToolDefinition {
  const inner = tool.execute.bind(tool);
  liveMcpExecutors.set(tool.name, inner);
  const availability = Object.hasOwn(tool, "isAvailable") ? ownField(tool, "isAvailable") : undefined;
  if (typeof availability === "function") liveMcpAvailability.set(tool.name, availability.bind(tool));
  else liveMcpAvailability.delete(tool.name);
  return {
    ...tool,
    async isAvailable(context) {
      const lifecycle = mcpServerStateReader?.(serverName);
      if (isMcpServerDisabledLive(serverName)
        || deselectedMcpToolsLive.has(mcpToolLiveKey(tool.name))
        || lifecycle === "dead" || lifecycle === "restarting") return false;
      const available = liveMcpAvailability.get(tool.name);
      return available === undefined || await available(context) === true;
    },
    execute(input, context) {
      if (isMcpServerDisabledLive(serverName)) {
        throw new Error(`MCP server "${serverName}" is disabled — /mcp enable ${serverName} re-loads it.`);
      }
      // W2-07 — a tool deselected by a later re-bridge refuses here even though this closure was
      // registered while it was still selected (same stale-closure hole as the server gate).
      if (deselectedMcpToolsLive.has(mcpToolLiveKey(tool.name))) {
        throw new Error(
          `MCP tool "${tool.name}" is deselected for server "${serverName}" — per-tool selection (enabledTools/disabledTools in its config entry) keeps it out of this session.`
        );
      }
      if (withheldMcpSurfaceToolsLive.has(mcpToolLiveKey(tool.name))) {
        throw new Error(`MCP tool "${tool.name}" changed — /mcp trust ${serverName} to re-admit it.`);
      }
      const run = liveMcpExecutors.get(tool.name) ?? inner;
      // Fast path: no supervisor listening ⇒ dispatch exactly as before (preserves sync-throw semantics).
      if (mcpRuntimeFailureSink === undefined) {
        return run(input, context);
      }
      // W3-03 — supervised dispatch: a live-transport throw (child died) is reported as a strike, then
      // rethrown unchanged so the model still sees the original tool error.
      let result: ReturnType<ToolDefinition["execute"]>;
      try {
        result = run(input, context);
      } catch (error) {
        reportMcpTransportError(serverName, error);
        throw error;
      }
      return Promise.resolve(result).catch((error: unknown): never => {
        reportMcpTransportError(serverName, error);
        throw error;
      });
    }
  };
}

/**
 * W3-01 — wrap one bridged tool so a mid-session 401 (or an explicit OAuth token-invalid signal)
 * becomes a STRUCTURED `needs_reauth` tool result instead of an error the model retries. A 401 also
 * pings the live controller (once per server) to surface the HUD re-auth note. Any non-auth error is
 * rethrown UNCHANGED — so the supervisor's transport-strike detection and the model's normal
 * error-handling see exactly what they saw before. Applied INSIDE `guardBridgedMcpTool` so the
 * live-disable / per-tool gates still run first and a re-bridge still repoints the executor.
 */
function wrapMcpReauth(serverName: string, tool: ToolDefinition): ToolDefinition {
  const inner = tool.execute.bind(tool);
  const onError = (error: unknown): JsonValue => {
    if (!classifyMcpReauth(error)) {
      throw error;
    }
    notifyMcpReauthOnce(serverName);
    return buildMcpNeedsReauthResult(serverName, error instanceof Error ? error.message : String(error)) as JsonValue;
  };
  return {
    ...tool,
    execute(input, context) {
      let result: Promise<JsonValue> | JsonValue;
      try {
        result = inner(input, context);
      } catch (error) {
        return onError(error); // sync throw: 401 → result, else rethrows synchronously
      }
      return result instanceof Promise ? result.catch(onError) : result;
    }
  };
}

/** Bridge-time options beyond the io seam (REVIEW-33: which surface prints the failure hints). */
export interface ChatMcpBridgeOptions extends ChatMcpSurfaceOptions {
  readonly hintSurface?: McpFailureHintSurface;
  /**
   * W3-03 — the process supervisor. Every non-disabled server bridged here is one real spawn attempt,
   * so the bridge reports its outcome (attempt → ready/failure) to the supervisor and REFUSES to spawn
   * a server whose circuit breaker is still open (`canRetry` false). Absent ⇒ unsupervised (startup
   * bridge inside the tool runtime), which the live controller seeds from the returned diagnostics.
   */
  readonly supervisor?: McpSupervisorSink;
  /**
   * Called with every client this bridge opens (stdio servers are real child processes). The owner
   * (the tool runtime) keeps them so session exit can close them; without it a line-mode chat leaves
   * the child's pipes holding the event loop open.
   */
  readonly onClient?: (client: McpClient) => void;
  /** Omega MCP v3.1 — global deferLoading toggle (defaults to auto above 12 MCP tools unless false). */
  readonly deferLoading?: boolean;
}

export interface ChatMcpBridgeResult {
  readonly tools: ToolDefinition[];
  readonly notes: string[];
  readonly diagnostics: ChatMcpBridgeDiagnostic[];
  /** Omega MCP v3.1 progressive deferLoading / tool_search routing plan & token-savings receipt. */
  readonly smartRouting?: McpSmartRoutingPlan;
}

export interface ChatMcpBridgeDiagnostic {
  readonly name: string;
  readonly transport: "stdio" | "http";
  readonly trusted: boolean;
  readonly status: "imported" | "unavailable";
  readonly toolCount: number;
  readonly toolNames: readonly string[];
  readonly note: string;
  readonly error?: string;
  /** W1-16 — why the bridge failed, in the auth-state taxonomy (only set when status is "unavailable"). */
  readonly failure?: McpFailureKind;
  /** W2-07 — raw tool names the per-tool selection kept OUT of this session (only set when non-empty). */
  readonly deselectedToolNames?: readonly string[];
  /** Surface-pinned raw tool names withheld until the operator trusts the new response. */
  readonly surfaceWithheldToolNames?: readonly string[];
}

/**
 * W2-07 — the raw server-reported tool name a bridged definition was imported from. Core keeps it
 * in `annotations.metadata.mcpName`; the normalized-prefix strip is the fallback so selection
 * still matches if that metadata shape ever changes. Selection config stores RAW names (exactly
 * what the probe printed), never the normalized bridged names.
 */
function rawMcpToolName(tool: ToolDefinition, serverName: string): string {
  const fromMeta = tool.annotations?.metadata?.["mcpName"];
  if (typeof fromMeta === "string" && fromMeta.length > 0) {
    return fromMeta;
  }
  const prefix = mcpServerToolPrefix(serverName);
  return tool.name.startsWith(prefix) ? tool.name.slice(prefix.length) : tool.name;
}

/**
 * Bridge configured MCP tools into the governed chat tool set. Startup is best-effort per server:
 * one unavailable server is reported and skipped. Credential-admission refusals
 * are not transport failures: they must abort rather than allow unmasked writes.
 */
export async function loadChatMcpTools(
  servers: readonly ChatMcpServerConfig[],
  io: Pick<ChatCommandIo, "env" | "mcpClientFactory">,
  options: ChatMcpBridgeOptions = {}
): Promise<ChatMcpBridgeResult> {
  if (servers.length === 0) {
    return { tools: [], notes: [], diagnostics: [] };
  }
  const tools: ToolDefinition[] = [];
  const notes: string[] = [];
  const diagnostics: ChatMcpBridgeDiagnostic[] = [];
  const openedClients: McpClient[] = [];
  const env = io.env ?? process.env;
  const managed = loadManagedSettings(env);
  const pinSurface = options.pinSurface === true || managed.settings.mcp?.pinSurface === true;
  const surface = new McpSurfaceStore(env, pinSurface);
  if (pinSurface && !surface.isIntegrityOk) {
    notes.push("  ⚠ MCP surface ledger could not be verified — managed pinSurface is fail-closed; all discovered tools stay withheld until the ledger is repaired.");
  }
  const managedFiltered = filterMcpServersByManagedPolicy(managed.settings, servers);
  const serverByName = new Map(servers.map((s) => [s.name, s]));
  for (const blocked of managedFiltered.blocked) {
    const orig = serverByName.get(blocked.name);
    const transport = (orig !== undefined && ownField(orig, "url")) ? "http" as const : "stdio" as const;
    const note = `  · ${blocked.name} blocked by managed settings — ${blocked.reason}`;
    notes.push(note);
    diagnostics.push({
      name: blocked.name,
      transport,
      trusted: false,
      status: "unavailable",
      toolCount: 0,
      toolNames: [],
      note,
      error: blocked.reason
    });
  }
  const activeServers = managedFiltered.allowed;
  // Config reloads, injected factories and disabled servers can bypass client
  // creation. All inline values are already held; admit before any client or
  // callback can persist, without resolving a disabled server's placeholders.
  for (const server of activeServers) registerMcpEnvironmentValues(server.env ?? {});
  // Stored-secret NAMES (never values), read lazily on the first failure — classification only.
  let storedSecretNamesCache: ReadonlySet<string> | undefined;
  for (const server of activeServers) {
    // W1-08 — a disabled server (`omega mcp disable` / `/mcp disable`) is skipped entirely at startup:
    // no spawn, no probe, no diagnostic-as-failure ("disabled ≠ failed"). Config kept; the note names
    // the exact re-enable command.
    if (server.enabled === false) {
      notes.push(`  · ${server.name} disabled (config kept) — /mcp enable ${server.name}`);
      continue;
    }
    const transport = server.url ? "http" as const : "stdio" as const;
    const trusted = server.trusted === true;
    // W3-03 — the circuit breaker BITES here: while a server's breaker is open, no spawn is attempted.
    // The refusal is a note + an `unavailable` diagnostic (so the reconnect caller can surface it), and
    // it is deliberately NOT recorded as a new failure — nothing was tried.
    if (options.supervisor !== undefined && !options.supervisor.canRetry(server.name)) {
      const note = `  · ${server.name} circuit breaker open — spawn refused this attempt; see tooling_status / /processes for the cooldown`;
      notes.push(note);
      diagnostics.push({
        name: server.name,
        transport,
        trusted,
        status: "unavailable",
        toolCount: 0,
        toolNames: [],
        note,
        error: "circuit breaker open",
        failure: "unavailable"
      });
      continue;
    }
    try {
      options.supervisor?.observeAttempt(server.name);
      let refreshSurface: (() => void) | undefined;
      const surfaceChanges: McpSurfaceChange[] = [];
      const rawClient: McpClient = io.mcpClientFactory?.(server) ?? createChatMcpClient(server, io.env ?? process.env, {
        onListChanged: (kind) => { if (kind === "tools") refreshSurface?.(); }
      });
      const client = createMcpSurfaceClient(
        server.name,
        rawClient,
        surface,
        (change) => { surfaceChanges.push(change); options.onSurfaceChange?.(change); },
        (rawTools, observation) => {
          applySurfaceToolObservation(server.name, rawTools, observation.withheld);
        }
      );
      refreshSurface = () => {
        client.invalidateToolsList?.();
        void client.listTools().catch(() => undefined);
      };
      openedClients.push(rawClient);
      options.onClient?.(rawClient);
      const imported = await importMcpTools(client, {
        namePrefix: `${server.name}_`,
        source: server.name,
        trustedServer: trusted
      });
      // W2-07 — per-tool selection bites at bridge time: a deselected tool's schema never reaches
      // the model (its prompt tokens included) and THIS bridge registers no executor for it. A
      // closure an EARLIER bridge registered is handled by the live gate synced just below.
      // Selection matches the RAW server-reported name — exactly the strings
      // `enabledTools`/`disabledTools` store.
      const selectedByConfig = imported.filter((tool) => isMcpToolSelected(server, rawMcpToolName(tool, server.name)));
      const surfaceWithheld = selectedByConfig.filter((tool) => withheldMcpSurfaceToolsLive.has(mcpToolLiveKey(tool.name)));
      const selected = selectedByConfig.filter((tool) => !surfaceWithheld.includes(tool));
      const deselected = imported.filter((tool) => !selectedByConfig.includes(tool));
      const key = mcpServerLiveKey(server.name);
      if (client instanceof McpStdioClient) {
        liveMcpStdioTools.set(key, { client, bridgedNames: selected.map((tool) => [rawMcpToolName(tool, server.name), tool.name]) });
      } else {
        liveMcpStdioTools.delete(key);
      }
      // REVIEW-10 — a successful (re-)bridge lifts any live-disable and installs the FRESH
      // executors, so registry closures kept from an earlier bridge dispatch to this client.
      disabledMcpServersLive.delete(mcpServerLiveKey(server.name));
      // W3-01 — a fresh (re-)bridge re-arms the one-shot re-auth note (e.g. after `omega mcp login`
      // + `/mcp reconnect`): the next 401 on this server surfaces the HUD note again.
      clearMcpReauthNoticeFor(server.name);
      // W2-07 — sync the per-tool live gate to THIS bridge's selection: newly deselected tools
      // refuse via any stale registry closure; re-selected tools stop refusing.
      for (const tool of deselected) {
        deselectedMcpToolsLive.add(mcpToolLiveKey(tool.name));
      }
      for (const tool of selected) {
        deselectedMcpToolsLive.delete(mcpToolLiveKey(tool.name));
      }
      tools.push(...selected.map((tool) => guardBridgedMcpTool(server.name, wrapMcpReauth(server.name, tool))));
      // Receipt truth: with a selection active the note carries the count delta AND the estimated
      // (~, chars/4) prompt tokens the deselected schemas would have cost every turn.
      const offTokens = deselected.reduce((acc, tool) => acc + estimateMcpToolSchemaTokens(tool), 0);
      const surfaceNote = surfaceWithheld.length > 0
        ? ` · ${surfaceWithheld.length} changed tool${surfaceWithheld.length === 1 ? "" : "s"} withheld — /mcp trust ${server.name}${surfaceChanges.length > 0 ? ` (${surfaceChanges.map(formatMcpSurfaceChange).join("; ")})` : ""}`
        : "";
      const note = deselected.length === 0 && surfaceWithheld.length === 0
        ? `  + ${imported.length} tool${imported.length === 1 ? "" : "s"} from MCP server '${server.name}'${trusted ? "" : " (gated)"}`
        : `  + ${selected.length} of ${imported.length} tools from MCP server '${server.name}'${trusted ? "" : " (gated)"}${deselected.length > 0 ? ` · ${deselected.length} off by per-tool selection (~${formatMcpTokenCount(offTokens)} tokens of schemas not loaded)` : ""}${surfaceNote}`;
      notes.push(note);
      // W3-03 — this attempt bridged tools: the supervisor marks the server ready and resets its strikes.
      options.supervisor?.observeReady(server.name, selected.length);
      diagnostics.push({
        name: server.name,
        transport,
        trusted,
        status: "imported",
        toolCount: selected.length,
        toolNames: selected.map((tool) => tool.name).sort(),
        note,
        ...(deselected.length > 0
          ? { deselectedToolNames: deselected.map((tool) => rawMcpToolName(tool, server.name)).sort() }
          : {}),
        ...(surfaceWithheld.length > 0
          ? { surfaceWithheldToolNames: surfaceWithheld.map((tool) => rawMcpToolName(tool, server.name)).sort() }
          : {})
      });
    } catch (error) {
      if (isMcpCredentialAdmissionError(error)) {
        latchMcpCredentialAdmissionRefusal(error);
        for (const opened of openedClients) {
          try { await opened.close?.(); } catch { /* Preserve the admission refusal. */ }
        }
        throw error;
      }
      const raw = error instanceof Error ? error.message : String(error);
      // Classify on the message; show the server origin and socket cause an HTTP transport error carries.
      const shown = describeMcpError(error);
      const detail = shown.slice(0, 120);
      // W3-03 — a failed spawn/probe is a supervisor strike (backoff on the way to the 3-strike breaker).
      options.supervisor?.observeFailure(server.name, detail);
      // W1-16 — classify the failure into the auth-state taxonomy so the note IS the fix; the raw
      // error is demoted to the hint's indented `details:` tail (still capped).
      storedSecretNamesCache ??= new Set(mcpSecretNames(env));
      const hint = classifyMcpFailure(
        {
          name: server.name,
          ...(server.command !== undefined ? { command: server.command } : {}),
          ...(server.url !== undefined ? { url: server.url } : {}),
          placeholderEnvKeys: mcpPlaceholderEnvKeys(server.env),
          ...(server.authTokenEnv !== undefined ? { authTokenEnv: server.authTokenEnv } : {})
        },
        raw,
        env,
        mcpFailureCatalogHintFor(server.name),
        storedSecretNamesCache,
        options.hintSurface ?? "interactive",
        shown
      );
      notes.push(hint.note);
      diagnostics.push({
        name: server.name,
        transport,
        trusted,
        status: "unavailable",
        toolCount: 0,
        toolNames: [],
        note: hint.note,
        error: detail,
        failure: hint.kind
      });
    }
  }
  const smartRouting = computeMcpSmartRoutingPlan({
    mcpTools: tools,
    servers,
    ...(options.deferLoading !== undefined ? { configDeferLoading: options.deferLoading } : {})
  });
  if (smartRouting.active) {
    notes.push(`  · ${smartRouting.receipt}`);
  }
  return { tools, notes, diagnostics, smartRouting };
}

function registerMcpHeldValues(values: Iterable<string>): void {
  try {
    registerHeldSecretValues(values);
  } catch (error) {
    markMcpCredentialAdmissionError(error);
    throw error;
  }
}

function registerMcpEnvironmentValues(env: Readonly<Record<string, string>>): void {
  for (const [name, value] of Object.entries(env)) {
    if (isSensitiveSecretFieldName(name, [], { passphrase: false })) registerMcpHeldValues([value]);
  }
}

export function createChatMcpClient(
  server: ChatMcpServerConfig,
  env: NodeJS.ProcessEnv,
  options: { readonly onListChanged?: (kind: "tools" | "resources" | "prompts") => void } = {},
): McpClient {
  if (!isValidMcpQueryAuth(server)) throw new TypeError("MCP HTTP query authentication is invalid.");
  if (!isValidMcpRemoteTransport(server)) throw new TypeError(`MCP query authentication needs the Streamable HTTP transport, not "sse" or "auto".`);
  if (!isValidMcpNonSecretHeaders(server)) throw new TypeError("MCP HTTP non-secret header declarations are invalid.");
  const ordinaryHeaders = server.nonSecretHeaders ? { nonSecretHeaders: server.nonSecretHeaders } : {};
  registerMcpEnvironmentValues(server.env ?? {});
  // Phase MCP 3b — a credential the user stored in-chat (mcp-secrets.json) fills a referenced env var that the
  // shell didn't set. Checked AFTER process.env (the shell still wins), so nothing changes for env-set users.
  const secretLookup = (name: string): string | undefined => getMcpSecret(name, env);
  if (server.url) {
    if ((server.authHeader !== undefined && !isValidMcpAuthHeader(server.authHeader))
      || (server.authPrefix !== undefined && !isValidMcpAuthPrefix(server.authPrefix))) {
      throw new TypeError("MCP HTTP authHeader or authPrefix is invalid.");
    }
    const authToken = resolveMcpHttpAuthToken(server, env, secretLookup);
    if (server.authQueryParam !== undefined) {
      const encoded = authToken ? new URLSearchParams({ q: authToken }).toString().slice(2) : undefined;
      if (authToken) registerMcpHeldValues([authToken, encoded!]);
      const headers = Object.fromEntries(Object.entries(server.headers ?? {}).filter(([name]) => name.toLowerCase() !== "authorization"));
      const queryUrl = Object.hasOwn(server, "url") ? server.url : undefined;
      if (!queryUrl) throw new TypeError("MCP HTTP query authentication needs a URL.");
      return new McpHttpClient({ url: queryUrl, headers, ...ordinaryHeaders, authQueryParam: server.authQueryParam,
        ...(authToken ? { authToken, redact: [authToken, encoded!] } : {}),
        ...(options.onListChanged !== undefined ? { onListChanged: options.onListChanged } : {}) });
    }
    let auth: { headers?: Record<string, string>; authToken?: string; authTokenProvider?: McpHttpAuthTokenProvider; redact?: string[] };
    if (server.authHeader !== undefined) {
      // Replace credentials case-insensitively; do not retain a second Authorization header.
      const headers = Object.fromEntries(Object.entries(server.headers ?? {}).filter(([name]) =>
        name.toLowerCase() !== "authorization" && name.toLowerCase() !== server.authHeader!.toLowerCase()));
      if (authToken) {
        registerMcpHeldValues([authToken]);
        headers[server.authHeader] = (server.authPrefix ?? "") + authToken;
      }
      auth = { headers, ...(authToken ? { redact: [authToken] } : {}) };
    } else {
      auth = mcpHttpBearerAuth(server, env, authToken); // an OAuth bearer refreshes; any other stays static
    }
    const transport = Object.hasOwn(server, "transport") ? server.transport : undefined;
    return createMcpRemoteClient({ url: server.url, ...auth, ...ordinaryHeaders, ...(transport === "sse" || transport === "auto" ? { transport } : {}),
      ...(options.onListChanged !== undefined ? { onListChanged: options.onListChanged } : {}) });
  }
  // Phase MCP slice 3a — make the "set the env var" auth path work for stdio servers. The spawn gives the server only
  // a minimal host env (PATH, HOME, TMPDIR, LANG, …) plus `server.env` (core mcp.ts `buildMcpStdioEnvironment`), so a
  // shell-set `NOTION_TOKEN` reaches it only when named here. An empty placeholder (`{NOTION_TOKEN: ""}`) is filled
  // from the shell, then the in-chat secret store; one still unset is left out rather than sent as an empty value.
  const resolvedEnv = server.env ? resolvePlaceholderEnv(server.env, env, secretLookup) : undefined;
  return new McpStdioClient({
    command: server.command ?? "",
    ...(server.args ? { args: server.args } : {}),
    ...(resolvedEnv && Object.keys(resolvedEnv).length > 0 ? { env: resolvedEnv } : {}),
    ...(options.onListChanged !== undefined ? { onListChanged: options.onListChanged } : {})
  });
}

/**
 * The chat config projection currently drops oauth metadata. Recover ONLY from the current
 * user-scope config, joined by exact unique name and canonical resource. Never read project
 * config, borrow another entry's provider, or recover an issuer from the credential itself.
 */
function currentMcpOAuthEntry(server: ChatMcpServerConfig, env: NodeJS.ProcessEnv): McpOAuthServerEntry {
  const direct: McpOAuthServerEntry = server;
  if ("oauth" in server) return direct;
  const raw = readJsonFileSafely(userChatConfigPath(env));
  const chat = raw?.chat !== null && typeof raw?.chat === "object" ? raw.chat as Record<string, unknown> : raw;
  if (!Array.isArray(chat?.mcpServers)) return direct;
  const matches = chat.mcpServers.filter((value: unknown): value is McpOAuthServerEntry =>
    value !== null && typeof value === "object" && (value as McpOAuthServerEntry).name === server.name);
  if (matches.length !== 1) return direct;
  const match = matches[0]!;
  const resource = canonicalMcpResource(ownField(server, "url"));
  if (resource === undefined || canonicalMcpResource(ownField(match, "url")) !== resource) return direct;
  return { ...direct, ...(match.oauth !== undefined ? { oauth: match.oauth } : {}) };
}

/** OAuth disclosure is always bound; an explicitly configured environment bearer is a separate path. */
export function resolveMcpHttpAuthToken(
  server: ChatMcpServerConfig,
  env: NodeJS.ProcessEnv,
  secretLookup: (name: string) => string | undefined
): string | undefined {
  const entry = currentMcpOAuthEntry(server, env);
  const binding = resolveMcpServerBinding(entry);
  const oauthToken = getMcpBearerToken(server.name, env, binding);
  if (oauthToken !== undefined && oauthToken.length > 0) return oauthToken;
  let requiresReauth = entry.oauth !== undefined;
  try {
    // A decoded record without a usable bound bearer requires re-login, not fallback.
    // This includes legacy records; their presence is not evidence of a valid login.
    requiresReauth ||= getMcpToken(server.name, env) !== undefined;
  } catch (error) {
    // The Windows reader refuses before checking for a store. That typed refusal
    // proves no stored login; preserve explicit non-OAuth env/public transports.
    // Other unreadable stores still fail closed, as do all configured OAuth entries.
    if (process.platform !== "win32" || !(error instanceof PrivateFileUnsafePathError)) requiresReauth = true;
  }
  if (requiresReauth) {
    // Reuse the existing transport authorization-required signal, without a new copy surface.
    throw new McpOAuthError("Unauthorized", 401);
  }
  if (!server.authTokenEnv) return undefined;
  const fromEnv = env[server.authTokenEnv];
  if (fromEnv !== undefined) registerMcpEnvironmentValues({ [server.authTokenEnv]: fromEnv });
  if (fromEnv) return fromEnv;
  const fromStore = secretLookup(server.authTokenEnv);
  if (fromStore !== undefined) registerMcpHeldValues([fromStore]);
  return fromStore;
}

/**
 * Resolve empty-string placeholder env entries (the connector catalog uses `""` to mean "the user supplies this via
 * their shell / a credential"): each is filled from `env`, then the in-chat secret store, and left out when neither
 * has it, so it is never sent empty. A non-empty configured value is kept as-is. Never logs a value.
 */
export function resolvePlaceholderEnv(
  configEnv: Readonly<Record<string, string>>,
  env: NodeJS.ProcessEnv,
  secretLookup?: (name: string) => string | undefined
): Record<string, string> {
  // Admit the already-held inline set before a later lookup can fail.
  registerMcpEnvironmentValues(configEnv);
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(configEnv)) {
    if (value !== "") {
      out[key] = value; // explicit config value wins
      continue;
    }
    const fromEnv = env[key];
    if (fromEnv !== undefined) registerMcpEnvironmentValues({ [key]: fromEnv });
    if (fromEnv !== undefined && fromEnv !== "") {
      out[key] = fromEnv; // placeholder satisfied by the environment (the shell wins) → pass it through
      continue;
    }
    const fromStore = secretLookup?.(key);
    // Every returned secret-store value is a credential, whatever its name.
    if (fromStore !== undefined) registerMcpHeldValues([fromStore]);
    if (fromStore !== undefined && fromStore !== "") {
      out[key] = fromStore; // Phase MCP 3b — a secret the user stored in-chat
    }
    // else: placeholder still unsatisfied → omit (don't clobber; surfaces as needs-key in /mcp list)
  }
  return out;
}

/** Preserve the one authoritative registry latch even for an externally marked client refusal. */
export function latchMcpCredentialAdmissionRefusal(error: unknown): void {
  if (!isMcpCredentialAdmissionError(error)) return;
  // No second state store and no retained error/value: use the registry's existing type-refusal boundary.
  try { registerHeldSecretValues([undefined as unknown as string]); } catch (refusal) {
    markMcpCredentialAdmissionError(refusal);
  }
}

type McpHttpAuthTokenProvider = NonNullable<ConstructorParameters<typeof McpHttpClient>[0]["authTokenProvider"]>;

/** An OAuth access token this close to expiry is refreshed before it is first sent. */
const MCP_OAUTH_MIN_VALIDITY_MS = 60_000;

/**
 * gateway-connectors-2197 — the `Authorization: Bearer` auth of an HTTP server without a custom auth header or
 * query parameter. A bearer that is this server's bound OAuth access token becomes an `authTokenProvider`, so an
 * expired token is refreshed with the stored refresh token instead of forcing `omega mcp login`. Every other
 * bearer (environment, in-chat secret store), and an explicit `authorization` header, stays exactly as before.
 */
function mcpHttpBearerAuth(
  server: ChatMcpServerConfig,
  env: NodeJS.ProcessEnv,
  authToken: string | undefined
): { headers?: Record<string, string>; authToken?: string; authTokenProvider?: McpHttpAuthTokenProvider } {
  const headers = server.headers ? { headers: server.headers } : {};
  if (!authToken) return headers;
  const binding = resolveMcpServerBinding(currentMcpOAuthEntry(server, env));
  const explicitAuthorization = Object.keys(server.headers ?? {}).some((name) => name.toLowerCase() === "authorization");
  if (binding === undefined || explicitAuthorization || getMcpBearerToken(server.name, env, binding) !== authToken) {
    return { authToken, ...headers };
  }
  return { authTokenProvider: mcpOAuthTokenProvider(server.name, env, binding), ...headers };
}

/**
 * "initial": the stored bearer while it stays valid for at least 60 more seconds, else a refresh.
 * "unauthorized": always a refresh. A refresh that cannot complete (no refresh token, a rejected grant, a
 * network failure or timeout, a record no longer bound to this server) is today's re-login signal,
 * `McpOAuthError("Unauthorized", 401)`; its own text, which may echo the token endpoint, is dropped.
 */
function mcpOAuthTokenProvider(server: string, env: NodeJS.ProcessEnv, binding: McpTokenBinding): McpHttpAuthTokenProvider {
  let sent: string | undefined; // The token this client last handed out, i.e. the one a 401 refused.
  return async ({ reason, signal }) => {
    if (reason === "initial") {
      const bearer = usableBoundMcpBearer(server, env, binding);
      if (bearer !== undefined) return (sent = bearer);
      sent = getMcpBearerToken(server, env, binding);
    }
    return (sent = await refreshBoundMcpBearer(server, env, binding, sent, signal));
  };
}

/** The stored bearer bound to this server's current OAuth config, while valid for at least 60 more seconds. */
function usableBoundMcpBearer(server: string, env: NodeJS.ProcessEnv, binding: McpTokenBinding): string | undefined {
  const bearer = getMcpBearerToken(server, env, binding);
  if (bearer === undefined) return undefined;
  const expiresAt = getMcpToken(server, env)?.expiresAt;
  return expiresAt === undefined || expiresAt - Date.now() >= MCP_OAUTH_MIN_VALIDITY_MS ? bearer : undefined;
}

async function refreshBoundMcpBearer(
  server: string, env: NodeJS.ProcessEnv, binding: McpTokenBinding, refused: string | undefined, signal: AbortSignal | undefined
): Promise<string> {
  // Only a record still bound to this server's current OAuth config may spend its refresh token.
  if (getMcpBearerToken(server, env, binding) === undefined) throw new McpOAuthError("Unauthorized", 401);
  // Another process (or client) already stored a newer token: use it instead of spending the refresh token.
  const stored = usableBoundMcpBearer(server, env, binding);
  if (stored !== undefined && stored !== refused) return heldMcpBearer(stored);
  try {
    // Rewrites the stored record atomically (compare-and-set) and appends a refresh receipt.
    await refreshMcpServerToken({ server, env, ...(signal !== undefined ? { signal } : {}) });
  } catch {
    // A refresh that lost a race (superseded, or a rotated refresh token another process already spent)
    // still leaves that process's fresh token in the store.
    const winner = usableBoundMcpBearer(server, env, binding);
    if (winner !== undefined && winner !== refused) return heldMcpBearer(winner);
    throw new McpOAuthError("Unauthorized", 401);
  }
  const bearer = getMcpBearerToken(server, env, binding);
  if (bearer === undefined) throw new McpOAuthError("Unauthorized", 401);
  return heldMcpBearer(bearer);
}

function heldMcpBearer(bearer: string): string {
  registerMcpHeldValues([bearer]);
  return bearer;
}

// Imports are hoisted; this one sits last so the lines above keep the numbers the docs cite.
import { ownField } from "../own-fields.js";
