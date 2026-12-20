import type { K1DisplayCarrier } from "../decision-surface-envelope.js";
/**
 * The data contract for the Ink chat TUI. Every component is a pure function of (its slice of this
 * state + the theme), so components can be built and render-tested in isolation, and the app/controller
 * wiring is separate. The backend bridge (ChatTuiController) feeds these shapes; the React app holds
 * them as state and passes slices down.
 */
import type { TuiTheme } from "./theme.js";
import type { rememberVerifiedUserFact } from "../memory-operator.js";
import type { ConnectorStatus } from "../connectors.js";
import type { McpServerEntry } from "../../mcp-command.js";
import type { McpAddProbeOutcome } from "../mcp-probe.js";
import type { ScheduledTask, ScheduleTrigger } from "../scheduler.js";
import type { ChatSessionSummary } from "../session-controls.js";
import type { ChatCompletionListPathEntries } from "../input-completion.js";
import type { SocietyTree } from "../../society/contract.js";
import type { RunningProcess } from "../process-registry.js";
import type { ChatPermissionMode } from "../operator-state.js";
import type { ChatRequestedModel } from "../session-model-label.js";
import type { ChatWorkflowRouteOverride } from "../workflow-route-override.js";
import type { ChatWorkflowMode, ChatWorkflowStatus } from "../workflow-route-status.js";
import type { ChatWorkflowTurnReceipt } from "../workflow-turn-receipt.js";
import type { TuiOAuthLoginHooks } from "./oauth-login-relay.js";
import type { PendingLoginInfo } from "./pending-login.js";
import type { DiffSummary } from "./markdown-format.js";

export type TuiRole = "user" | "assistant" | "system" | "tool";

/** A settled tool outcome, persisted either as one card or as part of an exploration group. */
export interface TuiToolCard {
  readonly name: string;
  readonly state: TuiToolState;
  readonly detail?: string;
  readonly output?: string;
  /** The full untouched receipt behind a condensed `output`, shown by `/verbose` (evidence, never destroyed). */
  readonly raw?: string;
  readonly summary?: string;
  readonly elapsedMs?: number;
  /** Precomputed full-diff summary captured before settled-card truncation (preserves exact totals and file list). */
  readonly diffSummary?: DiffSummary;
  /** True when the diff payload was truncated before storage, so the card displays a visible preview-truncation notice. */
  readonly diffTruncated?: boolean;
  /** Total line count of the full diff before truncation. */
  readonly diffTotalLines?: number;
}

export interface TuiCompactionSummary {
  readonly label: string;
  readonly text: string;
  /** The turns the fold recorded it folded; absent when the summary was saved without that count. */
  readonly turns?: number;
}

export interface TuiMessage {
  readonly answerLinks?: readonly import("./answer-links.js").AnswerLink[];
  readonly id: string;
  readonly role: TuiRole;
  /** Markdown text (assistant) or plain text (user/system). */
  readonly text: string;
  /**
   * A restored `/compact` summary row: its label (`summary (turns 1–2)`) and the summary
   * text exactly as the session store holds it. Painted as a muted system block, not as a user turn.
   */
  readonly compactionSummary?: TuiCompactionSummary;
  /** For a `tool` card: the tool that ran and its outcome (persisted into the transcript). */
  readonly tool?: TuiToolCard;
  /** Consecutive successful read-only tools, coalesced into one transcript entry. */
  readonly toolGroup?: readonly TuiToolCard[];
  /** Immutable managed-workspace context recorded with this durable message. */
  readonly managedAttachments?: readonly TuiManagedAttachmentManifest[];
  /** Server-recorded research provenance for this durable managed message. */
  readonly managedSources?: readonly TuiManagedSourceManifest[];
  /**
   * What this message does to the answer text still streaming in the live region. Default: an
   * `assistant` message REPLACES it (a-seg / a-final carry the accepted text); any other role KEEPS it
   * live, so a mid-turn notice never erases what the operator is reading. `fold` settles the partial
   * text above this message first (a terminal error); `discard` drops it (a handoff's unresolved
   * narration).
   */
  readonly liveStream?: "keep" | "fold" | "discard";
  /**
   * Model-steering machinery (completion/verification gates, progress and repetition guards,
   * source-diversity and post-answer audit receipts). The App renders it only under `/verbose`; the
   * compact default never shows it. The status line still names the work while it runs.
   */
  readonly verboseOnly?: true;
}

export type TuiToolState = "queued" | "running" | "ok" | "failed";

export interface TuiTool {
  readonly id: string;
  readonly name: string;
  readonly state: TuiToolState;
  /** Short args/command preview shown on the card header (ST2b). */
  readonly detail?: string;
  /** The tool's output/result body (ST2c) — rendered truncated under the card. */
  readonly output?: string;
  /** The full untouched receipt behind a condensed `output`, shown by `/verbose`. */
  readonly raw?: string;
  /** Short human-readable result summary for compact transcript rows. */
  readonly summary?: string;
  readonly elapsedMs?: number;
}

