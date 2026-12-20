import path from "node:path";
import {
  describeAnchoredPaths,
  execDeniedDisplayName,
  readableSecretEntries,
  relativeToRoot,
  FilePermissionStore,
  summarizePermissionGrant,
  summarizePermissionRequest,
  type JsonObject,
  type SandboxConfinementReport
} from "@omega/core";
import { slashToken, type ChatSlashCommand } from "../chat-slash-registry.js";
import {
  formatConfigStatus,
  formatPermissionsStatus,
  type ChatConfigStatusInput,
  type ChatPermissionsStatusInput
} from "./status-formatters.js";
import {
  buildWorkflowCockpitSummary,
  formatWorkflowCockpitSummary,
  type ChatWorkflowCockpitSummary
} from "./workflow-cockpit-summary.js";
import type { ChatWorkflowTurnReceipt } from "./workflow-turn-receipt.js";
import {
  chatRichEnabled,
  isEffortMode,
  isThemeMode,
  operatorSnapshot,
  parseBooleanToggle, formatFullScreenOnlyRefusal,
  type ChatOperatorState
} from "./operator-state.js";
import { CHAT_CONFINED_DELETE_PROGRAMS, CHAT_HOME_SECRET_DIRS, CHAT_SHELL_KERNEL_READABLE_ENV_VAR, chatConfinedDeletePosture, chatSandboxReceipt, ignoredChatKernelReadablePaths } from "./sandbox-policy.js";
import { normalizeChatEffortMode } from "./operator-effort.js";
import { applyFastModePosture, readEffortPosture, writeEffortPosture } from "./operator-effort-posture.js";
import { applyChatEffortSelection, applyChatFastSelection } from "./operator-effort-selection.js";
import type { ChatEffortRoute } from "./model-effort-profile.js";
import {
  mergeChatConfigs,
  pickChatConfig,
  projectChatConfigPath,
  readJsonFileSafely,
  userChatConfigPath
} from "./config.js";
import { CURRENT_CONFIG_VERSION, readConfigVersion } from "./config-migrations.js";
import {
  computeConfigForensics,
  configKeyValue,
  formatConfigWhy,
  formatDebugConfig,
  loadConfigHistory,
  type ConfigKeyLayer,
  type ConfigKeyProvenance
} from "./config-forensics.js";
import type { ChatCommandIo } from "./types.js";
import { writeOut } from "./utils.js";

const PERMISSIONS_READONLY_PROTOCOL = "omega-chat-permissions-readonly/v0";
const PERMISSIONS_BRIDGE_PROTOCOL = "omega-chat-permissions-bridge/v0";
const SANDBOX_STATUS_PROTOCOL = "omega-chat-sandbox-status/v0";
const PERMISSIONS_STORE_DEFAULT = ".omega/tool-permissions.json";

export interface ConfigSafetySlashCommandInput {
  readonly io: ChatCommandIo;
  readonly json: boolean;
  readonly buildConfigStatus: () => ChatConfigStatusInput;
  readonly buildPermissionsStatus: () => ChatPermissionsStatusInput;
  readonly operatorState?: ChatOperatorState;
  readonly rich?: boolean;
  readonly getLastWorkflowReceipt?: () => ChatWorkflowTurnReceipt | undefined;
  /** Original launch arguments, used only to name flag sources in `/config why`. */
  readonly launchArgs?: readonly string[];
  /** The model the session is on, so `effort=` and `fast=` land exactly what `/effort` and `/fast` would. */
  readonly getEffortRoute?: () => ChatEffortRoute | undefined;
}

export function createConfigSafetySlashCommands<Ctx>(
  input: ConfigSafetySlashCommandInput
): readonly ChatSlashCommand<Ctx>[] {
  const configCommand = (name: "/config" | "/settings" | "/debug-config", summary: string): ChatSlashCommand<Ctx> => ({
    name,
    summary,
    source: "builtin",
    match: (line) => slashToken(line) === name,
    acceptsArgs: true,
    run: (line) => {
      const parsed = parseConfigArgs(line, input.json, name);
      if (!parsed.ok) {
        writeOut(input.io, formatConfigSafetyArgumentError(line, parsed.token, parsed.args, parsed.json, name));
        return;
      }
      if (parsed.mode === "help") {
        writeOut(input.io, formatConfigHelp(name, parsed.json));
        return;
      }
      if (parsed.mode === "why") {
        writeOut(input.io, formatConfigWhy(buildConfigProvenance(input), parsed.key, parsed.json));
        return;
      }
      if (parsed.mode === "set") {
        if (input.operatorState === undefined) {
          writeOut(input.io, formatConfigSetError(line, name, parsed.assignments.map((assignment) => assignment.raw).join(" "), parsed.json, "setting-unavailable"));
          return;
        }
        const applied = applyConfigAssignments(input.operatorState, parsed.assignments, input.getEffortRoute?.());
        if (!applied.ok) {
          writeOut(input.io, formatConfigSetError(line, name, applied.assignment.raw, parsed.json, applied.reason));
          return;
        }
        writeOut(input.io, formatConfigSetReceipt({
          command: line.trim(),
          invokedAs: name,
          json: parsed.json,
          applied: applied.applied,
          state: input.operatorState,
          rich: input.rich ?? false
        }));
        return;
      }
      if (name === "/debug-config") {
        // W3-09 — forensics view: every layer + winner per key, plus the receipted change history.
        writeOut(input.io, renderDebugConfigForensics(input, parsed.json));
        return;
      }
      writeOut(input.io, formatConfigStatus({
        ...input.buildConfigStatus(),
        json: parsed.json,
        provenance: buildConfigProvenance(input),
        ...configSafetyWorkflowCockpit(input)
      }));
    }
  });

  return [
    configCommand("/config", "show effective non-secret chat config"),
    configCommand("/settings", "show effective settings (alias of /config)"),
    configCommand("/debug-config", "structured config/debug settings snapshot"),
    {
      name: "/permissions",
      aliases: ["/allowed-tools"],
      summary: "show sandbox, approval, and tool permission posture",
      source: "builtin",
      // W1-05: `/permissions rules` + `/permissions revoke <id>` belong to the durable approval-rules
      // surface (safety-controls-surface.ts), which registers LATER — decline those sub-forms here so
      // first-match resolution lets them dispatch.
      match: (line) => ["/permissions", "/allowed-tools"].includes(slashToken(line))
        && !/^\/permissions\s+(?:rules|revoke)(?:\s|$)/i.test(line.trim()),
      run: async (line) => {
        const parsed = parsePermissionsArgs(line, input.json);
        if (!parsed.ok) {
          writeOut(input.io, formatConfigSafetyArgumentError(line, parsed.token, parsed.args, parsed.json, "/permissions"));
          return;
        }
        const permissionsStatus = {
          ...input.buildPermissionsStatus(),
          json: parsed.json,
          ...configSafetyWorkflowCockpit(input)
        };
        if (parsed.action === "status") {
          writeOut(input.io, formatPermissionsStatus(permissionsStatus));
          return;
        }
        writeOut(input.io, await formatPermissionsReadOnlyBridge(permissionsStatus, parsed.action, line.trim()));
      }
    },
    {
      name: "/sandbox",
      summary: "show active workspace sandbox status - /sandbox [status|on|off]",
      acceptsArgs: true,
      source: "builtin",
      run: (line) => {
        const parsed = parseSandboxArgs(line, input.json);
        if (!parsed.ok) {
          writeOut(input.io, formatSandboxArgumentError(line, parsed.token, parsed.args, parsed.json));
          return;
        }
        writeOut(input.io, formatSandboxStatus({
          ...input.buildPermissionsStatus(),
          json: parsed.json,
          ...configSafetyWorkflowCockpit(input)
        }, parsed));
      }
    }
  ];
}

