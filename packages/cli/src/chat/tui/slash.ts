/**
 * TUI-native slash commands. These are the interactive commands the Ink app itself owns (overlays,
 * transcript, model switch, exit) — handled natively because they drive React state, not stdout. They
 * are REAL effects (open the model picker, clear the transcript, start onboarding, exit), not receipts.
 *
 * Everything else (the ~250 backend slash commands) is routed to the controller, which bridges them to
 * the real `slashRegistry` (next step). Keeping this resolver pure makes it fully unit-testable.
 */
import type { ChatWorkflowRouteOverride } from "../workflow-route-override.js";
import { parseBrowserCommandIntent } from "./browser-command-intent.js";
import {
  CHAT_COMMAND_CATEGORY_LABELS,
  CHAT_COMMAND_TURN_EFFECT_LABELS,
  CHAT_COMMAND_TURN_EFFECT_SAFETY_LABELS,
  type ChatCommandCategory,
  type ChatCommandTurnEffect
} from "../command-discovery-metadata.js";
import { resolveTuiWorkflowSlash, type TuiWorkflowSlashAction } from "./workflow-slash.js";
import { SPINNER_STYLE_NAMES, TUI_THEME_NAMES } from "./theme.js";
import { SKIN_NAMES } from "./skin.js";
import { MOTION_LEVELS } from "./motion.js";
import { sessionMutatingBackendSlash } from "./busy-input-policy.js";

export type TuiSlashAction =
  | { readonly kind: "help" }
  | { readonly kind: "modelPicker"; readonly query?: string } | { readonly kind: "modelRegistry"; readonly argv: readonly string[] } // `/model add|edit|remove|import|…`, `/provider …`: the model registry overlay
  | { readonly kind: "features"; readonly argv: readonly string[] }
  | { readonly kind: "onboarding" }
  /**
   * The view-only clear. `command` names what the user typed when it was not `/clear`: `/cls` is the
   * same local clear (the TUI's `/clear` already keeps the conversation and memory, which is exactly
   * what `/cls` promises), so a refusal or receipt can quote the user's own verb.
   */
  | { readonly kind: "clear"; readonly command?: "/cls" }
  | { readonly kind: "newSession"; readonly command?: string } // `command`: what was typed when not `/new` (`/clear context`)
  | { readonly kind: "exit" }
  | { readonly kind: "interrupt" }
  | { readonly kind: "verbosity"; readonly mode: "toggle" | "compact" | "verbose" }
  | { readonly kind: "verbosityStatus" }
  | { readonly kind: "sessions" }
  | { readonly kind: "continueTurn" }
  /** Typed `/resume <n|id>` (or `/continue <id>`): the App resolves it and runs the picker's resume path. */
  | { readonly kind: "resumeSession"; readonly target: string; readonly json?: boolean }
  /**
   * A backend command that REWRITES the live model history in place (`/rewind [n]`, `/checkpoint [n]`,
   * `/delete confirm`). The App refuses it mid-turn and reloads the visible transcript once it settles,
   * so the screen never shows turns the model no longer has.
   */
  | { readonly kind: "transcriptRewrite"; readonly text: string }
  | { readonly kind: "theme"; readonly name?: string }
  | { readonly kind: "skin"; readonly name?: string }
  | { readonly kind: "indicator"; readonly name?: string }
  | { readonly kind: "keys" }
  | { readonly kind: "vim"; readonly mode: TuiSwitchCommandMode }
  | { readonly kind: "motion"; readonly level?: string }
  | { readonly kind: "access"; readonly on: boolean }
  | { readonly kind: "accessStatus" }
  | { readonly kind: "keymapConfig"; readonly argv: readonly string[] }
  | TuiWorkflowSlashAction
  | { readonly kind: "societyMode"; readonly mode: "toggle" | "on" | "off" | "auto" | "elastic" }
  | { readonly kind: "talk"; readonly target?: string }
  | { readonly kind: "processes" }
  | { readonly kind: "memory" }
  | { readonly kind: "memorySearch"; readonly query?: string }
  | { readonly kind: "remember"; readonly fact: string }
  | { readonly kind: "forget"; readonly query?: string; readonly yes?: true; readonly undo?: true; readonly confirm?: true; readonly cancel?: true }
  | { readonly kind: "correction"; readonly command: "/correct" | "/learn"; readonly prompt?: string }
  | { readonly kind: "skills" }
  | { readonly kind: "societyConfig"; readonly verb?: "depth" | "agents"; readonly value?: number } | { readonly kind: "societyMemberCopies"; readonly on: boolean }
  | { readonly kind: "overview" }
  | { readonly kind: "mode"; readonly target?: string }
  | { readonly kind: "browserMode"; readonly target?: "auto" | "approve" | "status" | "toggle" }
  | { readonly kind: "login"; readonly requested?: string }
  | { readonly kind: "logout"; readonly requested?: string }
  | { readonly kind: "credits" }
  | { readonly kind: "subscribe" }
  | { readonly kind: "migrate"; readonly argv: readonly string[] }
  | { readonly kind: "tools"; readonly query?: string }
  | { readonly kind: "mcpAdd"; readonly argv: readonly string[] }
  | { readonly kind: "mcpReconnect"; readonly target?: string }
  | { readonly kind: "mcpTrust"; readonly target: string }
  | { readonly kind: "mcpToggle"; readonly enable: boolean; readonly target: string }
  | { readonly kind: "mcpKey"; readonly envVar: string }
  | { readonly kind: "schedule"; readonly argv: readonly string[] }
  | { readonly kind: "import"; readonly tool?: string }
  | { readonly kind: "diff"; readonly argv: readonly string[] }
  | { readonly kind: "undo" }
  /** TUI-B08 — `/trust` opens the directory trust card; `/trust reset` forgets a saved `trusted`. */
  | { readonly kind: "trust"; readonly reset?: true }
  | { readonly kind: "redo" }
  /** An argument the command does not take: answered with a one-line usage hint, never a guess. */
  | { readonly kind: "usage"; readonly command: string; readonly text: string }
  | { readonly kind: "passthrough"; readonly text: string };

/** `/vim [on|off|status]` — bare toggles (the documented one-word switch); `status`/`--json` only reads. */
export type TuiSwitchCommandMode = "toggle" | "on" | "off" | "status";

export interface TuiSlashCommandInfo {
  readonly name: string;
  readonly summary: string;
  readonly aliases?: readonly string[];
  readonly usage?: string;
  readonly acceptsArgs?: boolean;
  readonly category?: string;
  readonly categoryLabel?: string;
  readonly turnEffect?: ChatCommandTurnEffect;
  readonly effectLabel?: string;
  readonly safetyLabel?: string;
  readonly examples?: readonly string[];
  readonly safeNext?: readonly string[];
  /** True for alias stub entries — kept for Tab completion + typed matches, never listed in menus. */
  readonly isAlias?: boolean;
}

/** The TUI-native commands, surfaced by `/help`. */
export const TUI_NATIVE_COMMANDS: readonly TuiSlashCommandInfo[] = [
  { name: "/help", summary: "see what you can do here", aliases: ["/?", "/commands"] },
  { name: "/new", summary: "start a fresh chat" },
  { name: "/model", summary: "choose which AI model to use — /model add · edit · import · remove change ~/.omega/models.json", aliases: ["/models"] }, { name: "/provider", summary: "add or list model providers — /provider add (OpenAI-compatible URL) · list · discover · remove", aliases: ["/providers"] },
  { name: "/features", summary: "list or toggle Omega features live — /features [list|show|set|reset]", aliases: ["/feature"] },
  // `/tour` is NOT an alias of /onboard (W1-11): it routes to the backend capability tour, whose
  // entry (name + real summary) comes from the command palette records. `/onboarding` is NOT an
  // alias either (finding 35): on every surface it is the backend setup STATUS view, never the wizard.
  { name: "/onboard", summary: "set up Omega — connect a model and pick your defaults (also /getstarted)", aliases: ["/getstarted", "/get-started"] },
  { name: "/clear", summary: "clear the view; the conversation continues — /clear context starts a fresh one", aliases: ["/cls"] },
  { name: "/verbose", summary: "show more or less detail in replies (also /details)", aliases: ["/details", "/verbosity"] },
  { name: "/resume", summary: "pick up a past conversation" },
  { name: "/continue", summary: "resume cancelled work, or pick a past conversation" },
  { name: "/sessions", summary: "browse and resume past conversations — /sessions live lists the chats running on this machine" },
  { name: "/stop", summary: "stop the current response", aliases: ["/cancel"] },
  { name: "/theme", summary: `switch theme — ${TUI_THEME_NAMES.join(" · ")}` },
  { name: "/skin", summary: `branding skin — /skin ${SKIN_NAMES.join("|")}` },
  { name: "/indicator", summary: `busy-spinner style — /indicator ${SPINNER_STYLE_NAMES.join("|")}`, aliases: ["/spinner"] },
  { name: "/motion", summary: "animation motion — full · reduced · off (calmer / still)", aliases: ["/animation"] },
  { name: "/keys", summary: "show keyboard shortcuts (also /keymap)", aliases: ["/keybindings"] },
  { name: "/vim", summary: "vim editing mode in the composer — /vim on · off · status (bare toggles)" },
  { name: "/access", summary: "accessibility profile — calm & quiet: no motion, plain high-contrast, quiet notifications — /access on|off", aliases: ["/accessibility"] },
  { name: "/keymap", summary: "rebind keys — /keymap list · set <action> <key> · reset [action]; /keymap vim|default turns vim keys on or off" },
  { name: "/workflow", summary: "choose how tasks run — quick answer or a team of agents", aliases: ["/workflow-mode", "/route", "/routing"] },
  { name: "/society-mode", summary: "have a team of agents work on each reply — on, off, or auto", aliases: ["/societymode", "/society_mode"] },
  { name: "/talk", summary: "talk to one agent on the team — /talk researcher", aliases: ["/address"] },
  { name: "/processes", summary: "show and manage running work (also /ps)", aliases: ["/ps"] },
  { name: "/memory", summary: "project memory — facts, conventions, session notes — /memory search <q>", aliases: ["/memories"] },
  { name: "/recall", summary: "list project memory, or /recall <query> to search" },
  { name: "/remember", summary: "save a fact about you — /remember <fact> (confirmed by read-back)" },
  { name: "/forget", summary: "erase a remembered fact — /forget <what> (with deletion proof)" },
  { name: "/dream", summary: "run or preview a 4-phase memory sleep consolidation cycle (/dream [--dry-run|status|history|rollback <id>])" },
  { name: "/evolve", summary: "run or preview a governed self-improvement & living reconciliation cycle (/evolve [--dry-run|--apply|status])" },
  { name: "/trajectdb", summary: "inspect recorded trajectories, search past runs, and toggle TrajectDB recall (/trajectdb [status|recent|search|inspect|connect|recall])", aliases: ["/traces"] },
  { name: "/skills", summary: "inspect stored custom tools and loaded skill entries", aliases: ["/forged"] },
  { name: "/society-config", summary: "set how many agents the team can use and how deeply it splits work", aliases: ["/societyconfig", "/society-settings"] },
  { name: "/overview", summary: "session at a glance — model · memory · skills · tasks (also /glance)", aliases: ["/glance"] },
  { name: "/schedule", summary: "run a prompt later or on a schedule — in 5m <p> | every 1h <p> | at <iso> <p> | list | cancel <id>", aliases: ["/schedules"] },
  { name: "/import", summary: "bring another AI CLI in — /import agents scans Claude Code/Codex/Gemini/Cursor for MCP + instructions (apply is reversible); /import <tool> for chats/world import; /import <path> or status runs the line-mode /import" },
  { name: "/diff", summary: "see what files were changed — /diff · /diff --staged · /diff --base [ref]" },
  { name: "/undo", summary: "undo the file changes from the last reply" },
  { name: "/redo", summary: "re-apply the last undone file changes" },
  { name: "/mode", summary: "what Omega can do without asking — default | auto-edit | plan | full-access", aliases: ["/permission-mode"] },
  { name: "/browser", summary: "browser autonomy — auto (default) | approve (ask per action) | status" },
  { name: "/login", summary: "connect Future AGI Gateway or an AI provider — sign in or paste a key (also /signin)", aliases: ["/signin"] },
  { name: "/logout", summary: "sign out and remove stored provider or Gateway credentials — /logout [vendor|gateway|all]" },
  { name: "/credits", summary: "show live Future AGI Gateway credit balance, session spend, and top-up URL (also /billing)", aliases: ["/billing"] },
  { name: "/subscribe", summary: "view Future AGI Pricing V2 plans (Developer $0 · Team $29/mo ($312/yr) · Business $150/mo ($1,620/yr) · Enterprise from $30K/yr), 0% model markup, active vCPU-only billing, and top-up URL" },
  { name: "/migrate", summary: "1-command migration from Claude Code, OpenCode, Codex, Cursor, Windsurf, or LangGraph/CrewAI/Mem0/Composio (read-only source + 1-click rollback)" },
  { name: "/tools", summary: "search across Gateway's 2,000+ tools and active MCP/local tools — /tools [query]" },
  // TUI-B08 — the same words as the catalog line TUI-B09 adds for /trust (CHAT_TRUST_COMMAND_PALETTE_ENTRY).
  { name: "/trust", summary: "trust this folder so Omega reads its AGENTS.md — /trust reset forgets a saved trust", usage: "/trust [reset]", acceptsArgs: true },
  { name: "/exit", summary: "leave the chat (also /quit)", aliases: ["/quit", "/q", ":q"] }
];