export type TuiWorkflowMode = ChatWorkflowMode;
export type TuiWorkflowStatus = ChatWorkflowStatus;

/** The live status the bottom HUD renders. */
export interface TuiStatus {
  /** The id the session runs (`claude-fable-5-1`); the picker's current marker and the prices read it. */
  readonly model: string;
  /**
   * The name typed for the session's model and the id it named (`--model fable`, `/model fable`). The HUD shows it
   * beside {@link model} while that id is current: `fable-5-1 (from fable)`.
   */
  readonly requestedModel?: ChatRequestedModel | undefined;
  readonly providerId?: string;
  /**
   * F31 — the model-picker vendor (a {@link TuiModelOption.vendor}) the live route is bound to.
   * `providerId` is the provider INSTANCE id — on the OpenAI route it is the model id itself — so it
   * cannot tell the picker which vendor row is current; without this the vendor list opened on row 1.
   */
  readonly vendor?: string;
  /**
   * True only when chat silently fell back to the offline echo provider because NOTHING requested a
   * backend (no flag, no config, no login) — the HUD renders that as "offline echo — /login". An EXPLICIT
   * `--backend echo` run keeps this false and shows "echo" honestly. Mirrors
   * `ChatBackendResolution.keylessFallback` (backend-resolution.ts).
   */
  readonly keylessFallback?: boolean;
  readonly branch?: string;
  /** Approval/patch posture: "on-request" (asks per action) · "auto-edit" (pre-approved prefixes) · "read-only". */
  readonly mode?: string;
  /** Native reasoning effort in use: "low" · "medium" · "high" · "xhigh" · "max" (from operator state; change with `/effort`). */
  readonly effort?: string;
  /**
   * The effort levels the CURRENT model takes, lowest first (`model-effort-profile.ts`). Empty: the model takes
   * no effort setting. Undefined: not known (the `/effort` menu then offers the whole ladder).
   */
  readonly effortLevels?: readonly string[] | undefined;
  /** True when no level is sent and the model runs on its own default until one is picked. */
  readonly effortModelDecides?: boolean | undefined;
  /**
   * The current route's fast tier, present only when it offers one: its name, whether it is on, and the one-line
   * cost trade-off. The status line shows a `fast` tag while it is on.
   */
  readonly fast?: { readonly label: string; readonly on: boolean; readonly tradeoff: string } | undefined;
  /**
   * Whether the compact bottom status line is shown (`/statusline on|off`). Undefined means "shown" —
   * the flag only ever has to turn it OFF, so every surface that never sets it keeps today's HUD.
   */
  readonly statusline?: boolean;
  readonly sandbox: boolean;
  readonly turn: number;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly costUsd: number;
  readonly costPriced: boolean;
  readonly contextUsed?: number;
  readonly contextMax?: number;
  /**
   * W1-01 — what fills `contextUsed`, in tokens (system/instructions · pinned files · history ·
   * tool schemas). `estimated` is true until provider-reported usage confirms the chars/4
   * estimate — display surfaces label such counts with `~`.
   */
  readonly contextSegments?: {
    readonly system: number;
    readonly pins: number;
    readonly history: number;
    readonly toolSchemas: number;
    readonly estimated: boolean;
  };
  readonly bgTasks: number;
  /** True while a turn is in flight (drives the spinner). */
  readonly busy: boolean;
  /**
   * Marks THIS status frame as a genuine turn/command completion (the controller's settle path).
   * The App drains ONE queued item per settle frame — never on a bare busy:false edge, which also
   * fires on interrupt (Esc must HOLD the queue) and on a slash finishing mid-turn.
   */
  readonly settledTurn?: boolean;
  /**
   * Marks the frame that ends the STARTUP busy period (the session just became ready). The HUD is
   * busy ("starting") while the session boots, so the App queues anything typed then; this frame
   * drains ONE of those items exactly like a settle frame, instead of leaving them parked until an
   * unrelated turn settles. Kept apart from `settledTurn` because startup is not a turn.
   */
  readonly sessionReady?: boolean;
  /** "ready" | "thinking" | "running tools" | "error" | … */
  readonly statusLabel: string;
  /** Last visible route choice: direct, organism/task-tree, or live society. */
  readonly workflow?: TuiWorkflowStatus;
  /** Last settled workflow route receipt for audit/debug surfaces. */
  readonly workflowReceipt?: ChatWorkflowTurnReceipt | undefined;
  /**
   * Managed-daemon truth for the active durable conversation. This is deliberately metadata-only:
   * bearer credentials and submitted prompts never enter the TUI status or transcript.
   */
  readonly managed?: TuiManagedState;
  /**
   * Live Future AGI AI Gateway session & credit billing telemetry (never contains raw tokens).
   */
  readonly gateway?: {
    readonly authenticated: boolean;
    readonly userEmail?: string;
    readonly userName?: string;
    readonly orgName?: string;
    readonly plan?: string;
    readonly balanceUsd?: number;
    readonly sessionSpendUsd?: number;
    readonly monthlySpendUsd?: number;
    readonly topUpUrl?: string;
    readonly gatewayUrl?: string;
  };
  /** Live Memory Dreaming posture shown in the TUI status HUD. */
  readonly dreaming?: {
    readonly enabled: boolean;
    readonly status?: "idle" | "running" | "ready";
    readonly lastDreamAt?: string;
  };
  /** Number of available tools (Gateway + MCP + local) shown in the TUI HUD. */
  readonly toolCount?: number;
  /** True when opt-in automatic per-turn model selection is enabled. */
  readonly autoModel?: boolean;
}

