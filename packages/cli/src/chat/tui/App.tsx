import { useComposerDraft } from "./composer-draft.js";
import { getProviderCredential } from "../../auth/keyring.js";
import { resolveVendorArgument, unknownVendorMessage } from "../../connect/vendor-argument.js";
import { parseAutoModelArgument } from "../auto-model-selector.js";
import { offlineSlashRefusal } from "./backend-bridge.js";
import { registerTuiExitEpilogue } from "./exit-epilogue.js";
import { Box, Text, useApp, useInput, useStdin, useStdout, type DOMElement } from "ink";
import { lazy, memo, Suspense, useCallback, useEffect, useMemo, useReducer, useRef, useState, useSyncExternalStore, type RefObject } from "react";
import { detectReusableLogins as probeReusableLogins, reusableLoginOffer, type ReusableLoginVendor } from "../reusable-login.js";
import { Branding } from "./components/Branding.js";
import { Transcript } from "./components/Transcript.js";
import { FullscreenTranscript } from "./components/FullscreenTranscript.js";
import { FULLSCREEN_WHEEL_ROWS, useFullscreenTranscript } from "./use-fullscreen-transcript.js";
import { StreamingAssistant } from "./components/StreamingAssistant.js";
import { createLiveStreamStore, type LiveStreamStore } from "./live-stream-store.js";
import { TipsBar } from "./components/TipsBar.js";
import { useLiveBlockBudget } from "./use-live-block-budget.js";
import { COMPOSER_ALT_ENTER_MS, disableKeyboardEnhance, enableKeyboardEnhance, sanitizePastedText, writeTtyControlSequence } from "./terminal-input.js";
import { Composer, modelArgSource, type ComposerSubmitOptions } from "./components/Composer.js";
import { QuickHelp } from "./components/QuickHelp.js";
import { StatusBar } from "./components/StatusBar.js";
import { GatewayStatusHeader } from "./components/GatewayStatusHeader.js";
import { InsufficientCreditsCard, type InsufficientCreditsInfo } from "./components/InsufficientCreditsCard.js";
const GatewayCreditsCard = lazy(() => import("./components/GatewayCreditsCard.js").then((m) => ({ default: m.GatewayCreditsCard })));
const GatewayModelPicker = lazy(() => import("./components/GatewayModelPicker.js").then((m) => ({ default: m.GatewayModelPicker })));
const ToolsExplorerOverlay = lazy(() => import("./components/ToolsExplorerOverlay.js").then((m) => ({ default: m.ToolsExplorerOverlay })));
const MigrateWizardOverlay = lazy(() => import("./components/MigrateWizardOverlay.js").then((m) => ({ default: m.MigrateWizardOverlay })));
const SubscribeCardOverlay = lazy(() => import("./components/SubscribeCardOverlay.js").then((m) => ({ default: m.SubscribeCardOverlay })));
const AuthProvidersOverlay = lazy(() => import("./components/AuthProvidersOverlay.js").then((m) => ({ default: m.AuthProvidersOverlay })));
import { resolveDesignerTheme } from "./themes.js";
import type { MigrationPlan } from "../../migrate/index.js";
import {
  FUTURE_AGI_SUBSCRIBE_URL,
  FUTURE_AGI_TOPUP_URL,
  listProviderSummaries,
  loadAuthKeyring,
  refreshProviderTokenIfNeeded,
  normalizeProviderId,
  removeProviderCredential,
  switchActiveProvider,
  type SubscribeViewData
} from "../../auth/index.js";
import {
  clearGatewayAuth,
  loadGatewayAuth,
  updateStoredGatewayBalance,
  type StoredGatewayAuth
} from "../../gateway-auth-store.js";
import type {
  GatewayCatalogModel,
  GatewayCatalogTool,
  GatewayCreditsResponse
} from "../../gateway-client.js";
const loadGatewayClient = () => import("../../gateway-client.js");
const loadMigrate = () => import("../../migrate/index.js");
import {
  getLatestGatewayBillingSnapshot,
  subscribeGatewayBillingUpdates
} from "../gateway-billed-cost.js";
import { ApprovalOverlay, approvalTimeoutFromEnv } from "./components/ApprovalOverlay.js";
import { ApprovalWaitingBanner } from "./components/ApprovalWaitingBanner.js";
import { approvalReleaseReason, useApprovalSubmission } from "./useApprovalSubmission.js";
import { ModelPicker } from "./components/ModelPicker.js";
import { OnboardingWizard, type WizardState } from "./components/OnboardingWizard.js";
import { answerLinks } from "./answer-links.js";
import { TrustPrompt, trustCardFooterKeysForWidth, trustCardOpensOn, trustCommandCard, type TrustCommandCard, type TrustPromptChoice } from "./components/TrustPrompt.js";
import { CommandPalette } from "./components/CommandPalette.js";
import { WorkingIndicator } from "./components/WorkingIndicator.js";
import { SessionPicker } from "./components/SessionPicker.js";
import { SocietyTreePanel } from "./components/SocietyTreePanel.js";
import { SocietyActivityPanel } from "./components/SocietyActivityPanel.js";
import { SocietySummaryLine } from "./components/SocietySummaryLine.js";
const SocietyWatchOverlay = lazy(() => import("./components/SocietyWatchOverlay.js").then((m) => ({ default: m.SocietyWatchOverlay })));
import { EMPTY_WATCH_LEDGER, foldSocietyWatch, type SocietyWatchLedger } from "./society-watch-ledger.js";
import { CrewStrip } from "./components/CrewStrip.js";
import { buildCrewStrip } from "./crew-strip.js";
import { ProcessPanel, type ProcessPanelKeyAction } from "./components/ProcessPanel.js";
import { WorkflowReceiptPanel } from "./components/WorkflowReceiptPanel.js";
import { workflowReceiptSettledLine, workflowReceiptIsNotable } from "./workflow-receipt-chip.js";
import { TodoPanel } from "./components/TodoPanel.js";
import { annotateTodoChanges, formatTodoArchiveLine, loadResumedTodoModel, readLiveTaskTreeTodo, retireLiveTaskTreeTodo, todoModelFromSocietyTree, type TodoModel } from "./todo-feed.js";
import { AUTH_MENU_REUSABLE_LOGINS, AuthOverlay, SubscriptionTermsCard, authMenuOffers, oauthMethodToVendor, type AuthMethod } from "./components/AuthOverlay.js";
import { checkManagedLoginPolicy, loadManagedSettings, type ManagedLoginMethod } from "../managed-settings.js";
import { CONNECT_OAUTH_PROVIDERS } from "../../connect/providers.js";
import { TERMS_DECLINED_LINE, type SubscriptionTermsRequest } from "./oauth-login-relay.js";
import { createStreamEventBatcher, isLabelOnlyStatusPatch } from "./stream-event-batcher.js";
import { ApiKeyOverlay } from "./components/ApiKeyOverlay.js";
import { McpSecretOverlay } from "./components/McpSecretOverlay.js";
import { Configurator, type ConfiguratorOption } from "./components/Configurator.js";
import { ElicitationForm } from "./components/ElicitationForm.js";
import { tuiElicitationOf, acceptElicitation, declineElicitation, cancelElicitation, type ElicitationRequest, type ElicitationResult } from "../elicitation.js";
import { formatBrowserAutonomyChange, formatBrowserAutonomyStatus } from "./browser-command-intent.js";
import { clearViewOnlyReceipt } from "../transcript-deletion-copy.js";
import { slashQuestionHint, tuiSlashQuestionOf, type SlashQuestion } from "../slash-question-channel.js";
import {
  formatSessionMutationRefusedReceipt,
  formatSteerEmptyNotice,
  formatSteerQueuedInsteadReceipt,
  resolveSessionMutationDisposition,
  sessionMutatingBackendSlash,
  STARTUP_STATUS_LABEL,
  resolveSteerDisposition,
} from "./busy-input-policy.js";
import { resolveResumeTarget } from "./resume-target.js";
import type { RunningProcess } from "../process-registry.js";
/** Standing Society solver roles (mirrors `society/run-society.ts` without eagerly importing the Society runner). */
const SOCIETY_ROLES: readonly string[] = ["manager", "researcher", "implementer", "critic"];
import { describePermissionMode } from "../operator-state.js";
import { formatChatEmptyStateReceipt } from "../empty-state-next-steps.js";
import { resolveTuiPermissionModeTarget, tuiHiddenFullAccessRefusal } from "./permission-mode-target.js";
import { TUI_MEMORY_JSON_UNSUPPORTED } from "../memory-operator.js";
import { sessionCostBudgetFromEnv, stepChatEffort } from "../operator-effort.js";
import { isChatNativeEffortLevel } from "../model-effort-profile.js";
import { modelAwareSlashArgChoices } from "./effort-slash-args.js";
import type { ChatSessionSummary } from "../session-controls.js"; import { formatTranscriptTurnCount, resumedTurnCount } from "../transcript-turns.js";
import { currentLiveChatSessionRef } from "../session-switch.js";
import { renderKeybindings } from "./keybindings.js";
import { editLineInEditor, type EditLineInEditorOptions } from "../input-source.js";
import { readSystemClipboard, type TuiClipboardContent, type TuiClipboardReader } from "./clipboard.js";
import {
  applyKeymapCommand,
  bindingMatches,
  describeTuiKeymap,
  fileTuiKeymapStore,
  metaChordActs,
  resolveTuiKeymap,
  type TuiKeymapStore
} from "./keymap.js";
import type { TuiSlashCommandInfo } from "./slash.js";
import type { TuiManagedControlAction, TuiMessage } from "./types.js";
import { allSlashCommandEntries, unlistedSlashTokens } from "./slash.js";
import { applyTuiEvent, initialTuiState, type TuiAppState, type TuiEvent } from "./state.js";
import { formatExitStats, filesTouchedInDiffs, writerCardDiffs } from "./turn-summary.js";
import { isFileWriterTool } from "./tool-diff-evidence.js";
import { safeTuiError, safeTuiHandlers, safeTuiText } from "./error-safety.js";
import { signInFailureText } from "./sign-in-failure.js";
// W3-11 — first-touch hints (fire once at the behavior fork, from capabilities never exercised) +
// rotating welcome tips generated from the palette registry (can't rot). Pure logic + a durable
// fired-hints store; the used-command signal comes from the durable input history already loaded here.
import {
  fileFirstTouchHintStore,
  firstTouchHintsFilePath,
  isFileWritingToolCard,
  memoryFirstTouchHintStore,
  selectFirstTouchHint,
  type FirstTouchHintStore
} from "../first-touch-hints.js";
import { rotatingWelcomeTip, usedCommandTokens } from "../generated-tips.js";
import {
  REMOTE_MANAGED_COMMANDS,
  allSlashCommandNames,
  remoteUnsupportedSlashNotice,
  renderTuiHelp,
  routeChatSubmit,
  sessionMutationCommandOf,
  shouldDispatchSlashToRemoteController,
} from "./slash.js";
import { slashCommandOpensArgumentComposer } from "./slash-command-preview.js";
import { parseMcpAddArgs } from "../mcp-add.js";
import { formatMcpBridgeOfferToolList, mcpBridgeOfferAnswer } from "../mcp-probe.js";
import { parseScheduleCommand, nextFireOf, scheduledLineRefusal, type ScheduledTask } from "../scheduler.js";
import { isScheduleDaemonAlive, readScheduleDaemonHeartbeat, resolveScheduleDaemonHeartbeatPath } from "../../schedule-daemon.js";
import { detectImportSources, describeImportSource } from "../import-config.js";
import {
  completeTuiOnboardingAfterProviderAuth,
  completeTuiOnboardingSelection,
  pickQuickStartModelOption,
} from "./onboarding-completion.js";
import { persistOnboardingDismissal } from "../onboarding-persistence.js";
import { setupRecapModelLine } from "../onboarding-wizard.js";
import { modelPickNeedsApiKey } from "../auth-actions.js";
import {
  adoptDirectoryTrustDecision,
  buildTrustCeremony,
  describeDirectoryTrustNow,
  directoryTrustSessionNote,
  directoryTrustUnsavedNote,
  DIRECTORY_TRUST_LATER_NOTE,
  DIRECTORY_TRUST_REDUCED_NOTE,
  DIRECTORY_TRUST_TRUSTED_NOTE,
  forgetDirectoryTrustDecision,
  holdDirectoryTrustForSession,
  resolveDirectoryTrust,
  resolveGitRoot,
  savedDirectoryTrustDecision,
  type TrustCeremonyModel,
} from "../directory-trust.js";
import { startTuiModelSwitch, typedModelName } from "./model-switch-action.js";
const loadModelListRefresh = () => import("../../connect/model-list-refresh.js");
import {
  renderWorkflowModeInspect,
  renderWorkflowModeSetReceipt,
  workflowModeUiRoutingState,
} from "./workflow-mode-action.js";
import { renderTuiOverviewCard } from "./overview-card.js";
import {
  renderSocietyConfigInspect,
  renderSocietyConfigSetReceipt, renderSocietyMemberCopiesSetReceipt,
  renderSocietyModeSetReceipt,
  type TuiSocietyRoutingReceiptMode,
} from "./society-mode-action.js";
import { defaultTuiTheme, detectColorCapability, plainTuiTheme, resolveTuiTheme, TUI_THEME_NAMES, TUI_SPINNER_FRAMES, SPINNER_STYLE_NAMES, SPINNER_STYLES, resolveSpinnerFrames, type TuiTheme } from "./theme.js";
import { applySkin, DEFAULT_SKIN_NAME, resolveSkin, SKIN_NAMES, TUI_SKINS } from "./skin.js";
import { TUI_SKIN_OPERATOR_GLOSSES, TUI_THEME_OPERATOR_GLOSSES } from "./theme-operator-copy.js";
import {
  fileTuiPreferencesStore,
  memoryTuiPreferencesStore,
  noColorThemeNotice,
  seedTuiAppearance, readChatConfigVimPreference,
  tuiPreferencesFilePath,
  type TuiPreferences,
  type TuiPreferencesStore,
} from "./preferences.js";
import { MOTION_LEVELS, type MotionLevel } from "./motion.js";
import { runFeaturesCommand } from "../../features/feature-slash.js";
import { accessAppearance, accessNotifyToggles, accessProfileReceipt, accessProfileStatusLine } from "./access-profile.js";
import {
  fileNotifySettingsStore,
  memoryNotifySettingsStore,
  notifySettingsFilePath,
  type NotifySettingsStore,
} from "../notify-sinks.js";
import { createTuiTurnQueue, formatQueuePreviewFooter, formatTuiTurnQueueAddRefusal, tuiTurnQueueOf, type TuiTurnQueue } from "./turn-queue.js";
import { tuiMcpToggleOf } from "./mcp-toggle.js";
import {
  parseSteerCommand,
  formatSteerIdleNotice,
  composeSteerFlushText,
  tuiSteerOf,
  type TuiSteerController,
} from "../steer-delivery.js";
import { collapsePaste, expandPastePlaceholders, type CollapsedPaste } from "./paste-collapse.js";
import { deliverClipboardText } from "../clipboard-delivery.js";
import { useLiveState } from "./live-state.js";
import {
  fileTuiInputHistoryStore,
  memoryTuiInputHistoryStore,
  tuiInputHistoryFilePath,
  type TuiInputHistoryStore,
} from "./input-history-store.js";
import type { ChatActiveTurnQueueItem } from "../active-turn-command-queue.js";
import type { ChatTuiController, TuiApprovalDecision, TuiApprovalDenyCause, TuiApprovalRequest, TuiStatus } from "./types.js";
import { TranscriptPager } from "./components/TranscriptPager.js";
import { MOUSE_ENABLE, MOUSE_DISABLE, parseMouseEvent } from "./mouse.js";
import { useTerminalInputGuard } from "./use-terminal-input-guard.js";
import { resolveTypedModelTarget } from "./model-query.js";
import {
  buildTranscriptEntries,
  codeBlockChoiceText,
  codeBlockReceiptJson,
  codeBlockReceiptLine,
  copyReceiptJson,
  copyReceiptLine,
  parsePagerCommand,
  rawModeJson,
  rawModeReceipt,
  rawModeStatusLine,
  resolveCodeBlockCopyTarget,
  resolveCopyTarget,
  type CopyDelivery,
  type TranscriptSource,
} from "./transcript-source.js";

/** Ink flushes a lone trailing ESC in its own immediate; submit only after that immediate runs. */
export function deferControllerSubmitUntilInkFlush(submit: () => void): void {
  queueMicrotask(() => { setImmediate(submit); });
}

const BRACKETED_PASTE_ENABLE = "\x1b[?2004h";
const BRACKETED_PASTE_DISABLE = "\x1b[?2004l";
/**
 * Idle Ctrl-C is a DOUBLE press: the first arms + hints ("press Ctrl-C again to exit"), only a
 * second within this window exits. One stray keystroke must never kill the session (the help text
 * already promised "a second Ctrl-C at an idle prompt exits" — the implementation now matches).
 */
export const IDLE_CTRL_C_EXIT_WINDOW_MS = 1_500;
/** A model switch that has not answered after this long says it is still working (network rebinds). */
export const MODEL_SWITCH_PENDING_NOTE_MS = 600;
/** …and after this long, that it is slow — the current model stays active until the switch lands. */
export const MODEL_SWITCH_SLOW_NOTE_MS = 20_000;
/** Ctrl-T waits this long for the durable session record, then opens the pager on the live view. */
export const PAGER_RECORD_TIMEOUT_MS = 2_500;
/** Ctrl-X / /sessions waits this long for the session list, then gives up and says so. */
export const SESSION_LIST_TIMEOUT_MS = 6_000;
/** A load that finishes sooner than this shows no "loading…" line at all. */
const OVERLAY_LOADING_NOTE_MS = 300;
/** How many collapsed pastes one draft's ledger keeps (a draft can't reasonably hold more). */
const PASTE_LEDGER_MAX = 32;
/** How many recent lines keep their paste payloads for ↑ recall in token form. */
const RECALLED_PASTE_LINES_MAX = 64;
/** How often an open `/ps` panel re-reads the live process list (f0000). Data, not animation. */
const PROCESS_PANEL_REFRESH_MS = 1_000;

/** A bounded wait ran out (the underlying work may still finish; its result is ignored). */
class DeadlineExceeded extends Error {}

/** Settle with `promise`, or reject with {@link DeadlineExceeded} after `ms`. */
function withDeadline<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new DeadlineExceeded(`no answer after ${ms} ms`)), ms);
    promise.then(
      (value) => { clearTimeout(timer); resolve(value); },
      (error: unknown) => { clearTimeout(timer); reject(error); },
    );
  });
}
/** An idle Esc this soon after an Esc that stopped a turn is the second tap of that gesture (ms). */
export const ESC_STOP_DOUBLE_TAP_MS = 1_000;

export interface ChatAppProps {
  readonly controller: ChatTuiController;
  readonly initialStatus: TuiStatus;
  readonly theme?: TuiTheme;
  readonly onboarding?: boolean; /** First run with no model and no saved login (`shouldAutoOpenLoginMenu`): open the login menu once trust is answered. */ readonly autoOpenLoginMenu?: boolean;
  /** W3-05 — the resolved directory trust ceremony to run before the first turn (undefined = the
   *  directory is already decided or demo). TUI-B08: asked FIRST, before the setup wizard (never double-prompted). */
  readonly trustCeremony?: TrustCeremonyModel;
  /** Test seam: fixed terminal width (defaults to the live stdout columns). */
  readonly columns?: number;
  /** Test seam: fixed terminal height (defaults to the live stdout rows) — used by full-screen mode. */
  readonly rows?: number;
  /** R3 — full-screen app mode: a contained alt-screen layout (fixed header, bounded auto-scroll transcript,
   *  pinned composer + status) instead of native scrollback. Opt-in (`--fullscreen`); default stays scrollback. */
  readonly fullscreen?: boolean; readonly plain?: boolean;
  readonly workspaceRoot?: string;
  readonly env?: NodeJS.ProcessEnv;
  /** Backend slash-command bridge (real registry). Injectable for tests; defaults to the live bridge. */
  readonly dispatchBackend?: (command: string, signal?: AbortSignal) => Promise<string>;
  /**
   * I3 — Ctrl-G "edit the draft in $EDITOR" round-trip. Injectable for tests; defaults to the real
   * {@link editLineInEditor} (temp file + $VISUAL/$EDITOR on the TTY, fail-soft to the unchanged line).
   */
  readonly editInEditor?: (line: string, options?: EditLineInEditorOptions) => Promise<string> | string;
  /** K1 — keymap override store. Injectable for tests; defaults to `~/.omega/tui-keymap.json`. */
  readonly keymapStore?: TuiKeymapStore;
  /**
   * WOW-5 — which coding-agent logins already exist on this machine, deciding whether the auth menu
   * leads with "reuse". Injectable for tests, which must NOT read the developer's real home (that
   * would make the menu order — and therefore every digit assertion against it — machine-dependent).
   * Defaults to the real two-`stat` probe.
   */
  readonly detectReusableLogins?: () => readonly ReusableLoginVendor[];
  /**
   * W2-03 — `/copy` clipboard delivery seam. Injectable for tests (never touch the real
   * clipboard); defaults to the real OSC-52 + OS-bridge path built in the component.
   */
  readonly copyToClipboard?: (text: string) => CopyDelivery;
  /**
   * The system clipboard READER behind ⌃V and `/paste`. Injectable for tests (never read the real
   * clipboard); defaults to the platform helpers in `clipboard.ts`.
   */
  readonly readClipboard?: TuiClipboardReader;
  /** Test seam: how long an approval decision may go unacknowledged (defaults to 15s). */
  readonly approvalSubmitTimeoutMs?: number;
  /** Draft typed during fast-boot before the full controller finished hydrating. */
  readonly initialDraft?: string;
  /** Prompts submitted during fast-boot before the full controller finished hydrating. */
  readonly initialSubmits?: readonly { readonly text: string; readonly options?: ComposerSubmitOptions }[];
  /** The launch's session-only motion level (`OMEGA_REDUCED_MOTION`, a non-TTY stdout); beats the saved `/motion`. */
  readonly motionOverride?: MotionLevel;
}

interface AppBridgeTicket {
  readonly generation: number;
  readonly controller: AbortController;
  readonly claimsBusy: boolean;
}

/** A one-line human summary of a scheduled task (Phase V) — trigger + next-fire/condition + the prompt. */
function describeScheduledTask(task: ScheduledTask): string {
  const prompt = task.prompt.length > 60 ? task.prompt.slice(0, 57) + "…" : task.prompt;
  if (task.trigger.kind === "monitor") {
    const check = task.trigger.check;
    const cond = check.kind === "file-exists"
      ? `when file ${check.path} exists`
      : check.kind === "command"
        ? `when \`${check.command}\` succeeds`
        : `when ${check.url} is reachable`;
    return `${cond} · "${prompt}"`;
  }
  if (task.trigger.kind === "event") {
    return `on event "${task.trigger.event}" · "${prompt}"`;
  }
  const next = nextFireOf(task);
  const when = next !== undefined ? new Date(next).toLocaleString() : task.status;
  const cadence = task.trigger.kind === "every" ? "every " + Math.round(task.trigger.intervalMs / 1000) + "s · " : "";
  return `${cadence}next ${when} · "${prompt}"`;
}

/**
 * W4-02 — an open live-preview configurator (the `/theme`, `/skin`, or spinner picker). Carries the
 * appearance snapshot taken when the overlay opened so Esc can RESTORE it exactly (the preview mutates
 * the live theme/skin/spinner state as the highlight moves; a cancel replays this snapshot).
 */
interface ConfiguratorSession {
  readonly kind: "theme" | "skin" | "indicator";
  readonly theme: TuiTheme;
  readonly themeName: string;
  readonly skinName: string;
  readonly spinnerFrames: readonly string[];
}

/**
 * The Ink chat application. Composes the components into the Hermes-style layout:
 *   ┌ branding
 *   │ transcript (flexGrow — scrolls)
 *   │ live streaming assistant (in-flight turn)
 *   │ overlay (onboarding / model picker / approval) — mounts over the composer when active
 *   │ composer (input)
 *   └ status bar (pinned bottom)
 * State lives in a pure reducer fed by the controller's events; the controller owns the backend.
 */
function safeProcessRow(process: RunningProcess): RunningProcess {
  return {
    ...process,
    label: safeTuiText(process.label),
    ...(process.detail !== undefined ? { detail: safeTuiText(process.detail) } : {})
  };
}

/** Ink's transcript uses message ids as React keys, so repair duplicate backend/persisted ids at the boundary. */
function uniqueTuiMessage(message: TuiMessage, usedIds: Set<string>): TuiMessage {
  if (!usedIds.has(message.id)) {
    usedIds.add(message.id);
    return message;
  }
  let suffix = 2;
  let id = `${message.id}:${suffix}`;
  while (usedIds.has(id)) {
    suffix += 1;
    id = `${message.id}:${suffix}`;
  }
  usedIds.add(id);
  return { ...message, id };
}

/** F26 — the one-line receipt when /model closes without a switch. With no model bound (the keyless
 *  fallback) there is nothing to keep, and its internal provider name must never be shown as a model. */
function modelKeptLine(status: TuiStatus, modelId: string): string {
  return status.keylessFallback === true
    ? "offline echo — /login or /model <vendor> <model> to choose one"
    : `model unchanged — kept ${modelId}`;
}

/** Resolved once the launch trust card is answered; the controller starts after it (the card blocks repo content). */
function launchTrustAnswerSignal(): { readonly answered: Promise<void>; readonly answer: () => void } {
  let answer: () => void = () => {};
  const answered = new Promise<void>((resolve) => { answer = resolve; });
  return { answered, answer };
}

const OverlayStrayDraft = memo(function OverlayStrayDraft({
  theme,
  draftStore,
}: {
  readonly theme: TuiTheme;
  readonly draftStore: { readonly subscribe: (listener: () => void) => () => void; readonly getPaintedText: () => string };
}) {
  const draft = useSyncExternalStore(draftStore.subscribe, draftStore.getPaintedText);
  if (draft.trim().length === 0) return null;
  return <Text color={theme.muted} wrap="truncate-start">{`› ${draft.replace(/\s+/gu, " ").trim()}  · kept for your message`}</Text>;
});

const ApprovalOverlayWithDraft = memo(function ApprovalOverlayWithDraft({
  draftStore,
  baseRows,
  ...rest
}: Omit<Parameters<typeof ApprovalOverlay>[0], "rows"> & {
  readonly draftStore: { readonly subscribe: (listener: () => void) => () => void; readonly hasNonWhitespace: () => boolean };
  readonly baseRows: number;
}) {
  const hasDraft = useSyncExternalStore(draftStore.subscribe, draftStore.hasNonWhitespace);
  return <ApprovalOverlay {...rest} rows={Math.max(8, baseRows - (hasDraft ? 1 : 0))} />;
});

const LiveStreamingRegion = memo(function LiveStreamingRegion({
  liveStreamStore,
  liveRef,
  theme,
  tools,
  settledRun,
  verbose,
  frames,
  motion,
  columns,
  maxRows,
  fullscreen,
  progressGrouping,
  activityLine,
}: {
  readonly liveStreamStore: LiveStreamStore;
  readonly liveRef: RefObject<DOMElement | null>;
  readonly theme: TuiTheme;
  readonly tools: readonly import("./types.js").TuiTool[];
  readonly settledRun: readonly import("./types.js").TuiToolCard[];
  readonly verbose: boolean;
  readonly frames: readonly string[];
  readonly motion: MotionLevel;
  readonly columns: number;
  readonly maxRows: number;
  readonly fullscreen: boolean;
  readonly progressGrouping: boolean;
  readonly activityLine: boolean;
}) {
  const live = useSyncExternalStore(liveStreamStore.subscribe, liveStreamStore.getSnapshot);
  const thinkingActive = live.thinking !== undefined && (live.thinking.text.length > 0 || live.thinking.streaming);
  const streamingActive = live.streaming.length > 0 || tools.length > 0 || settledRun.length > 0 || thinkingActive;
  if (!streamingActive) return null;
  return (
    <Box ref={liveRef} flexDirection="column" flexShrink={fullscreen ? 0 : 1} overflowY="hidden" justifyContent="flex-end">
      <Box flexDirection="column" flexShrink={0}>
        <StreamingAssistant
          theme={theme}
          streamingText={live.streaming}
          {...(live.thinking !== undefined ? { thinking: live.thinking } : {})}
          tools={tools}
          settledRun={settledRun}
          verbose={verbose}
          frames={frames}
          motion={motion}
          columns={columns}
          maxRows={maxRows}
          fullscreen={fullscreen}
          progressGrouping={progressGrouping}
          activityLine={activityLine}
        />
      </Box>
    </Box>
  );
});

const LiveWorkingIndicator = memo(function LiveWorkingIndicator({
  liveStreamStore,
  activityLineShown,
  fallbackLabel,
  tools,
  theme,
  frames,
  motion,
  columns,
  buildActivity,
}: {
  readonly liveStreamStore: LiveStreamStore;
  readonly activityLineShown: boolean;
  readonly fallbackLabel: string;
  readonly tools: readonly import("./types.js").TuiTool[];
  readonly theme: TuiTheme;
  readonly frames: readonly string[];
  readonly motion: MotionLevel;
  readonly columns: number;
  readonly buildActivity: (input: { readonly statusLabel: string; readonly tools: readonly import("./types.js").TuiTool[]; readonly streaming: string; readonly thinking: import("./types.js").TuiThinking | undefined }) => ReturnType<ReturnType<typeof useLiveActivity>["handle"]["source"]>;
}) {
  const live = useSyncExternalStore(liveStreamStore.subscribe, liveStreamStore.getSnapshot);
  const label = live.statusLabel ?? fallbackLabel;
  if (!activityLineShown || label === "finalizing") {
    return null;
  }
  return (
    <WorkingIndicator
      theme={theme}
      label={label}
      frames={frames}
      motion={motion}
      columns={columns}
      activity={() => buildActivity({ statusLabel: label, tools, streaming: live.streaming, thinking: live.thinking })}
    />
  );
});

