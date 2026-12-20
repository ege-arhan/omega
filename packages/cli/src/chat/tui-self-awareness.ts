import { loadWorkspaceLifecycleHooks } from "./lifecycle-hooks.js";
import { ownField } from "../own-fields.js";
import { DESIGNER_THEME_IDS } from "./tui/themes.js";
import { SKILL_FILE_ROOTS, skillFileRootLabel } from "./skill-files.js";

/** Live status of one configured or connected MCP server for TUI self-awareness. */
export interface OmegaTuiSelfAwarenessMcpServer {
  readonly name: string;
  readonly status: "connected" | "unavailable";
  readonly toolCount?: number;
}

/** Live status of declarative workspace lifecycle hooks (`.omega/hooks.json`). */
export interface OmegaTuiSelfAwarenessHooks {
  readonly status: "active" | "untrusted" | "none" | "invalid";
  readonly totalHooks: number;
  readonly events: readonly string[];
  /** Count of validation errors for entries the loader skipped while the valid hooks stay active. */
  readonly invalidEntries?: number;
}

/**
 * Dynamic, live session facts used to render the `# Omega TUI Self-Awareness` system-prompt section.
 * Every field must be derived from real runtime state (registered commands, mounted/deferred tools,
 * active model, workspace path, permission posture, live MCP servers, loaded skills/hooks, memory,
 * sandbox, browser) — never hardcoded claims about absent features.
 */
export interface OmegaTuiSelfAwarenessInput {
  readonly surface: "tui" | "cli";
  /** Exact registered slash command tokens in this session (e.g. TUI native + registry palette). */
  readonly registeredSlashCommands: readonly string[];
  /** Tools currently visible/mounted in the model's active tool list. */
  readonly activeTools?: readonly string[];
  /** Registered tools withheld from the core surface until loaded on demand via `tool_search`. */
  readonly deferredTools?: readonly string[];
  readonly model?: string;
  readonly workspacePath?: string;
  readonly permissionMode?: string;
  readonly mcpServers?: readonly OmegaTuiSelfAwarenessMcpServer[];
  readonly mcpToolCount?: number;
  /** Omega MCP v3.1 progressive deferLoading / tool_search smart routing posture. */
  readonly mcpSmartRouting?: {
    readonly active: boolean;
    readonly deferredCount: number;
    readonly totalMcpTools: number;
    readonly savedTokens: number;
    readonly savingsPct: number;
  };
  readonly loadedSkills?: readonly string[];
  readonly forgedTools?: readonly string[];
  readonly hooks?: OmegaTuiSelfAwarenessHooks;
  readonly memory?: {
    readonly enabled: boolean;
    readonly learningEnabled: boolean;
    readonly scopes?: readonly string[];
  };
  /** Live Living Memory auto-recall/auto-capture & 4-phase Dreaming telemetry. */
  readonly livingMemory?: {
    readonly enabled: boolean;
    readonly autoRecall?: boolean;
    readonly autoCapture?: boolean;
    readonly recallCount: number;
    readonly episodesCaptured: number;
    readonly episodesSinceLastDream?: number;
    readonly dreamCount: number;
    readonly dreamReady?: boolean;
  };
  /** Live OMEGA-VERIFY-TREE / Diff-Budget & Monotone Rollback posture. */
  readonly verifyTree?: {
    readonly mode: "off" | "fast" | "deep";
    readonly lastVerdict?: string;
    readonly totalRuns?: number;
    readonly totalRollbacks?: number;
  };
  /** Live TrajectDB closed-loop recording & pre-turn trajectory recall posture. */
  readonly trajectDb?: {
    readonly connected: boolean;
    readonly url?: string;
    readonly storePath?: string;
    readonly totalTrajectories: number;
    readonly recallEnabled: boolean;
  };
  readonly instructionFiles?: {
    readonly loaded: readonly string[];
    readonly withheldCount?: number;
  };
  readonly sandbox?: {
    readonly mode: string;
    readonly isolated?: boolean;
  };
  readonly browser?: {
    readonly available: boolean;
    readonly mountedNow?: boolean;
    readonly autonomy?: "auto" | "approve";
  };
  /** Whether the `omega deploy` CLI subcommand exists outside interactive TUI slash commands. */
  readonly deployCliAvailable?: boolean;
}

export interface RenderOmegaTuiSelfAwarenessOptions {
  /**
   * `compact` stays concise (~500-600 chars) so default coding turns stay within the core surface
   * request budget; `detailed` expands all six capability pillars with full live command lists and
   * mounted/on-demand/unconfigured inventories for capability inquiries and full-surface turns.
   */
  readonly detail?: "compact" | "detailed";
}