/** A server-authoritative resource associated with a managed conversation. */
export interface TuiManagedLink {
  readonly href: string;
  readonly label: string;
}

/** A content-addressed artifact returned by the managed workspace API. */
export interface TuiManagedArtifactLink extends TuiManagedLink {
  readonly id: string;
  readonly sha256: string;
}

/** Immutable Library item provenance bound to a managed create or follow-up turn. */
export interface TuiManagedAttachmentManifest {
  readonly itemId: string;
  readonly hash: string;
  readonly title: string;
  readonly bytes: number;
  readonly mediaType?: string;
}

/** A durable source cited by a managed message. */
export interface TuiManagedSourceManifest {
  readonly url: string;
  readonly title: string;
  readonly via: "web_search" | "browser";
  readonly snippet?: string;
  readonly accessedAt?: string;
}

/** A caller-selected Library item, before the daemon resolves it into an immutable manifest. */
export interface TuiManagedAttachmentInput {
  readonly itemId: string;
}

/**
 * The durable managed-run projection carried in status frames. Consumers can render these links directly
 * without reconstructing them from a transcript or trusting model-generated URLs.
 */
export interface TuiManagedState {
  readonly transport: "managed";
  readonly conversationId?: string;
  /** Last accepted durable workspace-event sequence (the SSE resume cursor). */
  readonly sequence?: number;
  readonly runStatus?: "active" | "waiting_approval" | "done" | "error" | "canceled";
  readonly phase?: string;
  readonly currentTool?: string;
  readonly browser?: TuiManagedLink;
  readonly artifacts: readonly TuiManagedArtifactLink[];
  /** Current composer selection, applied to the next managed create or follow-up only. */
  readonly pendingAttachments?: readonly TuiManagedAttachmentInput[];
  /** Immutable manifests recovered from the conversation's durable messages. */
  readonly attachmentManifest?: readonly TuiManagedAttachmentManifest[];
  /** Durable source manifests recovered from the conversation's messages. */
  readonly sources?: readonly TuiManagedSourceManifest[];
  readonly taskTree?: TuiManagedLink & { readonly integrity?: string };
  readonly evidence?: TuiManagedLink & { readonly verified?: boolean; readonly integrity?: string };
}

export type TuiManagedControlAction = "cancel" | "pause" | "resume" | "stop";

export interface TuiManagedControlResult {
  readonly ok: boolean;
  readonly action: TuiManagedControlAction;
  /** True when a lost/ambiguous mutation response was resolved by the authoritative control status. */
  readonly reconciled?: boolean;
  readonly note: string;
}

export type TuiApprovalDecision = "once" | "session" | "always" | "deny";
export type TuiSocietyRoutingMode = "off" | "on" | "auto" | "elastic";

/** Terminal cleanup either completed, or timed out while ownership remains available for retry. */
export type TuiShutdownResult =
  | { readonly ok: true }
  | {
      readonly ok: false;
      readonly code: "TUI-CLEANUP-DEADLINE";
      readonly retryable: true;
      readonly pendingGovernedCommands: number;
    };

/** A managed browser login pause. The URL is a destination only, never a credential-bearing callback. */
export interface TuiBrowserLoginTakeover {
  readonly kind: "browser_login_takeover";
  /** Exact task-owned session used by browser-capable TUI hosts. */
  readonly sessionId?: string;
  readonly loginUrl?: string;
}

/** Why a deny was sent when the person did not choose it (see `TuiController.resolveApproval`). */
export type TuiApprovalDenyCause = "interrupted" | "timed_out";