/** Commands implemented by the explicit remote workspace controller. */
export const REMOTE_MANAGED_COMMANDS: readonly TuiSlashCommandInfo[] = [
  {
    name: "/connectors",
    summary: "inspect connectors and govern OAuth/API-key agent bindings",
    usage: "/connectors [show|tools <id>|oauth <status|start|remount|disconnect> <connector> --agent <agent> [--confirm]|api-key <status|remount|disconnect> <connector> --agent <agent> [--confirm]]",
    acceptsArgs: true,
    category: "capabilities",
    categoryLabel: "Capabilities and MCP",
    safetyLabel: "disconnect requires --confirm; API-key credentials stay outside the TUI",
    examples: [
      "/connectors",
      "/connectors oauth status notion --agent researcher",
      "/connectors api-key remount stripe --agent billing"
    ],
    safeNext: ["/connectors", "/webhooks"]
  },
  {
    name: "/webhooks",
    summary: "inspect webhook state and run governed delivery administration",
    usage: "/webhooks [events|event|subscriptions|subscription|deliveries|schemas|replays|test|emit|redrive|disable] <args>",
    acceptsArgs: true,
    category: "capabilities",
    categoryLabel: "Capabilities and MCP",
    safetyLabel: "emit, redrive, and disable require --confirm",
    examples: [
      "/webhooks",
      "/webhooks events managed-runs",
      "/webhooks deliveries managed-runs <event>"
    ],
    safeNext: ["/webhooks", "/connectors"]
  }
];

const REMOTE_LOCAL_UI_COMMANDS = new Set([
  "/?",
  "/help",
  "/commands",
  "/onboard",
  "/getstarted",
  "/get-started",
  "/clear",
  "/cls",
  "/exit",
  "/quit",
  "/q",
  "/stop",
  "/cancel",
  "/sessions",
  "/resume",
  "/theme",
  "/skin",
  "/indicator",
  "/spinner",
  "/motion",
  "/animation",
  "/access",
  "/accessibility",
  "/keys",
  "/keybindings",
  "/keymap",
  "/vim",
  "/verbose",
  "/details",
  "/verbosity",
  "/copy",
  "/raw"
]);

/** Remote sessions keep presentation-only commands in the App and send every other slash to the server. */
export function shouldDispatchSlashToRemoteController(line: string): boolean {
  const normalized = normalizeCompetitorAlias(line);
  if (!normalized.startsWith("/")) {
    return false;
  }
  const token = normalized.split(/\s+/, 1)[0]!.toLowerCase();
  return !REMOTE_LOCAL_UI_COMMANDS.has(token) && !isLocalVimConfigLine(token, normalized.trim());
}

/** Keep this terminal's vim/keymap assignments local, including mixed-assignment refusals. */
function isLocalVimConfigLine(token: string, line: string): boolean {
  if (token !== "/config" && token !== "/settings") return false;
  if (resolveTuiConfigAssignment(line) === undefined) return false;
  return slashArgWords(line).some((word) => /^(vim|keymap)=/i.test(word));
}

/**
 * The command a line would run under the session-mutation rule (busy-input-policy.ts), named the way
 * its refusal quotes it, or undefined when the line only reads or configures. ONE classifier for every
 * path that reaches the session: the local handlers each guard their own verb, but a REMOTE session
 * sends every non-presentation slash to the server before the local router runs, so that shortcut asks
 * this instead — `/new`, `/rewind`, `/delete confirm`, `/compact`, `/fork` typed mid-turn were sent.
 */
export function sessionMutationCommandOf(line: string): string | undefined {
  const action = resolveTuiSlash(line);
  switch (action.kind) {
    case "clear":
      return action.command ?? "/clear";
    case "newSession":
      return action.command ?? "/new";
    case "resumeSession":
      return "/resume";
    case "undo":
      return "/undo";
    case "redo":
      return "/redo";
    case "transcriptRewrite": {
      const verb = action.text.trim().split(/\s+/, 1)[0]!.toLowerCase();
      return verb === "/delete" ? "/delete confirm" : verb;
    }
    case "passthrough":
      return action.text.startsWith("/") ? sessionMutatingBackendSlash(action.text) : undefined;
    default:
      return undefined;
  }
}

/** Truthful, fail-closed receipt for a slash surface unavailable through a remote controller. */
export function remoteUnsupportedSlashNotice(line: string, origin: string): string {
  const rawToken = line.trim().split(/\s+/, 1)[0] ?? "command";
  const token = rawToken.replace(/[\u0000-\u001f\u007f-\u009f]/g, "").slice(0, 80) || "command";
  const normalizedToken = token.toLowerCase();
  const safeOrigin = origin.replace(/[\u0000-\u001f\u007f-\u009f]/g, "").slice(0, 300);
  const inventoryHint = normalizedToken === "/connect" || normalizedToken === "/channels" || normalizedToken === "/mcp"
    ? " Read-only managed inventory is available through /connectors and /webhooks."
    : "";
  return `remote ${safeOrigin}: ${token} is local-only or unsupported in remote mode; no local backend state was used.${inventoryHint}`;
}

/**
 * Competitor command names mapped to their real Omega equivalent, so a user typing the command name they
 * know from Claude Code / Gemini CLI / Copilot CLI gets the real Omega behavior — literal command-for-
 * command 1:1 parity, each routing to a genuine command (not a stub). Applied before routing.
 */
export const COMPETITOR_ALIASES: Readonly<Record<string, string>> = {
  "/compress": "/compact",        // Gemini's name for context compaction
  "/chat": "/new",                // Gemini's new-session command (`/chat list|resume` — see below)
  "/extensions": "/plugins",      // Gemini's extensions == Omega plugins
  "/every": "/schedule every",    // Copilot recurring-prompt scheduling: `/every 1h <prompt>`
  "/after": "/schedule in",       // Copilot deferred scheduling: `/after 5m <prompt>`
  "/about": "/status",            // Gemini about == session/version status
  "/auth": "/login",              // Gemini auth == credential login
  "/docs": "/help"                // docs == product help (provider API reference stays under /claude-api)
};

/**
 * An alias whose canonical form carries a subcommand (`/every` → `/schedule every`) must not double it
 * when the user already typed one: `/after in 5m p` and `/after at <iso> p` are already `/schedule`
 * grammar. Rewriting only the token used to turn `/every 1h p` into `/schedule 1h p` — an unknown
 * subcommand — so both advertised aliases dead-ended.
 */
const COMPETITOR_ALIAS_KEPT_SUBCOMMANDS: Readonly<Record<string, readonly string[]>> = {
  "/every": ["every"],
  "/after": ["in", "at"]
};

/**
 * Gemini's `/chat <sub>` verbs, mapped to the Omega command that does the same thing. Bare `/chat`
 * stays `/new` (the alias table). A sub-verb Omega has no twin for (`save`, `delete`, `share`) keeps
 * the `/chat` token so the router answers it with a usage hint instead of silently starting a new chat.
 */
const GEMINI_CHAT_SUBCOMMANDS: Readonly<Record<string, string>> = {
  list: "/sessions",
  ls: "/sessions",
  resume: "/resume",
  load: "/resume"
};

/** Rewrite a competitor-named command's leading token to its Omega equivalent (else unchanged). */
export function normalizeCompetitorAlias(line: string): string {
  const trimmed = line.trim();
  const m = /^(\/[a-z-]+)(\s.*)?$/i.exec(trimmed);
  if (m === null) {
    return trimmed;
  }
  const token = m[1]!.toLowerCase();
  const rest = m[2] ?? "";
  const restWords = rest.trim().split(/\s+/).filter((word) => word.length > 0);
  if (token === "/chat" && restWords.length > 0) {
    const mapped = GEMINI_CHAT_SUBCOMMANDS[restWords[0]!.toLowerCase()];
    return mapped === undefined ? trimmed : [mapped, ...restWords.slice(1)].join(" ");
  }
  const canonical = COMPETITOR_ALIASES[token];
  if (canonical === undefined) {
    return trimmed;
  }
  const kept = COMPETITOR_ALIAS_KEPT_SUBCOMMANDS[token];
  const first = restWords[0]?.toLowerCase();
  if (kept !== undefined && first !== undefined && kept.includes(first)) {
    return `${canonical.split(" ")[0]!}${rest}`;
  }
  return `${canonical}${rest}`;
}

/**
 * X-7 — `--json` IS A RECEIPT FLAG, NEVER A VALUE.
 *
 * Every TUI-native command that takes a value parsed its argument positionally, so a bare `--json`
 * was consumed as the value. Measured against the live registry: `/talk --json` addressed an agent
 * literally named "--json"; `/theme --json` answered "theme options: …"; `/import --json` ran a world
 * import of "--json"; and — worst — `/vim --json` and `/browser --json` fell through to the toggle
 * branch, so a read-only-looking flag silently FLIPPED vim editing and browser autonomy.
 *
 * Receipt flags are therefore stripped before positional parsing. `/x --json` then means what it
 * says: bare `/x`, or (below) the backend's real JSON receipt when this build has one.
 */
const SLASH_RECEIPT_FLAGS: ReadonlySet<string> = new Set(["--json"]);

/** A native command's positional argument words, with receipt flags removed. Casing preserved. */
function slashArgWords(trimmed: string): readonly string[] {
  return trimmed.split(/\s+/).slice(1).filter((word) => !SLASH_RECEIPT_FLAGS.has(word.toLowerCase()));
}

/** The joined positional argument tail (empty when the command was bare or flag-only). */
function slashArgTail(trimmed: string): string {
  return slashArgWords(trimmed).join(" ").trim();
}

/** True when the line carried a receipt flag — a request to be TOLD something, never to change it. */
function hasReceiptFlag(trimmed: string): boolean {
  return trimmed.split(/\s+/).slice(1).some((word) => SLASH_RECEIPT_FLAGS.has(word.toLowerCase()));
}