const CODING_COMMANDS = ["/diff", "/undo", "/redo", "/rewind", "/fork", "/verify", "/add", "/run", "/test", "/lint", "/git"] as const;
const MEMORY_AND_PLAN_COMMANDS = [
  "/memory",
  "/remember",
  "/recall",
  "/forget",
  "/dream",
  "/evolve",
  "/trajectdb",
  "/traces",
  "/skills",
  "/hooks",
  "/instructions",
  "/init",
  "/plan",
  "/compact",
] as const;
const TEAM_AND_AGENT_COMMANDS = ["/agents", "/society", "/society-mode", "/talk", "/tasks", "/background", "/workflow"] as const;
const INTEGRATION_COMMANDS = ["/mcp", "/connect", "/tools", "/browser", "/sandbox", "/permissions", "/eval", "/schedule"] as const;
const CONTROL_COMMANDS = [
  "/help",
  "/model",
  "/mode",
  "/status",
  "/doctor",
  "/trust",
  "/sessions",
  "/resume",
  "/new",
  "/clear",
  "/cost",
  "/why",
  "/overview",
  "/keys",
  "/keymap",
  "/theme",
  "/vim",
  "/stop",
  "/exit",
] as const;

const COMPACT_CODING_COMMANDS = ["/diff", "/undo", "/rewind", "/fork"] as const;
const COMPACT_PLAN_COMMANDS = ["/plan", "/compact"] as const;
const COMPACT_TEAM_COMMANDS = ["/agents", "/society", "/tasks"] as const;
const COMPACT_CONTROL_COMMANDS = ["/help", "/model", "/theme", "/mode", "/status", "/doctor", "/trust"] as const;

const CORE_CODING_TOOL_NAMES = new Set([
  "file_read",
  "file_write",
  "edit_file",
  "file_list",
  "find_files",
  "grep",
  "file_search",
  "file_delete",
  "file_move",
  "shell",
  "terminal_exec",
]);

const TEAM_TOOL_NAMES = [
  "start_background_task",
  "delegate_to_society",
  "run_task_tree",
  "dispatch_task_tree",
] as const;

/**
 * Detect user prompts asking what Omega TUI can do, what the user and Omega can do together, or
 * how to use Omega TUI's slash commands, memory, subagents/teams, MCP, hooks, skills, or sandboxes.
 * Returns false for ordinary coding requests that merely mention code identifiers like "browser" or
 * "subagent".
 */