export function ChatApp({ controller, initialStatus, theme: themeProp = defaultTuiTheme, onboarding = false, autoOpenLoginMenu = false, trustCeremony: launchTrustCeremony, columns, rows: rowsProp, fullscreen = false, plain = false, workspaceRoot, env, dispatchBackend, editInEditor, keymapStore, copyToClipboard, readClipboard = readSystemClipboard, detectReusableLogins: detectReusableLoginsProp, approvalSubmitTimeoutMs, initialDraft, initialSubmits, motionOverride }: ChatAppProps) {
  const remoteIdentity = controller.controllerIdentity?.kind === "remote"
    ? controller.controllerIdentity
    : undefined;
  const remoteOrigin = remoteIdentity?.origin;
  // Switchable theme (T1/K4). Seeded from the saved preferences (prop as fallback), or plain when NO_COLOR is set.
  // T3 — capability detection (NO_COLOR → mono keeps every surface hex-free, incl. /skin below).
  const colorCapability = detectColorCapability(env ?? process.env);
  const noColor = colorCapability === "mono";
  // W1-06 — durable terminal preferences (~/.omega/tui-preferences.json): theme/skin/indicator/vim/verbose
  // seed from the store at mount and persist on change. The file store engages only on real launches
  // (entry.tsx always passes workspaceRoot); bare mounts (tests) get a session-only memory store so they
  // never read or write the user's real preferences — and, being non-persistent, never print "(saved)".
  const preferencesStoreRef = useRef<TuiPreferencesStore | undefined>(undefined);
  const pendingForgetQueryRef = useRef<string | null>(null);
  if (preferencesStoreRef.current === undefined) {
    preferencesStoreRef.current = workspaceRoot !== undefined
      ? fileTuiPreferencesStore(tuiPreferencesFilePath(env ?? process.env))
      : memoryTuiPreferencesStore();
  }
  const preferencesRef = useRef<TuiPreferences | undefined>(undefined);
  if (preferencesRef.current === undefined) {
    preferencesRef.current = preferencesStoreRef.current.load();
  }
  const persistPreference = (patch: TuiPreferences): boolean => {
    preferencesRef.current = { ...preferencesRef.current, ...patch };
    return preferencesStoreRef.current!.save(preferencesRef.current);
  };
  // Receipts must be TRUE: "(saved)" is appended only when the write actually LANDED (finding 22 —
  // an unwritable ~/.omega used to still print "(saved)"). A failed durable write says so honestly;
  // a memory store (bare mounts/tests) never advertises durability either way.
  const savedSuffix = (saveOk: boolean): string =>
    !preferencesStoreRef.current!.persistent ? "" : saveOk ? " (saved)" : " (couldn't save — session only)";
  const [seeded] = useState(() => seedTuiAppearance(preferencesRef.current ?? {}, { noColor, fallbackTheme: themeProp, ...(workspaceRoot !== undefined ? { configVim: () => readChatConfigVimPreference(workspaceRoot, env ?? process.env).vim } : {}) })); // OT-FIX-TUI-2: once, at mount; terminalPreferences.vimMode/.keymap seed vim keys when no /vim choice is saved
  const [theme, setTheme] = useState<TuiTheme>(seeded.theme);
  const [themeName, setThemeName] = useState<string>(seeded.themeName);
  // T2 — branding skin (durable, like /theme). Applies accent overrides + Branding rebrand.
  const [skinName, setSkinName] = useState<string>(seeded.skinName);
  // Busy-spinner style (ST7).
  const [spinnerFrames, setSpinnerFrames] = useState<readonly string[]>(seeded.spinnerFrames);
  // W2-12 — animation motion level (durable, like /theme). `off` stops every routed animation timer;
  // threaded to the animated components below so `/access on` (and a saved `motion`) yields a still surface.
  const [motionLevel, setMotionLevel] = useState<MotionLevel>(motionOverride ?? seeded.motionLevel);
  // The hardware cursor option (durable): the terminal's own cursor stays at the composer's insertion
  // point for screen magnifiers. `/access on` turns it on; `/access off` restores the earlier value.
  const [hardwareCursor, setHardwareCursor] = useState<boolean>(seeded.hardwareCursor);
  // W2-12 — the notify-settings store `/access` narrows to "focus-only". Same file the live controller's
  // notify router reads per event (so the mute is immediate); file store on real launches, memory on bare
  // mounts/tests so they never touch the user's real notify-settings.json.
  const notifySettingsStoreRef = useRef<NotifySettingsStore | undefined>(undefined);
  if (notifySettingsStoreRef.current === undefined) {
    notifySettingsStoreRef.current = workspaceRoot !== undefined
      ? fileNotifySettingsStore(notifySettingsFilePath(env ?? process.env))
      : memoryNotifySettingsStore();
  }
  const { exit } = useApp();
  const { stdout } = useStdout();
  // Resize-aware width: seed from the launch width, then track the terminal's `resize` events so the live chat
  // area (composer, status bar, overlays, streaming region) reflows when the window changes — Ink doesn't re-read
  // `stdout.columns` for us on resize. A fixed `columns` prop (tests) wins and skips the subscription.
  const [termCols, setTermCols] = useState(() => columns ?? stdout?.columns ?? 80);
  const [termRows, setTermRows] = useState(() => rowsProp ?? stdout?.rows ?? 24);
  const prevLiveColsRef = useRef(columns ?? stdout?.columns ?? 80);
  const firstRunCardActiveRef = useRef(false);
  useEffect(() => {
    if ((columns !== undefined && rowsProp !== undefined) || stdout === undefined) return; // fixed size (tests) → no live tracking
    const onPreResize = (): void => {
      const nextCols = stdout.columns ?? 80;
      const prevCols = prevLiveColsRef.current;
      prevLiveColsRef.current = nextCols;
      // When the terminal narrows in scrollback mode, the 3 full-width composer border/body lines wrap into
      // extra physical rows that Ink's `log.clear()` (using pre-reflow lineCount) cannot reach, leaving ghost
      // composer fragments behind. Erase only those extra reflow rows before Ink runs `log.clear()`, never
      // emitting ESC[3J so scrollback stays completely intact.
      if (!fullscreen && stdout.isTTY && nextCols > 0 && prevCols > nextCols) {
        const activeRows = firstRunCardActiveRef.current ? 20 : 3;
        const extraRows = Math.min(
          (Math.ceil(prevCols / nextCols) - 1) * activeRows,
          Math.max(0, (stdout.rows ?? 24) - 2),
        );
        if (extraRows > 0) {
          stdout.write(`\r\x1b[2K${"\x1b[1A\x1b[2K".repeat(extraRows)}`);
        }
      }
      // BUG-019: Recovering from a very narrow shrink (<64 cols, e.g. 40x14 -> 100x30) leaves the
      // static Welcome Banner permanently truncated/borderless on the visible screen. Redraw the
      // visible viewport (ESC[2J ESC[H — NEVER ESC[3J so scrollback stays intact) and bump
      // transcriptKey so the banner renders cleanly at the new width.
      if (!fullscreen && stdout.isTTY === true && prevCols > 0 && prevCols < 64 && nextCols >= 64) {
        stdout.write("\x1b[2J\x1b[H");
        setTranscriptKey((k) => k + 1);
      }
    };
    const onResize = (): void => { setTermCols(stdout.columns ?? 80); setTermRows(stdout.rows ?? 24); };
    onResize(); // sync once in case the size changed before this mounted
    prevLiveColsRef.current = stdout.columns ?? 80;
    stdout.prependListener("resize", onPreResize);
    stdout.on("resize", onResize);
    return () => {
      stdout.off("resize", onPreResize);
      stdout.off("resize", onResize);
    };
  }, [columns, rowsProp, stdout, fullscreen]);
  const cols = columns ?? termCols;
  const rows = rowsProp ?? termRows;
  // F16 — the live streaming block's row budget, derived from the measured layout of everything else in
  // Ink's repainting region, plus a hard Yoga cap on that region in scrollback mode (see
  // use-live-block-budget.ts). Applies in every mode, verbose included.
  const liveBudget = useLiveBlockBudget(rows, fullscreen);
  // W2-18 — session cost budget for the effort chip's amber state, sourced from the environment
  // (OMEGA_CHAT_COST_BUDGET_USD, then OMEGA_COST_BUDGET_USD). Undefined = no budget = the chip never
  // ambers. Wiring the `--cost-budget-usd` launch flag through the controller status is a separate seam.
  const sessionCostBudgetUsd = sessionCostBudgetFromEnv(env ?? process.env);
  // F5 — an interactive approval waits for the person. Only a session that declared itself unattended
  // (OMEGA_TUI_APPROVAL_TIMEOUT_MS, or a driver's unattended marker such as OMEGA_TUI_UNATTENDED=1)
  // gets the auto-deny + countdown.
  const approvalTimeoutMs = approvalTimeoutFromEnv(env ?? process.env);
  const [state, dispatch] = useReducer(applyTuiEvent, undefined, () => initialTuiState(initialStatus, onboarding));
  // The live activity line, the settled summary and the background tray, fed where events arrive (use-live-activity.ts).
  const liveActivity = useLiveActivity({ listProcesses: controller.listProcesses !== undefined ? () => controller.listProcesses!().map(safeProcessRow) : undefined, busy: state.status.busy, bgTasks: state.status.bgTasks, env: env ?? process.env });
  const activeApproval = state.approvals[0];
  // P0 — the decision's round-trip to the controller is bounded and escapable (see the hook).
  const approvalSubmission = useApprovalSubmission({
    resolveApproval: (id, decision, cause) => cause !== undefined
      ? controller.resolveApproval(id, decision, cause)
      : controller.resolveApproval(id, decision),
    onResolved: (id) => dispatch({ type: "approvalResolved", id }),
    ...(approvalSubmitTimeoutMs !== undefined ? { submitTimeoutMs: approvalSubmitTimeoutMs } : {})
  });
  const activeApprovalSubmission = approvalSubmission.state?.id === activeApproval?.id ? approvalSubmission.state : undefined;
  const transcriptMessageIdsRef = useRef(new Set<string>());
  const reserveMessageId = (message: TuiMessage): TuiMessage => uniqueTuiMessage(message, transcriptMessageIdsRef.current);
  // T7 — the draft mirror. The Composer folds the real draft against its own authoritative ref and
  // hands each fold up through `onChange`, so this is one commit behind wherever a keypress reads it.
  // Painting a stale draft is invisible; CONSUMING one is the defect the owner reported — a follow-up
  // typed fast and queued immediately was queued a character or two short. So every consumer below
  // (busy-Tab queue, double-Esc steer flush, idle-Esc clear, `$EDITOR` round-trip) reads `liveInput()`,
  // which is exact at the instant of the keypress; `input` stays the painted copy that render uses.
  // Same hook as the Composer's folded state (`live-state.ts`) — deliberately one answer, not two.
  const composerDraft = useComposerDraft({ subscribeToPaint: false, ...(initialDraft !== undefined ? { initialText: initialDraft } : {}) });
  const setInput = composerDraft.replace;
  const liveInput = composerDraft.read;
  const liveStreamStoreRef = useRef<LiveStreamStore | undefined>(undefined);
  if (liveStreamStoreRef.current === undefined) {
    liveStreamStoreRef.current = createLiveStreamStore();
  }
  const liveStreamStore = liveStreamStoreRef.current;
  // F2 — a `/word …` line the registry did not know, put back in the composer; while the draft is
  // still exactly this text, the Composer offers (and Enter performs) "send it as a message".
  const [messageDraft, setMessageDraft] = useState<string | undefined>(undefined);
  // The last slash line handed to the backend, in its display and payload forms (paste tokens differ).
  const lastBackendSlashRef = useRef<{ readonly display: string; readonly payload: string } | undefined>(undefined);
  // Submitted-input history for ↑/↓ recall (I2), seeded from the durable cross-session store (W1-13:
  // ~/.omega/chat-input-history.jsonl, cap 1000, consecutive dups collapsed like shell `ignoredups`)
  // so ↑ and ⌃R search PRIOR sessions from the first launch. Includes prompts, `!shell`, and slash
  // commands so any prior input is recallable. Like the preferences store above, the file store
  // engages only on real launches (entry.tsx always passes workspaceRoot); bare mounts (tests) get
  // a session-only memory store so they never read or write the user's real history.
  const inputHistoryStoreRef = useRef<TuiInputHistoryStore | undefined>(undefined);
  if (inputHistoryStoreRef.current === undefined) {
    inputHistoryStoreRef.current = workspaceRoot !== undefined
      ? fileTuiInputHistoryStore(tuiInputHistoryFilePath(env ?? process.env))
      : memoryTuiInputHistoryStore();
  }
  const [history, setHistory] = useState<readonly string[]>(() => inputHistoryStoreRef.current!.load());
  // Keyboard handlers can run again before React commits the history state update (notably a fast
  // double-Esc immediately after submit). Keep the current value in a ref too so recall does not
  // depend on render timing under a busy event loop.
  const historyRef = useRef<readonly string[]>(history);
  const recordInputHistory = (entry: string): void => {
    const current = historyRef.current;
    if (current[current.length - 1] === entry) {
      return;
    }
    const next = [...current, entry];
    historyRef.current = next;
    setHistory(next);
  };
  // W3-11 — durable fired-hint set (never repeat a fired first-touch hint). Real launches persist to
  // `~/.omega/chat-first-touch-hints.json`; bare mounts (tests) stay session-only, same as the stores above.
  const firstTouchHintStoreRef = useRef<FirstTouchHintStore | undefined>(undefined);
  if (firstTouchHintStoreRef.current === undefined) {
    firstTouchHintStoreRef.current = workspaceRoot !== undefined
      ? fileFirstTouchHintStore(firstTouchHintsFilePath(env ?? process.env))
      : memoryFirstTouchHintStore();
  }
  // Distinct-files-touched seen so far — a settle whose count GREW is a turn that edited files (the
  // `/undo` first-touch fork). Seeded from the restored transcript so a resumed session's prior edits
  // don't re-trigger the hint on the first new turn.
  const firstTouchFilesSeenRef = useRef<number | undefined>(undefined);
  // W1-13 — payloads behind the composer's atomic `[pasted N lines — sent in full]` tokens, in
  // paste order (capped — a draft can't reasonably hold more). Swapped back in at submit; cleared
  // with the draft (submit always empties the composer, so leftover entries are dead either way).
  // The payloads behind the tokens of lines THIS session remembered in token form (see
  // `rememberInputLine`), keyed by the exact line. ↑/⌃R/double-Esc give back the short token, so the
  // payload must come back with it or "sent in full" would be a lie on the second send.
  const recalledPastesRef = useRef(new Map<string, readonly CollapsedPaste[]>());
  /**
   * Remember one line in the ↑ history and the durable store, and return what it stands for with every
   * paste token expanded. In THIS session the line is remembered as it was on screen: a big paste
   * stays its one-line token, so ↑ gives back `why does this fail: [pasted 301 lines — sent in full]`
   * rather than 301 raw lines taller than the terminal (flow-paste-big-log). The durable store keeps
   * the expanded text, so a later session still recalls the whole paste.
   */
  const rememberInputLine = (line: string): string => {
    const ledger = composerDraft.pastes();
    const expansion = expandPastePlaceholders(line, ledger);
    const full = expansion.text;
    if (expansion.expanded > 0) {
      const recalled = recalledPastesRef.current;
      recalled.delete(line);
      recalled.set(line, ledger.filter((entry) => line.includes(entry.placeholder)));
      while (recalled.size > RECALLED_PASTE_LINES_MAX) {
        const oldest = recalled.keys().next().value;
        if (oldest === undefined) { break; }
        recalled.delete(oldest);
      }
      recordInputHistory(line);
    } else {
      recordInputHistory(full);
    }
    inputHistoryStoreRef.current!.append(full);
    return full;
  };
  const clearComposerDraft = (): void => {
    const draft = liveInput();
    if (draft.trim().length > 0) rememberInputLine(draft);
    composerDraft.clear();
  };
  /** A recalled line's paste payloads go back in the ledger, so its tokens expand when it is sent. */
  const restoreRecalledPastes = (line: string): void => {
    const entries = recalledPastesRef.current.get(line);
    if (entries === undefined || entries.length === 0) { return; }
    composerDraft.setPastes([
      ...composerDraft.pastes().filter((entry) => !entries.includes(entry)),
      ...entries
    ].slice(-PASTE_LEDGER_MAX));
  };
  // W2-06 — a probed `/mcp add` success leaves a one-shot "bridge now? [Y/n/select]" offer; the
  // NEXT submitted line answers it (any non-answer input dismisses it and routes normally).
  const pendingMcpBridgeRef = useRef<{ readonly name: string; readonly toolNames: readonly string[] } | undefined>(undefined); const sessionVendorRef = useRef<string | undefined>(undefined); const modelRegistrySlash = useRef(createModelRegistrySlash(() => ({ echo: (text) => dispatch({ type: "localEcho", text }), say: (text) => dispatch({ type: "system", text: safeTuiText(text) }), run: (argv) => runModelRegistryArgv(argv, { env: env ?? process.env, ...(workspaceRoot !== undefined ? { cwd: workspaceRoot } : {}), ...(sessionVendorRef.current !== undefined ? { sessionProvider: sessionVendorRef.current } : {}) }) }))).current; // `/model add`, `/models import`, `/provider add`: inline prompts; the next line answers
  const [commandNames, setCommandNames] = useState<readonly string[]>([]);
  const [commandEntries, setCommandEntries] = useState<readonly TuiSlashCommandInfo[]>([]);
  // OT-FIX-TUI-1-d: the maintainer commands and their aliases, in both settings (the lists offer them only with OMEGA_MAINTAINER=1); Enter runs them as typed.
  const [unlistedCommandTokens, setUnlistedCommandTokens] = useState<readonly string[]>([]);
  const [connectors, setConnectors] = useState(() => remoteIdentity === undefined ? controller.listConnectors?.() ?? [] : []);
  // W2-08 — "⏰ daemon armed" HUD chip: true only while the `omega personal` schedule daemon's
  // heartbeat file is FRESH (written every daemon tick), so the claim "schedules fire without this
  // terminal" is verifiable, never decorative. Polled at a slow cadence; bare mounts (tests, no
  // workspaceRoot) never touch the filesystem and never show the chip.
  const [scheduleDaemonArmed, setScheduleDaemonArmed] = useState(false);
  useEffect(() => {
    if (remoteIdentity !== undefined || workspaceRoot === undefined) {
      setScheduleDaemonArmed(false);
      return;
    }
    const heartbeatFile = resolveScheduleDaemonHeartbeatPath(workspaceRoot);
    const check = () => {
      try {
        setScheduleDaemonArmed(isScheduleDaemonAlive(readScheduleDaemonHeartbeat(heartbeatFile), Date.now()));
      } catch {
        setScheduleDaemonArmed(false);
      }
    };
    check();
    const timer = setInterval(check, 5_000);
    if (typeof timer.unref === "function") timer.unref();
    return () => clearInterval(timer);
  }, [remoteIdentity, workspaceRoot]);
  // Output verbosity (ST4): compact (default) truncates tool output + thinking; verbose shows full.
  // Applies to subsequent output (settled <Static> cards keep their original render).
  const [verbose, setVerbose] = useState(seeded.verbose);
  // Read at message arrival by the controller handlers (bound once), so a `verboseOnly` receipt is
  // admitted exactly when /verbose is on at that moment; settled <Static> rows never re-render.
  const verboseRef = useRef(verbose);
  verboseRef.current = verbose;
  // K2 — vim editing mode for the composer (`/vim`). Durable, like /theme (W1-06).
  const [vimEnabled, setVimEnabled] = useState(seeded.vimEnabled);
  const [progressGrouping, setProgressGrouping] = useState(seeded.progressGrouping);
  const [tipsEnabled, setTipsEnabled] = useState(seeded.tips);
  // K1 — rebindable keymap: overrides persist via the store; the RESOLVED map drives dispatch below.
  const keymapStoreRef = useRef<TuiKeymapStore | undefined>(undefined);
  if (keymapStoreRef.current === undefined) {
    keymapStoreRef.current = keymapStore ?? fileTuiKeymapStore();
  }
  const [keymapOverrides, setKeymapOverrides] = useState<Readonly<Record<string, string>>>(() => keymapStoreRef.current!.load());
  const resolvedKeymap = (() => {
    const r = resolveTuiKeymap(keymapOverrides);
    if (r.ok) return r.keymap;
    const defaults = resolveTuiKeymap({});
    return defaults.ok ? defaults.keymap : new Map();
  })();
  const initialSocietyRouting = controller.societyRoutingMode?.() ?? "off";
  // Society routing (Phase F): when on, turns run through the multi-agent society + live tree. Mirrors the
  // controller's own flag (the controller owns the routing); this copy drives the status/echo.
  const [societyMode, setSocietyMode] = useState(initialSocietyRouting === "on" || initialSocietyRouting === "elastic");
  // L4 dual-process AUTO routing (mutually exclusive with explicit on/off): the engagement gate decides per turn.
  const [societyAuto, setSocietyAuto] = useState(initialSocietyRouting === "auto");
  // Address (Phase G): the role/solver the user is addressing (undefined = the whole society). Routes society
  // turns; shown as a composer pill. Still 1 input / 1 output.
  const [addressee, setAddresseeState] = useState<string | undefined>(undefined);
  // Running-process / task manager (Phase U).
  const [processPanelOpen, setProcessPanelOpen] = useState(false);
  const [processes, setProcesses] = useState<readonly RunningProcess[]>([]);
  // Selected row in the process panel (Phase V.4 — per-row cancel), held as the row's ID, never an index.
  // f0000 — the open panel re-reads the live list every second, and rows appear, vanish and re-sort as
  // work starts and finishes. An index then slid a destructive `k` onto a row the user never picked (a
  // `! sleep` that finished left the cursor on a background agent lane). The highlight follows the id;
  // when that row is gone nothing is highlighted and `k` stops nothing. The ref is what the key handler
  // reads, so two keys that land before a re-render still see each other.
  const [processSelId, setProcessSelIdState] = useState<string | undefined>(undefined);
  const processSelIdRef = useRef<string | undefined>(undefined);
  const selectProcessRow = (id: string | undefined): void => {
    processSelIdRef.current = id;
    setProcessSelIdState(id);
  };
  // The rows on screen, for the same reason; every read of the live list goes through here.
  const processesRef = useRef<readonly RunningProcess[]>([]);
  const refreshProcesses = (): readonly RunningProcess[] => {
    const rows = (controller.listProcesses?.() ?? []).map(safeProcessRow);
    processesRef.current = rows;
    setProcesses(rows);
    return rows;
  };
  const [authOverlayOpen, setAuthOverlayOpen] = useState(false); const pendingLogin = usePendingLogin(controller.cancelOAuthLogin !== undefined ? () => controller.cancelOAuthLogin!() : undefined); // the waiting browser/device login's status line, Esc and /login cancel
  const [gatewayAuth, setGatewayAuth] = useState<StoredGatewayAuth | undefined>(() => loadGatewayAuth(env));
  const [gatewayBillingSnap, setGatewayBillingSnap] = useState(() => getLatestGatewayBillingSnapshot());
  const [creditsOverlay, setCreditsOverlay] = useState<GatewayCreditsResponse | undefined>(undefined);
  const [gatewayModelPicker, setGatewayModelPicker] = useState<{
    readonly models: readonly GatewayCatalogModel[];
    readonly loading: boolean;
    readonly initialQuery?: string;
  } | undefined>(undefined);
  const [toolsExplorer, setToolsExplorer] = useState<{
    readonly tools: readonly GatewayCatalogTool[];
    readonly total: number;
    readonly loading: boolean;
    readonly initialQuery?: string;
  } | undefined>(undefined);
  const [insufficientCredits, setInsufficientCredits] = useState<InsufficientCreditsInfo | undefined>(undefined);
  const [migrateOverlay, setMigrateOverlay] = useState<{
    readonly plan: MigrationPlan;
    readonly statusMessage?: string;
    readonly lastBackupId?: string;
  } | undefined>(undefined);
  const [subscribeOverlay, setSubscribeOverlay] = useState<SubscribeViewData | undefined>(undefined);
  const [authProvidersOverlay, setAuthProvidersOverlay] = useState<{ readonly statusMessage?: string } | undefined>(undefined);

  useEffect(() => {
    const unsubscribe = subscribeGatewayBillingUpdates((snap) => {
      setGatewayBillingSnap(snap);
      if (snap.creditsRemainingUsd !== undefined) {
        updateStoredGatewayBalance({ balanceUsd: snap.creditsRemainingUsd }, env);
        setGatewayAuth((prev) =>
          prev !== undefined ? { ...prev, cachedBalanceUsd: snap.creditsRemainingUsd! } : prev
        );
      }
    });
    return unsubscribe;
  }, [env]);

  // Detect `[TUI-CREDITS-402]` system/error messages and surface the inline 402 card gracefully.
  useEffect(() => {
    const last = state.messages[state.messages.length - 1];
    if (last !== undefined && last.text.includes("[TUI-CREDITS-402]")) {
      const balMatch = last.text.match(/balance:\s*\$([0-9.]+)/i);
      const reqMatch = last.text.match(/required:\s*\$([0-9.]+)/i);
      const urlMatch = last.text.match(/Top up:\s*(\S+)/i);
      setInsufficientCredits({
        balanceUsd: balMatch ? Number(balMatch[1]) : 0,
        requiredUsd: reqMatch ? Number(reqMatch[1]) : 0,
        topUpUrl: urlMatch?.[1] ?? gatewayAuth?.topUpUrl ?? "https://app.futureagi.com/billing/credits",
        message: last.text
      });
    }
  }, [state.messages, gatewayAuth?.topUpUrl]);
  // X03 — the subscription terms card the ChatGPT browser login waits on (its answer resolves the login's prompt).
  const [termsCard, setTermsCard] = useState<{ readonly request: SubscriptionTermsRequest; readonly answer: (acknowledged: boolean) => void } | undefined>(undefined);
  const [apiKeyOverlayOpen, setApiKeyOverlayOpen] = useState(false);
  // TUI-B06 (FR-03): a /model pick of a provider with no key opens the key field for THAT provider; once
  // the key is saved, the switch goes on to the model already chosen.
  const [apiKeyPick, setApiKeyPick] = useState<{ readonly vendor: string; readonly modelId?: string; readonly requestedName?: string; readonly source?: "login" | "model" } | undefined>(undefined);
  // WOW-5 — detection stats a known Codex store without reading credentials. The shared menu rule
  // filters the result, so a detected store cannot restore the hidden reuse action.
  const reusableLoginOfferLine = useMemo(
    () => reusableLoginOffer((detectReusableLoginsProp ?? probeReusableLogins)().filter((reuse) => authMenuOffers({ reuse }))),
    [detectReusableLoginsProp]
  );
  // A transient one-line note shown INSIDE the onboarding wizard (never the transcript, so it can't
  // linger in scrollback). Cleared on the wizard's next step change and when the wizard closes.
  const [onboardingNotice, setOnboardingNotice] = useState<string | undefined>(undefined);
  const wizardStateRef = useRef<WizardState | undefined>(undefined); const setupStandsAsideRef = useRef(false); // setup steps aside (keeping its step) while a browser login waits
  useEffect(() => { if (!state.onboarding && !setupStandsAsideRef.current) wizardStateRef.current = undefined; }, [state.onboarding]);
  // W3-05 — the directory trust card: at launch iff entry.tsx resolved one (no verified decision, non-demo), and on
  // `/trust` (TUI-B08, `trustCommand`). X16: asked FIRST, ahead of the setup wizard (which keys on its own W1-11 dismissal).
  // Rulings 270, 307: each card's opening (`trustCardOpensOn`) is read once; `trustCeremony` is whichever card is up.
  const [trustCeremonyOpen, setTrustCeremonyOpen] = useState<boolean>(launchTrustCeremony !== undefined);
  const [launchTrustOpensOn] = useState(() => trustCardOpensOn({ card: "launch" }));
  // The launch card blocks the controller's start (below): it starts once the card is answered. Undefined with no launch card.
  const [launchTrustGate] = useState(() => (launchTrustCeremony !== undefined ? launchTrustAnswerSignal() : undefined));
  const [trustCommand, setTrustCommand] = useState<(TrustCommandCard & { readonly ceremony: TrustCeremonyModel }) | undefined>(undefined);
  const trustCeremony = trustCommand?.ceremony ?? launchTrustCeremony; const trustInventory = useDirectoryTrustInventory(trustCeremonyOpen ? trustCeremony : undefined, env); useFirstRunLoginMenu(autoOpenLoginMenu && state.onboarding && !(trustCeremonyOpen && trustCeremony !== undefined) && controller.signInRefusal === undefined && state.modelOptions.length > 0 && !state.modelOptions.some((option) => option.configured && option.vendor !== "echo"), () => { dispatch({ type: "system", text: FIRST_RUN_LOGIN_MENU_LINE }); setAuthOverlayOpen(true); }); // what the open card's folder brings; first run with nothing to talk to: the login menu opens by itself, after trust
  // Phase MCP 3b — when set, the masked MCP-secret overlay is open for this env var.
  const [mcpSecretEnvVar, setMcpSecretEnvVar] = useState<string | undefined>(undefined);
  // W4-02 — the open live-preview configurator (`/theme`, `/skin`, or the busy-spinner picker), or
  // undefined when none is open. Set by `openConfigurator` (snapshots the current appearance for the
  // Esc-restore), cleared on commit/cancel.
  const [configurator, setConfigurator] = useState<ConfiguratorSession | undefined>(undefined);
  const openConfigurator = (kind: ConfiguratorSession["kind"]): void => {
    setConfigurator({ kind, theme, themeName, skinName, spinnerFrames });
  };
  // Build the picker's options + live preview/commit/restore closures for the open configurator. The
  // named-argument paths (`/theme nebula`, …) still commit directly below — this only powers the no-arg
  // pickers. Preview applies the look WITHOUT persisting; commit persists via the boolean-returning
  // store and prints the same "(saved)" receipt; cancel replays the open-time snapshot (nothing saved).
  const buildConfigurator = (session: ConfiguratorSession): {
    readonly title: string;
    readonly options: readonly ConfiguratorOption[];
    readonly currentName: string;
    readonly onPreview: (name: string) => void;
    readonly onCommit: (name: string) => void;
    readonly onCancel: () => void;
  } => {
    const close = (): void => setConfigurator(undefined);
    if (session.kind === "theme") {
      // TRUE one-line glosses (NAMES stay in theme.ts; designer themes carry live TrueColor swatches).
      const options = TUI_THEME_NAMES.map((name) => {
        const designer = resolveDesignerTheme(name);
        return {
          name,
          label: name,
          ...(designer !== undefined ? { swatches: designer.swatches } : {}),
          ...(TUI_THEME_OPERATOR_GLOSSES[name] !== undefined ? { detail: TUI_THEME_OPERATOR_GLOSSES[name] } : {})
        };
      });
      return {
        title: "theme — live preview",
        options,
        currentName: session.themeName,
        onPreview: (name) => { setTheme(resolveTuiTheme(name)); setThemeName(name); },
        onCommit: (name) => {
          setTheme(resolveTuiTheme(name)); setThemeName(name);
          const saveOk = persistPreference({ theme: name });
          close();
          dispatch({ type: "system", text: `✓ theme → ${name}${savedSuffix(saveOk)}` });
        },
        onCancel: () => {
          setTheme(session.theme); setThemeName(session.themeName);
          close();
          dispatch({ type: "system", text: `theme unchanged — kept ${session.themeName}` });
        },
      };
    }
    if (session.kind === "skin") {
      const options = TUI_SKINS.map((s) => ({
        name: s.name,
        label: s.label,
        detail: TUI_SKIN_OPERATOR_GLOSSES[s.name] ?? s.description
      }));
      const applyPreview = (name: string): void => {
        const skin = resolveSkin(name);
        if (skin === undefined) { return; }
        const base = resolveTuiTheme(session.themeName); // skins ride on the active theme (snapshot)
        setTheme(colorCapability === "mono" ? base : applySkin(base, skin));
        setSkinName(skin.name);
      };
      return {
        title: "skin — live preview",
        options,
        currentName: session.skinName,
        onPreview: applyPreview,
        onCommit: (name) => {
          applyPreview(name);
          const saveOk = persistPreference({ skin: name });
          close();
          dispatch({ type: "system", text: `✓ skin → ${name}${savedSuffix(saveOk)}` });
        },
        onCancel: () => {
          setTheme(session.theme); setSkinName(session.skinName);
          close();
          dispatch({ type: "system", text: `skin unchanged — kept ${session.skinName}` });
        },
      };
    }
    // indicator — the busy spinner shown in the status line. The "preview" is the STATIC frame sample
    // on each row (no animation, so no motion primitive is introduced); committing changes the live
    // spinner used the next time a turn is busy.
    const options = SPINNER_STYLE_NAMES.map((name) => ({
      name,
      label: name,
      sample: (SPINNER_STYLES[name] ?? []).join(" "),
    }));
    const openFrames = session.spinnerFrames.join("");
    const currentName = SPINNER_STYLE_NAMES.find((n) => (SPINNER_STYLES[n] ?? []).join("") === openFrames) ?? SPINNER_STYLE_NAMES[0]!;
    return {
      title: "spinner — busy indicator",
      options,
      currentName,
      onPreview: (name) => { setSpinnerFrames(resolveSpinnerFrames(name)); },
      onCommit: (name) => {
        setSpinnerFrames(resolveSpinnerFrames(name));
        const saveOk = persistPreference({ indicator: name });
        close();
        dispatch({ type: "system", text: `✓ spinner → ${name}${savedSuffix(saveOk)}` });
      },
      onCancel: () => {
        setSpinnerFrames(session.spinnerFrames);
        close();
        dispatch({ type: "system", text: "spinner unchanged" });
      },
    };
  };
  // W1-03 — ONE queue: tasks submitted while a turn is in-flight go into the controller's active-turn
  // queue (the SAME instance the backend /queue command lists + mutates, in the line-mode snapshot
  // shape with real ids), shown to the user + auto-run one per turn completion. A controller without
  // a queue (mock/demo) gets a local instance of the same implementation — never a second queue.
  const turnQueueRef = useRef<TuiTurnQueue | undefined>(undefined);
  if (turnQueueRef.current === undefined) {
    turnQueueRef.current = tuiTurnQueueOf(controller) ?? createTuiTurnQueue();
  }
  const turnQueue = turnQueueRef.current;
  // W2-02 — the controller's steering surface (Enter-while-busy steer / `/steer` / society steering /
  // Esc flush). Undefined for mock/demo controllers without it — those keep the queue-while-busy
  // fallback below, so there is never a behavior gap, only a graceful degrade.
  const steerControllerRef = useRef<TuiSteerController | undefined>(undefined);
  if (steerControllerRef.current === undefined) {
    steerControllerRef.current = tuiSteerOf(controller);
  }
  const steerController = steerControllerRef.current;
  // I10 — queue PREVIEW: a state mirror of the queue's items so the panel above the composer re-renders
  // on change (the queue stays the source of truth for the run-next logic; count drives the indicator).
  const [queuedItems, setQueuedItems] = useState<readonly ChatActiveTurnQueueItem[]>(() => [...turnQueue.snapshot().items]);
  useEffect(() => turnQueue.onChanged((snap) => setQueuedItems([...snap.items])), [turnQueue]);
  const queuedCount = queuedItems.length;
  // Live mirror of busy, so the (once-registered) scheduled-fire handler can decide enqueue-vs-run without stale state.
  const busyRef = useRef(false);
  const bridgeGenerationRef = useRef(0);
  const bridgeTicketsRef = useRef(new Set<AppBridgeTicket>());
  const bridgeBusyOwnerRef = useRef<AppBridgeTicket | undefined>(undefined);
  busyRef.current = state.status.busy; sessionVendorRef.current = state.status.keylessFallback === true ? "echo" : (state.status.vendor ?? "echo"); // `/model edit <id>` edits this provider's model (on echo, gateway or vertex, --provider names one)
  // `/rewind` · `/checkpoint` · `/delete confirm` rewrite the live model history in place and settle
  // like any command. Armed when one is dispatched; the settle frame reloads the visible transcript
  // from the session record the command just persisted (see the effect after the queue drain).
  const pendingTranscriptReloadRef = useRef<{
    readonly sessionId: string;
    readonly settledAtArm: number;
    readonly firstReceiptIndex: number;
    readonly hadConversation: boolean;
  } | undefined>(undefined);
  // Session resume picker (SE1).
  const [sessionPickerOpen, setSessionPickerOpen] = useState(false);
  const [sessions, setSessions] = useState<readonly ChatSessionSummary[]>([]);
  // Bumped to remount the transcript's <Static> (clear / resume reload, SE1b).
  const [transcriptKey, setTranscriptKey] = useState(0);
  // Clear the terminal screen + scrollback (so /clear and resume actually redraw fresh, not just below).
  const ESC = String.fromCharCode(27);
  const clearScreen = (): void => { stdout?.write(ESC + "[2J" + ESC + "[3J" + ESC + "[H"); };

  // W2-04 — the plan/todo checklist anchored under the prompt. Fed ONLY by task-tree execution
  // receipt events (the folded society tree; never model prose) while a plan runs; archived into
  // the transcript when the turn settles; rebuilt from PERSISTED receipts on resume.
  const [todoModel, paintTodoModel, liveTodoModel] = useLiveState<TodoModel | undefined>(undefined);
  const setTodoModel = (next: TodoModel | undefined | ((previous: TodoModel | undefined) => TodoModel | undefined)): void => {
    const previous = liveTodoModel();
    const value = typeof next === "function" ? next(previous) : next;
    if (value === undefined && previous !== undefined) retireLiveTaskTreeTodo(controller, previous);
    paintTodoModel(value);
  };

  // W2-03 — transcript pager (Ctrl-T): an overlay (same mount grammar as the session picker)
  // rendered from the DURABLE session record — exact saved source, survives screen clears — with
  // the live-only cards (tool output, system lines) woven in; truncated tool cards show their FULL
  // output there. `/copy [n]` copies an entry's raw source (OSC-52 + OS clipboard bridge); `/raw`
  // flips the pager to exact unstyled source. All entry/line/search math is pure (transcript-source.ts).
  const [pagerSource, setPagerSource] = useState<TranscriptSource | undefined>(undefined);
  const pagerOpen = pagerSource !== undefined;
  const [rawMode, setRawSourceMode] = useState(false);
  // F30 — theme / vim / verbose / raw live HERE (React state + the preferences file), but `/status`,
  // `/config` and `/terminal-setup` report the controller's operator state. Hand it every value this
  // screen uses — at mount and on each change, whichever path made it (a picker, a typed command,
  // `/access`) — so a receipt never contradicts the screen (`✓ theme → color` then `theme=auto`).
  useEffect(() => {
    controller.syncDisplayPreferences?.({ theme: themeName, vim: vimEnabled, verbose, raw: rawMode });
  }, [controller, themeName, vimEnabled, verbose, rawMode]);
  // W2-13 — the `?`-on-empty-composer quick-help sheet: an overlay over the composer that lists the
  // keys live in the CURRENT state + the commands this user under-uses. Mounted like every overlay.
  const [quickHelpOpen, setQuickHelpOpen] = useState(false);
  // CALM-B — the ⌃A "Society Watch" drill-in: the ONE place per-member detail lives now that the
  // always-on society view is a single calm line. `societyWatch` accumulates the per-member timeline by
  // folding EACH throttled society-tree snapshot (a lone snapshot only holds a member's LATEST line);
  // it resets when the run clears. Mounted like every overlay.
  const [societyWatchOpen, setSocietyWatchOpen] = useState(false);
  const [societyWatch, setSocietyWatch] = useState<SocietyWatchLedger>(EMPTY_WATCH_LEDGER);
  useEffect(() => {
    const tree = state.societyTree;
    if (tree?.rootId === undefined) {
      setSocietyWatch(EMPTY_WATCH_LEDGER);
      setSocietyWatchOpen(false);
      return;
    }
    setSocietyWatch((prev) => foldSocietyWatch(prev, tree));
  }, [state.societyTree]);
  // W3-02 — the open MCP elicitation, if any. Mounted like every overlay (local state, not the
  // reducer). The controller both durably queues the request and surfaces it here; answering in the
  // form and answering out-of-band via `omega permissions` are two doors onto one queue record.
  // Every open request is QUEUED here and answered in order: a second elicitation used to overwrite the
  // first, whose server call (and the turn behind it) then waited forever for an answer nobody could give.
  const [elicitations, setElicitations] = useState<readonly ElicitationRequest[]>([]);
  const elicitation = elicitations[0];
  const finishElicitation = (id: string, result: ElicitationResult): void => {
    const surface = tuiElicitationOf(controller);
    surface?.resolveElicitation(id, result);
    // Drop the answered request, plus any the controller already settled out-of-band.
    const open = surface !== undefined ? new Set(surface.pendingElicitations().map((request) => request.id)) : undefined;
    setElicitations((queue) => queue.filter((request) => request.id !== id && (open === undefined || open.has(request.id))));
  };
  // The composer draft stays parked while a slash question owns a separate, initially empty editor.
  const [slashAnswer, setSlashAnswer, liveSlashAnswer] = useLiveState<{
    readonly question: SlashQuestion;
    readonly draft: string;
  } | undefined>(undefined);
  const slashQuestion = slashAnswer?.question;
  const resolveTranscriptSource = async (): Promise<TranscriptSource> => {
    // The durable record is reachable only with a real backend session bound (same guard as the
    // exit epilogue); demo/mock runs honestly render the live view without record provenance.
    const liveRef = controller.dispatchSlash !== undefined ? currentLiveChatSessionRef() : undefined;
    if (liveRef !== undefined && controller.loadSessionTranscript !== undefined) {
      try {
        const record = await withDeadline(controller.loadSessionTranscript(liveRef.sessionId), PAGER_RECORD_TIMEOUT_MS);
        return buildTranscriptEntries(state.messages, record);
      } catch (error) {
        // unreadable (or stalled) record → fall through to the live-only view (the header says so)
        if (error instanceof DeadlineExceeded) {
          dispatch({ type: "system", text: "the saved session record did not load in time — showing the live view." });
        }
      }
    }
    return buildTranscriptEntries(state.messages, undefined);
  };
  // Ctrl-T used to await the record with no loading state, no timeout, no dedupe and no catch: a slow
  // store made the key look dead, every press started another load, and a late result mounted the
  // pager over whatever the user had moved on to.
  const pagerLoadingRef = useRef(false);
  const openTranscriptPager = (): void => {
    if (pagerLoadingRef.current) { return; }
    pagerLoadingRef.current = true;
    const note = setTimeout(() => dispatch({ type: "system", text: "loading the transcript…" }), OVERLAY_LOADING_NOTE_MS);
    void resolveTranscriptSource()
      .then((src) => setPagerSource(src))
      .catch(() => dispatch({ type: "system", text: safeTuiError("TUI-PAGER-001", "Opening the transcript") }))
      .finally(() => {
        clearTimeout(note);
        pagerLoadingRef.current = false;
      });
  };
  // Raw source → the terminal: the OSC-52 escape first (SSH/tmux-safe; skipped over its size cap),
  // then the OS clipboard bridges (pbcopy/xclip/…). Returns which delivery actually LANDED — the
  // receipt claims exactly that. Tests inject `copyToClipboard` so they never touch a real clipboard.
  // OMEGA-QA-043 — the same probe `/copy-context` uses, so the two copy paths cannot report
  // different clipboards in one terminal.
  const deliverCopy = copyToClipboard ?? ((text: string): CopyDelivery =>
    deliverClipboardText(text, { writeEscape: (sequence: string) => { stdout?.write(sequence); } }));

  // I3 — Ctrl-G: hand the draft to $VISUAL/$EDITOR, then reload the edited text into the composer.
  // Ink's raw mode is suspended while the editor owns the TTY; afterwards the screen is cleared and
  // the transcript <Static> remounted (the editor scribbled over the frame). Re-entry guarded;
  // `editLineInEditor` is fail-soft (missing editor / IO error returns the draft unchanged).
  const { setRawMode, isRawModeSupported } = useStdin();
  const editorOpenRef = useRef(false);
  const mouseOverlayActiveRef = useRef(false);
  const preAccessSnapshotRef = useRef<{
    readonly motion: MotionLevel;
    readonly theme: string;
    readonly skin: string;
    readonly indicator: string;
    readonly hardwareCursor: boolean;
    readonly notifyEvents: ReturnType<typeof accessNotifyToggles>;
  } | undefined>(undefined);
  const editDraftInEditor = async (): Promise<void> => {
    if (editorOpenRef.current) return;
    editorOpenRef.current = true;
    const edit = editInEditor ?? editLineInEditor;
    try {
      if (isRawModeSupported) setRawMode(false);
      // Suspend terminal modes before handing the TTY to $VISUAL/$EDITOR so vi/nano does not
      // receive CSI-u/modifyOtherKeys or drop alt-screen, mouse tracking, or bracketed paste on return.
      if (stdout?.isTTY) {
        disableKeyboardEnhance(stdout);
        writeTtyControlSequence(stdout, `${BRACKETED_PASTE_DISABLE}${MOUSE_DISABLE}`);
        if (fullscreen) {
          writeTtyControlSequence(stdout, "\x1b[?1049l");
        }
      }
      // T7 — hand $EDITOR the LIVE draft with collapsed paste tokens expanded so large pastes can be edited.
      const draftForEditor = expandPastePlaceholders(liveInput(), composerDraft.pastes()).text;
      const edited = await edit(draftForEditor, {
        onNoEditor: () => dispatch({ type: "system", text: "⌃G edits the draft in your editor — set $VISUAL or $EDITOR (e.g. `export EDITOR=\"code --wait\"`)." }),
        onError: (detail) => dispatch({ type: "system", text: `couldn't open your editor (${safeTuiText(detail)}) — the draft is unchanged.` })
      });
      setInput(edited);
    } finally {
      if (stdout?.isTTY) {
        if (fullscreen) {
          writeTtyControlSequence(stdout, "\x1b[?1049h");
        }
        writeTtyControlSequence(stdout, BRACKETED_PASTE_ENABLE); enableKeyboardEnhance(stdout);
        if (mouseOverlayActiveRef.current) {
          writeTtyControlSequence(stdout, MOUSE_ENABLE);
        }
      }
      if (isRawModeSupported) setRawMode(true);
      clearScreen();
      setTranscriptKey((k) => k + 1);
      editorOpenRef.current = false;
    }
  };

  // A session-replacing command (/new, /clear, resume, /rewind, /delete confirm, /undo, /redo) never
  // runs under live work: it would change the transcript or history the running turn still writes to.
  // Returns true when it refused (and said so in one line).
  const refuseSessionMutationWhileBusy = (command: string): boolean => {
    if (resolveSessionMutationDisposition({ busy: busyRef.current }) === "run") { return false; }
    dispatch({ type: "system", text: formatSessionMutationRefusedReceipt(command, liveStreamStore.getSnapshot().statusLabel ?? state.status.statusLabel) });
    return true;
  };

  // SE1b — resume a saved session: switch the live session server-side, reload its transcript into the
  // TUI and redraw fresh. ONE path for the picker (Enter), Ctrl-X → Enter, and typed `/resume <n|id>` /
  // `/continue <id>` — typed resume used to switch only the backend, so the model history and the
  // visible transcript described two different conversations.
  const resumeSessionInTui = (id: string, options: { readonly json?: boolean } = {}): void => {
    if (refuseSessionMutationWhileBusy("/resume")) { return; }
    cancelBridgedCommands();
    // A pending /rewind re-sync belongs to the session being left.
    pendingTranscriptReloadRef.current = undefined;
    const previousMessages = state.messages;
    const reload = (msgs: readonly import("./types.js").TuiMessage[]): void => {
      clearScreen();
      transcriptMessageIdsRef.current.clear();
      liveStreamStore.clearAll();
      dispatch({ type: "loadTranscript", messages: msgs.map(reserveMessageId) });
      dispatch({ type: "system", text: `↳ resumed session ${id} (${formatTranscriptTurnCount(resumedTurnCount(msgs), "restored")})` }); // turns, not rows
      setTranscriptKey((k) => k + 1);
    };
    if (remoteIdentity !== undefined && controller.attachSession !== undefined) {
      clearScreen();
      transcriptMessageIdsRef.current.clear();
      liveStreamStore.clearAll();
      dispatch({ type: "loadTranscript", messages: [] });
      setTodoModel(undefined);
      setTranscriptKey((key) => key + 1);
      // The attach can be slow; a blank screen with no line read as a hang.
      dispatch({ type: "system", text: `attaching remote session ${id}…` });
      void liveActivity.handle.track("attaching the remote session", controller.attachSession(id))
        .then(() => dispatch({ type: "system", text: `attached remote session ${id}` }))
        .catch((error: unknown) => {
          reload(previousMessages);
          dispatch({
            type: "system",
            text: `remote session attach failed: ${error instanceof Error ? error.message : String(error)}`
          });
        });
      return;
    }
    dispatch({ type: "system", text: `↳ resuming session ${id}…` });
    if (controller.resumeManagedSession === undefined && controller.dispatchSlash !== undefined) {
      controller.dispatchSlash(`/resume ${id}${options.json === true ? " --json" : ""}`);
    }
    // W2-04 — re-render the resumed session's plan with completed steps CHECKED, rebuilt
    // from its persisted task-tree receipts (fail-soft: no receipts → no panel). Demo/mock
    // runs have no durable record to read, same guard as the pager/exit epilogue.
    if (controller.dispatchSlash !== undefined && workspaceRoot !== undefined) {
      void loadResumedTodoModel({ sessionId: id, workspaceRoot }).then((m) => setTodoModel(m)).catch(() => setTodoModel(undefined));
    } else {
      setTodoModel(undefined);
    }
    if (controller.resumeManagedSession !== undefined) {
      void controller.resumeManagedSession(id).then(reload)
        .catch(() => dispatch({ type: "system", text: safeTuiError("TUI-SESSION-002", "Session resume") }));
    } else if (controller.loadSessionTranscript !== undefined) {
      void controller.loadSessionTranscript(id).then(reload)
        .catch(() => dispatch({ type: "system", text: safeTuiError("TUI-SESSION-002", "Session resume") }));
    } else {
      reload([]);
    }
  };

  // Typed `/resume <n|id>` / `/continue <id>`: resolve against the picker's own newest-first list,
  // then take the one resume path above. A controller without a session list (demo/mock) keeps the
  // backend command.
  const resumeTypedSession = (target: string, json: boolean, fallbackLine: string): void => {
    if (refuseSessionMutationWhileBusy("/resume")) { return; }
    if (controller.listSessions === undefined) {
      runBackendSlash(fallbackLine);
      return;
    }
    void controller.listSessions().then((list) => {
      const resolved = resolveResumeTarget(list ?? [], target);
      if (!resolved.ok) {
        dispatch({ type: "system", text: resolved.message });
        return;
      }
      resumeSessionInTui(resolved.id, { json });
    }).catch(() => dispatch({ type: "system", text: safeTuiError("TUI-SESSION-001", "Session list") }));
  };

  // Open the session resume/switch picker (SE1 via /sessions, SE2 via Ctrl-X). One load at a time,
  // a "loading…" line when it is not instant, and a bounded wait that says so when it runs out.
  const sessionListLoadingRef = useRef(false);
  const openSessionPicker = (): void => {
    if (controller.listSessions === undefined) {
      dispatch({ type: "system", text: "session list unavailable (still starting up)" });
      return;
    }
    if (sessionListLoadingRef.current) { return; }
    sessionListLoadingRef.current = true;
    const note = setTimeout(() => dispatch({ type: "system", text: "loading sessions…" }), OVERLAY_LOADING_NOTE_MS);
    void withDeadline(controller.listSessions(), SESSION_LIST_TIMEOUT_MS).then((list) => {
      setSessions(list ?? []);
      setSessionPickerOpen(true);
    }).catch((error: unknown) => dispatch({
      type: "system",
      text: error instanceof DeadlineExceeded
        ? "the session list is taking too long — nothing opened. Press Ctrl-X (or /sessions) to try again."
        : safeTuiError("TUI-SESSION-001", "Session list"),
    })).finally(() => {
      clearTimeout(note);
      sessionListLoadingRef.current = false;
    });
  };

  // Load the slash-command names + entries (native + full backend palette) for Tab completion + palette.
  useEffect(() => {
    let live = true;
    void allSlashCommandNames().then((names) => {
      if (live) {
        setCommandNames(remoteIdentity === undefined
          ? names
          : [...new Set([
              ...names.filter((name) => !shouldDispatchSlashToRemoteController(name)),
              ...REMOTE_MANAGED_COMMANDS.map((entry) => entry.name)
            ])].sort());
      }
    }).catch(() => {
      // A rejected dynamic import must never float (Node would crash the session); say so once instead.
      if (live) { dispatch({ type: "system", text: safeTuiError("TUI-PALETTE-001", "Loading the command list") }); }
    });
    void allSlashCommandEntries().then((entries) => {
      if (live) {
        setCommandEntries(remoteIdentity === undefined
          ? entries
          : [
              ...entries.filter((entry) =>
                !shouldDispatchSlashToRemoteController(entry.name) &&
                !REMOTE_MANAGED_COMMANDS.some((remote) => remote.name === entry.name)
              ),
              ...REMOTE_MANAGED_COMMANDS
            ]);
      }
    }).catch(() => {
      if (live) { dispatch({ type: "system", text: safeTuiError("TUI-PALETTE-001", "Loading the command palette") }); }
    });
    // A remote session sends these names to the server, as it does every name it drops from the lists above.
    void unlistedSlashTokens().then((tokens) => {
      if (live) { setUnlistedCommandTokens(remoteIdentity === undefined ? tokens : tokens.filter((token) => !shouldDispatchSlashToRemoteController(token))); }
    }).catch(() => {
      if (live) { dispatch({ type: "system", text: safeTuiError("TUI-PALETTE-001", "Loading the command list") }); }
    });
    return () => { live = false; };
  }, [remoteIdentity]);

  // Best-effort model-list refresh on mount (models.dev plus each connected provider's own list, at most every
  // 6 hours; connect/model-list-refresh.ts) so the picker shows new models without a release. Fire-and-forget:
  // the picker reads the SYNC accessor, which serves the cached/bundled list until this refresh lands, then the
  // fresher ids. Never blocks and never throws (refreshModelList is fail-soft; OMEGA_OFFLINE=1 makes no request).
  useEffect(() => {
    if (remoteIdentity === undefined) {
      void loadModelListRefresh().then((m) => m.refreshModelList({ trigger: "startup" }));
    }
  }, [remoteIdentity]);

  useEffect(() => {
    const out = process.stdout;
    if (out.isTTY !== true) return;
    writeTtyControlSequence(out, BRACKETED_PASTE_ENABLE); enableKeyboardEnhance(out);
    return () => { disableKeyboardEnhance(out); writeTtyControlSequence(out, BRACKETED_PASTE_DISABLE); };
  }, []);

  // Backend slash commands (the ~250 real registry commands) run through the real chat machinery and
  // render their output into the transcript. Resolved lazily so the bridge module only loads on use.
  // F2 — the registry did not know a slash line this composer sent. A lone `/token` is a typo the
  // "Unknown command" card already answers. A `/word` followed by more words is a SENTENCE that began
  // with `/` — a leftover menu trigger turned `fix the bug` into `/fix the bug` — and used to be lost
  // outright. It goes back into the composer, where Enter now sends it as a message (see Composer
  // `messageDraft`), unless the user has already started typing something else (↑ still recalls it).
  const unknownSlashRestoreConsumedRef = useRef(false);
  const unknownSlashRef = useRef<(line: string) => void>(() => {});
  unknownSlashRef.current = (line: string): void => {
    const trimmed = line.trim();
    const sent = lastBackendSlashRef.current;
    // Only the line this composer sent, and only when it carried no paste tokens: their payloads
    // were spent at submit, so a restored token could no longer be expanded.
    if (sent === undefined || sent.payload.trim() !== trimmed || sent.display.trim() !== trimmed) {
      return;
    }
    if (!/\s/.test(trimmed)) {
      return;
    }
    // SC-002 — never trap the composer in a self-reinforcing restore loop across consecutive unknown
    // slash submissions (or concatenated lines like `/approval hack/status`).
    if (unknownSlashRestoreConsumedRef.current || /\s[^\s]*\/[a-z]/i.test(trimmed)) {
      unknownSlashRestoreConsumedRef.current = false;
      return;
    }
    unknownSlashRestoreConsumedRef.current = true;
    // Deferred past the current keypress, so "is the user already typing something else?" reads the
    // draft after the Composer's own submit-clear (a controller may answer synchronously).
    queueMicrotask(() => {
      if (liveInput().trim().length > 0) {
        return;
      }
      setMessageDraft(trimmed);
      setInput(trimmed);
    });
  };

  const releaseBridgeBusy = (ticket: AppBridgeTicket, render = true): void => {
    if (bridgeBusyOwnerRef.current !== ticket) {
      return;
    }
    bridgeBusyOwnerRef.current = undefined;
    controllerBusyRef.current = false;
    if (!render) {
      return;
    }
    lastBusyCtrlCRef.current = 0;
    clearTimeout(busyCtrlCHintTimerRef.current);
    busyCtrlCHintTimerRef.current = undefined;
    clearTimeout(ctrlCExitHintTimerRef.current);
    ctrlCExitHintTimerRef.current = undefined;
    setCtrlCExitHint(false);
    disarmCtrlCExitRef.current();
    liveStreamStore.setStatusLabel(controller.idleStatusLabel ?? "ready");
    dispatch({ type: "status", status: { busy: false, statusLabel: controller.idleStatusLabel ?? "ready", settledTurn: true } });
  };

  // The bridge can wait on a command that chatCommand itself cannot abort. Disown every ticket before
  // releasing App-owned busy state; generation + membership checks below then make late settlements inert.
  const cancelBridgedCommands = (renderBusy = true): void => {
    bridgeGenerationRef.current += 1;
    const tickets = [...bridgeTicketsRef.current];
    bridgeTicketsRef.current.clear();
    for (const ticket of tickets) {
      ticket.controller.abort();
    }
    const owner = bridgeBusyOwnerRef.current;
    if (owner !== undefined) {
      releaseBridgeBusy(owner, renderBusy);
    }
  };

  const runBackendSlash = (command: string): void => {
    // Preferred: the controller's LIVE persistent session (stateful commands mutate the real session,
    // output rendered by the controller's own handlers). Fallback: the fresh-session bridge (read-only).
    if (controller.dispatchSlash !== undefined) {
      controller.dispatchSlash(command);
      return;
    }
    if (remoteIdentity !== undefined) {
      dispatch({ type: "system", text: remoteUnsupportedSlashNotice(command, remoteIdentity.origin) });
      return;
    }
    // Command-busy is not turn-busy (same rule the live controller enforces): a slash fired while a
    // turn streams runs quietly beside it — settling busy:false here would flip the HUD mid-turn and
    // the settle frame would drain the queue into a concurrent turn.
    const ticket: AppBridgeTicket = {
      generation: bridgeGenerationRef.current,
      controller: new AbortController(),
      claimsBusy: !busyRef.current,
    };
    bridgeTicketsRef.current.add(ticket);
    if (ticket.claimsBusy) {
      bridgeBusyOwnerRef.current = ticket;
      // The busy Ctrl-C exit keys on controllerBusyRef: a hung bridge command is busy work the
      // controller's interrupt() cannot stop, so App owns an abortable busy claim for it.
      controllerBusyRef.current = true;
      liveStreamStore.setStatusLabel(`running ${command.split(/\s+/)[0]}`);
      dispatch({ type: "status", status: { busy: true, statusLabel: `running ${command.split(/\s+/)[0]}` } });
    }
    const isCurrentTicket = (): boolean =>
      bridgeGenerationRef.current === ticket.generation &&
      bridgeTicketsRef.current.has(ticket) &&
      !ticket.controller.signal.aborted;
    // The real chatCommand still takes no signal, so this aborts App's wait and drops its result;
    // the underlying command may continue until its own work finishes.
    const bridge = Promise.resolve().then(() => dispatchBackend
      ? dispatchBackend(command, ticket.controller.signal)
      : import("./backend-bridge.js").then((m) =>
          m.dispatchBackendSlashCommand(command, { workspaceRoot: workspaceRoot ?? process.cwd(), ...(env !== undefined ? { env } : {}), signal: ticket.controller.signal })
        ));
    void bridge
      .then((output) => {
        if (isCurrentTicket()) dispatch({ type: "system", text: safeTuiText(output) });
      })
      .catch(() => {
        if (isCurrentTicket()) dispatch({ type: "system", text: safeTuiError("TUI-BRIDGE-002", "The backend command") });
      })
      .finally(() => {
        if (!isCurrentTicket()) {
          return;
        }
        bridgeTicketsRef.current.delete(ticket);
        releaseBridgeBusy(ticket);
      });
  };

  useEffect(() => {
    // Stream deltas, reasoning frames and per-token status labels render once per frame, not once per
    // chunk; every other event flushes them first so ordering (a-seg / a-final / streamEnd / settle)
    // is exactly what the controller emitted.
    const streamBatcher = createStreamEventBatcher({
      delta: (text) => liveStreamStore.appendDelta(text),
      thinking: (thinking) => liveStreamStore.setThinking(thinking),
      statusLabel: (statusLabel) => liveStreamStore.setStatusLabel(statusLabel),
    });
    const flushStream = streamBatcher.flush;
    let unmounted = false;
    const startController = (): void => { void controller.start(safeTuiHandlers({
      onMessage: (message) => {
        // Model-steering machinery (gates, guards, audit receipts) is /verbose-only: the compact
        // transcript is the conversation, not the controller's notes to the model.
        liveActivity.handle.message(message.role, message.text);
        if (message.verboseOnly === true && !verboseRef.current) return;
        flushStream();
        const disposition = message.liveStream ?? (message.role === "assistant" ? "discard" : "keep");
        if (disposition === "fold") {
          const buffered = liveStreamStore.getSnapshot().streaming;
          if (buffered.trim().length > 0) {
            dispatch({ type: "streamDelta", text: buffered });
          }
        }
        if (disposition !== "keep") {
          liveStreamStore.clearStream();
        }
        dispatch({ type: "message", message: reserveMessageId(message) });
      },
      onStreamDelta: (text) => { liveActivity.handle.delta(text); streamBatcher.delta(text); },
      onStreamEnd: () => {
        flushStream();
        const buffered = liveStreamStore.getSnapshot().streaming;
        if (buffered.length > 0) {
          dispatch({ type: "streamDelta", text: buffered });
        }
        liveStreamStore.clearStream();
        dispatch({ type: "streamEnd" });
      },
      onTool: (tool) => { liveActivity.handle.tool(tool); flushStream(); dispatch({ type: "tool", tool }); },
      onThinking: (thinking) => { liveActivity.handle.thinking(thinking); streamBatcher.thinking(thinking); },
      onStreamHeld: () => liveActivity.handle.touch(),
      onStatus: (status) => {
        liveActivity.handle.status(status);
        if (typeof status.busy === "boolean") {
          const wasBusy = controllerBusyRef.current;
          controllerBusyRef.current = status.busy;
          if (pendingTurnSubmitRef.current) {
            // Any explicit controller status ends the submit-to-status window. A normal busy edge
            // clears the optimistic paint before the real busy frame; an immediate idle edge means
            // the controller rejected the submit without starting a turn.
            pendingTurnSubmitRef.current = false;
            setPendingTurnSubmit(false);
          }
          if (wasBusy && !status.busy) {
            // Once a busy turn interrupted by Ctrl-C settles cleanly, disarm both App-level and
            // inputGuard-level double-Ctrl-C timers so a single Ctrl-C on the next turn (or back at
            // idle) interrupts/arms normally instead of exiting the session. Do NOT disarm when
            // startup itself settles with no busy Ctrl-C (e.g. right after Ctrl-C #1 dismissed the
            // launch trust card), so 2x Ctrl-C on fresh launch exits reliably.
            const hadBusyCtrlC = lastBusyCtrlCRef.current !== 0;
            lastBusyCtrlCRef.current = 0;
            clearTimeout(busyCtrlCHintTimerRef.current);
            busyCtrlCHintTimerRef.current = undefined;
            if (hadBusyCtrlC) {
              clearTimeout(ctrlCExitHintTimerRef.current);
              ctrlCExitHintTimerRef.current = undefined;
              setCtrlCExitHint(false);
              disarmCtrlCExitRef.current();
            }
          }
        }
        if (isLabelOnlyStatusPatch(status)) {
          streamBatcher.statusLabel(status.statusLabel);
          return;
        }
        flushStream();
        if (typeof status.statusLabel === "string") {
          liveStreamStore.setStatusLabel(status.statusLabel);
        }
        const backgroundTodo = readLiveTaskTreeTodo(controller);
        const current = liveTodoModel();
        if (backgroundTodo !== undefined && (current === undefined || current.source !== "live" || current.background === true)) {
          setTodoModel(annotateTodoChanges(backgroundTodo, current));
        }
        dispatch({ type: "status", status });
      },
      onApproval: (request) => { liveActivity.handle.touch(); flushStream(); dispatch({ type: "approval", request }); },
      onApprovalResolved: (id) => {
        liveActivity.handle.touch();
        flushStream();
        dispatch({ type: "approvalResolved", id });
        approvalSubmission.clear(id);
      },
      onModelOptions: (options) => { flushStream(); dispatch({ type: "modelOptions", options }); },
      onSocietyTree: (tree) => {
        flushStream();
        dispatch({ type: "societyTree", tree });
        // W2-04 — fold the execution-event tree into the anchored todo checklist. Only a real
        // decomposition produces a model, so trivial turns never flash a plan line.
        const todo = todoModelFromSocietyTree(tree);
        if (todo !== undefined) {
          const previous = liveTodoModel();
          if (previous?.background === true && !previous.steps.some(step => step.state === "running" || step.state === "pending")) {
            dispatch({ type: "system", text: formatTodoArchiveLine(previous) });
            retireLiveTaskTreeTodo(controller, previous);
          }
          setTodoModel(annotateTodoChanges(todo, previous?.background === true ? undefined : previous));
        }
      },
      onUnknownSlash: (line) => unknownSlashRef.current(line),
      onExit: () => { preserveDraftOnExit(); flushStream(); dispatch({ type: "exit" }); }
    })); };
    // The launch trust card blocks: the controller's start reads the directory's instruction files, `.omega/agents`
    // specs, stored skills and project config, so it waits for the card's answer (any answer, Esc included).
    const dispatchInitialSubmits = (): void => {
      if (initialSubmits !== undefined && initialSubmits.length > 0 && !consumedInitialSubmitsRef.current) {
        consumedInitialSubmitsRef.current = true;
        queueMicrotask(() => {
          if (unmounted) return;
          for (const item of initialSubmits) {
            submitRef.current(item.text, item.options);
          }
        });
      }
    };
    if (launchTrustGate === undefined) {
      startController();
      dispatchInitialSubmits();
    } else {
      void launchTrustGate.answered.then(() => {
        if (!unmounted) {
          startController();
          dispatchInitialSubmits();
        }
      });
    }
    // TUI-B06 (FR-02): the first-run chooser can offer a local model server only once it has been asked.
    if (onboarding) controller.refreshModelOptions?.();
    // W3-02 — register the elicitation form surface: the controller pushes each newly-opened MCP
    // elicitation here (it is durably queued in the same step). Answering closes the form; the
    // controller resolves the blocked server call + writes the queue decision + receipt.
    const elic = tuiElicitationOf(controller);
    elic?.onElicitation((request) => setElicitations((queue) => queue.some((open) => open.id === request.id) ? queue : [...queue, request]));
    // OMEGA-QA-011 — an interactive slash command (today `/setup wizard`) asks for one line at a
    // time through the question channel. Each open question carries everything the command wrote
    // since the last one — its prompt — so it renders here and the composer answers it.
    const questions = tuiSlashQuestionOf(controller);
    const showSlashQuestion = (question: SlashQuestion | undefined): void => {
      setSlashAnswer(question === undefined ? undefined : { question, draft: "" });
      if (question === undefined) return;
      cancelIdleEscClear();
      cancelBusyEsc();
      if (question.prompt.trim().length > 0) {
        dispatch({ type: "system", text: `${question.prompt.trimEnd()}\n${slashQuestionHint()}` });
      }
    };
    questions?.onChange(showSlashQuestion);
    showSlashQuestion(questions?.pending());
    return () => {
      unmounted = true;
      elic?.onElicitation(undefined);
      questions?.onChange(undefined);
      streamBatcher.dispose();
      cancelBridgedCommands(false);
      preserveDraftOnExit();
      controller.stop();
    };
  }, [controller]);

  // Read the epilogue before unmount; entry prints it after restoring the main screen.
  const exitEpilogue = (): readonly string[] => {
    const parts: string[] = [];
      // W1-12 — exit epilogue: a paste-ready resume hint for the saved LIVE session (post-/resume·
      // /fork switch truth). Printed only when a real backend session was bound this process
      // (never for --demo/mock runs) AND a durable record with at least one saved turn exists —
      // the same guard line mode applies (turn > 0 && not chat-ephemeral-*, chat-command.ts).
      // Finding 32: an ephemeral record (session store unwritable) or a zero-turn session saved
      // nothing --continue could find, so claiming "session saved" there would lie.
      const liveSession = controller.dispatchSlash !== undefined ? currentLiveChatSessionRef() : undefined;
      if (liveSession !== undefined) {
        const durable = !liveSession.recordId.startsWith("chat-ephemeral-");
        // A persisted turn shows up as a plain user message (typed tasks + restored transcripts);
        // slash/! lines never become turns, so they don't count.
        const hasSavedTurn = state.messages.some(
          (message) => message.role === "user" && !message.text.startsWith("/") && !message.text.startsWith("!")
        );
        // W2-17 — exit stats: what this session actually spent, from data already on hand. Cost only
        // when the run was priced (else omitted — honest meters); files-touched from the durable diff
        // evidence the edit-tool cards carry. Printed before the resume recipe on any turn-bearing
        // exit (durable or store-unavailable), silent on a zero-turn session (line-mode parity).
        if (hasSavedTurn) {
          const exitStats = formatExitStats({
            inputTokens: state.status.inputTokens,
            outputTokens: state.status.outputTokens,
            costUsd: state.status.costUsd,
            costPriced: state.status.costPriced,
            internalRateMeter: state.status.managed !== undefined,
            // Writers only, a helper agent's included (`society:edit_file`): a shell that printed
            // `git diff` touched nothing, and `/diff` shows the tree, not this session's edits.
            filesTouched: filesTouchedInDiffs(
              writerCardDiffs(state.messages, (tool) => isFileWriterTool(tool.name))
            ).length,
          });
          if (exitStats !== undefined) { parts.push(`${exitStats}\n`); }
        }
        if (durable && hasSavedTurn) {
          parts.push(`session saved — resume: omega chat --continue (or --session ${liveSession.sessionId})\n`);
        } else if (!durable && hasSavedTurn) {
          parts.push("session not saved — the session store was unavailable this run, so there is nothing to resume\n");
        }
        // Zero turns: stay silent (line-mode parity) — nothing durable worth resuming, no claim to make.
      }
    return parts;
  };
  const exitEpilogueRef = useRef(exitEpilogue);
  exitEpilogueRef.current = exitEpilogue;
  useEffect(() => registerTuiExitEpilogue(controller, () => exitEpilogueRef.current().join("")), [controller]);

  // Standalone renderers (without entry's terminal owner) retain the ordinary Ink exit path.
  useEffect(() => {
    if (state.exited) {
      for (const text of exitEpilogueRef.current()) stdout?.write(text);
      exit();
    }
  }, [state.exited, exit]);

  // Transcript re-sync after a history rewrite (`/rewind`, `/checkpoint`, `/delete confirm`). The
  // command settles through the ordinary settle frame; only then is the session record the command
  // persisted the truth, so the screen is rebuilt from it — the same source the picker resume reads.
  // The command's own receipt (already on screen) is carried across the reload. The reload flattens to
  // the record's user/assistant text, exactly like a picker resume: tool cards and notes before the
  // rewind point are not re-rendered. If a queued turn claimed this settle, the reload waits for the
  // next one rather than wiping a live stream.
  useEffect(() => {
    const pending = pendingTranscriptReloadRef.current;
    if (pending === undefined || state.turnsSettled === pending.settledAtArm) { return; }
    const live = currentLiveChatSessionRef();
    if (live?.sessionId !== pending.sessionId || controller.loadSessionTranscript === undefined) {
      pendingTranscriptReloadRef.current = undefined;
      return;
    }
    const receipts = state.messages.slice(pending.firstReceiptIndex).filter((message) => message.role === "system");
    // SC-013 — a no-op `/rewind` on an empty conversation (or aborted rewind) must leave prior
    // command receipts visible in place instead of clearing the screen and re-printing the banner.
    const isNoOpRewind = receipts.some((receipt) =>
      /Nothing to rewind|Rewind aborted:|"removedTurns"\s*:\s*0\b/i.test(receipt.text)
    );
    if (isNoOpRewind) {
      pendingTranscriptReloadRef.current = undefined;
      return;
    }
    void controller.loadSessionTranscript(pending.sessionId).then((msgs) => {
      if (pendingTranscriptReloadRef.current !== pending) { return; } // superseded (resume, /new, …)
      if (busyRef.current) {
        pendingTranscriptReloadRef.current = { ...pending, settledAtArm: state.turnsSettled };
        return;
      }
      pendingTranscriptReloadRef.current = undefined;
      if (!pending.hadConversation && msgs.length === 0) {
        return;
      }
      clearScreen();
      transcriptMessageIdsRef.current.clear();
      liveStreamStore.clearAll();
      dispatch({ type: "loadTranscript", messages: msgs.map(reserveMessageId) });
      for (const receipt of receipts) {
        dispatch({ type: "message", message: reserveMessageId(receipt) });
      }
      setTranscriptKey((k) => k + 1);
    }).catch(() => {
      pendingTranscriptReloadRef.current = undefined;
      dispatch({ type: "system", text: safeTuiError("TUI-SESSION-003", "Reloading the transcript") });
    });
  }, [state.turnsSettled]);

  // Keep /queue's activeTurn/status honest — mirrors busy on every edge (a mid-turn slash no longer
  // flips busy, so /queue reports "active" for the whole live turn).
  // SC-014 — an idle slash command (`running /status`, etc.) is not an active model turn; excluding
  // `running /` prevents `/status` from observing itself as `active-turn-snapshot (active=yes)`.
  useEffect(() => {
    turnQueue.noteTurnActive(state.status.busy && !state.status.statusLabel.startsWith("running /"));
  }, [state.status.busy, state.status.statusLabel, turnQueue]);

  // W1-03 drain — ONE queued item runs per GENUINE end of a busy period: a turn/command completion
  // (`settledTurn`) or the startup ready frame (`sessionReady` — messages typed while the session
  // was "starting" queue like any busy-time input and must run once it is ready). Both bump
  // state.turnsSettled in the reducer. A bare busy:false edge is NOT a completion — it also fires on
  // Esc/Ctrl-C interrupts, where held work goes back to the composer instead (returnHeldWorkToComposer),
  // and on a slash/shell settling, where draining under a live turn ran a CONCURRENT turn that
  // corrupted shared turn state. A failed turn still emits its settle frame, so later items stay
  // isolated from an earlier error. The echo keeps the item's SHORT display line (W1-13) — a queued
  // 300-line paste drains without flooding the scrollback; the model gets the full payload.
  const drainedSettleRef = useRef(0);
  useEffect(() => {
    if (state.turnsSettled === drainedSettleRef.current) { return; } // mount / no new completion
    drainedSettleRef.current = state.turnsSettled;
    if (state.status.busy) { return; } // a newer turn already claimed this settle (e.g. slash→turn chain)
    const next = turnQueue.shiftNext();
    if (next !== undefined) {
      if (next.echoOnDrain !== false) {
        dispatch({ type: "localEcho", text: next.display });
      }
      controller.submit(next.payload);
    }
  }, [state.turnsSettled, state.status.busy, controller, turnQueue]);

  // W2-04 — todo archive: when a turn GENUINELY settles (same settledTurn frames the drain keys on;
  // never a bare busy edge — Esc/interrupt keeps the panel, "your next message steers from here")
  // with a live plan on screen, its final checked state folds into the transcript as a durable-
  // looking trace line and the anchored panel clears. Resumed checklists never re-archive — their
  // truth already lives in the persisted receipts they were rebuilt from.
  const todoArchiveSettleRef = useRef(0);
  useEffect(() => {
    if (state.turnsSettled === todoArchiveSettleRef.current) { return; } // mount / no new completion
    todoArchiveSettleRef.current = state.turnsSettled;
    const current = liveTodoModel();
    if (current === undefined || current.source !== "live") { return; }
    if (current.background === true && current.steps.some(step => step.state === "running" || step.state === "pending")) return;
    dispatch({ type: "system", text: formatTodoArchiveLine(current) });
    setTodoModel(undefined);
  }, [state.turnsSettled, todoModel]);

  // W3-11 — snapshot the distinct-files-edited count at each turn START, so the settle check below can tell
  // whether THIS turn edited files. Rising busy-edge only (mid-turn message churn is ignored), so a turn that
  // touches files is measured against its own pre-turn baseline — correct for both a fresh (0→N) and a
  // resumed (M→M+k) session.
  const firstTouchTurnActiveRef = useRef(false);
  const firstTouchBaselineRef = useRef<number | undefined>(undefined);
  useEffect(() => {
    if (state.status.busy && !firstTouchTurnActiveRef.current) {
      // The SAME writer-only read as the settle count below (GATE-CT-013). Counting every card here let
      // an earlier shell `git diff` lift the baseline past the settle count and silence a real edit.
      // Main-agent writers only (no `society:` lane): /undo reverts only the main turn's evidence diffs.
      firstTouchBaselineRef.current = filesTouchedInDiffs(writerCardDiffs(state.messages, isFileWritingToolCard)).length;
    }
    firstTouchTurnActiveRef.current = state.status.busy;
  }, [state.status.busy, state.messages]);

  // W3-11 — one-shot first-touch hint: when a turn GENUINELY settles having edited files (count grew past its
  // pre-turn baseline) and the user has never run the relevant command, print the hint ONCE and mark it fired
  // (never repeats — durably across sessions when the store persists). Keys on the same `settledTurn` frames
  // the queue drain uses, never a bare busy edge; a plain answer or a no-edit turn stays silent.
  const firstTouchSettleRef = useRef(0);
  useEffect(() => {
    if (remoteIdentity !== undefined) {
      firstTouchSettleRef.current = state.turnsSettled;
      return;
    }
    if (state.turnsSettled === firstTouchSettleRef.current) { return; } // mount / no new completion
    firstTouchSettleRef.current = state.turnsSettled;
    if (state.status.busy) { return; } // a newer turn already claimed this settle
    const store = firstTouchHintStoreRef.current;
    const baseline = firstTouchBaselineRef.current;
    if (store === undefined || baseline === undefined) { return; }
    // GATE-CT-013 — only a diff from a tool that WRITES counts. Any tool output can parse as a
    // unified diff (`shell` running `git diff`, a review printing the diff it reviewed), and counting
    // those made `/review` end a read-only run by offering to undo an edit that never happened.
    const filesTouched = filesTouchedInDiffs(writerCardDiffs(state.messages, isFileWritingToolCard)).length;
    if (filesTouched <= baseline) { return; } // this turn edited nothing new
    const hint = selectFirstTouchHint({
      fork: "file-edited",
      used: usedCommandTokens(history),
      fired: store.load(),
    });
    if (hint === undefined) { return; }
    store.markFired(hint.id); // best-effort persist; the in-session set still dedups if the write fails
    dispatch({ type: "system", text: hint.text });
  }, [remoteIdentity, state.turnsSettled, state.status.busy, state.messages, history]);

  // W3-11 — rotating welcome tip: for a RETURNING user (durable input history exists), surface ONE tip for a
  // capability they've never exercised, generated from the palette registry (can't rot) and rotated by their
  // history depth so each launch is fresh. Core-tier commands are excluded, so it never double-advertises the
  // W1-16 discovery copy; a first-run/onboarding launch has no history yet, so nothing shows. Fires once at mount.
  const welcomeTipShownRef = useRef(false);
  useEffect(() => {
    if (welcomeTipShownRef.current) { return; }
    welcomeTipShownRef.current = true;
    if (onboarding || remoteIdentity !== undefined) { return; }
    const lines = inputHistoryStoreRef.current?.load() ?? [];
    if (lines.length === 0) { return; }
    const tip = rotatingWelcomeTip({ historyLines: lines, seed: lines.length });
    if (tip !== undefined) { dispatch({ type: "system", text: tip }); }
  }, [onboarding, remoteIdentity]);

  // Phase V — when a scheduled task fires, run its prompt as a real turn (or queue it if a turn is in flight),
  // reusing the same queue a typed task uses. Registered once; busyRef keeps the decision current.
  useEffect(() => {
    controller.onScheduledFire?.((prompt) => {
      const refusal = scheduledLineRefusal(prompt);
      if (refusal !== undefined) {
        dispatch({ type: "system", text: refusal });
        return;
      }
      if (busyRef.current) {
        // Settle lane — a recurring schedule shorter than the turn it waits behind used to add one
        // queued copy per fire, then drain them back-to-back. One pending
        // copy per prompt is all a schedule can mean: a fire that finds its prompt still queued is
        // coalesced into it — silently, since the first fire already announced it.
        if (turnQueue.snapshot().items.some((item) => item.input === prompt.trim())) { return; }
        const queued = turnQueue.add(prompt);
        dispatch({ type: "system", text: queued.accepted
          ? `⏰ scheduled task queued — runs after the current turn: ${prompt}`
          : formatTuiTurnQueueAddRefusal(queued) });
        return;
      }
      dispatch({ type: "system", text: `⏰ scheduled task firing: ${prompt}` });
      dispatch({ type: "localEcho", text: prompt });
      controller.submit(prompt);
    });
  }, [controller, turnQueue]);

  const decideApproval = (request: TuiApprovalRequest, decision: TuiApprovalDecision, cause?: TuiApprovalDenyCause): void => {
    approvalSubmission.decide(request, decision, cause);
  };

  // Ctrl-C at an approval card — "stop": deny the card (the safe outcome) and interrupt the turn. The
  // global Ctrl-C handler is inactive while the card owns the keyboard, so without this there was no key
  // that stopped a turn blocked on an approval (Esc only answers the card and the model carries on).
  // Every other parked card is DENIED here too, explicitly, before it is dismissed. Leaning on the live
  // controller's interrupt() to deny them was not enough: interrupt is skipped when no turn is busy (an
  // idle slash command raised the cards), and a managed cancel can fail — either way the cards left
  // the screen while their requests stayed pending with nobody able to answer them.
  const interruptFromApproval = (request: TuiApprovalRequest): void => {
    const offersDeny = (card: TuiApprovalRequest): boolean => card.allowedDecisions === undefined || card.allowedDecisions.includes("deny");
    const stopping = state.status.busy;
    if (!offersDeny(request) && !stopping) {
      // Nothing to deny and no turn to stop: refuse on the card (the submission's visible "not
      // supported" copy re-opens it) rather than dismissing a request that would then wait forever.
      approvalSubmission.decide(request, "deny", "interrupted");
      return;
    }
    // "interrupted", not a plain deny: the person stopped the turn; they did not answer the card, and
    // the tool result must not tell the model the operator declined it.
    if (offersDeny(request) && !approvalSubmission.inFlight(request.id)) {
      approvalSubmission.decide(request, "deny", "interrupted");
    }
    for (const parked of state.approvals) {
      if (parked.id !== request.id) {
        if (offersDeny(parked)) {
          void Promise.resolve()
            .then(() => controller.resolveApproval(parked.id, "deny", "interrupted"))
            .catch(() => undefined); // already settled (the interrupt got there first) or unreachable
        } else if (!stopping) {
          continue; // no deny to send and no stop to settle it: leave it for its own answer
        }
      }
      dispatch({ type: "approvalResolved", id: parked.id });
      approvalSubmission.clear(parked.id);
    }
    if (stopping) {
      dispatch({ type: "system", text: "⏹ approval denied (ctrl-c) — nothing ran. Stopping the turn." });
      cancelBridgedCommands();
      if (!requestManagedControl("cancel")) {
        controller.interrupt();
        returnHeldWorkToComposer();
      }
    } else {
      dispatch({ type: "system", text: "⏹ approval denied (ctrl-c) — nothing ran." });
    }
  };

  const overlayActive = (state.onboarding && slashQuestion === undefined) || state.showModelPicker || state.showCommandPalette || sessionPickerOpen || processPanelOpen || authOverlayOpen || termsCard !== undefined || apiKeyOverlayOpen || mcpSecretEnvVar !== undefined || activeApproval !== undefined || elicitation !== undefined || pagerOpen || quickHelpOpen || societyWatchOpen || (trustCeremonyOpen && trustCeremony !== undefined) || configurator !== undefined || creditsOverlay !== undefined || gatewayModelPicker !== undefined || toolsExplorer !== undefined || insufficientCredits !== undefined || migrateOverlay !== undefined || subscribeOverlay !== undefined || authProvidersOverlay !== undefined;
  // The escape hatch under every handler (terminal-input-guard.ts): escape sequences that crash Ink's
  // key parser are dropped (a colored paste used to kill the process), a key handler that throws
  // costs one key instead of the session, and a second Ctrl-C inside the window exits from ANY
  // state — an open overlay, a wedged overlay, or a running turn included.
  firstRunCardActiveRef.current = (state.onboarding && slashQuestion === undefined) || (trustCeremonyOpen && trustCeremony !== undefined);
  const [ctrlCExitHint, setCtrlCExitHint] = useState(false);
  const ctrlCExitHintTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const disarmCtrlCExitRef = useRef<() => void>(() => undefined);
  useEffect(() => () => { clearTimeout(ctrlCExitHintTimerRef.current); }, []);
  const reportedInputErrorsRef = useRef(new Set<string>());
  // R3/F35 — full-screen has NO native scrollback, so the transcript scrolls itself, a ROW at a time (a
  // single answer taller than the screen reads top to bottom): PageUp/PageDown page it (handler below),
  // the wheel scrolls it, a new turn jumps back to the newest line. See use-fullscreen-transcript.ts.
  const fsTranscript = useFullscreenTranscript({
    enabled: fullscreen,
    messages: state.messages,
    columns: cols,
    layoutKey: verbose ? "verbose" : "compact",
    fallbackViewportRows: rows - (overlayActive ? 16 : 10),
  });
  // Fullscreen has no native scrollback, and with mouse reporting off the terminal's alternate-scroll
  // mode turns the wheel into ↑/↓ — which recalled HISTORY into the composer instead of scrolling. In
  // the main fullscreen view the wheel is captured and scrolls the transcript (Shift/Option-drag still
  // selects text in common terminals). Opt out with OMEGA_TUI_FULLSCREEN_MOUSE=0.
  const fullscreenWheel = fullscreen && !overlayActive && (env ?? process.env).OMEGA_TUI_FULLSCREEN_MOUSE !== "0";
  // flow-idle-exit-with-draft — an exit never takes an unsent draft with it silently: whatever is
  // still in the composer goes into the durable input history first, so ↑ recalls it next launch.
  // Best effort: a history write that fails must never stand between the person and the exit.
  const preserveDraftOnExit = (): void => {
    try {
      const draft = liveInput();
      if (draft.trim().length === 0) { return; }
      inputHistoryStoreRef.current?.append(expandPastePlaceholders(draft, composerDraft.pastes()).text);
    } catch {
      // the exit still goes ahead
    }
  };
  const exitSession = (): void => {
    cancelBridgedCommands();
    preserveDraftOnExit();
    controller.stop();
    dispatch({ type: "exit" });
  };
  const inputGuard = useTerminalInputGuard({
    exitWindowMs: IDLE_CTRL_C_EXIT_WINDOW_MS,
    onExit: exitSession,
    onArmed: () => {
      // Idle at the prompt the global handler prints its own hint; everywhere else, say it here.
      if (!overlayActive && !state.status.busy) { return; }
      setCtrlCExitHint(true);
      clearTimeout(ctrlCExitHintTimerRef.current);
      ctrlCExitHintTimerRef.current = setTimeout(() => setCtrlCExitHint(false), IDLE_CTRL_C_EXIT_WINDOW_MS);
    },
    onMouse: (event) => {
      if (!fullscreenWheel) { return false; }
      const mouse = parseMouseEvent(event);
      if (mouse?.kind === "wheel-up") {
        fsTranscript.scrollBy(FULLSCREEN_WHEEL_ROWS);
      } else if (mouse?.kind === "wheel-down") {
        fsTranscript.scrollBy(-FULLSCREEN_WHEEL_ROWS);
      }
      return true; // clicks have no target in the transcript; nothing reaches the composer as text
    },
    // Esc and the next key read as one Alt+key event stay Alt+key only when that chord acts;
    // otherwise the guard delivers Esc, then the key. The LIVE draft decides (a submit in the same read
    // has already emptied it before React repaints).
    metaChordIsLive: (ch) => metaChordActs(ch, { composerFocused: !overlayActive, draft: liveInput(), keymap: resolvedKeymap }),
    onListenerError: (error) => {
      const text = safeTuiError("TUI-INPUT-001", "Handling that key", error);
      if (reportedInputErrorsRef.current.has(text)) { return; }
      reportedInputErrorsRef.current.add(text);
      if (reportedInputErrorsRef.current.size > 128) {
        const oldest = reportedInputErrorsRef.current.values().next().value;
        if (oldest !== undefined) reportedInputErrorsRef.current.delete(oldest);
      }
      dispatch({ type: "system", text });
    },
  });
  disarmCtrlCExitRef.current = inputGuard.disarmCtrlCExit;
  // P1 — WHERE a pending approval goes. It used to rank below nine other overlays in the render chain,
  // so a card raised while the palette, a picker, /ps, /theme or /login was open was never mounted and
  // the turn blocked invisibly. It now PREEMPTS all of them — except the two overlays collecting a
  // SECRET and the setup wizard. Preempting a secret prompt would unmount the half-typed key and route
  // the rest of it into the card's stray-text path, i.e. into the composer draft and the next model
  // turn; the wizard keeps its step state only while mounted. Those three keep the keyboard and show
  // the waiting approval as a banner above them instead (see {@link ApprovalWaitingBanner}).
  const approvalHeldBehind = activeApproval !== undefined
    && (apiKeyOverlayOpen || mcpSecretEnvVar !== undefined || (state.onboarding && !authOverlayOpen));
  const approvalShown = activeApproval !== undefined && !approvalHeldBehind;
  // Something else owned the keyboard when the card took over: the keys in flight were aimed at THAT
  // (↓↓⏎ in a picker would otherwise walk the card to a grant), so the card opens behind an arrival
  // barrier that spends the first non-text key on handing the keys over.
  const approvalOverOtherOverlay = approvalShown && (state.showCommandPalette || state.showModelPicker || sessionPickerOpen
    || processPanelOpen || configurator !== undefined || authOverlayOpen || termsCard !== undefined || elicitation !== undefined || pagerOpen
    || quickHelpOpen || societyWatchOpen || (trustCeremonyOpen && trustCeremony !== undefined));
  // Only the FIRST card of a takeover is behind the barrier. The overlay underneath stays open (so it
  // comes back after the cards), and without this every card queued behind the first also opened
  // behind the barrier and ate the first key the person aimed at IT — Ctrl-C included, so stopping
  // took two presses. Cleared once no card is shown: the overlay underneath has the keys again.
  const takeoverCardIdRef = useRef<string | undefined>(undefined);
  const approvalPreempting = approvalOverOtherOverlay
    && (takeoverCardIdRef.current === undefined || takeoverCardIdRef.current === activeApproval?.id);
  useEffect(() => {
    if (!approvalShown) {
      takeoverCardIdRef.current = undefined;
    } else if (approvalOverOtherOverlay && takeoverCardIdRef.current === undefined) {
      takeoverCardIdRef.current = activeApproval?.id;
    }
  }, [approvalShown, approvalOverOtherOverlay, activeApproval?.id]);
  // f0000 — the `/ps` panel follows the live list while it is ON SCREEN. It used to be the snapshot
  // taken when it opened: a `!` shell or tool command that started meanwhile never showed ("nothing
  // running right now" beside a busy HUD), one that finished stayed listed, and the panel came back
  // stale after a preempting approval card (the panel stays open underneath the card). Re-read at
  // once when it (re)appears, then on a slow tick; a plain interval because this is data, not
  // motion — it must refresh with animations off too.
  const processPanelVisible = processPanelOpen && !approvalShown;
  useEffect(() => {
    if (!processPanelVisible || controller.listProcesses === undefined) { return; }
    // The selection is an id, so a refresh never moves it (see processSelId).
    refreshProcesses();
    const timer = setInterval(refreshProcesses, PROCESS_PANEL_REFRESH_MS);
    return () => { clearInterval(timer); };
  }, [processPanelVisible, controller]);
  // At 20x40 the welcome (14 rows), managed summary (2), trust card (14), and status (1)
  // cannot coexist in the fixed-height fullscreen root. The first-run ceremony is modal: give its
  // safety choices the viewport, then restore the welcome and managed summary after the decision.
  const fullscreenTrustCeremony = fullscreen && trustCeremonyOpen && trustCeremony !== undefined;
  const compactFullscreen = fullscreen && (rows <= 20 || cols <= 50);
  // W4-03 — terminal mouse reporting is on ONLY while a mouse-driving overlay (the transcript pager,
  // the session picker, the model picker, the process panel) is open, and is turned OFF the instant it
  // closes. This is deliberate: capturing the pointer at the prompt would steal the terminal's own
  // drag-to-select-and-copy, so it must never linger there. The effect's cleanup fires on both the
  // close (dependency flips false) and unmount, guaranteeing the disable sequence is always emitted.
  // P2 — an approval that preempts the pager/pickers turns the pointer OFF: left on, wheel reports reached
  // the card as `[<65;10;5M` text and landed in the draft that is sent to the model.
  const mouseOverlayActive = !approvalShown && (pagerOpen || sessionPickerOpen || state.showModelPicker || processPanelOpen || societyWatchOpen || fullscreenWheel);
  mouseOverlayActiveRef.current = mouseOverlayActive;
  useEffect(() => {
    // Write the mode-set sequences straight to process.stdout (the same channel entry.tsx uses for the
    // alt-screen enter/exit), NOT Ink's stdout — routing them through Ink would splice them into the
    // rendered frame. Guarded on a real TTY so non-tty runs (tests, pipes) stay untouched. The cleanup
    // fires on both close and unmount, so the pointer is never left captured at the prompt.
    const out = process.stdout;
    if (!mouseOverlayActive || out.isTTY !== true) { return; }
    out.write(MOUSE_ENABLE);
    return () => { out.write(MOUSE_DISABLE); };
  }, [mouseOverlayActive]);
  // Leaving the wizard (finish or exit) prints a one-line recap of what remains, so "setup closed"
  // never silently strands a keyless user in front of a chat that can't answer.
  // W1-11 — the decline STICKS: exiting without completing persists `setup.dismissedAt`, so the next
  // launch never re-opens a declined wizard (explicit /getstarted · --onboarding still do). The recap
  // only promises "won't auto-open again" when the write actually landed.
  // Shared by the Esc/skip recap AND the finish path (finding 27) — both are explicit exits, and
  // W1-11's promise ("never auto-opens again") holds only when this write lands. `completedAt` (a
  // model actually picked) is preserved by the dismissal write, so stamping both is safe.
  const persistOnboardingDecline = (): boolean => {
    if (workspaceRoot === undefined) {
      return false;
    }
    try {
      persistOnboardingDismissal({ workspaceRoot });
      return true;
    } catch {
      // fail-soft: the wizard still closes; only the "won't auto-open again" claim is dropped
      return false;
    }
  };
  const closeOnboardingWithRecap = (): void => {
    setOnboardingNotice(undefined);
    dispatch({ type: "onboarding", show: false });
    const declineSaved = persistOnboardingDecline();
    const closed = declineSaved
      ? "setup closed — won't auto-open again (finish anytime: /getstarted)."
      : "setup closed — /getstarted reopens setup anytime.";
    dispatch({ type: "system", text: `${closed} ${setupRecapModelLine(state.modelOptions, state.status)}` });
  };
  // W3-05 — apply the directory trust choice and close the card. Fail-soft: a failed write still closes the overlay
  // (the user is never trapped); a tampered prior log is surfaced by its quarantine.
  // TUI-B08 (X15) — Esc is "decide later": at launch, reduced for THIS session and nothing saved (it used to record
  // `reduced`, so every later launch dropped AGENTS.md with no word); on `/trust`, no change. A choice with
  // "remember" off applies to this session only. Every outcome is applied at once: the controller rebuilds the
  // instructions from the fresh posture (it used to read it once at startup, so the deciding session kept AGENTS.md).
  // F29 — a remembered decision is ADOPTED: held in hand for this process before the write, so a write that fails
  // still applies the choice just made and the card is never re-asked this session; the failure is said once.
  const decideDirectoryTrust = (choice: TrustPromptChoice): void => {
    const fromCommand = trustCommand !== undefined;
    setTrustCeremonyOpen(false);
    setTrustCommand(undefined);
    if (workspaceRoot === undefined || trustCeremony === undefined) {
      if (!fromCommand) launchTrustGate?.answer();
      return;
    }
    if (!fromCommand) {
      // The decision is applied below before the controller starts and reads the directory (`launchTrustGate`).
      queueMicrotask(() => launchTrustGate?.answer());
    }
    if (choice.kind === "later") {
      if (fromCommand) {
        const trustEnv = env !== undefined ? { env } : {};
        dispatch({ type: "system", text: `No change: this directory stays ${describeDirectoryTrustNow(resolveDirectoryTrust({ workspaceRoot, ...trustEnv }), savedDirectoryTrustDecision({ workspaceRoot, ...trustEnv }))}.` });
        return;
      }
      // A dismissed launch card saves nothing: `reduced` is held for this session only, so the card is not asked again
      // here, and the next launch, which holds nothing, asks again.
      holdDirectoryTrustForSession({ workspaceRoot, decision: "reduced", ...(env !== undefined ? { env } : {}) });
      dispatch({ type: "system", text: DIRECTORY_TRUST_LATER_NOTE });
      controller.applyDirectoryTrust?.();
      return;
    }
    const { decision } = choice;
    if (!choice.remember) {
      holdDirectoryTrustForSession({ workspaceRoot, decision, ...(env !== undefined ? { env } : {}) });
      dispatch({ type: "system", text: directoryTrustSessionNote(decision, savedDirectoryTrustDecision({ workspaceRoot, ...(env !== undefined ? { env } : {}) })) });
      controller.applyDirectoryTrust?.();
      return;
    }
    let sessionId = "tui";
    try {
      sessionId = (controller.dispatchSlash !== undefined ? currentLiveChatSessionRef()?.sessionId : undefined) ?? "tui";
    } catch {
      // the receipt is still worth writing without a live session id
    }
    const adopted = adoptDirectoryTrustDecision({
      workspaceRoot,
      decision,
      sessionId,
      ...(trustCeremony.escalation.gitRoot !== undefined ? { gitRoot: trustCeremony.escalation.gitRoot } : {}),
      ...(env !== undefined ? { env } : {}),
    });
    if (!adopted.recorded) {
      dispatch({ type: "system", text: directoryTrustUnsavedNote(decision, adopted.error) });
      controller.applyDirectoryTrust?.();
      return;
    }
    const base = decision === "trusted" ? DIRECTORY_TRUST_TRUSTED_NOTE : DIRECTORY_TRUST_REDUCED_NOTE;
    dispatch({ type: "system", text: adopted.receipt.quarantinedTo !== undefined
      ? `${base} (a tampered trust log was moved aside to ${adopted.receipt.quarantinedTo})`
      : base });
    controller.applyDirectoryTrust?.();
  };
  // TUI-B08 (X15) — `/trust` opens the card for this directory, saying what applies now; `/trust reset` forgets a saved
  // trust so the next launch asks again (keeps a saved `reduced`, ruling 307), and this session keeps its posture.
  const runTrustCommand = (reset: boolean): void => {
    if (workspaceRoot === undefined) {
      dispatch({ type: "system", text: "/trust needs a local workspace — this session has none." });
      return;
    }
    const trustEnv = env !== undefined ? { env } : {};
    if (reset) {
      const result = forgetDirectoryTrustDecision({ workspaceRoot, ...trustEnv });
      dispatch({ type: "system", text: result.outcome === "forgotten"
        ? `Forgot the saved trust decision for this directory (it was ${result.decision}). This session stays ${result.session}; the next launch here asks again.`
        : result.outcome === "nothing-saved"
          ? "Nothing is saved for this directory, so there is nothing to forget; the next launch here asks."
          : `Not changed: ${result.reason}.` });
      return;
    }
    const gitRoot = resolveGitRoot(workspaceRoot);
    setTrustCommand({
      ceremony: buildTrustCeremony({ workspaceRoot, ...(gitRoot !== undefined ? { gitRoot } : {}) }),
      ...trustCommandCard(resolveDirectoryTrust({ workspaceRoot, ...trustEnv }), savedDirectoryTrustDecision({ workspaceRoot, ...trustEnv }))
    });
    setTrustCeremonyOpen(true);
  };
  const completeOnboardingModel = async (vendor: string): Promise<boolean> => {
    const completed = await completeTuiOnboardingSelection(controller, vendor);
    if (!completed.ok) {
      // Not a failure — the user just doesn't have a connected model yet (e.g. they skipped login).
      // Shown inside the wizard as a transient note, cleared on the next step, never in scrollback.
      setOnboardingNotice(signInFailureText(completed.reason, "No model connected yet — you can /login later."));
      return false;
    }
    return true;
  };
  const switchModelFromPicker = (vendor: string, modelId?: string, requestedName?: string): void => {
    // W1-06 — a successful live switch persists to the project chat config (next launch starts on it);
    // the receipt only claims "(saved …)" when the write actually landed.
    const action = startTuiModelSwitch(controller, vendor, modelId, workspaceRoot !== undefined ? { workspaceRoot } : {}, requestedName);
    if (action.kind === "controller-switch") {
      // A rebind can wait on credentials or the network. It used to show nothing while pending, print
      // nothing on an unsaved success, and float a rejection into the process-level handler (a raw
      // stderr line over the frame). Now: a pending note if it is not instant, a slow note if it
      // stalls, and exactly one outcome line.
      const target = modelId ?? vendor;
      const pendingNote = setTimeout(() => dispatch({ type: "system", text: `switching model → ${target}…` }), MODEL_SWITCH_PENDING_NOTE_MS);
      const slowNote = setTimeout(() => dispatch({
        type: "system",
        text: `the switch to ${target} is still waiting on the provider — ${state.status.model} stays active until it lands.`,
      }), MODEL_SWITCH_SLOW_NOTE_MS);
      void action.result.then((result) => {
        if (!result.ok) {
          // Surface the REAL reason ("… is not configured; log in before switching to it.") — the
          // generic "couldn't complete" alone left the operator guessing why the switch refused.
          dispatch({ type: "system", text: safeTuiError("TUI-PROVIDER-001", "Model switch", result.reason) });
        } else {
          dispatch({ type: "system", text: `✓ model → ${result.model}${result.savedForProject === true ? " (saved for this project)" : ""}` });
        }
      }).catch((error: unknown) => {
        dispatch({ type: "system", text: safeTuiError("TUI-PROVIDER-001", "Model switch", error) });
      }).finally(() => {
        clearTimeout(pendingNote);
        clearTimeout(slowNote);
      });
      return;
    }
    if (action.kind === "backend-slash") {
      dispatch({ type: "localEcho", text: action.line });
      controller.dispatchSlash?.(action.line);
      return;
    }
    if (action.kind === "unavailable") {
      dispatch({ type: "system", text: safeTuiText(action.reason) });
    }
  };
  /**
   * A model picked in `/model` (the picker or the typed form). A provider with no key opens the key field for
   * that provider (FR-03): it used to refuse with "not configured; log in before switching to it", a dead end
   * for every provider the API-key field did not list. Everything else switches as before.
   */
  const pickModelOrAskForKey = (vendor: string, modelId?: string, requestedName?: string): void => {
    if (controller.signInRefusal === undefined && controller.loginApiKey !== undefined && modelPickNeedsApiKey(state.modelOptions.find((o) => o.vendor === vendor))) {
      setApiKeyPick({ vendor, ...(modelId !== undefined ? { modelId } : {}), ...(requestedName !== undefined ? { requestedName } : {}) });
      setApiKeyOverlayOpen(true);
      return;
    }
    if (state.status.autoModel === true) {
      controller.setAutoModel?.(false);
    }
    switchModelFromPicker(vendor, modelId, requestedName);
  };
  /**
   * `/paste` — the clipboard lands in the composer (appended to whatever is there), under the same rules
   * as ⌃V: escape sequences stripped, a big paste collapsed to one "sent in full" token, an image
   * attached as an `@file` mention where this session can attach files. Nothing is sent: the person
   * reads it, edits it, and presses Enter. The reader may be asynchronous; the text lands when it answers.
   */
  const pasteClipboardIntoPrompt = (): void => {
    const land = (content: TuiClipboardContent): void => {
      const draft = composerDraft.editable();
      const lead = draft.length > 0 && !/\s$/.test(draft) ? " " : "";
      if (content.kind === "image") {
        if (remoteIdentity !== undefined) {
          dispatch({ type: "system", text: "/paste — an image is on the clipboard, but this session cannot attach files" });
          return;
        }
        composerDraft.edit(`${draft}${lead}@${JSON.stringify(content.path)} `);
        dispatch({ type: "system", text: "✓ clipboard image attached to the prompt as an @file — ⏎ sends it" });
        return;
      }
      const text = content.kind === "text"
        ? sanitizePastedText(content.text.replace(/\r\n/g, "\n").replace(/\r/g, "\n"))
        : "";
      if (text.length === 0) {
        dispatch({ type: "system", text: "/paste — the clipboard is empty or unreadable here; nothing to paste" });
        return;
      }
      const collapsed = collapsePaste(text, liveInput());
      if (collapsed !== undefined) {
        composerDraft.setPastes([...composerDraft.pastes(), collapsed].slice(-PASTE_LEDGER_MAX));
      }
      composerDraft.edit(`${draft}${lead}${collapsed?.placeholder ?? text}`);
      dispatch({ type: "system", text: `✓ clipboard pasted into the prompt (${text.length} chars) — edit it, then ⏎ to send` });
    };
    let content: ReturnType<TuiClipboardReader>;
    try {
      content = readClipboard();
    } catch {
      content = { kind: "empty" };
    }
    if (content instanceof Promise) {
      void content.then(land, () => land({ kind: "empty" }));
    } else {
      land(content);
    }
  };
  const requestManagedControl = (action: TuiManagedControlAction): boolean => {
    const control = controller.controlManagedTask;
    if (control === undefined) { return false; }
    void liveActivity.handle.track(`managed ${action}`, control(action))
      .then((result) => dispatch({ type: "system", text: safeTuiText(result.note) }))
      .catch(() => dispatch({ type: "system", text: safeTuiError("TUI-MANAGED-001", `Managed ${action}`) }));
    return true;
  };
  // W2-02 / settle lane — what an interrupt does with HELD work. Esc and Ctrl-C both call this right
  // after interrupting, so the two keys can never disagree about the queue:
  //   - queued follow-ups and pending steers come back into the composer as editable text, joined
  //     with the live draft, and leave the queue — "your next message steers from here" is literal;
  //   - nothing held runs automatically after an interrupt (the controller's interrupt frame never
  //     carries `settledTurn`, and the queue is empty by the time any later settle could drain it).
  // Ctrl-C used to skip this: its queued items stayed parked in the ⏳ panel with no drain point and
  // ran only after some LATER turn settled — out of order, behind whatever the user typed next.
  // Deferred a microtask so the Composer's own handling of the same key can't re-set the old draft
  // over the restored text. Controllers without steering (mock/demo) keep the queue as it was.
  const returnHeldWorkToComposer = (onlyIds?: ReadonlySet<number>): void => {
    if (steerController === undefined) { return; }
    const steers = steerController.takePendingSteers();
    const queuedItems = turnQueue.snapshot().items;
    const heldItems = onlyIds === undefined ? queuedItems : queuedItems.filter((item) => onlyIds.has(item.id));
    const queued = heldItems.map((it) => it.input);
    if (onlyIds === undefined) {
      if (queued.length > 0) { turnQueue.clear(); }
    } else {
      for (const item of heldItems) { turnQueue.remove(item.id); }
    }
    // T7 — the draft this composes with is the LIVE one. The key lands straight off the last
    // keystroke, and the flush then WRITES the composer: composing with the painted copy meant the
    // uncommitted tail was not merely left out of the restored text, it was overwritten by it.
    // Losing the draft is the one thing this path exists to prevent.
    const draft = liveInput();
    const restored = composeSteerFlushText({ queued: [draft, ...queued], steers });
    if (restored.length > 0 && restored !== draft) {
      queueMicrotask(() => setInput(restored));
    } if (queued.length > 0) { dispatch({ type: "message", message: { id: `queue-returned-${crypto.randomUUID()}`, role: "system", text: `Returned ${queued.length} queued message${queued.length === 1 ? "" : "s"} to the composer draft.` } }); }
  };
  // Phase R — Escape: tracks the last Esc time so a quick double-Esc (when idle) rewinds the previous
  // message into the composer for editing (Claude-Code-style). The Composer reducer treats Esc as a no-op,
  // so claiming it here causes no double-handling.
  const lastEscRef = useRef(0);
  // ⌥⏎ is ESC then CR on two stdin events. Clearing the draft on the Esc half made Alt+Enter submit.
  const idleEscClearTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const cancelIdleEscClear = (): void => {
    if (idleEscClearTimerRef.current === undefined) {
      return;
    }
    clearTimeout(idleEscClearTimerRef.current);
    idleEscClearTimerRef.current = undefined;
  };
  useEffect(() => () => cancelIdleEscClear(), []);
  // The busy Esc (interrupt + steer flush) is deferred by the same ⌥⏎ window, for two reasons that
  // both used to stop a running turn by accident. (1) ⌥⏎ arrives as ESC then CR on many PTYs; its ESC
  // half interrupted the turn. (2) Ink hands the same Esc to the Composer AND to this handler, in an
  // order neither controls: when the Composer used it (closing a `/` or `@` menu, leaving vim INSERT)
  // this handler still aborted the turn. Waiting one window lets the CR cancel it and lets the
  // Composer's claim (`composerEscAtRef`) land before the decision is made.
  const busyEscTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const busyEscAtRef = useRef(0);
  const cancelBusyEsc = (): void => {
    if (busyEscTimerRef.current === undefined) {
      return;
    }
    clearTimeout(busyEscTimerRef.current);
    busyEscTimerRef.current = undefined;
  };
  useEffect(() => () => cancelBusyEsc(), []);
  // When the Composer last USED an Esc for itself (see `onEscapeConsumed`).
  const composerEscAtRef = useRef(0);
  const composerClaimedEscSince = (escAt: number): boolean =>
    composerEscAtRef.current >= escAt - COMPOSER_ALT_ENTER_MS;
  // When the last Esc that STOPPED a turn arrived. The instinctive gesture is a double-tap; the turn
  // settles between the taps, so the second one used to take the idle branch and wipe the draft —
  // which by then held the queued follow-ups the first tap had just flushed back into the composer.
  const lastBusyEscAtRef = useRef(0);
  // I7 — mirrors the Composer's reverse-history-search state (a ref: read inside useInput without re-registering).
  const searchActiveRef = useRef(false);

  // Audit fix — idle Ctrl-C is a double press: the first arms + hints, only the second (within
  // IDLE_CTRL_C_EXIT_WINDOW_MS) exits. A stray keystroke must never kill the session.
  const lastIdleCtrlCRef = useRef(0);
  // Busy Ctrl-C: the first press interrupts; a second press inside the same window while the
  // CONTROLLER still reports busy exits, so a turn or slash that interrupt() cannot stop is never a
  // trap. `controllerBusyRef` is written synchronously in onStatus — a quick double-tap that lands
  // before React re-renders still sees the busy:false a successful interrupt emitted, and stays put.
  const lastBusyCtrlCRef = useRef(0);
  const controllerBusyRef = useRef(initialStatus.busy === true);
  const [pendingTurnSubmit, setPendingTurnSubmit] = useState(false);
  const busyCtrlCHintTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  // A model submit can synchronously start setup before its first busy status reaches React. Keep
  // the turn-owned state in refs so an Esc coalesced with that submit still interrupts the new turn.
  const pendingTurnSubmitRef = useRef(false);
  const pendingTurnSubmitSeqRef = useRef(0);
  useEffect(() => () => { clearTimeout(busyCtrlCHintTimerRef.current); }, []);

  // Esc on a running turn: interrupt it, and flush held work back into the composer (W2-02).
  const stopTurnAndFlushHeldWork = (queuedAtEsc?: ReadonlySet<number>): void => {
    pendingTurnSubmitRef.current = false;
    setPendingTurnSubmit(false);
    cancelBridgedCommands();
    // Return only the work that was already held when Esc arrived. A follow-up submitted after Esc
    // belongs to the next turn and must stay queued while the interrupted turn is flushed.
    returnHeldWorkToComposer(queuedAtEsc);
    if (!requestManagedControl("cancel")) { controller.interrupt(); }
    lastEscRef.current = 0;
    lastBusyEscAtRef.current = Date.now();
  };

  // Global keys when no overlay owns input: Ctrl-C / Esc interrupt an active turn (Ctrl-C exits when idle);
  // Ctrl-P opens the fuzzy command palette (moved off Ctrl-K, which the composer owns for kill-to-EOL);
  // Ctrl-X quick-switches sessions. These are the ONLY composer-surface keys this global handler claims —
  // the composer's reducer ignores all Ctrl combos it doesn't own, so there's no double-handling.
  useInput((_input, key) => {
    const liveQuestion = liveSlashAnswer()?.question;
    if (slashQuestion !== undefined || liveQuestion !== undefined) {
      if (slashQuestion !== undefined && slashQuestion.id === liveQuestion?.id && (key.escape || (key.ctrl && _input === "c"))) {
        if (tuiSlashQuestionOf(controller)?.cancel(slashQuestion.id) === true) {
          dispatch({ type: "system", text: "cancelled — nothing was written." });
        }
        lastEscRef.current = 0;
      }
      // Keep ordinary composer shortcuts from clearing, queuing or steering the parked draft.
      if (!(fullscreen && (key.pageUp || key.pageDown))) return;
    }
    // I7 — while the composer's reverse-history-search is open it owns the keyboard (incl. Esc and
    // Ctrl-G); this global handler stands down entirely for that key.
    if (searchActiveRef.current) {
      return;
    }
    // Return after a lone Esc is Option/Alt+Enter — Composer inserts a newline. Do not clear the draft,
    // and do not stop the turn.
    if (key.return) {
      cancelIdleEscClear();
      // A Return inside the window is Alt+Enter and cancels the deferred stop. Once the window has
      // elapsed, keep the timer armed: the stop may already be due but queued behind this input.
      if (Date.now() - busyEscAtRef.current < COMPOSER_ALT_ENTER_MS) {
        cancelBusyEsc();
      }
    }
    // W1-03 — alt+↑ pops the MOST RECENT queued item back into the composer for editing (its queue
    // slot is released; submitting queues it again while busy). Deferred a microtask so the composer's
    // plain-↑ history recall (which also sees this keypress) can never overwrite the popped text.
    // With nothing queued the key falls through to the composer's normal ↑ handling.
    if (key.upArrow && key.meta && queuedCount > 0) {
      const popped = turnQueue.popLast();
      if (popped !== undefined) {
        queueMicrotask(() => setInput(popped));
      }
      return;
    }
    // W2-18 — alt+, / alt+. step the reasoning effort down/up one rung. It routes through the same
    // `/effort` path so the operator state, its receipt, and the HUD chip all update live; at a ladder
    // boundary it prints an honest "already at the … effort" notice instead of a silent no-op.
    if (key.meta && (_input === "," || _input === ".")) {
      // Model-aware: step through the levels THIS model takes; a model with none says so.
      const levels = state.status.effortLevels?.filter(isChatNativeEffortLevel);
      if (levels !== undefined && levels.length === 0) {
        dispatch({ type: "system", text: `${state.status.model ?? "this model"} takes no effort setting, so there is no level to step. /effort says more.` });
        return;
      }
      const outcome = stepChatEffort(state.status.effort, _input === "." ? "up" : "down", levels);
      if (outcome.changed && controller.dispatchSlash !== undefined) {
        controller.dispatchSlash(`/effort ${outcome.to}`);
      } else {
        dispatch({ type: "system", text: outcome.feedback });
      }
      return;
    }
    // R3 — full-screen transcript scroll (no native scrollback in the alt-screen). PageUp pages toward older
    // history, PageDown back toward the newest; clamped. (Scrollback mode uses the terminal's own scroll.)
    if (fullscreen && (key.pageUp || key.pageDown)) {
      fsTranscript.page(key.pageUp ? "up" : "down");
      return;
    }
    // W2-03 — Ctrl-T: open the transcript pager (renders the durable session record + full tool output).
    if (key.ctrl && _input === "t") {
      openTranscriptPager();
      return;
    }
    if (key.ctrl && _input === "o") {
      const next = !verboseRef.current;
      setVerbose(next);
      const saveOk = persistPreference({ verbose: next });
      dispatch({
        type: "system",
        text: `details: ${next ? "expanded (full grouped progress & tool output)" : "compact (grouped progress summaries)"}${savedSuffix(saveOk)}`,
      });
      return;
    }
    // CALM-B — Ctrl-A: open the Society Watch drill-in, but ONLY while a society is running. Otherwise
    // the key is inert here and falls through to the composer, which owns ⌃A for line-start.
    if (key.ctrl && _input === "a" && state.societyTree?.rootId !== undefined) {
      setSocietyWatchOpen(true);
      return;
    }
    // Ctrl-D (EOF) on an empty idle composer exits cleanly, matching `--help` ("End with /exit, /quit or EOF.").
    if (key.ctrl && _input === "d" && !state.status.busy) {
      if (liveInput().length === 0) {
        exitSession();
        return;
      }
    }
    if (key.ctrl && _input === "c") {
      if (state.status.busy) {
        lastIdleCtrlCRef.current = 0;
        const now = Date.now();
        if (controllerBusyRef.current && now - lastBusyCtrlCRef.current < IDLE_CTRL_C_EXIT_WINDOW_MS) {
          lastBusyCtrlCRef.current = 0;
          exitSession();
          return;
        }
        lastBusyCtrlCRef.current = now;
        cancelBridgedCommands();
        if (!requestManagedControl("cancel")) { controller.interrupt(); }
        // Settle lane — Ctrl-C holds the queue exactly like Esc (see returnHeldWorkToComposer).
        returnHeldWorkToComposer();
        // An ordinary interrupt settles at once and says nothing more; only a turn still busy a
        // moment later names the way out.
        clearTimeout(busyCtrlCHintTimerRef.current);
        busyCtrlCHintTimerRef.current = setTimeout(() => {
          busyCtrlCHintTimerRef.current = undefined;
          if (controllerBusyRef.current && lastBusyCtrlCRef.current === now) {
            dispatch({ type: "system", text: "still stopping — press Ctrl-C again to exit (or type /exit)." });
          }
        }, 300);
      } else {
        // flow-idle-exit-with-draft — Ctrl-C at a prompt holding a draft clears the LINE, the way every
        // shell and agent CLI does, and says how to get it back. It used to leave the draft, arm the
        // exit ("press Ctrl-C again to exit"), and let the reflexive second press quit and drop it.
        // Clearing arms nothing (the guard forgets this press too), so exiting from a draft takes an
        // explicit Ctrl-C on the now-empty prompt, and the hint that comes with it.
        const draft = liveInput();
        if (draft.length > 0) {
          lastIdleCtrlCRef.current = 0;
          inputGuard.disarmCtrlCExit();
          // Undoable too: the Composer records the replaced draft, so ⌃Z brings it back.
          clearComposerDraft();
          setMessageDraft(undefined);
          dispatch({ type: "system", text: "draft cleared — ↑ or ⌃Z brings it back (Ctrl-C on an empty prompt exits)" });
          return;
        }
        const now = Date.now();
        if (now - lastIdleCtrlCRef.current < IDLE_CTRL_C_EXIT_WINDOW_MS) {
          lastIdleCtrlCRef.current = 0;
          exitSession();
        } else {
          lastIdleCtrlCRef.current = now;
          dispatch({ type: "system", text: "press Ctrl-C again to exit (or type /exit)." });
        }
      }
      return;
    }
    // Esc — the universal "stop / undo" key. Busy: interrupt the turn (parity with Ctrl-C, the most felt
    // use). Idle with a draft: clear the composer. Idle + empty: a quick double-Esc rewinds the last
    // submitted message back into the composer for editing (single Esc primes the rewind).
    if (key.escape) {
      cancelIdleEscClear();
      if (state.status.busy || pendingTurnSubmitRef.current || controllerBusyRef.current) {
        lastEscRef.current = 0;
        const escAt = Date.now();
        const queuedAtEsc = new Set(turnQueue.snapshot().items.map((item) => item.id));
        busyEscAtRef.current = escAt;
        cancelBusyEsc();
        busyEscTimerRef.current = setTimeout(() => {
          busyEscTimerRef.current = undefined;
          // The Composer closed a menu / left vim INSERT with this Esc, or the turn settled on its
          // own inside the window (stopping it now would only fake an "interrupted" and pull the
          // queue back out from under the drain).
          if (composerClaimedEscSince(escAt) || (!busyRef.current && !controllerBusyRef.current && !pendingTurnSubmitRef.current)) {
            return;
          }
          pendingTurnSubmitRef.current = false;
          stopTurnAndFlushHeldWork(queuedAtEsc);
        }, COMPOSER_ALT_ENTER_MS);
        return;
      }
      // K2 — with vim mode on, idle Esc belongs to the composer (INSERT → NORMAL); never clear/rewind.
      if (!vimEnabled && pendingLogin.view !== undefined && liveInput().length === 0) { lastEscRef.current = 0; const escAt = Date.now(); idleEscClearTimerRef.current = setTimeout(() => { idleEscClearTimerRef.current = undefined; if (!composerClaimedEscSince(escAt)) pendingLogin.cancel(); }, COMPOSER_ALT_ENTER_MS); return; } if (vimEnabled) { // a waiting browser login: Esc stops it (deferred like the draft clear, so ⌥⏎ or a menu's Esc never does)
        lastEscRef.current = 0;
        return;
      }
      // The second tap of a double-tap STOP. The first tap interrupted the turn and may have flushed
      // queued follow-ups into the composer; this one must not destroy them. And an Esc the Composer
      // already used (it closed a menu and took back its lone `/`) must not prime the history rewind.
      if (Date.now() - lastBusyEscAtRef.current < ESC_STOP_DOUBLE_TAP_MS || composerClaimedEscSince(Date.now())) {
        lastEscRef.current = 0;
        return;
      }
      // T7 — the LIVE draft decides. Reading the painted copy here made Esc-straight-after-typing
      // fall through to the rewind branch below, which arms a double-Esc that pastes an old message
      // over text the user is still looking at — and mis-reads a half-typed `/command` as a plain
      // draft, so the very guard on the next line was evaluated against the wrong string.
      const draft = liveInput();
      if (draft.length > 0) {
        // An open slash / argument / mention panel owns this Esc — it closes, the text stays — and the
        // Composer says so through `onEscapeConsumed`, which the deferred clear below checks. That claim
        // is the ONLY exemption. It used to be guessed from the text: every `/…` draft (and every
        // `@word` tail) counted as "menu likely open", so once the menu had closed, the next Esc did
        // nothing and a slash draft could only be cleared with ⌃U or Backspace (flow-slash-discovery).
        cancelIdleEscClear();
        const escAt = Date.now();
        idleEscClearTimerRef.current = setTimeout(() => {
          idleEscClearTimerRef.current = undefined;
          if (composerClaimedEscSince(escAt)) {
            return; // the Composer used this Esc (closed its panel) — the draft stays
          }
          // Undoable: the Composer records the replaced draft, so ⌃Z brings it back.
          clearComposerDraft();
          setMessageDraft(undefined);
          lastEscRef.current = 0;
        }, COMPOSER_ALT_ENTER_MS);
        return;
      }
      const now = Date.now();
      const currentHistory = historyRef.current;
      if (now - lastEscRef.current < 600 && currentHistory.length > 0) {
        const rewound = currentHistory[currentHistory.length - 1] ?? "";
        restoreRecalledPastes(rewound);
        setInput(rewound);
        lastEscRef.current = 0;
      } else {
        lastEscRef.current = now;
      }
      return;
    }
    // K1 — the palette / editor chords come from the ACTIVE keymap (rebindable via /keymap).
    const paletteBinding = resolvedKeymap.get("palette");
    if (paletteBinding !== undefined && bindingMatches(paletteBinding, _input, key)) {
      dispatch({ type: "showCommandPalette", show: true });
      return;
    }
    // I3 — edit the draft in $EDITOR (idle only — suspending the TUI mid-turn would hide live output).
    const editorBinding = resolvedKeymap.get("editor");
    if (editorBinding !== undefined && bindingMatches(editorBinding, _input, key)) {
      if (state.status.busy) {
        // Suspending the TUI mid-turn would hide live output — but say so instead of ignoring the key.
        dispatch({ type: "system", text: "the editor opens once this turn finishes — Esc stops the turn now." });
        return;
      }
      void editDraftInEditor();
      return;
    }
    // Kimi/Codex-style explicit immediate injection. Normal Enter while busy queues; Ctrl+S is the
    // unambiguous "steer now" action. With an empty composer it promotes the newest pinned queue item.
    if (key.ctrl && _input === "s" && state.status.busy && steerController !== undefined) {
      // OMEGA-QA-003 — EVERY path out of this handler now writes something to the transcript. It used
      // to dispatch only `if (ack.registered)`, so a Ctrl-S pressed while a shell or slash command
      // held the HUD (busy, but no model turn to steer) silently dropped the user's text while the
      // footer was promising `⌃S steer now`. The disposition is the shared policy the footer reads.
      const draft = liveInput();
      const queued = draft.trim().length === 0 ? turnQueue.popLast() : undefined;
      const display = draft.trim().length > 0 ? draft : queued;
      if (display === undefined || display.trim().length === 0) {
        dispatch({ type: "system", text: formatSteerEmptyNotice() });
        return;
      }
      const payload = draft.trim().length > 0
        ? expandPastePlaceholders(draft, composerDraft.pastes()).text
        : display;
      const disposition = resolveSteerDisposition({
        busy: state.status.busy,
        modelTurnSteerable: steerController.canSteerNow?.() ?? true,
      });
      if (disposition === "steer") {
        const ack = steerController.steer(payload, display);
        if (ack.registered) {
          dispatch({ type: "system", text: ack.receipt });
          composerDraft.setPastes([]);
          queueMicrotask(composerDraft.clear);
          return;
        }
        // The controller declined after all (the turn settled between the read and the call). Fall
        // through to the queue path rather than exiting silently, which is the defect itself.
      }
      // Not steerable: keep the text as the next turn instead of dropping it, and say so.
      dispatch({ type: "localEcho", text: display });
      const added = turnQueue.add(payload, display, { echoOnDrain: false });
      dispatch({ type: "system", text: added.accepted
        ? formatSteerQueuedInsteadReceipt(liveStreamStore.getSnapshot().statusLabel ?? state.status.statusLabel)
        : formatTuiTurnQueueAddRefusal(added) });
      composerDraft.setPastes([]);
      queueMicrotask(composerDraft.clear);
      return;
    }
    // Phase W — Shift+Tab cycles the permission posture (default→auto-edit→plan) in-place; the HUD tag updates
    // and a one-line confirmation lands in the transcript. (full-access is reachable only via `/mode full-access`.)
    if (key.tab && key.shift) {
      if (controller.hasStartupFailure?.()) {
        dispatch({ type: "system", text: offlineSlashRefusal("/mode") ?? "permission mode requires an active session." });
        return;
      }
      const next = controller.cyclePermissionMode?.();
      if (next !== undefined) {
        dispatch({ type: "system", text: `permission mode → ${describePermissionMode(next)}` });
      }
      return;
    }
    const sessionsBinding = resolvedKeymap.get("sessions");
    if (sessionsBinding !== undefined && bindingMatches(sessionsBinding, _input, key)) {
      openSessionPicker(); // SE2: quick-switch to a saved session
    }
  }, { isActive: !overlayActive });

  // W2-05 — `k` acts on the SELECTED row ONLY (never falls through to the global interrupt):
  // scheduled → cancel it; background task → cancel THAT task (R23); a governed shell child →
  // kill THAT process tree (SIGTERM→SIGKILL, receipted); mcp/society rows explain their real control.
  const killSelectedProcess = (proc: RunningProcess | undefined): void => {
    if (proc === undefined) { return; }
    if (proc.kind === "scheduled" && controller.cancelScheduledTask !== undefined) {
      controller.cancelScheduledTask(proc.id);
      dispatch({ type: "system", text: `cancelled scheduled ${proc.id}.` });
    } else if (proc.kind === "background-task" && controller.cancelBackgroundTask !== undefined) {
      controller.cancelBackgroundTask(proc.id);
      dispatch({ type: "system", text: `cancelled background task ${proc.id}.` });
    } else if (proc.kind === "shell" && controller.killProcess !== undefined) {
      void liveActivity.handle.track("stopping a process", controller.killProcess(proc.id))
        .then((res) => {
          dispatch({ type: "system", text: safeTuiText(res.note) });
          refreshProcesses();
        })
        .catch(() => {
          dispatch({ type: "system", text: safeTuiError("TUI-PROCESS-001", "Process cancellation") });
        });
    } else if (proc.kind === "mcp") {
      dispatch({ type: "system", text: `MCP servers aren't killed here — /mcp disable ${proc.label} unloads its tools.` });
    } else if (proc.kind === "society") {
      dispatch({ type: "system", text: "the society runs inside the active turn — esc interrupts it." });
    }
    refreshProcesses();
  };
  // f0000 — `k` acts on the row the user PICKED, by id. The row must still be on screen AND still be in
  // the live list: one that finished (or turned into a different row) since stops nothing and says so.
  const cancelProcessRow = (id: string | undefined): void => {
    if (processesRef.current.length === 0) { return; }
    if (id === undefined) {
      dispatch({ type: "system", text: "no row selected — ↑/↓ picks one; nothing was stopped." });
      return;
    }
    const onScreen = processesRef.current.find((p) => p.id === id);
    const live = onScreen === undefined
      ? undefined
      : controller.listProcesses === undefined ? onScreen : refreshProcesses().find((p) => p.id === id);
    if (live === undefined) {
      dispatch({ type: "system", text: "that row is no longer listed — it finished or changed; nothing was stopped." });
      return;
    }
    killSelectedProcess(live);
  };

  // Process-manager overlay (Phase U) input: Esc/Ctrl-C close; bare `k`/`c` cancel the SELECTED row
  // (W2-05). The keys are owned by the mounted ProcessPanel (`processPanelKeyAction`), so they follow
  // what is actually on screen.
  const handleProcessPanelKey = (action: Exclude<ProcessPanelKeyAction, { readonly kind: "noop" }>): void => {
    if (action.kind === "close") {
      setProcessPanelOpen(false);
    } else if (action.kind === "move") {
      const rows = processesRef.current;
      if (rows.length === 0) { return; }
      const at = rows.findIndex((p) => p.id === processSelIdRef.current);
      // From a vanished (or no) selection, ↓ lands on the first row and ↑ on the last — on screen before any `k`.
      const next = at === -1
        ? (action.delta > 0 ? 0 : rows.length - 1)
        : Math.min(rows.length - 1, Math.max(0, at + action.delta));
      selectProcessRow(rows[next]?.id);
    } else {
      cancelProcessRow(processSelIdRef.current);
    }
  };

  const captureOverlayDraft = composerDraft.capture;
  const submitWizardCommand = (line: string): void => {
    if (liveSlashAnswer() !== undefined) return;
    composerDraft.stageCommand(line);
    submit(line);
  };

  const submitSlashAnswer = (id: number, text: string): void => {
    // An empty answer selects the wizard's default. Pass the raw text, addressed to the editor
    // that submitted it: late submissions cannot answer a successor or turn into chat messages.
    if (tuiSlashQuestionOf(controller)?.answer(text, id) === true) {
      fsTranscript.toLatest();
      dispatch({ type: "localEcho", text: text.trim() || "(default)" });
    }
  };

  const submit = (text: string, options: ComposerSubmitOptions = {}): void => {
    // The channel listener updates synchronously; an old composer callback can outlive its paint.
    if (liveSlashAnswer() !== undefined) return;
    // Restore the held part before any command (including synchronous /paste and exit) runs.
    const submittedDraft = composerDraft.take(text);
    const line = submittedDraft.trim();
    if (messageDraft === undefined) {
      unknownSlashRestoreConsumedRef.current = false;
    }
    setMessageDraft(undefined);
    fsTranscript.toLatest(); // a new turn jumps the full-screen transcript back to the bottom (newest)
    if (line === "/attach" || line.startsWith("/attach ")) {
      dispatch({ type: "localEcho", text: line });
      const setAttachments = controller.setManagedAttachments;
      if (setAttachments === undefined) {
        dispatch({ type: "system", text: "managed attachments are unavailable in this session." });
        return;
      }
      const current = state.status.managed?.pendingAttachments ?? [];
      const [verb, ...ids] = line.split(/\s+/).slice(1);
      if (verb === undefined) {
        dispatch({ type: "system", text: current.length === 0 ? "no managed attachments staged." : `managed attachments staged: ${current.map((item) => item.itemId).join(" · ")}` });
        return;
      }
      const remove = new Set(ids);
      const next = verb === "clear"
        ? []
        : verb === "remove"
          ? current.filter((item) => !remove.has(item.itemId))
          : [...current, ...line.split(/\s+/).slice(1).map((itemId) => ({ itemId }))];
      const applied = setAttachments(next);
      dispatch({ type: "system", text: applied.length === 0 ? "managed attachments cleared." : `managed attachments staged: ${applied.map((item) => item.itemId).join(" · ")}` });
      return;
    }
    if ((line === "/pause" || line === "/resume") && controller.controlManagedTask !== undefined) {
      dispatch({ type: "localEcho", text: line });
      requestManagedControl(line === "/pause" ? "pause" : "resume");
      return;
    }
    // W2-06 — a probed `/mcp add` left a "bridge now? [Y/n/select]" offer: consume ONLY its answers
    // (Enter/y = bridge live via the existing reconnect, n = keep for the next start, select = list
    // the probed tools first); any other input dismisses the offer and routes normally below.
    if (modelRegistrySlash.answer(line)) return; if (pendingMcpBridgeRef.current !== undefined) {
      const offer = pendingMcpBridgeRef.current;
      const answer = mcpBridgeOfferAnswer(line);
      if (answer === "bridge") {
        pendingMcpBridgeRef.current = undefined;
        dispatch({ type: "localEcho", text: line.length === 0 ? "y" : line });
        if (controller.reconnectMcp === undefined) {
          dispatch({ type: "system", text: `bridging isn't available yet (still starting up) — /mcp reconnect ${offer.name} once ready.` });
          return;
        }
        dispatch({ type: "system", text: `bridging "${offer.name}"…` });
        void liveActivity.handle.track(`connecting MCP ${safeTuiText(offer.name)}`, controller.reconnectMcp(offer.name))
          .then((res) => { dispatch({ type: "system", text: safeTuiText(res.note) }); })
          .catch(() => { dispatch({ type: "system", text: safeTuiError("TUI-MCP-002", "MCP bridge") }); });
        return;
      }
      if (answer === "skip") {
        pendingMcpBridgeRef.current = undefined;
        dispatch({ type: "localEcho", text: line });
        dispatch({ type: "system", text: `kept unbridged — "${offer.name}" loads at the next start, or /mcp reconnect ${offer.name} bridges it anytime.` });
        return;
      }
      if (answer === "select") {
        // The offer stays pending: the list re-asks with [Y/n] (per-tool toggles are a later packet).
        dispatch({ type: "localEcho", text: line });
        dispatch({ type: "system", text: formatMcpBridgeOfferToolList(offer) });
        return;
      }
      pendingMcpBridgeRef.current = undefined;
      dispatch({ type: "system", text: `(bridge offer dismissed — /mcp reconnect ${offer.name} bridges "${offer.name}" later)` });
    }
    if (line.length === 0) {
      return;
    }
    // W1-13 — swap the composer's atomic paste tokens back to their real payloads: what RUNS and
    // what the durable history REMEMBERS is the full paste (so the token's "sent in full" is true and
    // recall works across sessions); the transcript echo and this session's ↑ keep the short token so
    // a 300-line paste never floods the scrollback or the composer. Ledger lifetime = the draft's:
    // submit empties the composer, so the entries are done whether or not their tokens survived
    // editing (a line remembered in token form keeps its own copy for recall).
    const full = rememberInputLine(line);
    composerDraft.retainCurrentPastes();
    // A model turn for `text` (echo) carrying `payload`. Enter while busy always queues. Immediate
    // course correction is explicit via Ctrl+S or `/steer`, so a side question can never silently
    // replace the active objective.
    const sendAsMessage = (echo: string, payload: string): void => {
      if (state.status.busy) {
        const queued = turnQueue.add(payload, echo);
        if (!queued.accepted) {
          dispatch({ type: "system", text: formatTuiTurnQueueAddRefusal(queued) });
        }
        return;
      }
      // Paint the composer as busy in the same batch as the local echo. Otherwise the deferred
      // submit briefly renders the idle prompt, and PTY drivers that wait for that prompt can send
      // the next command while this turn is only queued on the event loop.
      const submitSeq = ++pendingTurnSubmitSeqRef.current;
      pendingTurnSubmitRef.current = true;
      setPendingTurnSubmit(true);
      dispatch({ type: "localEcho", text: echo });
      // Ink holds a trailing ESC for one turn of the event loop so it can join an Alt chord. A
      // synchronous provider submit can keep that flush from running, causing the next letter to
      // arrive as Alt+letter and disappear. Let Ink flush its pending escape before starting work;
      // the pending ref keeps Esc in this submit-to-busy window an interrupt rather than an idle edit.
      deferControllerSubmitUntilInkFlush(() => {
        try {
          controller.submit(payload);
        } catch (error) {
          dispatch({ type: "system", text: safeTuiError("TUI-TURN-001", "Starting the turn", error) });
        } finally {
          // The optimistic busy paint must never outlive the submit call. A started turn has already
          // reported busy (onStatus cleared this); a refused or held submit ("Not sent — no working
          // backend", "still starting up", managed daemon unavailable) reports only a message, and
          // a chained controller reports busy one microtask later. Either way, end it here.
          queueMicrotask(() => {
            if (pendingTurnSubmitSeqRef.current === submitSeq && pendingTurnSubmitRef.current) {
              pendingTurnSubmitRef.current = false;
              setPendingTurnSubmit(false);
            }
          });
        }
      });
    };
    // F2 — the user accepted "send this as a message" on a line the registry did not know: it is a
    // sentence, so it bypasses every slash route below.
    if (options.asMessage === true) {
      sendAsMessage(line, full);
      return;
    }
    // `!cmd` quick-shell (Gemini CLI / Claude Code parity): run through the governed sandbox.
    if (line.startsWith("!") && line.length > 1) {
      const cmd = full.slice(1).trim();
      dispatch({ type: "localEcho", text: line });
      if (controller.runShell !== undefined) {
        controller.runShell(cmd);
      } else {
        dispatch({ type: "system", text: "shell unavailable (still starting up)" });
      }
      return;
    }
    // W2-03 — TUI-native `/copy [n]` + `/raw`, intercepted BEFORE the router: the backend `/copy`
    // emits its OSC-52 through the transcript io (sanitized dead in the TUI); this path writes the
    // REAL terminal + an OS clipboard bridge, numbers entries the way the Ctrl-T pager does, and
    // copies the exact raw source from the durable record.
    // flow-mz-context-pin — bare `/paste` does what its summary says: the clipboard goes into the NEXT
    // PROMPT, to edit and send. The backend twin can only print, so it dumped the clipboard into the
    // transcript (and the session record) and left the composer empty. `/paste --json` keeps the
    // backend receipt.
    if (line.trim() === "/paste") {
      dispatch({ type: "localEcho", text: line });
      pasteClipboardIntoPrompt();
      return;
    }
    if (/^\/links(?:\s|$)/u.test(line)) {
      dispatch({ type: "localEcho", text: line });
      const reply = [...state.messages].reverse().find((message) => message.role === "assistant");
      const links = answerLinks(reply?.text ?? "", workspaceRoot);
      const copy = /^\/links copy (\d+)$/u.exec(line);
      if (copy) {
        const target = links[Number(copy[1]) - 1];
        if (!target) dispatch({ type: "system", text: "No such link. Use /links to list targets." });
        else {
          const delivery = deliverCopy(target.label);
          const result = delivery === "clipboard" ? "Copied" : delivery === "osc52" ? "Sent to terminal clipboard" : "Copy manually";
          dispatch({ type: "system", text: `${result}: ${target.label}` });
        }
      } else if (line !== "/links" || !links.length) {
        dispatch({ type: "system", text: links.length ? "Use /links or /links copy N." : "No web links or workspace files in the last answer." });
      } else {
        dispatch({ type: "message", message: { id: `links-${state.messages.length}`, role: "system",
          text: links.map(({ label }, i) => `${i + 1}. ${label}`).join("\n"), answerLinks: links } });
      }
      return;
    }
    const pagerCommand = parsePagerCommand(line);
    if (pagerCommand !== undefined) {
      dispatch({ type: "localEcho", text: line });
      if (pagerCommand.kind === "raw") {
        if (pagerCommand.mode === "status") {
          dispatch({ type: "system", text: pagerCommand.json === true ? rawModeJson(rawMode, false) : rawModeStatusLine(rawMode) });
          return;
        }
        const next = pagerCommand.mode === "toggle" ? !rawMode : pagerCommand.mode === "on";
        setRawSourceMode(next);
        dispatch({ type: "system", text: pagerCommand.json === true ? rawModeJson(next, next !== rawMode) : rawModeReceipt(next) });
        return;
      }
      if (pagerCommand.kind === "raw-invalid") {
        dispatch({ type: "system", text: safeTuiText(`/raw doesn't understand "${pagerCommand.args.slice(0, 40)}" — usage: /raw [on|off|status] [--json]. Nothing was changed.`) });
        return;
      }
      if (pagerCommand.kind === "copy-invalid") {
        dispatch({ type: "system", text: safeTuiText(`usage: /copy [n] [--json] — n is a transcript entry number (Ctrl-T shows them); bare /copy takes the latest reply; /copy code [n] copies one code block of it. got: ${pagerCommand.args.slice(0, 40)}`) });
        return;
      }
      if (pagerCommand.kind === "copy-code") {
        const codeOrdinal = pagerCommand.ordinal;
        const codeJson = pagerCommand.json === true;
        void resolveTranscriptSource().then((src) => {
          const target = resolveCodeBlockCopyTarget(src.entries, codeOrdinal);
          if (target.kind !== "copy") {
            const text = codeJson
              ? codeBlockReceiptJson(target, undefined, codeOrdinal)
              : target.kind === "choose" ? codeBlockChoiceText(target.blocks, safeTuiText) : target.reason;
            dispatch({ type: "system", text: safeTuiText(text) });
            return;
          }
          const delivery = deliverCopy(target.block.code);
          dispatch({ type: "system", text: codeJson
            ? codeBlockReceiptJson(target, delivery, codeOrdinal)
            : safeTuiText(codeBlockReceiptLine(target.block, target.total, delivery)) });
        });
        return;
      }
      const ordinal = pagerCommand.ordinal;
      const json = pagerCommand.json === true;
      void resolveTranscriptSource().then((src) => {
        const target = resolveCopyTarget(src.entries, ordinal);
        if (!target.ok) {
          dispatch({ type: "system", text: json ? copyReceiptJson(target, undefined, ordinal) : safeTuiText(target.reason) });
          return;
        }
        const delivery = deliverCopy(target.entry.rawText);
        dispatch({ type: "system", text: json ? copyReceiptJson(target, delivery, ordinal) : copyReceiptLine(target.entry, delivery) });
      });
      return;
    }
    // A remote controller is the sole backend truth source. Presentation-only commands stay in this
    // App; every backend/stateful slash is delegated before local handlers can inspect local state.
    if (remoteIdentity !== undefined && shouldDispatchSlashToRemoteController(line)) {
      dispatch({ type: "localEcho", text: line });
      // This shortcut runs BEFORE the local router, so the session-mutation rule is applied here too:
      // a remote `/new`, `/rewind`, `/delete confirm`, `/compact` or `/fork` never runs under live work.
      // (The settle-time transcript reload stays local-only: the server owns a remote session's record.)
      const mutation = sessionMutationCommandOf(line);
      if (mutation !== undefined && refuseSessionMutationWhileBusy(mutation)) { return; }
      runBackendSlash(full);
      return;
    }
    // W2-02 — `/steer <text>` (steer the active turn) + `/steer <role>: …` / `/talk <role>: …`
    // (steer that society member), intercepted BEFORE the router so the steer folds into the RUNNING
    // turn at its next tool boundary rather than queuing a fresh turn. A bare `/talk <role>` (no
    // colon) is NOT a steer — it falls through to the addressee handler below. Idle ⇒ nothing to
    // steer, so it is sent as a normal message.
    const steerCmd = parseSteerCommand(line);
    if (steerCmd !== undefined) {
      dispatch({ type: "localEcho", text: line });
      const ack = steerController !== undefined
        ? (steerCmd.target.kind === "society"
            ? steerController.steerMember(steerCmd.target.role, steerCmd.text, steerCmd.text)
            : steerController.steer(steerCmd.text, steerCmd.text))
        : undefined;
      if (ack?.registered === true) {
        dispatch({ type: "system", text: ack.receipt });
        return;
      }
      // OMEGA-QA-003 — `/steer` is the keyboard-independent path to the same policy, so it must reach
      // the same three outcomes. Not registered + busy means work is running that cannot absorb a
      // steer: queue it (submitting here would start a SECOND turn beside that work). Not registered
      // + idle is an ordinary message, which is what the idle notice has always said.
      if (resolveSteerDisposition({ busy: state.status.busy, modelTurnSteerable: false }) === "queue") {
        const queued = turnQueue.add(steerCmd.text, steerCmd.text, { echoOnDrain: false });
        dispatch({ type: "system", text: queued.accepted
          ? formatSteerQueuedInsteadReceipt(liveStreamStore.getSnapshot().statusLabel ?? state.status.statusLabel)
          : formatTuiTurnQueueAddRefusal(queued) });
        return;
      }
      dispatch({ type: "system", text: formatSteerIdleNotice() });
      controller.submit(steerCmd.text);
      return;
    }
    // TUI-native slash commands drive React state directly; backend slash commands go through the real
    // registry bridge; everything else is a task for the model. Routing is a pure tested function.
    routeChatSubmit(line, {
      help: () => { dispatch({ type: "localEcho", text: line }); dispatch({ type: "system", text: renderTuiHelp(commandEntries) }); },
      trust: (reset) => { dispatch({ type: "localEcho", text: line }); runTrustCommand(reset); },
      modelPicker: (query) => {
        if (isModelListRefreshQuery(query)) { dispatch({ type: "localEcho", text: line }); void runModelListRefresh(dispatch, () => controller.refreshModelOptions?.()); return; } // `/model refresh`, `/models refresh`
        const autoArg = parseAutoModelArgument(query);
        if (autoArg !== undefined) {
          dispatch({ type: "localEcho", text: line });
          if (controller.setAutoModel === undefined) {
            dispatch({ type: "system", text: "auto model mode is not supported on this controller." });
            return;
          }
          if (autoArg.action === "status") {
            const on = state.status.autoModel === true;
            dispatch({ type: "system", text: `auto model mode is ${on ? "ON" : "OFF"} (current: ${state.status.model}).` });
            return;
          }
          const nextOn = autoArg.action === "on";
          controller.setAutoModel(nextOn);
          return;
        }
        const activeGw = loadGatewayAuth(env) ?? gatewayAuth;
        const wantsGatewayPicker =
          activeGw !== undefined &&
          (query === undefined || query.trim() === "" || query.trim().toLowerCase() === "gateway");
        if (wantsGatewayPicker && activeGw !== undefined) {
          dispatch({ type: "localEcho", text: line });
          setGatewayModelPicker({ models: [], loading: true, ...(query && query.toLowerCase() !== "gateway" ? { initialQuery: query } : {}) });
          void loadGatewayClient().then((gw) => gw.fetchGatewayModels({ gatewayUrl: activeGw.gatewayUrl, accessToken: activeGw.accessToken }))
            .then((models) => {
              setGatewayModelPicker((prev) => (prev !== undefined ? { ...prev, models, loading: false } : undefined));
            })
            .catch(() => {
              setGatewayModelPicker(undefined);
              controller.refreshModelOptions?.();
              dispatch({ type: "showModelPicker", show: true });
            });
          return;
        }
        // `/model <vendor>`, `/model <vendor> <id>`, `/model <known-id>` and a shorthand of the active vendor
        // switch; anything else opens the picker with a note saying why (model-query.ts). A typed id used to reopen
        // the picker every time, so the picker's own "type a custom model id" row was a loop.
        const target = resolveTypedModelTarget(query, state.modelOptions, undefined, state.status.vendor);
        if (target.kind === "switch") {
          dispatch({ type: "localEcho", text: line });
          pickModelOrAskForKey(target.vendor, target.modelId, typedModelName(query, target.modelId));
          return;
        }
        if (target.note !== undefined) {
          dispatch({ type: "localEcho", text: line });
          dispatch({ type: "system", text: target.note });
        }
        if (state.status.busy) {
          // The controller refuses a switch mid-turn; say so BEFORE two picker levels of navigation.
          dispatch({ type: "system", text: "a turn is running — interrupt it (Esc) or let it finish before switching models." });
        }
        // TUI-B06 (FR-02): a local model server that is running shows as ready, with its installed models.
        controller.refreshModelOptions?.();
        dispatch({ type: "showModelPicker", show: true });
      },
      features: (argv) => {
        dispatch({ type: "localEcho", text: line });
        const res = runFeaturesCommand(argv, {
          ...(env !== undefined ? { env } : {}),
          ...(workspaceRoot !== undefined ? { workspaceRoot } : {}),
        });
        if (res.ok && res.changedKey !== undefined) {
          switch (res.changedKey) {
            case "vim":
              if (typeof res.value === "boolean") setVimEnabled(res.value);
              break;
            case "verbose":
              if (typeof res.value === "boolean") setVerbose(res.value);
              break;
            case "motion":
              if (typeof res.value === "string" && MOTION_LEVELS.includes(res.value as MotionLevel)) {
                setMotionLevel(res.value as MotionLevel);
              }
              break;
            case "progress-grouping":
              if (typeof res.value === "boolean") setProgressGrouping(res.value);
              break;
            case "tips":
              if (typeof res.value === "boolean") setTipsEnabled(res.value);
              break;
            case "plain":
              if (typeof res.value === "boolean") {
                const nextTheme = res.value ? "plain" : (preferencesRef.current?.theme ?? "omega");
                setTheme(resolveTuiTheme(nextTheme));
                setThemeName(nextTheme);
              }
              break;
            case "permissions":
              if (typeof res.value === "string" && !state.status.busy) {
                runBackendSlash(`/mode ${res.value}`);
              }
              break;
            case "thinking":
              if (typeof res.value === "string" && !state.status.busy) {
                const effort = res.value === "off" ? "low" : res.value;
                runBackendSlash(`/effort ${effort}`);
              }
              break;
            case "statusline":
              if (typeof res.value === "boolean") {
                runBackendSlash(`/statusline ${res.value ? "on" : "off"}`);
              }
              break;
            case "society-auto":
              if (typeof res.value === "boolean") {
                setSocietyAuto(res.value);
                if (res.value) setSocietyMode(false);
                controller.setSocietyAuto?.(res.value);
              }
              break;
          }
        }
        dispatch({ type: "system", text: res.output.trimEnd() });
      },
      onboarding: () => {
        controller.refreshModelOptions?.();
        dispatch({ type: "onboarding", show: true });
      },
      clear: (command?: "/cls") => {
        // View-only: it touches no model history, so while the session is only STARTING (nothing is
        // streaming yet) it clears as it always did; beside live work it would drop the live stream.
        // `/cls` is this same clear (f0004/f0021), so its refusal quotes `/cls`.
        if (state.status.statusLabel !== STARTUP_STATUS_LABEL && refuseSessionMutationWhileBusy(command ?? "/clear")) { return; }
        cancelBridgedCommands();
        pendingTranscriptReloadRef.current = undefined;
        clearScreen();
        liveStreamStore.clearAll();
        dispatch({ type: "clear" }); controller.noteViewCleared?.(); // the terminal title's heading starts over
        setTodoModel(undefined);
        setTranscriptKey((k) => k + 1);
        // A wipe with no receipt reads as "the session is gone" — say what happened on the first
        // line of the cleared screen, like /new's receipt does. OMEGA-QA-045: the wording lives in
        // `transcript-deletion-copy.ts` with the privacy screen's, so the screen can never again
        // name this command as the way to delete stored history.
        dispatch({ type: "system", text: clearViewOnlyReceipt() });
      },
      newSession: (command?: string) => {
        // `/new` = a FRESH conversation, not just a wiped screen: reset the live backend session
        // (history, undo stacks, cost, turn count — the same registry path line-mode `/new` uses,
        // see chat/new-chat-surface.ts) AND clear the local transcript. The backend receipt ("New
        // chat context started…") lands as the fresh transcript's first line. Without a backend
        // bridge (mock/demo), fall back to the local clear so `/new` still works.
        // Never beside live work: the running turn's stream would keep painting into the fresh screen
        // and its settle would push into the reset history (and /continue would lose its input).
        if (refuseSessionMutationWhileBusy(command ?? "/new")) { return; } // `/clear context` refuses in its own words
        cancelBridgedCommands();
        pendingTranscriptReloadRef.current = undefined;
        // Continue-after-cancel belongs to the cancelled session, not this new one.
        controller.clearInterruptedTurn?.();
        clearScreen();
        liveStreamStore.clearAll();
        dispatch({ type: "clear" });
        setTodoModel(undefined); // W2-04 — a fresh conversation has no inherited plan
        setTranscriptKey((k) => k + 1);
        if (controller.dispatchSlash !== undefined) {
          controller.dispatchSlash("/new");
        } else {
          dispatch({ type: "system", text: "new chat started — transcript cleared (memory stays)." });
        }
      },
      exit: exitSession,
      interrupt: () => {
        dispatch({ type: "localEcho", text: line });
        const action = line === "/cancel" ? "cancel" : "stop";
        cancelBridgedCommands();
        if (requestManagedControl(action)) { return; }
        if (!state.status.busy) {
          // GATE-RW-205 — /stop only stops the FOREGROUND turn; the next step names what is still
          // running (/tasks) and how to resume a cancelled one (/continue).
          dispatch({ type: "system", text: formatChatEmptyStateReceipt("stop") });
          return;
        }
        controller.interrupt();
        returnHeldWorkToComposer();
      },
      verbosityStatus: () => {
        dispatch({ type: "localEcho", text: line });
        dispatch({ type: "system", text: `output mode: ${verbose ? "verbose (full tool output + thinking)" : "compact (truncated)"} — /verbose compact · /verbose verbose` });
      },
      verbosity: (mode) => {
        const next = mode === "toggle" ? !verbose : mode === "verbose";
        setVerbose(next);
        const saveOk = persistPreference({ verbose: next });
        dispatch({ type: "system", text: `output mode: ${next ? "verbose (full tool output + thinking)" : "compact (truncated)"}${savedSuffix(saveOk)}` });
      },
      sessions: () => openSessionPicker(),
      resumeSession: (target, json) => {
        dispatch({ type: "localEcho", text: line });
        resumeTypedSession(target, json, `/resume ${target}${json ? " --json" : ""}`);
      },
      transcriptRewrite: (command) => {
        dispatch({ type: "localEcho", text: line });
        const verb = command.trim().split(/\s+/)[0] ?? command;
        if (refuseSessionMutationWhileBusy(verb === "/delete" ? "/delete confirm" : verb)) { return; }
        // Arm the settle-time re-sync only where a durable record exists to rebuild from (a live
        // backend session, not remote/demo); elsewhere the command runs exactly as before.
        const liveSession = controller.dispatchSlash !== undefined && remoteIdentity === undefined && controller.loadSessionTranscript !== undefined
          ? currentLiveChatSessionRef()
          : undefined;
        const hadConversation = state.messages.some(
          (message) => message.role === "assistant" || (message.role === "user" && !message.text.trimStart().startsWith("/"))
        );
        pendingTranscriptReloadRef.current = liveSession !== undefined
          ? { sessionId: liveSession.sessionId, settledAtArm: state.turnsSettled, firstReceiptIndex: state.messages.length + 1, hadConversation }
          : undefined;
        runBackendSlash(command === line ? full : command);
      },
      usage: (_command, text) => {
        dispatch({ type: "localEcho", text: line });
        dispatch({ type: "system", text });
      },
      continueTurn: () => {
        // RESUME-AFTER-CANCEL: `/continue` first tries to re-run a just-cancelled turn (a society run
        // or long turn stopped by Esc). If nothing is pending, fall back to the session picker — the
        // D5 behavior — so `/continue` is never a dead end.
        dispatch({ type: "localEcho", text: line });
        const resumed = controller.resumeInterrupted?.() ?? false;
        if (!resumed) {
          openSessionPicker();
        }
      },
      theme: (name) => {
        const valid = TUI_THEME_NAMES;
        if (name === undefined) {
          // W4-02 — no argument opens the live-preview configurator (arrow to see each theme applied,
          // Enter keeps + saves, Esc restores). Under NO_COLOR every theme renders plain, so there is
          // nothing to preview — keep the textual list.
          if (!noColor) { openConfigurator("theme"); return; }
          dispatch({ type: "localEcho", text: line });
          dispatch({ type: "system", text: `theme: ${themeName} · options: ${valid.join(" · ")}` });
          return;
        }
        // SC-015 — echo `/theme <name>` consistently with `/mode`, `/effort`, `/vim`, `/verbose`.
        dispatch({ type: "localEcho", text: line });
        const lc = name.toLowerCase();
        if (!valid.includes(lc)) {
          dispatch({ type: "system", text: `theme options: ${valid.join(" · ")}` });
          return;
        }
        // Broken-window 4 — a mono terminal must never get hex re-introduced by a theme pick.
        if (noColor && lc !== "plain") {
          dispatch({ type: "system", text: noColorThemeNotice(lc) });
          return;
        }
        setTheme(resolveTuiTheme(lc));
        setThemeName(lc);
        const saveOk = persistPreference({ theme: lc });
        dispatch({ type: "system", text: `✓ theme → ${lc}${savedSuffix(saveOk)}` });
      },
      skin: (name) => {
        if (name === undefined) {
          // W4-02 — no argument opens the live-preview configurator. Under NO_COLOR the accent hexes
          // can't preview, so keep the textual list.
          if (!noColor) { openConfigurator("skin"); return; }
          dispatch({ type: "system", text: `skin: ${skinName} · options: ${SKIN_NAMES.join(" · ")}` });
          return;
        }
        const skin = resolveSkin(name);
        if (skin === undefined) {
          dispatch({ type: "system", text: `skin options: ${SKIN_NAMES.join(" · ")}` });
          return;
        }
        const base = resolveTuiTheme(themeName);
        // Mono capability keeps the mark/wordmark rebrand but never re-introduces hex accents.
        setTheme(colorCapability === "mono" ? base : applySkin(base, skin));
        setSkinName(skin.name);
        const saveOk = persistPreference({ skin: skin.name });
        dispatch({ type: "system", text: `✓ skin → ${skin.name}${savedSuffix(saveOk)}` });
      },
      indicator: (name) => {
        if (name === undefined) {
          // W4-02 — no argument opens the live-preview configurator (each row shows the style's frames).
          openConfigurator("indicator");
          return;
        }
        const lc = name.toLowerCase();
        if (!SPINNER_STYLE_NAMES.includes(lc)) {
          dispatch({ type: "system", text: `spinner styles: ${SPINNER_STYLE_NAMES.join(" · ")}` });
          return;
        }
        setSpinnerFrames(resolveSpinnerFrames(lc));
        const saveOk = persistPreference({ indicator: lc });
        dispatch({ type: "system", text: `✓ spinner → ${lc}${savedSuffix(saveOk)}` });
      },
      keys: () => { dispatch({ type: "system", text: renderKeybindings(resolvedKeymap) }); },
      vim: (mode) => {
        // `/vim on|off` SETS (idempotent — `/vim off` with vim off stays off); bare toggles; `status`
        // and `--json` only report. It used to toggle on every argument, so `/vim off` could turn it ON.
        dispatch({ type: "localEcho", text: line });
        if (mode === "status") {
          dispatch({ type: "system", text: `vim mode ${vimEnabled ? "on" : "off"} — /vim on · /vim off` });
          return;
        }
        const next = mode === "toggle" ? !vimEnabled : mode === "on";
        if (next === vimEnabled && mode !== "toggle") {
          dispatch({ type: "system", text: `vim mode is already ${next ? "on" : "off"}.` });
          return;
        }
        setVimEnabled(next);
        const saveOk = persistPreference({ vim: next });
        dispatch({ type: "system", text: next
          ? `vim mode ON — Esc = NORMAL (h l w b 0 $ · x D dd dw · i a A I o O), i = INSERT, /vim off to turn off${savedSuffix(saveOk)}`
          : `vim mode off${savedSuffix(saveOk)}` });
      },
      motion: (level) => {
        // W2-12 / SC-015 — set the animation motion level (durable, like /indicator). No arg → show current + options.
        dispatch({ type: "localEcho", text: line });
        if (level === undefined) {
          dispatch({ type: "system", text: `motion: ${motionLevel} · options: ${MOTION_LEVELS.join(" · ")}` });
          return;
        }
        const lc = level.toLowerCase();
        if (!MOTION_LEVELS.includes(lc as MotionLevel)) {
          dispatch({ type: "system", text: `motion options: ${MOTION_LEVELS.join(" · ")}` });
          return;
        }
        setMotionLevel(lc as MotionLevel);
        const saveOk = persistPreference({ motion: lc });
        const gloss = lc === "off" ? " — animations off (static)" : lc === "reduced" ? " — slower, minimal animation" : " — full animation";
        dispatch({ type: "system", text: `✓ motion → ${lc}${gloss}${savedSuffix(saveOk)}` });
      },
      access: (on) => {
        // W2-12 — atomically collapse (on) / restore (off) the accessibility profile: motion, theme,
        // skin, spinner, and notification narrowing, in ONE move with ONE truthful "(saved)" receipt.
        dispatch({ type: "localEcho", text: line });
        if (on && preAccessSnapshotRef.current === undefined) {
          const savedPrefs = preferencesStoreRef.current?.load();
          const savedNotify = notifySettingsStoreRef.current?.load();
          preAccessSnapshotRef.current = {
            motion: motionLevel,
            theme: themeName,
            skin: skinName,
            indicator: savedPrefs?.indicator ?? "braille",
            hardwareCursor,
            notifyEvents: savedNotify?.events !== undefined ? { ...savedNotify.events } : accessNotifyToggles(false),
          };
        }
        const restored = !on ? preAccessSnapshotRef.current : undefined;
        if (!on) {
          preAccessSnapshotRef.current = undefined;
        }
        const appearance = restored !== undefined
          ? { motion: restored.motion, theme: restored.theme, skin: restored.skin, indicator: restored.indicator }
          : accessAppearance(on);
        const notifyEvents = restored !== undefined ? restored.notifyEvents : accessNotifyToggles(on);
        const skin = resolveSkin(appearance.skin);
        // Apply live using the SAME setters the individual /motion /theme /skin /indicator handlers use.
        // Under NO_COLOR the surface is already hex-free, so the theme stays plain and the skin keeps only
        // its wordmark (never re-introducing accents) — mirrors the /theme + /skin handlers above.
        const effectiveThemeName = noColor ? "plain" : appearance.theme;
        const baseTheme = resolveTuiTheme(effectiveThemeName);
        setMotionLevel(appearance.motion);
        setThemeName(effectiveThemeName);
        setSkinName(skin?.name ?? appearance.skin);
        setTheme(!noColor && skin !== undefined ? applySkin(baseTheme, skin) : baseTheme);
        setSpinnerFrames(resolveSpinnerFrames(appearance.indicator));
        const nextHardwareCursor = restored !== undefined ? restored.hardwareCursor : on;
        setHardwareCursor(nextHardwareCursor);
        // Persist the four appearance knobs to the W1-06 preference store (one merged write) and the
        // notification narrowing to the W2-15 notify-settings store (the live router reads it per event).
        const prefsSaved = persistPreference({
          motion: appearance.motion,
          theme: appearance.theme,
          skin: skin?.name ?? appearance.skin,
          indicator: appearance.indicator,
          hardwareCursor: nextHardwareCursor,
        });
        const notifySaved = notifySettingsStoreRef.current!.save({ events: notifyEvents });
        // ONE receipt, keyed on the REAL outcome of BOTH writes (finding 22 — "(saved)" only on success).
        const suffix = !preferencesStoreRef.current!.persistent
          ? ""
          : prefsSaved && notifySaved
            ? " (saved)"
            : " (couldn't save — session only)";
        dispatch({ type: "system", text: accessProfileReceipt(on, suffix) });
      },
      accessStatus: () => {
        dispatch({ type: "localEcho", text: line });
        dispatch({ type: "system", text: accessProfileStatusLine({ motion: motionLevel, theme: themeName, skin: skinName, hardwareCursor }) });
      },
      keymapConfig: (argv) => {
        dispatch({ type: "localEcho", text: line });
        const [verb, action, keySpec] = argv;
        if (verb === "list" || verb === undefined) {
          dispatch({ type: "system", text: describeTuiKeymap(resolvedKeymap) });
          return;
        }
        if (verb !== "set" && verb !== "reset") {
          dispatch({ type: "system", text: "keymap: usage — /keymap list · /keymap set <action> <key> · /keymap reset [action]" });
          return;
        }
        const result = applyKeymapCommand(keymapOverrides, verb, action, keySpec);
        if (!result.ok) {
          dispatch({ type: "system", text: `keymap: ${safeTuiText(result.reason)}` });
          return;
        }
        keymapStoreRef.current!.save(result.overrides);
        setKeymapOverrides(result.overrides);
        dispatch({ type: "system", text: `✓ keymap: ${result.note}` });
      },
      workflowMode: (mode) => {
        dispatch({ type: "localEcho", text: line });
        if (mode === undefined) {
          dispatch({ type: "system", text: renderWorkflowModeInspect(controller.workflowMode?.()) });
          return;
        }
        if (controller.setWorkflowMode === undefined) {
          dispatch({ type: "system", text: "workflow routing controls are unavailable in this session." });
          return;
        }
        controller.setWorkflowMode(mode);
        const uiRouting = workflowModeUiRoutingState(mode);
        setSocietyMode(uiRouting.societyMode);
        setSocietyAuto(uiRouting.societyAuto);
        dispatch({ type: "system", text: renderWorkflowModeSetReceipt(mode) });
      },
      societyMode: (mode) => {
        // Managed Alpha runs may independently delegate work, but the service rejects an
        // operator-selected Society mode. Only local controllers expose the full routing surface.
        if (
          controller.setSocietyMode === undefined ||
          controller.setSocietyAuto === undefined ||
          controller.setSocietyElastic === undefined
        ) {
          dispatch({
            type: "system",
            text: "explicit Society routing is unavailable in this session; managed runs select autonomous delegation per task."
          });
          return;
        }
        if (mode === "elastic") {
          setSocietyMode(true);
          setSocietyAuto(false);
          controller.setSocietyElastic?.(true);
          dispatch({
            type: "system",
            text: renderSocietyModeSetReceipt("elastic")
          });
          return;
        }
        if (mode === "auto") {
          setSocietyMode(false);
          setSocietyAuto(true);
          controller.setSocietyAuto?.(true);
          dispatch({
            type: "system",
            text: renderSocietyModeSetReceipt("auto")
          });
          return;
        }
        const next = mode === "toggle" ? !societyMode : mode === "on";
        setSocietyMode(next);
        setSocietyAuto(false);
        controller.setSocietyMode?.(next);
        dispatch({
          type: "system",
          text: renderSocietyModeSetReceipt(next ? "on" : "off")
        });
      },
      talk: (target) => {
        const clearWords = new Set(["all", "off", "none", "everyone", "clear"]);
        // `/talk` with no target → list the addressable solvers + the current one.
        if (target === undefined || target.trim().length === 0) {
          const cur = addressee !== undefined ? `\ncurrently talking to: ${addressee}` : "\ncurrently: the whole society";
          dispatch({ type: "system", text: `address a solver — /talk <role>\nsolvers: ${SOCIETY_ROLES.join(" · ")}\n/talk all to address the whole society${cur}` });
          return;
        }
        const t = target.trim().toLowerCase();
        if (clearWords.has(t)) {
          setAddresseeState(undefined);
          controller.setAddressee?.(undefined);
          dispatch({ type: "system", text: "↩ addressing the whole society again (1 input, 1 answer)." });
          return;
        }
        if (controller.setAddressee === undefined || controller.setSocietyMode === undefined) {
          dispatch({
            type: "system",
            text: "targeted Society routing is unavailable in this session; managed runs select autonomous delegation per task."
          });
          return;
        }
        // Address a solver. Routing needs society mode → turn it on if it isn't (addressing implies it).
        setAddresseeState(t);
        controller.setAddressee?.(t);
        let note = `✓ talking to ${t} — your next messages route to the ${t} (the society still returns one answer).`;
        if (!societyMode) {
          // Addressing a specific solver implies EXPLICIT society routing (not auto — you want this turn to engage).
          setSocietyMode(true);
          setSocietyAuto(false);
          controller.setSocietyMode?.(true);
          note += " (society mode ON.)";
        }
        if (!SOCIETY_ROLES.includes(t)) {
          note += `\nnote: "${t}" isn't a standing role (${SOCIETY_ROLES.join(", ")}) — it'll be used as a hint.`;
        }
        dispatch({ type: "system", text: note });
      },
      processes: () => {
        selectProcessRow(refreshProcesses()[0]?.id); // the first row on open, as before
        setProcessPanelOpen(true);
      },
      memory: () => {
        dispatch({ type: "localEcho", text: line });
        const jsonRequested = /\s--json\b/i.test(line);
        const inspect = controller.inspectProjectMemory?.();
        if (inspect !== undefined) {
          void inspect.then((text) => {
            dispatch({
              type: "system",
              text: jsonRequested ? `${text}\n${TUI_MEMORY_JSON_UNSUPPORTED}` : text
            });
          }).catch(() => dispatch({ type: "system", text: "💭 couldn't read memory just now." }));
          return;
        }
        const recall = controller.recallUserFacts?.();
        if (recall === undefined) {
          dispatch({ type: "system", text: "💭 memory isn't available in this session." });
          return;
        }
        void recall.then((facts) => {
          dispatch({
            type: "system",
            text: facts.length === 0
              ? "💭 saved facts: none yet. Other project notes need inspectProjectMemory — /remember <fact> stores one."
              : `💭 saved facts (${facts.length}):\n${facts.map((f) => `  • ${f}`).join("\n")}\n/memory search <q>  ·  /forget <what>`
          });
        }).catch(() => dispatch({ type: "system", text: "💭 couldn't read memory just now." }));
      },
      memorySearch: (query) => {
        dispatch({ type: "localEcho", text: line });
        const jsonRequested = /\s--json\b/i.test(line);
        const needle = query?.trim() ?? "";
        const search = controller.searchProjectMemory?.(needle);
        if (search === undefined) {
          dispatch({
            type: "system",
            text: needle.length === 0
              ? "◇ /recall <query> searches project memory. Example: /recall payment"
              : `◇ /recall searches project memory. This session has no search hook — try /memory search ${needle} in line-mode.`
          });
          return;
        }
        void search.then((text) => {
          dispatch({
            type: "system",
            text: jsonRequested ? `${text}\n${TUI_MEMORY_JSON_UNSUPPORTED}` : text
          });
        }).catch(() => dispatch({ type: "system", text: "◇ couldn't search memory just now." }));
      },
      forget: (query, opts) => {
        // R15 — preview & confirm before erasing, --yes for scripts, and /forget undo.
        dispatch({ type: "localEcho", text: line });
        if (opts?.undo === true) {
          const undoFn = controller.undoForgetUserFact?.();
          if (undoFn === undefined) {
            dispatch({ type: "system", text: "◇  nothing to undo from /forget." });
            return;
          }
          void undoFn.then((restored) => {
            dispatch({
              type: "system",
              text: restored.length === 0
                ? "◇  nothing to undo from /forget."
                : `↩  restored ${restored.length} forgotten fact${restored.length === 1 ? "" : "s"}:\n${restored.map((r) => `  • ${r.content}`).join("\n")}`
            });
          }).catch(() => dispatch({ type: "system", text: "◇  could not restore forgotten memory." }));
          return;
        }
        if (opts?.cancel === true) {
          pendingForgetQueryRef.current = null;
          dispatch({ type: "system", text: "◇  cancelled /forget; nothing was erased." });
          return;
        }
        const runForget = (targetQuery: string) => {
          const fn = controller.forgetUserFact?.(targetQuery);
          if (fn === undefined) {
          dispatch({ type: "system", text: "◇  memory isn't available in this session." });
            return;
          }
          void fn.then((gone) => {
            const item = (g: (typeof gone)[number]) => `  • ${g.content}   ${g.verified ? "✓" : "· not confirmed"}${g.proofSha256.length > 0 ? ` proof ${g.proofSha256.slice(0, 12)}…` : ""}`;
            const confirmed = gone.filter((g) => g.verified), unconfirmed = gone.filter((g) => !g.verified);
            const undoHint = controller.undoForgetUserFact !== undefined ? "\n  Run /forget undo to restore." : "";
            dispatch({
              type: "system",
              text: gone.length === 0
                ? `◇  nothing remembered matched "${targetQuery}" — /memory to see what I remember.`
                : `◇  forgot ${gone.length} thing${gone.length === 1 ? "" : "s"}:${confirmed.length > 0 ? `\n erased + re-read-confirmed absent:\n${confirmed.map(item).join("\n")}` : ""}${unconfirmed.length > 0 ? `\n erased, not confirmed:\n${unconfirmed.map(item).join("\n")}` : ""}${undoHint}`
            });
          }).catch(() => dispatch({ type: "system", text: "◇  could not read memory; nothing was forgotten" }));
        };
        if (opts?.confirm === true) {
          const pending = pendingForgetQueryRef.current;
          if (pending === null) {
            dispatch({ type: "system", text: "◇  no pending /forget to confirm. Run /forget <what> first." });
            return;
          }
          pendingForgetQueryRef.current = null;
          runForget(pending);
          return;
        }
        if (query === undefined || query.trim().length === 0) {
          dispatch({ type: "system", text: "◇  /forget <what> [--yes] | /forget confirm | /forget cancel | /forget undo — previews exact /recall matches before erasing. Use /memory to see what I remember." });
          return;
        }
        if (opts?.yes === true || controller.previewForgetUserFact === undefined) {
          pendingForgetQueryRef.current = null;
          runForget(query);
          return;
        }
        void controller.previewForgetUserFact(query).then((targets) => {
          if (targets.length === 0) {
            dispatch({ type: "system", text: `◇  nothing remembered matched "${query}" — /memory to see what I remember.` });
            return;
          }
          pendingForgetQueryRef.current = query;
          const items = targets.map((t) => `  • ${t.content}${t.derived ? " [derived]" : ""}`).join("\n");
          dispatch({
            type: "system",
            text: `◇  preview — ${targets.length} match${targets.length === 1 ? "" : "es"} (nothing erased yet):\n${items}\n  Confirm with /forget confirm or /forget ${query} --yes, or /forget cancel to abort.`
          });
        }).catch(() => dispatch({ type: "system", text: "◇  could not read memory; nothing was forgotten" }));
      },
      remember: (fact: string) => {
        // D4 — `/remember <fact>` durably persists a user-fact and CONFIRMS the write by reading it back,
        // instead of the old silent passthrough that dropped the fact. Symmetric with /memory · /forget.
        dispatch({ type: "localEcho", text: line });
        const fn = controller.rememberUserFact?.(fact);
        if (fn === undefined) {
          dispatch({ type: "system", text: "◇ memory isn't available in this session." });
          return;
        }
        void fn.then((res) => {
          dispatch({
            type: "system",
            text: res.ok
              ? `◇ remembered: “${res.content}” — governed + scoped to this project. Use /memory to see everything, /forget to erase (with proof).` +
                (res.masked !== undefined ? `\nmemory: masked ${res.masked.kinds.join(", ")} in saved fact. ${res.masked.optIn}` : "")
              : "◇ couldn't save that just now — the write wasn't confirmed in the store. Nothing was stored; please try again.",
          });
        }).catch(() => dispatch({ type: "system", text: "◇ couldn't save that just now." }));
      },
      correction: (command, prompt) => {
        dispatch({ type: "localEcho", text: line });
        if (prompt === undefined || prompt.length === 0) {
          dispatch({ type: "system", text: `Usage: ${command} <text to send>\n  (e.g. \`${command} use ISO-8601 dates\`)` });
          return;
        }
        if (state.status.busy) {
          const queued = turnQueue.add(prompt);
          dispatch({ type: "system", text: queued.accepted
            ? `⏳ queued (${turnQueue.size()}) — will run after the current turn finishes`
            : formatTuiTurnQueueAddRefusal(queued) });
          return;
        }
        controller.submit(prompt);
      },
      skills: () => {
        // R16 + SW-TOOLS-11: the tools Omega built for itself and kept, then the learned skills and runbooks this session loaded (marked LEARNED).
        dispatch({ type: "localEcho", text: line });
        const skills = controller.listForgedSkills?.() ?? []; const learned = controller.listLearnedSkills?.() ?? [];
        dispatch({
          type: "system",
          text: [skills.length === 0
            ? "◇ No custom tools listed. This view shows stored tool entries; /forge shows the current tool-building settings."
            : `◇ Stored custom tools (${skills.length}, listed now):\n${skills.map((s) => `  • ${s.name} — ${s.description}`).join("\n")}`, ...learned].join("\n")
        });
      },
      societyMemberCopies: (on) => { dispatch({ type: "localEcho", text: line }); const applied = controller.setSocietyMemberCopies?.(on); dispatch({ type: "system", text: applied !== undefined ? renderSocietyMemberCopiesSetReceipt(applied) : "society config isn't available in this session." }); }, societyConfig: (verb, value) => {
        // R17 — see/set the society depth + agent budget in-chat (the launch-args-only knobs, surfaced).
        dispatch({ type: "localEcho", text: line });
        if (verb === "depth" && value !== undefined) {
          const applied = controller.setSocietyDepth?.(value);
          dispatch({ type: "system", text: applied !== undefined ? renderSocietyConfigSetReceipt({ field: "depth", value: applied }) : "society config isn't available in this session." });
          return;
        }
        if (verb === "agents" && value !== undefined) {
          const applied = controller.setSocietyAgents?.(value);
          dispatch({ type: "system", text: applied !== undefined ? renderSocietyConfigSetReceipt({ field: "agents", value: applied }) : "society config isn't available in this session." });
          return;
        }
        const cfg = controller.societyConfig?.();
        if (cfg === undefined) {
          dispatch({ type: "system", text: "society config isn't available in this session." });
          return;
        }
        const preciseRoutingMode = controller.societyRoutingMode?.();
        const routingMode: TuiSocietyRoutingReceiptMode =
          preciseRoutingMode === "elastic" ? "ELASTIC" :
          preciseRoutingMode === "auto" ? "AUTO" :
          preciseRoutingMode === "on" ? "ON" :
          preciseRoutingMode === "off" ? "OFF" :
          societyAuto ? "AUTO" : societyMode ? "ON" : "OFF";
        dispatch({
          type: "system",
          text: renderSocietyConfigInspect({
            mode: routingMode,
            depth: cfg.depth,
            ...(cfg.maxAgents !== undefined ? { maxAgents: cfg.maxAgents } : {}),
            ...(addressee !== undefined ? { addressee } : {}), ...(cfg.memberCopies === true ? { memberCopies: true } : {}),
          })
        });
      },
      overview: () => {
        // R18 — session at a glance: a "mission control" card synthesizing the differentiators (memory · forged
        // skills · society) + model/context/tasks into ONE premium overview. Reuses the R14/R16/R17 methods.
        dispatch({ type: "localEcho", text: line });
        const st = state.status;
        const skills = controller.listForgedSkills?.() ?? [];
        const cfg = controller.societyConfig?.();
        const tasks = controller.listProcesses?.() ?? [];
        const draw = (factCount: number | undefined): void => {
          const workflowMode = controller.workflowMode?.();
          const preciseSocietyRouting = controller.societyRoutingMode?.();
          const societyOverviewMode =
            preciseSocietyRouting === "elastic" ? "ELASTIC" :
            preciseSocietyRouting === "auto" ? "AUTO" :
            preciseSocietyRouting === "on" ? "ON" :
            preciseSocietyRouting === "off" ? "OFF" :
            societyAuto ? "AUTO" : societyMode ? "ON" : "OFF";
          dispatch({
            type: "system",
            text: renderTuiOverviewCard({
              status: st,
              memoryFactCount: factCount,
              forgedSkillCount: skills.length,
              society: {
                mode: societyOverviewMode,
                ...(cfg?.depth !== undefined ? { depth: cfg.depth } : {}),
                ...(cfg?.maxAgents !== undefined ? { maxAgents: cfg.maxAgents } : {}),
                ...(addressee !== undefined ? { addressee } : {}),
              },
              taskCount: tasks.length,
              ...(workflowMode !== undefined ? { workflowMode } : {}),
            })
          });
        };
        const recall = controller.recallUserFacts?.();
        if (recall === undefined) { draw(undefined); return; }
        void recall.then((facts) => draw(facts.length)).catch(() => draw(undefined));
      },
      login: (requested) => { if (isLoginCancelRequest(requested)) { dispatch({ type: "localEcho", text: line }); if (!pendingLogin.cancel()) dispatch({ type: "system", text: NO_PENDING_LOGIN_LINE }); return; }
        const trimmedLine = line.trim().toLowerCase();
        if (trimmedLine === "/auth" || trimmedLine.startsWith("/auth ") || (requested !== undefined && requested.includes("--provider"))) {
          dispatch({ type: "localEcho", text: line });
          setAuthProvidersOverlay({});
          return;
        }
        // Honor `/login <provider>` by validating the vendor (resolving aliases such as gemini→google,
        // claude→anthropic, gpt/codex→openai, grok→xai) and rejecting unknown names before opening any menu.
        if (requested !== undefined && requested.trim().length > 0) {
          const requestedToken = requested.trim().split(/\s+/u)[0]!;
          const resolvedArg = resolveVendorArgument([requestedToken]);
          dispatch({ type: "localEcho", text: line });
          if (resolvedArg.kind === "unknown") {
            dispatch({ type: "system", text: unknownVendorMessage(resolvedArg.token, "login").trim() });
            return;
          }
          if (resolvedArg.kind === "vendor") {
            setApiKeyPick({ vendor: resolvedArg.vendor, source: "login" });
            dispatch({ type: "system", text: `connect "${safeTuiText(resolvedArg.vendor).slice(0, 40)}" — pick a sign-in method or paste its API key below.` });
          } else {
            setApiKeyPick(undefined);
          }
        } else {
          setApiKeyPick(undefined);
        }
        setAuthOverlayOpen(true);
      },
      logout: (requested) => {
        dispatch({ type: "localEcho", text: line });
        const targetArg = typeof requested === "string" && requested.trim().length > 0
          ? requested.trim().split(/\s+/u)[0]!.toLowerCase()
          : undefined;
        const currentGateway = loadGatewayAuth(env) ?? gatewayAuth;
        const activeVendor = (state.status.vendor ?? "").trim().toLowerCase();
        const targetVendor = targetArg && targetArg !== "gateway" && targetArg !== "future-agi" && targetArg !== "all"
          ? targetArg
          : (targetArg === undefined && activeVendor.length > 0 && activeVendor !== "echo" && activeVendor !== "gateway"
            ? activeVendor
            : undefined);
        const dropGateway = currentGateway !== undefined && (targetArg === undefined || targetArg === "gateway" || targetArg === "future-agi" || targetArg === "all");

        void (async () => {
          const removedNotes: string[] = [];
          if (dropGateway && currentGateway !== undefined) {
            await loadGatewayClient()
              .then((gw) => gw.logoutGatewaySession({ gatewayUrl: currentGateway.gatewayUrl, accessToken: currentGateway.accessToken }))
              .catch(() => undefined);
            clearGatewayAuth(env);
            setGatewayAuth(undefined);
            setCreditsOverlay(undefined);
            setInsufficientCredits(undefined);
            removedNotes.push(`Future AGI AI Gateway (${currentGateway.user.email})`);
          }
          // Also remove stored provider API key / OAuth credentials from connect.json, providers.json, and auth.json
          // so `/logout` actually drops the key that `/login` saved instead of leaving it on disk.
          try {
            const [{ OmegaConnectStore }, { OmegaProviderStore }, { repairDefaultUserChatBackendOnLogout }] = await Promise.all([
              import("../../connect/store.js"),
              import("../../providers/provider-store.js"),
              import("../config.js")
            ]);
            const [{ isUnusedClaudeToken }, { CONNECT_VENDORS, DEFAULT_MODELS }] = await Promise.all([
              import("../../connect/store.js"),
              import("../../connect/backend.js")
            ]);
            const connectStore = new OmegaConnectStore(env !== undefined ? { env } : {});
            const loaded = await connectStore.load();
            const providerStore = env?.["OMEGA_PROVIDERS_FILE"]?.trim()
              ? new OmegaProviderStore({ env })
              : new OmegaProviderStore({ ...(env !== undefined ? { env } : {}), dir: connectStore.dir });
            const vendorsToRemove: string[] = targetArg === "all"
              ? Object.keys(loaded.credentials)
              : targetVendor !== undefined
                ? [targetVendor]
                : [];
            for (const vendorKey of vendorsToRemove) {
              let removedAny = false;
              if (Object.hasOwn(loaded.credentials, vendorKey)) {
                await connectStore.clearCredential(vendorKey as Parameters<typeof connectStore.clearCredential>[0]);
                removedAny = true;
              }
              const accounts = (await providerStore.accountsFor(vendorKey).catch(() => [])).filter((a) => (Object.hasOwn(a, "provenance") ? a.provenance : undefined) !== "connect-v1");
              for (const acct of accounts) {
                if (await providerStore.removeAccount(acct.id).catch(() => false)) {
                  removedAny = true;
                }
              }
              const authId = normalizeProviderId(vendorKey);
              if (authId !== undefined && removeProviderCredential(authId, env).removed) {
                removedAny = true;
              }
              if (removedAny) {
                const remaining = await connectStore.load();
                let fallbackVendor = CONNECT_VENDORS.find((v) => v !== vendorKey && remaining.credentials[v] !== undefined && !isUnusedClaudeToken(v, remaining.credentials[v]!.authMode));
                if (fallbackVendor === undefined) {
                  for (const candidate of CONNECT_VENDORS) {
                    if (candidate === vendorKey) continue;
                    const remAccts = (await providerStore.accountsFor(candidate).catch(() => [])).filter((a) => (Object.hasOwn(a, "provenance") ? a.provenance : undefined) !== "connect-v1");
                    if (remAccts.length > 0) { fallbackVendor = candidate; break; }
                    const cAuthId = normalizeProviderId(candidate);
                    const cKey = cAuthId !== undefined ? getProviderCredential(cAuthId, env) : undefined;
                    if (cKey !== undefined && !isUnusedClaudeToken(candidate, cKey.authMethod === "oauth_pkce" || cKey.authMethod === "oauth_device" ? "oauth" : "apiKey")) { fallbackVendor = candidate; break; }
                  }
                }
                repairDefaultUserChatBackendOnLogout(
                  connectStore.dir,
                  vendorKey,
                  fallbackVendor !== undefined ? { backend: fallbackVendor, model: DEFAULT_MODELS[fallbackVendor] } : undefined
                );
                removedNotes.push(`${vendorKey} credential`);
              }
            }
          } catch {
            // Best-effort credential store cleanup.
          }
          if (removedNotes.length === 0) {
            dispatch({
              type: "system",
              text: targetVendor !== undefined
                ? `No stored credential found for "${safeTuiText(targetVendor)}".`
                : "Not logged in to any stored provider or Future AGI AI Gateway. Use /login to sign in."
            });
            return;
          }
          dispatch({ type: "system", text: `✓ Signed out — removed ${removedNotes.join(" and ")} from disk.` });
        })();
      },
      credits: () => {
        dispatch({ type: "localEcho", text: line });
        const current = loadGatewayAuth(env) ?? gatewayAuth;
        if (!current) {
          dispatch({ type: "system", text: "Not logged in to Future AGI AI Gateway. Run `omega login --device` or `/login` to view live credits." });
          return;
        }
        void loadGatewayClient().then((gw) => gw.fetchGatewayCredits({ gatewayUrl: current.gatewayUrl, accessToken: current.accessToken }))
          .then((credits) => {
            updateStoredGatewayBalance({ balanceUsd: credits.balanceUsd, monthlySpendUsd: credits.monthlySpendUsd }, env);
            setGatewayAuth((prev) =>
              prev !== undefined
                ? { ...prev, cachedBalanceUsd: credits.balanceUsd, cachedMonthlySpendUsd: credits.monthlySpendUsd, topUpUrl: credits.topUpUrl }
                : prev
            );
            setInsufficientCredits(undefined);
            setCreditsOverlay(credits);
          })
          .catch((error) => {
            const msg = error instanceof Error ? error.message : String(error);
            dispatch({ type: "system", text: `Unable to load Gateway credits: ${safeTuiText(msg)}` });
          });
      },
      subscribe: () => {
        dispatch({ type: "localEcho", text: line });
        const current = loadGatewayAuth(env) ?? gatewayAuth;
        const initial: SubscribeViewData = {
          authenticated: current !== undefined,
          activePlan: current?.org.plan ?? "developer",
          ...(current !== undefined ? { accountLabel: current.user.email, orgName: current.org.name } : {}),
          ...(current?.cachedBalanceUsd !== undefined ? { balanceUsd: current.cachedBalanceUsd } : {}),
          ...(current?.cachedMonthlySpendUsd !== undefined ? { monthlySpendUsd: current.cachedMonthlySpendUsd } : {}),
          subscribeUrl: FUTURE_AGI_SUBSCRIBE_URL,
          topUpUrl: current?.topUpUrl ?? FUTURE_AGI_TOPUP_URL
        };
        setSubscribeOverlay(initial);
        if (current) {
          void loadGatewayClient().then((gw) => gw.fetchGatewayCredits({ gatewayUrl: current.gatewayUrl, accessToken: current.accessToken }))
            .then((live) => {
              updateStoredGatewayBalance({ balanceUsd: live.balanceUsd, monthlySpendUsd: live.monthlySpendUsd }, env);
              setSubscribeOverlay((prev) =>
                prev !== undefined
                  ? {
                      ...prev,
                      activePlan: live.plan || prev.activePlan,
                      balanceUsd: live.balanceUsd,
                      monthlySpendUsd: live.monthlySpendUsd,
                      topUpUrl: live.topUpUrl || prev.topUpUrl
                    }
                  : undefined
              );
            })
            .catch(() => undefined);
        }
      },
      migrate: (argv) => {
        dispatch({ type: "localEcho", text: line });
        const root = workspaceRoot ?? process.cwd();
        const sub = argv[0]?.toLowerCase();
        void loadMigrate().then((mig) => {
          if (sub === "rollback") {
            const rolled = mig.rollbackMigration(root, argv[1]);
            dispatch({ type: "system", text: rolled.ok ? `✓ ${rolled.summary}` : `Rollback: ${rolled.summary}` });
            return;
          }
          const report = mig.detectMigrationSources({ workspaceRoot: root, ...(env !== undefined ? { env } : {}) });
          const plan = mig.buildMigrationPlan(report);
          if (sub === "apply") {
            const dryRun = argv.includes("--dry-run");
            const applied = mig.applyMigrationPlan(plan, { dryRun });
            setMigrateOverlay({
              plan,
              statusMessage: `${dryRun ? "ℹ" : "✓"} ${applied.summary}`,
              ...(applied.backupId !== undefined ? { lastBackupId: applied.backupId } : {})
            });
            return;
          }
          setMigrateOverlay({ plan });
        });
      },
      tools: (query) => {
        const current = loadGatewayAuth(env) ?? gatewayAuth;
        const baseGatewayUrl = current?.gatewayUrl ?? env?.["OMEGA_GATEWAY_URL"];
        if (baseGatewayUrl) {
          dispatch({ type: "localEcho", text: line });
          setToolsExplorer({
            tools: [],
            total: 0,
            loading: true,
            ...(query !== undefined ? { initialQuery: query } : {})
          });
          void loadGatewayClient().then((gw) => gw.searchGatewayTools({
            gatewayUrl: baseGatewayUrl,
            ...(current?.accessToken !== undefined ? { accessToken: current.accessToken } : {}),
            ...(query !== undefined ? { query } : {}),
            limit: 40
          }))
            .then((res) => {
              setToolsExplorer((prev) =>
                prev !== undefined ? { ...prev, tools: res.tools, total: res.total, loading: false } : undefined
              );
            })
            .catch(() => {
              setToolsExplorer(undefined);
              // Fall back cleanly to local built-in + MCP tool search instead of a dead-end prompt.
              controller.dispatchSlash?.(line);
            });
          return;
        }
        // Without Gateway configured, always run local built-in + MCP tool search rather than
        // replacing `/tools <query>` with a Gateway login prompt.
        dispatch({ type: "localEcho", text: line });
        if (controller.dispatchSlash !== undefined) {
          controller.dispatchSlash(line);
        } else {
          dispatch({ type: "system", text: "Local tool search unavailable while session is starting up." });
        }
      },
      mode: (target) => {
        // `/mode` (no arg) → SHOW the posture (checking it must not change it); `/mode cycle` steps
        // default→auto-edit→plan like Shift+Tab; `/mode <name>` → set that posture.
        // Hidden aliases (yolo/bypass/all) are refused: /yolo is a safety receipt, not a weaken path.
        dispatch({ type: "localEcho", text: line });
        const resolved = resolveTuiPermissionModeTarget(target);
        if (resolved.kind === "show") {
          const current = controller.permissionMode?.();
          dispatch({
            type: "system",
            text: current !== undefined
              ? `permission mode: ${describePermissionMode(current)} — /mode default · auto-edit · plan · full-access (Shift+Tab or /mode cycle steps it)`
              : "permission modes unavailable (still starting up)"
          });
          return;
        }
        if (resolved.kind === "cycle") {
          if (controller.hasStartupFailure?.()) {
            dispatch({ type: "system", text: offlineSlashRefusal("/mode") ?? "permission mode requires an active session." });
            return;
          }
          const next = controller.cyclePermissionMode?.();
          dispatch({ type: "system", text: next !== undefined ? `permission mode → ${describePermissionMode(next)}` : "permission modes unavailable (still starting up)" });
          return;
        }
        if (resolved.kind === "refuse-hidden-full-access") {
          dispatch({ type: "system", text: tuiHiddenFullAccessRefusal(resolved.token) });
          return;
        }
        if (resolved.kind === "unknown") {
          dispatch({ type: "system", text: `unknown mode "${resolved.token}". choose: default · auto-edit · plan · full-access` });
          return;
        }
        if (controller.hasStartupFailure?.()) {
          dispatch({ type: "system", text: offlineSlashRefusal("/mode") ?? "permission mode requires an active session." });
          return;
        }
        controller.setPermissionMode?.(resolved.mode);
        dispatch({ type: "system", text: `permission mode → ${describePermissionMode(resolved.mode)}` });
      },
      browserMode: (target) => {
        // OMEGA-QA-014 — every `/browser` now leaves an echo of what was typed, so scrollback shows
        // what caused a posture change. A bare `/browser` reaches here only as `status`; the router
        // sends `take`/`give`/`close` to the registered command instead (see browser-command-intent).
        dispatch({ type: "localEcho", text: line });
        if (controller.browserAutonomy === undefined || controller.setBrowserAutonomy === undefined) {
          dispatch({ type: "system", text: "browser autonomy is unavailable in this controller." });
          return;
        }
        const current = controller.browserAutonomy();
        if (target === "status" || target === undefined) {
          // Read-only, and it answers BOTH halves of what `/help browser` promises: the current
          // autonomy from this controller, then the governed tool list from the registered command.
          dispatch({ type: "system", text: formatBrowserAutonomyStatus(current) });
          runBackendSlash("/browser");
          return;
        }
        if (controller.hasStartupFailure?.()) {
          dispatch({ type: "system", text: offlineSlashRefusal("/browser") ?? "browser autonomy requires an active session." });
          return;
        }
        const next = target === "auto" || target === "approve" ? target : current === "auto" ? "approve" : "auto";
        controller.setBrowserAutonomy(next);
        dispatch({ type: "system", text: formatBrowserAutonomyChange(next) });
      },
      modelRegistry: (argv) => { modelRegistrySlash.start(argv, line); }, mcpAdd: (argv) => {
        // Phase MCP — `/mcp add …`: a REAL (gated) config write, human-initiated only. Echo what was typed,
        // parse it, then write through the controller; surface the honest "tools load on next start" note.
        dispatch({ type: "localEcho", text: `/mcp add ${argv.join(" ")}` });
        const parsed = parseMcpAddArgs(argv);
        if (!parsed.ok) {
          dispatch({ type: "system", text: parsed.error });
          return;
        }
        // W2-06 — probe-first when the controller supports it: connect + list the server's real
        // tools BEFORE saving. Success prints `connected (Nms) · N tools — bridge now? [Y/n/select]`
        // and arms the one-shot offer above; failure was saved `enabled:false` with the recovery
        // commands in the note. (Controllers without the prober keep the plain config-write path.)
        if (controller.probeAddMcpServer !== undefined) {
          const probeAdd = controller.probeAddMcpServer.bind(controller);
          dispatch({ type: "system", text: `probing "${parsed.entry.name}" — connecting + listing tools…` });
          void probeAdd(parsed.entry)
            .then((res) => {
              dispatch({ type: "system", text: safeTuiText(res.note) });
              if (res.ok && res.connected && res.name !== undefined) {
                pendingMcpBridgeRef.current = { name: res.name, toolNames: res.toolNames ?? [] };
              }
            })
            .catch((error: unknown) => { dispatch({ type: "system", text: mcpCommandFailureText(error, "TUI-MCP-003", "MCP probe") }); });
          return;
        }
        if (controller.addMcpServer === undefined) {
          dispatch({ type: "system", text: "adding MCP servers isn't available yet (still starting up)." });
          return;
        }
        const res = controller.addMcpServer(parsed.entry);
        dispatch({ type: "system", text: safeTuiText(res.note ?? (res.ok ? "MCP server added." : "could not add MCP server.")) });
      },
      mcpTrust: (target) => {
        dispatch({ type: "localEcho", text: `/mcp trust ${target}` });
        if (controller.trustMcpSurface === undefined) {
          dispatch({ type: "system", text: "trusting MCP surfaces isn't available yet (still starting up)." });
          return;
        }
        dispatch({ type: "system", text: `checking the changed MCP surface for "${target}"…` });
        void controller.trustMcpSurface(target)
          .then((res) => { dispatch({ type: "system", text: safeTuiText(res.note) }); })
          .catch(() => { dispatch({ type: "system", text: safeTuiError("TUI-MCP-007", "MCP surface trust") }); });
      },
      mcpReconnect: (target) => {
        // MCP.4 — `/mcp reconnect [name]`: a REAL in-session re-bridge via the controller (no restart). Async
        // because it connects to the server + imports tools; echo the command, show a pending line, then the note.
        dispatch({ type: "localEcho", text: `/mcp reconnect${target !== undefined ? ` ${target}` : ""}` });
        if (controller.reconnectMcp === undefined) {
          dispatch({ type: "system", text: "reconnecting MCP servers isn't available yet (still starting up)." });
          return;
        }
        dispatch({ type: "system", text: target !== undefined ? `reconnecting "${target}"…` : "reconnecting MCP servers…" });
        void liveActivity.handle.track(target !== undefined ? `reconnecting MCP ${safeTuiText(target)}` : "reconnecting MCP servers", controller.reconnectMcp(target))
          .then((res) => { dispatch({ type: "system", text: safeTuiText(res.note) }); })
          .catch((error: unknown) => { dispatch({ type: "system", text: mcpCommandFailureText(error, "TUI-MCP-004", "MCP reconnect") }); });
      },
      mcpToggle: (enable, target) => {
        // W1-08 — `/mcp enable|disable <name>`: a REAL toggle. Config is kept either way; disable unloads
        // the server's bridged tools from THIS session, enable hot re-bridges them (no restart). The
        // controller returns the honest receipt (real tool-count delta) — render it verbatim.
        const verb = enable ? "enable" : "disable";
        dispatch({ type: "localEcho", text: `/mcp ${verb} ${target}` });
        const toggle = tuiMcpToggleOf(controller);
        if (toggle === undefined) {
          dispatch({ type: "system", text: "toggling MCP servers isn't available yet (still starting up)." });
          return;
        }
        dispatch({ type: "system", text: `${enable ? "enabling" : "disabling"} "${target}"…` });
        void toggle(target, enable)
          .then((res) => { dispatch({ type: "system", text: safeTuiText(res.note) }); })
          .catch(() => { dispatch({ type: "system", text: safeTuiError("TUI-MCP-005", `MCP ${verb}`) }); });
      },
      mcpKey: (envVar) => {
        // Phase MCP 3b — open the masked overlay to store a secret for this env var (never echoed to scrollback).
        if (controller.storeMcpSecret === undefined) {
          dispatch({ type: "system", text: "storing MCP secrets isn't available yet (still starting up)." });
          return;
        }
        setMcpSecretEnvVar(envVar);
      },
      schedule: (argv) => {
        // Phase V — `/schedule …`: parse, then create/list/cancel via the controller. Firing is wired separately
        // (controller.onScheduledFire → the queue). Human-initiated only (slash dispatch is keystroke-only).
        dispatch({ type: "localEcho", text: `/schedule ${argv.join(" ")}` });
        const cmd = parseScheduleCommand(argv, Date.now());
        if (cmd.kind === "error") {
          const text = argv.length === 0
            ? `${cmd.message}\nServer-side schedules (run after this session ends): omega fleet schedule create --mode studio`
            : cmd.message;
          dispatch({ type: "system", text });
          return;
        }
        if (controller.scheduleTask === undefined || controller.listScheduledTasks === undefined || controller.cancelScheduledTask === undefined) {
          dispatch({ type: "system", text: "scheduling isn't available yet (still starting up)." });
          return;
        }
        if (cmd.kind === "list") {
          const tasks = controller.listScheduledTasks().filter((t) => t.status === "pending" || t.status === "recurring" || t.status === "monitoring" || t.status === "waiting");
          dispatch({ type: "system", text: tasks.length === 0 ? "no scheduled tasks." : tasks.map((t) => `${t.id} · ${describeScheduledTask(t)}`).join("\n") });
          return;
        }
        if (cmd.kind === "cancel") {
          dispatch({ type: "system", text: controller.cancelScheduledTask(cmd.id) ? `cancelled ${cmd.id}.` : `no scheduled task "${cmd.id}".` });
          return;
        }
        if (cmd.kind === "fireEvent") {
          const fired = controller.fireSchedulerEvent?.(cmd.event) ?? [];
          dispatch({ type: "system", text: fired.length === 0 ? `event "${cmd.event}" fired — no tasks were waiting on it.` : `event "${cmd.event}" fired ${fired.length} task(s).` });
          return;
        }
        // A command monitor is inspected (and, when it must be, confirmed on the approval card) before
        // it exists; a refusal is reported instead of a "scheduled" line.
        void controller.scheduleTask({ prompt: cmd.prompt, trigger: cmd.trigger })
          .then((created) => { dispatch({ type: "system", text: `⏰ scheduled ${created.id}: ${describeScheduledTask(created)}` }); })
          .catch((error: unknown) => { dispatch({ type: "system", text: `⚠ ${error instanceof Error ? error.message : String(error)}` }); });
      },
      importConfig: (tool) => {
        // W3-07 — `/import <tool>` runs WORLD import: preview then land foreign chats as resumable
        // sessions, instruction files as governed project memory, and MCP servers via the consent/probe
        // path — every write receipted so `/import undo <id>` reverses the run. `/import <tool> keys`
        // preserves the credential copy (provider keys → connect store, values NEVER echoed). A
        // controller without `importWorld` (mock/demo) falls back to the read-only credential preview.
        dispatch({ type: "localEcho", text: `/import${tool !== undefined ? ` ${tool}` : ""}` });
        const tail = (tool ?? "").trim();
        const parts = tail.split(/\s+/).filter((p) => p.length > 0);
        const name = parts[0];
        const verb = parts[1]?.toLowerCase();
        const copyKeys = (n: string): void => {
          if (controller.importProviderKeys === undefined) {
            dispatch({ type: "system", text: "import isn't available yet (still starting up)." });
            return;
          }
          dispatch({ type: "system", text: `importing provider keys from ${n}…` });
          void controller.importProviderKeys(n).then((r) => {
            dispatch({ type: "system", text: r.note ?? (r.imported.length > 0 ? `imported ${r.imported.join(", ")}` : "nothing imported") });
          }).catch(() => { dispatch({ type: "system", text: safeTuiError("TUI-IMPORT-001", "Importing provider keys") }); });
        };
        // Explicit credential copy — always the connect-store path, on real + mock controllers.
        if (verb === "keys" && name !== undefined) {
          copyKeys(name);
          return;
        }
        // Local-agent import (REAL tools already on this machine — Claude Code, Codex, Gemini, Cursor):
        // `/import scan` (or `/import agents`) shows what's importable; `/import agents apply` lands their
        // MCP servers + instructions (reversible). Distinct from the world-import example clis below.
        if ((name === "agents" || name === "scan" || name === "local") && controller.importLocalAgents !== undefined) {
          const localVerb = name === "scan" ? "scan" : parts.slice(1).join(" ");
          // Applying probes each MCP server in turn (up to 10 s apiece) — say it is working, and never
          // let a rejection float out of the frame as a bare stderr crash line.
          dispatch({ type: "system", text: localVerb.startsWith("apply") ? "importing local agent config — probing MCP servers, this can take a moment…" : "scanning local agent config…" });
          void controller.importLocalAgents(localVerb).then((r) => {
            dispatch({ type: "system", text: r.text });
          }).catch(() => { dispatch({ type: "system", text: safeTuiError("TUI-IMPORT-002", "The local agent import") }); });
          return;
        }
        const importWorld = controller.importWorld;
        if (importWorld !== undefined) {
          dispatch({ type: "system", text: tail.length > 0 ? `import ${safeTuiText(tail).slice(0, 60)} — working…` : "import — scanning for importable config…" });
          void importWorld(tail).then((r) => {
            dispatch({ type: "system", text: r.text });
          }).catch(() => { dispatch({ type: "system", text: safeTuiError("TUI-IMPORT-003", "The import") }); });
          return;
        }
        // Fallback for controllers without world import (mock/demo): the original credential flow.
        if (verb === "apply" && name !== undefined) {
          copyKeys(name);
          return;
        }
        const sources = detectImportSources(env ?? process.env)
          .filter((s) => name === undefined || s.tool === name.toLowerCase());
        if (sources.length === 0) {
          dispatch({ type: "system", text: `unknown source "${name ?? ""}". Try: /import hermes · /import openclaw · /import hermes apply` });
          return;
        }
        const lines = sources.map(describeImportSource);
        dispatch({ type: "system", text: `importable config (preview — no secrets shown):\n${lines.join("\n")}\n(run \`/import <tool> apply\` to copy provider keys into Omega — values are never shown)` });
      },
      diff: (argv) => {
        // UI-G4 — `/diff` renders the working-tree (or staged/base) diff into the transcript via the ST12 card.
        dispatch({ type: "localEcho", text: `/diff${argv.length > 0 ? ` ${argv.join(" ")}` : ""}` });
        if (controller.showDiff === undefined) {
          dispatch({ type: "system", text: "diff isn't available yet (still starting up)." });
          return;
        }
        controller.showDiff(argv);
      },
      undo: () => {
        dispatch({ type: "localEcho", text: "/undo" });
        // Reverting files the running turn is still writing races it; stop the turn first.
        if (refuseSessionMutationWhileBusy("/undo")) { return; }
        if (controller.undoEdits === undefined) { dispatch({ type: "system", text: "undo isn't available yet (still starting up)." }); return; }
        controller.undoEdits();
      },
      redo: () => {
        dispatch({ type: "localEcho", text: "/redo" });
        if (refuseSessionMutationWhileBusy("/redo")) { return; }
        if (controller.redoEdits === undefined) { dispatch({ type: "system", text: "redo isn't available yet (still starting up)." }); return; }
        controller.redoEdits();
      },
      backendSlash: (command) => {
        // W1-13 — the backend gets the expanded payload; the echo keeps the short token.
        dispatch({ type: "localEcho", text: command });
        // A manual `/compact` rewrites the shared model history and `/fork` switches the live session
        // into the branch — neither under a running turn (its settle would land in the wrong record).
        const mutation = sessionMutatingBackendSlash(command);
        if (mutation !== undefined && refuseSessionMutationWhileBusy(mutation)) { return; }
        const payload = command === line ? full : command;
        lastBackendSlashRef.current = { display: command, payload };
        runBackendSlash(payload);
      },
      task: (text) => {
        // W1-13 — run/queue/steer the EXPANDED payload; the echo keeps the short token line.
        sendAsMessage(text, text === line ? full : text);
      }
    });
  };

  // Keep the rendered prompt busy during the one event-loop turn between Enter and the controller's
  // first status callback. This is a paint-only guard; key ownership still reads the synchronous refs.
  const composerBusy = state.status.busy || pendingTurnSubmit;
  const activityLineShown = state.status.busy && !overlayActive && state.societyTree?.rootId === undefined && state.status.statusLabel !== "finalizing";
  const workflowReceipt = state.status.workflowReceipt;
  // Post-turn run report: NEVER auto-rendered after an ordinary reply. Default is one plain settled
  // line (only when agents/planned tasks/background work actually ran — `workflowReceiptSettledLine`
  // returns undefined for a plain answer); the full panel is opt-in via /verbose.
  const workflowReceiptSettled =
    !state.status.busy &&
    !overlayActive &&
    workflowReceipt !== undefined &&
    state.societyTree?.rootId === undefined;
  // The full run panel renders only when the turn actually DID something (agents, planned tasks, tools,
  // operator action, a non-direct route, or a warn state) — even under /verbose. A plain direct answer
  // like "hello" has nothing to report, so the "how this ran" panel is suppressed rather than showing an
  // empty route/routing/plan breakdown.
  const workflowReceiptPanelVisible =
    workflowReceiptSettled && verbose && workflowReceipt !== undefined && workflowReceiptIsNotable(workflowReceipt);
  const workflowReceiptLine = workflowReceiptSettled && !verbose
    ? workflowReceiptSettledLine(workflowReceipt)
    : undefined;
  // W4-01 — the ambient crew strip: one glyph per live society agent, mood from real state. The pure
  // builder returns undefined for a solo turn (no society / a single agent) → the strip is ZERO height.
  const crewStrip = useMemo(() => buildCrewStrip(state.societyTree), [state.societyTree]);
  const streamingBodyLineBudget = Math.max(6, rows - 14);

  const effectiveStatus: TuiStatus = useMemo(() => {
    if (state.status.gateway !== undefined) return state.status;
    if (gatewayAuth === undefined) return state.status;
    const balanceUsd = gatewayBillingSnap.creditsRemainingUsd ?? gatewayAuth.cachedBalanceUsd;
    return {
      ...state.status,
      gateway: {
        authenticated: true,
        userEmail: gatewayAuth.user.email,
        userName: gatewayAuth.user.name,
        orgName: gatewayAuth.org.name,
        plan: gatewayAuth.org.plan,
        ...(balanceUsd !== undefined ? { balanceUsd } : {}),
        sessionSpendUsd: gatewayBillingSnap.sessionSpendUsd,
        ...(gatewayAuth.cachedMonthlySpendUsd !== undefined ? { monthlySpendUsd: gatewayAuth.cachedMonthlySpendUsd } : {}),
        ...(gatewayAuth.topUpUrl !== undefined ? { topUpUrl: gatewayAuth.topUpUrl } : {}),
        gatewayUrl: gatewayAuth.gatewayUrl
      },
      ...(state.status.dreaming === undefined ? { dreaming: { enabled: true, status: "ready" as const } } : {})
    };
  }, [state.status, gatewayAuth, gatewayBillingSnap]);

  const consumedInitialSubmitsRef = useRef(false);
  const submitRef = useRef(submit);
  submitRef.current = submit;
  const submitQuestionRef = useRef(submitSlashAnswer);
  submitQuestionRef.current = submitSlashAnswer;
  const restorePastesRef = useRef(restoreRecalledPastes);
  restorePastesRef.current = restoreRecalledPastes;
  const slashQuestionIdRef = useRef(slashQuestion?.id);
  slashQuestionIdRef.current = slashQuestion?.id;

  const stableComposerChange = useCallback((next: string) => {
    const live = liveSlashAnswer();
    if (live?.question.id !== slashQuestionIdRef.current) return;
    if (live !== undefined) {
      setSlashAnswer({ ...live, draft: next });
    } else {
      composerDraft.edit(next);
      restorePastesRef.current(liveInput());
    }
  }, [composerDraft, liveInput]);
  const stableComposerSubmit = useCallback((text: string, options?: ComposerSubmitOptions) => {
    submitRef.current(text, options);
  }, []);
  const stableQuestionSubmit = useCallback((text: string) => {
    const qid = slashQuestionIdRef.current;
    if (qid !== undefined) submitQuestionRef.current(qid, text);
  }, []);
  const stableHistorySearchActive = useCallback((active: boolean) => {
    searchActiveRef.current = active;
  }, []);
  const stableEscapeConsumed = useCallback(() => {
    composerEscAtRef.current = Date.now();
  }, []);
  const stableQuickHelp = useCallback(() => setQuickHelpOpen(true), []);
  const stablePasteCollapsed = useCallback((paste: CollapsedPaste) => {
    if (liveSlashAnswer() === undefined) {
      composerDraft.setPastes([...composerDraft.pastes(), paste].slice(-PASTE_LEDGER_MAX));
    }
  }, [composerDraft]);
  const historySearchBinding = useMemo(() => resolvedKeymap.get("history-search"), [resolvedKeymap]);
  const clipboardBinding = useMemo(() => resolvedKeymap.get("clipboard-paste"), [resolvedKeymap]);

  const messagesEmpty = state.messages.length === 0;
  const brandingHeader = useMemo(() => (
    <Box marginBottom={1} flexDirection="column">
      {effectiveStatus.gateway !== undefined ? (
        <GatewayStatusHeader theme={theme} status={effectiveStatus} columns={cols} />
      ) : null}
      {/* The "try" quick-start is an EMPTY-STATE affordance: always shown in the scrollback hero (it scrolls away),
          but in fixed-height fullscreen only while idle, so an active conversation keeps a compact header. */}
      <Branding
        theme={theme}
        model={state.status.model}
        {...(remoteIdentity === undefined && state.status.branch !== undefined ? { branch: state.status.branch } : {})}
        sandbox={state.status.sandbox}
        {...(remoteIdentity === undefined ? { cwd: workspaceRoot ?? process.cwd() } : {})}
        columns={cols}
        tips={remoteIdentity === undefined}
        quickStart={remoteIdentity === undefined && (!fullscreen || messagesEmpty)}
        mark={(resolveSkin(skinName) ?? resolveSkin(DEFAULT_SKIN_NAME)!).mark}
        wordmark={(resolveSkin(skinName) ?? resolveSkin(DEFAULT_SKIN_NAME)!).wordmark}
      />
      {remoteOrigin !== undefined ? (
        <Text color={theme.muted}>{`remote origin: ${remoteOrigin} | managed inventory read-only`}</Text>
      ) : null}
    </Box>
  ), [
    effectiveStatus,
    cols,
    remoteIdentity,
    state.status.model,
    state.status.branch,
    state.status.sandbox,
    workspaceRoot,
    fullscreen,
    messagesEmpty,
    skinName,
    remoteOrigin,
    theme,
  ]);

  // W4-02 — the open configurator's built props (theme/skin/spinner picker), or undefined when none is
  // open; keeps the overlay mount below a thin branch in the ternary chain.
  const activeConfigurator = configurator !== undefined ? buildConfigurator(configurator) : undefined;

  return (
    // R3 — full-screen app mode: a fixed-height root with a bounded auto-scroll transcript (justifyContent
    // flex-end + overflow hidden clips the OLDEST and pins the newest at the bottom — the live region + composer
    // + status stay pinned below). Default (scrollback) keeps the proven Ink <Static> native-scrollback transcript.
    <Box ref={liveBudget.rootRef} flexDirection="column" {...(fullscreen ? { height: Math.max(8, rows) } : {})}>
      {fullscreen ? (
        <>
          {fullscreenTrustCeremony || compactFullscreen ? null : (
            // F35 — the header never shrinks while the transcript viewport has a row to give; past that it is
            // clipped from the bottom (whole rows), never squashed onto fewer rows by Yoga.
            <Box flexDirection="column" flexShrink={1} overflowY="hidden">
              <Box flexDirection="column" flexShrink={0}>{brandingHeader}</Box>
            </Box>
          )}
          {/* The transcript is BOTTOM-aligned so the conversation grows up from just above the composer — real
              chat-app behavior. The alt-screen has no native scrollback, so PageUp/PageDown and the wheel scroll it
              a row at a time; the hints show how much is hidden above/below. */}
          <FullscreenTranscript
            theme={theme}
            window={fsTranscript.window}
            regionRef={liveBudget.windowRef}
            viewportRef={fsTranscript.viewportRef}
            contentRef={fsTranscript.contentRef}
            columns={cols}
            progressGrouping={progressGrouping}
            {...(verbose ? { outputMax: 1000 } : {})}
            {...(plain ? { plain: true } : {})}
          />
        </>
      ) : (
        <Transcript
          theme={theme}
          messages={state.messages}
          columns={cols}
          resetKey={transcriptKey}
          progressGrouping={progressGrouping}
          {...(verbose ? { outputMax: 1000 } : {})}
          {...(plain ? { plain: true } : {})}
          header={brandingHeader}
        />
      )}

      {/* F16 — the region's chrome sits in two groups that never shrink, so under the root's hard row cap
          (scrollback) only the live block between them gives way, and in the fixed-height full-screen root
          only the transcript viewport does (F35: a shrinking group squashed its rows onto each other). Column
          boxes without padding lay out exactly like their children did as direct children of the root; the
          children keep the root's indentation so the grouping does not re-indent (and conflict with) every overlay. */}
      <Box flexDirection="column" flexShrink={0}>
      {!fullscreenTrustCeremony && state.status.managed !== undefined && (
        <Box flexDirection="column" marginTop={1} paddingLeft={2}>
          <Text color={theme.accent}>{`managed · ${state.status.managed.runStatus ?? "active"}${state.status.managed.phase !== undefined ? ` · ${safeTuiText(state.status.managed.phase)}` : ""}`}</Text>
          {!compactFullscreen ? (
            <>
              {state.status.managed.currentTool !== undefined && <Text color={theme.dim}>{`tool · ${safeTuiText(state.status.managed.currentTool)}`}</Text>}
              {state.status.managed.browser !== undefined && <Text color={theme.dim}>{`browser · ${safeTuiText(state.status.managed.browser.label)} · ${safeTuiText(state.status.managed.browser.href)}`}</Text>}
              {state.status.managed.artifacts.map((artifact) => (
                <Text key={artifact.id} color={theme.dim}>{`artifact · ${safeTuiText(artifact.label)} · ${artifact.sha256.slice(0, 12)} · ${safeTuiText(artifact.href)}`}</Text>
              ))}
              {(state.status.managed.pendingAttachments ?? []).map((attachment) => (
                <Text key={`pending-${attachment.itemId}`} color={theme.dim}>{`attachment staged · ${safeTuiText(attachment.itemId)}`}</Text>
              ))}
              {(state.status.managed.attachmentManifest ?? []).map((attachment) => (
                <Text key={`attachment-${attachment.itemId}-${attachment.hash}`} color={theme.dim}>{`attachment · ${safeTuiText(attachment.title)} · ${attachment.hash.slice(0, 12)}${attachment.mediaType !== undefined ? ` · ${safeTuiText(attachment.mediaType)}` : ""}`}</Text>
              ))}
              {(state.status.managed.sources ?? []).map((source) => (
                <Text key={`${source.via}-${source.url}`} color={theme.dim}>{`source · ${safeTuiText(source.title)} · ${safeTuiText(source.url)}`}</Text>
              ))}
              {state.status.managed.taskTree !== undefined && <Text color={theme.dim}>{`task tree · ${safeTuiText(state.status.managed.taskTree.label)}${state.status.managed.taskTree.integrity !== undefined ? ` · ${safeTuiText(state.status.managed.taskTree.integrity)}` : ""} · ${safeTuiText(state.status.managed.taskTree.href)}`}</Text>}
              {state.status.managed.evidence !== undefined && <Text color={theme.dim}>{`evidence · ${safeTuiText(state.status.managed.evidence.label)}${state.status.managed.evidence.verified !== undefined ? ` · ${state.status.managed.evidence.verified ? "verified" : "unverified"}` : ""} · ${safeTuiText(state.status.managed.evidence.href)}`}</Text>}
            </>
          ) : null}
        </Box>
      )}

      {state.societyTree?.rootId !== undefined && (
        // CALM-B — the DEFAULT society view is now ONE quiet line (SocietySummaryLine); the per-member
        // detail lives on demand in the ⌃A Society Watch overlay. OMEGA_SOCIETY_TREE keeps the always-on
        // full multi-line panel for power/debug (`=nested` → the structural tree, else the unified view),
        // set apart in the bordered highlight panel it always used.
        env?.OMEGA_SOCIETY_TREE !== undefined ? (
          <Box flexDirection="column" marginTop={1} marginBottom={1}>
            <Box borderStyle="round" borderColor={theme.highlight} paddingX={1} flexDirection="column" backgroundColor={theme.panel}>
              {env?.OMEGA_SOCIETY_TREE === "nested"
                ? <SocietyTreePanel theme={theme} tree={state.societyTree} />
                : <SocietyActivityPanel theme={theme} tree={state.societyTree} frames={spinnerFrames} motion={motionLevel} maxRows={streamingBodyLineBudget} />}
            </Box>
          </Box>
        ) : (
          <SocietySummaryLine theme={theme} tree={state.societyTree} motion={motionLevel} />
        )
      )}

      {workflowReceiptPanelVisible ? (
        <Box flexDirection="column" marginTop={1} marginBottom={1}>
          <WorkflowReceiptPanel theme={theme} receipt={workflowReceipt} />
        </Box>
      ) : workflowReceiptLine !== undefined ? (
        <Box marginTop={1} paddingLeft={2}>
          <Text color={workflowReceiptLine.tone === "warn" ? theme.warn : theme.muted}>{workflowReceiptLine.label}</Text>
        </Box>
      ) : null}
      </Box>{/* end of the chrome group above the live block */}

      <LiveStreamingRegion
        liveStreamStore={liveStreamStore}
        liveRef={liveBudget.liveRef}
        theme={theme}
        tools={state.tools}
        settledRun={state.toolRun}
        verbose={verbose}
        frames={spinnerFrames}
        motion={activeApproval !== undefined ? "off" : motionLevel}
        columns={cols}
        maxRows={liveBudget.maxRows}
        fullscreen={fullscreen}
        progressGrouping={progressGrouping}
        activityLine={activityLineShown}
      />

      {/* F16 — the chrome group below the live block (see the group above); it closes after the crew strip. */}
      <Box flexDirection="column" flexShrink={0}>
      {/* The live activity line stays for the WHOLE busy period, streaming included: phase, elapsed, tokens, retry
          countdowns and "no data for N s" (components/WorkingIndicator.tsx). R20 — the live society panel IS the working
          indicator, so the line steps aside while it's up. M10K-012 — also after the final answer settles (`finalizing`). */}
      <LiveWorkingIndicator
        liveStreamStore={liveStreamStore}
        activityLineShown={activityLineShown}
        fallbackLabel={state.status.statusLabel}
        tools={state.tools}
        theme={theme}
        frames={spinnerFrames}
        motion={motionLevel}
        columns={cols}
        buildActivity={(input) => liveActivity.handle.source(input)}
      />

      {approvalHeldBehind && activeApproval !== undefined ? (
        <ApprovalWaitingBanner theme={theme} request={activeApproval} pendingCount={state.approvals.length} columns={cols} />
      ) : null}

      {approvalShown && activeApproval !== undefined ? (
        <ApprovalOverlayWithDraft
          key={activeApproval.id}
          draftStore={composerDraft}
          baseRows={
            rows
              - (ctrlCExitHint ? 1 : 0)
              - (scheduleDaemonArmed ? 1 : 0)
              - (crewStrip !== undefined ? 1 : 0)
          }
          theme={theme}
          request={activeApproval}
          columns={cols}
          pendingCount={state.approvals.length}
          motion={motionLevel}
          submitting={activeApprovalSubmission?.submitting === true}
          {...(activeApprovalSubmission?.error !== undefined ? { error: activeApprovalSubmission.error } : {})}
          preempted={approvalPreempting}
          // flow-pager-approval-race — the pager's keys are letters: at a card over it they are pager
          // keys, never draft text or a decision; its `q` closes the pager underneath.
          coversPager={pagerOpen}
          onClosePager={() => setPagerSource(undefined)}
          {...(approvalTimeoutMs !== undefined ? { timeoutMs: approvalTimeoutMs } : {})}
          onDecide={(decision, cause) => decideApproval(activeApproval, decision, cause)}
          onInterrupt={() => interruptFromApproval(activeApproval)}
          onAbandonSubmit={() => {
            const decision = activeApprovalSubmission?.decision ?? "deny";
            approvalSubmission.release(activeApproval.id, approvalReleaseReason(decision, "user", 0));
          }}
          // The auto-deny TIMER fires regardless of /motion, but with motion off the countdown is
          // frozen — so without this receipt the deny lands with no visible cause. The transcript
          // line does not ride the motion tick; it prints the moment the clock decides.
          onAutoDeny={() => dispatch({ type: "system", text: "⏱ auto-denied after timeout — nothing ran. Re-run and answer the prompt to approve." })}
          // T4 — the overlay replaces the composer, so a sentence typed while an approval is parked
          // used to be destroyed by it (and its letters used to make the security decision). Stray
          // typing now accumulates into the draft, which is waiting once the approval clears.
          onStrayInput={captureOverlayDraft}
        />
      ) : termsCard !== undefined ? (
        // X03 — asked here, over the wizard and every menu, before anything says a browser is opening.
        <SubscriptionTermsCard
          theme={theme}
          vendor={termsCard.request.vendor}
          notice={termsCard.request.notice}
          onAccept={() => { setTermsCard(undefined); termsCard.answer(true); }}
          onDecline={() => { setTermsCard(undefined); termsCard.answer(false); }}
        />
      ) : state.showCommandPalette ? (
        <CommandPalette
          theme={theme}
          commands={commandEntries}
          columns={cols}
          onSelect={(command) => {
            dispatch({ type: "showCommandPalette", show: false });
            if (slashCommandOpensArgumentComposer(command)) {
              composerDraft.stageCommand(`${command.name} `);
            } else {
              submitWizardCommand(command.name);
            }
          }}
          onCancel={() => dispatch({ type: "showCommandPalette", show: false })}
        />
      ) : trustCeremonyOpen && trustCeremony !== undefined && !authOverlayOpen && !apiKeyOverlayOpen && mcpSecretEnvVar === undefined ? (
        // W3-05 — the directory trust card. TUI-B08 (X16): asked FIRST, ahead of the setup wizard (it used to
        // wait behind it, so a new user met two stacked cards and answered setup before trust). It still yields
        // to an open secret prompt (auth, API key, MCP secret): preempting one would route a half-typed key into
        // the draft. Gates the composer (overlayActive) until the user decides (decideDirectoryTrust).
        <TrustPrompt
          theme={theme}
          ceremony={trustCeremony} rows={rows} inventory={trustInventory} maxInventoryRows={Math.max(2, rows - 17)}
          columns={cols}
          onDecide={decideDirectoryTrust}
          {...(trustCommand !== undefined ? { current: trustCommand.current, opensOn: trustCommand.opensOn, saved: trustCommand.saved } : { opensOn: launchTrustOpensOn })}
          // T4b — the card REPLACES the composer, exactly like the approval overlay, so without this the
          // sentence the user is typing is destroyed by the prompt that interrupted them. The prompt's own
          // hint promises "your typing is kept for your next message"; this is the wiring that keeps it.
          onStrayInput={(text) => setInput((draft) => draft + text)}
        />
      ) : state.onboarding && slashQuestion === undefined && !authOverlayOpen && !apiKeyOverlayOpen && mcpSecretEnvVar === undefined ? (
        <OnboardingWizard
          theme={theme}
          columns={cols}
          rows={rows}
          options={state.modelOptions}
          connectors={connectors}
          {...(remoteOrigin !== undefined ? { remoteOrigin } : {})}
          {...(onboardingNotice !== undefined ? { notice: onboardingNotice } : {})}
          onStepChange={() => setOnboardingNotice(undefined)}
          {...(wizardStateRef.current !== undefined ? { initialState: wizardStateRef.current } : {})}
          onStateChange={(next) => { wizardStateRef.current = next; }}
          onStrayInput={captureOverlayDraft}
          onCommand={submitWizardCommand}
          onPickModel={(vendor) => {
            // TUI-B06 (FR-03): a provider with no key opens the key field for it; saving the key completes
            // setup with it (the API-key overlay's onboarding path below).
            if (controller.signInRefusal === undefined && controller.loginApiKey !== undefined && modelPickNeedsApiKey(state.modelOptions.find((o) => o.vendor === vendor))) {
              setApiKeyPick({ vendor });
              setApiKeyOverlayOpen(true);
              return;
            }
            // .catch: a rejected completion must never float into an unhandledRejection — show the
            // failure inside the wizard (transient notice, cleared on the next step) instead.
            void completeOnboardingModel(vendor).catch(() => {
              setOnboardingNotice(safeTuiError("TUI-PROVIDER-002", "Provider setup"));
            });
          }}
          onAddConnector={(id) => {
            void Promise.resolve(controller.addConnector?.(id)).then((result) => {
              setConnectors(controller.listConnectors?.() ?? []);
              setOnboardingNotice(result?.note ?? (result?.ok ? "Connector saved." : "Connector was not saved."));
            }).catch(() => { setOnboardingNotice("Connector setup could not be saved. Try again."); });
          }}
          onInit={() => {
            // `/init` is a registry command. `controller.submit` would have sent the literal text
            // "/init" to the model as a chat turn; the backend-slash path runs the real command.
            runBackendSlash("/init");
          }}
          onFinish={() => {
            const configured = state.modelOptions.find((o) => o.configured);
            setOnboardingNotice(undefined);
            dispatch({ type: "onboarding", show: false });
            // W1-11 (finding 27) — finishing on the LAST step (Enter or `s`) is an explicit exit
            // exactly like Esc: persist the decline so a keyless finish never re-opens the wizard
            // on every launch. A configured finish already carries `setup.completedAt` (stamped
            // when the model was picked); the dismissal write preserves it.
            const finishSaved = persistOnboardingDecline();
            if (configured === undefined) {
              dispatch({ type: "system", text: finishSaved
                ? "setup closed — won't auto-open again (reopen anytime: /getstarted). no AI model connected yet — /login connects one (about a minute)."
                : "no AI model connected yet — /login connects one (about a minute)." });
            }
          }}
          onQuickStart={() => {
            // Express path: adopt the best already-configured model and drop straight into chat.
            // (The wizard only offers this when a configured model exists; this guard is a fallback.)
            const pick = pickQuickStartModelOption(state.modelOptions);
            if (pick === undefined) {
              dispatch({ type: "system", text: "no AI model is connected yet — press L to log in (about a minute)." });
              return;
            }
            void completeOnboardingModel(pick.vendor).then((ok) => {
              if (ok) {
                setOnboardingNotice(undefined);
                dispatch({ type: "onboarding", show: false });
              }
            }).catch(() => {
              setOnboardingNotice(safeTuiError("TUI-PROVIDER-002", "Provider setup"));
            });
          }}
          onLogin={() => setAuthOverlayOpen(true)}
          onSkip={remoteIdentity !== undefined
            ? () => {
                setOnboardingNotice(undefined);
                dispatch({ type: "onboarding", show: false });
              }
            : closeOnboardingWithRecap}
        />
      ) : insufficientCredits !== undefined ? (
        <InsufficientCreditsCard
          theme={theme}
          info={insufficientCredits}
          columns={cols}
          onDismiss={() => setInsufficientCredits(undefined)}
          onSwitchByok={() => {
            setInsufficientCredits(undefined);
            setAuthOverlayOpen(true);
          }}
          onRefreshCredits={() => {
            const current = loadGatewayAuth(env) ?? gatewayAuth;
            if (!current) {
              setInsufficientCredits(undefined);
              return;
            }
            void loadGatewayClient().then((gw) => gw.fetchGatewayCredits({ gatewayUrl: current.gatewayUrl, accessToken: current.accessToken }))
              .then((credits) => {
                updateStoredGatewayBalance({ balanceUsd: credits.balanceUsd, monthlySpendUsd: credits.monthlySpendUsd }, env);
                setGatewayAuth((prev) =>
                  prev !== undefined ? { ...prev, cachedBalanceUsd: credits.balanceUsd } : prev
                );
                if (credits.balanceUsd > 0) {
                  setInsufficientCredits(undefined);
                  setCreditsOverlay(credits);
                } else {
                  setInsufficientCredits((prev) => (prev !== undefined ? { ...prev, balanceUsd: credits.balanceUsd } : undefined));
                }
              })
              .catch(() => undefined);
          }}
        />
      ) : creditsOverlay !== undefined ? (
        <Suspense fallback={null}><GatewayCreditsCard
          theme={theme}
          accountLabel={gatewayAuth?.user.email ?? "account"}
          orgName={gatewayAuth?.org.name ?? "Future AGI Workspace"}
          credits={creditsOverlay}
          sessionSpendUsd={gatewayBillingSnap.sessionSpendUsd}
          columns={cols}
          onClose={() => setCreditsOverlay(undefined)}
          onRefresh={() => {
            const current = loadGatewayAuth(env) ?? gatewayAuth;
            if (!current) return;
            void loadGatewayClient().then((gw) => gw.fetchGatewayCredits({ gatewayUrl: current.gatewayUrl, accessToken: current.accessToken }))
              .then((credits) => {
                updateStoredGatewayBalance({ balanceUsd: credits.balanceUsd, monthlySpendUsd: credits.monthlySpendUsd }, env);
                setCreditsOverlay(credits);
              })
              .catch(() => undefined);
          }}
        /></Suspense>
      ) : gatewayModelPicker !== undefined ? (
        <Suspense fallback={null}><GatewayModelPicker
          theme={theme}
          models={gatewayModelPicker.models}
          currentModel={state.status.model}
          loading={gatewayModelPicker.loading}
          columns={cols}
          connectedProviders={listProviderSummaries(env)}
          activeProvider={loadAuthKeyring(env).activeProvider}
          {...(gatewayModelPicker.initialQuery !== undefined ? { initialQuery: gatewayModelPicker.initialQuery } : {})}
          onSelect={(chosen) => {
            setGatewayModelPicker(undefined);
            updateStoredGatewayBalance({ defaultModel: chosen.id }, env);
            setGatewayAuth((prev) => (prev !== undefined ? { ...prev, defaultModel: chosen.id } : prev));
            controller.dispatchSlash?.(`/model ${chosen.id}`);
            dispatch({ type: "system", text: `✓ Switched Gateway model to ${chosen.id} (${chosen.provider}).` });
          }}
          onCancel={() => setGatewayModelPicker(undefined)}
        /></Suspense>
      ) : subscribeOverlay !== undefined ? (
        <Suspense fallback={null}><SubscribeCardOverlay
          theme={theme}
          data={subscribeOverlay}
          columns={cols}
          onClose={() => setSubscribeOverlay(undefined)}
          onRefresh={() => {
            const current = loadGatewayAuth(env) ?? gatewayAuth;
            if (!current) return;
            void loadGatewayClient().then((gw) => gw.fetchGatewayCredits({ gatewayUrl: current.gatewayUrl, accessToken: current.accessToken }))
              .then((live) => {
                updateStoredGatewayBalance({ balanceUsd: live.balanceUsd, monthlySpendUsd: live.monthlySpendUsd }, env);
                setSubscribeOverlay((prev) =>
                  prev !== undefined
                    ? { ...prev, activePlan: live.plan || prev.activePlan, balanceUsd: live.balanceUsd, monthlySpendUsd: live.monthlySpendUsd }
                    : undefined
                );
              })
              .catch(() => undefined);
          }}
        /></Suspense>
      ) : migrateOverlay !== undefined ? (
        <Suspense fallback={null}><MigrateWizardOverlay
          theme={theme}
          plan={migrateOverlay.plan}
          columns={cols}
          {...(migrateOverlay.statusMessage !== undefined ? { statusMessage: migrateOverlay.statusMessage } : {})}
          {...(migrateOverlay.lastBackupId !== undefined ? { lastBackupId: migrateOverlay.lastBackupId } : {})}
          onDryRun={() => {
            void loadMigrate().then((mig) => {
              const dry = mig.applyMigrationPlan(migrateOverlay.plan, { dryRun: true });
              setMigrateOverlay((prev) => (prev !== undefined ? { ...prev, statusMessage: `ℹ ${dry.summary}` } : undefined));
            });
          }}
          onApply={() => {
            void loadMigrate().then((mig) => {
              const applied = mig.applyMigrationPlan(migrateOverlay.plan, { dryRun: false });
              setMigrateOverlay((prev) =>
                prev !== undefined
                  ? {
                      ...prev,
                      statusMessage: `✓ ${applied.summary}`,
                      ...(applied.backupId !== undefined ? { lastBackupId: applied.backupId } : {})
                    }
                  : undefined
              );
              dispatch({ type: "system", text: `✓ ${applied.summary}` });
            });
          }}
          onRollback={() => {
            const root = workspaceRoot ?? process.cwd();
            void loadMigrate().then((mig) => {
              const rolled = mig.rollbackMigration(root, migrateOverlay.lastBackupId);
              setMigrateOverlay((prev) =>
                prev !== undefined
                  ? { ...prev, statusMessage: rolled.ok ? `✓ ${rolled.summary}` : `Rollback: ${rolled.summary}` }
                  : undefined
              );
              dispatch({ type: "system", text: rolled.ok ? `✓ ${rolled.summary}` : `Rollback: ${rolled.summary}` });
            });
          }}
          onClose={() => setMigrateOverlay(undefined)}
        /></Suspense>
      ) : authProvidersOverlay !== undefined ? (
        <Suspense fallback={null}><AuthProvidersOverlay
          theme={theme}
          providers={listProviderSummaries(env)}
          activeProvider={loadAuthKeyring(env).activeProvider}
          columns={cols}
          {...(authProvidersOverlay.statusMessage !== undefined ? { statusMessage: authProvidersOverlay.statusMessage } : {})}
          onSwitch={(pid) => {
            const res = switchActiveProvider(pid, env);
            if (!res.ok) {
              setAuthProvidersOverlay({ statusMessage: res.error ?? `Unable to switch to ${pid}` });
              return;
            }
            // `future-agi` is the persisted keyring name for the live `gateway` backend. The
            // controller owns the actual session rebind; changing auth.json alone only affects
            // sessions created later.
            const liveVendor = pid === "future-agi" ? "gateway" : pid;
            if (controller.switchModel === undefined) {
              setAuthProvidersOverlay({
                statusMessage: `✓ Active provider set to ${pid}; applies to new sessions (current session unchanged)`
              });
              return;
            }
            void controller.switchModel(liveVendor).then((result) => {
              setAuthProvidersOverlay({
                statusMessage: result.ok
                  ? `✓ Active provider switched to ${pid} for this session`
                  : `${pid} saved for new sessions; current session unchanged: ${safeTuiText(result.reason)}`
              });
            }).catch((error: unknown) => {
              const reason = error instanceof Error ? error.message : String(error);
              setAuthProvidersOverlay({
                statusMessage: `${pid} saved for new sessions; current session unchanged: ${safeTuiText(reason)}`
              });
            });
          }}
          onRefresh={(pid) => {
            void refreshProviderTokenIfNeeded({ provider: pid, force: true, ...(env !== undefined ? { env } : {}) })
              .then((r) => {
                setAuthProvidersOverlay({
                  statusMessage: r.refreshed ? `✓ Refreshed OAuth token for ${pid}` : `ℹ ${pid}: ${r.reason ?? "up to date"}`
                });
              })
              .catch((err) => {
                const msg = err instanceof Error ? err.message : String(err);
                setAuthProvidersOverlay({ statusMessage: `Refresh failed: ${safeTuiText(msg)}` });
              });
          }}
          onRemove={(pid) => {
            const res = removeProviderCredential(pid, env);
            if (pid === "future-agi") setGatewayAuth(undefined);
            setAuthProvidersOverlay({
              statusMessage: res.removed
                ? `✓ Removed ${pid} from ~/.omega/auth.json (active: ${res.activeProvider})`
                : `${pid} was not connected`
            });
          }}
          onClose={() => setAuthProvidersOverlay(undefined)}
        /></Suspense>
      ) : toolsExplorer !== undefined ? (
        <Suspense fallback={null}><ToolsExplorerOverlay
          theme={theme}
          tools={toolsExplorer.tools}
          totalCatalogCount={toolsExplorer.total}
          loading={toolsExplorer.loading}
          columns={cols}
          {...(toolsExplorer.initialQuery !== undefined ? { initialQuery: toolsExplorer.initialQuery } : {})}
          onQueryChange={(nextQuery) => {
            const current = loadGatewayAuth(env) ?? gatewayAuth;
            const baseGatewayUrl = current?.gatewayUrl ?? env?.["OMEGA_GATEWAY_URL"];
            if (!baseGatewayUrl) return;
            void loadGatewayClient().then((gw) => gw.searchGatewayTools({
              gatewayUrl: baseGatewayUrl,
              ...(current?.accessToken !== undefined ? { accessToken: current.accessToken } : {}),
              query: nextQuery,
              limit: 40
            }))
              .then((res) => {
                setToolsExplorer((prev) =>
                  prev !== undefined ? { ...prev, tools: res.tools, total: res.total, loading: false } : undefined
                );
              })
              .catch(() => undefined);
          }}
          onSelect={(tool) => {
            setToolsExplorer(undefined);
            dispatch({ type: "system", text: `⚡ ${tool.name} [${tool.connector}] — ${tool.description}` });
          }}
          onClose={() => setToolsExplorer(undefined)}
        /></Suspense>
      ) : state.showModelPicker ? (
        <ModelPicker
          theme={theme}
          options={state.modelOptions}
          // F31 — `vendor` names the picker row; `providerId` is a provider INSTANCE id (the model id on
          // the OpenAI route), kept only as the fallback for controllers that do not report a vendor.
          // The implicit fallback is not a bound model: start at entry 1 even though echo is
          // selectable (CT-14). Explicit bindings still open on the current vendor (F31).
          currentVendor={state.status.keylessFallback === true ? "" : (state.status.vendor ?? state.status.providerId ?? "")}
          currentModel={state.status.model}
          autoModel={state.status.autoModel === true}
          {...(controller.setAutoModel !== undefined ? {
            onSelectAuto: () => {
              dispatch({ type: "showModelPicker", show: false });
              controller.setAutoModel!(state.status.autoModel !== true);
            }
          } : {})}
          onSelect={(vendor) => {
            dispatch({ type: "showModelPicker", show: false });
            pickModelOrAskForKey(vendor);
          }}
          onSelectModel={(vendor, modelId) => {
            dispatch({ type: "showModelPicker", show: false });
            if (/custom model id/i.test(modelId)) {
              // The sentinel row: prefill `/model <vendor> ` so the operator types just the id — the
              // typed form switches directly (model-query.ts) instead of reopening this picker.
              setInput(`/model ${vendor} `);
              return;
            }
            // Prefer the live controller's cross-vendor switch. The backend `/model` command can only switch
            // inside the backend this process launched with, so it is now only an old-controller fallback.
            pickModelOrAskForKey(vendor, modelId);
          }}
          onLogin={() => {
            // Hermes-style "log in" from the picker → open the method menu (reuse · browser OAuth · API key).
            dispatch({ type: "showModelPicker", show: false });
            setAuthOverlayOpen(true);
          }}
          // The "↻ refresh model list" row: refresh now, keep the picker open, and put the outcome in the transcript too.
          onRefresh={() => runModelListRefresh(dispatch, () => controller.refreshModelOptions?.())}
          // F31 / F26 — Enter on the model the list opened on, or Esc out of it, changes nothing: no
          // rebind, no "saved for this project" write — and says so in one line, like /theme does.
          onKeep={(_vendor, modelId) => {
            dispatch({ type: "showModelPicker", show: false });
            dispatch({ type: "system", text: modelKeptLine(state.status, modelId) });
          }}
          onCancel={() => {
            dispatch({ type: "showModelPicker", show: false });
            dispatch({ type: "system", text: modelKeptLine(state.status, state.status.model) });
          }}
        />
      ) : sessionPickerOpen ? (
        <SessionPicker
          theme={theme}
          sessions={sessions}
          {...(controller.loadSessionTranscript !== undefined
            // W2-09: Ctrl+E peek reads the session's persisted transcript through the controller.
            ? { loadPeek: (id: string) => controller.loadSessionTranscript!(id) }
            : {})}
          onResume={(id) => {
            setSessionPickerOpen(false);
            resumeSessionInTui(id);
          }}
          onCancel={() => setSessionPickerOpen(false)}
        />
      ) : processPanelOpen ? (
        <Box flexDirection="column">
          <ProcessPanel
            theme={theme}
            processes={processes}
            {...(processSelId !== undefined ? { selectedId: processSelId } : {})}
            onCancel={(id) => {
              // W2-05 — same selected-row-only semantics as the `k` key (no interrupt fall-through).
              cancelProcessRow(id);
            }}
            onKey={handleProcessPanelKey}
          />
        </Box>
      ) : activeConfigurator !== undefined ? (
        // W4-02 — the live-preview configurator (`/theme` · `/skin` · spinner). Arrow to preview the
        // look live, Enter keeps + saves, Esc restores the value active when it opened. Its own clear
        // priority slot in the chain; user-initiated from an idle composer, so it never races the
        // approval/trust overlays below it.
        <Configurator
          theme={theme}
          title={activeConfigurator.title}
          options={activeConfigurator.options}
          currentName={activeConfigurator.currentName}
          onPreview={activeConfigurator.onPreview}
          onCommit={activeConfigurator.onCommit}
          onCancel={activeConfigurator.onCancel}
          maxRows={Math.max(5, rows - 10)}
          columns={cols}
        />
      ) : authOverlayOpen ? (
        <AuthOverlay
          theme={theme}
          columns={cols}
          {...(reusableLoginOfferLine !== undefined ? { reusableOffer: reusableLoginOfferLine } : {})}
          onCancel={() => {
            setAuthOverlayOpen(false);
            setApiKeyPick(undefined);
          }}
          onStrayInput={(text) => setInput((draft) => draft + text)}
          onChoose={(method: AuthMethod) => {
            setAuthOverlayOpen(false);
            // Enforce managed auth policy (forceLoginMethod, allowedLoginMethods, allowedProviders, forceOrgId).
            {
              const loadedManaged = loadManagedSettings(env);
              if (loadedManaged.failClosed === true) {
                const refusal = `Login blocked by managed settings: managed settings failed closed (${loadedManaged.errors.join("; ") || "malformed admin file"}).`;
                dispatch({ type: "system", text: refusal });
                if (state.onboarding) setOnboardingNotice(refusal);
                return;
              }
              const mappedMethod: ManagedLoginMethod = method === "gateway"
                ? "gateway"
                : oauthMethodToVendor(method) !== undefined || method === "claude-code" || method === "reuse"
                  ? "oauth-browser"
                  : "api-key";
              const mappedProvider = oauthMethodToVendor(method) ?? (method === "browser-anthropic" || method === "claude-code" ? "anthropic" : method === "gateway" ? "future-agi" : undefined);
              const orgId = (env ?? process.env)["OMEGA_ORG_ID"]?.trim();
              const managedCheck = checkManagedLoginPolicy(loadedManaged.settings, {
                method: mappedMethod,
                ...(mappedProvider !== undefined ? { provider: mappedProvider } : {}),
                ...(orgId !== undefined && orgId.length > 0 ? { orgId } : {})
              });
              if (!managedCheck.allowed) {
                const refusal = `Login blocked by managed settings: ${managedCheck.reason}`;
                dispatch({ type: "system", text: refusal });
                if (state.onboarding) setOnboardingNotice(refusal);
                return;
              }
            }
            // Refuse before every action, including the Console and API-key overlay.
            if (controller.signInRefusal !== undefined) {
              const refusal = signInFailureText(controller.signInRefusal, "Signing in is not available in this session.");
              dispatch({ type: "system", text: refusal });
              if (state.onboarding) setOnboardingNotice(refusal);
              return;
            }
            // A failed method must never cost progress: during onboarding the method menu re-opens
            // (the wizard underneath keeps its step) with one plain line about what happened.
            const reopenAfterFailure = (what: string): void => {
              if (state.onboarding) {
                dispatch({ type: "system", text: `${what} Pick another way to connect below.` });
                setAuthOverlayOpen(true);
              } else {
                dispatch({ type: "system", text: `${what} /login to try another way.` });
              }
            };
            // When the session opened in startup-failure state ([TUI-STARTUP-001]), switching models
            // is refused because no session ever started; recover in-place via retryStart(vendor) just
            // like the API-key /login flow does.
            const recoverOrSwitchAfterAuth = async (
              vendor: string | undefined,
              startText: string,
              switchText: string
            ): Promise<void> => {
              if (vendor !== undefined && controller.hasStartupFailure?.()) {
                if (controller.retryStart === undefined) {
                  dispatch({ type: "system", text: `✓ connected ${vendor}. Restart with \`omega chat --backend ${vendor}\`.` });
                  return;
                }
                dispatch({ type: "system", text: startText });
                try {
                  const restarted = await controller.retryStart(vendor);
                  if (restarted.ok) {
                    dispatch({ type: "system", text: `✓ session started with ${vendor}.` });
                  } else {
                    dispatch({ type: "system", text: safeTuiText(restarted.reason ?? `Connected ${vendor}, but startup still failed.`) });
                  }
                } catch {
                  dispatch({ type: "system", text: safeTuiError("TUI-STARTUP-001", `Starting ${vendor}`) });
                }
                return;
              }
              dispatch({ type: "system", text: switchText });
              if (vendor !== undefined) { switchModelFromPicker(vendor); }
            };
            if (method === "reuse") {
              dispatch({ type: "system", text: "looking for a saved login on this machine…" });
              void controller.loginReuse?.(AUTH_MENU_REUSABLE_LOGINS).then(async (r) => {
                const completed = await completeTuiOnboardingAfterProviderAuth(controller, r, state.onboarding);
                if (completed?.ok) {
                  dispatch({ type: "onboarding", show: false });
                  dispatch({ type: "system", text: `✓ setup complete — reused your ${completed.vendor} login.` });
                  return;
                }
                if (completed !== undefined && !completed.ok) {
                  dispatch({ type: "system", text: signInFailureText(completed.reason, safeTuiError("TUI-PROVIDER-002", "Provider setup")) });
                  return;
                }
                if (r.ok) {
                  // 2026-07-14 fix: a successful login now AUTO-SWITCHES the active model to that vendor
                  // (owner report: "logged in to codex but the model didn't change"). Previously it only
                  // told the user to run /model themselves, so the session stayed on the old/echo model.
                  await recoverOrSwitchAfterAuth(
                    r.vendor,
                    `✓ logged in — reused your ${r.vendor} login. Starting session…`,
                    `✓ logged in — reused your ${r.vendor} login. Switching to it…`
                  );
                  return;
                }
                reopenAfterFailure(signInFailureText(r.reason, "No saved login found on this machine."));
              }).catch(() => {
                // No floating rejection: a failed reuse lookup gets the same recoverable copy as a
                // miss (and keeps onboarding progress), never Node's default crash.
                reopenAfterFailure(safeTuiError("TUI-AUTH-001", "Looking for a saved login"));
              });
            } else if (method === "browser-anthropic") {
              // Open the Anthropic Console's API-keys page, then the masked key overlay for a metered key.
              void Promise.resolve(controller.openAnthropicConsole?.()).then((opened) => {
                const where = opened?.url ?? "the Anthropic Console";
                dispatch({ type: "system", text: `opening ${where} in your browser — sign in there, create an API key (metered), then paste it below. A Claude subscription works through your local Claude Code binary: omega chat --backend claude-code (or omega code-worker chat --provider claude-code)` });
                setApiKeyOverlayOpen(true);
              }).catch(() => {
                reopenAfterFailure(safeTuiError("TUI-AUTH-001", "Opening the Anthropic Console"));
              });
            } else if (method === "claude-code") {
              if (controller.loginClaudeCode === undefined) {
                reopenAfterFailure("Claude Code sign-in is only available in live local chat. Run `omega login --reuse` in a terminal, then `omega chat --backend claude-code`.");
                return;
              }
              dispatch({ type: "system", text: "checking local Claude Code sign-in status (`claude auth status --json`)…" });
              void controller.loginClaudeCode().then(async (r) => {
                const completed = await completeTuiOnboardingAfterProviderAuth(controller, r, state.onboarding);
                if (completed?.ok) {
                  dispatch({ type: "onboarding", show: false });
                  dispatch({ type: "system", text: "✓ setup complete — connected to Claude Code (Claude subscription, no token stored)." });
                  return;
                }
                if (completed !== undefined && !completed.ok) {
                  dispatch({ type: "system", text: signInFailureText(completed.reason, safeTuiError("TUI-PROVIDER-002", "Provider setup")) });
                  return;
                }
                if (r.ok) {
                  await recoverOrSwitchAfterAuth(
                    r.vendor,
                    "✓ connected to Claude Code (Claude subscription). Starting session…",
                    "✓ connected to Claude Code (Claude subscription). Switching to claude-code…"
                  );
                  return;
                }
                reopenAfterFailure(signInFailureText(r.reason, "Claude Code sign-in check did not complete."));
              }).catch(() => {
                reopenAfterFailure(safeTuiError("TUI-AUTH-001", "Checking Claude Code sign-in"));
              });
            } else if (method === "gateway") {
              dispatch({
                type: "system",
                text: "Future AGI AI Gateway: run `omega login --device` or `omega login --api-key <key> --gateway-url <url>` in a terminal (or set AGENTCC_API_KEY) to route 39 frontier models with one key."
              });
            } else if (oauthMethodToVendor(method) !== undefined) {
              const vendor = oauthMethodToVendor(method)!;
              const name = CONNECT_OAUTH_PROVIDERS[vendor]?.label ?? vendor;
              // The vendor's own subscription/OAuth terms are acknowledged on a card first, and
              // "opening your browser" / device instructions appear only after acceptance. While the
              // browser or device step waits, one status line says so (with its elapsed time), and Esc or
              // `/login cancel` stops it; a cancelled or timed-out login says what happened in one line.
              // During setup the guide stands aside while the browser step waits (its own Esc would close
              // setup instead of stopping the login), and comes back unless the login completes setup.
              let waitingId: number | undefined;
              let setupStoodAside = false;
              const restoreSetup = (): void => {
                if (!setupStoodAside) return;
                setupStoodAside = false;
                setupStandsAsideRef.current = false;
                dispatch({ type: "onboarding", show: true });
              };
              void controller.loginOAuth?.(vendor, {
                confirmTerms: (request) => new Promise<boolean>((answer) => { setTermsCard({ request, answer }); }),
                onProceed: () => dispatch({ type: "system", text: `starting ${name} OAuth sign-in… complete authorization, then return here.` }),
                onWaiting: (info) => {
                  waitingId = pendingLogin.begin(info);
                  if (state.onboarding) {
                    setupStoodAside = true;
                    setupStandsAsideRef.current = true; // the guide keeps its step for when it comes back
                    dispatch({ type: "onboarding", show: false });
                  }
                }
              }).then(async (r) => {
                pendingLogin.end(waitingId);
                if (r.cancelled === true) {
                  restoreSetup();
                  dispatch({ type: "system", text: `${r.reason ?? "Login cancelled; nothing was stored."} /login to start again.` });
                  return;
                }
                if (r.timedOut === true) {
                  restoreSetup();
                  const what = r.reason ?? "The sign-in timed out; nothing was stored.";
                  if (state.onboarding) {
                    dispatch({ type: "system", text: `${what} Pick a way to try again below.` });
                    setAuthOverlayOpen(true);
                  } else {
                    dispatch({ type: "system", text: `${what} Type /login to try again (it starts a fresh sign-in), or use an API key.` });
                  }
                  return;
                }
                if (r.declined === true) {
                  // Declined on the card: back to the menu with one line, inside onboarding or not.
                  dispatch({ type: "system", text: `${r.reason ?? TERMS_DECLINED_LINE} Pick another way to connect below.` });
                  setAuthOverlayOpen(true);
                  return;
                }
                const completed = await completeTuiOnboardingAfterProviderAuth(controller, r, state.onboarding);
                if (completed?.ok) {
                  if (setupStoodAside) {
                    // Setup is done: the guide does not come back, and its kept step is dropped.
                    setupStoodAside = false;
                    setupStandsAsideRef.current = false;
                    wizardStateRef.current = undefined;
                  }
                  dispatch({ type: "onboarding", show: false });
                  dispatch({ type: "system", text: `✓ setup complete — logged in to ${completed.vendor} via OAuth.` });
                  return;
                }
                if (completed !== undefined && !completed.ok) {
                  restoreSetup();
                  dispatch({ type: "system", text: signInFailureText(completed.reason, safeTuiError("TUI-PROVIDER-002", "Provider setup")) });
                  return;
                }
                if (r.ok) {
                  await recoverOrSwitchAfterAuth(
                    r.vendor,
                    `✓ logged in to ${r.vendor} via OAuth. Starting session…`,
                    `✓ logged in to ${r.vendor} via OAuth. Switching to it…`
                  );
                  return;
                }
                restoreSetup();
                reopenAfterFailure(signInFailureText(r.reason, "OAuth login didn't complete."));
              }).catch(() => {
                pendingLogin.end(waitingId);
                restoreSetup();
                // No floating rejection: a failed OAuth flow lands on the same recoverable copy.
                reopenAfterFailure(safeTuiError("TUI-AUTH-001", "OAuth login"));
              });
            } else {
              // API key: open the secure masked-input overlay to paste a key (stored via the Connect store).
              setApiKeyOverlayOpen(true);
            }
          }}
        />
      ) : apiKeyOverlayOpen ? (
        <ApiKeyOverlay
          theme={theme}
          columns={cols}
          {...(apiKeyPick !== undefined ? { vendor: apiKeyPick.vendor } : {})}
          {...(apiKeyPick?.modelId !== undefined ? { switchTo: apiKeyPick.modelId } : {})}
          onCancel={() => {
            setApiKeyOverlayOpen(false);
            if (apiKeyPick !== undefined) {
              setApiKeyPick(undefined);
              dispatch({ type: "system", text: "no key saved — the model is unchanged." });
            }
          }}
          onSubmit={(vendor, key) => {
            const pick = apiKeyPick?.vendor === vendor ? apiKeyPick : undefined;
            setApiKeyPick(undefined);
            setApiKeyOverlayOpen(false);
            dispatch({ type: "system", text: `saving ${vendor} API key…` });
            void controller.loginApiKey?.(vendor, key).then(async (r) => {
              if (!r.ok && r.notice !== undefined) {
                // Not stored, and why (an anthropic key over a quarantined Claude subscription token).
                dispatch({ type: "system", text: r.notice });
                if (state.onboarding) setAuthOverlayOpen(true); // keep wizard progress — back to the method menu
                return;
              }
              const completed = await completeTuiOnboardingAfterProviderAuth(controller, r, state.onboarding);
              if (completed?.ok) {
                dispatch({ type: "onboarding", show: false });
                dispatch({ type: "system", text: `✓ setup complete — saved your ${completed.vendor} API key.` });
                return;
              }
              if (!r.ok && completed === undefined) {
                const why = signInFailureText(r.reason, safeTuiError("TUI-AUTH-002", "Saving the key"));
                if (state.onboarding) {
                  dispatch({ type: "system", text: `${why} Pick another way to connect below.` });
                  setAuthOverlayOpen(true); // keep wizard progress — back to the method menu
                } else {
                  dispatch({ type: "system", text: `${why} /login to try another way.` });
                }
                return;
              }
              if (completed !== undefined && !completed.ok) {
                dispatch({ type: "system", text: signInFailureText(completed.reason, safeTuiError("TUI-PROVIDER-002", "Provider setup")) });
                return;
              }
              // 2026-07-14 fix: key saved (outside onboarding) — auto-switch the active model to it (see reuse path).
              // TUI-B06: a key asked for by a /model pick switches to the model that was picked.
              // BUG-015: updating the API key for the CURRENT active vendor preserves the user's selected
              // model instead of resetting it back to the vendor default.
              if (controller.hasStartupFailure?.()) {
                dispatch({ type: "system", text: `✓ ${vendor} API key saved. Starting session…` });
                try {
                  const restarted = await controller.retryStart?.(vendor);
                  if (restarted?.ok) {
                    dispatch({ type: "system", text: `✓ session started with ${vendor}.` });
                  } else if (restarted !== undefined) {
                    dispatch({ type: "system", text: safeTuiText(restarted.reason ?? `Saved ${vendor} key, but startup still failed.`) });
                  }
                } catch {
                  dispatch({ type: "system", text: safeTuiError("TUI-STARTUP-001", `Starting ${vendor}`) });
                }
                return;
              }
              if (pick?.source === "login") {
                dispatch({ type: "system", text: `✓ ${vendor} API key saved. Your project model is unchanged (use /model ${vendor} to switch).` });
                return;
              }
              const activeVendorId = (state.status.vendor ?? state.status.providerId ?? "").toLowerCase();
              const preserveActiveModel =
                pick?.modelId === undefined &&
                state.status.keylessFallback !== true &&
                activeVendorId === vendor.toLowerCase() &&
                state.status.model.trim().length > 0 &&
                state.status.model !== "echo";
              const targetModelId = pick?.modelId ?? (preserveActiveModel ? state.status.model : undefined);
              const targetRequested = pick?.requestedName ?? (preserveActiveModel ? state.status.requestedModel?.name : undefined);
              dispatch({ type: "system", text: pick?.modelId !== undefined
                ? `✓ ${vendor} API key saved. Switching to ${pick.modelId}…`
                : preserveActiveModel
                  ? `✓ ${vendor} API key saved. Keeping ${targetModelId}…`
                  : `✓ ${vendor} API key saved. Switching to it…` });
              switchModelFromPicker(vendor, targetModelId, targetRequested);
            }).catch(() => {
              // No floating rejection: mirror the !r.ok failure copy so a store/IO throw reads the same.
              if (state.onboarding) {
                dispatch({ type: "system", text: `${safeTuiError("TUI-AUTH-002", "Saving the key")} Pick another way to connect below.` });
                setAuthOverlayOpen(true); // keep wizard progress — back to the method menu
              } else {
                dispatch({ type: "system", text: `${safeTuiError("TUI-AUTH-002", "Saving the key")} /login to try another way.` });
              }
            });
          }}
        />
      ) : mcpSecretEnvVar !== undefined ? (
        <McpSecretOverlay
          theme={theme}
          columns={cols}
          envVarName={mcpSecretEnvVar}
          onCancel={() => setMcpSecretEnvVar(undefined)}
          onSubmit={(value) => {
            const name = mcpSecretEnvVar;
            setMcpSecretEnvVar(undefined);
            // The write is synchronous file IO (mkdir + 0600 write): a read-only ~/.omega throws here,
            // inside the key handler. The receipt claims only what landed; the value is never echoed.
            try {
              controller.storeMcpSecret?.(name, value);
            } catch (error) {
              dispatch({ type: "system", text: safeTuiError("TUI-MCP-SECRET-001", `Storing the secret for ${name}`, error) });
              return;
            }
            dispatch({ type: "system", text: `✓ stored a secret for ${name}. It loads into the MCP server on the next start.` });
          }}
        />
      ) : elicitation !== undefined ? (
        // W3-02 — MCP elicitation form. Mounted after the approval overlay (same grammar). Submit
        // accepts, Ctrl-D declines, Esc cancels; the controller resolves the blocked server call,
        // records the decision in the durable permission queue, and prints the receipt.
        <ElicitationForm
          // Keyed by request: each form starts empty and DISARMED, never with the previous one's state.
          key={elicitation.id}
          theme={theme}
          request={elicitation}
          columns={cols}
          waitingCount={elicitations.length - 1}
          onSubmit={(content) => finishElicitation(elicitation.id, acceptElicitation(content))}
          onDecline={() => finishElicitation(elicitation.id, declineElicitation())}
          onCancel={() => finishElicitation(elicitation.id, cancelElicitation())}
          // The form replaces the composer mid-sentence; what the user was typing stays theirs.
          onStrayInput={(text) => setInput((draft) => draft + text)}
        />
      ) : pagerSource !== undefined ? (
        <TranscriptPager
          theme={theme}
          source={pagerSource}
          raw={rawMode}
          rows={Math.max(6, rows - 8)}
          onClose={() => setPagerSource(undefined)}
          onToggleRaw={() => setRawSourceMode((v) => !v)}
        />
      ) : quickHelpOpen ? (
        // W2-13 — the `?`-on-empty-composer sheet: state-aware keys (busy vs idle) + the commands
        // this user under-uses, from the live registry so nothing advertised is missing.
        <QuickHelp
          theme={theme}
          mode={composerBusy ? "busy" : "idle"}
          history={history}
          commands={commandEntries.map((e) => ({ name: e.name, summary: e.summary }))}
          columns={cols}
          keymap={resolvedKeymap}
          onClose={() => setQuickHelpOpen(false)}
          // The sheet opens only over an EMPTY composer, so what was typed becomes the draft.
          onType={(text) => setInput(text)}
        />
      ) : societyWatchOpen ? (
        // CALM-B — the ⌃A Society Watch drill-in: per-member subtask · tools · narration · join markers,
        // from the accumulated ledger. Same overlay grammar as the pager (bordered card, ↑↓/jk, q/Esc/⌃A).
        <Suspense fallback={null}><SocietyWatchOverlay
          theme={theme}
          ledger={societyWatch}
          motion={motionLevel}
          onClose={() => setSocietyWatchOpen(false)}
        /></Suspense>
      ) : (
        <>
          {queuedItems.length > 0 ? (
            <Box flexDirection="column" paddingLeft={1}>
              {/* I10/W1-03 — queue preview: WHAT will run next (in order), straight from the shared
                  active-turn queue (the ids are the ones /queue manages). */}
              {queuedItems.slice(0, 4).map((q, i) => (
                <Text key={q.id} color={theme.muted}>
                  ⏳ {i + 1}. {q.preview.length > Math.max(24, cols - 10) ? q.preview.slice(0, Math.max(21, cols - 13)) + "…" : q.preview}
                </Text>
              ))}
              <Text color={theme.muted}>   {formatQueuePreviewFooter(queuedItems.length, Math.min(4, queuedItems.length), steerController?.canSteerNow?.() ?? true)}</Text>
            </Box>
          ) : null}
          <Composer
          key={slashQuestion?.id ?? "composer"}
          theme={theme}
          // OMEGA-QA-003 — the footer advertises ⌃S only when a steer would actually register.
          modelTurnSteerable={steerController?.canSteerNow?.() ?? true}
          answeringQuestion={slashQuestion !== undefined}
          draftStore={composerDraft}
          uncontrolledDraft={slashQuestion === undefined}
          value={slashAnswer?.draft ?? ""}
          onChange={stableComposerChange}
          onSubmit={slashQuestion === undefined ? stableComposerSubmit : stableQuestionSubmit}
          onHistorySearchActive={stableHistorySearchActive}
          onEscapeConsumed={stableEscapeConsumed}
          {...(slashQuestion === undefined ? {
            history, commands: commandNames, commandEntries, unlistedCommandTokens,
            argumentChoices: modelArgSource(state.modelOptions, { vendor: state.status.vendor, model: state.status.model }),
            ...(messageDraft !== undefined ? { messageDraft } : {}),
            ...(controller.listPathEntries !== undefined ? { listPathEntries: controller.listPathEntries } : {}),
            onQuickHelp: stableQuickHelp,
            onPasteCollapsed: stablePasteCollapsed
          } : {})}
          readClipboard={readClipboard}
          slashArgChoiceOverrides={modelAwareSlashArgChoices(state.status)}
          vimEnabled={vimEnabled}
          {...(historySearchBinding !== undefined ? { historySearchBinding } : {})}
          {...(clipboardBinding !== undefined ? { clipboardBinding } : {})}
          attachmentsEnabled={slashQuestion === undefined && remoteIdentity === undefined}
          hardwareCursor={hardwareCursor}
          busy={composerBusy}
          columns={cols}
          placeholder={
            // OMEGA-QA-011 — an open question owns the composer. Saying "working… Esc to interrupt"
            // while the command is waiting on the user is the exact inversion of what is happening.
            slashQuestion !== undefined
              ? "type your answer · ⏎ submit · esc cancel"
              : composerBusy
              ? `working…${queuedCount > 0 ? ` (${queuedCount} queued)` : ""} Esc or Ctrl-C to interrupt`
              : addressee !== undefined
                ? `talking to ${addressee} · type a message (/talk all to clear)`
                : state.status.keylessFallback === true
                  ? "type a task, or /login to connect a model"
                  : "type a task, or /help"
          }
          />
          {/* W2-04 — the receipt-fed plan checklist, anchored under the prompt: statuses flip only
              on task-tree execution events (live) or persisted receipts (resume), never on prose. */}
          {todoModel !== undefined ? <TodoPanel theme={theme} model={todoModel} /> : null}
        </>
      )}

      {/* TUI-B08 (X16) — an overlay replaces the composer, and text typed while it is up goes to the draft (each
          overlay's onStrayInput). It used to be kept but invisible; the draft now shows under the overlay, as the
          composer line it will be when the overlay closes. */}
      {overlayActive ? <OverlayStrayDraft theme={theme} draftStore={composerDraft} /> : null}
      {ctrlCExitHint ? (
        <Text color={theme.warn} wrap="truncate-end">{"press Ctrl-C again to exit"}</Text>
      ) : null}
      {/* W2-08 — HUD chip: shown ONLY while the schedule daemon's heartbeat file is fresh. */}
      {scheduleDaemonArmed ? (
        <Text color={theme.muted} wrap="truncate-end">{"⏰ daemon armed — schedules fire without this terminal"}</Text>
      ) : null}
      {!overlayActive ? <BackgroundTray theme={theme} tray={liveActivity.tray} columns={cols} motion={motionLevel} onTick={liveActivity.handle.tick} /> : null}
      {/* A browser or device sign-in that is still waiting: what, for how long, and how to stop it. */}
      {pendingLogin.view !== undefined ? (
        <PendingLoginLine theme={theme} view={pendingLogin.view} escCancels={!vimEnabled} motion={motionLevel} />
      ) : null}
      <StatusBar
        theme={theme}
        status={effectiveStatus}
        columns={cols}
        frames={spinnerFrames}
        motion={motionLevel}
        {...(liveActivity.settle !== undefined ? { settle: liveActivity.settle } : {})}
        society={societyMode || societyAuto} {...((trustCeremonyOpen && trustCeremony !== undefined && !authOverlayOpen && !apiKeyOverlayOpen && mcpSecretEnvVar === undefined && !approvalShown && termsCard === undefined && !state.showCommandPalette) ? { keys: trustCardFooterKeysForWidth(cols, { current: trustCommand?.current, compact: cols <= 60 }) } : {})}
        {...(sessionCostBudgetUsd !== undefined ? { costBudgetUsd: sessionCostBudgetUsd } : {})}
        {...(state.societyTree !== undefined && state.societyTree.totalAgents > 0
          ? { societyCounts: { agents: state.societyTree.totalAgents, tools: state.societyTree.totalTools } }
          : {})}
      />
      {/* W4-01 — the ambient crew strip, pinned under the status area. Only a genuine multi-agent turn
          (>1 agent) yields a model; a solo turn renders nothing (zero height). */}
      {crewStrip !== undefined ? <CrewStrip theme={theme} model={crewStrip} /> : null}
      <TipsBar
        theme={theme}
        visible={tipsEnabled && state.status.statusline !== false && !overlayActive && rows > 12}
        turnCount={state.turnsSettled}
        motion={motionLevel}
        columns={cols}
      />
      </Box>{/* end of the chrome group below the live block */}
    </Box>
  );
}