function configSafetyWorkflowCockpit(input: Pick<ConfigSafetySlashCommandInput, "getLastWorkflowReceipt">): {
  readonly workflow?: ChatWorkflowCockpitSummary;
} {
  const receipt = input.getLastWorkflowReceipt?.();
  return receipt !== undefined ? { workflow: buildWorkflowCockpitSummary(receipt) } : {};
}

/** Non-secret env vars that influence chat config resolution or file location (safe to echo). */
const CONFIG_ENV_VARS = [
  "OMEGA_HOME",
  "OMEGA_CHAT_COST_BUDGET_USD",
  "OMEGA_COST_BUDGET_USD",
  // No OMEGA_CHAT_TOKEN_BUDGET: nothing reads it; the token budget is `omega chat --token-budget <n>`.
  "NO_COLOR",
  "OMEGA_PROVIDERS_FILE"
] as const;

function collectConfigEnv(env: NodeJS.ProcessEnv): Record<string, string> {
  const out: Record<string, string> = {};
  for (const name of CONFIG_ENV_VARS) {
    const value = env[name];
    if (value !== undefined && value !== "") {
      out[name] = value.length > 80 ? `${value.slice(0, 77)}...` : value;
    }
  }
  return out;
}

/**
 * W3-09 — build the `/debug-config` provenance view from the same files/merge the loader uses.
 * Read-only: re-reads user + project config, replays `mergeChatConfigs` to recover safety-floor
 * clamps, treats the running effective values (which already reflect launch flags/env) as the top
 * layer, and joins the recorded change history. No model turn, no writes, no secret reads.
 */
function buildConfigProvenance(input: Pick<ConfigSafetySlashCommandInput, "io" | "buildConfigStatus" | "launchArgs">): readonly ConfigKeyProvenance[] {
  const status = input.buildConfigStatus();
  const env = input.io.env ?? process.env;
  const workspaceRoot = status.workspaceRoot;
  const userConfigPath = userChatConfigPath(env);
  const projectConfigPath = projectChatConfigPath(workspaceRoot);
  const projectRaw = readJsonFileSafely(projectConfigPath);
  const user = pickChatConfig(readJsonFileSafely(userConfigPath));
  const project = pickChatConfig(projectRaw);
  const merged = mergeChatConfigs(user, project);
  const floorKeys = new Set(
    merged.diagnostics
      .filter((diagnostic) => diagnostic.code === "safety-floor" && diagnostic.path !== undefined)
      .map((diagnostic) => diagnostic.path as string)
  );
  const operator = status.operator;
  const effective: Record<string, unknown> = {
    model: status.model,
    backend: status.backend,
    maxRetries: status.maxRetries,
    plain: status.config.plain,
    learning: status.learningEnabled,
    memoryBlocks: status.config.memoryBlocks,
    verifyGate: status.config.verifyGate,
    verifyMode: status.config.verifyMode,
    mcpDeferLoading: status.config.mcpDeferLoading,
    telemetry: status.config.telemetry,
    societyAuto: status.config.societyAuto,
    preactionDeny: status.preactionDeny,
    tokenBudget: status.sentinelTokenBudget ?? status.config.tokenBudget,
    costBudgetUsd: status.sentinelCostBudgetUsd ?? status.config.costBudgetUsd,
    thinking: operator.effort,
    permissionMode: operator.permissionMode,
    theme: operator.theme,
    statusline: operator.statusline,
    keymap: operator.keymap,
    vim: operator.vimMode,
    verbose: operator.verboseMode,
    raw: operator.rawMode,
    fast: operator.fastMode,
    effort: operator.effort,
    personality: operator.personality,
    style: operator.outputStyle,
    title: operator.title,
    goal: operator.goal,
    "instructions.maxFileChars": status.config.instructions?.maxFileChars,
    "instructions.maxTotalChars": status.config.instructions?.maxTotalChars
  };
  const effectiveSources: Record<string, ConfigKeyLayer | readonly ConfigKeyLayer[]> = {};
  const args = input.launchArgs ?? [];
  const flagValue = (flag: string): string | undefined => {
    const index = args.indexOf(flag);
    return index >= 0 ? args[index + 1] : undefined;
  };
  const runtimeSources = (key: string): readonly ConfigKeyLayer[] => {
    const layers: ConfigKeyLayer[] = [];
    const addEnv = (name: string): void => {
      const envValue = env[name];
      if (envValue !== undefined && envValue !== "") layers.push({ layer: "flags/env", value: envValue, source: name });
    };
    const addFlag = (flag: string): void => {
      const flagValueForKey = flagValue(flag);
      if (flagValueForKey !== undefined) layers.push({ layer: "flags/env", value: flagValueForKey, source: flag });
    };
    if (key === "model") {
      addEnv("OMEGA_MODEL");
      addFlag("--model");
    } else if (key === "backend") {
      addEnv("OMEGA_CHAT_LIVE");
      addFlag("--backend");
    } else if (key === "maxRetries") {
      addFlag("--max-retries");
    } else if (key === "tokenBudget") {
      addFlag("--token-budget");
    } else if (key === "costBudgetUsd") {
      addEnv("OMEGA_CHAT_COST_BUDGET_USD");
      addEnv("OMEGA_COST_BUDGET_USD");
    } else if (key === "thinking" || key === "effort") {
      addEnv("OMEGA_MODEL_EFFORT");
      addFlag("--effort");
    }
    return layers;
  };
  const defaults: Readonly<Record<string, unknown>> = {
    theme: "auto", statusline: true, keymap: "default", vim: false, verbose: false, raw: false,
    fast: false, effort: "medium", thinking: "medium", permissionMode: "default",
    personality: "default", style: "default", title: undefined, goal: undefined
  };
  const sessionKeys = new Set(["theme", "statusline", "keymap", "vim", "verbose", "raw", "fast", "effort", "thinking", "permissionMode", "personality", "style", "title", "goal"]);
  for (const [key, value] of Object.entries(effective)) {
    if (value === undefined) continue;
    const configured = configKeyValue(status.config, key);
    if (sessionKeys.has(key)) {
      if (value !== defaults[key] && value !== configured) {
        effectiveSources[key] = { layer: "session", value: String(value), source: `/${key === "effort" ? "effort" : "config"}` };
      }
      continue;
    }
    if (value !== configured) {
      const sources = runtimeSources(key);
      if (sources.length > 0) {
        effectiveSources[key] = sources;
      } else if (configured !== undefined) {
        effectiveSources[key] = { layer: "flags/env", value: String(value), source: "runtime override" };
      }
    }
  }
  const history = loadConfigHistory(workspaceRoot);
  return computeConfigForensics({
    user,
    project,
    merged: merged.config,
    floorKeys,
    effective,
    effectiveSources,
    userSource: userConfigPath,
    projectSource: projectConfigPath,
    history: history.entries
  });
}

