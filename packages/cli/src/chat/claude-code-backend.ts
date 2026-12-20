import { execFile, spawn, type ChildProcess, type SpawnOptions } from "node:child_process";
import { createHash } from "node:crypto";
import type {
  ContentPart,
  JsonObject,
  Message,
  ModelProvider,
  ModelRequest,
  ModelResponse,
  ModelStreamEvent,
  ModelUsage,
} from "@omega/core";
import {
  CLAUDE_CODE_DEFAULT_PERMISSION_MODE,
  claudeCodeNotFoundMessage,
  claudeCodePermissionModeProblem,
  claudeCodeWorkerEnv,
  findClaudeCodeBinary,
  type ClaudeCodeBinaryLookup,
  type ClaudeCodePermissionMode,
  type ClaudeCodePermissionOptions,
} from "@omega/code-worker-adapter";
import { ownField, regExpTest } from "../own-fields.js";
import { declareRouteBilling } from "../providers/resolve-selection.js";
import {
  checkManagedLoginPolicy,
  checkManagedModelPolicy,
  loadManagedSettings,
} from "./managed-settings.js";
import {
  CLAUDE_CODE_NO_TOOLS_NOTE,
  stripToolMarkup,
  ToolMarkupFilter,
} from "./claude-code-tool-markup.js";

/**
 * `--backend claude-code` — streaming chat powered by the user's own, unmodified local Claude Code
 * CLI (`claude`).
 *
 * Matches the T3 Code / Goose / Zed architecture:
 * - Omega NEVER reads `~/.claude/.credentials.json` or Keychain, NEVER stores or refreshes a
 *   Claude.ai OAuth token, and NEVER sends a spoofed identity to `api.anthropic.com`.
 * - Auth state is probed strictly through `claude auth status --json` and initiated through
 *   `claude auth login --claudeai` when interactive.
 * - Each turn spawns `claude -p --output-format stream-json --verbose --include-partial-messages`
 *   with `ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN`, and `CLAUDECODE` removed from its child
 *   environment so the user's Claude subscription owns auth cleanly even inside nested sessions.
 * - Subsequent turns for the same agent with an exact matching system prompt and message prefix
 *   resume the Claude Code session via `--resume <id>`, and start fresh automatically on `/new`,
 *   `/resume` of another conversation, system-prompt changes, or a failed turn.
 */

export const CLAUDE_CODE_BACKEND = "claude-code" as const;

/** Default model for `--backend claude-code` (matches Anthropic's current flagship). */
export const CLAUDE_CODE_DEFAULT_MODEL = "claude-opus-5-5";

/** Environment variables stripped from every `claude` child process launched by chat/auth. */
export const CLAUDE_CODE_CHAT_REMOVED_ENV = [
  "ANTHROPIC_API_KEY",
  "ANTHROPIC_AUTH_TOKEN",
  "CLAUDECODE",
] as const;

const DEFAULT_AUTH_PROBE_TIMEOUT_MS = 8_000;
const KILL_ESCALATION_MS = 2_000;
const MAX_SYSTEM_PROMPT_CHARS = 32_768;
const MAX_STDERR_TAIL_CHARS = 4_000;
const MAX_ACCUMULATED_TEXT_CHARS = 8 * 1024 * 1024;
const MAX_LINE_BUFFER_CHARS = 8 * 1024 * 1024;
const MAX_TRACKED_SESSIONS = 32;