// NT03: render a value-free command outcome plus the registry-owned refusal, never its cause.
// Kept below the component so the unrelated model-picker hunk keeps its citation lines.
import { isMcpCredentialAdmissionError } from "@omega/core";
import { assertHeldSecretAdmission } from "../../connect/known-secret-values.js";

function mcpCommandFailureText(error: unknown, code: string, action: string): string {
  if (isMcpCredentialAdmissionError(error)) {
    try { assertHeldSecretAdmission(); } catch (refusal) {
      const outcome = code === "TUI-MCP-003"
        ? "could not add MCP server. Server entry was not saved."
        : code === "TUI-MCP-004"
          ? "could not reconnect MCP servers. Saved server entries were not changed."
          : "MCP command failed.";
      return [outcome, (refusal as Error).message].join("\n");
    }
  }
  return safeTuiError(code, action);
}
// Imported last (imports are hoisted) so the line numbers above, which the docs cite, keep their place.
import { useDirectoryTrustInventory } from "./use-directory-trust-inventory.js";
import { useFirstRunLoginMenu, usePendingLogin } from "./use-pending-login.js";
import { FIRST_RUN_LOGIN_MENU_LINE } from "./first-run-login.js";
import { NO_PENDING_LOGIN_LINE, isLoginCancelRequest } from "./pending-login.js";
import { PendingLoginLine } from "./components/PendingLoginLine.js";
// Imported last for the same reason: the live activity line, its settled summary and the background tray.
import { BackgroundTray } from "./components/BackgroundTray.js";
import { useLiveActivity } from "./use-live-activity.js";