function renderDebugConfigForensics(
  input: Pick<ConfigSafetySlashCommandInput, "io" | "buildConfigStatus" | "getLastWorkflowReceipt">,
  json: boolean
): string {
  const status = input.buildConfigStatus();
  const env = input.io.env ?? process.env;
  const workspaceRoot = status.workspaceRoot;
  const userConfigPath = userChatConfigPath(env);
  const projectConfigPath = projectChatConfigPath(workspaceRoot);
  const projectRaw = readJsonFileSafely(projectConfigPath);
  const historySnapshot = loadConfigHistory(workspaceRoot);
  const provenance = buildConfigProvenance(input);
  const projectTarget = projectRaw !== undefined && !Array.isArray(projectRaw)
    && projectRaw.chat !== null && typeof projectRaw.chat === "object" && !Array.isArray(projectRaw.chat)
    ? (projectRaw.chat as Record<string, unknown>)
    : (projectRaw as Record<string, unknown> | undefined);
  return formatDebugConfig(provenance, historySnapshot.entries, {
    workspaceRoot,
    userConfigPath,
    projectConfigPath,
    configVersion: readConfigVersion(projectTarget),
    currentVersion: CURRENT_CONFIG_VERSION,
    historyChainOk: historySnapshot.chainOk,
    envLayer: collectConfigEnv(env)
  }, json);
}

type PermissionsReadOnlyAction = "queue" | "grants";
type PermissionsAction = "status" | PermissionsReadOnlyAction;

function parsePermissionsArgs(
  line: string,
  globalJson: boolean
): { readonly ok: true; readonly json: boolean; readonly action: PermissionsAction } | {
  readonly ok: false;
  readonly json: boolean;
  readonly token: string;
  readonly args: string;
} {
  const args = line.trim().split(/\s+/).slice(1);
  const json = globalJson || args.includes("--json");
  const extras = args.filter((arg) => arg !== "--json");
  if (extras.length === 0) {
    return { ok: true, json, action: "status" };
  }
  if (extras.length === 1 && extras[0] === "status") {
    return { ok: true, json, action: "status" };
  }
  if (extras.length === 1 && (extras[0] === "queue" || extras[0] === "grants")) {
    return { ok: true, json, action: extras[0] };
  }
  return {
    ok: false,
    json,
    token: slashToken(line) || "/permissions",
    args: args.join(" ")
  };
}

interface ConfigAssignment {
  readonly raw: string;
  readonly key: string;
  readonly value: string;
}

type ParsedConfigArgs =
  | { readonly ok: true; readonly json: boolean; readonly mode: "status" | "help" }
  | { readonly ok: true; readonly json: boolean; readonly mode: "why"; readonly key: string }
  | { readonly ok: true; readonly json: boolean; readonly mode: "set"; readonly assignments: readonly ConfigAssignment[] }
  | { readonly ok: false; readonly json: boolean; readonly token: string; readonly args: string };

function parseConfigArgs(
  line: string,
  globalJson: boolean,
  fallbackToken: string
): ParsedConfigArgs {
  const args = line.trim().split(/\s+/).slice(1);
  const json = globalJson || args.includes("--json");
  const extras = args.filter((arg) => arg !== "--json");
  if (extras.length === 0) {
    return { ok: true, json, mode: "status" };
  }
  if (extras.length === 1 && (extras[0] === "--help" || extras[0] === "help")) {
    return { ok: true, json, mode: "help" };
  }
  if ((fallbackToken === "/config" || fallbackToken === "/settings") && extras[0]?.toLowerCase() === "why" && extras.length === 2) {
    return { ok: true, json, mode: "why", key: extras[1]! };
  }
  if (fallbackToken === "/config" || fallbackToken === "/settings") {
    const assignments = extras.map(parseConfigAssignment);
    if (assignments.every((assignment): assignment is ConfigAssignment => assignment !== undefined)) {
      return { ok: true, json, mode: "set", assignments };
    }
  }
  return {
    ok: false,
    json,
    token: slashToken(line) || fallbackToken,
    args: args.join(" ")
  };
}

function parseConfigAssignment(raw: string): ConfigAssignment | undefined {
  const separator = raw.indexOf("=");
  if (separator <= 0) {
    return undefined;
  }
  const key = raw.slice(0, separator).trim().toLowerCase();
  const value = raw.slice(separator + 1).trim();
  return key.length > 0 && value.length > 0 ? { raw, key, value } : undefined;
}

const CONFIG_HELP_PROTOCOL = "omega-chat-config-help/v0";
const CONFIG_SET_PROTOCOL = "omega-chat-config-set/v0";
const CONFIG_SET_KEYS = [
  "theme",
  "statusline",
  // `keymap` and `vim` are refused in line mode (no vim editing): see applyConfigAssignments.
  "raw",
  "verbose",
  "fast",
  "effort",
  "thinking",
  "personality",
  "style",
  "output-style",
  "title",
  "goal"
] as const;