const CLAUDE_MODEL_RE = /^[A-Za-z0-9][A-Za-z0-9._:@/-]{0,127}$/u;
const CLAUDE_SESSION_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u;
const CLAUDE_AUTH_FAILURE_RE =
  /\b(?:not logged in|not authenticated|please log ?in|please sign in|run `claude|authentication (?:failed|error|required)|unauthorized|invalid api key|oauth token (?:expired|invalid|revoked))\b/iu;

function isValidClaudeModel(model: string): boolean {
  return regExpTest(CLAUDE_MODEL_RE, model);
}

function isValidClaudeSessionId(sessionId: string): boolean {
  return regExpTest(CLAUDE_SESSION_ID_RE, sessionId);
}

/** Return a copy of `env` with API-key and nested-session variables removed for `claude`. */
export function claudeCodeChatEnv(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const copy = claudeCodeWorkerEnv(env);
  delete copy["CLAUDECODE"];
  return copy;
}

export interface ClaudeCodeAuthStatus {
  readonly installed: boolean;
  readonly binaryPath?: string;
  readonly loggedIn: boolean;
  readonly email?: string;
  readonly authMethod?: string;
  readonly subscriptionType?: string;
  readonly reason?: string;
}

export interface ClaudeCodeCommandResult {
  readonly exitCode: number | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly code?: string;
  readonly signal?: NodeJS.Signals | null;
  readonly timedOut?: boolean;
}

export type ClaudeCodeExecFn = (
  binary: string,
  args: readonly string[],
  options: { readonly env: NodeJS.ProcessEnv; readonly timeoutMs: number },
) => Promise<ClaudeCodeCommandResult>;

export interface ProbeClaudeCodeAuthOptions {
  readonly env?: NodeJS.ProcessEnv;
  readonly explicitPath?: string;
  readonly timeoutMs?: number;
  readonly locateClaudeCode?: () => ClaudeCodeBinaryLookup;
  readonly execCommand?: ClaudeCodeExecFn;
}

export interface RunClaudeCodeLoginOptions extends ProbeClaudeCodeAuthOptions {
  readonly isTty?: boolean;
  readonly method?: "claudeai" | "console" | "sso";
  readonly spawnLogin?: (
    binary: string,
    args: readonly string[],
    options: { readonly env: NodeJS.ProcessEnv },
  ) => Promise<{ readonly exitCode: number | null; readonly error?: string }>;
}

export interface RunClaudeCodeLoginResult {
  readonly ok: boolean;
  readonly status: ClaudeCodeAuthStatus;
  readonly reason?: string;
}

function ownString(record: Record<string, unknown>, key: string): string | undefined {
  const value = ownField(record, key);
  return typeof value === "string" ? value : undefined;
}

function ownTrimmedString(record: Record<string, unknown>, key: string): string | undefined {
  const value = ownString(record, key)?.trim();
  return value !== undefined && value.length > 0 ? value : undefined;
}

function ownFiniteNumber(record: Record<string, unknown>, key: string): number | undefined {
  const value = ownField(record, key);
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function asPlainObject(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

/** Parse `claude auth status --json` stdout without ever reading or retaining secret fields. */
export function parseClaudeCodeAuthStatusOutput(stdout: string):
  | {
      readonly loggedIn: boolean;
      readonly email?: string;
      readonly authMethod?: string;
      readonly subscriptionType?: string;
    }
  | undefined {
  const tryParse = (text: string): Record<string, unknown> | undefined => {
    try {
      return asPlainObject(JSON.parse(text));
    } catch {
      return undefined;
    }
  };
  let record = tryParse(stdout.trim());
  if (record === undefined) {
    const lines = stdout.split(/\r?\n/u);
    for (let i = lines.length - 1; i >= 0; i -= 1) {
      const line = lines[i]!.trim();
      if (line.startsWith("{")) {
        record = tryParse(line);
        if (record !== undefined) break;
      }
    }
  }
  if (record === undefined) return undefined;
  const loggedIn = ownField(record, "loggedIn");
  if (typeof loggedIn !== "boolean") {
    return undefined;
  }
  const email = ownTrimmedString(record, "email");
  const authMethod = ownTrimmedString(record, "authMethod");
  const subscriptionType = ownTrimmedString(record, "subscriptionType");
  return {
    loggedIn,
    ...(email !== undefined ? { email } : {}),
    ...(authMethod !== undefined ? { authMethod } : {}),
    ...(subscriptionType !== undefined ? { subscriptionType } : {}),
  };
}

function defaultExecClaudeCommand(
  binary: string,
  args: readonly string[],
  options: { readonly env: NodeJS.ProcessEnv; readonly timeoutMs: number },
): Promise<ClaudeCodeCommandResult> {
  return new Promise((resolve) => {
    execFile(
      binary,
      [...args],
      {
        env: options.env,
        timeout: options.timeoutMs,
        maxBuffer: 256 * 1024,
        windowsHide: true,
      },
      (error, stdout, stderr) => {
        if (error !== null) {
          const errObj = error as NodeJS.ErrnoException & {
            readonly code?: string | number;
            readonly killed?: boolean;
            readonly signal?: NodeJS.Signals | null;
          };
          const code = typeof errObj.code === "string" ? errObj.code : undefined;
          const exitCode = typeof errObj.code === "number" ? errObj.code : null;
          const signal = errObj.signal ?? null;
          const timedOut = errObj.killed === true && signal !== null;
          resolve({
            exitCode,
            stdout: String(stdout ?? ""),
            stderr: String(stderr ?? ""),
            ...(code !== undefined ? { code } : {}),
            ...(signal !== null ? { signal } : {}),
            ...(timedOut ? { timedOut: true } : {}),
          });
          return;
        }
        resolve({
          exitCode: 0,
          stdout: String(stdout ?? ""),
          stderr: String(stderr ?? ""),
        });
      },
    );
  });
}

function locateBinary(
  options: Pick<ProbeClaudeCodeAuthOptions, "env" | "explicitPath" | "locateClaudeCode">,
): ClaudeCodeBinaryLookup {
  if (options.locateClaudeCode !== undefined) {
    return options.locateClaudeCode();
  }
  const env = options.env ?? process.env;
  const explicitPath = options.explicitPath?.trim() || undefined;
  return findClaudeCodeBinary({
    env,
    ...(explicitPath !== undefined ? { explicitPath } : {}),
  });
}

/**
 * Probe the local `claude` CLI's authentication state via `claude auth status --json`.
 * Never reads `~/.claude/.credentials.json` or Keychain.
 */
export async function probeClaudeCodeAuthStatus(
  options: ProbeClaudeCodeAuthOptions = {},
): Promise<ClaudeCodeAuthStatus> {
  const env = options.env ?? process.env;
  const found = locateBinary(options);
  if (!found.ok) {
    return { installed: false, loggedIn: false, reason: found.reason };
  }
  const execFn = options.execCommand ?? defaultExecClaudeCommand;
  const timeoutMs = options.timeoutMs ?? DEFAULT_AUTH_PROBE_TIMEOUT_MS;
  const result = await execFn(found.path, ["auth", "status", "--json"], {
    env: claudeCodeChatEnv(env),
    timeoutMs,
  });
  const parsed = parseClaudeCodeAuthStatusOutput(result.stdout);
  if (parsed !== undefined) {
    return {
      installed: true,
      binaryPath: found.path,
      loggedIn: parsed.loggedIn,
      ...(parsed.email !== undefined ? { email: parsed.email } : {}),
      ...(parsed.authMethod !== undefined ? { authMethod: parsed.authMethod } : {}),
      ...(parsed.subscriptionType !== undefined
        ? { subscriptionType: parsed.subscriptionType }
        : {}),
      ...(!parsed.loggedIn ? { reason: "Claude Code is installed but not signed in yet." } : {}),
    };
  }
  if (result.timedOut === true) {
    return {
      installed: true,
      binaryPath: found.path,
      loggedIn: false,
      reason: `Timed out after ${timeoutMs}ms waiting for \`${found.path} auth status --json\`.`,
    };
  }
  if (result.code === "ENOENT" || result.code === "EACCES") {
    return {
      installed: true,
      binaryPath: found.path,
      loggedIn: false,
      reason: `Could not execute \`${found.path} auth status --json\` (${result.code}).`,
    };
  }
  const detail =
    result.stderr.trim() ||
    result.stdout.trim() ||
    (result.signal ? `signal ${result.signal}` : `exit ${result.exitCode ?? "unknown"}`);
  return {
    installed: true,
    binaryPath: found.path,
    loggedIn: false,
    reason: `Could not verify Claude Code sign-in status (${detail.slice(0, 240)}).`,
  };
}