export interface TuiApprovalRequest extends K1DisplayCarrier {
  /** Display-only provenance, retained before previews remove or clip external text. */
  readonly hasHiddenControlCharacters?: boolean;
  /** Display-only count of sensitive spans masked when sanitizing this card for terminal display. */
  readonly maskedSpanCount?: number;
  readonly id: string;
  readonly command: string;
  /** Separate lane provenance, including legacy approvals; sanitize at paint, never join to command. */
  readonly origin?: string;
  readonly risk: string;
  readonly factor?: string;
  /** Server or gate context that supplements the actionable command preview. */
  readonly detail?: string;
  /** Structured action kind when the approval source provides one. */
  readonly kind?: string;
  /** Original request timestamp when available. */
  readonly requestedAt?: string;
  /** Explicit capabilities for this approval; omitted for the local once/session/always/deny flow. */
  readonly allowedDecisions?: readonly TuiApprovalDecision[];
  /** When false, the "always" option is hidden (no durable store for this gate). */
  readonly allowPermanent?: boolean;
  /** Present only when a managed browser login has paused the agent for the operator. */
  readonly takeover?: TuiBrowserLoginTakeover;
  /**
   * The gate established that the path this action writes resolves inside the workspace (a file
   * edit/write under the workspace root). Only a file-edit card that carries `true` may open on `once`
   * (`approval-default-tier.ts`); absent means unknown, and unknown opens on `deny`.
   */
  readonly workspaceContained?: boolean;
  /**
   * Stamped ONLY by the live controller on a card its own approval gate raised (the local classifier
   * rated it; `workspaceContained` was computed here). A card without it — a managed agent's, a remote
   * workspace's — never opens on `once` (`approval-default-tier.ts`); the workspace relay strips it.
   */
  readonly fromLocalGate?: boolean;
}

export interface TuiModelOption {
  readonly vendor: string;
  readonly label: string;
  readonly defaultModel: string;
  readonly configured: boolean;
  readonly via?: "env" | "connect" | "local" | "none";
  /** OpenAI OAuth selects the Codex backend and its narrower model catalog. */
  readonly authMode?: "oauth" | "apiKey";
  /**
   * How this provider authenticates, when that is NOT "paste an API key". `service-account` is the house
   * Vertex model: a Google service-account JSON key FILE, so a row that reads "needs VERTEX key" is
   * telling the user to go find a thing that does not exist. `local-cli` is the local Claude Code CLI.
   */
  readonly credential?: "service-account" | "local-cli";
  /**
   * A keyless local server (Ollama, LM Studio) after the TUI asked it (TUI-B06): `running · 2 models`, or
   * `not running: start it with \`ollama serve\``. Absent until the server has been asked.
   */
  readonly serverStatus?: string;
}

export type TuiOnboardingCompletion =
  | {
      readonly ok: true;
      readonly backend: string;
      readonly model: string;
      readonly completedAt: string;
      readonly providerId?: string;
      readonly liveRebound?: boolean;
    }
  | {
      readonly ok: false;
      readonly reason: string;
    };

export type TuiModelSwitchResult =
  | {
      readonly ok: true;
      readonly vendor: string;
      readonly model: string;
      readonly providerId: string;
      readonly liveRebound?: boolean;
    }
  | {
      readonly ok: false;
      readonly reason: string;
    };

/** Reasoning/thinking stream (when the model exposes it). */
export interface TuiThinking {
  readonly text: string;
  readonly streaming: boolean;
}

/**
 * F30 — the App-owned display settings, as the operator state reports them: the TUI theme name (one of
 * `TUI_THEME_NAMES`), vim editing mode, verbose output, and the `/raw` unstyled-source mode.
 */
export interface TuiDisplayPreferences {
  readonly theme: string;
  readonly vim: boolean;
  readonly verbose: boolean;
  readonly raw: boolean;
}

/** Common prop carried by every component. */
export interface WithTheme {
  readonly theme: TuiTheme;
}

/** Identifies which side owns backend truth for this TUI controller. */
export type TuiControllerIdentity =
  | { readonly kind: "local" }
  | { readonly kind: "remote"; readonly origin: string };

/**
 * The backend bridge. The React app calls `start` once with handlers, then renders whatever flows in.
 * A real controller wraps the existing chat backend (agent runtime, slash registry, tools); a mock
 * controller (scripted events) powers render tests + the first integration milestone.
 */