const SWITCH_ON_WORDS: ReadonlySet<string> = new Set(["on", "enable", "enabled", "true", "yes"]);
const SWITCH_OFF_WORDS: ReadonlySet<string> = new Set(["off", "disable", "disabled", "false", "no", "none"]);
const SWITCH_STATUS_WORDS: ReadonlySet<string> = new Set(["status", "show", "state"]);

/**
 * One on/off switch grammar for the native toggles. A bare command toggles (its documented one-word
 * form); a receipt flag alone only READS; anything unrecognised is `undefined`, which the caller turns
 * into a usage hint. Before this, `/vim off` with vim already off turned it ON and `/vim --json`
 * flipped it — a toggle was the fall-through for every argument it did not understand.
 */
function parseSwitchArgument(trimmed: string): TuiSwitchCommandMode | undefined {
  const words = slashArgWords(trimmed);
  if (words.length === 0) {
    return hasReceiptFlag(trimmed) ? "status" : "toggle";
  }
  if (words.length > 1) {
    return undefined;
  }
  const word = words[0]!.toLowerCase();
  if (SWITCH_ON_WORDS.has(word)) return "on";
  if (SWITCH_OFF_WORDS.has(word)) return "off";
  if (SWITCH_STATUS_WORDS.has(word)) return "status";
  if (word === "toggle") return "toggle";
  return undefined;
}

/**
 * `/config` · `/settings` keys whose live value this App owns (React state + tui-preferences.json).
 * The backend `/config k=v` writes them to `operatorState`, which the TUI never reads — the receipt
 * claimed a change that did not happen, and `/status` then contradicted the screen.
 */
const TUI_OWNED_CONFIG_KEYS: ReadonlySet<string> = new Set(["theme", "vim", "keymap", "verbose", "raw"]);

/**
 * `/config k=v` for a display key → the native command that really changes it; every other key keeps
 * the backend's `operatorState` path. Undefined ⇒ not a TUI-owned assignment (route as before).
 */
function resolveTuiConfigAssignment(trimmed: string): TuiSlashAction | undefined {
  const words = slashArgWords(trimmed);
  const assignments = words.map((word) => {
    const at = word.indexOf("=");
    return at > 0 ? { key: word.slice(0, at).trim().toLowerCase(), value: word.slice(at + 1).trim() } : undefined;
  });
  if (assignments.length === 0 || assignments.some((a) => a === undefined)) {
    return undefined;
  }
  const owned = assignments.filter((a) => TUI_OWNED_CONFIG_KEYS.has(a!.key));
  if (owned.length === 0) {
    return undefined;
  }
  const command = trimmed.split(/\s+/)[0]!.toLowerCase();
  const hint = `${command}: theme · vim · keymap · verbose · raw are display settings this screen owns — set them one at a time (${command} theme=<name> · /vim on|off · /verbose compact|verbose · /raw on|off). Nothing was changed.`;
  if (assignments.length > 1) {
    return { kind: "usage", command, text: hint };
  }
  const { key, value } = owned[0]!;
  const lower = value.toLowerCase();
  const onOff = SWITCH_ON_WORDS.has(lower) ? "on" : SWITCH_OFF_WORDS.has(lower) ? "off" : undefined;
  switch (key) {
    case "theme":
      return value.length > 0 ? { kind: "theme", name: lower } : { kind: "usage", command, text: hint };
    case "vim":
      return onOff !== undefined ? { kind: "vim", mode: onOff } : { kind: "usage", command, text: hint };
    case "keymap":
      return lower === "vim" ? { kind: "vim", mode: "on" } : lower === "default" ? { kind: "vim", mode: "off" } : { kind: "usage", command, text: hint };
    case "verbose":
      return onOff !== undefined ? { kind: "verbosity", mode: onOff === "on" ? "verbose" : "compact" } : { kind: "usage", command, text: hint };
    default:
      return { kind: "usage", command, text: `${command}: raw takes on or off — ${command} raw=on · /raw on · /raw off. Nothing was changed.` }; // on/off: the App's /raw parser (transcript-source parsePagerCommand) runs them first
  }
}

/**
 * The FULL argument grammar of a native command, read only by the "argument not understood" answer
 * below. Kept apart from {@link tuiNativeUsage} on purpose: that string is the palette/catalog usage,
 * and two consumers read it as a contract — `slashCommandOpensArgumentComposer` (any optional argument
 * there makes picking `/vim` from the Command Palette open `/vim ` for typing instead of running it)
 * and the ui-truth pin that every advertised token is a SETTER value. The read-only and step forms
 * (`status`, `last`) and the optional targets of `/resume` `/continue` live here.
 */
const TUI_ARGUMENT_HINTS: Readonly<Record<string, string>> = {
  "/vim": "/vim [on|off|status]",
  "/resume": "/resume [<n>|<session-id>]",
  "/continue": "/continue [<session-id>]",
  "/new": "/new (no arguments)",
  "/clear": "/clear [screen|context]",
  "/cls": "/cls (no arguments)",
  "/society-mode": "/society-mode [elastic|on|auto|off|status|last]",
  "/verbose": "/verbose [compact|verbose|status]",
  "/access": "/access [on|off|status]",
  "/society-config": "/society-config [depth <0-4>|agents <n>]",
  "/memory": "/memory [search <query>|ops <id>|conflicts|conflict policy]",
};

/** A one-line "that argument isn't understood" answer built from the command's own argument grammar. */
function usageAction(command: string, trimmed: string): TuiSlashAction {
  const args = slashArgTail(trimmed);
  const shown = args.length > 40 ? `${args.slice(0, 40)}…` : args;
  const what = shown.length > 0 ? `doesn't understand "${shown}"` : "needs different arguments";
  return { kind: "usage", command, text: `${command} ${what} — usage: ${TUI_ARGUMENT_HINTS[command] ?? tuiNativeUsage(command)}` };
}

/**
 * X-7 — TUI-native tokens whose backend twin renders a REAL JSON receipt **about the same state this
 * chat is showing**, mapped to the backend token that renders it. Both halves were checked, because a
 * receipt describing the wrong copy of the state is a worse lie than a dropped flag:
 *
 *  - the receipt exists — each was dispatched through the live slash registry, not read off the
 *    palette (`/spinner --json`, `/glance --json`, `/motion --json` are unknown to the registry); and
 *  - the state is SHARED — `/mode` qualifies because the live controller's HUD reads the very object
 *    the backend command mutates (`modeFn = () => operatorState.permissionMode`).
 *  - `/workflow` is the TUI's name for the ROUTING control, while the backend `/workflow` is a
 *    different command (workflow-guide recipes). The routing receipt is the backend `/route`, which
 *    the live controller binds to the same route state `/workflow` shows (the resolved mode, society
 *    flags included). `/workflow --json` used to print a `workflowGuide` recipe instead.
 *
 * Deliberately absent, with the reason, so nobody "completes" this list later:
 *  - `/theme` `/vim` `/keymap` — the App owns these (React state + the preferences file) and only
 *    MIRRORS them into `operatorState` (`syncDisplayPreferences`, F30) so `/status` agrees; the backend
 *    twins validate a narrower grammar (`/theme auto|plain|color`) and would describe line mode's copy;
 *  - `/undo` `/redo` — the TUI reverts from the controller's own `undoStack`, a different store from
 *    the backend edit history, so the receipt would say "nothing" over a full stack;
 *  - `/skills` — the backend receipt is a capability inventory, not the forged-skill list `/skills` shows;
 *  - `/new` `/clear` `/verbose` `/sessions` — their backend twins mutate or re-read session state the
 *    Ink transcript would not follow.
 *
 * Only the exactly-`/x --json` form routes here; any real argument keeps its native handler.
 */
const TUI_NATIVE_JSON_RECEIPT_BACKEND: Readonly<Record<string, string>> = {
  "/browser": "/browser",
  "/memory": "/memory",
  "/memories": "/memories",
  "/recall": "/recall",
  "/diff": "/diff",
  "/mode": "/mode",
  "/permission-mode": "/mode",
  "/workflow": "/route"
};

/** `/x --json` (no other argument) → the backend JSON receipt this build actually renders, else undefined. */
function tuiNativeJsonReceipt(trimmed: string, token: string): TuiSlashAction | undefined {
  const parts = trimmed.split(/\s+/);
  if (parts.length !== 2 || parts[1]!.toLowerCase() !== "--json") {
    return undefined;
  }
  const backendToken = TUI_NATIVE_JSON_RECEIPT_BACKEND[token];
  return backendToken === undefined ? undefined : { kind: "passthrough", text: `${backendToken} --json` };
}