function defaultSpawnClaudeLogin(
  binary: string,
  args: readonly string[],
  options: { readonly env: NodeJS.ProcessEnv },
): Promise<{ readonly exitCode: number | null; readonly error?: string }> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (result: {
      readonly exitCode: number | null;
      readonly error?: string;
    }): void => {
      if (settled) return;
      settled = true;
      resolve(result);
    };
    let child: ChildProcess;
    try {
      child = spawn(binary, [...args], {
        env: options.env,
        stdio: "inherit",
        windowsHide: false,
      });
    } catch (error) {
      finish({ exitCode: null, error: error instanceof Error ? error.message : String(error) });
      return;
    }
    child.once("error", (error) => {
      finish({ exitCode: null, error: error.message });
    });
    child.once("close", (code) => {
      finish({ exitCode: code });
    });
  });
}

/**
 * Run Anthropic's own interactive `claude auth login --claudeai` via the local `claude` binary,
 * then re-probe `claude auth status --json`. Never reads or stores any Claude token.
 */
export async function runClaudeCodeAuthLogin(
  options: RunClaudeCodeLoginOptions = {},
): Promise<RunClaudeCodeLoginResult> {
  const env = options.env ?? process.env;
  const found = locateBinary(options);
  if (!found.ok) {
    return {
      ok: false,
      status: { installed: false, loggedIn: false, reason: found.reason },
      reason: found.reason,
    };
  }
  const interactive =
    options.spawnLogin !== undefined || (options.isTty ?? Boolean(process.stdin.isTTY));
  if (!interactive) {
    const reason =
      `Claude Code is installed at ${found.path}, but signing in requires an interactive terminal. ` +
      "Run `claude auth login --claudeai` (or `omega login --reuse` in a terminal), then retry `omega chat --backend claude-code`.";
    return {
      ok: false,
      status: { installed: true, binaryPath: found.path, loggedIn: false, reason },
      reason,
    };
  }
  const methodFlag =
    options.method === "console" ? "--console" : options.method === "sso" ? "--sso" : "--claudeai";
  const spawnLogin = options.spawnLogin ?? defaultSpawnClaudeLogin;
  const run = await spawnLogin(found.path, ["auth", "login", methodFlag], {
    env: claudeCodeChatEnv(env),
  });
  const status = await probeClaudeCodeAuthStatus({
    env,
    explicitPath: found.path,
    ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
    ...(options.locateClaudeCode !== undefined
      ? { locateClaudeCode: options.locateClaudeCode }
      : {}),
    ...(options.execCommand !== undefined ? { execCommand: options.execCommand } : {}),
  });
  if (status.loggedIn) {
    return { ok: true, status };
  }
  const detail = run.error
    ? `Failed to start \`claude auth login ${methodFlag}\`: ${run.error}`
    : run.exitCode !== 0 && run.exitCode !== null
      ? `\`claude auth login ${methodFlag}\` exited with code ${run.exitCode}.`
      : "Claude Code sign-in did not complete.";
  return {
    ok: false,
    status,
    reason: `${detail} Run \`claude auth login --claudeai\` to sign in, or use \`omega login claude\` for an Anthropic Console API key.`,
  };
}

/** One parsed event from Claude Code's `--output-format stream-json --verbose --include-partial-messages`. */
export type ParsedClaudeCodeStreamEvent =
  | { readonly kind: "session"; readonly sessionId: string }
  | { readonly kind: "text_block_start" }
  | { readonly kind: "text_delta"; readonly text: string }
  | { readonly kind: "thinking_delta"; readonly thinking: string }
  | { readonly kind: "assistant_text"; readonly text: string; readonly sessionId?: string }
  | {
      readonly kind: "result";
      readonly subtype: string;
      readonly isError: boolean;
      readonly resultText?: string;
      readonly sessionId?: string;
      readonly usage?: ModelUsage;
      readonly errors?: readonly string[];
    };

function parseClaudeUsage(raw: unknown): ModelUsage | undefined {
  const u = asPlainObject(raw);
  if (u === undefined) return undefined;
  const rawInput = ownFiniteNumber(u, "input_tokens");
  const outputTokens = ownFiniteNumber(u, "output_tokens");
  const cacheRead = ownFiniteNumber(u, "cache_read_input_tokens");
  const cacheWrite = ownFiniteNumber(u, "cache_creation_input_tokens");
  if (
    rawInput === undefined &&
    outputTokens === undefined &&
    cacheRead === undefined &&
    cacheWrite === undefined
  ) {
    return undefined;
  }
  // In Omega's ModelUsage contract, `inputTokens` includes cached input tokens (Anthropic wire reports them separately).
  const inputTokens = (rawInput ?? 0) + (cacheRead ?? 0) + (cacheWrite ?? 0);
  const totalTokens = outputTokens !== undefined ? inputTokens + outputTokens : undefined;
  return {
    inputTokens,
    ...(outputTokens !== undefined ? { outputTokens } : {}),
    ...(totalTokens !== undefined ? { totalTokens } : {}),
    ...(cacheRead !== undefined ? { cacheReadInputTokens: cacheRead } : {}),
    ...(cacheWrite !== undefined ? { cacheWriteInputTokens: cacheWrite } : {}),
  };
}