type ConfigSetReason =
  | "setting-unavailable"
  | "unknown-key"
  | "invalid-value"
  | "full-screen-terminal-only";

function applyConfigAssignments(
  state: ChatOperatorState,
  assignments: readonly ConfigAssignment[],
  route?: ChatEffortRoute
): { readonly ok: true; readonly applied: Record<string, unknown> } | { readonly ok: false; readonly assignment: ConfigAssignment; readonly reason: ConfigSetReason } {
  const applied: Record<string, unknown> = {};
  // OT-FIX-TUI-2 — refused before any key of the line is applied, so a refused line changes nothing.
  const refused = assignments.find((assignment) => assignment.key === "vim" || assignment.key === "keymap");
  if (refused !== undefined) return { ok: false, assignment: refused, reason: "full-screen-terminal-only" };
  for (const assignment of assignments) {
    const result = applyConfigAssignment(state, assignment, route);
    if (!result.ok) {
      return result;
    }
    Object.assign(applied, result.applied);
  }
  return { ok: true, applied };
}

function applyConfigAssignment(
  state: ChatOperatorState,
  assignment: ConfigAssignment,
  route?: ChatEffortRoute
): { readonly ok: true; readonly applied: Record<string, unknown> } | { readonly ok: false; readonly assignment: ConfigAssignment; readonly reason: ConfigSetReason } {
  const value = assignment.value.trim();
  const lower = value.toLowerCase();
  switch (assignment.key) {
    case "theme":
      if (!isThemeMode(lower)) return { ok: false, assignment, reason: "invalid-value" };
      state.theme = lower;
      return { ok: true, applied: { theme: state.theme } };
    case "statusline": {
      const parsed = parseBooleanToggle(lower, state.statusline);
      if (parsed === undefined) return { ok: false, assignment, reason: "invalid-value" };
      state.statusline = parsed;
      return { ok: true, applied: { statusline: state.statusline } };
    }
    // OT-FIX-TUI-2 — `keymap` and `vim` never reach this switch: line mode has no vim editing, so
    // applyConfigAssignments refuses them first, with the error that names what honours them (the
    // full-screen terminal's /vim and /keymap, and the config keys terminalPreferences.vimMode / .keymap).
    // They used to set operatorState.keymap / vimMode, which only /status and the status line read. The
    // full-screen terminal answers `/config vim=|keymap=` itself (tui/slash.ts resolveTuiConfigAssignment).
    case "raw": {
      const parsed = parseBooleanToggle(lower, state.rawMode);
      if (parsed === undefined) return { ok: false, assignment, reason: "invalid-value" };
      state.rawMode = parsed;
      return { ok: true, applied: { rawMode: state.rawMode } };
    }
    case "verbose": {
      const parsed = parseBooleanToggle(lower, state.verboseMode);
      if (parsed === undefined) return { ok: false, assignment, reason: "invalid-value" };
      state.verboseMode = parsed;
      return { ok: true, applied: { verboseMode: state.verboseMode } };
    }
    case "fast": {
      const parsed = parseBooleanToggle(lower, state.fastMode);
      if (parsed === undefined) return { ok: false, assignment, reason: "invalid-value" };
      // GATE-RW-204: the same selection the `/fast` slash command makes, so the two surfaces cannot drift —
      // the route's fast tier where it has one, else steering that hands the displaced effort back.
      const selection = applyChatFastSelection(state, parsed, route);
      return {
        ok: true,
        applied: selection.kind === "tier"
          ? { fastTier: selection.on, effort: state.effort }
          : { fastMode: state.fastMode, effort: state.effort }
      };
    }
    case "effort": {
      const effort = normalizeConfigEffort(lower);
      if (effort === undefined) return { ok: false, assignment, reason: "invalid-value" };
      const selection = applyChatEffortSelection(state, effort, route);
      return {
        ok: true,
        applied: {
          effort: state.effort,
          fastMode: state.fastMode,
          ...(selection.model !== undefined ? { model: selection.model, effectiveEffort: selection.applied ?? "none" } : {})
        }
      };
    }
    case "thinking": {
      const parsed = parseBooleanToggle(lower, state.effort !== "fast");
      if (parsed === undefined) return { ok: false, assignment, reason: "invalid-value" };
      // `thinking=off` IS fast mode by another name, so it goes through the same hold/restore.
      writeEffortPosture(state, applyFastModePosture(readEffortPosture(state), !parsed));
      if (parsed) delete state.fastSteering;
      else state.fastSteering = true;
      return { ok: true, applied: { thinking: parsed, fastMode: state.fastMode, effort: state.effort } };
    }
    case "personality":
      state.personality = lower === "default" ? "default" : value.slice(0, 120);
      return { ok: true, applied: { personality: state.personality } };
    case "style":
    case "output-style":
      // The output style is its own setting (it used to overwrite the personality).
      state.outputStyle = lower === "default" ? "default" : value.slice(0, 120);
      return { ok: true, applied: { outputStyle: state.outputStyle } };
    case "title":
      state.title = /^(clear|reset|none|untitled)$/iu.test(value) ? undefined : value.slice(0, 120);
      return { ok: true, applied: { title: state.title ?? "untitled" } };
    case "goal":
      state.goal = /^(clear|reset|none|off|cancel)$/iu.test(value) ? undefined : value.slice(0, 500);
      return { ok: true, applied: { goal: state.goal ?? "none" } };
    default:
      return { ok: false, assignment, reason: "unknown-key" };
  }
}

function normalizeConfigEffort(value: string): ChatOperatorState["effort"] | undefined {
  return isEffortMode(value) ? normalizeChatEffortMode(value) : undefined;
}

function formatConfigHelp(command: string, json: boolean): string {
  const examples = [
    `${command} --json`,
    `${command} why model`,
    `${command} theme=plain statusline=false --json`,
    `${command} thinking=false effort=low --json`,
    "/theme auto",
    "/statusline off",
    "/title Focus"
  ];
  const payload = {
    protocol: CONFIG_HELP_PROTOCOL,
    command: `${command} --help`,
    settable: CONFIG_SET_KEYS,
    aliases: { settings: "/settings --help" },
    examples,
    safety: configSetSafety()
  };
  if (json) {
    return `${JSON.stringify({ configHelp: payload })}\n`;
  }
  return [
    "",
    "  Config settings",
    `  Settable: ${CONFIG_SET_KEYS.join(", ")}`,
    `  Try: ${examples.slice(0, 4).join(" | ")}`,
    "  Why: /config why <key> explains the winning source and overridden layers",
    "  Safety: session-local, no model turn, no shell, no network, no secret read",
    ""
  ].join("\n");
}