const CAPABILITY_INQUIRY_PATTERNS: readonly RegExp[] = [
  /\bwhat\s+(?:can|could)\s+(?:you|we|omega)\s+do\b/iu,
  /\bwhat\s+(?:can|could)\s+we\s+(?:build|work\s+on|accomplish)\s+together\b/iu,
  /\bwhat\s+(?:are\s+)?(?:all\s+(?:of\s+)?)?(?:your|omega(?:'s)?|the\s+tui(?:'s)?)\s+(?:(?:live|current|active|available|enabled|loaded|mounted|built-?in|core|full)\s+){0,3}(?:capabilities|features|powers|abilities|subsystems?)\b/iu,
  /\bwhat\s+(?:live|active|enabled|available|current)\s+(?:capabilities|subsystems?|features)\b/iu,
  /\bhow\s+can\s+(?:you|omega)\s+help\b/iu,
  /\bwhat\s+(?:slash\s+)?commands?\b[^\n?]{0,60}(?:do\s+you\s+have|are\s+(?:available|supported|registered)|can\s+i\s+(?:use|run)|exist)/iu,
  /\b(?:list|show)\s+(?:all\s+|your\s+|available\s+|active\s+|live\s+|current\s+){0,3}(?:slash\s+commands?|capabilities|shortcuts|keybindings|tools|themes?|subsystems?)\b/iu,
  /\bwhat\s+tools?\s+(?:do\s+you\s+have|are\s+(?:available|mounted|loaded|enabled))\b/iu,
  /\bhow\s+(?:do\s+i|to|can\s+i)\s+use\s+(?:slash\s+commands?|\/[a-z][a-z0-9-]*|memory|dream(?:ing)?|trajectdb|traces|verify(?:-?tree)?|skills?|hooks?|sub-?agents?|teams?|society|mcp|sandbox(?:es)?|browser|rewind|fork|plan|compact|shortcuts?|keybindings?|themes?)\b/iu,
  /\b(?:tell|explain)\s+(?:me\s+)?(?:about\s+)?(?:your|omega(?:'s)?)\s+(?:slash\s+commands?|capabilities|tools|features|memory|dream(?:ing)?|trajectdb|traces|verify(?:-?tree)?|sub-?agents?|mcp|hooks?|skills?|sandbox(?:es)?|themes?|models?)\b/iu,
  /\b(?:how\s+(?:do\s+i|to|can\s+i)\s+(?:switch|change|set)|which|what)\b[^\n?]{0,60}\b(?:color\s+)?themes?\b/iu,
  /\bthemes?\b[^\n?]{0,40}\b(?:exist|available|supported)\b/iu,
  /\b(?:which|what)\s+model\s+(?:are\s+you|am\s+i|is\s+(?:this|active|running))\b/iu,
  /\b(?:command|how)\b[^\n?]{0,60}\b(?:switch|change)\s+models?\b/iu,
  /\b(?:how\s+(?:do\s+i|to|can\s+i)|command\s+to)\b[^\n?]{0,60}\b(?:update|upgrade|roll\s*back)\b/iu,
  /\b(?:can\s+you|are\s+you\s+able\s+to|do\s+you\s+support)\b[^\n?]{0,120}\b(?:browse|web|desktop|computer|sub-?agents?|teams?|society|mcp|skills?|hooks?|memory|dream(?:ing)?|trajectdb|traces|verify(?:-?tree)?|rollback|tool\s+routing|themes?|models?|sandbox)\b/iu,
];

export function isTuiCapabilityInquiry(text: string): boolean {
  const trimmed = text.trim();
  if (trimmed.length === 0 || trimmed.length > 500) return false;
  return CAPABILITY_INQUIRY_PATTERNS.some((pattern) => pattern.test(trimmed));
}

/** Inspect `.omega/hooks.json` truthfully via the real trust-gated workspace hook loader. */
export function inspectTuiSelfAwarenessHooks(
  workspaceRoot: string,
  env?: NodeJS.ProcessEnv,
): OmegaTuiSelfAwarenessHooks {
  const loaded = loadWorkspaceLifecycleHooks({ workspaceRoot, ...(env !== undefined ? { env } : {}) });
  if (loaded.skipped === "untrusted_workspace") {
    return { status: "untrusted", totalHooks: 0, events: [] };
  }
  if (loaded.skipped === "not_configured") {
    return { status: "none", totalHooks: 0, events: [] };
  }
  if (!loaded.ok && loaded.partial !== true) {
    return { status: "invalid", totalHooks: 0, events: [] };
  }
  if (loaded.totalHooks === 0 || loaded.hooksByEvent === undefined) {
    return { status: "none", totalHooks: 0, events: [] };
  }
  const events = [...loaded.hooksByEvent.entries()]
    .filter(([, hooks]) => hooks.length > 0)
    .map(([event]) => event);
  return {
    status: "active",
    totalHooks: loaded.totalHooks,
    events,
    ...(loaded.partial === true ? { invalidEntries: loaded.errors?.length ?? 0 } : {}),
  };
}

function normalizeSlashSet(commands: readonly string[]): ReadonlySet<string> {
  const out = new Set<string>();
  for (const raw of commands) {
    const token = raw.trim().toLowerCase();
    if (token.startsWith("/") && token.length > 1) {
      out.add(token);
    }
  }
  return out;
}

function intersectCommands(
  registered: ReadonlySet<string>,
  candidates: readonly string[],
): string[] {
  return candidates.filter((token) => registered.has(token));
}

function userExtensionCommands(registered: ReadonlySet<string>): string[] {
  return [...registered].filter((token) => token.startsWith("/user:")).sort();
}

function formatBoundedList(items: readonly string[], limit: number): string {
  if (items.length <= limit) return items.join(", ");
  return `${items.slice(0, limit).join(", ")} (+${items.length - limit} more)`;
}

function teamToolPosture(
  activeSet: ReadonlySet<string>,
  deferredSet: ReadonlySet<string>,
): { readonly status: "mounted" | "on-demand" | "unavailable"; readonly names: readonly string[] } {
  const mounted = TEAM_TOOL_NAMES.filter((name) => activeSet.has(name));
  if (mounted.length > 0) return { status: "mounted", names: mounted };
  const deferred = TEAM_TOOL_NAMES.filter((name) => deferredSet.has(name));
  if (deferred.length > 0) return { status: "on-demand", names: deferred };
  return { status: "unavailable", names: [] };
}

function formatMcpCompact(input: OmegaTuiSelfAwarenessInput, hasMcpCmd: boolean): string {
  const servers = input.mcpServers ?? [];
  const connected = servers.filter((s) => s.status === "connected");
  const cmdHint = hasMcpCmd ? "(/mcp)" : "";
  const routingHint = input.mcpSmartRouting?.active === true
    ? `[smart-routing:${input.mcpSmartRouting.deferredCount}/${input.mcpSmartRouting.totalMcpTools},-${input.mcpSmartRouting.savingsPct}%]`
    : "";
  if (connected.length > 0) {
    const names = formatBoundedList(connected.map((s) => s.name), 3);
    const count = input.mcpToolCount ?? connected.reduce((sum, s) => sum + (s.toolCount ?? 0), 0);
    return count > 0 ? `MCP=${names}[${count} tools]${routingHint}${cmdHint}` : `MCP=${names}${routingHint}${cmdHint}`;
  }
  if (servers.length > 0) {
    return `MCP=0/${servers.length} connected${cmdHint}`;
  }
  return `MCP=none${cmdHint}`;
}

function formatMcpDetailed(input: OmegaTuiSelfAwarenessInput, registered: ReadonlySet<string>): string {
  const servers = input.mcpServers ?? [];
  const connected = servers.filter((s) => s.status === "connected");
  const unavailable = servers.filter((s) => s.status === "unavailable");
  const cmds = intersectCommands(registered, ["/mcp", "/connect", "/tools"]);
  const cmdSuffix = cmds.length > 0 ? ` (${cmds.join(", ")})` : "";
  if (connected.length === 0 && unavailable.length === 0) {
    const srSuffix = input.mcpSmartRouting !== undefined
      ? `; smart progressive routing (deferLoading via \`tool_search\`): inactive`
      : "";
    return `none connected${srSuffix}${cmdSuffix}`;
  }
  const parts: string[] = [];
  if (connected.length > 0) {
    const desc = connected
      .slice(0, 6)
      .map((s) => (s.toolCount !== undefined ? `${s.name} (${s.toolCount} tools)` : s.name))
      .join(", ");
    const more = connected.length > 6 ? ` (+${connected.length - 6} more)` : "";
    parts.push(`connected: ${desc}${more}`);
  } else {
    parts.push("0 connected");
  }
  if (unavailable.length > 0) {
    parts.push(`unavailable: ${formatBoundedList(unavailable.map((s) => s.name), 4)}`);
  }
  if (input.mcpSmartRouting !== undefined) {
    if (input.mcpSmartRouting.active) {
      parts.push(
        `smart progressive routing (deferLoading via \`tool_search\`): active (${input.mcpSmartRouting.deferredCount}/${input.mcpSmartRouting.totalMcpTools} deferred, ~${input.mcpSmartRouting.savedTokens} tokens saved, -${input.mcpSmartRouting.savingsPct}%)`
      );
    } else {
      parts.push(
        `smart progressive routing (deferLoading via \`tool_search\`): inactive (${input.mcpSmartRouting.totalMcpTools} MCP tool(s) eager)`
      );
    }
  }
  return `${parts.join("; ")}${cmdSuffix}`;
}

function formatVerifyTreeCompact(verifyTree: OmegaTuiSelfAwarenessInput["verifyTree"]): string | undefined {
  if (verifyTree === undefined) return undefined;
  return `verify=${verifyTree.mode}${verifyTree.lastVerdict !== undefined ? `(${verifyTree.lastVerdict})` : ""}`;
}

function formatVerifyTreeDetailed(
  verifyTree: OmegaTuiSelfAwarenessInput["verifyTree"],
  registered: ReadonlySet<string>
): string | undefined {
  if (verifyTree === undefined) return undefined;
  const cmds = intersectCommands(registered, ["/verify", "/rewind"]);
  const cmdHint = cmds.length > 0 ? ` (${cmds.join(", ")})` : "";
  const modeDetail = verifyTree.mode === "deep"
    ? "deep — C0 checkpoint + Independent Acceptance Check + Monotone Checkpoint Ascent with automatic rollback on regression"
    : verifyTree.mode === "fast"
      ? "fast — Diff-Budget & Lockfile Hygiene Guard + Security-Refusal Short-Circuit"
      : "off — post-turn automatic verification disabled";
  const statsParts: string[] = [];
  if (verifyTree.lastVerdict !== undefined) statsParts.push(`last=${verifyTree.lastVerdict}`);
  if (verifyTree.totalRollbacks !== undefined && verifyTree.totalRollbacks > 0) {
    statsParts.push(`${verifyTree.totalRollbacks} regression rollback(s)`);
  }
  const stats = statsParts.length > 0 ? `; ${statsParts.join(", ")}` : "";
  return `Verify-Tree=${modeDetail}${stats}${cmdHint}`;
}

function formatTrajectDbCompact(
  trajectDb: OmegaTuiSelfAwarenessInput["trajectDb"],
  hasTrajectCmd: boolean
): string | undefined {
  if (trajectDb === undefined) return undefined;
  const trajectUrl = ownField(trajectDb, "url");
  const target = trajectDb.connected && trajectUrl !== undefined ? trajectUrl : "local";
  const recall = trajectDb.recallEnabled ? "on" : "off";
  return `trajectdb=${target}[${trajectDb.totalTrajectories};recall=${recall}]${hasTrajectCmd ? "(/trajectdb)" : ""}`;
}

function formatTrajectDbDetailed(
  trajectDb: OmegaTuiSelfAwarenessInput["trajectDb"],
  registered: ReadonlySet<string>
): string | undefined {
  if (trajectDb === undefined) return undefined;
  const cmds = intersectCommands(registered, ["/trajectdb", "/traces"]);
  const cmdHint = cmds.length > 0 ? ` (${cmds.join(", ")})` : "";
  const trajectUrl = ownField(trajectDb, "url");
  const backend = trajectDb.connected && trajectUrl !== undefined
    ? `connected to Rust TrajectDB at \`${trajectUrl}\``
    : `local JSONL fallback (\`${trajectDb.storePath ?? "~/.omega/trajectories/trajectories.jsonl"}\`)`;
  const recall = trajectDb.recallEnabled ? "pre-turn trajectory recall=on" : "pre-turn trajectory recall=off";
  return `${backend}; ${trajectDb.totalTrajectories} stored trajector${trajectDb.totalTrajectories === 1 ? "y" : "ies"}; ${recall}${cmdHint}`;
}

function formatHooksCompact(hooks: OmegaTuiSelfAwarenessHooks | undefined): string {
  if (hooks === undefined || hooks.status === "none") return "hooks=none";
  if (hooks.status === "untrusted") return "hooks=untrusted";
  if (hooks.status === "invalid") return "hooks=invalid";
  const skipped = hooks.invalidEntries !== undefined && hooks.invalidEntries > 0 ? `+${hooks.invalidEntries}invalid` : "";
  return `hooks=${hooks.totalHooks}(${hooks.events.join("/")})${skipped}`;
}

function formatHooksDetailed(hooks: OmegaTuiSelfAwarenessHooks | undefined, hasHooksCmd: boolean): string {
  const cmdHint = hasHooksCmd ? " (`/hooks`)" : "";
  if (hooks === undefined || hooks.status === "none") {
    return `none configured in \`.omega/hooks.json\`${cmdHint}`;
  }
  if (hooks.status === "untrusted") {
    return `withheld until workspace is trusted (\`/trust\`, \`.omega/hooks.json\`)${cmdHint}`;
  }
  if (hooks.status === "invalid") {
    return `invalid config in \`.omega/hooks.json\`${cmdHint}`;
  }
  const skipped = hooks.invalidEntries !== undefined && hooks.invalidEntries > 0
    ? `; ${hooks.invalidEntries} validation error${hooks.invalidEntries === 1 ? "" : "s"}, those entries skipped`
    : "";
  return `${hooks.totalHooks} active (${hooks.events.join(", ")}) from \`.omega/hooks.json\`${skipped}${cmdHint}`;
}

function formatSkillsCompact(input: OmegaTuiSelfAwarenessInput): string {
  const skills = input.loadedSkills ?? [];
  const forged = input.forgedTools ?? [];
  if (skills.length === 0 && forged.length === 0) return "skills=0";
  const parts: string[] = [];
  if (skills.length > 0) parts.push(`skills=${formatBoundedList(skills, 3)}`);
  if (forged.length > 0) parts.push(`forged=${forged.length}`);
  return parts.join(",");
}

function formatSkillsDetailed(input: OmegaTuiSelfAwarenessInput, hasSkillsCmd: boolean): string {
  const skills = input.loadedSkills ?? [];
  const forged = input.forgedTools ?? [];
  const cmdHint = hasSkillsCmd ? " (`/skills`)" : "";
  const parts: string[] = [];
  if (skills.length > 0) {
    parts.push(`${skills.length} loaded (${formatBoundedList(skills, 6)})`);
  } else {
    parts.push("0 loaded");
  }
  if (forged.length > 0) {
    parts.push(`${forged.length} forged tool${forged.length === 1 ? "" : "s"} (${formatBoundedList(forged, 4)})`);
  }
  return `${parts.join("; ")}${cmdHint}`;
}

function formatBrowserCompact(
  input: OmegaTuiSelfAwarenessInput,
  activeSet: ReadonlySet<string>,
  deferredSet: ReadonlySet<string>,
  hasBrowserCmd: boolean,
): string {
  const cmdHint = hasBrowserCmd ? ";/browser" : "";
  const mounted = input.browser?.mountedNow ?? activeSet.has("browser_open");
  const deferred = deferredSet.has("browser_open");
  const available = input.browser?.available ?? (mounted || deferred);
  if (!available) return `browser=unavailable${hasBrowserCmd ? "(/browser)" : ""}`;
  const mode = input.browser?.autonomy ?? "auto";
  const state = mounted ? "mounted" : "on-demand";
  return `browser=${state}(${mode}${cmdHint})`;
}

function formatBrowserDetailed(
  input: OmegaTuiSelfAwarenessInput,
  activeSet: ReadonlySet<string>,
  deferredSet: ReadonlySet<string>,
  hasBrowserCmd: boolean,
): string {
  const cmdHint = hasBrowserCmd ? " (`/browser`)" : "";
  const mounted = input.browser?.mountedNow ?? activeSet.has("browser_open");
  const deferred = deferredSet.has("browser_open");
  const available = input.browser?.available ?? (mounted || deferred);
  if (!available) {
    return `unavailable in this session (no Chromium/browser driver mounted)${cmdHint}`;
  }
  const autonomy = input.browser?.autonomy ?? "auto";
  const availability = mounted ? "mounted now" : "available on demand via `tool_search`";
  return `${availability}, autonomy=${autonomy}${cmdHint}`;
}

const WEB_TOOL_NAMES = ["web_search", "web_fetch", "web_fetch_many"] as const;

function formatWebSearchFetchCompact(
  activeSet: ReadonlySet<string>,
  deferredSet: ReadonlySet<string>,
): string | undefined {
  if (WEB_TOOL_NAMES.some((name) => activeSet.has(name))) return "web=on";
  if (WEB_TOOL_NAMES.some((name) => deferredSet.has(name))) return "web=on-demand";
  return undefined;
}

function formatWebSearchFetchDetailed(
  activeSet: ReadonlySet<string>,
  deferredSet: ReadonlySet<string>,
): string {
  const mounted = WEB_TOOL_NAMES.filter((name) => activeSet.has(name));
  const deferred = WEB_TOOL_NAMES.filter((name) => deferredSet.has(name));
  if (mounted.length > 0 && deferred.length > 0) {
    return `mounted now (${mounted.join(", ")}); also on demand via \`tool_search\` (${deferred.join(", ")})`;
  }
  if (mounted.length > 0) {
    return `mounted now (${mounted.join(", ")})`;
  }
  if (deferred.length > 0) {
    return `available on demand via \`tool_search\` (${deferred.join(", ")})`;
  }
  return "not mounted in this session";
}

function formatComputerUseDetailed(
  activeSet: ReadonlySet<string>,
  deferredSet: ReadonlySet<string>,
): string {
  const mounted = [...activeSet].filter((name) => /^computer[_:-]/i.test(name) || /desktop/i.test(name)).sort();
  if (mounted.length > 0) return `mounted now (${formatBoundedList(mounted, 6)})`;
  const deferred = [...deferredSet].filter((name) => /^computer[_:-]/i.test(name) || /desktop/i.test(name)).sort();
  if (deferred.length > 0) return `available on demand via \`tool_search\` (${formatBoundedList(deferred, 6)})`;
  return "unconfigured in this session (requires a computer-use or desktop MCP integration)";
}

/**
 * Render the dynamically grounded `# Omega TUI Self-Awareness` system-prompt section.
 * Every command, tool, integration, and availability claim is derived strictly from `input`.
 */
export function renderOmegaTuiSelfAwareness(
  input: OmegaTuiSelfAwarenessInput,
  options: RenderOmegaTuiSelfAwarenessOptions = {},
): string {
  const detail = options.detail ?? "compact";
  const registered = normalizeSlashSet(input.registeredSlashCommands);
  const activeSet = new Set(input.activeTools ?? []);
  const deferredSet = new Set(input.deferredTools ?? []);
  const team = teamToolPosture(activeSet, deferredSet);
  const hasToolSearch = activeSet.has("tool_search");

  if (detail === "compact") {
    const codingCmds = intersectCommands(registered, COMPACT_CODING_COMMANDS);
    const planCmds = intersectCommands(registered, COMPACT_PLAN_COMMANDS);
    const teamCmds = intersectCommands(registered, COMPACT_TEAM_COMMANDS);
    const controlCmds = intersectCommands(registered, COMPACT_CONTROL_COMMANDS);
    const memOn = input.memory?.enabled !== false ? "on" : "off";
    const learnOn = input.memory?.learningEnabled !== false ? "on" : "off";
    const sandboxMode = input.sandbox?.isolated === true
      ? `isolated(${input.sandbox.mode})`
      : input.sandbox?.mode === "local workspace"
        ? "local"
        : (input.sandbox?.mode ?? "local");
    const evalPart = registered.has("/eval") ? ", /eval" : "";
    const deployPart = input.deployCliAvailable !== false ? ", `omega deploy`" : "";
    const teamCmdPart = teamCmds.length > 0 ? `;${teamCmds.join(" ")}` : "";
    const webPart = formatWebSearchFetchCompact(activeSet, deferredSet);
    const keysPart = input.surface === "tui"
      ? "; `/`, `@`, Ctrl+P/T/S, Esc, Shift+Tab, `!cmd`"
      : "; `!cmd` shell";
    const onDemandNote = hasToolSearch || deferredSet.size > 0
      ? " vs on-demand (`tool_search`)"
      : "";
    const modelPart = input.model ? `(${input.model})` : "";

    const verifyPart = formatVerifyTreeCompact(input.verifyTree);
    const trajectPart = formatTrajectDbCompact(input.trajectDb, registered.has("/trajectdb"));
    const livingPart = input.livingMemory !== undefined
      ? !input.livingMemory.enabled
        ? ", living=off"
        : (input.livingMemory.episodesCaptured > 0 || input.livingMemory.dreamCount > 0 || input.livingMemory.dreamReady === true)
          ? `, ep=${input.livingMemory.episodesCaptured}/dr=${input.livingMemory.dreamCount}${registered.has("/dream") ? "(/dream)" : ""}`
          : ""
      : "";

    const lines = [
      "# Omega TUI Self-Awareness",
      `Live ${input.surface === "tui" ? "TUI" : "CLI"}${modelPart}: answer truthfully (mounted${onDemandNote} vs unconfigured/gated).`,
      `- Code: files/search/shell/tests${verifyPart ? `, ${verifyPart}` : ""}${codingCmds.length > 0 ? `; ${codingCmds.join(" ")}` : ""}.`,
      `- Memory: mem=${memOn}(learn=${learnOn}${livingPart})${trajectPart ? `, ${trajectPart}` : ""}, AGENTS.md/.omega/rules, ${formatSkillsCompact(input)}, ${formatHooksCompact(input.hooks)}${planCmds.length > 0 ? `; ${planCmds.join(" ")}` : ""}.`,
      `- Tools: teams(${team.status}${teamCmdPart}), ${formatMcpCompact(input, registered.has("/mcp"))}, sandbox=${sandboxMode}${webPart ? `, ${webPart}` : ""}, ${formatBrowserCompact(input, activeSet, deferredSet, registered.has("/browser"))}${evalPart}${deployPart}.`,
      `- Keys: ${controlCmds.length > 0 ? controlCmds.join(" ") : "/help"}${keysPart}.`,
    ];
    return lines.join("\n").trim();
  }

  // Detailed view: all capability pillars grounded in exact live registered commands & runtime state.
  const codingCmds = intersectCommands(registered, CODING_COMMANDS);
  const memoryPlanCmds = intersectCommands(registered, MEMORY_AND_PLAN_COMMANDS);
  const teamCmds = intersectCommands(registered, TEAM_AND_AGENT_COMMANDS);
  const integrationCmds = intersectCommands(registered, INTEGRATION_COMMANDS);
  const controlCmds = intersectCommands(registered, CONTROL_COMMANDS);
  const extCmds = userExtensionCommands(registered);

  const activeCodingTools = [...activeSet].filter((name) => CORE_CODING_TOOL_NAMES.has(name)).sort();
  const mountedSummary = activeSet.size > 0
    ? `${activeSet.size} mounted now (${formatBoundedList([...activeSet].sort(), 12)})`
    : "tool schemas define mounted tools";
  const deferredSummary = deferredSet.size > 0
    ? `${deferredSet.size} load-on-demand via \`tool_search\` (${formatBoundedList([...deferredSet].sort(), 10)})`
    : "none deferred";

  const memScopes = input.memory?.scopes?.length ? input.memory.scopes.join("/") : "session/workspace";
  const livingDetail = input.livingMemory === undefined
    ? ""
    : input.livingMemory.enabled
      ? `; Living Memory (@omega/memory): auto-recall=${input.livingMemory.autoRecall === false ? "off" : "on"}, auto-capture=${input.livingMemory.autoCapture === false ? "off" : "on"}, ${input.livingMemory.recallCount} recalled, ${input.livingMemory.episodesCaptured} episode(s), ${input.livingMemory.dreamCount} dream cycle(s)${input.livingMemory.dreamReady === true ? " (ready for /dream)" : ""}${intersectCommands(registered, ["/memory", "/dream", "/evolve"]).length > 0 ? ` (${intersectCommands(registered, ["/memory", "/dream", "/evolve"]).join(", ")})` : ""}`
      : "; Living Memory: disabled";
  const memText = input.memory?.enabled === false
    ? "off"
    : `on (${memScopes}; learning=${input.memory?.learningEnabled === false ? "off" : "on"})${livingDetail}`;
  const verifyDetail = formatVerifyTreeDetailed(input.verifyTree, registered);
  const trajectDetail = formatTrajectDbDetailed(input.trajectDb, registered);
  const loadedInstr = input.instructionFiles?.loaded ?? [];
  const withheldInstr = input.instructionFiles?.withheldCount ?? 0;
  const instrText = loadedInstr.length > 0
    ? `loaded: ${formatBoundedList(loadedInstr, 4)}${withheldInstr > 0 ? ` (${withheldInstr} withheld until /trust)` : ""}`
    : withheldInstr > 0
      ? `${withheldInstr} project file(s) withheld until /trust (supports \`AGENTS.md\`, \`.omega/instructions.md\`, \`.omega/rules/\`)`
      : "none loaded (supports `AGENTS.md`, `.omega/instructions.md`, `.omega/rules/`)";

  const sandboxMode = input.sandbox?.isolated === true
    ? `${input.sandbox.mode} (hard-isolated)`
    : (input.sandbox?.mode ?? "local workspace");
  const evalAndDeployParts: string[] = [];
  if (registered.has("/eval")) evalAndDeployParts.push("evaluations via `/eval`");
  if (input.deployCliAvailable !== false) {
    evalAndDeployParts.push("agent deployment via CLI `omega deploy` (outside TUI slash commands)");
  }

  const teamDetail = team.status === "mounted"
    ? `mounted now (${team.names.join(", ")})`
    : team.status === "on-demand"
      ? `available on demand via \`tool_search\` (${team.names.join(", ")})`
      : "not mounted in this session";

  const sessionMeta = [
    input.model ? `model=${input.model}` : undefined,
    input.workspacePath ? `workspace=${input.workspacePath}` : undefined,
    input.permissionMode ? `approval=${input.permissionMode}` : undefined,
  ].filter((part): part is string => part !== undefined).join(" · ");

  const modelSwitchClause = registered.has("/model")
    ? "switch models in chat with `/model` (or launch with `omega chat --model <spec>`) — do NOT suggest `/workflow` to switch models (`/workflow` only changes multi-agent routing mode)"
    : "launch with `omega chat --model <spec>` to choose a model";
  const themeClause = registered.has("/theme")
    ? `switch color themes in chat with \`/theme <name>\` or via CLI \`omega theme list\` / \`omega theme set <name>\` / \`omega theme reset\` (7 built-in themes: ${DESIGNER_THEME_IDS.join(", ")})`
    : `manage color themes via CLI \`omega theme list\` / \`omega theme set <name>\` / \`omega theme reset\` (7 built-in themes: ${DESIGNER_THEME_IDS.join(", ")})`;

  const lines = [
    "# Omega TUI Self-Awareness",
    `You are running in Omega ${input.surface === "tui" ? "TUI (interactive terminal)" : "CLI (interactive chat)"}${sessionMeta ? ` (${sessionMeta})` : ""}. Active tools: ${mountedSummary}; deferred tools: ${deferredSummary}.`,
    `- **Coding, Shell & Workspace:** ${activeCodingTools.length > 0 ? `mounted coding tools (${activeCodingTools.join(", ")})` : "workspace file, search, and shell tools"} with approval posture \`${input.permissionMode ?? "default"}\`; git diffs, undo/redo, and checkpoints${codingCmds.length > 0 ? `: ${codingCmds.join(" ")}` : ""}; \`!cmd\` runs governed quick-shell commands.${verifyDetail !== undefined ? ` **Verification & Rollback:** ${verifyDetail}.` : ""}`,
    `- **Slash Commands & Interactive Controls:** ${registered.size} registered command${registered.size === 1 ? "" : "s"} live in this session — controls: ${controlCmds.join(" ") || "/help"}; coding: ${codingCmds.join(" ") || "none"}; memory/plans: ${memoryPlanCmds.join(" ") || "none"}; teams: ${teamCmds.join(" ") || "none"}; integrations: ${integrationCmds.join(" ") || "none"}${extCmds.length > 0 ? `; workspace extensions: ${formatBoundedList(extCmds, 6)}` : ""}.${input.surface === "tui" ? " Shortcuts: `/` command menu, `@` attach file, `Ctrl+P` palette, `Ctrl+T` transcript pager, `Ctrl+S` steer running turn, `Esc` interrupt (`Esc Esc` edit last message), `Shift+Tab` cycle approval mode, `/keys` & `/keymap`." : ""}`,
    `- **Model, Themes & CLI Maintenance:** active model is \`${input.model ?? "session default"}\`; ${modelSwitchClause}; ${themeClause}; update the CLI with \`omega update\` (or \`omega update --check\`) and roll back an update with \`omega update rollback\`.`,
    `- **Memory, Skills, Hooks & Plans:** memory=${memText};${trajectDetail !== undefined ? ` **TrajectDB:** ${trajectDetail};` : ""} instructions: ${instrText}; skills: ${formatSkillsDetailed(input, registered.has("/skills"))} (auto-discovered from ${SKILL_FILE_ROOTS.map(skillFileRootLabel).map((root) => `\`${root}\``).join(", ")}); hooks: ${formatHooksDetailed(input.hooks, registered.has("/hooks"))}; planning & compaction${intersectCommands(registered, ["/plan", "/compact"]).length > 0 ? ` (${intersectCommands(registered, ["/plan", "/compact"]).join(", ")})` : ""}.`,
    `- **Multi-Agent Subagents & Teams:** parallel background lanes, society teams, and task trees are ${teamDetail}${teamCmds.length > 0 ? `; commands: ${teamCmds.join(" ")}` : ""}.`,
    `- **MCP, Browser, Sandboxes & Deployments:** MCP: ${formatMcpDetailed(input, registered)}; sandbox: ${sandboxMode}${registered.has("/sandbox") ? " (`/sandbox`, `/permissions`)" : ""}; web search/fetch: ${formatWebSearchFetchDetailed(activeSet, deferredSet)}; browser: ${formatBrowserDetailed(input, activeSet, deferredSet, registered.has("/browser"))}; desktop/computer use: ${formatComputerUseDetailed(activeSet, deferredSet)}${evalAndDeployParts.length > 0 ? `; ${evalAndDeployParts.join("; ")}` : ""}.`,
    "- **Honesty Rule:** Answer capability, model, theme, and CLI usage questions directly and strictly from this live session state — do not search project files or guess commands for Omega's own features. Always distinguish what is mounted right now vs loadable on demand via `tool_search` vs unconfigured, trust-gated (`/trust`), or requiring approval. Never invent slash commands or claim unmounted tools/integrations are active.",
  ];
  return lines.join("\n").trim();
}