/** Parse one NDJSON line emitted by `claude -p --output-format stream-json`. Pure and fail-soft. */
export function parseClaudeCodeStreamLine(line: string): ParsedClaudeCodeStreamEvent | undefined {
  const trimmed = line.trim();
  if (trimmed.length === 0 || !trimmed.startsWith("{")) return undefined;
  let raw: unknown;
  try {
    raw = JSON.parse(trimmed);
  } catch {
    return undefined;
  }
  const record = asPlainObject(raw);
  if (record === undefined) return undefined;
  const type = ownString(record, "type");

  if (type === "system") {
    const sid = ownTrimmedString(record, "session_id");
    return sid !== undefined ? { kind: "session", sessionId: sid } : undefined;
  }

  if (type === "stream_event") {
    const ev = asPlainObject(ownField(record, "event"));
    if (ev === undefined) return undefined;
    const evType = ownString(ev, "type");
    if (evType === "content_block_start") {
      const block = asPlainObject(ownField(ev, "content_block"));
      if (block !== undefined && ownString(block, "type") === "text") {
        return { kind: "text_block_start" };
      }
      return undefined;
    }
    if (evType === "content_block_delta") {
      const d = asPlainObject(ownField(ev, "delta"));
      if (d === undefined) return undefined;
      const deltaType = ownString(d, "type");
      if (deltaType === "text_delta") {
        const text = ownString(d, "text");
        if (text !== undefined && text.length > 0) {
          return { kind: "text_delta", text };
        }
      }
      if (deltaType === "thinking_delta") {
        const thinking = ownString(d, "thinking");
        if (thinking !== undefined && thinking.length > 0) {
          return { kind: "thinking_delta", thinking };
        }
      }
    }
    return undefined;
  }

  if (type === "assistant") {
    const message = asPlainObject(ownField(record, "message"));
    if (message === undefined) return undefined;
    const content = ownField(message, "content");
    if (!Array.isArray(content)) return undefined;
    const textParts: string[] = [];
    for (const block of content) {
      const b = asPlainObject(block);
      if (b !== undefined && ownString(b, "type") === "text") {
        const text = ownString(b, "text");
        if (text !== undefined && text.length > 0) {
          textParts.push(text);
        }
      }
    }
    if (textParts.length === 0) return undefined;
    const sid = ownTrimmedString(record, "session_id");
    return {
      kind: "assistant_text",
      text: textParts.join("\n\n"),
      ...(sid !== undefined ? { sessionId: sid } : {}),
    };
  }

  if (type === "result") {
    const subtype = ownString(record, "subtype") ?? "unknown";
    const isError = ownField(record, "is_error") === true || subtype.startsWith("error");
    const resultText = ownString(record, "result");
    const sid = ownTrimmedString(record, "session_id");
    const usage = parseClaudeUsage(ownField(record, "usage"));
    const rawErrors = ownField(record, "errors");
    const errors = Array.isArray(rawErrors)
      ? rawErrors.filter(
          (item): item is string => typeof item === "string" && item.trim().length > 0,
        )
      : undefined;
    return {
      kind: "result",
      subtype,
      isError,
      ...(resultText !== undefined ? { resultText } : {}),
      ...(sid !== undefined ? { sessionId: sid } : {}),
      ...(usage !== undefined ? { usage } : {}),
      ...(errors !== undefined && errors.length > 0 ? { errors } : {}),
    };
  }

  return undefined;
}

function serializeContent(content: string | readonly ContentPart[]): string {
  if (typeof content === "string") return content;
  const parts: string[] = [];
  for (const part of content) {
    if (part.type === "text") {
      parts.push(part.text);
    } else if (part.type === "event") {
      parts.push(`${part.name}: ${JSON.stringify(part.payload)}`);
    } else if (part.type === "search_result") {
      const body = part.content.map((c) => c.text).join("\n");
      parts.push(`[${part.title}]\n${body}`);
    } else {
      parts.push(`[${part.type}: ${part.filename ?? part.mimeType}]`);
    }
  }
  return parts.join("\n");
}