function formatConfigSetReceipt(input: {
  readonly command: string;
  readonly invokedAs: string;
  readonly json: boolean;
  readonly applied: Record<string, unknown>;
  readonly state: ChatOperatorState;
  readonly rich: boolean;
}): string {
  const payload = {
    protocol: CONFIG_SET_PROTOCOL,
    command: input.command,
    invokedAs: input.invokedAs,
    ok: true,
    applied: input.applied,
    operator: operatorSnapshot(input.state),
    richRendering: chatRichEnabled(input.rich, input.state),
    safety: configSetSafety()
  };
  if (input.json) {
    return `${JSON.stringify({ configSet: payload })}\n`;
  }
  const applied = Object.entries(input.applied).map(([key, value]) => `${key}=${String(value)}`).join(" · ");
  return `\n  config updated: ${applied}\n`;
}

function formatConfigSetError(line: string, token: string, args: string, json: boolean, reason: ConfigSetReason): string {
  if (reason === "full-screen-terminal-only") {
    // The named line-mode refusal of vim= / keymap=, shared with line-mode /vim and /keymap.
    return formatFullScreenOnlyRefusal(line, { token, args: line.trim().split(/\s+/).slice(1), json }, /^vim=/i.test(args) ? "vim" : "keymap");
  }
  const detail = reason === "setting-unavailable"
    ? "config setting requires operator state"
    : reason === "unknown-key"
      ? "unknown config key"
      : "invalid config value";
  const error = {
    protocol: "omega-chat-command-error/v0",
    input: line.trim(),
    token,
    reason,
    args,
    detail,
    valid: ["--json", "--help", ...CONFIG_SET_KEYS.map((key) => `${key}=<value>`)],
    examples: [`${token} --help`, `${token} theme=plain statusline=false --json`, `${token} thinking=false --json`],
    next: {
      help: `${token} --help`,
      commandsJson: `/commands ${token.slice(1)} --json`
    }
  };
  if (json) {
    return `${JSON.stringify({ commandError: error })}\n`;
  }
  return [
    "",
    `  Command not run: ${token} ${detail}.`,
    `  Arguments: ${args}`,
    `  Try: ${error.examples.join(" | ")}`,
    `  Search: /help ${token.slice(1)}`,
    ""
  ].join("\n");
}

function configSetSafety(): Record<string, boolean> {
  return {
    sessionLocal: true,
    writes: false,
    startsServer: false,
    readsSecrets: false,
    liveNetwork: false,
    commandExecution: false,
    modelTurn: false
  };
}

type SandboxAction = "status" | "request-on" | "request-off";

interface ParsedSandboxArgs {
  readonly ok: true;
  readonly json: boolean;
  readonly action: SandboxAction;
  readonly sourceCommand: string;
  readonly requestedMode?: "on" | "off";
}

function parseSandboxArgs(
  line: string,
  globalJson: boolean
): ParsedSandboxArgs | {
  readonly ok: false;
  readonly json: boolean;
  readonly token: string;
  readonly args: string;
} {
  const args = line.trim().split(/\s+/).slice(1);
  const json = globalJson || args.includes("--json");
  const extras = args.filter((arg) => arg !== "--json");
  if (extras.length === 0 || (extras.length === 1 && extras[0] === "status")) {
    return { ok: true, json, action: "status", sourceCommand: line.trim() || "/sandbox" };
  }
  if (extras.length === 1 && (extras[0] === "on" || extras[0] === "off")) {
    return {
      ok: true,
      json,
      action: extras[0] === "on" ? "request-on" : "request-off",
      sourceCommand: line.trim() || "/sandbox",
      requestedMode: extras[0]
    };
  }
  return {
    ok: false,
    json,
    token: slashToken(line) || "/sandbox",
    args: args.join(" ")
  };
}

function formatConfigSafetyArgumentError(
  line: string,
  token: string,
  args: string,
  json: boolean,
  fallbackToken: string
): string {
  const command = token || fallbackToken;
  const helpToken = command.slice(1);
  const error = {
    protocol: "omega-chat-command-error/v0",
    input: line.trim(),
    token: command,
    reason: "unexpected-arguments",
    args,
    valid: isPermissionsToken(command)
      ? ["--json", "status --json", "queue --json", "grants --json"]
      : isConfigToken(command)
        ? ["--json", "--help", "why <key>", "key=value"]
        : ["--json"],
    examples: isPermissionsToken(command)
      ? permissionsExamples(command)
      : isConfigToken(command)
        ? [`${command} --json`, `${command} --help`, `${command} why model`, `${command} theme=plain statusline=false --json`]
        : [`${fallbackToken} --json`]
  };
  if (json) {
    return `${JSON.stringify({ commandError: error })}\n`;
  }
  return [
    "",
    isPermissionsToken(command)
      ? `  Command not run: ${command} only accepts --json, status --json, queue --json, or grants --json.`
      : isConfigToken(command)
        ? `  Command not run: ${command} only accepts --json, --help, or key=value settings.`
        : `  Command not run: ${command} only accepts --json.`,
    `  Extra arguments: ${args}`,
    isPermissionsToken(command)
      ? `  Try: ${permissionsExamples(command).join(" | ")}`
      : isConfigToken(command)
        ? `  Try: ${command} --json | ${command} --help | ${command} theme=plain statusline=false --json`
        : `  Try: ${fallbackToken} --json`,
    `  Search: /help ${helpToken}`,
    ""
  ].join("\n");
}

function formatSandboxArgumentError(
  line: string,
  token: string,
  args: string,
  json: boolean
): string {
  const error = {
    protocol: "omega-chat-command-error/v0",
    input: line.trim(),
    token: token || "/sandbox",
    reason: "unexpected-arguments",
    args,
    valid: ["--json", "status --json", "on --json", "off --json"],
    examples: ["/sandbox --json", "/sandbox status --json", "/sandbox off --json"]
  };
  if (json) {
    return `${JSON.stringify({ commandError: error })}\n`;
  }
  return [
    "",
    "  Command not run: /sandbox only accepts status, on, off, or --json.",
    `  Extra arguments: ${args}`,
    "  Try: /sandbox --json | /sandbox status --json | /sandbox off --json",
    "  Search: /help sandbox",
    ""
  ].join("\n");
}

function isPermissionsToken(command: string): boolean {
  return command === "/permissions" || command === "/allowed-tools";
}

function isConfigToken(command: string): boolean {
  return command === "/config" || command === "/settings";
}