/** `/model refresh` or `/models refresh`: the picker query is the one word `refresh` (any case). */
function isModelListRefreshQuery(query: string | undefined): boolean {
  return query !== undefined && query.trim().toLowerCase() === "refresh";
}

/**
 * Refresh the model list now (connect/model-list-refresh.ts) and report the outcome in the transcript:
 * "model list updated: +N new (…)", or why nothing changed. Resolves to the same text for the picker's
 * refresh row; never rejects. `afterRefresh` re-reads the picker's provider rows (a local Ollama it found);
 * it runs only after a refresh that reached the network, so OMEGA_OFFLINE=1 sends no request from here either.
 */
function runModelListRefresh(dispatch: (event: TuiEvent) => void, afterRefresh?: () => void): Promise<string> {
  dispatch({ type: "system", text: "refreshing the model list…" });
  return loadModelListRefresh()
    .then(async (m) => {
      const result = await m.refreshModelList({ trigger: "manual" });
      return { text: m.formatModelListRefresh(result), reachedNetwork: result.status === "refreshed" || result.status === "failed" };
    })
    .catch(() => ({ text: "model list refresh failed: kept the previous list.", reachedNetwork: false }))
    .then(({ text, reachedNetwork }) => {
      dispatch({ type: "system", text });
      if (reachedNetwork) afterRefresh?.();
      return text;
    });
}

// Imported last (imports are hoisted) so the line numbers above stay put for the docs that cite them.
import { createModelRegistrySlash, runModelRegistryArgv } from "./model-registry-slash.js";