export interface ChatTuiController {
  /**
   * Omitted by legacy/local controllers. Remote controllers expose a sanitized origin so the App never
   * falls back to local backend state for a remote conversation.
   */
  readonly controllerIdentity?: TuiControllerIdentity;
  start(handlers: TuiEventHandlers): void | Promise<void>;
  /** User submitted a line (a task or a /slash command). */
  submit(text: string): void;
  /** Ctrl-C / interrupt the active turn. Remote controllers may wait for server acknowledgement. */
  interrupt(): void | Promise<void>;
  /** RESUME-AFTER-CANCEL: re-run the most-recently-cancelled turn (e.g. a society run stopped by Esc).
   *  Returns true when there was cancelled work to resume; false so the caller can fall back (e.g. to
   *  the session picker). Local-only; remote/managed controllers omit it. */
  resumeInterrupted?(): boolean;
  /** RESUME-AFTER-CANCEL: whether a cancelled turn is available for `/continue` to pick up. */
  hasInterruptedTurn?(): boolean;
  /** Drop a cancelled-turn resumable (e.g. `/new` starts a fresh session — continue-after-cancel must not follow). */
  clearInterruptedTurn?(): void;
  /**
   * TUI-B08 — the directory-trust posture just changed (the trust card, `/trust`): rebuild the agent's
   * instructions from a fresh read so the next turn follows it, and say what that did to the instruction files.
   * Returns the files now withheld, or undefined when the runtime has not assembled its instructions yet (it reads
   * the decision itself then). Local-only; remote/managed controllers omit it.
   */
  applyDirectoryTrust?(): readonly string[] | undefined;
  /** Managed durable-run controls. Local controllers omit this surface. */
  controlManagedTask?(action: TuiManagedControlAction): Promise<TuiManagedControlResult>;
  /**
   * Resolve a pending approval. Remote controllers may wait for server acknowledgement. `cause` says
   * why a `deny` was sent when the person did NOT choose it — the turn was stopped at the card
   * (`interrupted`) or the unattended auto-deny fired (`timed_out`) — so the model is told "no answer",
   * not "the operator declined". Absent ⇒ the person chose deny.
   */
  resolveApproval(id: string, decision: TuiApprovalDecision, cause?: TuiApprovalDenyCause): void | Promise<void>;
  /**
   * Dispatch a backend slash command against the controller's LIVE persistent session (the real
   * slash registry), rendering its output to the transcript. When present, the App routes backend
   * `/…` commands here so stateful commands mutate the same session as turns.
   */
  dispatchSlash?(line: string): void;
  /** Run a `!cmd` quick-shell through the governed sandbox, rendering output to the transcript. */
  runShell?(cmd: string): void;
  /** Pick a model from the model picker (vendor id). */
  selectModel?(vendor: string): void;
  /** Switch to a concrete vendor/model pair in this live session. */
  switchModel?(vendor: string, modelId?: string, requestedName?: string): Promise<TuiModelSwitchResult>;
  /** Opt-in per-turn automatic model selection toggle. */
  setAutoModel?(enabled: boolean): void;
  /**
   * Ask each local model server (Ollama, LM Studio) whether it is running and which models it has, then push
   * the model options again (`onModelOptions`). The App calls it when the model picker or the first-run
   * chooser opens, so a running server shows as ready with its installed models (TUI-B06).
   */
  refreshModelOptions?(): void;
  /** Complete first-run onboarding with a real provider/model and persist setup completion. */
  completeOnboarding?(vendor: string): TuiOnboardingCompletion | Promise<TuiOnboardingCompletion>;
  /**
   * Read and persist an existing Codex login; never a Claude Code login.
   * Omitted vendors preserves unrestricted Codex reuse. An empty list reads and stores nothing.
   * The full-screen menu passes only the vendors allowed by its shared menu rule.
   */
  loginReuse?(vendors?: readonly import("../reusable-login.js").ReusableLoginVendor[]): Promise<{ ok: boolean; vendor?: string; reason?: string }>;
  /** Refuse every menu sign-in before opening a browser, reading credentials or showing key entry. */
  readonly signInRefusal?: string;
  /** Label used when the App settles its own backend work; absent means the ordinary ready label. */
  readonly idleStatusLabel?: string;
  /**
   * Open the Anthropic Console's API-keys page in the system browser, so the user can create a key to
   * paste (F-L04-03: Omega has no Claude plan sign-in). Returns the page's address.
   */
  openAnthropicConsole?(): Promise<{ readonly url: string }>;
  /** Phase AUTH — persist a pasted API key for a vendor; refreshes the model list. A `notice` is shown as it is. */
  loginApiKey?(vendor: string, key: string): Promise<{ ok: boolean; vendor?: string; reason?: string; notice?: string }>;
  /**
   * Phase AUTH — browser OAuth login for a vendor (opens the system browser); refreshes the model list.
   * `hooks.confirmTerms` asks the subscription terms on the TUI's card and `hooks.onProceed` fires once they
   * are acknowledged, before the browser opens (X03). `declined` is set when the user went back from the card.
   * `hooks.onWaiting` fires as the browser or device step starts, so the TUI can show the waiting status;
   * `cancelled` (Esc or `/login cancel`, see {@link cancelOAuthLogin}) and `timedOut` say how a login ended
   * without a credential, with `reason` as the one line to show.
   */
  loginOAuth?(vendor: string, hooks?: TuiOAuthLoginWaitHooks): Promise<TuiOAuthLoginResult>;
  /**
   * Stop the browser or device login that is waiting: its callback listener closes (or polling stops), nothing
   * is stored, and its `loginOAuth` settles with `cancelled`. `cancelled: false` when no login was waiting.
   */
  cancelOAuthLogin?(): { readonly cancelled: boolean; readonly vendor?: string };
  /** Phase AUTH — verify local Claude Code (`claude auth status --json`) and bind `claude-code` without storing any token. */
  loginClaudeCode?(): Promise<{ ok: boolean; vendor?: string; reason?: string }>;
  /** List the connector catalog with live connected status (for onboarding). */
  listConnectors?(): readonly ConnectorStatus[];
  /** Add a connector by id (writes the real MCP config). Returns an honest follow-up note. */
  addConnector?(id: string): { readonly ok: boolean; readonly note?: string } | Promise<{ readonly ok: boolean; readonly note?: string }>;
  /** Phase MCP — add an arbitrary MCP server in-chat (writes the real config, gated `trusted:false`). */
  addMcpServer?(entry: McpServerEntry): { readonly ok: boolean; readonly note?: string };
  /** W2-06 — probe-first `/mcp add`: connect + list tools BEFORE saving; failure saves `enabled:false`. */
  probeAddMcpServer?(entry: McpServerEntry): Promise<McpAddProbeOutcome>;
  /** MCP.4 — hot-reconnect: load a configured server's tools into THIS session (no restart). Omit target = all not-yet-loaded. */
  reconnectMcp?(target?: string): Promise<{ readonly ok: boolean; readonly note: string }>;
  /** Admit the latest pinned tools/prompts surface for one server. */
  trustMcpSurface?(target: string): Promise<{ readonly ok: boolean; readonly note: string }>;
  /** Phase MCP 3b — store a server secret (by env var) to the governed 0600 store; injected at next start. */
  storeMcpSecret?(envVarName: string, value: string): void;
  /** Phase IMPORT.2 — copy provider keys from another CLI (hermes/openclaw) into the connect store (no echo). */
  importProviderKeys?(tool: string): Promise<{ readonly imported: readonly string[]; readonly note?: string }>;
  /**
   * W3-07 — `/import <tool>` world import: land another CLI's world as RESUMABLE session records,
   * instruction files as governed project memory, and MCP servers via the consent/probe path —
   * every write receipted in a hash-chained journal so `/import undo <id>` reverses the whole run.
   * The full arg tail is passed through (verbs: `<tool>` preview · `<tool> apply` · `undo [id]`).
   */
  importWorld?(rawTool: string | undefined): Promise<{ readonly text: string }>;
  /**
   * `/import agents` — import from REAL locally-installed agent CLIs (Claude Code, Codex, Gemini, Cursor).
   * `scan`/no verb SCANS the machine (read-only) and lists what's importable; `apply` lands their MCP
   * servers (probe-first, trusted:false) + custom instructions (a reversible .omega/instructions.md block).
   */
  importLocalAgents?(rawArgs: string | undefined): Promise<{ readonly text: string }>;
  /** UI-G4 — `/diff [args]`: compute the working-tree diff + render it into the transcript as a clean diff card. */
  showDiff?(argv: readonly string[]): void;
  /** UI-G1 — `/undo`: reverse-apply the last turn's file edits (git apply -R). */
  undoEdits?(): void;
  /** UI-G1 — `/redo`: re-apply the last undone turn's file edits. */
  redoEdits?(): void;
  /**
   * Phase V — schedule a prompt to run later/recurring (persisted, fires through onScheduledFire). A
   * command monitor is inspected by the sandbox first and may be confirmed on the approval card; a
   * refusal REJECTS with the reason (`ScheduleRefusedError`) and nothing is scheduled.
   */
  scheduleTask?(spec: { readonly prompt: string; readonly trigger: ScheduleTrigger }): Promise<ScheduledTask>;
  /** Phase V — list scheduled tasks (for `/schedule list` + the process panel). */
  listScheduledTasks?(): readonly ScheduledTask[];
  /** Phase V — cancel a scheduled task by id. */
  cancelScheduledTask?(id: string): boolean;
  /** Cancel a specific BACKGROUND task by id (R23, `/processes` per-process kill). */
  cancelBackgroundTask?(id: string): void;
  /** W2-05 — kill ONE governed shell child (a `/processes` shell row, id `pid-<n>`) SIGTERM→SIGKILL; resolves an honest receipt. */
  killProcess?(id: string): Promise<{ readonly ok: boolean; readonly note: string }>;
  /** Phase V — fire a named event, running any tasks waiting on it (+ downstream chains). */
  fireSchedulerEvent?(name: string): readonly ScheduledTask[];
  /** Phase V — register the handler that runs a fired task's prompt (the App enqueues it as a turn). */
  /** `origin` is "scheduled" for every fired prompt: the host fired it, and it is not the operator's turn. */
  onScheduledFire?(cb: (prompt: string, origin: "scheduled") => void): void;
  /** List this project's persisted sessions (for the resume picker, SE1). */
  listSessions?(): Promise<readonly ChatSessionSummary[]>;
  /** the id of the session this controller runs now (local controllers), for the live session view. */
  currentSessionId?(): string;
  /** Load a session's transcript as TUI messages (for resume reload, SE1b). */
  loadSessionTranscript?(id: string): Promise<readonly TuiMessage[]>;
  /** Attach this controller to an existing remote session and replay its governed event stream. */
  attachSession?(id: string): Promise<void>;
  /** Select a durable managed conversation, restore its state, and resume its stream when active. */
  resumeManagedSession?(id: string): Promise<readonly TuiMessage[]>;
  /** Stage ordered Library item ids for the next managed create or follow-up. */
  setManagedAttachments?(attachments: readonly TuiManagedAttachmentInput[]): readonly TuiManagedAttachmentInput[];
  /** List a directory's governed entries for `@`-path mention completion in the composer (I4). */
  listPathEntries?: ChatCompletionListPathEntries;
  /** Toggle society mode (Phase F): when on, a turn runs through the multi-agent society + live tree. */
  setSocietyMode?(on: boolean): void;
  /** L4 dual-process AUTO routing: when on, the engagement gate decides per turn whether to engage the society. */
  setSocietyAuto?(on: boolean): void;
  /** Phase ELASTIC / EL1: route turns through the elastic fork–join (membership scales to the decomposition). */
  setSocietyElastic?(on: boolean): void;
  /** Whether society routing is currently active (fixed, auto, or elastic). */
  societyMode?(): boolean;
  /** The precise society routing mode for UI initialization/status. */
  societyRoutingMode?(): TuiSocietyRoutingMode;
  /** Current broad workflow route control: auto/direct/organism/society/elastic. */
  workflowMode?(): ChatWorkflowRouteOverride;
  /** Set the broad workflow route control. This composes society routing with the organism task-tree path. */
  setWorkflowMode?(mode: ChatWorkflowRouteOverride): void;
  /** The current society depth + agent budget (R17, `/society-config`) — see what the multi-agent run will use. */
  societyConfig?(): { readonly depth: number; readonly maxAgents?: number; readonly maxDepth?: number; readonly memberCopies?: boolean };
  /** Set the society recursion depth (0–4) for future turns (R17); returns the clamped value applied. */
  setSocietyDepth?(n: number): number;
  /** Set the society agent budget (max agents) for future turns (R17); returns the clamped value applied. */
  setSocietyAgents?(n: number): number;
  /** Turn the opt-in member copies on or off for future society turns (`/society-config member-copies on|off`); returns the setting applied. */
  setSocietyMemberCopies?(on: boolean): boolean;
  /** Address (Phase G): route the next society turn to a role/solver (undefined = the whole society). 1-in/1-out. */
  setAddressee?(solver: string | undefined): void;
  /** The current addressee, if any. */
  addressee?(): string | undefined;
  /** List running processes/tasks for the `/processes` manager (Phase U). */
  listProcesses?(): readonly RunningProcess[];
  /** The deliberate facts Omega remembers about the user in this workspace (R14, `/memory`) — inspectable
   *  governed memory. Resolves to the stored `user-fact` contents (newest-ish first), or [] if none / no store. */
  recallUserFacts?(): Promise<readonly string[]>;
  /** Full project memory table (facts + conventions + session notes) — `/memory` / bare `/recall`. */
  inspectProjectMemory?(): Promise<string>;
  /** Search project memory — `/recall <query>` and `/memory search <query>`. */
  searchProjectMemory?(query: string): Promise<string>;
  /** Verifiably erase the remembered user-facts matching `query` (R15, `/forget`); resolves to what was erased +
   *  a SHA-256 proof per record (re-read-confirmed absent). Capped; only deletes deliberate user-facts. Rejects with the
   *  fixed value-free note "could not read memory; nothing was forgotten" when the memory cannot be read. */
  previewForgetUserFact?(query: string): Promise<readonly { readonly content: string; readonly derived: boolean }[]>;
  forgetUserFact?(query: string): Promise<readonly { readonly content: string; readonly proofSha256: string; readonly verified: boolean }[]>;
  undoForgetUserFact?(): Promise<readonly { readonly content: string; readonly id: string }[]>;
  /** Durably persist a deliberate user-fact (D4, `/remember <fact>`) and read it back before reporting success;
   *  returns the stored content and optional masking notice; `ok` requires confirmed presence. */
  rememberUserFact?(fact: string): ReturnType<typeof rememberVerifiedUserFact>;
  /** The tools the society has forged for itself + persisted (R16, `/skills`) — concrete self-built capabilities
   *  that compound across sessions. Admission-gated (safe) only. */
  listForgedSkills?(): readonly { readonly name: string; readonly description: string }[];
  /** SW-TOOLS-11: the `/skills` rows of the learned skills and runbooks this session loaded (each marked LEARNED, with its source and admission), and those a store holds that did not load. */
  listLearnedSkills?(): readonly string[];
  /** The current named permission mode (Phase Y): default | auto-edit | plan | full-access. */
  permissionMode?(): ChatPermissionMode;
  /** Set the named permission mode (Phase Y) — drives the approval-gate policy + HUD tag. */
  setPermissionMode?(mode: ChatPermissionMode): void;
  /** Cycle the permission mode (Phase W, Shift+Tab) through default→auto-edit→plan; returns the new mode. */
  cyclePermissionMode?(): ChatPermissionMode;
  /** Current browser-autonomy posture. */
  browserAutonomy?(): "auto" | "approve";
  /** Update browser autonomy without changing file or shell permission policy. */
  setBrowserAutonomy?(mode: "auto" | "approve"): void;
  /** True when initial provider startup failed (TUI-STARTUP-001) and no live session is active. */
  hasStartupFailure?(): boolean;
  /** Retry provider startup in-process after fixing credentials (e.g. via /login or /retry-start). */
  retryStart?(overrideVendor?: string): Promise<{ ok: boolean; reason?: string }>;
  /**
   * F30 — the display settings this screen owns (the App keeps them in React state + the preferences
   * file). The App calls this at mount and on every change so the backend receipts that report them
   * (`/status`, `/config`, `/terminal-setup`) describe the screen the user is looking at. Remote and
   * demo controllers may omit it.
   */
  syncDisplayPreferences?(prefs: TuiDisplayPreferences): void;
  /**
   * Await terminal resource cleanup after `stop()` has made the UI immediately non-interactive.
   * Older/demo/managed controllers may omit it when they have no local async resources to drain.
   */
  shutdown?(): Promise<TuiShutdownResult>;
  stop(): void;
  /** The session's title (`/title`, `/rename`, a resumed session's saved title); the terminal title shows it. */
  sessionTitle?(): string | undefined;
  /** The App cleared the view itself (`/clear`, `/cls`), without the controller; the terminal title starts its heading over. */
  noteViewCleared?(): void;
}