function permissionsExamples(command: string): string[] {
  const token = isPermissionsToken(command) ? command : "/permissions";
  return [`${token} --json`, `${token} status --json`, `${token} queue --json`, `${token} grants --json`];
}

function formatSandboxStatus(input: ChatPermissionsStatusInput, parsed: ParsedSandboxArgs): string {
  const readOnlyTools = input.tools
    .filter((tool) => tool.annotations?.readOnly === true)
    .map((tool) => tool.name)
    .sort();
  const mutatingTools = input.tools
    .filter((tool) => tool.annotations?.readOnly !== true)
    .map((tool) => tool.name)
    .sort();
  const mcpTools = [...input.mcpToolNames].sort();
  // Derived from the live sandbox policy, never restated by hand: `writableRoots`/`readRoots` are
  // the FILE-TOOL claim, and a spawned shell honours a different (weaker) boundary. `enforcement`
  // is the part that says so, and it is what a reader must believe when the two disagree.
  const { enforcement: confinement, tempDirectory, networkNone } = chatSandboxReceipt(
    input.workspaceRoot,
    input.operator.extraReadDirs,
    input.networkHost !== undefined ? { networkHost: input.networkHost } : {}
  );
  const receipt = {
    protocol: SANDBOX_STATUS_PROTOCOL,
    command: "/sandbox --json",
    sourceCommand: parsed.sourceCommand,
    status: "enabled",
    workspaceRoot: input.workspaceRoot,
    // File-tool claim only. See `enforcement.shell` for what a shell command can actually reach.
    writableRoots: [input.workspaceRoot],
    readRoots: [input.workspaceRoot, ...input.operator.extraReadDirs],
    claimScope: "file-tools",
    enforcement: confinement,
    extraReadDirs: input.operator.extraReadDirs,
    deniedCommands: [...input.deniedCommands],
    // `rm` is on the denylist, but while the shell is kernel-confined it is ASKED every time instead.
    ...(input.deniedCommands.some((command) => CHAT_CONFINED_DELETE_PROGRAMS.includes(command))
      ? {
          confinedDelete: {
            programs: [...CHAT_CONFINED_DELETE_PROGRAMS],
            posture: confinement.shell.writeConfinement === "enforced" ? "ask-every-time" : "refused",
            detail: chatConfinedDeletePosture(confinement.shell.writeConfinement === "enforced")
          }
        }
      : {}),
    forbiddenPaths: [...input.forbiddenPaths],
    approvalGate: {
      enabled: true,
      threshold: "high",
      shell: "low/moderate auto; high/critical ask or fail-closed",
      fileEdits: "interactive diff review; non-interactive requires explicit confirmation",
      irreversibleDeletes: "always gated; fail-closed without approval",
      preactionDeny: input.preactionDeny,
      sessionApprovals: input.operator.approvedCommands
    },
    tools: {
      readOnly: readOnlyTools,
      writesOrActs: mutatingTools,
      mcp: mcpTools
    },
    ...(input.workflow !== undefined ? { workflow: input.workflow } : {}),
    requestedMode: parsed.requestedMode,
    request: parsed.requestedMode === undefined
      ? undefined
      : {
          kind: "mode",
          requested: parsed.requestedMode,
          applied: false,
          reason: parsed.requestedMode === "off"
            ? "A running governed chat cannot weaken or disable its sandbox from inside chat."
            : "Sandbox is already enabled for this running chat; startup/config controls own mode changes."
        },
    // The session's temp directory, which `enforcement.shell.writableRoots` lists only once a command made it.
    tempDirectory,
    // Whether a local sandbox holds network "none" on this host (the omega init project's setting), and the fix.
    networkNone,
    commands: {
      status: "/sandbox --json",
      permissions: "/permissions --json",
      queue: "/permissions queue --json",
      grants: "/permissions grants --json",
      addReadDir: "/sandbox-add-read-dir <path>",
      config: "/config --json"
    },
    next: parsed.requestedMode === "off"
      ? ["/permissions --json", "/config --json", "/commands sandbox --json"]
      : ["/permissions --json", "/sandbox-add-read-dir <path>", "/permissions queue --json", "/permissions grants --json"],
    safety: {
      readOnly: true,
      commandExecution: false,
      sandboxMutation: false,
      approvalMutation: false,
      writes: false,
      startsServer: false,
      readsSecrets: false,
      liveNetwork: false,
      modelTurn: false
    }
  };
  const compactReceipt = Object.fromEntries(Object.entries(receipt).filter(([, value]) => value !== undefined));
  if (input.json) {
    return `${JSON.stringify({ sandbox: compactReceipt })}\n`;
  }
  return [
    "",
    "  sandbox:",
    "    status           : enabled",
    `    workspace root   : ${input.workspaceRoot}`,
    `    file tools       : confined to ${input.workspaceRoot} (read + write)`,
    ...(confinement.shell.writeConfinement === "enforced"
      ? [
          `    shell writes     : confined by ${confinement.shell.mechanism} to ${confinement.shell.writableRoots.join(", ")}${tempDirectory.mode === "private" ? `, plus a temp directory of the session's own under ${tempDirectory.parent ?? "the OS temp directory"} ($TMPDIR)` : ""}`,
          ...kernelRuleLines(confinement, input.workspaceRoot),
          "    shell reads      : NOT CONFINED beyond those — a command can read any other file this user can read"
        ]
      : ownField(confinement.shell, "mountNamespace")?.enforced === true
        ? [
            "    shell            : PARTIALLY CONFINED — Linux mount + PID namespaces hide home credential stores; writes outside the workspace and network remain unconfined",
            `    shell reads      : home credential stores hidden (${CHAT_HOME_SECRET_DIRS.map((entry) => `~/${entry}`).join(", ")}); other user-readable files remain readable`,
            "    shell writes     : NOT kernel-confined — a command can write anywhere this user can write",
            "    text guard       : still applies — it refuses a command line that names a protected path",
            "    protected paths  : Linux mount namespace hides home credential stores + text guard checks command lines"
          ]
        : [
            "    shell            : NOT CONFINED — a command can read AND write outside these roots",
            `    ↳ why            : ${confinement.shell.reason ?? "no OS confinement mechanism available"}`,
            `    shell reads      : NOT kernel-confined — a command can read any file this user can read, the home credential stores (${CHAT_HOME_SECRET_DIRS.map((entry) => `~/${entry}`).join(", ")}) included`,
            "    shell writes     : NOT kernel-confined — a command can write anywhere this user can write",
            "    text guard       : still applies — it refuses a command line that names a protected path; a program that starts another program (git, make, npm scripts, python -c) can reach them",
            "    protected paths  : text guard only — it checks the command line, not what a started program opens"
          ]),
    ...(ownField(confinement, "network") !== undefined ? [`    network          : ${ownField(confinement, "network")!.summary.replace(/^network: /u, "")}`] : []),
    ...(networkNone.enforceable ? [] : [`    network "none"   : ${networkNone.summary.replace(/^network "none": /u, "")}`]),
    `    extra read dirs  : ${input.operator.extraReadDirs.length > 0 ? input.operator.extraReadDirs.join(", ") : "none"}`,
    `    forbidden paths  : ${input.forbiddenPaths.join(", ")}`,
    `    denied commands  : ${input.deniedCommands.join(", ")}`,
    ...(input.deniedCommands.some((command) => CHAT_CONFINED_DELETE_PROGRAMS.includes(command))
      ? [`    ↳ rm             : ${chatConfinedDeletePosture(confinement.shell.writeConfinement === "enforced")}`]
      : []),
    `    approval gate    : on · preaction-deny ${input.preactionDeny ? "on" : "off"} · session approvals ${input.operator.approvedCommands.length}`,
    ...(input.workflow !== undefined ? [`    workflow         : ${formatWorkflowCockpitSummary(input.workflow)}`] : []),
    ...(parsed.requestedMode !== undefined
      ? [`    requested mode   : ${parsed.requestedMode} (not applied)`]
      : []),
    "    next             : /permissions --json | /sandbox-add-read-dir <path> | /permissions queue --json",
    ""
  ].join("\n");
}