export function resolveTuiSlash(line: string): TuiSlashAction {
  const trimmed = normalizeCompetitorAlias(line);
  if (trimmed === ":q") {
    return { kind: "exit" };
  }
  if (!trimmed.startsWith("/")) {
    return { kind: "passthrough", text: trimmed };
  }
  const workflowAction = resolveTuiWorkflowSlash(trimmed);
  if (workflowAction !== undefined) {
    return workflowAction;
  }
  const token = trimmed.split(/\s+/)[0]!.toLowerCase();
  const jsonReceipt = tuiNativeJsonReceipt(trimmed, token);
  if (jsonReceipt !== undefined) {
    return jsonReceipt;
  }
  switch (token) {
    case "/?":
      return { kind: "help" };
    case "/help":
    case "/commands": {
      const parts = trimmed.split(/\s+/);
      const topic = parts[1]?.toLowerCase().replace(/^\//, "");
      if (parts.length === 2 && topic === "forget") {
        return {
          kind: "usage",
          command: "/forget",
          text: "/forget <query> [--yes] | /forget confirm | /forget cancel | /forget undo — previews exact /recall matches and asks before erasing; --yes skips confirmation; /forget undo restores the last forget."
        };
      }
      const hasArgs = parts.length > 1;
      return hasArgs ? { kind: "passthrough", text: trimmed } : { kind: "help" };
    }
    case "/model":
    case "/models":
    // D12 — plausible names for the same action that used to dead-end at "(no output)". `/backend` and
    // `/modelswitch` are cross-vendor model/backend switches → the picker already switches across vendors.
    case "/backend":
    case "/modelswitch": case "/provider": case "/providers": {
      // Honor `--json` / receipt flags in fullscreen by passing through to the backend receipt handler
      // instead of swallowing `--json` and opening the interactive picker.
      const registryAction = modelRegistrySlashAction(token, slashArgWords(trimmed)); if (registryAction !== undefined) return registryAction; if (hasReceiptFlag(trimmed)) return { kind: "passthrough", text: trimmed };
      // `/model` opens the picker; `/model <name>` still opens it, but the App flags an unknown name first.
      const query = slashArgTail(trimmed);
      return query.length > 0 ? { kind: "modelPicker", query } : { kind: "modelPicker" };
    }
    case "/features":
    case "/feature":
      return { kind: "features", argv: slashArgWords(trimmed) };
    // D12 — `/eff` is the natural short form of `/effort`; `/evidence` is the first-class concept whose real
    // path is `/release evidence`. Both used to dead-end; route them to the real backend command.
    case "/eff":
      return { kind: "passthrough", text: trimmed.replace(/^\/eff\b/, "/effort") };
    case "/evidence":
      return { kind: "passthrough", text: trimmed.replace(/^\/evidence\b/, "/release evidence") };
    // W1-11 — the setup WIZARD answers only to setup-named commands. `/tour` is intentionally NOT
    // here: it passes through to the backend registry's real 7-step capability tour (tour-surface.ts),
    // so "tour" always means LEARN and "setup" always means DO. `/onboarding` is NOT here either
    // (finding 35): one name, one meaning — it is the setup STATUS view on every surface (it passes
    // through to the backend, exactly like line mode); the wizard stays behind /getstarted · /onboard.
    case "/getstarted":
    case "/get-started":
    case "/onboard":
      return { kind: "onboarding" };
    case "/clear":
      return resolveTuiClearWords(slashArgWords(trimmed)) ?? usageAction("/clear", trimmed); // bare or screen → this view-only clear; context → a fresh conversation (/new)
    // f0004/f0021 — `/cls` fell through to the backend clear-surface, whose screen mode only PRINTS
    // "screen cleared; session memory + transcript preserved" (its escapes land in the captured slash
    // buffer, never the terminal), so the receipt claimed a clear the TUI never performed. The TUI's
    // `/clear` is already that view-only clear; `/cls` takes it.
    case "/cls":
      return slashArgWords(trimmed).length === 0 ? { kind: "clear", command: "/cls" } : usageAction("/cls", trimmed);
    case "/new":
    case "/reset":
      // Distinct from /clear: "/new" means a FRESH conversation, "/clear" wipes the transcript. The
      // router falls back to the clear handler until the App wires a real fresh-session handler, so the
      // two names never dead-end even before that seam is filled. `/reset` is the backend's alias of
      // `/new`: passed through, it reset the model history while this screen kept the old transcript.
      // Neither takes an argument; one is answered with the usage line, never a silent reset.
      return slashArgWords(trimmed).length === 0 ? { kind: "newSession" } : usageAction("/new", trimmed);
    case "/chat":
      // Only a Gemini `/chat <sub>` with no Omega twin reaches here (bare `/chat` is `/new`, and
      // `list`/`resume` were rewritten above). Say what Omega does instead of starting a new chat.
      return {
        kind: "usage",
        command: "/chat",
        text: "/chat list · /chat resume <n|id> · bare /chat starts a new chat — Omega saves every chat automatically (/title names it, /fork branches it, /export writes it to a file)"
      };
    case "/exit":
    case "/quit":
    case "/q":
      return { kind: "exit" };
    case "/trust": {
      // TUI-B08 (X15) — the directory trust card on demand, and the in-app undo the card's footer names. Any other
      // argument is answered with the usage line, never a guess — `--json` too: a receipt flag must never reset.
      const words = trimmed.split(/\s+/).slice(1);
      if (words.length === 0) return { kind: "trust" };
      if (words.length === 1 && words[0]!.toLowerCase() === "reset") return { kind: "trust", reset: true };
      return { kind: "usage", command: "/trust", text: "/trust opens the directory trust card · /trust reset forgets a saved trust (the next launch asks again)" };
    }
    case "/stop":
    case "/cancel":
      return { kind: "interrupt" };
    case "/sessions": {
      // `/sessions live` lists the chats running on this machine (the backend command); any other form opens the picker.
      const words = slashArgWords(trimmed);
      return words.length === 1 && words[0]!.toLowerCase() === "live" ? { kind: "passthrough", text: trimmed } : { kind: "sessions" };
    }
    case "/resume":
    case "/continue": {
      // Finding 25 — the advertised `/resume <n|session-id>` form must work here too. It used to pass
      // through to the backend, which switched the live session and replaced the model history while
      // this screen kept showing the OLD conversation (the model and the reader disagreed about what
      // had been said). It now takes the picker's resume path: same `<n>` numbering, same transcript
      // reload, same busy guard. A flag-only line keeps the backend's JSON session list.
      //
      // D5 + RESUME-AFTER-CANCEL: bare `/continue` FIRST resumes a just-cancelled turn (a society run /
      // long turn stopped by Esc) if one is pending, else falls back to the session picker; bare
      // `/resume` opens the picker.
      const words = slashArgWords(trimmed);
      if (words.length === 0) {
        if (hasReceiptFlag(trimmed)) {
          return { kind: "passthrough", text: trimmed.replace(/^\/continue\b/i, "/resume") };
        }
        return token === "/continue" ? { kind: "continueTurn" } : { kind: "sessions" };
      }
      if (words.length > 1) {
        return usageAction(token, trimmed);
      }
      return hasReceiptFlag(trimmed)
        ? { kind: "resumeSession", target: words[0]!, json: true }
        : { kind: "resumeSession", target: words[0]! };
    }
    case "/rewind":
    case "/checkpoint": {
      // `/rewind [turns] [--conversation|--files|--both] [--dry-run] [--json]`
      // Mutating forms that rewrite conversation history (`bare`, `--both`, `--conversation`) take
      // `transcriptRewrite` so the App applies the mid-turn busy guard AND reloads the visible
      // transcript on settle. `--files` (without `--dry-run`) mutates disk files without truncating
      // conversation history, so it passes through and is busy-guarded by `sessionMutatingBackendSlash`.
      // `--dry-run` is read-only and invalid forms keep the backend's own argument error (SC-001).
      const words = slashArgWords(trimmed);
      let seenCount = false;
      let mode: "conversation" | "files" | "both" | undefined;
      let dryRun = false;
      let valid = true;
      for (const word of words) {
        if (word === "--dry-run") {
          dryRun = true;
          continue;
        }
        if (word === "--conversation" || word === "--files" || word === "--both") {
          const nextMode = word.slice(2) as "conversation" | "files" | "both";
          if (mode !== undefined && mode !== nextMode) { valid = false; break; }
          mode = nextMode;
          continue;
        }
        if (!seenCount && /^[1-9]\d{0,5}$/.test(word)) {
          seenCount = true;
          continue;
        }
        valid = false;
        break;
      }
      if (!valid || dryRun || mode === "files") {
        return { kind: "passthrough", text: trimmed };
      }
      return { kind: "transcriptRewrite", text: trimmed };
    }
    case "/delete": {
      // `/delete confirm` empties the live model history; any other form is the backend's usage answer.
      const words = slashArgWords(trimmed);
      return words.length === 1 && words[0] === "confirm"
        ? { kind: "transcriptRewrite", text: trimmed }
        : { kind: "passthrough", text: trimmed };
    }
    case "/theme": {
      const name = slashArgWords(trimmed)[0]?.toLowerCase();
      return name !== undefined ? { kind: "theme", name } : { kind: "theme" };
    }
    case "/skin": {
      const name = slashArgWords(trimmed)[0]?.toLowerCase();
      return name !== undefined ? { kind: "skin", name } : { kind: "skin" };
    }
    case "/indicator":
    case "/spinner": {
      const name = slashArgWords(trimmed)[0]?.toLowerCase();
      return name !== undefined ? { kind: "indicator", name } : { kind: "indicator" };
    }
    case "/keys":
    case "/keybindings":
      return { kind: "keys" };
    case "/keymap": {
      // K1 — bare `/keymap` keeps its historical alias (the keys card); with args it configures
      // rebinding: `/keymap list | set <action> <key> | reset [action]`; `/keymap vim|default` switches vim keys.
      const argv = slashArgWords(trimmed);
      return argv.length === 0 ? { kind: "keys" } : (keymapVimAction(argv) ?? { kind: "keymapConfig", argv });
    }
    case "/vim": {
      const mode = parseSwitchArgument(trimmed);
      return mode !== undefined ? { kind: "vim", mode } : usageAction("/vim", trimmed);
    }
    case "/motion":
    case "/animation": {
      // W2-12 — `/motion` (no arg) shows current + options; `/motion full|reduced|off` sets it.
      const level = slashArgWords(trimmed)[0]?.toLowerCase();
      return level !== undefined ? { kind: "motion", level } : { kind: "motion" };
    }
    case "/access":
    case "/accessibility": {
      // The whole point is a one-word CALM switch, so bare `/access` (and `/access on`) turns it ON;
      // `/access off` restores the defaults. `status` (or a bare `--json`) only reads — it used to fall
      // through to ON, as did every word it did not know.
      const mode = parseSwitchArgument(trimmed);
      if (mode === "status") return { kind: "accessStatus" };
      if (mode === "on" || mode === "toggle") return { kind: "access", on: true };
      if (mode === "off") return { kind: "access", on: false };
      return usageAction("/access", trimmed);
    }
    case "/verbose":
    case "/details":
    case "/verbosity": {
      const words = slashArgWords(trimmed);
      const arg = words[0]?.toLowerCase();
      if (words.length > 1) return usageAction("/verbose", trimmed);
      if (arg === undefined) return hasReceiptFlag(trimmed) ? { kind: "verbosityStatus" } : { kind: "verbosity", mode: "toggle" };
      if (arg === "verbose" || arg === "expanded" || arg === "full" || arg === "on") return { kind: "verbosity", mode: "verbose" };
      if (arg === "compact" || arg === "collapsed" || arg === "short" || arg === "off") return { kind: "verbosity", mode: "compact" };
      if (arg === "toggle") return { kind: "verbosity", mode: "toggle" };
      if (SWITCH_STATUS_WORDS.has(arg)) return { kind: "verbosityStatus" };
      return usageAction("/verbose", trimmed);
    }
    // NOTE: the bare `/society` is a REAL backend command (form/optimize/schedule-plan receipts) and is
    // intentionally NOT intercepted here — it must keep routing through the slash registry. `/society-mode`
    // is the distinct TUI-native toggle that routes whole chat turns THROUGH the live society.
    case "/society-mode":
    case "/societymode":
    case "/society_mode": {
      // Every unrecognised argument used to TOGGLE society routing — including `status`, `last` (the
      // backend treats /society-mode as a /route alias) and a bare `--json` — so a read-only question
      // silently fanned the next turn out into a multi-agent run. Reads now read; unknowns get usage.
      const words = slashArgWords(trimmed);
      const arg = words[0]?.toLowerCase();
      if (words.length > 1) return usageAction("/society-mode", trimmed);
      if (arg === undefined) return hasReceiptFlag(trimmed) ? { kind: "workflowMode" } : { kind: "societyMode", mode: "toggle" };
      if (arg === "on" || arg === "enable" || arg === "enabled") return { kind: "societyMode", mode: "on" };
      if (arg === "off" || arg === "disable" || arg === "disabled") return { kind: "societyMode", mode: "off" };
      if (arg === "auto") return { kind: "societyMode", mode: "auto" };
      if (arg === "elastic" || arg === "fork" || arg === "forkjoin") return { kind: "societyMode", mode: "elastic" };
      if (arg === "toggle") return { kind: "societyMode", mode: "toggle" };
      if (SWITCH_STATUS_WORDS.has(arg)) return { kind: "workflowMode" };
      if (arg === "last" || arg === "receipt" || arg === "settled") {
        return { kind: "passthrough", text: `/route ${arg}${hasReceiptFlag(trimmed) ? " --json" : ""}` };
      }
      return usageAction("/society-mode", trimmed);
    }
    case "/talk":
    case "/address": {
      // `/talk` (no arg) → list addressable solvers; `/talk all|off|none` → clear; `/talk <role>` → address it.
      // X-7 — `/talk --json` used to address a solver literally named "--json".
      const target = slashArgTail(trimmed);
      return target.length > 0 ? { kind: "talk", target } : { kind: "talk" };
    }
    case "/processes":
    case "/ps":
      return { kind: "processes" };
    // Inspect the governed cross-session memory — "what do you remember about me". `/remember` with NO arg lists
    // (a bare query); `/remember <fact>` writes a user-fact and reads it back before claiming success.
    case "/memory":
    case "/memories": {
      const parts = trimmed.split(/\s+/).slice(1).filter((arg) => arg.toLowerCase() !== "--json");
      const head = parts[0]?.toLowerCase();
      if (head === "search") {
        const query = parts.slice(1).join(" ").trim();
        return query.length > 0 ? { kind: "memorySearch", query } : { kind: "memorySearch" };
      }
      if (head === "ops" || head === "conflicts" || head === "operations"
        || (head === "conflict" && parts[1]?.toLowerCase() === "policy")) {
        return { kind: "passthrough", text: trimmed };
      }
      // An unknown subcommand (`/memory confilcts`) used to render the whole memory board as if the
      // typo had worked. Only the bare form shows the board; anything else gets the grammar.
      return head === undefined ? { kind: "memory" } : usageAction("/memory", trimmed);
    }
    case "/recall": {
      const query = trimmed.split(/\s+/).slice(1).filter((arg) => arg.toLowerCase() !== "--json").join(" ").trim();
      return query.length > 0 ? { kind: "memorySearch", query } : { kind: "memory" };
    }
    case "/remember": {
      // D4 — bare `/remember` lists what's stored; `/remember <fact>` persists a user-fact through
      // the live controller (read-back confirmed). It used to passthrough to a non-existent backend
      // command and silently drop the fact ("(no output)"). `--json` is a receipt flag, never a fact.
      const fact = trimmed.split(/\s+/).slice(1).filter((arg) => arg.toLowerCase() !== "--json").join(" ").trim();
      return fact.length > 0 ? { kind: "remember", fact } : { kind: "memory" };
    }
    case "/forget": {
      // Verifiable erase with preview/confirm, --yes for scripts, and undo.
      const tokens = trimmed.split(/\s+/).slice(1).filter((arg) => arg.toLowerCase() !== "--json");
      const yes = tokens.some((arg) => arg === "--yes" || arg === "-y");
      const query = tokens.filter((arg) => arg !== "--yes" && arg !== "-y").join(" ").trim();
      const lower = query.toLowerCase();
      if (lower === "undo") return { kind: "forget", undo: true };
      if (lower === "confirm") return { kind: "forget", confirm: true };
      if (lower === "cancel") return { kind: "forget", cancel: true };
      return query.length > 0 ? { kind: "forget", query, ...(yes ? { yes: true as const } : {}) } : { kind: "forget" };
    }
    case "/correct":
    case "/learn": {
      const prompt = trimmed.split(/\s+/).slice(1).join(" ").trim();
      return prompt.length > 0
        ? { kind: "correction", command: token as "/correct" | "/learn", prompt }
        : { kind: "correction", command: token as "/correct" | "/learn" };
    }
    case "/skills":
    case "/forged":
      return { kind: "skills" };
    case "/overview":
    case "/glance":
      return { kind: "overview" };
    case "/society-config":
    case "/societyconfig":
    case "/society-settings": {
      // No arg (or status/--json) → show config; `depth <n>` / `agents <n>` → set it. Anything else is
      // refused with the grammar: `depth nine` used to fall through to the show card, so nothing
      // changed and nothing said why (and `parseInt` read `3.5` as 3).
      const parts = slashArgWords(trimmed);
      const verb = parts[0]?.toLowerCase();
      if (verb === undefined || (parts.length === 1 && SWITCH_STATUS_WORDS.has(verb))) {
        return { kind: "societyConfig" };
      }
      if (verb === "member-copies" && parts.length === 2 && /^(?:on|off)$/iu.test(parts[1]!)) return { kind: "societyMemberCopies", on: parts[1]!.toLowerCase() === "on" }; if (verb === "depth" || verb === "agents") {
        const raw = parts.slice(1).join(" ");
        if (parts.length === 2 && /^\d+$/.test(raw)) {
          return { kind: "societyConfig", verb, value: Number(raw) };
        }
        const range = verb === "depth" ? "a whole number from 0 to 4" : "a whole number, 1 or more";
        const got = raw.length === 0 ? "no value was given" : `got "${raw.length > 40 ? `${raw.slice(0, 40)}…` : raw}"`;
        return {
          kind: "usage",
          command: "/society-config",
          text: `/society-config ${verb} must be ${range} — ${got}. Nothing was changed. Usage: ${TUI_ARGUMENT_HINTS["/society-config"]}`
        };
      }
      return usageAction("/society-config", trimmed);
    }
    case "/login":
    case "/signin": {
      // No-arg → open the in-TUI auth method menu (reuse · browser · key). `--json` and `status` stay
      // the backend's credential-posture receipt. Any other argument (`/login openai`) used to reach
      // that receipt too, which told the user to run `omega login` in ANOTHER terminal and restart —
      // a dead end for the most natural form. It opens the same in-TUI menu instead.
      const words = slashArgWords(trimmed);
      if (hasReceiptFlag(trimmed) || (words.length === 1 && words[0]!.toLowerCase() === "status")) {
        return { kind: "passthrough", text: trimmed };
      }
      return words.length > 0 ? { kind: "login", requested: words.join(" ") } : { kind: "login" };
    }
    case "/logout": {
      if (hasReceiptFlag(trimmed)) return { kind: "passthrough", text: trimmed };
      const words = slashArgWords(trimmed);
      return words.length > 0 ? { kind: "logout", requested: words.join(" ") } : { kind: "logout" };
    }
    case "/credits":
    case "/billing": {
      if (hasReceiptFlag(trimmed)) return { kind: "passthrough", text: trimmed };
      return { kind: "credits" };
    }
    case "/subscribe": {
      if (hasReceiptFlag(trimmed)) return { kind: "passthrough", text: trimmed };
      return { kind: "subscribe" };
    }
    case "/migrate": {
      if (hasReceiptFlag(trimmed)) return { kind: "passthrough", text: trimmed };
      return { kind: "migrate", argv: slashArgWords(trimmed) };
    }
    case "/tools": {
      if (hasReceiptFlag(trimmed)) return { kind: "passthrough", text: trimmed };
      const words = slashArgWords(trimmed);
      if (words.some((w) => w === "--builtin" || w === "--local" || w === "--mcp" || w === "list" || w === "search")) {
        return { kind: "passthrough", text: trimmed };
      }
      const q = slashArgTail(trimmed);
      return q.length > 0 ? { kind: "tools", query: q } : { kind: "tools" };
    }
    case "/mode":
    // `/permission-mode` is the backend `/mode`'s alias. Left to the backend, it used to accept the
    // hidden full-access words (`/permission-mode yolo` → FULL ACCESS) that the TUI's `/mode` refuses.
    // Every spelling of this command now reaches the one native handler and its refusal (and the
    // backend refuses them too, with the same words).
    case "/permission-mode": {
      // `/mode` (no arg) → SHOW the posture (the palette usage and the backend twin both read it that
      // way — it used to cycle, so checking the mode changed it); `/mode cycle` steps it like Shift+Tab;
      // `/mode <name>` → set that posture.
      const target = slashArgTail(trimmed).toLowerCase();
      return target.length > 0 ? { kind: "mode", target } : { kind: "mode" };
    }
    case "/browser": {
      // OMEGA-QA-014 — the intent is decided in ONE place (`browser-command-intent.ts`) so this router
      // and the App handler cannot disagree about whether a line mutates browser autonomy. A bare
      // `/browser` is the documented read-only status verb, never the toggle it used to fall through
      // to; `take`/`give`/`close` reach the registered command instead of flipping a safety posture.
      const intent = parseBrowserCommandIntent(slashArgTail(trimmed), { hasReceiptFlag: hasReceiptFlag(trimmed) });
      if (intent.kind === "delegate") return { kind: "passthrough", text: trimmed };
      if (intent.kind === "set") return { kind: "browserMode", target: intent.autonomy };
      return { kind: "browserMode", target: intent.kind === "toggle" ? "toggle" : "status" };
    }
    case "/mcp": {
      // ONLY `/mcp add …` is TUI-native (a REAL config write via controller.addMcpServer). Every other
      // `/mcp …` (list/get/reconnect/enable/disable) is receipt-only and keeps routing to the backend
      // capability surface unchanged. (Casing preserved via `trimmed` — URLs/env values are case-sensitive.)
      const parts = trimmed.split(/\s+/);
      if (parts[1]?.toLowerCase() === "add") {
        return { kind: "mcpAdd", argv: parts.slice(2) };
      }
      // `/mcp key <ENV_VAR>` — open the masked secret overlay to store that server credential (3b).
      if (parts[1]?.toLowerCase() === "key" && parts[2] !== undefined && parts[2].length > 0) {
        return { kind: "mcpKey", envVar: parts[2] };
      }
      // `/mcp reconnect [name]` — MCP.4: load a configured server's tools into THIS session (no restart). A real
      // in-session re-bridge via controller.reconnectMcp (was: receipt-only). No name = every not-yet-loaded server.
      if (parts[1]?.toLowerCase() === "reconnect") {
        const target = parts[2]?.trim();
        return target !== undefined && target.length > 0 ? { kind: "mcpReconnect", target } : { kind: "mcpReconnect" };
      }
      // Surface admission is explicit: a changed tool/prompt response is never silently trusted.
      if (parts[1]?.toLowerCase() === "trust" && parts[2] !== undefined && parts[2].length > 0) {
        return { kind: "mcpTrust", target: parts[2] };
      }
      // W1-08 — `/mcp enable|disable <name>`: a REAL live toggle (config kept either way) — disable
      // unloads the server's bridged tools from this session, enable hot re-bridges them (no restart).
      // Bare (no name) stays on the backend capability surface, which lists the configured names.
      const toggleVerb = parts[1]?.toLowerCase();
      if (toggleVerb === "enable" || toggleVerb === "disable") {
        const target = parts.slice(2).find((part) => !part.startsWith("--"))?.trim();
        if (target !== undefined && target.length > 0) {
          return { kind: "mcpToggle", enable: toggleVerb === "enable", target };
        }
      }
      return { kind: "passthrough", text: trimmed };
    }
    case "/import": {
      // Phase IMPORT — read another agent CLI's config (hermes/openclaw). `/import <tool>` previews
      // (read-only); `/import <tool> apply` copies provider keys. The full arg tail is kept so the
      // advertised `apply` verb actually reaches the handler. A path or `status` is the line-mode `/import`.
      const tool = slashArgTail(trimmed).toLowerCase();
      return isLineModeImportArgument(slashArgWords(trimmed)) ? { kind: "passthrough", text: trimmed } : tool.length > 0 ? { kind: "import", tool } : { kind: "import" };
    }
    case "/schedule":
    case "/schedules": {
      // Phase V — TUI-native LOCAL scheduler (run a prompt later/recurring). The hosted `/platforms schedule`
      // pointer stays reachable under `/platforms`; this is the real in-chat scheduler the owner asked for.
      // Casing preserved (prompts + ISO times are case-sensitive).
      return { kind: "schedule", argv: slashArgWords(trimmed) };
    }
    case "/diff": {
      // UI-G4 — show the working-tree diff in the transcript, rendered through the clean ST12 diff card.
      // Bare `/diff` = uncommitted (`git diff HEAD`); flags (--staged/--base/--commit) pass to parseReviewScope.
      return { kind: "diff", argv: slashArgWords(trimmed) };
    }
    case "/config":
    case "/settings":
      return resolveTuiConfigAssignment(trimmed) ?? { kind: "passthrough", text: trimmed };
    case "/undo": {
      const words = slashArgWords(trimmed);
      if (words.length === 0) return { kind: "undo" };
      if (words.every((w) => w === "--json")) return { kind: "passthrough", text: trimmed };
      return usageAction("/undo", trimmed);
    }
    case "/redo": {
      const words = slashArgWords(trimmed);
      if (words.length === 0) return { kind: "redo" };
      if (words.every((w) => w === "--json")) return { kind: "passthrough", text: trimmed };
      return usageAction("/redo", trimmed);
    }
    default:
      // A real backend slash command — hand to the controller to route through the slash registry.
      return { kind: "passthrough", text: trimmed };
  }
}

/** Effect handlers the App supplies; the router calls exactly one per submit. Pure + testable. */
export interface TuiSubmitHandlers {
  readonly help: () => void;
  /** Open the model picker; an unknown `/model <name>` is flagged before the picker opens. */
  readonly modelPicker: (query?: string) => void;
  readonly features?: (argv: readonly string[]) => void;
  readonly onboarding: () => void;
  /** The view-only clear; `command` is `/cls` when that is what the user typed. */
  readonly clear: (command?: "/cls") => void;
  /**
   * Start a fresh conversation (`/new`). OPTIONAL: until the App supplies it, the router falls back to
   * `clear` so `/new` keeps working — but the real fix is a fresh named session, not a wiped screen.
   */
  readonly newSession?: (command?: string) => void;
  readonly exit: () => void;
  /** Interrupt the active turn (`/stop` or `/cancel`). */
  readonly interrupt: () => void;
  /** Toggle/set output verbosity (compact ↔ verbose). */
  readonly verbosity: (mode: "toggle" | "compact" | "verbose") => void;
  /** `/verbose status` (or a bare `--json`): report the output mode — never change it. */
  readonly verbosityStatus?: () => void;
  /** Open the session resume picker. */
  readonly sessions: () => void;
  /**
   * Typed `/resume <n|session-id>` / `/continue <id>`: resolve the target and resume it through the
   * picker's path (switch + transcript reload). Optional: absent ⇒ the line goes to `backendSlash`.
   */
  readonly resumeSession?: (target: string, json: boolean) => void;
  /**
   * `/rewind [n]`, `/checkpoint [n]`, `/delete confirm` — backend commands that rewrite the live model
   * history in place. Optional: absent ⇒ the line goes to `backendSlash` unchanged.
   */
  readonly transcriptRewrite?: (command: string) => void;
  /** A one-line usage hint for an argument the command does not take. Optional: absent ⇒ inert. */
  readonly usage?: (command: string, text: string) => void;
  /** `/continue`: resume a just-cancelled turn if one is pending, else fall back to the session picker. */
  readonly continueTurn: () => void;
  /** Switch theme (no name → show current + options). */
  readonly theme: (name?: string) => void;
  /**
   * Switch branding skin (T2; no name → show current + options). The App wires this live (it applies the
   * skin's accent overrides + Branding rebrand via its theme state). Optional like `vim`/`keymapConfig`:
   * a host that omits it still routes `/skin` without erroring.
   */
  readonly skin?: (name?: string) => void;
  /** Switch busy-spinner style (no name → show options). */
  readonly indicator: (name?: string) => void;
  /** Show the keybinding reference. */
  readonly keys: () => void;
  /** K2 — `/vim [on|off|status]`: set, toggle, or report composer vim mode. Optional: absent ⇒ inert. */
  readonly vim?: (mode: TuiSwitchCommandMode) => void;
  /** W2-12 — `/motion [full|reduced|off]`: set the animation motion level (no arg shows current + options). */
  readonly motion?: (level?: string) => void;
  /**
   * W2-12 — `/access on|off`: atomically set (on) / restore (off) the accessibility profile — motion,
   * theme, skin, spinner, and notification narrowing — persisted with one `(saved)` receipt. Optional
   * like `skin`/`vim`: a host that omits it still routes `/access` without erroring.
   */
  readonly access?: (on: boolean) => void;
  /** `/access status` (or a bare `--json`): report whether the profile is on — never change it. */
  readonly accessStatus?: () => void;
  /** K1 — keymap rebinding (`/keymap list|set|reset`). Optional: absent ⇒ routes but is inert. */
  readonly keymapConfig?: (argv: readonly string[]) => void;
  /** Inspect or override broad workflow routing (direct/organism/society). */
  readonly workflowMode: (mode?: ChatWorkflowRouteOverride) => void;
  /** Toggle/set society routing — turns run through the multi-agent society + live tree. */
  readonly societyMode: (mode: "toggle" | "on" | "off" | "auto" | "elastic") => void;
  /** Address a solver (or list/clear) — routes society turns to a role; still 1-in/1-out. */
  readonly talk: (target?: string) => void;
  /** Open the running-process / task manager (Phase U). */
  readonly processes: () => void;
  /** Show what Omega remembers about the user (R14) — the governed-memory differentiator, made inspectable. */
  readonly memory: () => void;
  /** `/recall <query>` / `/memory search <query>` — search the same project table `/memory` lists. */
  readonly memorySearch: (query?: string) => void;
  /** Durably persist a user-fact (D4) — `/remember <fact>`; confirms the write by reading it back. */
  readonly remember: (fact: string) => void;
  /** Verifiably erase a remembered fact (R15) — `/forget <what>`; no arg shows usage. */
  readonly forget: (query?: string, opts?: { readonly yes?: true; readonly undo?: true; readonly confirm?: true; readonly cancel?: true }) => void;
  /** Teach a correction/convention as a model turn (`/correct <text>` or `/learn <text>`). */
  readonly correction: (command: "/correct" | "/learn", prompt?: string) => void;
  /** List the tools Omega has forged for itself (R16) — `/skills`. */
  readonly skills: () => void;
  /** See/set the society depth + agent budget (R17) — `/society-config [depth|agents <n>]`. */
  readonly societyConfig: (verb?: "depth" | "agents", value?: number) => void; readonly societyMemberCopies?: (on: boolean) => void;
  /** Session-at-a-glance overview (R18) — `/overview`: model · memory · skills · society · tasks. */
  readonly overview: () => void;
  /** Show/set/cycle the named permission mode (Phase Y) — no target shows it; `cycle` steps it. */
  readonly mode: (target?: string) => void;
  /** Set, toggle, or inspect browser autonomy. */
  readonly browserMode: (target?: "auto" | "approve" | "status" | "toggle") => void;
  /** Open the in-TUI auth method menu (Phase AUTH); `requested` is what followed `/login`, if anything. */
  readonly login: (requested?: string) => void;
  /** Sign out of Future AGI AI Gateway and/or stored provider credentials (`/logout [vendor]`). */
  readonly logout?: (requested?: string) => void;
  /** Open the live Gateway credits & billing card (`/credits`, `/billing`). */
  readonly credits?: () => void;
  /** Open the Future AGI Direct Subscription card (`/subscribe`). */
  readonly subscribe?: () => void;
  /** Open the 1-command migration wizard or run a migrate subcommand (`/migrate [detect|apply|rollback]`). */
  readonly migrate?: (argv: readonly string[]) => void;
  /** Open the live Gateway/MCP tool explorer (`/tools [query]`). */
  readonly tools?: (query?: string) => void;
  /** `/model add|edit|remove|import|…` and `/provider …`: the model registry overlay (argv starts `models` or `providers`). */
  readonly modelRegistry?: (argv: readonly string[]) => void;
  /** Phase MCP — `/mcp add …`: parse the args + write a real (gated) MCP server config. */
  readonly mcpAdd: (argv: readonly string[]) => void;
  /** MCP.4 — `/mcp reconnect [name]`: load a configured server's tools into THIS session (no restart). */
  readonly mcpReconnect: (target: string | undefined) => void;
  /** Admit a changed MCP response surface and re-bridge its server. */
  readonly mcpTrust?: (target: string) => void;
  /**
   * W1-08 — `/mcp enable|disable <name>`: flip the server's `enabled` config flag (kept, never removed)
   * and apply it to THIS session (disable unloads its tools live; enable hot re-bridges). Optional like
   * `skin`/`vim`: a host that omits it still routes without erroring.
   */
  readonly mcpToggle?: (enable: boolean, target: string) => void;
  /** Phase MCP 3b — `/mcp key <ENV_VAR>`: open the masked overlay to store a server secret. */
  readonly mcpKey: (envVar: string) => void;
  /** Phase V — `/schedule …`: create/list/cancel a locally-scheduled prompt. */
  readonly schedule: (argv: readonly string[]) => void;
  /** Phase IMPORT — `/import [hermes|openclaw]`: preview importable config from another agent CLI. */
  readonly importConfig: (tool?: string) => void;
  /** UI-G4 — `/diff [--staged|--base [ref]|--commit <ref>]`: render the working-tree diff into the transcript. */
  readonly diff: (argv: readonly string[]) => void;
  /** UI-G1 — `/undo` / `/redo`: revert / re-apply the last turn's file changes. */
  readonly undo: () => void;
  /** TUI-B08 — `/trust` (open the trust card) and `/trust reset` (forget a saved `trusted`). Absent ⇒ inert. */
  readonly trust?: (reset: boolean) => void;
  readonly redo: () => void;
  /** A backend slash command (starts with "/") → route to the real registry bridge. */
  readonly backendSlash: (command: string) => void;
  /** A plain task → the model. */
  readonly task: (text: string) => void;
}

/** Route a submitted line to exactly one handler. Returns the action kind taken (for tests/telemetry). */
export function routeChatSubmit(line: string, handlers: TuiSubmitHandlers): TuiSlashAction["kind"] | "task" {
  const action = resolveTuiSlash(line);
  switch (action.kind) {
    case "help": handlers.help(); return "help";
    case "modelPicker": handlers.modelPicker(action.query); return "modelPicker";
    case "features":
      if (handlers.features !== undefined) {
        handlers.features(action.argv);
        return "features";
      }
      handlers.backendSlash(`/features${action.argv.length > 0 ? ` ${action.argv.join(" ")}` : ""}`);
      return "passthrough";
    case "onboarding": handlers.onboarding(); return "onboarding";
    case "clear": handlers.clear(action.command); return "clear";
    case "newSession": if (handlers.newSession !== undefined) { handlers.newSession(action.command); } else { handlers.clear(); } return "newSession";
    case "exit": handlers.exit(); return "exit";
    case "interrupt": handlers.interrupt(); return "interrupt";
    case "verbosity": handlers.verbosity(action.mode); return "verbosity";
    case "verbosityStatus": handlers.verbosityStatus?.(); return "verbosityStatus";
    case "sessions": handlers.sessions(); return "sessions";
    case "resumeSession": {
      if (handlers.resumeSession === undefined) {
        handlers.backendSlash(`/resume ${action.target}${action.json === true ? " --json" : ""}`);
        return "passthrough";
      }
      handlers.resumeSession(action.target, action.json === true);
      return "resumeSession";
    }
    case "transcriptRewrite": {
      if (handlers.transcriptRewrite === undefined) {
        handlers.backendSlash(action.text);
        return "passthrough";
      }
      handlers.transcriptRewrite(action.text);
      return "transcriptRewrite";
    }
    case "usage": handlers.usage?.(action.command, action.text); return "usage";
    case "continueTurn": handlers.continueTurn(); return "continueTurn";
    case "theme": handlers.theme(action.name); return "theme";
    case "skin": handlers.skin?.(action.name); return "skin";
    case "indicator": handlers.indicator(action.name); return "indicator";
    case "keys": handlers.keys(); return "keys";
    case "vim": handlers.vim?.(action.mode); return "vim";
    case "motion": handlers.motion?.(action.level); return "motion";
    case "access": handlers.access?.(action.on); return "access";
    case "accessStatus": handlers.accessStatus?.(); return "accessStatus";
    case "keymapConfig": handlers.keymapConfig?.(action.argv); return "keymapConfig";
    case "workflowMode": handlers.workflowMode(action.mode); return "workflowMode";
    case "societyMode": handlers.societyMode(action.mode); return "societyMode";
    case "talk": handlers.talk(action.target); return "talk";
    case "mode": handlers.mode(action.target); return "mode";
    case "browserMode": handlers.browserMode(action.target); return "browserMode";
    case "login": if (action.requested !== undefined) { handlers.login(action.requested); } else { handlers.login(); } return "login";
    case "logout": handlers.logout?.(action.requested); return "logout";
    case "credits": handlers.credits?.(); return "credits";
    case "subscribe": handlers.subscribe?.(); return "subscribe";
    case "migrate": handlers.migrate?.(action.argv); return "migrate";
    case "tools": handlers.tools?.(action.query); return "tools";
    case "modelRegistry": if (handlers.modelRegistry !== undefined) { handlers.modelRegistry(action.argv); } else { handlers.backendSlash(`/${action.argv[0] === "models" ? "model" : "provider"} ${action.argv.slice(1).join(" ")}`); } return "modelRegistry";
    case "mcpAdd": handlers.mcpAdd(action.argv); return "mcpAdd";
    case "mcpReconnect": handlers.mcpReconnect(action.target); return "mcpReconnect";
    case "mcpTrust": handlers.mcpTrust?.(action.target); return "mcpTrust";
    case "mcpToggle": handlers.mcpToggle?.(action.enable, action.target); return "mcpToggle";
    case "mcpKey": handlers.mcpKey(action.envVar); return "mcpKey";
    case "schedule": handlers.schedule(action.argv); return "schedule";
    case "import": handlers.importConfig(action.tool); return "import";
    case "diff": handlers.diff(action.argv); return "diff";
    case "undo": handlers.undo(); return "undo";
    case "trust": handlers.trust?.(action.reset === true); return "trust";
    case "redo": handlers.redo(); return "redo";
    case "processes": handlers.processes(); return "processes";
    case "memory": handlers.memory(); return "memory";
    case "memorySearch": handlers.memorySearch(action.query); return "memorySearch";
    case "remember": handlers.remember(action.fact); return "remember";
    case "forget": if (action.yes || action.undo || action.confirm || action.cancel) { handlers.forget(action.query, action); } else { handlers.forget(action.query); } return "forget";
    case "correction": handlers.correction(action.command, action.prompt); return "correction";
    case "skills": handlers.skills(); return "skills";
    case "societyConfig": handlers.societyConfig(action.verb, action.value); return "societyConfig"; case "societyMemberCopies": if (handlers.societyMemberCopies !== undefined) handlers.societyMemberCopies(action.on); else handlers.societyConfig(); return "societyConfig";
    case "overview": handlers.overview(); return "overview";
    case "passthrough":
      if (action.text.startsWith("/")) {
        handlers.backendSlash(action.text);
        return "passthrough";
      }
      handlers.task(action.text);
      return "task";
  }
}

/**
 * All slash command names for Tab completion — the TUI-native ones plus the full backend palette
 * (~250). Lazy + cached so importing the heavy palette only happens once, on first use.
 */
let cachedCommandNames: readonly string[] | undefined;
export async function allSlashCommandNames(): Promise<readonly string[]> {
  if (cachedCommandNames !== undefined) {
    return cachedCommandNames;
  }
  cachedCommandNames = (await allSlashCommandEntries()).map((entry) => entry.name).sort();
  return cachedCommandNames;
}

/**
 * OT-FIX-TUI-1-d: the maintainer commands (`CHAT_MAINTAINER_COMMANDS`) and their aliases, lowercase, whatever
 * OMEGA_MAINTAINER says. Without OMEGA_MAINTAINER=1 the catalog above leaves them out, so no menu, palette or Tab
 * completion offers them; each is still a registered command, and the composer takes this list as names Enter
 * runs exactly as typed. Without it, `/next` (an alias of /blockers) was read as half of `/next-step` and
 * rewritten to `/now `, and `/m1` showed "No command /m1" while Enter ran it. Lazy + cached, like the catalog.
 */
let cachedMaintainerTokens: readonly string[] | undefined;
export async function maintainerSlashTokens(): Promise<readonly string[]> {
  if (cachedMaintainerTokens !== undefined) {
    return cachedMaintainerTokens;
  }
  const { CHAT_MAINTAINER_COMMANDS, commandPaletteRecords } = await import("../command-palette.js");
  cachedMaintainerTokens = [...new Set(
    commandPaletteRecords([], { includeMaintainer: true })
      .filter((record) => CHAT_MAINTAINER_COMMANDS.includes(record.name))
      .flatMap((record) => [record.name, ...record.aliases])
      .map((token) => token.toLowerCase())
  )].sort();
  return cachedMaintainerTokens;
}

/**
 * Every name the chat answers that no list offers: the maintainer commands (above) and the hidden external
 * commands — the retired names (`/profile`, `/yolo`, …) and their aliases, which print one line naming the
 * real way. The composer takes these as names Enter runs exactly as typed: a hidden `/profile` is never
 * swapped for the listed `/profiles` it prefixes, and none of them shows "No command". Lazy + cached.
 */
let cachedUnlistedTokens: readonly string[] | undefined;
export async function unlistedSlashTokens(): Promise<readonly string[]> {
  if (cachedUnlistedTokens !== undefined) {
    return cachedUnlistedTokens;
  }
  const { createExternalPlatformSlashCommands } = await import("../external-platform-surface.js");
  // The factory only builds the command records here; nothing runs, so no surface input is needed.
  const hidden = createExternalPlatformSlashCommands({} as never)
    .filter((command) => command.hidden === true)
    .flatMap((command) => [command.name, ...(command.aliases ?? [])]);
  cachedUnlistedTokens = [...new Set([...(await maintainerSlashTokens()), ...hidden.map((token) => token.toLowerCase())])].sort();
  return cachedUnlistedTokens;
}

/** All slash commands as {name, summary} — native + the full backend palette. Lazy + cached. */
let cachedCommandEntries: readonly TuiSlashCommandInfo[] | undefined;
export async function allSlashCommandEntries(): Promise<readonly TuiSlashCommandInfo[]> {
  if (cachedCommandEntries !== undefined) {
    return cachedCommandEntries;
  }
  const entries = new Map<string, TuiSlashCommandInfo>();
  for (const c of TUI_NATIVE_COMMANDS) {
    const entry = tuiNativeCommandEntry(c);
    entries.set(c.name, entry);
    addNativeAliasEntries(entries, entry);
  }
  for (const [alias, canonical] of Object.entries(COMPETITOR_ALIASES)) {
    const turnEffect: ChatCommandTurnEffect = "command-only";
    entries.set(alias, {
      name: alias,
      summary: `alias for ${canonical}`,
      usage: `${alias} [args]`,
      category: "core",
      categoryLabel: CHAT_COMMAND_CATEGORY_LABELS.core,
      turnEffect,
      effectLabel: CHAT_COMMAND_TURN_EFFECT_LABELS[turnEffect],
      safetyLabel: CHAT_COMMAND_TURN_EFFECT_SAFETY_LABELS[turnEffect],
      isAlias: true,
    });
  }
  try {
    const { commandPaletteRecords } = await import("../command-palette.js");
    for (const record of commandPaletteRecords()) {
      const existing = entries.get(record.name);
      const examples = existing?.examples ?? record.examples?.slice(0, 2);
      const safeNext = existing?.safeNext ?? record.safeNext?.slice(0, 2);
      const enriched: TuiSlashCommandInfo = {
        name: record.name,
        summary: existing?.summary ?? record.summary,
        aliases: [...new Set([...(existing?.aliases ?? []), ...record.aliases])],
        usage: existing?.usage ?? record.usage,
        acceptsArgs: existing?.acceptsArgs ?? record.acceptsArgs,
        category: existing?.category ?? record.category,
        categoryLabel: existing?.categoryLabel ?? record.categoryLabel,
        turnEffect: existing?.turnEffect ?? record.turnEffect,
        effectLabel: existing?.effectLabel ?? CHAT_COMMAND_TURN_EFFECT_LABELS[record.turnEffect],
        safetyLabel: existing?.safetyLabel ?? CHAT_COMMAND_TURN_EFFECT_SAFETY_LABELS[record.turnEffect],
        // e.g. "/route" is a TUI alias of /workflow AND a backend record name — keep it an alias stub
        // so the menu lists one canonical command per meaning.
        ...(existing?.isAlias === true ? { isAlias: true } : {}),
        ...(examples !== undefined ? { examples } : {}),
        ...(safeNext !== undefined ? { safeNext } : {}),
      };
      entries.set(record.name, enriched);
      for (const alias of record.aliases) {
        const existingAlias = entries.get(alias);
        const keepCanonicalNative = existingAlias !== undefined && existingAlias.isAlias !== true;
        const turnEffect = existingAlias?.turnEffect ?? record.turnEffect;
        const aliasExamples = existingAlias?.examples ?? record.examples?.slice(0, 2);
        const aliasSafeNext = existingAlias?.safeNext ?? record.safeNext?.slice(0, 2);
        entries.set(alias, {
          name: alias,
          summary: existingAlias?.summary ?? `alias for ${record.name}: ${record.summary}`,
          aliases: [...new Set([...(existingAlias?.aliases ?? []), record.name])],
          usage: keepCanonicalNative
            ? (existingAlias?.usage ?? alias)
            : `${alias}${record.acceptsArgs ? " [args]" : ""}`,
          acceptsArgs: keepCanonicalNative
            ? existingAlias?.acceptsArgs === true
            : existingAlias?.acceptsArgs === true || record.acceptsArgs,
          category: existingAlias?.category ?? record.category,
          categoryLabel: existingAlias?.categoryLabel ?? record.categoryLabel,
          turnEffect,
          effectLabel: existingAlias?.effectLabel ?? CHAT_COMMAND_TURN_EFFECT_LABELS[turnEffect],
          safetyLabel: existingAlias?.safetyLabel ?? CHAT_COMMAND_TURN_EFFECT_SAFETY_LABELS[turnEffect],
          // A pre-existing CANONICAL entry under this name (e.g. a TUI-native command) stays listed;
          // only true alias stubs are tagged so menus can hide them while typed matches still work.
          isAlias: existingAlias !== undefined ? existingAlias.isAlias === true : true,
          ...(aliasExamples !== undefined ? { examples: aliasExamples } : {}),
          ...(aliasSafeNext !== undefined ? { safeNext: aliasSafeNext } : {}),
        });
      }
    }
  } catch {
    // native-only fallback
  }
  cachedCommandEntries = [...entries.values()].sort((a, b) => a.name.localeCompare(b.name));
  return cachedCommandEntries;
}

function addNativeAliasEntries(entries: Map<string, TuiSlashCommandInfo>, entry: TuiSlashCommandInfo): void {
  for (const alias of entry.aliases ?? []) {
    if (entries.has(alias)) {
      continue;
    }
    entries.set(alias, {
      name: alias,
      summary: `alias for ${entry.name}: ${entry.summary}`,
      aliases: [entry.name],
      isAlias: true,
      usage: `${alias}${entry.acceptsArgs === true ? " [args]" : ""}`,
      ...(entry.acceptsArgs !== undefined ? { acceptsArgs: entry.acceptsArgs } : {}),
      ...(entry.category !== undefined ? { category: entry.category } : {}),
      ...(entry.categoryLabel !== undefined ? { categoryLabel: entry.categoryLabel } : {}),
      ...(entry.turnEffect !== undefined ? { turnEffect: entry.turnEffect } : {}),
      ...(entry.effectLabel !== undefined ? { effectLabel: entry.effectLabel } : {}),
      ...(entry.safetyLabel !== undefined ? { safetyLabel: entry.safetyLabel } : {}),
      ...(entry.examples !== undefined ? { examples: entry.examples } : {}),
      ...(entry.safeNext !== undefined ? { safeNext: entry.safeNext } : {}),
    });
  }
}

/**
 * The full-screen TUI's own commands as the backend `/help` lists them. Fullscreen `/help all`
 * and `/help <name>` run in the backend registry, which only knew the line-mode catalog: `/help /skin`
 * said "no commands matched" and `/help /stop` gave the line-mode usage. Each entry carries the usage,
 * category and effect this view uses, and its aliases.
 */
export function tuiNativeHelpCommands(): readonly {
  readonly name: string;
  readonly summary: string;
  readonly aliases: readonly string[];
  readonly usage: string;
  readonly acceptsArgs: boolean;
  readonly category: ChatCommandCategory;
  readonly turnEffect: ChatCommandTurnEffect;
}[] {
  return TUI_NATIVE_COMMANDS.map((command) => {
    const entry = tuiNativeCommandEntry(command);
    return {
      name: entry.name,
      summary: entry.summary,
      aliases: entry.aliases ?? [],
      usage: entry.usage ?? entry.name,
      acceptsArgs: entry.acceptsArgs === true,
      category: tuiNativeCommandCategory(entry.name),
      turnEffect: entry.turnEffect ?? "command-only",
    };
  });
}

function tuiNativeCommandEntry(command: TuiSlashCommandInfo): TuiSlashCommandInfo {
  const category = tuiNativeCommandCategory(command.name);
  const turnEffect = command.turnEffect ?? "command-only";
  return {
    ...command,
    category,
    categoryLabel: CHAT_COMMAND_CATEGORY_LABELS[category],
    usage: tuiNativeUsage(command.name),
    acceptsArgs: tuiNativeAcceptsArgs(command.name),
    turnEffect,
    effectLabel: command.effectLabel ?? CHAT_COMMAND_TURN_EFFECT_LABELS[turnEffect],
    safetyLabel: command.safetyLabel ?? CHAT_COMMAND_TURN_EFFECT_SAFETY_LABELS[turnEffect],
  };
}

function tuiNativeCommandCategory(name: string): ChatCommandCategory {
  if (["/onboard", "/login", "/logout", "/credits"].includes(name)) {
    return "setup";
  }
  if (["/workflow", "/society-mode", "/talk", "/society-config", "/processes", "/schedule", "/import", "/diff", "/undo", "/redo"].includes(name)) {
    return "workflow";
  }
  if (["/memory", "/recall", "/remember", "/forget", "/dream", "/evolve", "/trajectdb", "/skills"].includes(name)) {
    return "memory";
  }
  if (["/sessions", "/resume", "/continue", "/new", "/clear", "/overview", "/exit"].includes(name)) {
    return "session";
  }
  if (["/theme", "/skin", "/indicator", "/keys", "/vim", "/keymap", "/mode", "/verbose", "/motion", "/access", "/features"].includes(name)) {
    return "operator";
  }
  if (name === "/mcp" || name === "/tools") {
    return "capabilities";
  }
  return "core";
}

function tuiNativeUsage(name: string): string {
  switch (name) {
    case "/model":
      return "/model [model|refresh]";
    case "/features":
      return "/features [list | show <key> | set <key> <value> | reset <key>]";
    case "/onboard":
      return "/onboard | /getstarted";
    case "/verbose":
      return "/verbose [compact|verbose]";
    case "/theme":
      return `/theme ${TUI_THEME_NAMES.join("|")}`;
    case "/skin":
      return `/skin ${SKIN_NAMES.join("|")}`;
    case "/indicator":
      return `/indicator ${SPINNER_STYLE_NAMES.join("|")}`;
    case "/keymap":
      return "/keymap list | /keymap set <action> <key> | /keymap reset [action] | /keymap vim|default";
    case "/workflow":
      return "/workflow elastic|auto|direct|organism|society";
    case "/society-mode":
      return "/society-mode elastic|on|auto|off";
    case "/talk":
      return "/talk [role|all]";
    case "/memory":
      return "/memory | /memory search <query>";
    case "/recall":
      return "/recall | /recall <query>";
    case "/remember":
      return "/remember <fact>";
    case "/forget":
      return "/forget <memory query> [--yes] | confirm | cancel | undo";
    case "/dream":
      return "/dream [--dry-run | status | history | rollback <dreamId>]";
    case "/evolve":
      return "/evolve [--dry-run | --apply | status]";
    case "/trajectdb":
      return "/trajectdb [status | recent [n] | search <query> | inspect <id> | connect <url> | recall on|off]";
    case "/society-config":
      return "/society-config [depth|agents] <n>";
    case "/mode":
      return "/mode [default|auto-edit|plan|full-access]";
    case "/motion":
      return `/motion ${MOTION_LEVELS.join("|")}`;
    case "/access":
      return "/access on | off";
    case "/mcp":
      return "/mcp add <name> <command...> | /mcp key <ENV_VAR> | /mcp reconnect [name] | /mcp trust <name> | /mcp enable|disable <name>";
    case "/schedule":
      return "/schedule in 5m <prompt> | every 1h <prompt> | list | cancel <id>";
    case "/import":
      return "/import [hermes|openclaw] [apply]";
    case "/diff":
      return "/diff [--staged|--base <ref>]";
    default:
      return name;
  }
}

function tuiNativeAcceptsArgs(name: string): boolean {
  return [
    "/model",
    "/features",
    "/verbose",
    "/theme",
    "/skin",
    "/indicator",
    "/keymap",
    "/workflow",
    "/society-mode",
    "/talk",
    "/memory",
    "/recall",
    "/remember",
    "/forget",
    "/dream",
    "/evolve",
    "/trajectdb",
    "/society-config",
    "/mode",
    "/motion",
    "/access",
    "/mcp",
    "/schedule",
    "/import",
    "/diff",
  ].includes(name);
}

/** The layered TUI /help: one screen of common tasks. The full catalog stays behind `/help all`. */
const TUI_HELP_SECTIONS: readonly { readonly title: string; readonly commands: readonly { readonly name: string; readonly hint: string }[] }[] = [
  {
    title: "Start",
    commands: [
      { name: "/new", hint: "start a fresh chat" },
      { name: "/resume", hint: "pick up a past conversation" },
      { name: "/model", hint: "choose which AI model to use" },
      { name: "/login", hint: "connect an AI provider (sign in or paste a key)" },
    ],
  },
  {
    title: "Work with files & code",
    commands: [
      { name: "/add <path>", hint: "share a file or folder with the chat" },
      { name: "/diff", hint: "see what files were changed" },
      { name: "/undo", hint: "undo the file changes from the last reply" },
    ],
  },
  {
    title: "Agents & apps",
    commands: [
      { name: "/agents", hint: "see agents working for you in the background" },
      { name: "/connect", hint: "connect apps and tools" },
      { name: "/memory", hint: "project memory — /recall <q> searches · /remember <fact>" },
    ],
  },
  {
    title: "Control",
    commands: [
      { name: "/stop", hint: "stop the current response" },
      { name: "/settings", hint: "show effective settings" },
      { name: "/exit", hint: "leave (your chat is saved)" },
    ],
  },
];

/**
 * Render the /help body shown in the transcript: ≤22 lines of common tasks in plain words.
 * `extra` (the full catalog) is accepted for compatibility; the exhaustive listing lives at /help all.
 */
export function renderTuiHelp(extra: readonly TuiSlashCommandInfo[] = []): string {
  void extra;
  const nameWidth = Math.max(...TUI_HELP_SECTIONS.flatMap((section) => section.commands.map((command) => command.name.length)));
  return [
    "Omega — chat that can read files, run code, and work in the background.",
    "Just type what you want. Commands are optional shortcuts.",
    "",
    ...TUI_HELP_SECTIONS.flatMap((section) => [
      section.title,
      ...section.commands.map((command) => `  ${command.name.padEnd(nameWidth)}  ${command.hint}`),
    ]),
    "",
    "More: /help all shows every command · /help <word> searches (e.g. /help git)",
  ].join("\n");
}

/**
 * OT-FIX-TUI-2 — `/clear <word>`: the words line mode's `/clear` takes (clear-surface.ts). No word or a
 * screen word is this view-only clear; a context word is a fresh conversation through the backend `/new`,
 * which resets the model history the way line-mode `/clear` does. Any other word: undefined (usage line).
 */
function resolveTuiClearWords(words: readonly string[]): TuiSlashAction | undefined {
  if (words.length === 0) return { kind: "clear" };
  const word = words.length === 1 ? words[0]!.toLowerCase() : "";
  if (CLEAR_SCREEN_WORDS.has(word)) return { kind: "clear" };
  if (CLEAR_CONTEXT_WORDS.has(word)) return { kind: "newSession", command: `/clear ${word}` };
  return undefined;
}
const CLEAR_SCREEN_WORDS: ReadonlySet<string> = new Set(["screen", "terminal", "display", "tty"]);
const CLEAR_CONTEXT_WORDS: ReadonlySet<string> = new Set(["context", "chat", "conversation", "history", "reset", "new"]);

/**
 * OT-FIX-TUI-2 — `/keymap vim` and `/keymap default` switch vim keys, exactly as `/config keymap=vim|default`
 * does (they used to reach the rebinding usage line and change nothing). Undefined: a rebinding verb.
 */
function keymapVimAction(argv: readonly string[]): TuiSlashAction | undefined {
  const word = argv.length === 1 ? argv[0]!.toLowerCase() : "";
  if (word === "vim") return { kind: "vim", mode: "on" };
  if (word === "default") return { kind: "vim", mode: "off" };
  return undefined;
}

/**
 * OT-FIX-TUI-2 — `/import <path>` (a first argument holding `/`, `.`, `\` or `~`) and `/import status` are
 * the line-mode `/import`: a workspace file loaded into the next prompt, or the Claude/Codex/AGENTS import
 * setup. They go to the backend as typed; they used to become a world import of a "tool" named like the path.
 */
function isLineModeImportArgument(words: readonly string[]): boolean {
  const first = words[0];
  if (first === undefined) return false;
  return /[.\/\\~]/.test(first) || (words.length === 1 && first.toLowerCase() === "status");
}

/** `/model …` and `/models …` verbs that edit the model registry overlay instead of opening the picker. */
export const TUI_MODEL_REGISTRY_VERBS = ["add", "edit", "remove", "rm", "import", "hide", "unhide", "show", "validate", "compaction"] as const;
/** `/provider …` verbs (bare `/provider` lists). */
export const TUI_PROVIDER_REGISTRY_VERBS = ["add", "list", "discover", "remove", "rm"] as const;

/**
 * `/model add …`, `/models import …` and the rest of the registry verbs, and every `/provider …` form, as a
 * `modelRegistry` action; undefined for a `/model <query>` the picker answers.
 */
export function modelRegistrySlashAction(token: string, words: readonly string[]): TuiSlashAction | undefined {
  const verb = words[0]?.toLowerCase();
  if (token === "/provider" || token === "/providers") {
    if (verb === undefined) return { kind: "modelRegistry", argv: ["providers", "list"] };
    if ((TUI_PROVIDER_REGISTRY_VERBS as readonly string[]).includes(verb)) return { kind: "modelRegistry", argv: ["providers", verb, ...words.slice(1)] };
    return { kind: "usage", command: "/provider", text: "/provider add [--openai-compatible <base-url>] | /provider list | /provider discover <id> | /provider remove <id>" };
  }
  if ((token === "/model" || token === "/models") && verb !== undefined && (TUI_MODEL_REGISTRY_VERBS as readonly string[]).includes(verb)) {
    return { kind: "modelRegistry", argv: ["models", verb, ...words.slice(1)] };
  }
  return undefined;
}