export interface TuiEventHandlers {
  onMessage(message: TuiMessage): void;
  onStreamDelta(text: string): void;
  onStreamEnd(): void;
  onTool(tool: TuiTool): void;
  onThinking(thinking: TuiThinking): void;
  onStatus(status: Partial<TuiStatus>): void;
  onApproval(request: TuiApprovalRequest): void;
  /** Remote-controller hook for a matching approval resolved by another client or a server acknowledgement. */
  onApprovalResolved?(id: string): void;
  onModelOptions(options: readonly TuiModelOption[]): void;
  /** Society live tree update (Phase F) — fired per event during a society turn; undefined when no tree. */
  onSocietyTree?(tree: SocietyTree | undefined): void;
  /**
   * F2 — the command registry had no command for this dispatched slash line (its "Unknown command"
   * card is already on the way). Lets the TUI give a sentence that merely began with `/` back to the
   * user instead of losing it. Not fired for hosted-backend refusals, which are real answers.
   */
  onUnknownSlash?(line: string): void;
  /**
   * The model sent output the controller does not stream: answer text or reasoning held behind the candidate-
   * resolution boundary until validated, or a provider chunk with nothing to show (Chat Completions reasoning is
   * kept, not streamed). Carries no text: it only tells the live activity line the stream is alive, never stalled.
   */
  onStreamHeld?(chars: number): void;
  onExit(): void;
}

/** The TUI's hooks for a browser or device login: the terms card and proceed line, plus the waiting status. */
export interface TuiOAuthLoginWaitHooks extends TuiOAuthLoginHooks {
  /** The browser or device step started (after the terms): show the waiting status until `loginOAuth` settles. */
  readonly onWaiting?: (info: PendingLoginInfo) => void;
}

/** What `loginOAuth` settles with. */
export interface TuiOAuthLoginResult {
  readonly ok: boolean;
  readonly vendor?: string;
  /** The one line to show when `ok` is false. */
  readonly reason?: string;
  /** The user went back from the subscription terms card. */
  readonly declined?: boolean;
  /** Stopped with Esc or `/login cancel`: the listener closed and nothing was stored. */
  readonly cancelled?: boolean;
  /** The browser never called back, or the device code was not approved, in time. */
  readonly timedOut?: boolean;
}