/**
 * The kernel rules as `/sandbox` rows: what a spawned command cannot do whatever program asks, and the
 * denylisted programs deliberately left to the text guard (with why). Names relative to the workspace.
 * The toolchain-config paths (`.env`, `secrets`) are listed under `no write` and explained on their
 * own rows: the kernel lets every program read them, the text guard refuses only a line that names
 * them, and the caveat rows say what that leaves open. An `OMEGA_SHELL_KERNEL_READABLE` entry that
 * had no effect is listed as ignored, with why.
 */
function kernelRuleLines(confinement: SandboxConfinementReport, workspaceRoot: string): string[] {
  const rules = confinement.shell.kernelRules;
  if (rules === undefined) return [];
  const rel = (entries: readonly string[]): string => relativeToRoot(entries, workspaceRoot);
  const readable = readableSecretEntries(rules);
  const ignored = ignoredChatKernelReadablePaths(workspaceRoot);
  const writeOnly = [...rules.toolchainConfigPaths, ...rules.statePaths];
  const readsFor = [
    ...(rules.statePaths.length > 0 ? ["git status/diff/log"] : []),
    ...(rules.toolchainConfigPaths.length > 0 ? ["dotenv loaders"] : [])
  ];
  const toolchain = rel(rules.toolchainConfigPaths);
  return [
    ...(rules.secretPaths.length > 0 ? [`    kernel: no read  : ${rel(rules.secretPaths)} (contents; also no write) — whatever program asks`] : []),
    ...(readable.length > 0 ? [`    kernel: read ok  : ${readable.map((entry) => `${entry.entry} (${entry.reason}; writes still denied)`).join(", ")}`] : []),
    ...(ignored.length > 0 ? [`    kernel: ignored  : ${ignored.map((entry) => `${entry.entry} (${entry.reason})`).join(", ")} — named in ${CHAT_SHELL_KERNEL_READABLE_ENV_VAR}; only a secret entry is downgraded`] : []),
    ...((confinement.shell.unconfinedHomeStores ?? []).length > 0 ? [`    kernel: not denied: ${confinement.shell.unconfinedHomeStores!.map((entry) => `~/${entry.store} (${entry.reason === "holds-workspace" ? "holds the workspace" : "unsafe path"})`).join(", ")} — home credential store(s) the kernel could not safely deny`] : []),
    ...(writeOnly.length > 0 ? [`    kernel: no write : ${rel(writeOnly)} — whatever program asks (reads allowed: ${readsFor.join(" and ")} work)`] : []),
    ...(rules.toolchainConfigPaths.length > 0
      ? [
          `    ↳ toolchain cfg  : ${toolchain} — the model cannot name them (text guard); programs the toolchain starts can read them; nothing can write them`,
          `    ↳ caveat         : the text guard sees names only — a command that reads the tree without naming them (grep -r ., rg -uu, find -exec, tar, cp -R, a script or test the model wrote) reads ${toolchain} and can print them`,
          "    ↳ unprompted     : chat runs such a line without asking when it rates low; an inline interpreter you approve (python3 -c, node -e) is one more way"
        ]
      : []),
    ...(rules.anchoredPaths.length > 0 ? [`    kernel: no move  : ${describeAnchoredPaths(rules, workspaceRoot)} — renaming or deleting it would carry the protected paths out from under these rules`] : []),
    ...(rules.execDeniedPrograms.length > 0 ? [`    kernel: no exec  : ${rules.execDeniedPrograms.map(execDeniedDisplayName).join(", ")} — by name, anywhere on disk`] : []),
    ...rules.textGuardOnlyPrograms.map((entry) => `    text guard only  : ${entry.program} — ${entry.reason}`)
  ];
}

async function formatPermissionsReadOnlyBridge(
  input: ChatPermissionsStatusInput,
  action: PermissionsReadOnlyAction,
  sourceCommand: string
): Promise<string> {
  const path = permissionStorePath(input.workspaceRoot);
  const store = new FilePermissionStore(path);
  const safety = permissionsBridgeSafety(input);
  const commands = permissionBridgeCommands(path);
  const session = permissionBridgeSession(input);
  const bridge = permissionBridge(action, sourceCommand, path, commands);
  const next = permissionsBridgeNext(action);
  if (action === "queue") {
    const permissions = (await store.listRequests({ status: "pending" })).map(summarizePermissionRequest);
    const receipt = {
      protocol: PERMISSIONS_READONLY_PROTOCOL,
      sourceCommand,
      kind: "queue",
      path,
      status: "pending",
      count: permissions.length,
      permissions,
      commands,
      bridge,
      next,
      session,
      safety,
      ...(input.workflow !== undefined ? { workflow: input.workflow } : {})
    };
    if (input.json) {
      return `${JSON.stringify({ permissionsQueue: receipt })}\n`;
    }
    return formatPermissionsReadOnlyHuman("queue", receipt);
  }

  const grants = (await store.listGrants({ status: "active" })).map(summarizePermissionGrant);
  const receipt = {
    protocol: PERMISSIONS_READONLY_PROTOCOL,
    sourceCommand,
    kind: "grants",
    path,
    status: "active",
    count: grants.length,
    grants,
    commands,
    bridge,
    next,
    session,
    safety,
    ...(input.workflow !== undefined ? { workflow: input.workflow } : {})
  };
  if (input.json) {
    return `${JSON.stringify({ permissionsGrants: receipt })}\n`;
  }
  return formatPermissionsReadOnlyHuman("grants", receipt);
}