function sha256Text(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

function hashTurnMessage(role: string, name: string | undefined, trimmedText: string): string {
  return sha256Text(`${role}\0${name ?? ""}\0${trimmedText}`);
}

function formatMessagesForPrompt(messages: readonly Message[]): string {
  if (messages.length === 1) {
    return serializeContent(messages[0]!.content).trim();
  }
  return messages
    .map((m) => {
      const text = serializeContent(m.content).trim();
      if (text.length === 0) return "";
      const roleLabel =
        m.role === "user"
          ? "User"
          : m.role === "assistant"
            ? "Assistant"
            : `Tool (${m.name ?? "result"})`;
      return `${roleLabel}:\n${text}`;
    })
    .filter((entry) => entry.length > 0)
    .join("\n\n");
}

/** Build the system prompt (turn 1) and stdin prompt for a Claude Code turn. Exported for tests. */
export function buildClaudeCodeTurnPrompt(
  messages: readonly Message[],
  resuming: boolean,
  resumeStartIndex?: number,
): {
  readonly systemPrompt?: string;
  readonly prompt: string;
  readonly nonSystemCount: number;
  readonly nonSystemHashes: readonly string[];
} {
  const systemParts: string[] = [];
  const nonSystem: Message[] = [];
  const nonSystemHashes: string[] = [];
  for (const msg of messages) {
    const text = serializeContent(msg.content).trim();
    if (msg.role === "system") {
      if (text.length > 0) systemParts.push(text);
    } else {
      nonSystem.push(msg);
      nonSystemHashes.push(hashTurnMessage(msg.role, msg.name, text));
    }
  }

  const rawSystem = systemParts.join("\n\n").trim();
  const systemPrompt =
    rawSystem.length > 0
      ? rawSystem.length > MAX_SYSTEM_PROMPT_CHARS
        ? rawSystem.slice(0, MAX_SYSTEM_PROMPT_CHARS)
        : rawSystem
      : undefined;

  if (resuming) {
    let startIdx: number;
    if (
      resumeStartIndex !== undefined &&
      resumeStartIndex >= 0 &&
      resumeStartIndex <= nonSystem.length
    ) {
      startIdx = resumeStartIndex;
    } else {
      startIdx = nonSystem.length;
      for (let i = nonSystem.length - 1; i >= 0; i -= 1) {
        if (nonSystem[i]!.role === "assistant") break;
        startIdx = i;
      }
    }
    const tail = nonSystem.slice(startIdx);
    const prompt = formatMessagesForPrompt(tail);
    return {
      ...(systemPrompt !== undefined ? { systemPrompt } : {}),
      prompt,
      nonSystemCount: nonSystem.length,
      nonSystemHashes,
    };
  }

  return {
    ...(systemPrompt !== undefined ? { systemPrompt } : {}),
    prompt: formatMessagesForPrompt(nonSystem),
    nonSystemCount: nonSystem.length,
    nonSystemHashes,
  };
}

function appendBoundedTail(current: string, chunk: string, limit: number): string {
  const combined = current + chunk;
  return combined.length <= limit ? combined : combined.slice(combined.length - limit);
}

function looksLikeClaudeAuthFailure(text: string): boolean {
  return regExpTest(CLAUDE_AUTH_FAILURE_RE, text);
}

function formatClaudeTurnError(input: {
  readonly exitCode: number | null;
  readonly signal: NodeJS.Signals | null;
  readonly resultText?: string;
  readonly errors?: readonly string[];
  readonly stderrTail: string;
}): string {
  const detail = [...(input.errors ?? []), input.resultText?.trim() ?? "", input.stderrTail.trim()]
    .filter((part) => part.length > 0)
    .join(" — ");

  if (looksLikeClaudeAuthFailure(detail)) {
    return (
      `Claude Code authentication failed (${detail.slice(0, 300)}). ` +
      "Run `omega login --reuse` (or `claude auth login --claudeai`) to sign in with your Claude account, " +
      "or use `omega login claude` for an Anthropic Console API key."
    );
  }
  if (detail.length > 0) {
    return `Claude Code exited with an error${input.exitCode !== null ? ` (code ${input.exitCode})` : ""}: ${detail.slice(0, 600)}`;
  }
  if (input.signal !== null) {
    return `Claude Code terminated by signal ${input.signal}.`;
  }
  return `Claude Code exited with code ${input.exitCode ?? "unknown"}.`;
}

export type ClaudeCodeSpawnFn = (
  binary: string,
  args: readonly string[],
  options: SpawnOptions,
) => ChildProcess;

export interface CreateClaudeCodeChatProviderOptions extends ClaudeCodePermissionOptions {
  readonly claudePath: string;
  readonly model: string;
  readonly cwd: string;
  readonly env: NodeJS.ProcessEnv;
  readonly totalTimeoutMs?: number;
  readonly spawnImpl?: ClaudeCodeSpawnFn;
}

interface ClaudeCodeSessionState {
  readonly sessionId: string;
  readonly systemPromptHash: string;
  readonly messageHashes: readonly string[];
}

function prefixesMatch(prior: readonly string[], current: readonly string[]): boolean {
  if (current.length <= prior.length) return false;
  for (let i = 0; i < prior.length; i += 1) {
    if (prior[i] !== current[i]) return false;
  }
  return true;
}

/**
 * Create a streaming `ModelProvider` backed by the unmodified local `claude` CLI.
 * Route billing is declared as `"plan"` so `/cost` reports `"billed by your plan, not per token"`.
 */
export function createClaudeCodeChatProvider(
  options: CreateClaudeCodeChatProviderOptions,
): ModelProvider {
  const model = options.model.trim();
  if (!isValidClaudeModel(model)) {
    throw new Error(
      `Invalid Claude Code model "${model.slice(0, 64)}": model names must start with an alphanumeric character and contain no whitespace or leading dashes.`,
    );
  }
  const permissionMode: ClaudeCodePermissionMode =
    options.permissionMode ?? CLAUDE_CODE_DEFAULT_PERMISSION_MODE;
  const permissionProblem = claudeCodePermissionModeProblem({
    permissionMode,
    ...(options.allowAcceptEdits !== undefined
      ? { allowAcceptEdits: options.allowAcceptEdits }
      : {}),
    ...(options.allowBypassPermissions !== undefined
      ? { allowBypassPermissions: options.allowBypassPermissions }
      : {}),
  });
  if (permissionProblem !== undefined) {
    throw new Error(permissionProblem);
  }

  const spawnFn: ClaudeCodeSpawnFn =
    options.spawnImpl ?? ((bin, args, opts) => spawn(bin, [...args], opts));
  const providerId = `${CLAUDE_CODE_BACKEND}:${model}`;
  const route = Object.freeze({
    providerId: CLAUDE_CODE_BACKEND,
    endpointId: "cli",
    modelId: model,
  });
  declareRouteBilling(route, "plan");

  // Track Claude Code `--resume` sessions strictly per agent id and verified (systemPrompt, prefix) hash
  // so shared-provider organs (verifier, planner, subagents), `/resume`, or system-prompt changes never
  // cross-contaminate another conversation's Claude session.
  const sessions = new Map<string, ClaudeCodeSessionState>();

  function rememberSession(agentKey: string, state: ClaudeCodeSessionState): void {
    sessions.delete(agentKey);
    if (sessions.size >= MAX_TRACKED_SESSIONS) {
      const oldestKey = sessions.keys().next().value;
      if (oldestKey !== undefined) sessions.delete(oldestKey);
    }
    sessions.set(agentKey, state);
  }

  async function* streamTurn(request: ModelRequest): AsyncIterable<ModelStreamEvent> {
    if (request.signal?.aborted) {
      throw new Error("Claude Code turn aborted before start.");
    }

    const agentId =
      typeof request.agent?.id === "string" && request.agent.id.trim().length > 0
        ? request.agent.id.trim()
        : "default";

    const fullBuilt = buildClaudeCodeTurnPrompt(request.messages, false);
    const systemPromptHash = sha256Text(fullBuilt.systemPrompt ?? "");
    const prior = sessions.get(agentId);

    let canResume = false;
    let resumeSessionId: string | undefined;
    let built = fullBuilt;

    if (
      prior !== undefined &&
      isValidClaudeSessionId(prior.sessionId) &&
      prior.systemPromptHash === systemPromptHash &&
      prefixesMatch(prior.messageHashes, fullBuilt.nonSystemHashes)
    ) {
      const resumed = buildClaudeCodeTurnPrompt(request.messages, true, prior.messageHashes.length);
      if (resumed.prompt.length > 0) {
        canResume = true;
        resumeSessionId = prior.sessionId;
        built = resumed;
      }
    }

    if (!canResume) {
      sessions.delete(agentId);
    }

    // Isolate chat turns as a pure streaming text model: disable Claude Code's built-in tools,
    // user MCP servers, and user setting sources so ~/.claude/settings.json allow-rules cannot
    // execute commands or file edits outside Omega's sandbox and approval gate. Users who want
    // Claude Code's native coding agent use `omega code-worker chat --provider claude-code`.
    // Pass `--append-system-prompt` on every turn (including `--resume`) because Claude Code
    // rebuilds its system prompt per invocation.
    const args: string[] = [
      "-p",
      "--output-format",
      "stream-json",
      "--verbose",
      "--include-partial-messages",
      "--permission-mode",
      permissionMode,
      "--tools",
      "",
      "--strict-mcp-config",
      "--mcp-config",
      '{"mcpServers":{}}',
      "--setting-sources",
      "",
      "--model",
      model,
      ...(canResume && resumeSessionId !== undefined ? ["--resume", resumeSessionId] : []),
      `--append-system-prompt=${built.systemPrompt !== undefined ? `${built.systemPrompt}\n\n` : ""}${CLAUDE_CODE_NO_TOOLS_NOTE}`,
    ];

    const child = spawnFn(options.claudePath, args, {
      cwd: options.cwd,
      env: claudeCodeChatEnv(options.env),
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });

    const queue: Array<ModelStreamEvent | { readonly __done: true; readonly error?: Error }> = [];
    let wake: (() => void) | undefined;
    const enqueue = (
      item: ModelStreamEvent | { readonly __done: true; readonly error?: Error },
    ): void => {
      queue.push(item);
      const fn = wake;
      wake = undefined;
      fn?.();
    };

    let lineBuffer = "";
    let lineOverflowed = false;
    let stderrTail = "";
    let streamedText = "";
    let sawStreamDelta = false;
    let needsBlockSeparator = false;
    let assistantFallbackText = "";
    const toolMarkup = new ToolMarkupFilter();
    let resultEvent: Extract<ParsedClaudeCodeStreamEvent, { readonly kind: "result" }> | undefined;
    let turnSessionId = canResume ? resumeSessionId : undefined;
    let aborted = false;
    let timedOut = false;
    let finished = false;
    let killTimer: ReturnType<typeof setTimeout> | undefined;
    let timeoutTimer: ReturnType<typeof setTimeout> | undefined;

    const clearKillTimer = (): void => {
      if (killTimer !== undefined) {
        clearTimeout(killTimer);
        killTimer = undefined;
      }
    };

    const killChild = (): void => {
      if (child.killed || child.exitCode !== null) return;
      try {
        child.kill("SIGTERM");
      } catch {
        // Already exited.
      }
      if (killTimer === undefined) {
        killTimer = setTimeout(() => {
          try {
            if (child.exitCode === null) child.kill("SIGKILL");
          } catch {
            // Already exited.
          }
        }, KILL_ESCALATION_MS);
        killTimer.unref?.();
      }
    };

    const onAbort = (): void => {
      aborted = true;
      killChild();
    };

    const cleanupTurnListeners = (): void => {
      if (request.signal !== undefined) {
        request.signal.removeEventListener("abort", onAbort);
      }
      if (timeoutTimer !== undefined) {
        clearTimeout(timeoutTimer);
        timeoutTimer = undefined;
      }
    };

    const handleParsedLine = (line: string): void => {
      const parsed = parseClaudeCodeStreamLine(line);
      if (parsed === undefined) return;
      if (parsed.kind === "session") {
        if (isValidClaudeSessionId(parsed.sessionId)) {
          turnSessionId = parsed.sessionId;
        }
        return;
      }
      if (parsed.kind === "text_block_start") {
        if (streamedText.length > 0 && !/\s$/u.test(streamedText)) {
          needsBlockSeparator = true;
        }
        return;
      }
      if (parsed.kind === "text_delta") {
        sawStreamDelta = true;
        const chunkText = toolMarkup.push(
          needsBlockSeparator ? `\n\n${parsed.text}` : parsed.text,
        );
        needsBlockSeparator = false;
        if (chunkText.length === 0) return;
        if (streamedText.length < MAX_ACCUMULATED_TEXT_CHARS) {
          streamedText += chunkText.slice(0, MAX_ACCUMULATED_TEXT_CHARS - streamedText.length);
        }
        enqueue({
          kind: "model.stream.delta",
          content: chunkText,
          metadata: { source: "claude-code.stream", providerId },
        });
        return;
      }
      if (parsed.kind === "thinking_delta") {
        enqueue({
          kind: "model.stream.reasoning",
          content: parsed.thinking,
          metadata: { source: "claude-code.thinking", providerId },
        });
        return;
      }
      if (parsed.kind === "assistant_text") {
        const sid = ownField(parsed, "sessionId");
        if (typeof sid === "string" && isValidClaudeSessionId(sid)) turnSessionId = sid;
        assistantFallbackText = parsed.text;
        return;
      }
      if (parsed.kind === "result") {
        const sid = ownField(parsed, "sessionId");
        if (typeof sid === "string" && isValidClaudeSessionId(sid)) turnSessionId = sid;
        resultEvent = parsed;
      }
    };

    try {
      if (request.signal !== undefined) {
        request.signal.addEventListener("abort", onAbort, { once: true });
        if (request.signal.aborted) {
          onAbort();
        }
      }

      if (
        options.totalTimeoutMs !== undefined &&
        Number.isFinite(options.totalTimeoutMs) &&
        options.totalTimeoutMs > 0
      ) {
        timeoutTimer = setTimeout(() => {
          timedOut = true;
          killChild();
        }, options.totalTimeoutMs);
        timeoutTimer.unref?.();
      }

      child.stdout?.setEncoding("utf8");
      child.stdout?.on("error", () => {});
      child.stdout?.on("data", (chunk: string) => {
        if (lineOverflowed) {
          const nl = chunk.indexOf("\n");
          if (nl < 0) return;
          lineOverflowed = false;
          lineBuffer = chunk.slice(nl + 1);
        } else {
          lineBuffer += chunk;
        }
        let newlineIdx = lineBuffer.indexOf("\n");
        while (newlineIdx >= 0) {
          const line = lineBuffer.slice(0, newlineIdx);
          lineBuffer = lineBuffer.slice(newlineIdx + 1);
          handleParsedLine(line);
          newlineIdx = lineBuffer.indexOf("\n");
        }
        if (lineBuffer.length > MAX_LINE_BUFFER_CHARS) {
          lineBuffer = "";
          lineOverflowed = true;
        }
      });

      child.stderr?.setEncoding("utf8");
      child.stderr?.on("error", () => {});
      child.stderr?.on("data", (chunk: string) => {
        stderrTail = appendBoundedTail(stderrTail, chunk, MAX_STDERR_TAIL_CHARS);
      });

      child.once("error", (error) => {
        if (finished) return;
        finished = true;
        cleanupTurnListeners();
        clearKillTimer();
        sessions.delete(agentId);
        enqueue({
          __done: true,
          error: new Error(`Failed to run Claude Code (${options.claudePath}): ${error.message}`),
        });
      });

      child.once("close", (exitCode, signal) => {
        if (finished) return;
        finished = true;
        cleanupTurnListeners();
        clearKillTimer();

        if (!lineOverflowed && lineBuffer.trim().length > 0) {
          handleParsedLine(lineBuffer);
          lineBuffer = "";
        }

        if (aborted) {
          sessions.delete(agentId);
          enqueue({ __done: true, error: new Error("Claude Code turn aborted.") });
          return;
        }
        if (timedOut) {
          sessions.delete(agentId);
          enqueue({
            __done: true,
            error: new Error(`Claude Code turn timed out after ${options.totalTimeoutMs}ms.`),
          });
          return;
        }

        const failed =
          resultEvent?.isError === true || (exitCode !== 0 && exitCode !== null) || signal !== null;
        if (failed) {
          sessions.delete(agentId);
          enqueue({
            __done: true,
            error: new Error(
              formatClaudeTurnError({
                exitCode,
                signal,
                ...(resultEvent?.resultText !== undefined
                  ? { resultText: resultEvent.resultText }
                  : {}),
                ...(resultEvent?.errors !== undefined ? { errors: resultEvent.errors } : {}),
                stderrTail,
              }),
            ),
          });
          return;
        }

        if (sawStreamDelta) {
          const tail = toolMarkup.flush();
          if (tail.length > 0) {
            if (streamedText.length < MAX_ACCUMULATED_TEXT_CHARS) {
                streamedText += tail.slice(0, MAX_ACCUMULATED_TEXT_CHARS - streamedText.length);
            }
            enqueue({
              kind: "model.stream.delta",
              content: tail,
              metadata: { source: "claude-code.stream", providerId },
            });
          }
        }
        const finalText = sawStreamDelta
          ? streamedText
          : stripToolMarkup(
              assistantFallbackText.length > 0 ? assistantFallbackText : (resultEvent?.resultText ?? ""),
            );

        if (resultEvent === undefined && !sawStreamDelta && finalText.length === 0) {
          sessions.delete(agentId);
          enqueue({
            __done: true,
            error: new Error(
              stderrTail.trim().length > 0
                ? `Claude Code exited without returning a response: ${stderrTail.trim().slice(0, 400)}`
                : "Claude Code exited cleanly without returning a response.",
            ),
          });
          return;
        }

        if (!sawStreamDelta && finalText.length > 0) {
          enqueue({
            kind: "model.stream.delta",
            content: finalText,
            metadata: { source: "claude-code.final", providerId },
          });
        }

        if (turnSessionId !== undefined && isValidClaudeSessionId(turnSessionId)) {
          rememberSession(agentId, {
            sessionId: turnSessionId,
            systemPromptHash,
            messageHashes: [
              ...fullBuilt.nonSystemHashes,
              hashTurnMessage("assistant", undefined, finalText.trim()),
            ],
          });
        } else {
          sessions.delete(agentId);
        }

        const response: ModelResponse = {
          content: finalText,
          ...(resultEvent?.usage !== undefined ? { usage: resultEvent.usage } : {}),
          ...(turnSessionId !== undefined
            ? { metadata: { sessionId: turnSessionId } as JsonObject }
            : {}),
        };
        enqueue({
          kind: "model.stream.completed",
          response,
          metadata: { providerId, api: "claude-code.cli" },
        });
        enqueue({ __done: true });
      });

      // Write the turn prompt to stdin and close it; swallow EPIPE if the child exited immediately.
      if (child.stdin !== null) {
        child.stdin.on("error", () => {});
        child.stdin.end(built.prompt);
      }

      for (;;) {
        if (queue.length === 0) {
          await new Promise<void>((resolve) => {
            wake = resolve;
          });
        }
        const item = queue.shift()!;
        if ("__done" in item) {
          if (item.error !== undefined) {
            throw item.error;
          }
          return;
        }
        yield item;
      }
    } finally {
      if (!finished) {
        aborted = true;
        sessions.delete(agentId);
        killChild();
      }
      // Keep `killTimer` armed until `close`/`error` fires so an unresponsive child still receives SIGKILL.
      cleanupTurnListeners();
    }
  }

  return {
    id: providerId,
    supports: ["text"],
    requestModel: model,
    billing: "paid",
    billingSource: "caller",
    route,
    stream: streamTurn,
    async generate(request: ModelRequest): Promise<ModelResponse> {
      let finalResponse: ModelResponse | undefined;
      let fallbackText = "";
      for await (const event of streamTurn(request)) {
        if (event.kind === "model.stream.delta" && typeof event.content === "string") {
          fallbackText += event.content;
        } else if (event.kind === "model.stream.completed" && event.response !== undefined) {
          finalResponse = event.response;
        }
      }
      return finalResponse ?? { content: fallbackText };
    },
  };
}

export type ClaudeCodeChatBackendResolution =
  | {
      readonly ok: true;
      readonly provider: ModelProvider;
      readonly model: string;
      readonly binaryPath: string;
    }
  | { readonly ok: false; readonly reason: string };

export interface ResolveClaudeCodeChatBackendOptions extends ClaudeCodePermissionOptions {
  readonly model?: string;
  readonly env: NodeJS.ProcessEnv;
  readonly cwd?: string;
  readonly explicitPath?: string;
  readonly totalTimeoutMs?: number;
  readonly locateClaudeCode?: () => ClaudeCodeBinaryLookup;
  readonly spawnImpl?: ClaudeCodeSpawnFn;
}

/** Resolve `--backend claude-code` into a live streaming `ModelProvider`, or a typed actionable failure. */
export async function resolveClaudeCodeChatBackend(
  options: ResolveClaudeCodeChatBackendOptions,
): Promise<ClaudeCodeChatBackendResolution> {
  const env = options.env;
  const found = locateBinary({
    env,
    ...(options.explicitPath !== undefined ? { explicitPath: options.explicitPath } : {}),
    ...(options.locateClaudeCode !== undefined
      ? { locateClaudeCode: options.locateClaudeCode }
      : {}),
  });
  if (!found.ok) {
    return { ok: false, reason: found.reason };
  }

  // Permission mode comes strictly from caller options (never env vars), matching code-worker policy.
  const rawPermission = options.permissionMode ?? CLAUDE_CODE_DEFAULT_PERMISSION_MODE;
  const permissionProblem = claudeCodePermissionModeProblem({
    permissionMode: rawPermission,
    ...(options.allowAcceptEdits !== undefined
      ? { allowAcceptEdits: options.allowAcceptEdits }
      : {}),
    ...(options.allowBypassPermissions !== undefined
      ? { allowBypassPermissions: options.allowBypassPermissions }
      : {}),
  });
  if (permissionProblem !== undefined) {
    return { ok: false, reason: permissionProblem };
  }

  const model = options.model?.trim() || CLAUDE_CODE_DEFAULT_MODEL;
  if (!isValidClaudeModel(model)) {
    return {
      ok: false,
      reason: `Invalid Claude Code model "${model.slice(0, 64)}": model names must start with an alphanumeric character and contain no whitespace or leading dashes.`,
    };
  }
  const loadedManaged = loadManagedSettings(env);
  if (loadedManaged.failClosed === true) {
    return {
      ok: false,
      reason: `Blocked by managed settings: managed settings failed closed (${loadedManaged.errors.join("; ") || "malformed admin file"}).`,
    };
  }
  const orgId = env["OMEGA_ORG_ID"]?.trim();
  const managedLogin = checkManagedLoginPolicy(loadedManaged.settings, {
    method: "oauth-browser",
    provider: "anthropic",
    ...(orgId !== undefined && orgId.length > 0 ? { orgId } : {}),
  });
  if (!managedLogin.allowed) {
    return { ok: false, reason: `Blocked by managed settings: ${managedLogin.reason}` };
  }
  const managedModel = checkManagedModelPolicy(loadedManaged.settings, model, "anthropic");
  if (!managedModel.allowed) {
    return { ok: false, reason: `Blocked by managed settings: ${managedModel.reason}` };
  }
  const provider = createClaudeCodeChatProvider({
    claudePath: found.path,
    model,
    cwd: options.cwd ?? process.cwd(),
    env,
    permissionMode: rawPermission,
    ...(options.allowAcceptEdits !== undefined
      ? { allowAcceptEdits: options.allowAcceptEdits }
      : {}),
    ...(options.allowBypassPermissions !== undefined
      ? { allowBypassPermissions: options.allowBypassPermissions }
      : {}),
    ...(options.totalTimeoutMs !== undefined ? { totalTimeoutMs: options.totalTimeoutMs } : {}),
    ...(options.spawnImpl !== undefined ? { spawnImpl: options.spawnImpl } : {}),
  });

  return { ok: true, provider, model, binaryPath: found.path };
}

/** Synchronous binary-only check (no subprocess) for cheap startup hints. */
export function claudeCodeBinaryPresent(env: NodeJS.ProcessEnv = process.env): boolean {
  return locateBinary({ env }).ok;
}

export { claudeCodeNotFoundMessage };