function permissionStorePath(workspaceRoot: string): string {
  return path.join(workspaceRoot, PERMISSIONS_STORE_DEFAULT);
}

function permissionBridgeCommands(storePath: string): {
  readonly queue: string;
  readonly grants: string;
  readonly watchOnce: string;
  readonly approveExternalOnly: string;
  readonly rejectExternalOnly: string;
} {
  const quoted = shellArg(storePath);
  return {
    queue: `omega permissions list --permission-store ${quoted} --status pending --json`,
    grants: `omega permissions grants --permission-store ${quoted} --json`,
    watchOnce: "omega permissions watch --once --json",
    approveExternalOnly: `omega permissions approve <permissionId> --permission-store ${quoted} --json`,
    rejectExternalOnly: `omega permissions reject <permissionId> --permission-store ${quoted} --json`
  };
}

function permissionBridge(
  action: PermissionsReadOnlyAction,
  sourceCommand: string,
  storePath: string,
  commands: ReturnType<typeof permissionBridgeCommands>
): JsonObject {
  const topLevelCommand = action === "queue" ? commands.queue : commands.grants;
  return {
    protocol: PERMISSIONS_BRIDGE_PROTOCOL,
    command: action === "queue" ? "/permissions queue --json" : "/permissions grants --json",
    sourceCommand,
    kind: action,
    permissionStore: storePath,
    topLevelCommand,
    topLevelCommandNotRun: true,
    mode: "read-only-permission-store-inspection",
    chatExecutes: "permission-store-read",
    approvalsOrRejections: false,
    watchLoopStarted: false,
    commandExecution: false
  };
}

function permissionsBridgeNext(action: PermissionsReadOnlyAction): readonly string[] {
  return action === "queue"
    ? ["/permissions grants --json", "/permissions --json", "/commands permissions --json"]
    : ["/permissions queue --json", "/permissions --json", "/commands permissions --json"];
}

function permissionsBridgeSafety(input: ChatPermissionsStatusInput): {
  readonly readsPermissionStore: true;
  readonly writes: false;
  readonly watchLoop: false;
  readonly approvalsOrRejections: false;
  readonly secretValuesPrinted: false;
  readonly liveNetwork: false;
  readonly modelTurn: false;
  readonly commandExecution: false;
  readonly topLevelCommandNotRun: true;
  readonly preactionDeny: boolean;
} {
  return {
    readsPermissionStore: true,
    writes: false,
    watchLoop: false,
    approvalsOrRejections: false,
    secretValuesPrinted: false,
    liveNetwork: false,
    modelTurn: false,
    commandExecution: false,
    topLevelCommandNotRun: true,
    preactionDeny: input.preactionDeny
  };
}

function permissionBridgeSession(input: ChatPermissionsStatusInput): {
  readonly workspace: string;
  readonly sandboxWritableRoot: string;
  readonly deniedCommands: readonly string[];
  readonly forbiddenPaths: readonly string[];
  readonly sessionApprovals: readonly string[];
  readonly extraReadDirs: readonly string[];
} {
  return {
    workspace: input.workspaceRoot,
    sandboxWritableRoot: input.workspaceRoot,
    deniedCommands: [...input.deniedCommands],
    forbiddenPaths: [...input.forbiddenPaths],
    sessionApprovals: [...input.operator.approvedCommands],
    extraReadDirs: [...input.operator.extraReadDirs]
  };
}

function formatPermissionsReadOnlyHuman(kind: PermissionsReadOnlyAction, receipt: {
  readonly path: string;
  readonly count: number;
  readonly permissions?: readonly JsonObject[];
  readonly grants?: readonly JsonObject[];
  readonly commands: ReturnType<typeof permissionBridgeCommands>;
  readonly session: ReturnType<typeof permissionBridgeSession>;
  readonly workflow?: ChatWorkflowCockpitSummary;
}): string {
  const rows = kind === "queue" ? receipt.permissions ?? [] : receipt.grants ?? [];
  const noun = kind === "queue" ? "pending request" : "active grant";
  const body = rows.slice(0, 20).map((row) => {
    const id = String(row.id ?? "unknown");
    const tool = String(row.toolName ?? "unknown");
    const session = String(row.sessionId ?? "unknown");
    const risk = row.risk === undefined || row.risk === null ? "" : ` risk=${String(row.risk)}`;
    const request = row.requestId === undefined || row.requestId === null ? "" : ` request=${String(row.requestId)}`;
    // Later calls folded into a pending request: approving it grants each of them too.
    const folded = Array.isArray(row.callers) && row.callers.length > 0 ? ` callers=+${row.callers.length}` : "";
    return `    - ${id} tool=${tool}${risk} session=${session}${request}${folded}`;
  });
  return [
    "",
    `  permissions ${kind}:`,
    `    store              : ${receipt.path}`,
    `    ${noun}s        : ${receipt.count}`,
    `    session approvals  : ${receipt.session.sessionApprovals.length > 0 ? receipt.session.sessionApprovals.join(", ") : "none"}`,
    `    extra read dirs    : ${receipt.session.extraReadDirs.length > 0 ? receipt.session.extraReadDirs.join(", ") : "none"}`,
    `    read command       : ${kind === "queue" ? receipt.commands.queue : receipt.commands.grants}`,
    ...(receipt.workflow !== undefined ? [`    workflow           : ${formatWorkflowCockpitSummary(receipt.workflow)}`] : []),
    "    safety            : read-only, no writes, no watch loop, no decisions, do not supply credentials, no network, no model turn",
    ...body,
    rows.length > body.length ? `    ... ${rows.length - body.length} more hidden; use --json for the full receipt` : undefined,
    ""
  ].filter((line): line is string => line !== undefined).join("\n");
}

function shellArg(value: string): string {
  if (/^[A-Za-z0-9_./:=+-]+$/.test(value)) {
    return value;
  }
  return `'${value.replace(/'/g, "'\\''")}'`;
}

// The report's own `network`, never one `Object.prototype` holds. Imports are hoisted; this one sits here so the change
// leaves every earlier line where it was.
import { ownField } from "../own-fields.js";
