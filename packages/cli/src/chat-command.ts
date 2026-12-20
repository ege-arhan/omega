import { AsyncLocalStorage } from "node:async_hooks";
import path from "node:path";
import { commandOwnsProcess } from "./bin-process.js";
import {
  recordEgressHostSource,
  snapshotEgressHostEntries,
  type EgressHostSource
} from "./chat/status-formatters.js";
import { canFoldDefaultHistory } from "./chat/compact-surface.js"; import { debugReceiptLinesEnabled, verifyTreeReceiptLineForChat, withDebugReceiptFilter } from "./chat/debug-receipt-lines.js";
import {
  autoCompactOptInFilePath, autoCompactSavedOptIn, autoCompactionThresholdsFor, chatAutoCompactEnabled, compactionKeepRecentTurnsFor, createAutoCompactionMonitor, formatAutoCompactAutoRunIntro,
  formatAutoCompactConsentPrompt, formatAutoCompactFailedNote, formatAutoCompactForecastIntro
} from "./chat/auto-compaction.js";
import { contextWindowForModel } from "./chat/tui/context-ledger.js"; import { overlaySessionVendor } from "./connect/model-registry-overlay.js";
import { withKnownCredentialMemoryWrites } from "./chat/known-credential-memory.js";
import { durableTurnRunId } from "./chat/durable-turn.js"; import { createLifecycleHookConfigWarner, runWorkspaceLifecycleHooks } from "./chat/lifecycle-hooks.js"; import { createNotifyRouter, fileNotifySettingsStore, notifySettingsFilePath } from "./chat/notify-sinks.js"; import { turnFailureHeadline } from "./chat/tui/notify-policy.js"; import { notifyTerminal } from "./chat/tui/notify.js"; import { chatNobodyCanAnswer, chatReducedRunStopOption, dispatchHoldingReducedRunStop, reducedDirectoryRunStop, refusedToolNames, renderReducedRunStop, reportReducedRunRefusals, takeReducedRunRefusals } from "./chat/reduced-run-stop.js";
import { drainDueScheduledTaskStore, scheduledLineRefusal, scheduledPromptRefusal } from "./chat/scheduler.js";
import { workspaceOmegaStoresTrusted, workspaceOmegaWithheldNotice, workspaceScheduledTaskStore } from "./chat/scheduler-store.js";
import { createScheduleSurfaceBeaconWriter } from "./schedule-daemon.js";
import {
  estimateContextTokens,
  estimatePromptOverheadTokens,
  FileMemoryStore,
  InMemoryOmegaDurableTaskJournalStore,
  InMemoryTraceSink,
  teeWithDefaultTraceEgress,
  type AgentSpec,
  type MemoryStore,
  type ModelProvider,
  type RunOutput,
  type TraceEvent
} from "@omega/core";
import { ChatSentinel } from "./chat-sentinel.js";
import { foldSteeringInput, steerableInterruptNotice, type SteerContext } from "./chat-steering.js";
import {
  classifyCognition,
  renderCognitionHeader,
  type CognitionClassification
} from "./chat-cognition-header.js";
import {
  chatSessionSummaries,
  openChatSessionStore,
  persistPinnedContexts as persistSessionPinnedContexts,
  persistTaskTreeReceipts,
  persistTranscript,
  persistWorkflowReceipt,
  resolveSessionStorePath,
  restorePinnedContexts,
  restoreRealtimeAttachment,
  restoreTaskTreeReceipts,
  restoreWorkflowReceipt
} from "./chat/session-controls.js";
import {
  formatContinueResolutionFailure,
  liveChatSessionRef,
  resolveLiveChatSessionRecordId,
  parseChatContinueFlag,
  resolveContinueTarget
} from "./chat/session-switch.js";
import {
  applyLaunchBrowserAutonomy, applyOperatorControlFrame,
  chatRichEnabled,
  createChatOperatorState,
  launchRequestsFullAccess,
  operatorSnapshot
} from "./chat/operator-state.js";
import { createChatReasoningEffortProvider } from "./chat/reasoning-effort-provider.js";
import { chatEffortProviderBindings, chatEffortRouteFor, openAiAuthModeFromProvider, type ChatEffortRoute } from "./chat/model-effort-profile.js";
import {
  createChatHealthRuntime
} from "./chat/health-runtime.js";
import { renderChatTurnStatusline } from "./chat/statusline-runtime.js";
import { currentGitBranch } from "./chat/git-branch.js";
import { createChatActiveTurnActivity } from "./chat/active-turn-activity.js";
import { resolveChatHomeShortcut } from "./chat/home-shortcuts.js";
import { createChatBackgroundRuntime, permissionModeForChatRun } from "./chat/background-runtime.js";
import { checkManagedModePolicy } from "./chat/managed-settings.js";
import { evaluateChatManagedLaunchPolicy } from "./chat/managed-launch-policy.js";
import { resolvePermissionProfile, type PermissionProfile } from "./chat/permission-profiles.js";
import type { ChatSandboxPolicyOptions } from "./chat/sandbox-policy.js";
import { bucketDurationMs, classifyEndpointKind, classifyTelemetryErrorClass, getTelemetryClient, telemetryHttpStatus } from "./telemetry/index.js";
import { createChatAutonomyTools } from "./chat/chat-autonomy-tools.js";
import { chatOrchestrationScriptsRequested, createChatOrchestrationScriptStudioRecorder, ORCHESTRATION_SCRIPT_TOOL_NAME } from "./chat/orchestration-script-tool.js";
import type { ChatPendingBackgroundMerge } from "./chat/background-merge-receipt.js";
import {
  runOutputWithAdditionalToolResults
} from "./chat/elastic-member-tool-events.js";
import {
  appendTaskTreeReceiptsFromToolResults,
  type ChatTaskTreeReceiptRecord,
} from "./chat/task-tree-receipts-tool.js";
import { guardTaskTreeTurnFinalAnswer } from "./society/final-answer.js";
import {
  chatSubagentsFor
} from "./chat/workspace-subagents.js";
import { chooseAssistantContent } from "./chat-command/assistant-content.js";
import {
  CHAT_COMMAND_QUIT_COMMANDS,
  CHAT_COMMAND_STOP_COMMANDS,
  isHomeControlCenterCommand
} from "./chat-command/commands.js";
import { resolveChatCommandStartup } from "./chat-command/startup.js";
import { chatLaunchError, maybeRunChatTui, unknownChatTuiFlags } from "./chat-command/tui-routing.js";
import { chatPromptArgument, expandBackendModelArgument, singleTurnInput } from "./chat-command/launch-args.js";
import { formatUnsupportedChatSpendFlagError, unsupportedChatSpendFlags } from "./chat/spend-cap-guard.js";
import {
  CHAT_HARD_BUDGET_EXIT_CODE,
  checkHardBudgetRoutePricing,
  createChatHardBudgetController,
  findChatHardBudgetExceededError,
  parseMaxBudgetUsdFlag,
  type ChatHardBudgetController
} from "./chat/hard-budget.js";
import {
  formatOutputSchemaPromptInstruction,
  loadOutputSchemaFlag,
  parseChatInputFormatFlag,
  parseJsonlChatLine,
  validateJsonAgainstOutputSchema
} from "./chat/structured-io.js";
import { maybeShowChatUpdateNotice } from "./chat-command/update-notice.js";
import { createChatCommandTurnTrace, runChatCommandTurnRuntime } from "./chat-command/run-turn.js";
import { createChatCommandMemberToolBridge } from "./chat-command/member-tool-bridge.js";
import { createOrchestrationChipLineBridge } from "./chat-command/orchestration-chip-line.js";
import {
  applyPinnedContext,
  type ChatPinnedContext,
} from "./chat/context-files.js";
import {
  handleQuickShell,
  resolveFileMentions
} from "./chat/input-workflow.js";
import { filterBenchmarkIsolationTools } from "./chat/tool-runtime.js";
import {
  renderUnknownSlashCommand
} from "./chat/command-palette.js";
import { chatHelpText } from "./chat/help-text.js";
import {
  createChatBufferedLineQueueController,
  lineSource
} from "./chat/input-source.js";
import { createChatCompletionSource } from "./chat/input-completion.js";
import { assembleMultilineInputLines } from "./chat/input-buffer.js";
import {
  createChatSessionRuntime,
  renderChatSessionStart
} from "./chat/session-runtime.js";
import {
  chatOutputColumns,
  createChatInputCoordinator,
  installInterruptTrigger,
  isChatOutputTty,
  isInteractiveChatIo
} from "./chat/terminal-io.js";
import {
  CHAT_AGENT_ID,
  chatAgent,
  chatMemberBaseAgentSpec,
  resolveMemoryStorePath,
  resolveChatUserId,
  resolveProjectId,
  type ChatOperatingEnvironment
} from "./chat/agent-runtime.js";
import {
  inspectTuiSelfAwarenessHooks,
  isTuiCapabilityInquiry,
  type OmegaTuiSelfAwarenessInput,
  type OmegaTuiSelfAwarenessMcpServer
} from "./chat/tui-self-awareness.js";
import { memberSafeTools } from "./society/tool-member-runner.js";
import { createChatSessionSpend, priceChatTurn, type ChatSessionCost } from "./chat/turn-cost.js";
import { CHAT_ALPHA_PARITY_COST_OPTIONS, createChatOmegaRuntime } from "./chat/omega-runtime.js";
import { formatVerificationCaveat } from "./chat/interactive-verification.js";
import { createChatMemoryTools } from "./chat/memory-tools.js";
import { createMemoryStatusTool } from "./chat/memory-status-tool.js";
import { createToolingStatusTool } from "./chat/tooling-status-tool.js";
import { createSocietyStatusTool } from "./chat/society-status-tool.js";
import { createWorkflowStatusTool } from "./chat/workflow-status-tool.js";
import { createFrameworkStatusTool } from "./chat/framework-status-tool.js";
import { createHarnessStatusTool } from "./chat/harness-status-tool.js";
import { createOrganismStatusTool } from "./chat/organism-status-tool.js";
import { createComponentStatusTool } from "./chat/component-status-tool.js";
import { createRealtimeStatusTool } from "./chat/realtime-status-tool.js";
import { createSafetyStatusTool } from "./chat/safety-status-tool.js";
import {
  collectProjectInstructions,
  projectInstructionSystemText
} from "./chat/project-instructions.js";
import { refreshInstructionSpec, restoreInstructionSpec, trackMemberInstructionFiles } from "./chat/instruction-prompt-refresh.js";
import { InstructionFileEvents, instructionFileCwd } from "./chat/instruction-file-events.js";
import {
  createChatActiveTurnCommandQueue,
  emptyChatActiveTurnQueueSnapshot,
  type ChatActiveTurnCommandQueue,
  type ChatActiveTurnQueueSnapshot
} from "./chat/active-turn-command-queue.js";
import {
  checkpointCompletedTurn,
  checkpointFailedTurn,
  checkpointInterruptedTurn
} from "./chat/turn-checkpoint.js";
import { formatChatConfigDiagnostics, loadChatConfig } from "./chat/config.js";
import {
  createChatSlashComposition,
  type ChatSlashContext
} from "./chat/slash-command-composition.js";
import {
  resolveMaxRetries,
} from "./chat/retry-policy.js";
import {
  applyGovernedChatRsiTurn,
} from "./chat/rsi-session.js";
import {
  detectCorrection,
  learnConvention,
  resolveLearningEnabled
} from "./chat/learning-workflow.js";
import {
  chatApprovalPosture, chatReducedTrustNotice,
  makeChatApproveTool, withOrchestrationScriptGateRecording,
  quickShellEscalation,
  requestChatConfirmation
} from "./chat/approval-gate.js"; import { chatSocietyMemberCopyTools, resolveSocietyMemberCopiesFromArgs } from "./chat/society-member-copies.js";
import { enforceDeclinedWrites, liftDeclinedWritesForNewUserTurn } from "./chat/declined-write-gate.js";
import { loadApprovalRules } from "./chat/approval-rules.js";
import { ensureWorkspaceOmegaDirGitignore } from "./chat/omega-dir-gitignore.js";
import {
  directoryTrustAllowsRelaxations,
  directoryTrustAutoApprovalGate,
  directoryTrustWithheldFiles,
  directoryTrustWithheldLine,
  resolveGitRoot
} from "./chat/directory-trust.js";
import { applyDirectoryTrustArgv, trustCeremonyNeededAfterArgv } from "./chat/directory-trust-argv.js"; import { lineModeTrustAnswerReader, lineModeTrustCardAsks, runLineModeTrustCard } from "./chat/directory-trust-line-card.js"; import { LOAD_SKILL_TOOL_NAME, learnedSkillRows, loadLiveLearnedSkillSet } from "./chat/learned-skills-loader.js";
import {
  shouldEmitSentinel,
  toChatSentinelRecord,
  toToolResultRecord,
  turnActionSignature,
  turnMadeProgress,
  usageTokenCount
} from "./chat/stream-records.js";
import { oneShotFailureContext, renderFailedTurnOutput, renderPostTurnActions, renderSuccessfulTurnOutput } from "./chat/turn-output.js";
import { sanitizeExternalTerminalText } from "./chat/terminal-text-sanitizer.js";
import { openSocietyBrain } from "./society/brain-store.js";
import type { SocietyBrain } from "./society/brain.js";
import { createExecutionVerifier } from "./society/execution-verifier.js";
import {
  contentToText,
  deriveCognitionSignal,
  hasFlag,
  isJsonObject,
  numberField,
  numericValueAfter,
  stringArg,
  valueAfter,
  writeOut
} from "./chat/utils.js";
import {
  chatHelpRequested,
  chatWorkspaceRoot
} from "./chat/startup-runtime.js";
import {
  buildChatSetupRequiredGuidance,
  formatChatSetupRequiredGuidance
} from "./chat/setup-surface.js";
import { chatNetworkNoneHost, chatOwnShell, chatSessionSandboxStartLine } from "./chat/sandbox-policy.js";
import { chatProviderBackendId } from "./chat/provider-catalog.js";
import { buildLineModeAutoModelCandidates, formatAutoModelTurnReceipt, selectAutoModelForTurn } from "./chat/auto-model-selector.js";
import { catalogModelsForVendor } from "./chat/tui/model-catalog.js";
import { resolveConnectBackend, VENDOR_PROFILES } from "./connect/backend.js";
import { clientModelTotalTimeoutMs } from "./model-total-timeout.js";
import { registerChatWorkflowRuntimeProvider } from "./chat/workflow-runtime-provider.js";
import { isUnusedClaudeToken, type ConnectVendor } from "./connect/store.js";
import { profileConnectStore } from "./chat/profiles.js";
import { createChatToolRuntime } from "./chat/tool-runtime.js";
import { buildChatWorkflowRunInput } from "./chat/workflow-run-input.js";
import { operatorRouteOptsIntoSignalRouting, organismSignalAutoRouteEnabled } from "./chat/organism-workflow-choice.js";
import { createChatWorkflowRouteState } from "./chat/workflow-route-state.js";
import { buildChatWorkflowTurnReceipt, type ChatWorkflowTurnReceipt } from "./chat/workflow-turn-receipt.js";
import type {
  ChatCommandIo,
  ChatConfirmRequest,
  ChatEditDelta,
  ChatLearnedRecord,
  ChatToolCallRecord,
  ChatTurnRecord
} from "./chat/types.js";

export type {
  ChatAuditOpView,
  ChatAuditView,
  ChatCommandIo,
  ChatConfirmRequest,
  ChatEditDelta,
  ChatLearnedRecord,
  ChatLearnedView,
  ChatMemoryRecordView,
  ChatResumeRecord,
  ChatSentinelRecord,
  ChatToolCallRecord,
  ChatToolResultRecord,
  ChatTurnRecord
} from "./chat/types.js";

/**
 * `omega chat` — Phase 1A + 1B of the Omega Chat program: the minimal REAL interactive agent loop,
 * now with a small, real, governed tool set running under a sandbox.
 *
 * It is an **in-process runtime driver** (PROJECT_OVERVIEW "Decisions": v1 is not an HTTP/SSE
 * server-client). The loop drives `OmegaApp.runtime.run(...)` directly so it can own the live
 * `onModelStreamEvent` / `onToolResult` hooks, exactly as the frontend architecture specifies.
 *
 * Phase 1A (kept): read a turn → run the agent → stream the assistant reply (`model.stream.delta`
 * text) → carry history → next turn → clean exit on quit/EOF.
 *
 * Phase 1B: the chat agent is given **read file**, **edit/write file**,
 * **run command (through the sandbox)**, and **search** tools, and the run executes under a
 * `LocalSandbox` with an allow/deny + anti-leak policy. Tool activity renders interleaved with the
 * stream as compact cards (file-edit / shell / read-search per UX spec §4.3); in `--json` mode tool
 * calls + results appear in the structured `ChatTurnRecord`. Reuses existing primitives:
 * `createCorePersonalTools` (file_read/file_write/file_list/terminal_exec) and the core
 * `LocalSandbox` (`SandboxAntiLeakPolicy`). The only new wrapper is a thin grep-like `file_search`
 * tool, because no core/bench tool provides search; it rides the same sandbox via `listFiles`/
 * `readFile`, so it inherits the same allow/deny + anti-leak guarantees.
 *
 * Phase 2B (this slice): **lifelong learning** — a correction issued in ONE session becomes a
 * durable, governed convention the agent applies in LATER sessions of the same project WITHOUT being
 * re-instructed. This is the program's key differentiator (PRD success metric: "learning gain vs a
 * memory/learning-OFF control"), and it reuses the 2A primitives end-to-end — no new memory/learning
 * surface.
 *
 *   - CAPTURE (a deterministic correction signal): a `/correct <text>` or `/learn <text>` command, OR
 *     a natural lead-in (`always …` / `from now on …` / `remember: …`) at the START of a turn. The
 *     command form is the canonical, unambiguous mechanism; the lead-in routes to the SAME capture
 *     path for ergonomics. The detected convention is the text after the command/lead-in.
 *   - PROMOTE (the governed gate): the captured convention is run through the real core promotion gate
 *     `createOmegaAdaptationPromotionGate` — the model-learning rail's safety gate (promote a learned
 *     adaptation only if it improves on a held-out check without forgetting). We frame a minimal,
 *     one-task holdout where the baseline (no convention) FAILS the convention's own applicability
 *     check and the candidate (with the convention) PASSES, so the gate deterministically returns a
 *     `promote` decision with a provenance fingerprint. The gate's decision + fingerprint is stamped
 *     onto the stored record; a `reject` (empty/blank correction) writes nothing.
 *   - STORE (a normal governed record, reversible by 2C): on `promote`, the loop writes ONE
 *     `workspace`-scoped governed memory record (`kind: "procedural"`) whose `content` is the
 *     convention text, tagged `["convention", "learned", "project"]` (+ derived topic tags so a later
 *     recurring task's keywords surface it), provenance-stamped in `metadata` (capture command, gate
 *     id/fingerprint/decision, source session). It lives in the SAME 2A store and is a plain record a
 *     2C rollback can delete — nothing here is special-cased.
 *   - APPLY (existing 2A context assembly): because it is a `workspace`-scoped record bound to the
 *     project id, a FRESH session in the same project recalls it via `assembleContextPack` into the
 *     system message (rendered under "Relevant memory") with no re-instruction — and the fail-closed
 *     `matchesScopedIdentity` keeps it out of every other project.
 *   - CONTROL (the falsifiable switch): `--no-learning` (alias `--learning off`) disables capture +
 *     promotion. With learning OFF, no convention record is written, so later sessions recall nothing
 *     and do NOT apply the convention — the memory/learning-OFF control that proves the effect is the
 *     learning, not the base model (moats-doc method, at product level).
 *   - `--json`: a turn that captured + promoted a convention records a `learned` projection
 *     (the convention text, scope, gate decision/fingerprint, stored record id).
 *
 * Phase 2C (this slice): **memory/learning transparency + rollback** — the learning differentiator
 * made trustworthy. In-session slash commands inspect what the agent remembers + has learned for the
 * CURRENT project (with provenance), audit a record's op-history, and roll a learned convention back.
 * Read/inspect + one governed delete — no new stores, no new protocol.
 *
 *   - `/memory` — what the agent remembers for THIS project (governed-memory inspect): each scoped
 *     record's id, recency, scope, and content (UX §4.8 memory table). Current project only.
 *   - `/learned` — the learned conventions (the 2B `convention`-tagged procedural records) with their
 *     gate provenance: how it was learned (`corrected`/`from a`), the applied-evidence, the convention
 *     text (UX §4.8 learned table).
 *   - `/audit <id>` — the provenance + op-history for one scoped record: origin/promotion provenance
 *     from its metadata, plus the op-log (what/when/who) drawn from the store's actor-audited op log.
 *   - `/rollback <id>` — retract a learned convention via a GOVERNED `delete(id, { actor })`: the op log
 *     records a `record.delete` carrying the before-image + the actor, and because the durable record is
 *     gone the agent STOPS recalling/applying the convention in subsequent turns (falsifiable). A clear
 *     effect message confirms it; it's reversible-by-design (re-learn) and the audit trail survives.
 *   - `--json` makes the inspect commands (`/memory`, `/learned`, `/audit`) emit ONE structured record
 *     per invocation instead of the human card/table.
 *
 *   CRITICAL — scope-bound recall, NOT `store.list()`: `list(scope)` is NOT tenant-filtered (a
 *   documented core residual) and would surface OTHER projects' records, breaking the very isolation
 *   2A proves. The inspect commands instead use a FAIL-CLOSED, workspace-scoped recall
 *   (`recallProjectRecords`) that admits a `workspace`-scoped record ONLY when its `workspaceId` equals
 *   the current `projectId` — the same identity rule the runtime's `matchesScopedIdentity` enforces. A
 *   missing/mismatched project id surfaces nothing (fail-closed), so project B can never see project A.
 *
 * Phase 3A (this slice): **durable, resumable sessions**. The chat session's TURN TRANSCRIPT (the
 * ordered user/assistant history) is persisted to a durable, file-backed store keyed by `--session
 * <id>`, so a kill BETWEEN turns loses nothing and a FRESH process resuming the same session id
 * continues the conversation with full context. This is conversation durability — DISTINCT from the
 * 2A governed-memory recall (which is kept): 2A surfaces scoped facts into the system message; 3A
 * restores the literal dialogue so the agent's next run sees every prior turn even before any recall.
 *
 *   - STORE (reuse, no new primitive): the transcript rides the core `DurableRunStore` (`runs.ts` —
 *     the same durable-run substrate the durability methodology prescribes). A `FileDurableRunStore`
 *     at `<workspace>/.omega/chat-sessions.json` (overridable via `--session-store`, injectable via
 *     `io.sessionStore`) holds ONE `DurableRunRecord` per chat session; the chat `--session <id>` is
 *     stamped into the record's `metadata.chatSessionId` (the resume key) and the ordered turns into
 *     `metadata.transcript` (a JSON array of `{ role, content }`). No new store, no new file format.
 *   - CHECKPOINT (per-turn durability): after every settled turn — normal, interrupted, or failed —
 *     the loop appends the turn's user+assistant messages to the record's transcript and `update()`s
 *     the durable record. A process killed BETWEEN turns therefore loses nothing; the next process
 *     reloads the last persisted transcript. (Mid-tool-call rollback — recovering a turn killed WHILE
 *     a tool was executing — is the deeper durable-task-journal concern and is explicitly DEFERRED.)
 *   - RESUME (two-process continuity): on `omega chat --session <id>` in a fresh process, the loop
 *     looks up the record by `chatSessionId`. If found with a non-empty transcript, the prior turns
 *     are reconstructed into `history` so the agent's next run RECEIVES them (full context), and a
 *     brief `↺ resumed N turns` marker renders (UX §4.7 resumed-from-checkpoint). A brand-new session
 *     id finds no record and starts empty — no false resume.
 *   - `--json`: a resumed start emits ONE `ChatResumeRecord` (session id, restored turn count, durable
 *     record id) before any turn records, so a structured consumer sees the resume happened.
 *
 * Phase 3C (this slice): **protection — risk-tier confirmation**. A destructive/irreversible shell
 * command no longer runs unprompted: it is gated through the runtime's DESIGNED tool-approval seam
 * (`approveTool` on `createOmega`, with `approvalRiskThreshold: "high"`). `terminal_exec` is wired
 * `approval: { mode: "always" }`, so the runtime routes EVERY shell call to the chat approval handler,
 * handing it the full command via `ToolApprovalRequest.arguments`. The handler classifies the concrete
 * command with the REAL core classifier `classifyOmegaCommandRisk`: **low/moderate** auto-approve (no
 * prompt — UX §6.1 auto-run tiers); **high/critical** are GATED — it asks `io.confirm` (the injectable
 * confirmation seam; tests answer deterministically with no real stdin) rendering what/why/reach/
 * reversible (UX §4.6/§6.2). FAIL-CLOSED: anything but an explicit yes denies, and in a non-interactive
 * context with no `io.confirm` a risky command is denied WITHOUT prompting — a destructive action never
 * runs unattended (§6.3). A denial returns `approved: false`, which the runtime turns into a blocked
 * tool result; the command is not executed and the session continues. CRITICALLY this is NOT a bypass
 * of the 1B sandbox: the denylist/anti-leak still execute on an APPROVED command, so an outright-
 * forbidden command (`rm`, `.git`) stays BLOCKED by the sandbox regardless of confirmation — the gate
 * only governs the risky-but-allowed gray zone.
 *
 * Phase 2A: **session + project-scoped governed memory**. The chat agent is given a
 * PERSISTENT governed memory store (a core `FileMemoryStore` at `<workspace>/.omega/chat-memory.json`
 * by default, overridable via `--memory-store`) so memory survives across sessions and processes. Its
 * `memory` policy is enabled with scopes `session` + `workspace`, `writeUserMessages` +
 * `writeAssistantMessages` on, and a small `topK`. A **project (workspace) id** — derived from the
 * sandbox root's directory name by default, overridable via `--project` / `--workspace-id` — threads
 * into every run as `RunInput.workspaceId`, and `--session <id>` threads as `RunInput.sessionId`
 * (resume). The runtime's `assembleContextPack` recalls scope-matched records into the system message
 * before each turn, and the FAIL-CLOSED `matchesScopedIdentity` (memory.ts) ensures a workspace-scoped
 * record only surfaces when the query supplies the matching `workspaceId` — so a different project
 * never sees this project's facts. Because the runtime's built-in conversation writers only persist at
 * `session` scope, the chat loop ALSO writes one `workspace`-scoped record per turn (the user's stated
 * fact) so a fresh session in the SAME project recalls it while a different project does not. Learning
 * promotion (2B), the `/memory` transparency/inspect/rollback commands (2C), and run durability/resume
 * (3A) are still deferred.
 *
 * Phase 1C: **interrupt / cancel (barge-in)**. Each turn runs under its OWN
 * `AbortController` (never reused — a cancelled turn can't poison the next, the "spurious-reconnect
 * race" lesson). A `SIGINT` (Ctrl-C) while a turn is streaming aborts the in-flight turn through the
 * existing core abort seam (`runtime.run(..., { signal })` → model request `signal` → `streamModel
 * Response`/`throwIfRuntimeAborted` reject the in-flight call). The partial output is closed with an
 * `⊘ interrupted` marker (UX §4.5), the transcript is not corrupted, and the session returns to the
 * prompt **resumable** — the next turn proceeds on a fresh controller. Late stream deltas from the
 * aborted turn are dropped by a per-turn render guard so nothing renders after the interrupt. A
 * second Ctrl-C at an idle prompt (no turn in flight) exits cleanly. In `--json` mode an interrupted
 * turn records `interrupted: true` instead of a normal completion. The trigger is injectable
 * (`io.onTurnStart`) so a test fires the interrupt mid-turn deterministically — no real SIGINT
 * timing, no network.
 *
 * The protection boundary is layered: the **sandbox** (1B) hard-blocks a forbidden path or denylisted
 * command outright, and the **confirmation gate** (3C, above) prompts for the risky-but-allowed gray
 * zone before it runs. `file_read`/`file_list`/`file_write`/`file_search` are governed by the sandbox
 * (`approval: never`); only `terminal_exec` routes through the interactive gate (`approval: always`).
 *
 * Everything is IO-injectable (the `audit-command` / `runtime-session-command` shape) so the loop
 * is fully testable without a TTY, a network, or a real model: tests pass a scripted line `stdin`,
 * an in-memory `stdout`, `isTty: false`, a fixture streaming `provider`, and a temp `workspace`.
 */
/** How long a piped session waits, once its input ends, for background lanes still running. */
const CHAT_LANE_SETTLE_ON_INPUT_END_MS = 60_000;

export async function chatCommand(
  args: readonly string[],
  io: ChatCommandIo = {}
): Promise<number> {
  // Set while setup holds the signal listeners and the tool runtime, before the loop's own cleanup takes
  // them over: a throw in setup releases them here.
  const setup: ChatSetupRelease = {};
  let exitCode: number; try { const launch = await applyChatWorktreeLaunch(args, io); if (launch.exitCode !== undefined) return launch.exitCode; // --worktree <name>
    exitCode = await runChatCommand(launch.args, launch.io, setup);
  } finally {
    await setup.release?.();
  } return finishChatRelaunch(io, exitCode); // /cd restarts the chat in its new folder
}

interface ChatSetupRelease {
  release?: (() => Promise<void>) | undefined;
}

/** The body of {@link chatCommand}. It hands the caller the release of what setup holds, and clears it once the loop's own cleanup takes over. */
async function runChatCommand(
  args: readonly string[],
  io: ChatCommandIo,
  setup: ChatSetupRelease
): Promise<number> {
  if (chatHelpRequested(args)) {
    writeOut(io, chatHelpText());
    return 0;
  }
  // Only the bin, which passes no io, makes chat own SIGINT and SIGTERM. A prompt argument replaces
  // stdin below, so this is read first. An in-process caller keeps its signals and its exit: one that
  // injects stdin or stdout, and an in-process main() that passes no io.
  const ownsProcessSignals = commandOwnsProcess() && io.stdin === undefined && io.stdout === undefined;

  // Reserve stdout for the live protocol. Session notices, slash commands and approval
  // prompts still reach the operator without getting mixed into event records.
  const eventsOutput = hasFlag(args, "--events") && hasFlag(args, "--json") ? io.stdout ?? process.stdout : undefined;
  if (eventsOutput !== undefined) {
    io = { ...io, stdout: { isTTY: isChatOutputTty(io), write: process.stderr.write.bind(process.stderr) } };
  }

  // GATE-CMP-018 — refuse the hard `--spend-*` caps BEFORE the surface fork below, so the refusal
  // covers BOTH chat surfaces. The TUI's own fail-closed launch validator (`unknownChatTuiFlags`)
  // runs only inside `maybeRunChatTui`, i.e. only when routing to the TUI: classic/`--json`/
  // non-TTY/injected-io launches never reach it, so a check placed there would have repaired one
  // surface and left its twin silently accepting the cap. Placed above `maybeShowChatUpdateNotice`
  // too, so an unhonored ceiling fails before any startup work rather than after it.
  {
    const unsupportedSpendFlags = unsupportedChatSpendFlags(args);
    if (unsupportedSpendFlags.length > 0) {
      const msg = formatUnsupportedChatSpendFlagError(unsupportedSpendFlags);
      if (hasFlag(args, "--json")) writeOut(io, `${JSON.stringify({ ok: false, error: msg.trim() })}\n`);
      else writeOut(io, msg);
      return 1;
    }
  }

  // `chat --help` promises unknown --flags are refused at launch with a did-you-mean. The same launch
  // validator `maybeRunChatTui` applies now runs here for EVERY surface: before this, a piped/non-TTY,
  // `--json` or `--no-tui` launch (e.g. `omega chat --print hello < /dev/null`) printed the banner, ran
  // 0 turns and exited 0 with the flag silently dropped.
  {
    const verifyTreeLaunch = parseVerifyTreeLaunchArgs(args);
    const cvLaunch = parseContractVerifierLaunchArgs(verifyTreeLaunch.strippedArgs);
    if (verifyTreeLaunch.error !== undefined || cvLaunch.error !== undefined) {
      process.stderr.write(verifyTreeLaunch.error ?? cvLaunch.error!);
      return 2;
    }
    args = cvLaunch.strippedArgs;
    if (verifyTreeLaunch.mode !== undefined || cvLaunch.setting !== undefined) {
      io = { ...io, env: { ...(io.env ?? process.env),
        ...(verifyTreeLaunch.mode !== undefined ? { [CHAT_VERIFY_TREE_ENV]: verifyTreeLaunch.mode } : {}),
        ...(cvLaunch.setting !== undefined ? { [CHAT_CONTRACT_VERIFIER_ENV]: cvLaunch.setting } : {}) } };
    }
    const unknownFlags = unknownChatTuiFlags(args, io.env ?? process.env);
    if (unknownFlags.includes("--provider")) {
      const { writeChatUnknownFlagRefusal } = await import("./chat-command/provider-flag-refusal.js");
      return writeChatUnknownFlagRefusal(io, unknownFlags, args);
    }
    const launchRefusal = chatLaunchError(args, io.env ?? process.env);
    if (launchRefusal !== undefined) {
      // The exit-2 usage error goes to stderr and leaves stdout empty (a --json refusal envelope prints to stdout); the exit-1 refusals print to stdout.
      if (launchRefusal.exitCode === 2 && launchRefusal.stdout !== true) process.stderr.write(launchRefusal.message);
      else writeOut(io, launchRefusal.message);
      return launchRefusal.exitCode;
    }
  }

  const hardBudgetFlag = parseMaxBudgetUsdFlag(args);
  if (hardBudgetFlag.error !== undefined) {
    if (hasFlag(args, "--json")) writeOut(io, `${JSON.stringify({ ok: false, error: hardBudgetFlag.error })}\n`);
    else process.stderr.write(`${hardBudgetFlag.error}\n`);
    return 2;
  }
  const inputFormatFlag = parseChatInputFormatFlag(args);
  if (inputFormatFlag.error !== undefined) {
    if (hasFlag(args, "--json")) writeOut(io, `${JSON.stringify({ ok: false, error: inputFormatFlag.error })}\n`);
    else process.stderr.write(`${inputFormatFlag.error}\n`);
    return 2;
  }
  const outputSchemaFlag = loadOutputSchemaFlag(args, chatWorkspaceRoot(args, io));
  if (outputSchemaFlag.error !== undefined) {
    if (hasFlag(args, "--json")) writeOut(io, `${JSON.stringify({ ok: false, error: outputSchemaFlag.error })}\n`);
    else process.stderr.write(`${outputSchemaFlag.error}\n`);
    return 2;
  }

  // A prompt given as an argument (`omega chat --json "hello"`) is one turn: it runs, its reply or JSON
  // record is printed, and chat exits without reading stdin. It used to be dropped, so the command printed
  // nothing and exited 0. `--model <backend>:<model>` names the backend, as `omega agents run --model`
  // does, instead of falling back to the offline echo model (chat-command/launch-args.ts).
  args = expandBackendModelArgument(args);
  const promptArgument = chatPromptArgument(args);
  // One turn with no session after it: a start that fails says so and exits (chat-command/startup.ts).
  const oneShot = promptArgument !== undefined; const verifyGateLaunchError = chatVerifyGateLaunchError(args); if (verifyGateLaunchError !== undefined) { process.stderr.write(verifyGateLaunchError); return 2; } // a usage error, as chatLaunchError's exit 2
  if (promptArgument !== undefined) {
    args = promptArgument.rest;
    io = { ...io, stdin: singleTurnInput(promptArgument.text), oneShot: true }; // read by every surface below (ChatCommandIo.oneShot)
  }

  // W1-12 — `--continue [title]`: resolve the newest (or title-matched) saved session into an
  // explicit `--session <id>` BEFORE surface routing, so the TUI and line mode both open the same
  // durable record. An explicit `--session` wins; a title matching nothing or several sessions
  // lists candidates and exits without starting a session.
  {
    const resolved = await resolveContinueSessionArgs(args, io);
    if (resolved.exitCode !== undefined) {
      return resolved.exitCode;
    }
    args = resolved.args;
  }

  // U1: on a real interactive launch, print an INSTANT cached "update available" notice and refresh in the
  // background (detached) — never blocks startup. Skipped for --json/automation/injected io.
  await maybeShowChatUpdateNotice(args, io);

  // Enforce managed settings, --permission-profile, --sandbox-network, mode locks, login/org policy,
  // and explicit model allowlists BEFORE routing into the TUI or classic line mode so neither surface
  // can bypass enterprise launch policy.
  {
    const preflightEnv = io.env ?? process.env;
    const preflightWorkspace = chatWorkspaceRoot(args, io);
    const preflight = evaluateChatManagedLaunchPolicy({
      args,
      workspaceRoot: preflightWorkspace,
      env: preflightEnv,
      preflightOnly: true
    });
    if (!preflight.ok) {
      const isJsonLaunch = hasFlag(args, "--json");
      const msg = preflight.blockedByManagedSettings
        ? `Blocked by managed settings: ${preflight.reason}`
        : preflight.reason;
      if (isJsonLaunch) {
        writeOut(io, `${JSON.stringify({ ok: false, ...(preflight.blockedByManagedSettings ? { blockedByManagedSettings: true } : {}), error: preflight.reason })}\n`);
      } else {
        writeOut(io, `${msg}\n`);
        if (io.stdout === undefined) {
          // Ensure stderr also sees the refusal when stdout is redirected.
          process.stderr.write(`${msg}\n`);
        }
      }
      return 2;
    }
  }

  // Full-screen Ink TUI (the premium chat surface). DEFAULT for a real interactive human launch; opt out
  // with --classic / --no-tui. Never auto-selected when io is injected (tests/automation), when --json is
  // set, or when stdin is not a real TTY — those keep the line-based path. Dynamically imported so the
  // React/Ink deps never load unless the TUI is actually used.
  const tuiCode = (await import("./chat-command/unknown-backend-refusal.js")).refuseUnknownChatBackend(args, io) ?? await maybeRunChatTui(args, io); // exit 2 for an unknown backend
  if (tuiCode !== undefined) {
    return tuiCode;
  }

  // The trust question comes before the session reads anything from the directory (its config, instruction files,
  // agents and skills). `--trust-directory trusted|reduced` answers it in advance; otherwise a person at a terminal is
  // asked (directory-trust-line-card.ts). A directory left undecided, and every run with nobody to ask, is reduced.
  // GATE-CMP-019 (producer side) — the flag is documented for "scripted launches" (help-text.ts), and a scripted
  // launch is the one that passes `--no-tui`, so line mode applies it through the same receipted API as the TUI: a
  // malformed assertion is reported rather than read as consent, and (TUI-B08) a re-decision of a recorded directory
  // prints its receipt; turning a recorded `reduced` into `trusted` needs stdin and stdout at a terminal.
  {
    const trustWorkspaceRoot = chatWorkspaceRoot(args, io);
    const trustEnv = io.env ?? process.env;
    const trustGitRoot = resolveGitRoot(trustWorkspaceRoot);
    const trustArgv = applyDirectoryTrustArgv({
      args,
      workspaceRoot: trustWorkspaceRoot,
      env: trustEnv,
      ...(trustGitRoot !== undefined ? { gitRoot: trustGitRoot } : {}),
      interactive: io.isTty ?? (process.stdin.isTTY === true && process.stdout.isTTY === true)
    });
    // Reported, not swallowed: a malformed assertion leaves the directory undecided (which is reduced), and the
    // operator has to see that their answer did not land. F29 — a VALID assertion whose receipt could not be saved
    // is still applied to this process (held in hand); the line says it was not saved and the next launch asks again.
    if (trustArgv.error !== undefined) {
      process.stderr.write(`omega chat: ${trustArgv.error}\n`);
    }
    if (trustArgv.notice !== undefined) {
      process.stderr.write(`omega chat: ${trustArgv.notice}\n`);
    }
    if (trustCeremonyNeededAfterArgv(trustArgv, { workspaceRoot: trustWorkspaceRoot, env: trustEnv })
      && lineModeTrustCardAsks(io, { json: hasFlag(args, "--json"), oneShot })) {
      const write = (text: string): void => writeOut(io, text);
      await runLineModeTrustCard({
        workspaceRoot: trustWorkspaceRoot,
        env: trustEnv,
        ...(trustGitRoot !== undefined ? { gitRoot: trustGitRoot } : {}),
        write,
        readAnswer: lineModeTrustAnswerReader(io, write)
      });
    }
  }

  const startupResult = await resolveChatCommandStartup(args, io, CHAT_COMMAND_QUIT_COMMANDS, { oneShot, ...(promptArgument !== undefined ? { prompt: promptArgument.text } : {}) });
  if (startupResult.kind === "exit") {
    return startupResult.code;
  }
  const { startup, startupActivity } = startupResult;
  if (startupResult.stdin !== undefined) io = { ...io, stdin: startupResult.stdin, stdinIsTty: io.stdinIsTty ?? (io.stdin === undefined ? process.stdin.isTTY === true : isInteractiveChatIo(io)) };
  let activeTurnCommands: ChatActiveTurnCommandQueue | undefined;
  let refreshActiveTurnActivity: ((snapshot?: ChatActiveTurnQueueSnapshot) => void) | undefined;
  let stopActiveTurnActivity: (() => void) | undefined;
  const {
    json,
    workspaceRoot,
    config,
    configDiagnostics,
    cfgArgs,
    rich,
    usingReadline,
    provider: startupProvider,
    chatVendor,
    keylessFallback
  } = startup.runtime;
  // `model` is the session's model: the id the backend resolved (`claude-fable-5-1` for `--model fable`), which prices turns;
  // `requestedModel` keeps the name typed for it. Turns route through `activeProviderId`, so an echo session can show a name it never registers.
  let { model, activeProviderId } = startup.runtime;
  let requestedModel = startup.runtime.requestedModel !== undefined ? { name: startup.runtime.requestedModel, model } : undefined;
  let autoModelMode = startup.runtime.autoModel === true;
  let activeProvider = startupProvider;
  startupActivity.stop();
  // Same backfill as the TUI entry: an existing `.omega/` gets its self-ignoring `.gitignore` first.
  ensureWorkspaceOmegaDirGitignore(workspaceRoot);
  writeOut(io, formatChatConfigDiagnostics(configDiagnostics, { json }));
  const isTty = isInteractiveChatIo(io);
  let signalTurnController: AbortController | undefined;
  const slashSignals = new AsyncLocalStorage<AbortSignal>();
  const liveSlashCommands = new Set<AbortController>();
  const getControlPromptSignal = () => slashSignals.getStore() ?? signalTurnController?.signal;
  const inputCoordinator = createChatInputCoordinator({
    ...io,
    stdinIsTty: io.stdinIsTty ?? (io.stdin !== undefined ? isTty : process.stdin.isTTY === true),
    getControlPromptSignal
  });
  const chatEnv = io.env ?? process.env;
  const emitManagedStartupRefusal = (reason: string): number => {
    if (json) {
      writeOut(io, `${JSON.stringify({ ok: false, blockedByManagedSettings: true, error: reason })}\n`);
    } else {
      writeOut(io, `Blocked by managed settings: ${reason}\n`);
    }
    return 2;
  };
  const launchPolicy = evaluateChatManagedLaunchPolicy({
    args,
    workspaceRoot,
    env: chatEnv,
    resolvedModel: model,
    ...(chatVendor !== undefined && chatVendor.length > 0 ? { resolvedVendor: chatVendor } : {})
  });
  if (!launchPolicy.ok) {
    return emitManagedStartupRefusal(launchPolicy.reason);
  }
  const managedStartup = launchPolicy.managed;
  const envEffort = normalizeChatEffortMode((chatEnv.OMEGA_MODEL_EFFORT ?? "").trim());
  const operatorState = applyLaunchBrowserAutonomy(
    createChatOperatorState(
      envEffort !== undefined
        ? { ...(config.terminalPreferences ?? {}), effort: envEffort }
        : config.terminalPreferences
    ),
    args
  ); // --browser-approve, as the full-screen terminal applies it
  let activeProfileCache: PermissionProfile | undefined = launchPolicy.profile;
  if (activeProfileCache !== undefined) {
    operatorState.permissionProfile = activeProfileCache.name;
    operatorState.permissionMode = activeProfileCache.mode;
  } else if (config.permissionMode !== undefined) {
    operatorState.permissionMode = config.permissionMode;
  }
  if (config.thinking === "low" || config.thinking === "medium" || config.thinking === "high" || config.thinking === "xhigh") {
    operatorState.effort = config.thinking;
  }
  let turnApprovalsAsked = 0;
  let turnApprovalsGranted = 0;
  let turnApprovalsDenied = 0;
  let sessionTelemetryInputTokens = 0;
  let sessionTelemetryOutputTokens = 0;
  let sessionTelemetryCostUsd = 0;
  const promptIo = {
    ...inputCoordinator.promptIo,
    stdinIsTty: io.stdinIsTty ?? (io.stdin !== undefined || process.stdin.isTTY === true),
    getPermissionProfile: (): PermissionProfile | undefined => {
      if (operatorState.permissionProfile === undefined) return activeProfileCache;
      if (activeProfileCache?.name.toLowerCase() === operatorState.permissionProfile.toLowerCase()) return activeProfileCache;
      const lookedUp = resolvePermissionProfile(operatorState.permissionProfile, workspaceRoot, chatEnv);
      activeProfileCache = lookedUp.ok ? lookedUp.profile : undefined;
      return activeProfileCache;
    },
    onToolApprovalDecision: (ev: { readonly asked: boolean; readonly approved: boolean }) => {
      if (ev.asked) turnApprovalsAsked += 1;
      if (ev.approved) turnApprovalsGranted += 1;
      else turnApprovalsDenied += 1;
    }
  };
  const activityIndicatorEnabled = !json && isTty && isChatOutputTty(io);
  // Opt-in autonomous tool approval. `--dangerously-allow-all-tools` (aliases `--yolo`, `--full-access`)
  // sets the loud FULL-ACCESS posture so a headless / delegated / deploy run can auto-approve high-risk
  // tools (web fetch, MCP/connector calls) when the operator EXPLICITLY asks. This is NEVER inferred:
  // without the flag the gate stays fail-closed (the S0/B1 default posture is byte-unchanged). The flag
  // exists so an agent can actually USE connectors/web in unattended real-task runs.
  if (launchRequestsFullAccess(args)) {
    const fullAccessCheck = checkManagedModePolicy(managedStartup.settings, "full-access");
    if (!fullAccessCheck.allowed) {
      return emitManagedStartupRefusal(fullAccessCheck.reason);
    }
    operatorState.permissionMode = "full-access";
    // In --json mode, keep the stream pure (one turn-record per line); the posture is still applied.
    if (!json) {
      writeOut(io, "⚠ FULL-ACCESS mode: every tool call is auto-approved (--dangerously-allow-all-tools). Use only for trusted, sandboxed, or supervised runs.\n");
    }
  } else {
    const initialModeCheck = checkManagedModePolicy(managedStartup.settings, operatorState.permissionMode);
    if (!initialModeCheck.allowed) {
      if (checkManagedModePolicy(managedStartup.settings, "default").allowed) {
        operatorState.permissionMode = "default";
      } else if (checkManagedModePolicy(managedStartup.settings, "plan").allowed) {
        operatorState.permissionMode = "plan";
      } else {
        return emitManagedStartupRefusal(initialModeCheck.reason);
      }
    } else if (operatorState.permissionMode === "full-access" && !json) {
      writeOut(io, "⚠ FULL-ACCESS mode: every tool call is auto-approved (from chat config). Use only for trusted, sandboxed, or supervised runs.\n");
    }
  }
  let hardBudget: ChatHardBudgetController | undefined;
  if (hardBudgetFlag.budgetUsd !== undefined) {
    const pricingCheck = checkHardBudgetRoutePricing({
      budgetUsd: hardBudgetFlag.budgetUsd,
      providerId: activeProviderId,
      model,
      route: startupProvider.route
    });
    if (!pricingCheck.ok) {
      if (json) {
        writeOut(io, `${JSON.stringify({ ok: false, code: "OMEGA_CHAT_BUDGET_UNPRICED_ROUTE", error: pricingCheck.message })}\n`);
      } else {
        writeOut(io, `${pricingCheck.message}\n`);
      }
      inputCoordinator.close();
      return 2;
    }
    hardBudget = createChatHardBudgetController({
      budgetUsd: hardBudgetFlag.budgetUsd,
      getContext: () => ({ providerId: activeProviderId, model, route: activeProvider.route })
    });
  }
  const launchSandboxPolicyOptions: ChatSandboxPolicyOptions = launchPolicy.sandboxPolicyOptions;
  // The route the session's model is served on, for the model-aware effort and speed tier: the same route the
  // `/effort` and `/fast` commands describe, so what they say is what the next request carries.
  // The OpenAI auth route (an API key, or the subscription backend) is read off the provider in use, the route
  // its requests take; any other provider leaves it unknown, which offers no OpenAI fast tier.
  let lineInnerProvider: ModelProvider = startupProvider;
  const lineEffortRoute = (): ChatEffortRoute => {
    const authMode = openAiAuthModeFromProvider(lineInnerProvider);
    return chatEffortRouteFor({
      model,
      providerId: activeProviderId,
      ...(chatVendor !== undefined ? { vendor: chatVendor } : {}),
      ...(authMode !== undefined ? { authMode } : {}),
      env: io.env ?? process.env
    });
  };
  const decorateReasoningProvider = (nextProvider: ModelProvider): ModelProvider => {
    lineInnerProvider = nextProvider;
    const budgeted = hardBudget !== undefined ? hardBudget.wrapProvider(nextProvider) : nextProvider;
    return createChatReasoningEffortProvider(budgeted, {
      ...chatEffortProviderBindings(operatorState, lineEffortRoute),
      getModel: () => model,
      getProviderId: () => activeProviderId,
      forwardLimits: chatAutoCompactEnabled(args, io.env ?? process.env)
    });
  };
  const reasoningProvider = decorateReasoningProvider(startupProvider);
  activeProvider = reasoningProvider; const showDebugReceiptLines = (): boolean => debugReceiptLinesEnabled({ verbose: operatorState.verboseMode, env: io.env ?? process.env }); if (!json) io = withDebugReceiptFilter(io, showDebugReceiptLines); // receipt lines only under /verbose or OMEGA_DEBUG; --json keeps every field.
  const editUndoStack: ChatEditDelta[] = [];
  const editRedoStack: ChatEditDelta[] = [];
  let pendingBackgroundMerge: ChatPendingBackgroundMerge | undefined;
  let sharedSocietyBrain: SocietyBrain | undefined;
  let activeElasticSessionId: string | undefined;
  let elasticVerifyNode: ReturnType<typeof createExecutionVerifier> | undefined;
  const memberToolBridge = createChatCommandMemberToolBridge();
  const getSubagents = () => chatSubagentsFor(workspaceRoot, { env: io.env ?? process.env });
  const autonomyTools = createChatAutonomyTools({
    provider: reasoningProvider, workspaceRoot,
    getProvider: () => activeProvider,
    mergeCoordinator: {
      getEditStackSize: () => editUndoStack.length,
      setPendingBackgroundMerge: (next) => { pendingBackgroundMerge = next; },
    },
    createElasticMemberRunner: memberToolBridge.createElasticMemberRunner,
    onElasticMemberToolResult: memberToolBridge.onElasticMemberToolResult,
    createSocietyMemberRunner: memberToolBridge.createSocietyMemberRunner,
    onSocietyMemberToolResult: memberToolBridge.onSocietyMemberToolResult,
    // Line mode prints the plan `run_task_tree` is about to dispatch, with each node Omega added labelled.
    onTaskTreePlan: memberToolBridge.onTaskTreePlan,
    getSocietyBrain: () => sharedSocietyBrain,
    getSocietySessionId: () => activeElasticSessionId,
    getSocietyVerifyNode: () => elasticVerifyNode,
    getElasticBrain: () => sharedSocietyBrain,
    getElasticSessionId: () => activeElasticSessionId,
    getElasticVerifyNode: () => elasticVerifyNode,
    // SOC-S2 — task-tree lanes and societies count their calls into the session (set up below, before any turn).
    getSessionSpend: () => sessionSpend,
    // Opt-in (--orchestration-scripts / OMEGA_ORCHESTRATION_SCRIPTS=1); off, the tool is not built.
    orchestrationScripts: {
      enabled: chatOrchestrationScriptsRequested(args, io.env ?? process.env),
      permissionMode: () => operatorState.permissionMode,
      getSubagents,
      journalRoot: workspaceRoot,
      env: io.env ?? process.env, studioRecorder: createChatOrchestrationScriptStudioRecorder(args, io.env ?? process.env),
    },
    getSocietyMemberCopies: () => resolveSocietyMemberCopiesFromArgs(cfgArgs) ? { memberCopies: true, workspaceRoot, confirmMemberCopies: (request) => requestChatConfirmation(promptIo, isTty, request) } : undefined,
  });
  // A live orchestration-script run shows its progress chip on the turn's activity line and prints a settle line.
  const orchestrationChipLine = createOrchestrationChipLineBridge(autonomyTools.orchestrationRuns);
  process.stderr.write(chatReducedTrustNotice({ workspaceRoot, env: io.env ?? process.env, fullAccess: operatorState.permissionMode === "full-access", nobodyCanAnswer: chatNobodyCanAnswer(io, isTty) })); // ruling 92: one line, in a reduced directory
  startupActivity.setLabel("loading chat tools", "MCP, browser, and local tool inventory");
  startupActivity.start();
  // X9/X20: built-in tools + society delegation + MCP/platform tools, wrapped with `tool_search`, plus the governed sandbox handles.
  const toolRuntime = await (async () => {
    try {
      return await createChatToolRuntime({
        provider: reasoningProvider, browserConfirm: () => (request) => requestChatConfirmation(promptIo, isTty && !json, request), // read when asked: the prompt is built after the runtime
        config,
        workspaceRoot,
        io,
        json,
        isTty,
        // REVIEW-33 — this runtime only serves classic/line-mode chat (the TUI returned above),
        // where `/mcp key` / `/mcp reconnect` don't exist: failure hints get the shell/restart fixes.
        mcpHintSurface: "line",
        getExtraReadDirs: () => operatorState.extraReadDirs,
        beforeStatusWrite: () => startupActivity.stop(),
        extraTools: autonomyTools.tools, delegateSociety: memberToolBridge.delegateSociety,
        fullAccess: operatorState.permissionMode === "full-access",
        sandboxPolicyOptions: launchSandboxPolicyOptions
      });
    } finally {
      startupActivity.stop();
    }
  })();
  const {
    tools,
    mcpToolNames,
    mcpNotes,
    mcpDiagnostics,
    sandboxFactory,
    mentionSandbox
  } = toolRuntime;
  const chatTelemetry = getTelemetryClient({ env: chatEnv, workspaceRoot, isTty });
  const chatTelemetrySurface = json ? "json" : "line";
  const chatSessionStartedAt = Date.now();
  chatTelemetry.capture("tui_session_started", {
    ...(chatVendor ? { backend: chatVendor } : {}),
    ...(model ? { model } : {}),
    endpoint_kind: classifyEndpointKind(chatEnv["OMEGA_BASE_URL"] ?? chatEnv["AGENTCC_BASE_URL"]),
    permission_mode: operatorState.permissionMode,
    is_resumed: args.includes("--continue") || args.includes("--resume"),
    surface: chatTelemetrySurface,
    mcp_server_count: mcpDiagnostics.length
  });
  if (mcpDiagnostics.length > 0) {
    const connectedCount = mcpDiagnostics.filter((d) => d.status === "imported").length;
    const failedCount = mcpDiagnostics.filter((d) => d.status === "unavailable" && !(d.error ?? "").includes("managed")).length;
    const blockedCount = mcpDiagnostics.filter((d) => d.status === "unavailable" && (d.error ?? "").includes("managed")).length;
    chatTelemetry.capture("tui_mcp_connected", {
      server_count: mcpDiagnostics.length,
      connected_count: connectedCount,
      failed_count: failedCount,
      blocked_count: blockedCount
    });
  }
  // A script approval this chat left waiting on the server is withdrawn when the chat ends.
  const closeScriptApprovals = (): Promise<void> => autonomyTools.orchestrationScriptRecorder?.remoteApprovals?.close().catch(() => undefined) ?? Promise.resolve();
  try { elasticVerifyNode = createExecutionVerifier(mentionSandbox, { env: io.env ?? process.env, notice: (text) => { if (json) process.stderr.write(`${text}\n`); else writeOut(io, `${text}\n`); } }); } catch (error) { await toolRuntime.dispose().catch(() => undefined); throw error; }

  // On shutdown, stop the MCP children before exiting. Without a listener Node terminates
  // immediately, and a stdio server that ignores stdin EOF can be orphaned.
  // During an interactive line-mode turn the per-turn trigger owns the first SIGINT.
  let eventStream: ReturnType<typeof import("./event-stream.js").createEventStream> | undefined; let pipedJsonTurnFailed = false; // a failed turn of a piped --json session; the session runs on, and the command exits 1
  // Loaded before the signals are taken over, so a turn creates its stream with no await in the shutdown window.
  const eventStreamModule = eventsOutput === undefined ? undefined : await import("./event-stream.js");
  const recordToolArguments = !hasFlag(args, "--no-record-tool-arguments") && process.env.OMEGA_RECORD_TOOL_ARGUMENTS !== "0";
  const newTurnEventStream = (): typeof eventStream => eventsOutput === undefined || eventStreamModule === undefined ? undefined
    : eventStreamModule.createEventStream((line) => eventsOutput.write(line), { approvals: true, recordArguments: recordToolArguments });
  const signalShutdownDeadlineMs = 2_000;
  // Set by the first handled signal in every mode: the loop starts no new turn or command after it.
  let stopping = false;
  // The pending signal exit (after the final record and dispose, within the deadline); the finally awaits it.
  let signalShutdown: Promise<never> | undefined;
  let turnSignalOwned = false;
  let finishLegacySignalTurn: (() => void) | undefined;
  // From the start of a turn's request to the end of its loop pass, which writes its record.
  let turnInFlight = false;
  // The writes of the legacy JSON records to process.stdout: a signal's exit waits for them, so an
  // asynchronous stdout cannot cut a record written in the shutdown window.
  let legacyRecordWrite: Promise<void> | undefined;
  // A legacy JSON record goes out through this io: on process.stdout each write gets a completion callback.
  const legacyRecordIo: ChatCommandIo = !json || eventsOutput !== undefined || (io.stdout ?? process.stdout) !== process.stdout ? io : {
    ...io,
    stdout: {
      isTTY: isChatOutputTty(io),
      write: ((value: string) => {
        let done!: () => void;
        const written = new Promise<void>((resolve) => { done = resolve; });
        // Outside the promise: a write that throws reaches the caller as an unwrapped write does.
        const accepted = process.stdout.write(value, () => done());
        legacyRecordWrite = Promise.all([legacyRecordWrite, written]).then(() => undefined);
        return accepted;
      }) as NodeJS.WriteStream["write"]
    }
  };
  // The legacy JSON turn whose record is not out: an error that escapes the loop writes its failure record.
  let legacyTurnAwaitingRecord: { readonly turn: number; readonly line: string; readonly sessionId: string } | undefined;
  const shutdownDeadline = (): Promise<void> => new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, signalShutdownDeadlineMs);
    // Event mode writes its terminal record in the signal handler. Legacy mode needs the loop
    // alive through turn settlement, even if a stuck promise has no I/O handle.
    if (eventsOutput !== undefined) timer.unref();
  });
  const exitOnSignal = (signal: NodeJS.Signals): void => {
    const code = signal === "SIGINT" ? 130 : 143;
    // Last wins: a second signal of either kind during the shutdown exits at once with its own code.
    if (stopping) process.exit(code);
    // During an interactive turn the per-turn trigger owns the first SIGINT.
    if (signal === "SIGINT" && turnSignalOwned) {
      return;
    }
    if (signal === "SIGINT" && liveSlashCommands.size > 0) {
      for (const command of liveSlashCommands) command.abort();
      return;
    }
    stopping = true;
    inputCoordinator.close();
    // A natural drain of the event loop ends with this code too.
    process.exitCode = code;
    if (eventsOutput === undefined) {
      // The active turn writes its record in the loop, not in the signal handler: an aborted turn
      // says interrupted, and a turn past its model reply writes its normal record.
      const turnFinished = !turnInFlight ? undefined : new Promise<void>((resolve) => {
        finishLegacySignalTurn = resolve;
      });
      signalTurnController?.abort();
      const recordWritten = Promise.resolve(turnFinished).then(() => legacyRecordWrite);
      signalShutdown = Promise.race([Promise.allSettled([recordWritten, toolRuntime.dispose(), closeScriptApprovals()]), shutdownDeadline()])
        .then(() => process.exit(code));
      return;
    }
    let finalWritten!: () => void;
    const finalWrite = new Promise<void>((resolve) => { finalWritten = resolve; });
    let finalPending = false;
    // An empty write can be swallowed by the stdout masker; wait on the actual final record.
    const writeFinal = eventsOutput === process.stdout ? (line: string): void => {
      process.stdout.write(line, () => finalWritten());
      finalPending = true;
    } : undefined;
    signalShutdown = Promise.race([Promise.allSettled([finalWrite, toolRuntime.dispose(), closeScriptApprovals()]), shutdownDeadline()])
      .then(() => process.exit(code));
    try {
      eventStream?.finish("interrupted", undefined, undefined, writeFinal);
    } catch {
      // A failed final write keeps the signal's exit code; the shutdown above proceeds.
    } finally {
      if (!finalPending) finalWritten();
    }
    signalTurnController?.abort(); // Stop the active request/retries without making exit wait for the provider.
  };
  const onSigint = (): void => exitOnSignal("SIGINT");
  const onSigterm = (): void => exitOnSignal("SIGTERM");
  if (ownsProcessSignals) {
    process.on("SIGINT", onSigint);
    process.on("SIGTERM", onSigterm);
  }
  // From here to the loop's own try, a throw in setup removes the listeners and stops the MCP children,
  // after a pending signal exit as the loop's finally does.
  setup.release = async () => {
    if (signalShutdown !== undefined) await signalShutdown;
    process.removeListener("SIGINT", onSigint);
    process.removeListener("SIGTERM", onSigterm);
    await closeScriptApprovals();
    await toolRuntime.dispose().catch(() => undefined);
  };
  // A prompt argument's one turn gets its stream at the takeover: a signal from here on writes its interrupted record.
  // It is provisional, written only by a signal, while no model turn has taken it over.
  let eventStreamProvisional = false;
  if (oneShot) {
    eventStream = newTurnEventStream();
    eventStreamProvisional = eventStream !== undefined;
  }

  // Phase 2A: a PERSISTENT governed memory store so session + project memory survives across
  // sessions and processes. Injectable (tests share one store across invocations); otherwise a core
  // `FileMemoryStore` at the resolved path (default `<workspace>/.omega/chat-memory.json`). The store
  // is reused as-is — no new memory primitive.
  // `graph: true`: associative recall over the same governed records (see the TUI controller for the
  // rationale). Non-TUI chat is the same product surface and must not have a weaker memory.
  const resolvedChatMemoryPath = resolveMemoryStorePath(args, workspaceRoot);
  if (io.memory === undefined) {
    const { ensureMemoryStoreMigrated } = await import("./user-data-migration.js");
    await ensureMemoryStoreMigrated(resolvedChatMemoryPath, {
      env: io.env ?? process.env,
      notice: (line) => {
        process.stderr.write(`${line}\n`);
      }
    });
  }
  const memory: MemoryStore = withKnownCredentialMemoryWrites(
    io.memory ?? new FileMemoryStore(resolvedChatMemoryPath, { graph: true }),
    io.env ?? process.env
  );
  sharedSocietyBrain = openSocietyBrain(args, { workspaceRoot, env: io.env ?? process.env });
  const toolWorkspaceId = resolveProjectId(args, workspaceRoot);
  // the one resolved `--user` value for every run, tool and session call of this chat.
  const userId = resolveChatUserId(args);
  let activeToolSessionId = "chat-session";
  const memoryTools = createChatMemoryTools({
    memory,
    ...(sharedSocietyBrain !== undefined ? { brain: sharedSocietyBrain } : {}),
    workspaceId: toolWorkspaceId,
    ...(userId !== undefined ? { userId } : {}),
    agentId: CHAT_AGENT_ID,
    getSessionId: () => activeToolSessionId,
  });
  let activeToolProjectId = toolWorkspaceId;
  let runtimeFlagshipOrgans = false;
  let runtimeForgeEnabled = false;
  let runtimePreactionDeny = false;
  let lastRunOutput: RunOutput | undefined;
  let lastTraceSink: InMemoryTraceSink | undefined;
  const workflowRouteState = createChatWorkflowRouteState();
  const preferredOrganismTaskTreeRoute = (): "auto" | "society" | "elastic" => {
    const mode = workflowRouteState.getMode();
    if (mode === "society") return "society";
    if (mode === "organism" || mode === "direct") return "auto";
    return "elastic";
  };
  let taskTreeReceipts: ChatTaskTreeReceiptRecord[] = [];
  let backgroundTasksForSocietyStatus: readonly {
    readonly id?: string;
    readonly task?: string;
    readonly target?: string;
    readonly status?: string;
  }[] = [];
  let lastWorkflowReceipt: ChatWorkflowTurnReceipt | undefined;
  const memoryStatusTools = [createMemoryStatusTool({
    memory,
    getProjectId: () => activeToolProjectId,
    getSessionId: () => activeToolSessionId,
    getAgentId: () => CHAT_AGENT_ID,
    ...(userId !== undefined ? { userId } : {}),
    getBrain: () => sharedSocietyBrain,
    getLastWorkflowReceipt: () => lastWorkflowReceipt,
  })];
  const toolingStatusTools = [createToolingStatusTool({
    workspaceRoot,
    getProjectId: () => activeToolProjectId,
    getTools: () => tools,
    getMcpToolNames: () => mcpToolNames,
    getMcpServers: () => config.mcpServers ?? [],
    getMcpNotes: () => mcpNotes,
    getMcpDiagnostics: () => mcpDiagnostics,
    getSubagents: () => chatSubagentsFor(workspaceRoot, { env: io.env ?? process.env }),
    getLastWorkflowReceipt: () => lastWorkflowReceipt,
    getFlags: () => ({
      learningEnabled: resolveLearningEnabled(cfgArgs),
      rsiEnabled: hasFlag(args, "--rsi"),
      flagshipOrgans: runtimeFlagshipOrgans,
      forgeEnabled: runtimeForgeEnabled,
    }),
  })];
  const societyStatusTools = [createSocietyStatusTool({
    workspaceRoot,
    getProjectId: () => activeToolProjectId,
    getSessionId: () => activeToolSessionId,
    getModel: () => model,
    getProviderId: () => activeProviderId,
    getTools: () => tools,
    getSubagents: () => chatSubagentsFor(workspaceRoot, { env: io.env ?? process.env }),
    getBrain: () => sharedSocietyBrain,
    getRouting: () => ({
      mode: workflowRouteState.getMode(),
      preferredOrganismTaskTreeRoute: preferredOrganismTaskTreeRoute(),
    }),
    getBackgroundTasks: () => backgroundTasksForSocietyStatus,
    getTaskTreeReceiptCount: () => taskTreeReceipts.length,
    getLastWorkflowReceipt: () => lastWorkflowReceipt,
    getFlags: () => ({
      fixedSocietyMemberTools: true,
      elasticMemberTools: true,
      taskTreeLiveSocietyTree: true,
    }),
  })];
  const workflowStatusTools = [createWorkflowStatusTool({
    workspaceRoot,
    getProjectId: () => activeToolProjectId,
    getSessionId: () => activeToolSessionId,
    getRoute: () => ({
      mode: workflowRouteState.getMode(),
      override: workflowRouteState.getMode(),
      preferredOrganismTaskTreeRoute: preferredOrganismTaskTreeRoute(),
    }),
    getTools: () => tools,
    getMcpServers: () => config.mcpServers ?? [],
    getTaskTreeReceiptCount: () => taskTreeReceipts.length,
    getLastWorkflowReceipt: () => lastWorkflowReceipt,
  })];
  const frameworkStatusTools = [createFrameworkStatusTool({
    workspaceRoot,
    getProjectId: () => activeToolProjectId,
    getSessionId: () => activeToolSessionId,
    getModel: () => model,
    getProviderId: () => activeProviderId,
    getTools: () => tools,
    getLastRunId: () => lastRunOutput?.id,
    getLastTraceEvents: () => lastTraceSink?.events.length ?? 0,
    getLastWorkflowReceipt: () => lastWorkflowReceipt,
    getFlags: () => ({
      learningEnabled: resolveLearningEnabled(cfgArgs),
      rsiEnabled: hasFlag(args, "--rsi"),
      flagshipOrgans: runtimeFlagshipOrgans,
      forgeEnabled: runtimeForgeEnabled,
      preactionDeny: runtimePreactionDeny,
      whyAvailable: (lastTraceSink?.events.length ?? 0) > 0,
    }),
  })];
  const harnessStatusTools = [createHarnessStatusTool({
    workspaceRoot,
    getProjectId: () => activeToolProjectId,
    getSessionId: () => activeToolSessionId,
    getTools: () => tools,
    getLastWorkflowReceipt: () => lastWorkflowReceipt,
    getFlags: () => ({
      harnessRuntimeAttached: false,
      durableRuntime: false,
    }),
  })];
  const organismStatusTools = [createOrganismStatusTool({
    workspaceRoot,
    getProjectId: () => activeToolProjectId,
    getSessionId: () => activeToolSessionId,
    getModel: () => model,
    getProviderId: () => activeProviderId,
    getTools: () => tools,
    getMcpServers: () => config.mcpServers ?? [],
    getRoute: () => ({
      mode: workflowRouteState.getMode(),
      override: workflowRouteState.getMode(),
      preferredOrganismTaskTreeRoute: preferredOrganismTaskTreeRoute(),
    }),
    getTaskTreeReceiptCount: () => taskTreeReceipts.length,
    getBackgroundTasks: () => backgroundTasksForSocietyStatus,
    getLastWorkflowReceipt: () => lastWorkflowReceipt,
    getFlags: () => ({
      setupConfigured: config.setup?.completedAt !== undefined,
      sharedSocietyBrain: sharedSocietyBrain !== undefined,
      learningEnabled: resolveLearningEnabled(cfgArgs),
      rsiEnabled: hasFlag(args, "--rsi"),
      flagshipOrgans: runtimeFlagshipOrgans,
      forgeEnabled: runtimeForgeEnabled,
      preactionDeny: runtimePreactionDeny,
      fixedSocietyMemberTools: true,
      elasticMemberTools: true,
    }),
  })];
  let realtimeAttachment: ReturnType<typeof restoreRealtimeAttachment>;
  const realtimeTools = [createRealtimeStatusTool({
    workspaceRoot,
    getProjectId: () => activeToolProjectId,
    getSessionId: () => activeToolSessionId,
    getAgentId: () => CHAT_AGENT_ID,
    getModel: () => model,
    getProviderId: () => activeProviderId,
    getAttachment: () => realtimeAttachment,
    getLastWorkflowReceipt: () => lastWorkflowReceipt,
    ...(io.env !== undefined ? { env: io.env } : {}),
    ...(io.fetch !== undefined ? { fetch: io.fetch } : {}),
  })];
  const safetyTools = [createSafetyStatusTool({
    workspaceRoot,
    getOperatorState: () => operatorState,
    getConfiguredReadRoots: () => config.setup?.sandboxRoots ?? [],
    getLastWorkflowReceipt: () => lastWorkflowReceipt,
  })];
  const componentTools = [createComponentStatusTool({
    getTools: () => tools,
    getLastWorkflowReceipt: () => lastWorkflowReceipt,
  })];
  toolRuntime.addSearchableTools(memoryTools);
  toolRuntime.addSearchableTools(memoryStatusTools);
  toolRuntime.addSearchableTools(toolingStatusTools);
  toolRuntime.addSearchableTools(societyStatusTools);
  toolRuntime.addSearchableTools(workflowStatusTools);
  toolRuntime.addSearchableTools(frameworkStatusTools);
  toolRuntime.addSearchableTools(harnessStatusTools);
  toolRuntime.addSearchableTools(organismStatusTools);
  toolRuntime.addSearchableTools(realtimeTools);
  toolRuntime.addSearchableTools(safetyTools);
  toolRuntime.addSearchableTools(componentTools);
  tools.push(...filterBenchmarkIsolationTools([
    ...memoryTools,
    ...memoryStatusTools,
    ...toolingStatusTools,
    ...societyStatusTools,
    ...workflowStatusTools,
    ...frameworkStatusTools,
    ...harnessStatusTools,
    ...organismStatusTools,
    ...realtimeTools,
    ...safetyTools,
    ...componentTools,
  ], io.env ?? process.env)); const learnedSkills = await loadLiveLearnedSkillSet({ workspaceRoot, env: io.env ?? process.env, off: hasFlag(args, "--no-learned-skills"), ...(json ? {} : { note: (text: string) => writeOut(io, text) }) }); tools.push(...learnedSkills.registeredTools); toolRuntime.addSearchableTools(learnedSkills.registeredTools); const oneShotWorkspaceTransactions = oneShot ? createSafeWorkspaceTransactions(workspaceRoot) : undefined; if (oneShotWorkspaceTransactions !== undefined) { const snapshotTool = createWorkspaceSnapshotTool(oneShotWorkspaceTransactions); tools.push(snapshotTool); toolRuntime.addSearchableTools([snapshotTool]); } // SW-TOOLS-11 + CLTH transactional workspace checkpoints

  // Phase 3C protection: an interactive confirmation gate for destructive/irreversible commands,
  // wired through the runtime's DESIGNED tool-approval seam (`approveTool` on `createOmega`). The
  // chat tools wire `terminal_exec` with `approval: { mode: "always" }`, so the runtime routes EVERY
  // terminal_exec call through `resolveToolApproval` → this handler, which hands the runtime the full
  // command via `request.arguments`. The handler classifies the concrete command with the REAL risk
  // classifier (`classifyOmegaCommandRisk`); low/moderate auto-approve (no prompt), high/critical
  // prompt `io.confirm` (fail-closed). A denial returns a blocked tool result and the session
  // continues. The sandbox denylist/anti-leak still runs at execution time on APPROVED commands, so
  // the 1B hard blocks (rm -rf, .git/.env) stay blocked regardless of confirmation — this gate is the
  // gray zone (risky-but-allowed), never a bypass of the hard blocks.
  // X16/X17 undo+redo: each approved file_write records {before, after} for the edited path. `/undo`
  // restores `before` (or deletes a newly-created file) and moves the entry to the redo stack; `/redo`
  // re-applies `after` and moves it back. A fresh edit clears the redo stack (standard editor LIFO).
  // In-session only.
  const runtimePermissionMode = () => permissionModeForChatRun(operatorState.permissionMode);
  const sessionEgressHostSources = new Map<string, Set<EgressHostSource>>();
  const approveTool = makeChatApproveTool(promptIo, isTty, mentionSandbox, json, () => operatorState.approvedCommandPrefixes, (path, before, after) => {
    editUndoStack.push({ path, before, after });
    editRedoStack.length = 0; // a new edit invalidates the redo history
  }, (prefix) => {
    // Quick-pick "session" approval: register the exact command so an identical re-issue auto-approves
    // (same store `/approve <prefix>` writes to). De-duplicated; bounded by normal session lifetime.
    if (prefix.length > 0 && !operatorState.approvedCommandPrefixes.includes(prefix)) {
      operatorState.approvedCommandPrefixes.push(prefix);
    }
  }, runtimePermissionMode,
  // W1-05 durable "always" rules bite in LINE MODE too — same store the TUI overlay saves to and
  // `/permissions rules` lists on this surface, read fresh per approval so a `/permissions revoke`
  // applies immediately; a store whose hash chain fails verification is IGNORED (fail-closed).
  () => {
    const rulesSnapshot = loadApprovalRules(workspaceRoot);
    return rulesSnapshot.chainOk ? rulesSnapshot.rules : [];
  },
  // GATE-CMP-019 — directory trust bites HERE too. This argument was `undefined`, which the gate
  // reads as `?? true`: a directory the operator answered "reduced" for still replayed both
  // remembered auto-approvals (a `/approve <prefix>` session entry and a saved durable "always"
  // rule) the moment the session ran in line mode instead of the TUI. Same decision store, same
  // constructor as the other two assemblies, read fresh per approval.
  directoryTrustAutoApprovalGate({ workspaceRoot, env: io.env ?? process.env }),
  () => operatorState.browserAutonomy, undefined, getSubagents,
  (host, kind) => { recordEgressHostSource(sessionEgressHostSources, host, kind); });
  // GATE-CT-018 — a decline binds the FILE, not just the tool call that asked. Wrapping here (rather
  // than inside the gate) keeps the refusal ABOVE every remembered approval: a saved "always" rule
  // must not outrank a decline the operator gave a moment ago in this same conversation.
  const approveToolGoverned = enforceDeclinedWrites({
    approveTool: withOrchestrationScriptGateRecording(approveTool, autonomyTools.orchestrationScriptRecorder),
    declinedWritePaths: operatorState.declinedWritePaths,
    workspaceRoot,
    permissionMode: runtimePermissionMode
  });
  // Phase 6B: opt-in default-deny pre-action authorizer. With `--preaction-deny`, every tool call is
  // intercepted BEFORE execution; only tools whose read-only claim counts (`countsAsReadOnlyTool`) are trusted to pass
  // through. The chat-owned Omega runtime module constructs the authorizer and flagship framework
  // organs so this loop stays focused on terminal session orchestration.
  // S5 Glass Mind — PER-RUN TRACE SINK: a shared InMemoryTraceSink accumulates all runtime trace events
  // across turns. Before each turn we snapshot the current event count; after the turn we slice from
  // that index to construct a per-turn view for /why attribution. Additive: no behavior change, no extra
  // output. The sink is passed into createOmega so the runtime writes into it automatically.
  const sharedTraceSink = new InMemoryTraceSink({ maxEvents: CHAT_TRACE_SINK_MAX_EVENTS });
  let activeTurnTraceBuffer: TraceEvent[] | undefined; const capturingTraceSink = createCapturingTraceSink(sharedTraceSink, () => activeTurnTraceBuffer); const turnActivityTrace = createChatCommandTurnTrace(capturingTraceSink, eventsOutput !== undefined);
  const rsiEnabled = hasFlag(args, "--rsi");

  // GATE-CMP-019 (twin) — the directory-trust CORE/SEAM DELTA names TWO relaxations "reduced" is
  // meant to withhold: the remembered terminal auto-approvals above, and folding UNTRUSTED repo
  // instruction files (AGENTS.md/CLAUDE.md/…) into the system prompt. The TUI passes this; line mode
  // did not, so a reduced directory's CLAUDE.md was still read to the model here. Fresh per read, so
  // a mid-session decision applies to the next `/instructions reload`.
  const instructionFileEvents = new InstructionFileEvents(); let instructionTrust = false; // the gate the cached prompt was built with
  // A reload passes `fresh`: a new config load applies this moment's trust to the project config's setup fields.
  const readProjectInstructions = (fresh = false) => collectProjectInstructions({
    workspaceRoot,
    cwd: instructionFileCwd(workspaceRoot),
    env: io.env ?? process.env,
    touchedPaths: instructionFileEvents.touchedPaths,
    config: fresh ? loadChatConfig(workspaceRoot, io.env ?? process.env) : config,
    trustAllowsFileInstructions: instructionTrust = directoryTrustAllowsRelaxations({ workspaceRoot, env: io.env ?? process.env })
  });
  let projectInstructionStatus = readProjectInstructions();
  let projectInstructionText = projectInstructionSystemText(projectInstructionStatus);
  // TUI-B08 (X15) — one launch line when trust keeps the instruction files out (it used to be silent). Line mode
  // has no /trust, so it names the flag that re-decides; on stderr, so a --json stream stays one record per line.
  const withheldLine = directoryTrustWithheldLine(directoryTrustWithheldFiles(projectInstructionStatus), "omega chat --trust-directory trusted (at a terminal)");
  if (withheldLine !== undefined) process.stderr.write(`omega chat: ${withheldLine}\n`);
  const {
    app,
    preActionAuthorizer,
    preactionDeny,
    flagshipOrgans,
    forgeEnabled, forgeTools,
    composeAgentInstructions,
    toolSurface, reducedRunStop
  } = createChatOmegaRuntime({
    args,
    cfgArgs,
    provider: reasoningProvider,
    getProvider: () => activeProvider,
    model: activeProviderId,
    tools,
    // MCP servers are operator-enabled; Omega MCP v3.1 smart routing auto-defers >12 MCP tools behind tool_search unless opted out.
    oneShot,
    alwaysVisibleToolNames: [
      ...(toolRuntime.mcpSmartRouting?.active === true
        ? toolRuntime.mcpSmartRouting.eagerToolNames
        : [...mcpToolNames]),
      ...learnedSkills.registeredTools.map((tool) => tool.name),
      ...(autonomyTools.orchestrationRuns !== undefined && tools.some((tool) => tool.name === ORCHESTRATION_SCRIPT_TOOL_NAME)
        ? [ORCHESTRATION_SCRIPT_TOOL_NAME] : []),
    ],
    // Benchmark hard isolation attests the exact inventory, so it keeps the full surface here too.
    hardIsolationProven: toolRuntime.hardIsolationProven, forgeHost: { workspaceRoot, toolSearch: toolRuntime, writeNote: (text) => writeOut(io, text) }, // forgeHost: the forge's store directory, the tool_search index and its startup lines (chat-forge-wiring.ts)
    memory,
    approveTool: approveToolGoverned,
    // Plan mode reaches the gate for EVERY writer, and a reduced directory for every network tool.
    ...chatApprovalPosture(runtimePermissionMode, directoryTrustAutoApprovalGate({ workspaceRoot, env: io.env ?? process.env })),
    sandboxFactory,
    // The runtime writes into the SAME shared sink `/why` reads back, and — only when an
    // operator configured a collector or a trace file — into the egress beside it. The activity
    // adapter observes only the foreground run's existing lifecycle, never its draft content.
    trace: teeWithDefaultTraceEgress(turnActivityTrace),
    isTty,
    json, ...chatReducedRunStopOption(io, isTty, workspaceRoot), // nobody can answer: a reduced directory stops the run at its first command or network tool
    onLifecycleHookAudit: createLifecycleHookConfigWarner((line) => { if (json) process.stderr.write(`omega chat: ${line}\n`); else writeOut(io, `omega chat: ${line}\n`); }), io // skipped .omega/hooks.json entries, once per error set
  });
  runtimeFlagshipOrgans = flagshipOrgans;
  runtimeForgeEnabled = forgeEnabled;
  runtimePreactionDeny = preactionDeny;
  const effectiveEnv = io.env ?? process.env;
  const notifySettingsStore = fileNotifySettingsStore(notifySettingsFilePath(effectiveEnv));
  const notifyRouter = createNotifyRouter({
    loadSettings: () => notifySettingsStore.load(),
    env: effectiveEnv,
    ...(io.fetch !== undefined ? { fetchImpl: io.fetch } : {}),
    writeTerminal: (decision) => {
      if (!json) notifyTerminal(decision, (text) => writeOut(io, text));
    },
    onNotify: (payload) => {
      void runWorkspaceLifecycleHooks({
        workspaceRoot,
        env: effectiveEnv,
        event: "Notification",
        reason: payload.kind,
        message: payload.message
      }).catch(() => undefined);
    }
  });
  const verifyTreeController = createVerifyTreeController({
    initialMode: resolveVerifyTreeMode({ args, env: effectiveEnv, config }),
    env: effectiveEnv,
    persistToUserConfig: isInteractiveChatIo(io)
  });
  const explicitMemoryStorePath = valueAfter(args, "--memory-store");
  const memoryScopedTrajectoryStore =
    explicitMemoryStorePath !== undefined && config.trajectdb?.storePath === undefined
      ? path.join(path.dirname(path.resolve(workspaceRoot, explicitMemoryStorePath)), "trajectories.jsonl")
      : undefined;
  const vitestIsolatedTrajectoryStore =
    memoryScopedTrajectoryStore === undefined
    && process.env["VITEST"] !== undefined
    && io.env?.["OMEGA_HOME"] === undefined
    && io.env?.["HOME"] === undefined
    && config.trajectdb?.storePath === undefined
    && userId === undefined
      ? path.join(workspaceRoot, ".omega", "trajectories.jsonl")
      : undefined;
  const echoBackendOnly = valueAfter(args, "--backend")?.trim().toLowerCase() === "echo"
    && config.trajectdb?.storePath === undefined
    && effectiveEnv["OMEGA_TRAJECTDB_URL"] === undefined
    && effectiveEnv["TRAJECTDB_URL"] === undefined;
  const trajectDbBridge = createTrajectDbBridge({
    workspaceRoot,
    env: effectiveEnv,
    ...(userId !== undefined ? { userId } : {}),
    ...(config.trajectdb !== undefined ? { config: config.trajectdb } : {}),
    ...(memoryScopedTrajectoryStore !== undefined
      ? { storePath: memoryScopedTrajectoryStore }
      : vitestIsolatedTrajectoryStore !== undefined
        ? { storePath: vitestIsolatedTrajectoryStore }
        : {}),
    persistConfig: isInteractiveChatIo(io)
  });
  if (
    io.provider === undefined
    || effectiveEnv["OMEGA_TRAJECTDB_URL"] !== undefined
    || (config.trajectdb !== undefined && ownField(config.trajectdb, "url") !== undefined)
  ) {
    void trajectDbBridge.warmupAutoDetect();
  }
  let livingMemoryCoordinator: LivingMemoryCoordinator | undefined;
  let lineSlashCommandsFn: () => readonly string[] = () => [];
  const lineChatEnvironment = (detail?: "compact" | "detailed"): ChatOperatingEnvironment => {
    const base: ChatOperatingEnvironment = {
      cwd: workspaceRoot,
      model: activeProviderId,
      permissionMode: operatorState.permissionMode,
      browserAutonomy: operatorState.browserAutonomy,
      toolSurface,
      ...(userId !== undefined ? { userId } : {})
    };
    if (oneShot || io.oneShot === true || toolSurface.mode === "lean") {
      return base;
    }
    const mcpServers: OmegaTuiSelfAwarenessMcpServer[] = mcpDiagnostics.map((diag) => ({
      name: diag.name,
      status: diag.status === "imported" ? "connected" : "unavailable",
      ...(diag.status === "imported" ? { toolCount: diag.toolCount } : {})
    }));
    const vtStats = verifyTreeController.getStats();
    const tdbStatus = trajectDbBridge.getStatus();
    const tdbUrl = ownField(tdbStatus, "url");
    const lmTelemetry = livingMemoryCoordinator?.telemetry();
    const selfAwareness: OmegaTuiSelfAwarenessInput = {
      surface: "cli",
      registeredSlashCommands: lineSlashCommandsFn(),
      model: activeProviderId,
      workspacePath: workspaceRoot,
      permissionMode: operatorState.permissionMode,
      mcpServers,
      mcpToolCount: mcpToolNames.size,
      ...(toolRuntime.mcpSmartRouting !== undefined ? {
        mcpSmartRouting: {
          active: toolRuntime.mcpSmartRouting.active,
          deferredCount: toolRuntime.mcpSmartRouting.deferredCount,
          totalMcpTools: toolRuntime.mcpSmartRouting.totalMcpTools,
          savedTokens: toolRuntime.mcpSmartRouting.savedTokens,
          savingsPct: toolRuntime.mcpSmartRouting.savingsPct
        }
      } : {}),
      loadedSkills: learnedSkills.entries.map((entry) => entry.name),
      forgedTools: forgeTools,
      hooks: inspectTuiSelfAwarenessHooks(workspaceRoot, io.env ?? process.env),
      memory: {
        enabled: true,
        learningEnabled: resolveLearningEnabled(cfgArgs),
        scopes: userId !== undefined && userId.length > 0 ? ["session", "user", "workspace"] : ["session", "workspace"]
      },
      ...(lmTelemetry !== undefined ? {
        livingMemory: {
          enabled: lmTelemetry.enabled,
          autoRecall: lmTelemetry.enabled,
          autoCapture: lmTelemetry.enabled,
          recallCount: lmTelemetry.recallCount,
          episodesCaptured: lmTelemetry.episodesCaptured,
          episodesSinceLastDream: lmTelemetry.episodesSinceLastDream,
          dreamCount: lmTelemetry.dreamCount,
          dreamReady: lmTelemetry.dreamReady
        }
      } : {}),
      verifyTree: {
        mode: vtStats.mode,
        ...(vtStats.lastReceipt !== undefined ? { lastVerdict: vtStats.lastReceipt.verdict } : {}),
        totalRuns: vtStats.totalRuns,
        totalRollbacks: vtStats.totalRollbacks
      },
      trajectDb: {
        connected: tdbStatus.connected,
        ...(tdbUrl !== undefined ? { url: tdbUrl } : {}),
        storePath: tdbStatus.storePath,
        totalTrajectories: tdbStatus.totalTrajectories,
        recallEnabled: tdbStatus.recallEnabled
      },
      instructionFiles: {
        loaded: projectInstructionStatus.sources
          .filter((source) => source.included && source.kind === "file")
          .map((source) => source.path ?? source.title),
        withheldCount: projectInstructionStatus.sources.filter(
          (source) => !source.included && source.omittedReason === "not trusted"
        ).length
      },
      sandbox: {
        mode: toolRuntime.hardIsolationProven ? "docker" : "local workspace",
        isolated: toolRuntime.hardIsolationProven
      },
      browser: {
        available: tools.some((tool) => tool.name === "browser_open"),
        autonomy: operatorState.browserAutonomy
      },
      deployCliAvailable: true
    };
    return {
      ...base,
      tuiSelfAwareness: selfAwareness,
      ...(detail !== undefined ? { tuiSelfAwarenessDetail: detail } : {})
    };
  };
  const initialChatAgent = chatAgent(activeProviderId, tools, projectInstructionText, lineChatEnvironment());
  let memberBaseAgentSpec: AgentSpec = initialChatAgent.spec;
  let lastLineBaseInstructions: string = initialChatAgent.spec.instructions;
  let refreshMemberToolBridge = (): void => {}; let memoryBlockSection = ""; // the project memory-block section the composed prompt ends with ("" sends none)
  const composeChatAgent = (next: ReturnType<typeof chatAgent>): ReturnType<typeof chatAgent> => ({
    ...next,
    spec: {
      ...next.spec,
      instructions: withChatMemoryBlockSection(learnedSkills.composeInstructions(composeAgentInstructions(next.spec.instructions)), memoryBlockSection),
      // Registered for a folder that withholds its skills: load_skill joins the request once a trust decision loads one.
      ...(learnedSkills.tools.length === 0 && learnedSkills.registeredTools.length > 0 && next.spec.tools !== undefined ? { tools: next.spec.tools.filter((name) => name !== LOAD_SKILL_TOOL_NAME) } : {})
    }
  });
  let agent = composeChatAgent(initialChatAgent);
  app.registerAgent(agent);
  const renderProjectPrompt = (text: string | undefined) => chatAgent(activeProviderId, tools, text, lineChatEnvironment()).spec.instructions; const instructionTrustChanged = () => instructionTrust !== directoryTrustAllowsRelaxations({ workspaceRoot, env: io.env ?? process.env });
  const reloadProjectInstructions = (): typeof projectInstructionStatus => {
    projectInstructionStatus = readProjectInstructions(true);
    const previous = projectInstructionText;
    projectInstructionText = projectInstructionSystemText(projectInstructionStatus);
    const wasDefaultBase = memberBaseAgentSpec.instructions === lastLineBaseInstructions;
    memberBaseAgentSpec = refreshInstructionSpec(memberBaseAgentSpec, previous, projectInstructionText, renderProjectPrompt);
    if (wasDefaultBase) lastLineBaseInstructions = memberBaseAgentSpec.instructions;
    agent = composeChatAgent({ ...agent, spec: memberBaseAgentSpec });
    app.registerAgent(agent);
    refreshMemberToolBridge();
    return projectInstructionStatus;
  };
  // Directory trust changed in this session (`/trust`, or a decision another process records): read the learned skills
  // again so a project skill the folder withheld reaches the index and load_skill before the next model turn.
  const refreshLearnedSkills = async (): Promise<readonly string[]> => {
    if (!learnedSkills.trustChanged()) return [];
    const before = new Set(learnedSkills.entries.map((entry) => entry.name));
    await learnedSkills.reload();
    agent = composeChatAgent({ ...agent, spec: memberBaseAgentSpec });
    app.registerAgent(agent);
    refreshMemberToolBridge();
    return learnedSkills.tools.length > 0 ? learnedSkills.entries.map((entry) => entry.name).filter((name) => !before.has(name)) : [];
  };

  const sessionRuntime = await createChatSessionRuntime({
    args,
    workspaceRoot,
    io,
    agent: agent.spec,
    rsiEnabled
  });
  const {
    sessionId,
    projectId,
    sessionStore,
    sessionRecord,
    history,
    restoredTurns: liveRestoredTurns, restoredTurnCount,
    restoredInputHistory
  } = sessionRuntime; const restoredTurns = liveRestoredTurns + restoredTurnCount.summarized + restoredTurnCount.uncountedSummaries; // a resumed fold counts its summary
  instructionFileEvents.restore(sessionId, sessionRecord, sessionStore, workspaceRoot);
  activeElasticSessionId = sessionId;
  activeToolSessionId = sessionId;
  activeToolProjectId = projectId;
  realtimeAttachment = restoreRealtimeAttachment(sessionRecord);
  operatorState.title = sessionRuntime.restoredTitle ?? operatorState.title;
  taskTreeReceipts = [...restoreTaskTreeReceipts(sessionRecord)];
  autonomyTools.attachTaskTreeReceipts(() => taskTreeReceipts);
  if (sessionRuntime.restoredRsiSpec !== undefined) {
    memberBaseAgentSpec = restoreInstructionSpec(sessionRuntime.restoredRsiSpec, projectInstructionText, renderProjectPrompt);
    agent = composeChatAgent({ ...agent, spec: memberBaseAgentSpec });
    app.registerAgent(agent);
  }
  refreshMemberToolBridge = () => {
    memberToolBridge.configure({
      runtime: trackMemberInstructionFiles(app.runtime, () => liveChatSessionRef(sessionStore)?.sessionId ?? sessionId, instructionFileEvents),
      // Members are sent their own tools, so their prompt is rendered for those tools.
      baseAgent: chatMemberBaseAgentSpec(memberBaseAgentSpec, memberSafeTools(tools)),
      tools,
      sessionId,
      workspaceId: projectId,
      ...(userId !== undefined ? { userId } : {}), ...(resolveSocietyMemberCopiesFromArgs(cfgArgs) ? { memberCopies: chatSocietyMemberCopyTools({ workspaceRoot, tools }) } : {}),
    });
  };
  refreshMemberToolBridge(); const memoryBlockSend = resolveChatMemoryBlockSend(cfgArgs); const readChatMemoryBlocks = chatScopeMemoryBlockReader(memory, () => ({ projectId, agentId: CHAT_AGENT_ID })); const refreshChatMemoryBlockSection = async (): Promise<void> => { const blocksPart = memoryBlockSend.enabled ? renderChatMemoryBlockSection(planChatMemoryBlockSend((await readChatMemoryBlocks().catch(() => undefined)) ?? [], memoryBlockSend.capTokens)) : ""; let livingPart = ""; if (resolveLearningEnabled(cfgArgs)) { try { const { hydrateAgentWithLivingBrief } = await import("./living-memory-hook.js"); const hydrated = await hydrateAgentWithLivingBrief({ agent: { ...agent.spec, instructions: "" }, memory, tenant: { scope: "workspace", workspaceId: projectId, agentId: CHAT_AGENT_ID, ...(userId !== undefined ? { ownerId: userId } : {}), strict: false }, enabled: true, maxTokens: 600 }); if (hydrated.injected && typeof hydrated.agent.instructions === "string") livingPart = hydrated.agent.instructions.trim(); } catch { /* fail-safe */ } } const next = [blocksPart, livingPart].filter((s) => s.length > 0).join("\n\n"); if (next === memoryBlockSection) return; memoryBlockSection = next; agent = composeChatAgent({ ...agent, spec: memberBaseAgentSpec }); app.registerAgent(agent); }; // + Wave-12 Living Wake-Up Brief: read each turn, so a block or distilled skill made mid-session reaches the next turn
  // Phase 2B control switch: lifelong-learning capture/promotion is ON by default and disabled by
  // `--no-learning` (alias `--learning off`). With it OFF, a correction is NOT captured/promoted, so
  // no convention record is written and later sessions recall nothing — the falsifiable control that
  // proves the learning gain is the LEARNING, not the base model.
  const learningEnabled = resolveLearningEnabled(cfgArgs);
  livingMemoryCoordinator = createLivingMemoryCoordinator({
    memory,
    projectId,
    workspaceRoot,
    agentId: CHAT_AGENT_ID,
    ...(userId !== undefined ? { userId } : {}),
    enabled: learningEnabled,
    dreamStateDir: path.join(workspaceRoot, ".omega"),
    trajectDb: trajectDbBridge
  });
  void livingMemoryCoordinator.refreshDreamHistory();
  // Phase 3B recovery: a chat turn that fails on a TRANSIENT provider error (5xx / dropped connection
  // / rate limit / timeout) is retried with bounded exponential backoff so a provider blip does not
  // kill the session; a non-transient error (4xx / auth / content policy) fails the turn immediately,
  // and an interrupt is never retried. `--max-retries N` (default 2; 0 disables) sets the budget.
  const maxRetries = resolveMaxRetries(cfgArgs);
  const sleep = io.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  let lastAssistantMessage = sessionRuntime.lastAssistantMessage;
  const setupCompleted = config.setup?.completedAt !== undefined;
  renderChatSessionStart({
    io,
    json,
    agentId: agent.spec.id,
    model, requestedModel: requestedModel?.name,
    workspaceRoot,
    projectId,
    sessionId,
    durableRunId: sessionRecord.id,
    restoredTurns: liveRestoredTurns, restoredTurnCount,
    mcpNotes,
    setupConfigured: setupCompleted,
    keylessFallback
  });
  if (!json && isTty && restoredTurns === 0 && !setupCompleted && io.oneShot !== true) { // setup-mode commands: none for a one-shot
    // First run, before the first command: one Sandbox: line, only where chat's own shell runs here without a mount namespace
    // or the workspace's project asks for a network-none sandbox this host cannot confine (chatSandboxStartLine); detail: omega doctor sandbox.
    const networkNoneNotice = await chatSessionSandboxStartLine(workspaceRoot, () => chatNetworkNoneHost(io.sandboxNetworkHost), chatOwnShell(workspaceRoot, toolRuntime, io), chatOrchestrationScriptsRequested(args, io.env ?? process.env));
    if (networkNoneNotice !== undefined) writeOut(io, `  ${networkNoneNotice}\n`);
    const setupBackend = chatProviderBackendId(valueAfter(cfgArgs, "--backend"));
    writeOut(io, formatChatSetupRequiredGuidance(buildChatSetupRequiredGuidance({
      workspaceRoot,
      projectId,
      config,
      backend: setupBackend,
      model,
      hasMcpServers: (config.mcpServers?.length ?? 0) > 0,
      preactionDeny,
      cause: "project-config",
      detail: "Project chat setup has not completed; run the setup action below before relying on this session for release work.",
      providerReady: true
    }), false));
  }

  let turn = 0;
  // X6: session cost/token accumulation. Per-turn usage flows on RunOutput.usage; we sum it and (when
  // the model's price is known) a USD estimate, surfaced as a per-turn card + the `/cost` command.
  const sessionCost: ChatSessionCost = { inputTokens: 0, outputTokens: 0, usd: 0, priced: false, unpricedTurns: 0, unpricedReasons: [] }; const liveSessionEntry = !ownsProcessSignals || oneShot || json ? undefined : registerLiveSession({ sessionId, workspace: workspaceRoot, surface: "line", env: io.env ?? process.env, approvalsTracked: false }); const liveSessionTimer = liveSessionEntry === undefined ? undefined : setInterval(() => liveSessionEntry.update({ sessionId: liveChatSessionRef(sessionStore)?.sessionId ?? sessionId, state: turnInFlight ? "working" : "idle", costUsd: sessionCost.usd, costPriced: sessionCost.priced }), 1000); liveSessionTimer?.unref?.(); // the live view (`omega sessions --live`)
  const sentinelTokenBudget = numericValueAfter(cfgArgs, "--token-budget");
  const sentinelCostBudgetUsd = numericValueAfter(cfgArgs, "--cost-budget-usd");
  const sentinel = new ChatSentinel({
    ...(sentinelTokenBudget !== undefined ? { tokenBudget: sentinelTokenBudget } : {}),
    ...(sentinelCostBudgetUsd !== undefined ? { costBudgetUsd: sentinelCostBudgetUsd } : {})
  });
  // SOC-S2 — side calls (societies, task-tree and background lanes) join `sessionCost` as they finish; budgets bind a society.
  const sessionSpend = createChatSessionSpend({
    cost: sessionCost,
    getModel: () => model,
    priceUsage: (usage) => priceChatTurn({ providerId: activeProviderId, usage, model, route: activeProvider.route }),
    billed: () => sentinel.status, // S2-spend-b: a society checks the sentinel's own billed totals (thinking tokens included)
    ...(sentinelTokenBudget !== undefined ? { tokenBudget: sentinelTokenBudget } : {}),
    ...(sentinelCostBudgetUsd !== undefined ? { costBudgetUsd: sentinelCostBudgetUsd } : {})
  });

  // S5 Glass Mind — per-turn state for /why attribution and pre-turn cognition header:
  //   lastRunOutput: the RunOutput from the MOST RECENT completed turn (undefined before any turn runs).
  //   lastTraceSink: a per-turn InMemoryTraceSink sliced from sharedTraceSink after each run, holding
  //     only the trace events from that turn (so /why attributes the correct turn, not the session).
  //   lastCognitionClass: the CognitionClassification computed pre-turn (used for gate-agreement on
  //     the interactive confirm path AND stored additively on the --json turn record).
  let lastCognitionClass: CognitionClassification | undefined;
  lastWorkflowReceipt = restoreWorkflowReceipt(sessionRecord);
  const backgroundRuntime = await createChatBackgroundRuntime({
    app,
    provider: reasoningProvider,
    getProvider: () => activeProvider,
    memory,
    tools,
    io,
    // A lane's approval reads the SAME coordinated input the foreground gate reads — never a second
    // readline on stdin racing the REPL for the operator's next line.
    approvalIo: promptIo,
    isTty,
    json,
    sessionStore,
    sessionRecord,
    sessionId,
    projectId,
    ...(userId !== undefined ? { userId } : {}),
    workspaceRoot,
    getAgentSpec: () => agent.spec,
    getHistory: () => history,
    // GATE-CT-018 — a lane inherits the conversation's declines.
    declinedWritePaths: operatorState.declinedWritePaths,
    permissionMode: () => operatorState.permissionMode,
    browserAutonomy: () => operatorState.browserAutonomy,
    // The policy object the session's browser tools were built with, so the lanes attest what the tools enforce.
    browserOriginPolicy: toolRuntime.browserOriginPolicy,
    maxRetries,
    sleep,
    getSubagents,
    onLaneUsage: (usage) => sessionSpend.add(usage),
    ...(preActionAuthorizer !== undefined ? { preActionAuthorizer } : {})
  });
  const backgroundTasks = backgroundRuntime.tasks;
  backgroundTasksForSocietyStatus = backgroundTasks;
  const waitForRunningBackgroundTasks = backgroundRuntime.waitForRunningBackgroundTasks;
  const startBackgroundTask = backgroundRuntime.startBackgroundTask;
  autonomyTools.attachBackgroundRuntime(backgroundRuntime);
  const resumeBackgroundTask = backgroundRuntime.resumeBackgroundTask;
  const pinnedContexts: ChatPinnedContext[] = restorePinnedContexts(sessionRecord);

  const healthRuntime = createChatHealthRuntime({
    workspaceRoot,
    projectId,
    sessionId,
    getSessionId: () => liveChatSessionRef(sessionStore)?.sessionId ?? sessionId,
    tools,
    mcpToolNames,
    mcpConfigured: config.mcpServers?.length ?? 0,
    mcpNotes,
    memoryStore: io.memory === undefined ? resolveMemoryStorePath(args, workspaceRoot) : "injected",
    sessionStore: io.sessionStore === undefined ? resolveSessionStorePath(args, workspaceRoot) : "injected",
    setupConfigured: setupCompleted,
    preactionDeny,
    ...(io.env !== undefined ? { env: io.env } : {}),
    ...(io.fetch !== undefined ? { fetch: io.fetch } : {}),
    getAgentId: () => agent.spec.id,
    getModel: () => model,
    getProviderId: () => chatVendor ?? activeProviderId,
    getTurn: () => turn,
    getHistory: () => history,
    getCost: () => sessionCost,
    getSentinel: () => sentinel.status,
    getBackgroundTasks: () => backgroundTasks,
    getLastRunId: () => lastRunOutput?.id,
    getLastTraceEvents: () => lastTraceSink?.events.length ?? 0,
    getRealtimeAttachment: () => realtimeAttachment,
    getPinnedContexts: () => pinnedContexts,
    getOperator: () => operatorSnapshot(operatorState),
    ...(toolRuntime.getShellReadinessFailure !== undefined ? { getShellReadinessFailure: toolRuntime.getShellReadinessFailure } : {})
  });
  const {
    context: slashCtx,
    registry: slashRegistry,
    completionNames,
    emptyLineWizardCommand
  } = createChatSlashComposition({
    getSessionSpend: () => sessionSpend, // an automatic fold's helper call counts toward /cost and the budgets
    getEgressHosts: () => [...sessionEgressHostSources.keys()].sort(),
    getEgressHostEntries: () => snapshotEgressHostEntries(sessionEgressHostSources),
    args,
    cfgArgs,
    io,
    promptIo,
    getSignal: getControlPromptSignal,
    json,
    isTty,
    usingReadline,
    rich,
    activityIndicatorEnabled,
    workspaceRoot,
    projectId,
    ...(userId !== undefined ? { userId } : {}),
    sessionId,
    config,
    browserOriginPolicy: toolRuntime.browserOriginPolicy,
    provider: reasoningProvider,
    chatVendor,
    app,
    tools,
    mcpToolNames,
    mcpNotes,
    mcpDiagnostics,
    getMcpServers: () => {
      const configured = config.mcpServers ?? [];
      const pluginServers = toolRuntime.pluginMcpServers ?? [];
      if (pluginServers.length === 0) return configured;
      const seen = new Set(configured.map((sv) => sv.name.toLowerCase()));
      const extra = pluginServers.filter((sv) => !seen.has(sv.name.toLowerCase()));
      return extra.length > 0 ? [...configured, ...extra] : configured;
    },
    ...(toolRuntime.getShellReadinessFailure !== undefined ? { getShellReadinessFailure: toolRuntime.getShellReadinessFailure } : {}),
    getMcpSmartRouting: () => toolRuntime.mcpSmartRouting,
    verifyTree: verifyTreeController,
    trajectDb: trajectDbBridge,
    livingMemory: livingMemoryCoordinator,
    mentionSandbox,
    memory,
    operatorState,
    sessionStore,
    sessionRecord,
    history,
    restoredInputHistoryEntries: restoredInputHistory.length,
    sessionCost,
    sentinel,
    sentinelTokenBudget,
    sentinelCostBudgetUsd,
    maxRetries,
    getActiveTurnQueueSnapshot: () => activeTurnCommands?.snapshot() ?? emptyChatActiveTurnQueueSnapshot(),
    removeActiveTurnQueueItem: (id) => activeTurnCommands!.removeItem(id),
    editActiveTurnQueueItem: (id, text) => activeTurnCommands!.editItem(id, text),
    clearActiveTurnQueue: () => activeTurnCommands!.clearItems(),
    learningEnabled,
    rsiEnabled,
    flagshipOrgans,
    forgeEnabled, forgeTools,
    preactionDeny,
    editUndoStack, learnedSkillRows: () => learnedSkillRows(learnedSkills), // SW-TOOLS-11: line-mode /skills lists the learned set
    editRedoStack,
    backgroundRuntime,
    getOrchestrationRuns: () => autonomyTools.orchestrationRuns, // /scripts
    backgroundTasks,
    taskTreeReceipts,
    pinnedContexts,
    persistPinnedContexts: () => persistSessionPinnedContexts(sessionStore, resolveLiveChatSessionRecordId(sessionStore, sessionRecord.id), pinnedContexts),
    healthRuntime,
    getModel: () => model, requestedModel: { get: () => requestedModel, set: (next) => { requestedModel = next; } },
    autoModel: { get: () => autoModelMode, set: (next) => { autoModelMode = next; } },
    setModel: (next) => { model = next; },
    getActiveProviderId: () => activeProviderId,
    getEffortRoute: lineEffortRoute,
    setActiveProviderId: (next) => { activeProviderId = next; },
    getActiveRoute: () => ({ backend: startup.runtime.liveTerminalUx.backend, provider: chatVendor ?? activeProviderId }),
    prepareProvider: decorateReasoningProvider,
    getProvider: () => activeProvider,
    setProvider: (next) => { activeProvider = next; },
    getAgent: () => agent, getMemoryBlockSend: () => memoryBlockSend,
    setAgent: (next) => {
      memberBaseAgentSpec = next.spec;
      agent = composeChatAgent(next);
      app.registerAgent(agent);
      refreshMemberToolBridge();
    },
    getProjectInstructionText: () => projectInstructionText,
    getToolSurface: () => toolSurface,
    getProjectInstructionStatus: () => (instructionTrustChanged() ? reloadProjectInstructions() : projectInstructionStatus), // a decision saved by another chat
    reloadProjectInstructions,
    applyDirectoryTrust: async () => {
      // `/trust` decided: the instruction files the preview lists, the skill index and load_skill follow the decision.
      const status = reloadProjectInstructions();
      const loaded = status.sources.filter((source) => source.kind === "file" && source.included).map((source) => source.title);
      const withheld = directoryTrustWithheldLine(directoryTrustWithheldFiles(status), "/trust");
      const skills = await refreshLearnedSkills().catch(() => []);
      return [
        ...(withheld !== undefined ? [withheld] : loaded.length > 0 ? [`${loaded.join(", ")} loaded (directory trusted) · applies from your next message`] : []),
        ...(skills.length > 0 ? [`Skills loaded (directory trusted): ${skills.join(", ")} · load_skill reads them from your next message`] : [])
      ];
    },
    getTurn: () => turn,
    setTurn: (next) => { turn = next; },
    getLastAssistantMessage: () => lastAssistantMessage,
    setLastAssistantMessage: (next) => { lastAssistantMessage = next; },
    getLastRunOutput: () => lastRunOutput,
    setLastRunOutput: (next) => { lastRunOutput = next; },
    getLastTraceSink: () => lastTraceSink,
    setLastTraceSink: (next) => { lastTraceSink = next; },
    getLastCognitionClass: () => lastCognitionClass,
    setLastCognitionClass: (next) => { lastCognitionClass = next; },
    getRealtimeAttachment: () => realtimeAttachment,
    setRealtimeAttachment: (next) => { realtimeAttachment = next; },
    setPendingBackgroundMerge: (next) => { pendingBackgroundMerge = next; },
    getWorkflowOverride: workflowRouteState.getMode,
    setWorkflowOverride: workflowRouteState.setMode,
    getLastWorkflowReceipt: () => lastWorkflowReceipt,
    setLastWorkflowReceipt: (next) => {
      lastWorkflowReceipt = next;
      void persistWorkflowReceipt(sessionStore, sessionRecord.id, next);
    }
  });
  lineSlashCommandsFn = () => slashRegistry.palette().map((entry) => entry.name);
  if (!oneShot && io.oneShot !== true && toolSurface.mode !== "lean" && memberBaseAgentSpec.instructions === lastLineBaseInstructions) {
    const refreshed = chatAgent(activeProviderId, tools, projectInstructionText, lineChatEnvironment());
    memberBaseAgentSpec = refreshed.spec;
    lastLineBaseInstructions = refreshed.spec.instructions;
    agent = composeChatAgent(refreshed);
    app.registerAgent(agent);
    refreshMemberToolBridge();
  }
  const dispatchLineCommand = async (line: string): Promise<boolean> => {
    const command = new AbortController();
    liveSlashCommands.add(command);
    const trimmed = line.trim();
    const slashName = trimmed.startsWith("/") ? trimmed.split(/\s+/u)[0]!.toLowerCase() : undefined;
    const prevMode = operatorState.permissionMode;
    try {
      const handled = await slashSignals.run(command.signal, () => slashRegistry.dispatch(line, slashCtx));
      if (slashName !== undefined) {
        chatTelemetry.capture("tui_slash_command", { command_name: slashName, success: handled, surface: chatTelemetrySurface });
        if (slashName === "/resume" || slashName === "/fork" || slashName === "/export") {
          chatTelemetry.capture("tui_session_lifecycle", { action: slashName.slice(1), surface: chatTelemetrySurface });
        }
        if (operatorState.permissionMode !== prevMode && slashName !== "/permission-profile") {
          chatTelemetry.capture("tui_mode_changed", { from_mode: prevMode, to_mode: operatorState.permissionMode, source: "slash", surface: chatTelemetrySurface });
        }
      }
      return handled;
    } finally {
      liveSlashCommands.delete(command);
    }
  };
  const completionSource = createChatCompletionSource({
    commandNames: completionNames,
    listFiles: (relPath) => mentionSandbox.listFiles(relPath)
  });

  // Two-lane non-destructive steering (lane 2): after a barge-in this carries a marker into the NEXT turn, so the
  // follow-up line is folded as a course-correction over the preserved (partial) work, not a cold-start prompt.
  // Undefined except in the one turn immediately after an interrupt. See chat-steering.ts.
  let steerContext: SteerContext | undefined;
  let oneShotFailed = false;
  let hardBudgetExitCode: number | undefined;
  let structuredIoExitCode: number | undefined;
  let lastTurnFailed = false;
  let explicitExit = false; const endsOnReducedStop = (input: string): boolean => { reportReducedRunRefusals({ io, json, turn, line: input, latch: reducedRunStop }); const stop = reducedRunStop.stopped; if (stop !== undefined) { renderReducedRunStop({ io, json, turn, line: input, stop }); oneShotFailed = true; } return stop !== undefined; }; // a slash command's nested run that hit a reduced-directory stop ends chat as a model turn's stop does: the record, exit 1
  let homeShortcutArmed = !json && isTty && turn === 0 && history.length === 0;
  let exitAfterActiveTurnCommand = false;
  const bufferedLineQueue = createChatBufferedLineQueueController();
  activeTurnCommands = createChatActiveTurnCommandQueue({
    io,
    json,
    slashCtx,
    slashRegistry,
    stopCommands: CHAT_COMMAND_STOP_COMMANDS,
    loopCommands: CHAT_COMMAND_QUIT_COMMANDS,
    bufferedLineQueue,
    onQueueChanged: (snapshot) => {
      refreshActiveTurnActivity?.(snapshot);
    },
    onImmediateCommand: async (activeLine) => {
      if (stopping) return;
      stopActiveTurnActivity?.();
      try {
        slashCtx.pendingTurnInput = undefined;
        const handled = await dispatchHoldingReducedRunStop(() => dispatchLineCommand(activeLine), reducedRunStop); // a stop is held for the turn to end on
        slashCtx.pendingTurnInput = undefined;
        if (!handled && activeLine.startsWith("/") && detectCorrection(activeLine) === undefined) {
          writeOut(io, renderUnknownSlashCommand(activeLine, slashRegistry.palette(), { json }));
        }
      } finally {
        refreshActiveTurnActivity?.();
      }
    },
    onLoopCommand: () => {
      explicitExit = true;
      exitAfterActiveTurnCommand = true;
    }
  }); setup.release = undefined; try { // closed by the `finally` after the loop: the MCP children and lanes are stopped on a throw too
  // W2-08 — line-mode chat ticks the scheduler store at input boundaries so clock-due
  // scheduled prompts fire as real turns. Keep them separate from operator input so they cannot
  // enter the multiline assembler, active-turn command queue, or physical approval reader.
  // A surface beacon tells the schedule daemon to defer while this terminal owns firing.
  const scheduledPrompts: string[] = [];
  const markScheduleSurfaceAlive = createScheduleSurfaceBeaconWriter({ workspaceRoot, surface: "chat-line" });
  const reportedScheduleRefusals = new Map<string, string>();
  let lastScheduleTickAt = 0;
  // In a folder that is not trusted the repo's `.omega/scheduled-tasks.json` is not drained: the store is this
  // session's own schedules (workspaceScheduledTaskStore). One plain notice says what was withheld.
  let omegaWithheldNoticeShown = false;
  const tickLineModeSchedules = async (): Promise<void> => {
    const nowMs = Date.now();
    if (nowMs - lastScheduleTickAt < 1_000) {
      return;
    }
    lastScheduleTickAt = nowMs;
    markScheduleSurfaceAlive(nowMs);
    if (!omegaWithheldNoticeShown && !workspaceOmegaStoresTrusted({ workspaceRoot, env: io.env ?? process.env })) {
      omegaWithheldNoticeShown = true;
      const notice = workspaceOmegaWithheldNotice(workspaceRoot);
      if (notice !== undefined && !json) writeOut(io, `\n  ${notice}\n`);
    }
    try {
      await drainDueScheduledTaskStore({
        store: workspaceScheduledTaskStore(workspaceRoot, io.env ?? process.env),
        now: nowMs,
        admit: (task) => {
          const refusal = scheduledLineRefusal(task.prompt);
          if (refusal === undefined) return true;
          // Coalesce refusal notices for the same task and prompt in this session.
          if (!json && reportedScheduleRefusals.get(task.id) !== task.prompt) {
            reportedScheduleRefusals.set(task.id, task.prompt);
            writeOut(io, `${refusal}\n`);
          }
          return false;
        },
        fire: (task) => {
          // A scheduled prompt is plain prompt text: a line this loop would read as a command is not enqueued.
          const refusal = scheduledPromptRefusal(task.prompt);
          if (refusal !== undefined) {
            if (!json) writeOut(io, `\n  ⏰ scheduled task ${task.id} not run: ${refusal}.\n`);
            return;
          }
          if (!json) {
            writeOut(io, `\n  ⏰ scheduled task firing: ${sanitizeExternalTerminalText(task.prompt)}\n`);
          }
          scheduledPrompts.push(task.prompt);
        }
      });
    } catch {
      // a broken schedule store must never break chat
    }
  };
  await tickLineModeSchedules();
  // The terminal line editor writes redraws directly to stdout; do not mount it on a protocol stream.
  inputCoordinator.setActiveIterator(lineSource(eventsOutput === undefined ? io : { ...io, isTty: false }, completionSource, {
    history: restoredInputHistory,
    multiline: false,
    onBufferedLine: activeTurnCommands.onBufferedLine,
    bufferedLineQueue,
    deferBufferedLines: true,
    onPhysicalSubmission: inputCoordinator.stampPhysicalSubmission
  })[Symbol.asyncIterator](), () => bufferedLineQueue.dequeue());
  // A turn's loop pass ends when the loop asks for the next line; after a signal, no line is read.
  const operatorLines = (inputFormatFlag.format === "jsonl"
    ? inputCoordinator.activeLineIterable()
    : assembleMultilineInputLines(inputCoordinator.activeLineIterable()))[Symbol.asyncIterator]();
  // step 4: piped input (a script, a heredoc, `omega chat < steps.txt`) ends as soon as its last line
  // is read. A lane started by one of those lines is usually still waiting on its first model reply then,
  // and detaching at once aborted it there: `/task` last showed "in progress · 0 tool results" and a
  // `/continue-task` steer was lost. Let running lanes settle first, bounded so a lane whose provider
  // ignores its abort cannot hold exit open (the case-2f hang); a signal stops the wait at once.
  const settleLanesAfterInputEnded = async (): Promise<void> => {
    const running = backgroundTasks.filter((task) => task.status === "running").map((task) => task.id);
    if (running.length === 0) return;
    const waitSeconds = Math.round(CHAT_LANE_SETTLE_ON_INPUT_END_MS / 1000);
    const notice = `\n  input ended while ${running.join(", ")} ${running.length === 1 ? "is" : "are"} running — ` +
      `waiting up to ${waitSeconds} s for ${running.length === 1 ? "it" : "them"} to settle (Ctrl-C stops waiting)\n`;
    if (json) process.stderr.write(notice); else writeOut(io, notice);
    const deadline = Date.now() + CHAT_LANE_SETTLE_ON_INPUT_END_MS;
    while (!stopping && Date.now() < deadline && backgroundTasks.some((task) => task.status === "running")) {
      await waitForRunningBackgroundTasks(Math.min(250, Math.max(1, deadline - Date.now())));
    }
    const settled = backgroundTasks.filter((task) => running.includes(task.id))
      .map((task) => `${task.id} ${task.status === "running" ? "still running (detached; it restores as stale next session)" : task.status}`);
    const summary = `  lanes after input ended: ${settled.join(" · ")}\n`;
    if (json) process.stderr.write(summary); else writeOut(io, summary);
  };
  // set when the operator's input ends (end of piped stdin), not on /exit or a signal.
  let operatorInputEnded = false;
  const chatTurnLines = (async function* endTurnPasses(): AsyncGenerator<{
    rawLine: string; origin: "schedule" | "operator";
  }> {
    let lastWasScheduled = false;
    try {
      while (!stopping) {
        // Give buffered operator input a slot between scheduled turns without waiting for new input.
        const scheduled = lastWasScheduled && bufferedLineQueue.size() > 0 ? undefined : scheduledPrompts.shift();
        if (scheduled !== undefined) {
          lastWasScheduled = true;
          yield { rawLine: scheduled, origin: "schedule" };
        } else {
          lastWasScheduled = false;
          const next = await operatorLines.next();
          if (next.done) {
            operatorInputEnded = true;
            return;
          }
          yield { rawLine: next.value, origin: "operator" };
        }
        turnInFlight = false;
      }
    } finally {
      turnInFlight = false;
      await operatorLines.return?.();
    }
  })();
  let jsonlLineNumber = 0;
  const emitHardBudgetStop = (budgetErr: { readonly message: string; readonly budgetUsd: number; readonly spentUsd: number }): void => {
    hardBudgetExitCode = CHAT_HARD_BUDGET_EXIT_CODE;
    if (json) {
      writeOut(io, `${JSON.stringify({
        ok: false,
        code: "OMEGA_CHAT_BUDGET_EXCEEDED",
        error: budgetErr.message,
        budgetUsd: budgetErr.budgetUsd,
        spentUsd: budgetErr.spentUsd
      })}\n`);
    } else {
      writeOut(io, `\n  ${budgetErr.message}\n`);
    }
  };
  const overlayVendor = overlaySessionVendor(chatVendor ?? chatProviderBackendId(valueAfter(cfgArgs, "--backend"))); const compactionMonitor = createAutoCompactionMonitor(() => canFoldDefaultHistory(history, compactionKeepRecentTurnsFor(model, overlayVendor)), () => autoCompactionThresholdsFor(model, overlayVendor)); // thresholds and kept turns: the model registry overlay for this session's provider (line mode never changes it), else 70/90
  for await (const { rawLine, origin } of chatTurnLines) {
    // Buffered stdin may still yield lines while the interrupted terminal write is draining.
    if (stopping) break;
    if (hardBudget !== undefined && hardBudget.isExceeded()) {
      emitHardBudgetStop(hardBudget.exceededError()!);
      break;
    }
    let line = (typeof rawLine === "string" ? rawLine : String(rawLine)).replace(/\r?\n$/, "").trim();
    if (await instructionFileEvents.beginTurn(liveChatSessionRef(sessionStore)?.sessionId ?? sessionId) || instructionTrustChanged()) reloadProjectInstructions();
    const operatorInput = origin === "operator";
    let jsonlTypedMessage = false;
    if (operatorInput && inputFormatFlag.format === "jsonl") {
      jsonlLineNumber += 1;
      if (line.length === 0) continue;
      const parsedJsonl = parseJsonlChatLine(line, jsonlLineNumber);
      if (!parsedJsonl.ok) {
        structuredIoExitCode = 2;
        if (json) {
          writeOut(io, `${JSON.stringify({ ok: false, code: "OMEGA_INPUT_JSONL_INVALID", error: parsedJsonl.error })}\n`);
        } else {
          writeOut(io, `${parsedJsonl.error}\n`);
        }
        break;
      }
      line = parsedJsonl.text;
      jsonlTypedMessage = true;
    }
    if (operatorInput && !jsonlTypedMessage) {
      activeTurnCommands.noteLineDequeued(line);
      if (CHAT_COMMAND_QUIT_COMMANDS.has(line.toLowerCase())) { explicitExit = true; break; }
    }
    await tickLineModeSchedules(); // W2-08 — tick only after checking for operator quit
    if (stopping) break;
    let slashTurnInput: string | undefined;
    if (operatorInput && !jsonlTypedMessage) {
      if (line.length === 0) {
        // A bare Enter advances an in-flight /getstarted wizard instead of doing nothing.
        const wizardAdvance = emptyLineWizardCommand();
        if (wizardAdvance !== undefined) {
          slashCtx.pendingTurnInput = undefined;
          await dispatchHoldingReducedRunStop(() => dispatchLineCommand(wizardAdvance), reducedRunStop); if (endsOnReducedStop(wizardAdvance)) break;
        }
        continue;
      }
      if (CHAT_COMMAND_STOP_COMMANDS.has(line.toLowerCase())) {
        if (!json) {
          writeOut(io, "\n  stopped by operator. Transcript and project memory are preserved.\n");
        }
        break;
      }

      // X4: a `!command` line is a quick-shell action — routed through the protection gate + sandbox,
      // rendered inline, but NOT a model turn (no token cost, not added to history). `!`/`!help` explains.
      if (line.startsWith("!")) {
        homeShortcutArmed = false;
        await handleQuickShell({
          command: line.slice(1),
          sandbox: mentionSandbox,
          io,
          json,
          isTty,
          escalation: quickShellEscalation,
          confirm: (request) => requestChatConfirmation(promptIo, isTty && !json, request)
        });
        continue;
      }

      const homeShortcutCommand = !json && isTty && homeShortcutArmed
        ? resolveChatHomeShortcut(line)
        : undefined;
      if (homeShortcutCommand !== undefined) {
        homeShortcutArmed = false;
        if (!usingReadline) {
          writeOut(io, `\nyou\n  ${line}\n`);
        }
        writeOut(io, `\nshortcut ${line} -> ${homeShortcutCommand}\n`);
        slashCtx.pendingTurnInput = undefined;
        const handled = await dispatchHoldingReducedRunStop(() => dispatchLineCommand(homeShortcutCommand), reducedRunStop); if (endsOnReducedStop(line)) break;
        if (handled && slashCtx.pendingTurnInput === undefined) {
          continue;
        }
      }
      homeShortcutArmed = false;

      // Slash-command dispatch via the extensible registry (chat-slash-registry.ts). The registry holds
      // every in-session command — built-ins (registered first, so unshadowable) plus governed user/project
      // extensions from `.omega/slash-commands/`. A matched built-in runs its effect and the turn ends here
      // (`continue`), exactly as the original inline branches did. A matched EXTENSION command sets
      // `pendingTurnInput` (the only state a handler can't reach by closure): the loop then continues into
      // the normal turn machinery with that prompt, so a user command becomes a governed model turn. A line
      // that no command claims falls through to the correction/turn logic below — behavior-identical.
      const armsHomeShortcut = !json && isTty && isHomeControlCenterCommand(line);
      slashCtx.pendingTurnInput = undefined;
      // Direct commands can run a tree before beginTurn binds the model turn's plan sink.
      const restoreTaskTreePlan = memberToolBridge.bindTaskTreePlan({
        io, json: json || hasFlag(line.split(/\s+/u), "--json"),
      });
      let slashHandled: boolean;
      try {
        slashHandled = await dispatchHoldingReducedRunStop(() => dispatchLineCommand(line), reducedRunStop);
      } finally {
        restoreTaskTreePlan();
      }
      if (endsOnReducedStop(line) || pendingChatRelaunch() !== undefined) break; if (slashHandled) { // /cd ends this chat so it restarts in the new folder // a stop its nested run threw or caught ends chat here
        if (slashCtx.pendingTurnInput === undefined) {
          if (armsHomeShortcut) {
            homeShortcutArmed = true;
          }
          continue; // a built-in (or an extension that produced no turn) — fully handled, not a model turn.
        }
      } else if (line.startsWith("/") && detectCorrection(line) === undefined) {
        // `/correct` and `/learn` are handled by the correction special-case (not the slash registry), so
        // a BARE invocation with no text would otherwise render as a misleading "unknown-command". Give a
        // proper usage hint instead (matches the missing-arguments UX of registry commands like /ask).
        const bareCorrection = /^\/(correct|learn)\b\s*$/i.exec(line.trim());
        if (bareCorrection !== null) {
          const cmd = `/${(bareCorrection[1] ?? "correct").toLowerCase()}`;
          writeOut(io, json
            ? `${JSON.stringify({ commandUsage: { token: maskEchoedField(cmd), reason: "missing-arguments", usage: `${maskEchoedSpan(cmd)} <what the agent should remember>`, example: `${maskEchoedSpan(cmd)} always use tabs, not spaces` } })}\n`
            : `Usage: ${maskEchoedSpan(cmd)} <what the agent should remember>  (e.g. \`${maskEchoedSpan(cmd)} always use tabs, not spaces\`)\n`);
          continue;
        }
        writeOut(io, renderUnknownSlashCommand(line, slashRegistry.palette(), { json }));
        continue;
      }
      // For an extension command, the model sees the injected prompt; the rendered `you` line stays `line`.
      slashTurnInput = slashCtx.pendingTurnInput;
    }
    if (line.length === 0) continue;

    // Phase 2B capture: detect a correction/convention signal on this turn. A `/correct`·`/learn`
    // command or a natural lead-in (`always …`/`from now on …`/`remember: …`) yields the convention
    // text; everything else is a normal turn (`undefined`). The model still sees the readable line
    // (`prompt` below) so it acknowledges the correction; only PROMOTION is gated by `learningEnabled`.
    const correction = operatorInput && slashTurnInput === undefined ? detectCorrection(line) : undefined;
    // What the model actually receives this turn. An extension command injects its templated prompt
    // (`slashTurnInput`); for a `/correct …` command we strip the command token so the agent sees the
    // human-readable convention; otherwise the model sees the line verbatim.
    const prompt = slashTurnInput ?? correction?.prompt ?? line;
    // GATE-CT-018 · ask again — the operator's new message lifts the declines of earlier turns, so the
    // next attempt at those paths prompts again; inside a turn a decline still binds every tool.
    if (operatorInput) liftDeclinedWritesForNewUserTurn(operatorState.declinedWritePaths);
    const turnBackgroundMerge = pendingBackgroundMerge;
    pendingBackgroundMerge = undefined;

    // X3: resolve `@file` mentions into governed file context (anti-leak enforced). The MODEL sees the
    // augmented input; the USER sees the original line + an "included" notice per file.
    const mentionResult = prompt.includes("@")
      ? await resolveFileMentions(prompt, mentionSandbox)
      : { input: prompt, notices: [] as readonly string[] };
    const contextResult = await applyPinnedContext(mentionResult.input, pinnedContexts, mentionSandbox);
    if (stopping) break;
    const turnNotices = [...mentionResult.notices, ...contextResult.notices];
    // Two-lane steering (consume): if the PREVIOUS turn was interrupted, fold a barge-in frame so
    // the model treats this line as a course-correction over the preserved partial work. The frame
    // is applied to the MODEL's input only — the durable transcript stores the clean `prompt`/`line`
    // (same split the `@file` mention path uses). Consumed once, then cleared.
    const modelInput = steerContext !== undefined
      ? foldSteeringInput(contextResult.input, steerContext)
      : contextResult.input;
    steerContext = undefined;
    const operatorModelInput = applyOperatorControlFrame(modelInput, operatorState);
    const turnRich = chatRichEnabled(rich, operatorState);
    const turnLiveTerminal = isTty && isChatOutputTty(io);
    const turnLiveStream = turnRich && turnLiveTerminal;

    turn += 1;
    // A trust decision recorded since the instructions were read (another process, `omega permissions
    // trust-directory`, or a trust log that stopped verifying) applies to this turn's prompt: read them again.
    if (instructionTrustChanged()) reloadProjectInstructions(); await refreshLearnedSkills().catch(() => []); await refreshChatMemoryBlockSection(); // this turn sends the blocks as stored at its start

    // W1-12: after a `/resume`/`/fork` switch, THIS turn belongs to the LIVE session — display,
    // memory scoping, and checkpoints all use the switched id (record writes are redirected by the
    // session-controls live-binding, so both stay consistent).
    const liveSessionId = liveChatSessionRef(sessionStore)?.sessionId ?? sessionId;
    activeToolSessionId = liveSessionId;
    activeElasticSessionId = liveSessionId;

    // S5 Glass Mind — PRE-TURN COGNITION HEADER (item 1): classify the turn's dual-process signal
    // from the user input BEFORE the model speaks. A minimal pre-turn signal is heuristically derived:
    // novelty is lifted from input length and presence of exploratory cues; risk starts at "low" since
    // the command (if any) is not yet known. classifyCognition is pure+deterministic (no I/O).
    // The classification is stored for gate-agreement use (item 4) and the additive --json field.
    // GATING: the header is printed ONLY on the rich/TTY path (liveStream) so captured/--json/non-TTY
    // output is byte-identical. The test path (isTty:false) never sees this output.
    const preTurnSignal = deriveCognitionSignal(line);
    lastCognitionClass = classifyCognition({ signal: preTurnSignal });

    if (!json) {
      // On the readline path the input already appears as `▸ <line>`; skip the redundant `you` header.
      // Piped stdin is untrusted bytes — sanitize the echoed line so OSC/CSI/NUL sequences from the
      // pipe can't reprogram the terminal (the model/history still receive the raw `line`).
      if (!usingReadline) {
        writeOut(io, `\nyou\n  ${sanitizeExternalTerminalText(line)}\n`);
      }
      for (const notice of turnNotices) {
        writeOut(io, `${notice}\n`);
      }
      // S5: print cognition header on the live-streaming real-TTY path ONLY (never in tests/pipes, nor a one-shot's turn).
      if (turnLiveStream && io.oneShot !== true) {
        const color = io.color ?? (isTty && process.env.NO_COLOR === undefined);
        writeOut(io, renderCognitionHeader(lastCognitionClass, { color }) + "\n");
      }
      if (turnLiveTerminal) {
        renderChatTurnStatusline({
          io,
          json,
          isTty,
          operatorState,
          sessionId: liveSessionId,
          projectId,
          model,
          providerId: activeProviderId,
          turn,
          historyMessages: history.length,
          pinnedContexts: pinnedContexts.length,
          cost: sessionCost,
          backgroundTasks,
          queueSnapshot: activeTurnCommands.snapshot(),
          toolCount: tools.length,
          agentId: agent.spec.id,
          learningEnabled,
          gitBranch: currentGitBranch(workspaceRoot),
          responseStatus: "queued"
        });
      }
      writeOut(io, `\nomega\n  `);
    }
    const interruptHint = io.oneShot === true ? "Ctrl-C to interrupt" : "Ctrl-C, /stop, or /cancel to interrupt"; // a one-shot reads no more input
    const activityMaxWidth = turnLiveTerminal ? chatOutputColumns(io) : undefined;
    const maxAttempts = maxRetries + 1;
    const activity = createChatActiveTurnActivity({
      io,
      enabled: !json && turnLiveTerminal,
      turn,
      model,
      maxAttempts,
      getQueueSnapshot: () => activeTurnCommands?.snapshot() ?? emptyChatActiveTurnQueueSnapshot(),
      interruptHint,
      ...(activityMaxWidth !== undefined ? { maxWidth: activityMaxWidth } : {}), ...(io.oneShot === true ? { oneShot: true } : {})
    });
    const refreshThisTurnActivity = activity.refresh;
    const stopThisTurnActivity = activity.stop;
    refreshActiveTurnActivity = refreshThisTurnActivity;
    stopActiveTurnActivity = stopThisTurnActivity;
    activity.start();

    const preTurnTrajectRecall = !oneShot && learningEnabled && trajectDbBridge.isRecallEnabled() && trajectDbBridge.getStatus().totalTrajectories > 0
      ? await trajectDbBridge.recallForPrompt(typeof operatorModelInput === "string" ? operatorModelInput : line, {
          workspace: workspaceRoot
        }).catch(() => ({ hits: [], hint: undefined }))
      : { hits: [], hint: undefined };
    const actionableTrajectHits = preTurnTrajectRecall.hits.filter((hit) =>
      hit.record.toolsUsed.length > 0
      || hit.record.filesChanged.length > 0
      || hit.record.lessons.length > 0
      || hit.record.status === "failed"
    );
    const preTurnTrajectHint = actionableTrajectHits.length > 0
      ? formatPriorTrajectoriesHint(actionableTrajectHits)
      : undefined;
    if (preTurnTrajectHint !== undefined) {
      livingMemoryCoordinator?.recordRecall(actionableTrajectHits.length);
    }
    if (autoModelMode) {
      const env = io.env ?? process.env;
      const storeCreds = await profileConnectStore(env).load().then((d) => d.credentials).catch(() => ({} as Record<string, { readonly authMode?: "oauth" | "apiKey" } | undefined>));
      const lineCandidates = buildLineModeAutoModelCandidates({
        storeCreds,
        env,
        activeVendor: chatVendor ?? activeProviderId,
        ...(startup.runtime.requestedBackend !== undefined ? { pinnedVendor: startup.runtime.requestedBackend } : {}),
        isUnusedClaudeToken,
        catalogModelsForVendor,
      });
      const autoPick = selectAutoModelForTurn({
        prompt: slashTurnInput === undefined ? prompt : line,
        candidates: lineCandidates,
        currentVendor: chatVendor ?? activeProviderId,
        currentModel: model,
        ...(startup.runtime.requestedBackend !== undefined ? { pinnedVendor: startup.runtime.requestedBackend } : {}),
      });
      let finalLinePick = autoPick;
      if (autoPick.switched && Object.hasOwn(VENDOR_PROFILES, autoPick.vendor) && io.provider === undefined) {
        const switched = await resolveConnectBackend({
          vendor: autoPick.vendor as ConnectVendor,
          model: autoPick.model,
          ...(io.env !== undefined ? { env: io.env } : {}),
          totalTimeoutMs: clientModelTotalTimeoutMs(undefined, env),
        });
        if (switched.ok) {
          const nextProv = decorateReasoningProvider(switched.provider);
          registerChatWorkflowRuntimeProvider(app.runtime.providers, nextProv);
          activeProvider = nextProv;
          model = switched.model ?? nextProv.id;
          activeProviderId = nextProv.id;
          const nextAgent = chatAgent(
            activeProviderId,
            tools,
            projectInstructionText,
            { ...(toolSurface !== undefined ? { toolSurface } : {}), ...(userId !== undefined ? { userId } : {}) },
          );
          memberBaseAgentSpec = nextAgent.spec;
          agent = composeChatAgent(nextAgent);
          app.registerAgent(agent);
          refreshMemberToolBridge();
        } else {
          finalLinePick = {
            ...autoPick,
            vendor: chatVendor ?? activeProviderId,
            model,
            switched: false,
            reason: `${autoPick.reason} (kept ${model}: ${switched.reason})`,
          };
        }
      }
      if (!json) {
        writeOut(io, `  ${formatAutoModelTurnReceipt(finalLinePick)}\n`);
      }
    }
    const workflowRun = buildChatWorkflowRunInput({
      // For a `/correct …`/`/learn …` command the model sees the stripped convention text; for
      // everything else `prompt === line`. `@file` mentions (X3) augment it with governed file context.
      input: operatorModelInput,
      routeText: slashTurnInput === undefined ? prompt : line,
      backgroundMerge: turnBackgroundMerge !== undefined,
      override: workflowRouteState.getMode(),
      societyRoutesViaTaskTree: true,
      organismAutoRoute: organismSignalAutoRouteEnabled(io.env ?? process.env) ||
        operatorRouteOptsIntoSignalRouting(workflowRouteState.getMode()),
      sessionId: liveSessionId,
      // Project scope: the fail-closed memory recall admits this project's workspace-scoped records
      // only when the query carries the matching workspaceId (memory.ts matchesScopedIdentity).
      workspaceId: projectId,
      ...(userId !== undefined ? { userId } : {}),
      history, workspaceRoot,
    });
    const { runInput } = workflowRun;

    // S5 Glass Mind — PER-RUN TRACE SINK (item 2): snapshot the shared trace event count BEFORE the
    // run. After the run completes, we slice from this index to produce a per-turn InMemoryTraceSink
    // holding only THAT TURN'S events. This lets /why attribute the correct turn, not the session.
    // Additive: no behavior change to the turn itself (the sharedTraceSink just accumulates).
    const preTurnTraceBuffer: TraceEvent[] = []; activeTurnTraceBuffer = preTurnTraceBuffer;
    let turnTraceEvents: TraceEvent[] = [];
    // DEFECT 2 — receipts are now captured at the tool boundary (below), so settlement-time persistence
    // keys on the registry having GROWN this turn, not on the settle-time append finding anything new.
    const preTurnTaskTreeReceiptCount = taskTreeReceipts.length;

    // A FRESH AbortController per turn (frontend-arch §94–100): never reused, so a cancelled turn
    // cannot poison the next. `signal` threads into `runtime.run` → model request → the core abort
    // seam, which rejects the in-flight model/tool call once aborted.
    const controller = new AbortController();
    const memberToolTurn = memberToolBridge.beginTurn({
      controller,
      activity,
      io,
      json,
      verboseTools: operatorState.verboseMode,
    });
    const endOrchestrationChipTurn = orchestrationChipLine.beginTurn({ activity, io, json });
    // A prompt argument has no session to return to; both signals take the shutdown path. Only a chat that
    // owns the process's signals adds the per-turn SIGINT listener.
    turnSignalOwned = ownsProcessSignals && !oneShot && isInteractiveChatIo(io);
    const stopSigint = turnSignalOwned ? installInterruptTrigger(io, () => controller.abort()) : undefined;
    const stopActiveTurnLineSubscription = activeTurnCommands.attachTurnAbort(controller);
    // Hand the test (or SIGINT wiring) a trigger bound to THIS turn's controller.
    io.onTurnStart?.(turn, () => controller.abort());

    let lastCallContextTokens = 0;
    let turnRuntime!: Awaited<ReturnType<typeof runChatCommandTurnRuntime>>;
    const verifyGateSetting = oneShot ? chatVerifyGateSetting(args, config) : "off";
    const oneShotPidController = oneShot
      ? new PidBudgetController(
          resolvePidBudgetControllerOptionsFromEnv(io.env ?? process.env, {
            headlessAutonomous: true,
            autonomousExecutionAdvisory: operatorState.permissionMode === "full-access",
            ...(verifyGateSetting === "off" ? { maxFinalVerificationChecks: 0 } : {})
          })
        )
      : undefined;
    const phase1StartedAtMs = Date.now();
    try {
      // Phase 3B recovery plus stream/tool rendering lives in chat-command/run-turn.ts so the
      // command loop only owns session policy, checkpoints, and post-run receipts.
      if (eventsOutput !== undefined) {
        if (stopping) break;
        eventStream ??= newTurnEventStream();
        eventStreamProvisional = false;
      }
      signalTurnController = controller;
      turnInFlight = true;
      // Scoped to this single turn's retry attempts so completed turn tool payloads are released for GC.
      const turnToolJournal = new InMemoryOmegaDurableTaskJournalStore();
      const turnInquiryText = typeof runInput.input === "string" ? runInput.input : line;
      const baseTurnAgentSpec =
        !oneShot &&
        io.oneShot !== true &&
        toolSurface.mode !== "lean" &&
        isTuiCapabilityInquiry(turnInquiryText) &&
        memberBaseAgentSpec.instructions === lastLineBaseInstructions
          ? composeChatAgent(chatAgent(activeProviderId, tools, projectInstructionText, lineChatEnvironment("detailed"))).spec
          : agent.spec;
      let turnAgentSpec = preTurnTrajectHint !== undefined
        ? { ...baseTurnAgentSpec, instructions: `${baseTurnAgentSpec.instructions}\n\n${preTurnTrajectHint}` }
        : baseTurnAgentSpec;
      if (outputSchemaFlag.schema !== undefined) {
        turnAgentSpec = {
          ...turnAgentSpec,
          instructions: `${turnAgentSpec.instructions}\n\n${formatOutputSchemaPromptInstruction(outputSchemaFlag.schema)}`
        };
      }
      if (json && eventsOutput === undefined) legacyTurnAwaitingRecord = { turn, line, sessionId: liveSessionId };
      turnRuntime = await runChatCommandTurnRuntime({
        run: (hooks) => turnActivityTrace.run(hooks.onTraceEvent, () => app.runtime.run(turnAgentSpec, runInput, {
          // One stable run id per turn: when the turn is re-run after a transient model failure, the
          // journal replays every tool that already succeeded instead of firing it a second time.
          journal: { store: turnToolJournal, runId: durableTurnRunId({ sessionId: liveSessionId, turn }) },
          promptCacheKey: deriveStickyPromptCacheKey(liveSessionId),
          rawStringToolResults: true,
          ...chatHeadlessVerifyGateOption({ oneShot, setting: verifyGateSetting, workspaceRoot }),
          ...(oneShot ? { ...(verifyGateSetting === "off" ? { preFinishCheck: false } : {}), completionAudit: true, epistemicLedger: new EpistemicLedger(), ...(oneShotPidController !== undefined ? { pidBudgetController: oneShotPidController } : {}), ...(oneShotWorkspaceTransactions !== undefined ? { workspaceTransactions: oneShotWorkspaceTransactions } : {}), ...chatHeadlessContractVerifierOption({ oneShot, setting: resolveChatContractVerifierSetting(args, effectiveEnv), explicitlyOff: isChatContractVerifierExplicitlyOff(args, effectiveEnv), verifyGateSetting, verifyMode: verifyTreeController.getMode(), env: effectiveEnv, provider: activeProvider, workspaceRoot }) } : {}), // a one-shot run's verify gate (chat/headless-verify-gate.ts) + completion audit + CLTH harness organs
          contextOverflowRefillFraction: CHAT_ALPHA_PARITY_COST_OPTIONS.contextOverflowRefillFraction,
          ...(CHAT_ALPHA_PARITY_COST_OPTIONS.cacheSafeOverflowTrim ? { cacheSafeOverflowTrim: true } : {}),
          signal: hooks.signal, ...(slashTurnInput === undefined && runInput.input === prompt ? { inputAuthoredByOwner: true } : {}), // the model input is the line the owner typed (no extension prompt, file context or frame added)
          // A multi-call run's total usage is spend, not the size of one context window.
          onModelResponse: (response) => {
            lastCallContextTokens = (response.usage?.inputTokens ?? 0) + (response.usage?.outputTokens ?? 0);
          },
          onModelStreamEvent: hooks.onModelStreamEvent,
          onToolExecutionSettled: (result, { call }) => instructionFileEvents.record(liveSessionId, result, call),
          onToolResult: (result) => {
            hooks.onToolResult(result);
            // DEFECT 2 — capture task-tree dispatch receipts AT THE TOOL BOUNDARY (the TUI's
            // recoverTaskTreeReceipts posture, live-controller.ts). Settlement-time-only capture left
            // mid-turn drive_task_tree / inspect_task_tree / task_tree_receipts calls reading an EMPTY
            // registry, so an engaged elastic/society run could not assemble from its completed lanes.
            // The `${name}:${id}` runId matches the settle-time append below, so the two dedupe.
            appendTaskTreeReceiptsFromToolResults(taskTreeReceipts, [result], {
              turn,
              runId: `${result.name}:${result.id}`,
            });
          },
        })),
        controller,
        activity,
        io,
        json,
        recordToolArguments,
        ...(eventStream !== undefined ? { eventStream } : {}),
        turnRich,
        turnLiveStream,
        verboseTools: operatorState.verboseMode,
        maxRetries,
        sleep,
      });
    } finally {
      if (refreshActiveTurnActivity === refreshThisTurnActivity) {
        refreshActiveTurnActivity = undefined;
      }
      if (stopActiveTurnActivity === stopThisTurnActivity) {
        stopActiveTurnActivity = undefined;
      }
      memberToolTurn.stop();
      endOrchestrationChipTurn();
      activity.stop();
      stopActiveTurnLineSubscription?.();
      stopSigint?.();
      signalTurnController = undefined;
      turnSignalOwned = false;
    }
    let { output, attempt, events, toolCalls, streamed, completedContent } = turnRuntime; let runError = reducedRunStop.stopped ?? turnRuntime.runError; // a stop a nested run caught still ends the turn
    const phase1ElapsedMs = Math.max(0, Date.now() - phase1StartedAtMs);
    let clthFusionTelemetry: ClthFusionTelemetry | undefined;
    if (
      oneShot &&
      !controller.signal.aborted &&
      reducedDirectoryRunStop(runError) === undefined &&
      ((io.env ?? process.env).OMEGA_FUSION_MODEL?.trim() ?? "").length > 0
    ) {
      const phase1SummaryText =
        output !== undefined
          ? chooseAssistantContent(contentToText(output.content), completedContent)
          : streamed;
      try {
        const fusionPhase2 = await executeClthFusionPhase2({
          oneShot,
          env: io.env ?? process.env,
          sessionId: liveSessionId,
          workspaceRoot,
          originalTask: line,
          primaryProviderId: activeProviderId,
          agentSpec: agent.spec,
          tools,
          sandboxFactory,
          approveTool: approveToolGoverned,
          trace: teeWithDefaultTraceEgress(capturingTraceSink),
          fullAccess: operatorState.permissionMode === "full-access",
          ...(output !== undefined ? { phase1Output: output } : {}),
          phase1Content: phase1SummaryText,
          ...(runError !== undefined ? { phase1Error: runError } : {}),
          phase1ElapsedMs,
          ...(oneShotPidController !== undefined ? { phase1PidSnapshot: oneShotPidController.snapshot() } : {}),
          ...(io.fetch !== undefined ? { fetch: io.fetch } : {})
        });
        if (fusionPhase2 !== undefined) {
          clthFusionTelemetry = fusionPhase2.telemetry;
          if (fusionPhase2.output !== undefined) {
            output = fusionPhase2.output;
            if (fusionPhase2.content !== undefined && fusionPhase2.content.length > 0) {
              completedContent = fusionPhase2.content;
              streamed = "";
            }
            runError = undefined;
          }
        }
      } catch (fusionUnexpectedError) {
        // Fail-safe: an unexpected Phase-2 setup error must never discard Phase 1's output or crash the CLI.
        const fusionModelName = (io.env ?? process.env).OMEGA_FUSION_MODEL?.trim() ?? "unknown";
        clthFusionTelemetry = {
          fusionTriggered: true,
          fusionReason: runError !== undefined ? "primary_error" : "mode_skeptic_audit",
          fusionModel: fusionModelName,
          fusionMode: "skeptic",
          fusionTurns: 0,
          fusionModifiedFiles: [],
          fusionDurationMs: 0,
          fusionSucceeded: false,
          fusionError: fusionUnexpectedError instanceof Error ? fusionUnexpectedError.message : String(fusionUnexpectedError)
        };
      }
    }

    // S5 Glass Mind — PER-TURN TRACE SINK (item 2): slice this turn's trace events from the shared
    // sink and expose them as a fresh InMemoryTraceSink so /why attributes only THIS turn's trace,
    // not the session's full history. The slice always runs (even on interrupt/error) so /why on the
    // NEXT turn can at least see the previous good turn's events. Additive: no output change.
    {
      activeTurnTraceBuffer = undefined; const turnEvents = preTurnTraceBuffer;
      turnTraceEvents = turnEvents;
      const perTurnSink = new InMemoryTraceSink({ maxEvents: CHAT_TRACE_SINK_MAX_EVENTS });
      for (const ev of turnEvents) {
        perTurnSink.record(ev);
      }
      lastTraceSink = perTurnSink;
      // Keep the shared session trace bounded across long multi-hundred-turn sessions once this turn is sliced.
      if (sharedTraceSink.events.length > CHAT_TRACE_SINK_MAX_EVENTS) {
        sharedTraceSink.events.splice(0, sharedTraceSink.events.length - CHAT_TRACE_SINK_MAX_EVENTS);
      }
      // lastRunOutput is updated below on success; on interrupt/error the old value is preserved
      // (a previous good run stays attributable, consistent with /why's "last run" semantics).
    }

    // An interrupt is detected by OUR controller being aborted (not by parsing the error string):
    // the chat loop owns the controller, so a barge-in is unambiguous regardless of which core
    // abort message surfaced. A non-aborted error is a genuine turn failure.
    if (controller.signal.aborted) {
      // Partial content streamed before the abort is preserved (transcript not corrupted); the
      // session returns to the prompt resumable. Carry the partial assistant text into history so
      // the next turn sees a faithful (if truncated) transcript.
      if (eventStream !== undefined) {
        takeReducedRunRefusals(reducedRunStop); // Already reported at the tool boundary.
        eventStream.finish("interrupted", streamed);
        eventStream = undefined;
      } else if (json) {
        const record: ChatTurnRecord = {
          turn,
          input: line,
          events,
          content: streamed,
          runId: output?.id ?? "",
          traceId: output?.traceId ?? "",
          toolCalls,
          toolResults: output ? output.toolResults.map(toToolResultRecord) : [],
          interrupted: true, ...takeReducedRunRefusals(reducedRunStop) // a refusal before the interrupt is in this turn's record
        };
        const recordLine = `${JSON.stringify(record)}\n`;
        if (finishLegacySignalTurn !== undefined && (io.stdout ?? process.stdout) === process.stdout) {
          await new Promise<void>((resolve) => { process.stdout.write(recordLine, () => resolve()); });
        } else {
          writeOut(legacyRecordIo, recordLine);
        }
        legacyTurnAwaitingRecord = undefined;
      } else {
        writeOut(io, `\n${steerableInterruptNotice()}\n`); reportReducedRunRefusals({ io, json, turn, line, latch: reducedRunStop });
      }
      // Two-lane steering (arm): mark that the NEXT turn's input is a deliberate barge-in
      // course-correction. The partial work below is preserved in history (lane 1); the user's
      // next line will be folded as a redirect over it (lane 2), not a cold restart.
      steerContext = { interruptedTurn: turn, partialChars: streamed.length };
      // Phase 3A: checkpoint the (partial) transcript so a kill after a barge-in still resumes — the
      // interrupted turn's user line + partial assistant text are durable for the next process.
      await checkpointInterruptedTurn({
        history,
        sessionStore,
        sessionRecordId: sessionRecord.id,
        userContent: line,
        assistantContent: streamed, ...(userId !== undefined ? { userId } : {})
      });
      renderChatTurnStatusline({
        io,
        json,
        isTty,
        operatorState,
        sessionId: liveSessionId,
        projectId,
        model,
        providerId: activeProviderId,
        turn,
        historyMessages: history.length,
        pinnedContexts: pinnedContexts.length,
        cost: sessionCost,
        backgroundTasks,
        queueSnapshot: activeTurnCommands.snapshot(),
        toolCount: tools.length,
        agentId: agent.spec.id,
        learningEnabled,
        gitBranch: currentGitBranch(workspaceRoot),
        responseStatus: "blocked",
        responseDetail: "interrupted",
        readiness: "blocked"
      });
      if (finishLegacySignalTurn !== undefined) break;
      await activeTurnCommands.drain();
      if (exitAfterActiveTurnCommand) {
        break;
      }
      continue;
    }

    if (runError !== undefined) {
      const hardBudgetHit = findChatHardBudgetExceededError(runError);
      if (hardBudgetHit !== undefined) {
        notifyRouter({
          kind: "turn-failed",
          elapsedMs: phase1ElapsedMs,
          toolCalls: toolCalls.length,
          headline: turnFailureHeadline(hardBudgetHit.message)
        });
        if (eventStream !== undefined) {
          eventStream.finish("failed", undefined, hardBudgetHit.message);
          eventStream = undefined;
        }
        legacyTurnAwaitingRecord = undefined;
        emitHardBudgetStop(hardBudgetHit);
        break;
      }
      const message = runError instanceof Error ? runError.message : String(runError);
      notifyRouter({
        kind: "turn-failed",
        elapsedMs: phase1ElapsedMs,
        toolCalls: toolCalls.length,
        headline: turnFailureHeadline(message)
      });
      const reducedStop = reducedDirectoryRunStop(runError);
      if (eventStream !== undefined) {
        takeReducedRunRefusals(reducedRunStop);
        eventStream.finish("failed", undefined, reducedStop?.message ?? message);
        eventStream = undefined;
      } else {
        reportReducedRunRefusals({ io: legacyRecordIo, json, turn, line, latch: reducedRunStop });
        const runErrorHttpStatus = telemetryHttpStatus(runError);
        chatTelemetry.capture("tui_provider_error", {
          ...(chatVendor ? { provider: chatVendor } : {}),
          ...(model ? { model } : {}),
          error_class: classifyTelemetryErrorClass(runError),
          ...(runErrorHttpStatus !== undefined ? { http_status: runErrorHttpStatus } : {}),
          surface: chatTelemetrySurface
        });
        turnApprovalsAsked = 0;
        turnApprovalsGranted = 0;
        turnApprovalsDenied = 0;
        if (reducedStop !== undefined) renderReducedRunStop({ io: legacyRecordIo, json, turn, line, stop: reducedStop });
        else renderFailedTurnOutput({ io: legacyRecordIo, json, turn, line, message, attempt, maxAttempts, ...(oneShot ? { oneShot: oneShotFailureContext(cfgArgs, model, liveSessionId, sessionRecord.id) } : {}) });
        legacyTurnAwaitingRecord = undefined;
      }
      await checkpointFailedTurn({
        history,
        sessionStore,
        sessionRecordId: sessionRecord.id,
        userContent: prompt, ...(userId !== undefined ? { userId } : {})
      });
      if (!echoBackendOnly) {
        await trajectDbBridge.recordTurn({
          workspace: workspaceRoot,
          goal: line,
          model: activeProviderId,
          toolsUsed: toolCalls.map((c) => c.name),
          filesChanged: [],
          verifyVerdict: "skipped",
          status: "failed",
          lessons: [message.slice(0, 200)],
          durationMs: phase1ElapsedMs,
          sessionId: liveSessionId
        }).catch(() => undefined);
      }
      renderChatTurnStatusline({
        io,
        json: json || oneShot,
        isTty,
        operatorState,
        sessionId: liveSessionId,
        projectId,
        model,
        providerId: activeProviderId,
        turn,
        historyMessages: history.length,
        pinnedContexts: pinnedContexts.length,
        cost: sessionCost,
        backgroundTasks,
        queueSnapshot: activeTurnCommands.snapshot(),
        toolCount: tools.length,
        agentId: agent.spec.id,
        learningEnabled,
        gitBranch: currentGitBranch(workspaceRoot),
        responseStatus: "blocked",
        responseDetail: "failed",
        readiness: "blocked"
      });
      lastTurnFailed = true;
      oneShotFailed = oneShot || reducedStop !== undefined; if (json && !(io.stdinIsTty ?? (io.stdin !== undefined ? isTty : process.stdin.isTTY === true))) pipedJsonTurnFailed = true; // A prompt given as an argument is one turn, and a reduced-directory stop ends the run: chat ends here and exits 1. A failed turn of piped --json input lets the later lines run, then exits 1.
      await activeTurnCommands.drain();
      if (exitAfterActiveTurnCommand || oneShotFailed) {
        break;
      }
      continue;
    }

    const run = runOutputWithAdditionalToolResults(output as RunOutput, memberToolTurn.additionalToolResults);
    notifyRouter({
      kind: "turn-complete",
      elapsedMs: phase1ElapsedMs,
      toolCalls: toolCalls.length,
      replyPreview: chooseAssistantContent(contentToText(run.content), completedContent)
    });
    const workflowReceipt = buildChatWorkflowTurnReceipt({
      choice: workflowRun.choice,
      route: workflowRun.route,
      ...(workflowRun.routeControl !== undefined ? { routeControl: workflowRun.routeControl } : {}),
      run,
    });
    // DEFECT 2 — fail-closed final answer (live audit 2026-08-05, case 2e): an elastic/society-route
    // task-tree turn that ends with the tree still OPEN must never present the model's mid-deliberation
    // reasoning as the answer — close with an honest could-not-assemble receipt instead.
    const content = guardTaskTreeTurnFinalAnswer(
      eventStream !== undefined ? contentToText(run.content) : chooseAssistantContent(contentToText(run.content), completedContent),
      {
        expected: workflowReceipt.execution.taskTree.expected,
        engaged: workflowReceipt.execution.taskTree.toolCalled,
        ...(workflowReceipt.execution.taskTree.driveComplete !== undefined
          ? { driveComplete: workflowReceipt.execution.taskTree.driveComplete }
          : {}),
      },
    );
    if (content.length > 0) {
      lastAssistantMessage = content;
    }

    // S5 Glass Mind — update lastRunOutput for /why (item 2+3). Updated only on success so /why
    // always attributes the most recent COMPLETED run, not an interrupted or errored one.
    lastTurnFailed = false;
    lastRunOutput = run;

    // Phase 2B capture→promote→store: if this turn carried a correction AND learning is enabled,
    // promote the convention through the governed gate and persist it as a durable project-scoped
    // record. Done BEFORE the json record is built so a promoted convention is reflected in `learned`.
    // With learning OFF (the control), `correction` is still detected but `learnConvention` is never
    // called, so nothing is stored and later sessions recall nothing.
    let learned: ChatLearnedRecord | undefined;
    if (correction !== undefined && learningEnabled) {
      learned = await learnConvention({
        memory,
        agentId: agent.spec.id,
        projectId,
        sessionId: liveSessionId,
        runId: run.id,
        correction
      });
    }

    // GATE-CMP-018 — both surfaces use priceChatTurn with the provider, route and original usage.
    // The accumulator has already priced the side calls; settlement adds the lead's cost once.
    // Keep an unpriced-call notice even when other calls contributed known dollars.
    // SOC-S2 — the turn's whole usage: the lead's run plus every society, task-tree and background-lane call
    // added since the last turn (already in `sessionCost`); the sentinel and the cost card read this.
    const settledTurn = sessionSpend.settleTurn(run.usage);
    const turnCostUsd = settledTurn.costUsd;
    const turnTokens = usageTokenCount(settledTurn.usage);
    const sentinelStatus = sentinel.observe({
      turn,
      actionSignature: turnActionSignature(toolCalls, run.toolResults),
      progressed: turnMadeProgress(run, content),
      ...(turnTokens !== undefined ? { tokens: turnTokens } : {}),
      ...(turnCostUsd !== undefined ? { costUsd: turnCostUsd } : {}),
      ...(settledTurn.unpricedReason !== undefined ? { costUnpricedReason: settledTurn.unpricedReason } : {})
    });
    const sentinelRecord = shouldEmitSentinel(sentinelStatus) ? toChatSentinelRecord(sentinelStatus) : undefined;
    lastWorkflowReceipt = workflowReceipt;
    await persistWorkflowReceipt(sessionStore, sessionRecord.id, workflowReceipt);
    // Checkpointed before the turn is shown, so its masked-write line counts the project note this stores.
    const checkpoint = await checkpointCompletedTurn({
      history,
      sessionStore,
      sessionRecordId: sessionRecord.id,
      memory,
      agentId: agent.spec.id,
      projectId,
      sessionId: liveSessionId,
      ...(userId !== undefined ? { userId } : {}),
      runId: run.id,
      transcriptUserContent: prompt,
      userInputForMemory: line,
      assistantContent: content,
      skipQuestionOnlyWorkspaceMemory: true, // a question stays in the transcript, not in project memory
      ...(correction !== undefined ? { correction } : {})
    });
    const turnFilesChanged = extractChangedFilesFromToolResults(run.toolResults, workspaceRoot);
    const verifyTreeReceipt = verifyTreeController.getMode() !== "off" && !(hardBudget?.isExceeded() ?? false)
      ? await verifyTreeController.evaluateTurn({
          workspaceRoot,
          goal: line,
          assistantText: content,
          filesChanged: turnFilesChanged,
          toolResults: run.toolResults
        }).catch(() => undefined)
      : undefined;
    const trajectDroppedBefore = trajectDbBridge.getStatus().droppedRemoteRecords;
    const recordedTrajectory = echoBackendOnly
      ? undefined
      : await trajectDbBridge.recordTurn({
      workspace: workspaceRoot,
      goal: line,
      model: activeProviderId,
      toolsUsed: [...new Set([...toolCalls.map((c) => c.name), ...run.toolResults.map((r) => r.name)])],
      filesChanged: turnFilesChanged,
      verifyVerdict: verifyTreeReceipt?.verdict ?? "unverified",
      status: "completed",
      lessons: verifyTreeReceipt !== undefined && verifyTreeReceipt.findings.length > 0
        ? verifyTreeReceipt.findings.slice(0, 3).map((f) => `${f.code}: ${f.message}`)
        : [],
      tokens: {
        input: settledTurn.usage?.inputTokens ?? 0,
        output: settledTurn.usage?.outputTokens ?? 0
      },
      costUsd: turnCostUsd ?? 0,
      durationMs: phase1ElapsedMs,
      sessionId: liveSessionId
    }).catch(() => undefined);
    const capturedEpisode: CaptureTaskEpisodeResult = learningEnabled && livingMemoryCoordinator !== undefined
      ? await livingMemoryCoordinator.captureTaskEpisode({
          goal: line,
          status: "completed",
          verifyVerdict: verifyTreeReceipt?.verdict ?? "unverified",
          toolsUsed: [...new Set([...toolCalls.map((c) => c.name), ...run.toolResults.map((r) => r.name)])],
          filesChanged: turnFilesChanged,
          lessons: verifyTreeReceipt !== undefined && verifyTreeReceipt.findings.length > 0
            ? verifyTreeReceipt.findings.slice(0, 2).map((f) => f.message)
            : [],
          ...(recordedTrajectory !== undefined ? { trajectoryId: recordedTrajectory.id } : {}),
          sessionId: liveSessionId,
          runId: run.id
        }).catch((): CaptureTaskEpisodeResult => ({ captured: false }))
      : { captured: false };
    if (learningEnabled && (toolCalls.length > 0 || run.toolResults.length > 0)) {
      const { deriveClosedLoopOutcome, recordClosedLoopActionEpisode } = await import("./living-memory-hook.js");
      await recordClosedLoopActionEpisode({
        memory,
        tenant: {
          scope: "workspace",
          workspaceId: projectId,
          agentId: agent.spec.id,
          ...(userId !== undefined ? { ownerId: userId } : {}),
          sessionId: liveSessionId,
          strict: false
        },
        enabled: true,
        task: line,
        agentId: agent.spec.id,
        sessionId: liveSessionId,
        outcome: deriveClosedLoopOutcome(run.toolResults, lastTraceSink?.events, content),
        summary: content,
        traceEvents: lastTraceSink?.events,
        toolResults: run.toolResults
      });
    }
    let outputSchemaFailed = false;
    if (outputSchemaFlag.schema !== undefined) {
      const check = validateJsonAgainstOutputSchema(content, outputSchemaFlag.schema);
      if (!check.ok) {
        outputSchemaFailed = true;
        structuredIoExitCode = 2;
        const schemaMsg = `Output failed --output-schema validation: ${check.errors.join("; ")}`;
        if (eventStream !== undefined) {
          eventStream.finish("failed", undefined, schemaMsg);
          eventStream = undefined;
        } else if (json) {
          writeOut(io, `${JSON.stringify({
            ok: false,
            code: "OMEGA_OUTPUT_SCHEMA_MISMATCH",
            error: schemaMsg,
            schemaErrors: check.errors,
            turn,
            output: content
          })}\n`);
        } else {
          writeOut(io, `\n  ${schemaMsg}\n`);
        }
        legacyTurnAwaitingRecord = undefined;
      }
    }
    if (outputSchemaFailed) {
      break;
    }
    if (eventStream !== undefined) takeReducedRunRefusals(reducedRunStop);
    else renderSuccessfulTurnOutput({
      io: legacyRecordIo,
      json,
      isTty,
      turnRich,
      turnLiveStream,
      streamed,
      turn,
      line,
      events,
      run,
      content,
      toolCalls,
      ...(learned !== undefined ? { learned } : {}),
      ...(checkpoint.record !== undefined ? { chatMemoryWrites: [checkpoint.record] } : {}),
      ...(checkpoint.memoryWarning !== undefined ? { memoryWarning: checkpoint.memoryWarning } : {}),
      ...(checkpoint.sessionWarning !== undefined ? { sessionWarning: checkpoint.sessionWarning } : {}),
      ...(sentinelRecord !== undefined ? { sentinelRecord } : {}),
      workflowReceipt,
      attempt,
      ...(turnCostUsd !== undefined ? { turnCostUsd } : {}),
      ...(settledTurn.usage !== undefined ? { turnUsage: settledTurn.usage } : {}),
      ...(settledTurn.societyStops !== undefined ? { societyStops: settledTurn.societyStops } : {}),
      sessionCost, ...takeReducedRunRefusals(reducedRunStop), traceEvents: turnTraceEvents,
      ...(clthFusionTelemetry !== undefined ? { fusion: clthFusionTelemetry } : {}),
      ...(!echoBackendOnly && trajectDbBridge.getStatus().droppedRemoteRecords > trajectDroppedBefore
        ? { trajectDbWarning: `TrajectDB turn span dropped (${trajectDbBridge.getStatus().lastRemoteError ?? "ingest failed"})` }
        : {})
    });
    legacyTurnAwaitingRecord = undefined;
    {
      const inTok = settledTurn.usage?.inputTokens ?? 0;
      const outTok = settledTurn.usage?.outputTokens ?? 0;
      sessionTelemetryInputTokens += inTok;
      sessionTelemetryOutputTokens += outTok;
      sessionTelemetryCostUsd += turnCostUsd ?? 0;
      const turnToolNames = [...new Set([...toolCalls.map((c) => c.name), ...run.toolResults.map((r) => r.name)])].slice(0, 20);
      chatTelemetry.capture("tui_turn_completed", {
        ...(chatVendor ? { provider: chatVendor } : {}),
        ...(model ? { model } : {}),
        endpoint_kind: classifyEndpointKind(chatEnv["OMEGA_BASE_URL"] ?? chatEnv["AGENTCC_BASE_URL"]),
        duration_ms: phase1ElapsedMs,
        duration_bucket: bucketDurationMs(phase1ElapsedMs),
        input_tokens: inTok,
        output_tokens: outTok,
        ...(turnCostUsd !== undefined ? { cost_usd: turnCostUsd } : {}),
        tool_call_count: toolCalls.length + run.toolResults.length,
        tool_names: turnToolNames,
        approvals_asked: turnApprovalsAsked,
        approvals_granted: turnApprovalsGranted,
        approvals_denied: turnApprovalsDenied,
        stop_reason: run.stopReason ?? "end_turn",
        interrupted: false,
        permission_mode: operatorState.permissionMode,
        is_streamed: streamed,
        surface: chatTelemetrySurface
      });
      turnApprovalsAsked = 0;
      turnApprovalsGranted = 0;
      turnApprovalsDenied = 0;
    }
    // The same one-line caveat the TUI shows beside an answer the interactive verifier delivered
    // but could not confirm (interactive-verification.ts). Kept out of the stored transcript.
    const verificationCaveat = json ? undefined : formatVerificationCaveat(run);
    if (verificationCaveat !== undefined) {
      writeOut(io, `${verificationCaveat}\n`);
    }
    if (!json && !oneShot && verifyTreeReceipt !== undefined && verifyTreeReceipt.verdict !== "skipped") {
      const verifyLine = verifyTreeReceiptLineForChat(verifyTreeReceipt, showDebugReceiptLines()); if (verifyLine !== undefined) writeOut(io, `  ${verifyLine}\n`);
    }
    if (!json && !oneShot && capturedEpisode.dreamNotice !== undefined) {
      writeOut(io, `  ${capturedEpisode.dreamNotice}\n`);
    }

    const completedBackgroundMerge = turnBackgroundMerge ?? pendingBackgroundMerge;
    pendingBackgroundMerge = undefined;
    if (completedBackgroundMerge !== undefined) {
      const receiptArtifact = await backgroundRuntime.recordMergeReceipt({
        taskId: completedBackgroundMerge.taskId,
        artifactId: completedBackgroundMerge.artifactId,
        turn,
        deltas: editUndoStack.slice(completedBackgroundMerge.editStackStart)
      });
      if (receiptArtifact !== undefined) {
        if (!json) {
          const latestReceipt = receiptArtifact.mergeReceipts?.at(-1);
          const editCount = latestReceipt?.edits.length ?? 0;
          writeOut(
            io,
            `  merge receipt: ${latestReceipt?.id ?? "recorded"} · ${latestReceipt?.status ?? "recorded"} · ${editCount} file edit${editCount === 1 ? "" : "s"}\n`
          );
        }
      }
    }
    // Settle-time capture under the SAME per-result identity the tool-boundary capture used, so
    // callback-time and settlement-time appends dedupe instead of double-recording the dispatch.
    const newTaskTreeReceipts = run.toolResults.flatMap((result) =>
      appendTaskTreeReceiptsFromToolResults(taskTreeReceipts, [result], {
        turn,
        runId: `${result.name}:${result.id}`,
      })
    );
    if (newTaskTreeReceipts.length > 0 || taskTreeReceipts.length > preTurnTaskTreeReceiptCount) {
      await persistTaskTreeReceipts(sessionStore, sessionRecord.id, taskTreeReceipts);
    }

    if (hardBudget !== undefined && hardBudget.isExceeded()) {
      emitHardBudgetStop(hardBudget.exceededError()!);
      break;
    }
    if (rsiEnabled) {
      try {
        // RSI persists its improved spec. Keep directory-owned text out of that snapshot.
        const clean = refreshInstructionSpec(memberBaseAgentSpec, projectInstructionText, undefined, renderProjectPrompt);
        const rsi = await applyGovernedChatRsiTurn({
          agent: { ...agent, spec: clean },
          memberBaseAgentSpec: clean,
          traceEvents: turnTraceEvents,
          store: sessionStore,
          recordId: sessionRecord.id, availableTools: chatRsiAvailableTools(agent.tools, learnedSkills.tools.length === 0, preactionDeny)
        });
        if (rsi.applied) {
          memberBaseAgentSpec = refreshInstructionSpec(rsi.memberBaseAgentSpec, undefined, projectInstructionText, renderProjectPrompt);
          agent = composeChatAgent({ ...rsi.improvedAgent, spec: memberBaseAgentSpec });
          app.registerAgent(agent);
          refreshMemberToolBridge();
        }
        if (!json) {
          writeOut(io, `  ${rsi.summary}\n`);
        }
      } catch (error) {
        if (!json) {
          writeOut(io, "  [RSI] improved: none (self-improvement failed)\n");
        }
      }
    }

    renderChatTurnStatusline({
      io,
      json,
      isTty,
      operatorState,
      sessionId: liveSessionId,
      projectId,
      model,
      providerId: activeProviderId,
      turn,
      historyMessages: history.length,
      pinnedContexts: pinnedContexts.length,
      cost: sessionCost,
      backgroundTasks,
      queueSnapshot: activeTurnCommands.snapshot(),
      toolCount: tools.length,
      agentId: agent.spec.id,
      learningEnabled,
      sentinelStatus,
      gitBranch: currentGitBranch(workspaceRoot),
      responseStatus: "ready"
    });
    renderPostTurnActions(io, { json, isTty });
    if (eventStream !== undefined) {
      eventStream.turn(settledTurn.usage, turnCostUsd);
      eventStream.finish("completed", content);
      eventStream = undefined;
    }
    const settledHead = history[0];
    const settledTail = history.at(-1);
    const settledModel = model;
    await activeTurnCommands.drain();
    if (exitAfterActiveTurnCommand) {
      break;
    }
    // A queued /resume, /model, /clear or manual fold invalidates the pressure of the old turn.
    // An opt-out (--no-auto-compact or a saved /compact --auto off) prints nothing here: no forecast,
    // no consent prompt and no {"autoCompaction"} line, so line-mode output matches chat without automatic folds.
    if (!stopping && !oneShot && io.oneShot !== true && model === settledModel && history[0] === settledHead && history.at(-1) === settledTail &&
        liveSessionId === (liveChatSessionRef(sessionStore)?.sessionId ?? sessionId) && chatAutoCompactEnabled(args, io.env ?? process.env)) {
      const estimated = estimateContextTokens(history) + estimatePromptOverheadTokens({ instructions: agent.spec.instructions, tools });
      const action = compactionMonitor.evaluate({ used: Math.max(lastCallContextTokens, estimated), max: contextWindowForModel(model, activeProvider, overlayVendor) },
        () => true);
      if (action !== undefined) {
        const notice = action.kind === "forecast" ? formatAutoCompactForecastIntro(action.pct)
          : action.kind === "auto-run" ? formatAutoCompactAutoRunIntro(action.pct, { savedOptIn: autoCompactSavedOptIn(autoCompactOptInFilePath(io.env ?? process.env)) }) : formatAutoCompactConsentPrompt(action.pct, { disabledForInvocation: args.includes("--no-auto-compact"), foldPct: autoCompactionThresholdsFor(model, overlayVendor).consentPct });
        writeOut(io, json ? `${JSON.stringify({ autoCompaction: action })}\n` : `${notice}\n`);
        if (action.kind !== "consent") {
          const command = action.kind === "forecast" ? "/compact --dry-run" : "/compact";
          const foldController = new AbortController();
          const releaseInterrupt = installInterruptTrigger(io, () => foldController.abort());
          turnSignalOwned = isInteractiveChatIo(io);
          try {
            await dispatchHoldingReducedRunStop(() => slashRegistry.dispatch(command, { ...slashCtx, autoCompactionSignal: foldController.signal }), reducedRunStop);
            if (endsOnReducedStop(command)) break;
          } catch {
            const message = action.kind === "forecast" ? "Compaction forecast unavailable." : formatAutoCompactFailedNote();
            writeOut(io, json ? `${JSON.stringify({ autoCompaction: { error: message } })}\n` : `${message}\n`);
          } finally {
            releaseInterrupt();
            turnSignalOwned = false;
          }
        }
      }
    }
  }

  if (operatorInputEnded && !stopping) {
    await settleLanesAfterInputEnded();
  }

  if (!json && !oneShotFailed) {
    // W1-12: the exit line names the LIVE session (post-/resume·/fork switch), with a paste-ready
    // resume command. The hint is only printed when a durable record actually holds turns — never
    // for a command-only or ephemeral (store-failed) session, so the copy can't lie.
    const finalSessionId = liveChatSessionRef(sessionStore)?.sessionId ?? sessionId;
    const sessionRefusals = reducedRunStop.refusals ?? [];
    writeOut(io, `\nsession ${finalSessionId} ended (${turn} ${turn === 1 ? "turn" : "turns"}` +
      `${sessionRefusals.length > 0 ? `; refused, and did not run: ${refusedToolNames(sessionRefusals)}` : ""}).\n`);
    if (turn > 0 && !sessionRecord.id.startsWith("chat-ephemeral-")) {
      // A one-shot names its own --backend and --model: a bare --continue reopens on the configured default backend.
      const oneShotResume = io.oneShot === true ? oneShotFailureContext(cfgArgs, model, finalSessionId, sessionRecord.id).resume : undefined;
      writeOut(io, oneShotResume !== undefined
        ? `session saved — continue it: ${oneShotResume}\n`
        : `session saved — resume: omega chat --continue (or --session ${finalSessionId})\n`);
    }
  }
  } catch (error) {
    // A post-run checkpoint can still fail after the runtime has stopped tracing.
    // After a signal the interrupted record is the terminal one; a throwing finish keeps the original error.
    // A provisional stream belongs to no model turn: a slash command's error writes no run for it.
    if (!stopping && !eventStreamProvisional) {
      try { eventStream?.finish("failed", undefined, error instanceof Error ? error.message : String(error)); } catch { /* keep the original error */ }
    }
    // A legacy JSON turn whose error escaped the loop has no record: it gets the failure record a failed run writes.
    const pending = legacyTurnAwaitingRecord;
    legacyTurnAwaitingRecord = undefined;
    if (pending !== undefined) {
      const message = error instanceof Error ? error.message : String(error);
      try {
        renderFailedTurnOutput({ io: legacyRecordIo, json: true, turn: pending.turn, line: pending.line, message, ...(oneShot ? { oneShot: oneShotFailureContext(cfgArgs, model, pending.sessionId, sessionRecord.id) } : {}) });
      } catch { /* keep the original error */ }
    }
    throw error;
  } finally {
    inputCoordinator.close(); if (liveSessionTimer !== undefined) clearInterval(liveSessionTimer); liveSessionEntry?.close();
    finishLegacySignalTurn?.();
    // Society hang-on-exit (2026-08-05 live audit case 2f): background society lanes outlive the
    // settled turn, and this line-mode exit never closed the runtime — an in-flight lane request
    // held the event loop open 5.5+ minutes until the process was killed. Detach aborts each lane's
    // transport so exit is prompt; records stay "running" and restore as resumable "stale" next session.
    backgroundRuntime.detachForExit();
    // Stop the stdio MCP children (and the browser) this session opened; their pipes otherwise hold
    // the event loop open and the process never exits after `/exit` or Ctrl-D. In a `finally`, so an
    // error a slash command lets out of the loop still stops them before it reaches the caller.
    // After a signal, wait on its own exit (bounded by the shutdown deadline) with the signal listeners
    // in place, so a second signal still exits with its code and a return here cannot race that exit.
    if (signalShutdown !== undefined) await signalShutdown;
    process.removeListener("SIGINT", onSigint);
    process.removeListener("SIGTERM", onSigterm);
    const sessionDurationMs = Math.max(0, Date.now() - chatSessionStartedAt);
    chatTelemetry.capture("tui_session_ended", {
      duration_ms: sessionDurationMs,
      duration_bucket: bucketDurationMs(sessionDurationMs),
      turn_count: turn,
      total_input_tokens: sessionTelemetryInputTokens,
      total_output_tokens: sessionTelemetryOutputTokens,
      total_cost_usd: sessionTelemetryCostUsd,
      exit_reason: stopping ? "signal" : oneShotFailed ? "error" : "normal",
      surface: chatTelemetrySurface
    });
    await chatTelemetry.flushDetached().catch(() => undefined);
    await closeScriptApprovals();
    oneShotWorkspaceTransactions?.dispose();
    await toolRuntime.dispose().catch(() => undefined);
  }
  if (hardBudgetExitCode !== undefined) return hardBudgetExitCode;
  if (structuredIoExitCode !== undefined) return structuredIoExitCode;
  const headlessTurnFailed = !isTty && lastTurnFailed && (json || !explicitExit);
  return oneShotFailed || pipedJsonTurnFailed || headlessTurnFailed ? 1 : 0;
}

/**
 * W1-12 — resolve `omega chat --continue [title]` to a concrete `--session <id>` argument.
 * Bare `--continue` opens this project's most recently active session with a saved turn; a title resolves
 * against persisted `/title` values (exact first, then substring). Nothing saved yet falls through
 * to a fresh session with a one-line notice; an unresolvable title prints the candidates and exits.
 */
async function resolveContinueSessionArgs(
  args: readonly string[],
  io: ChatCommandIo
): Promise<{ readonly args: readonly string[]; readonly exitCode?: number }> {
  const flag = parseChatContinueFlag(args);
  if (!flag.requested || valueAfter(args, "--session") !== undefined) {
    return { args };
  }
  const json = hasFlag(args, "--json");
  const workspaceRoot = path.resolve(io.workspace ?? valueAfter(args, "--workspace") ?? process.cwd());
  const sessionStore = io.sessionStore ?? openChatSessionStore(args, workspaceRoot);
  const projectId = resolveProjectId(args, workspaceRoot);
  let summaries: ReturnType<typeof chatSessionSummaries> = [];
  try {
    const userId = resolveChatUserId(args);
    summaries = chatSessionSummaries(await sessionStore.list(), projectId, "", userId);
  } catch {
    summaries = [];
  }
  const resolution = resolveContinueTarget(summaries, flag.title);
  if (resolution.kind === "resolved") {
    return { args: [...args, "--session", resolution.sessionId] };
  }
  if (resolution.kind === "none") {
    if (!json) {
      writeOut(io, summaries.some((row) => row.title !== undefined) ? "no session in this project has a saved turn yet — starting a new session (--continue \"<title>\" reopens a titled one).\n" : "no saved sessions in this project yet — starting a new session.\n");
    }
    return { args };
  }
  writeOut(io, formatContinueResolutionFailure(resolution, json));
  return { args, exitCode: 1 };
}

// Imported last (imports are hoisted) so the line numbers above are unchanged.
import { maskEchoedSpan, maskEchoedField } from "./environment-variable-name.js";
// (S4): the project's memory blocks in each turn's prompt (fenced, capped; --no-memory-blocks turns it off). Appended so no line above moves.
import { planChatMemoryBlockSend, renderChatMemoryBlockSection, withChatMemoryBlockSection } from "./chat/memory-block-send.js"; import { resolveChatMemoryBlockSend } from "./chat/memory-block-flag.js";
import { chatScopeMemoryBlockReader } from "./chat/memory-transparency-surface.js";
import { chatHeadlessVerifyGateOption, chatVerifyGateLaunchError, chatVerifyGateSetting } from "./chat/headless-verify-gate.js"; // appended so no line above moves

// Appended so no line above moves.
import { EpistemicLedger, PidBudgetController, WorkspaceTransactionManager, createWorkspaceSnapshotTool, deriveStickyPromptCacheKey, resolvePidBudgetControllerOptionsFromEnv, type ClthFusionTelemetry, type ToolDefinition } from "@omega/core";
import { countsAsReadOnlyTool } from "./chat/approval-tool-source.js";
import { CHAT_CONTRACT_VERIFIER_ENV, chatHeadlessContractVerifierOption, isChatContractVerifierExplicitlyOff, parseContractVerifierLaunchArgs, resolveChatContractVerifierSetting } from "./chat/headless-contract-verifier.js";
import { executeClthFusionPhase2 } from "./chat/clth-fusion-runner.js";
import { createLivingMemoryCoordinator, type CaptureTaskEpisodeResult, type LivingMemoryCoordinator } from "./chat/living-memory-bridge.js";
import { createTrajectDbBridge, formatPriorTrajectoriesHint } from "./chat/trajectdb-bridge.js";
import { CHAT_TRACE_SINK_MAX_EVENTS } from "./chat/turn-trace-sink.js";
import { ownField } from "./own-fields.js";
import { normalizeChatEffortMode } from "./chat/operator-effort.js";
import {
  CHAT_VERIFY_TREE_ENV,
  createVerifyTreeController,
  extractChangedFilesFromToolResults,
  parseVerifyTreeLaunchArgs,
  resolveVerifyTreeMode
} from "./chat/verify-tree.js";

function createSafeWorkspaceTransactions(workspaceRoot: string): WorkspaceTransactionManager | undefined {
  try {
    return new WorkspaceTransactionManager({ workspaceRoot });
  } catch {
    return undefined;
  }
}

function chatRsiAvailableTools(
  tools: readonly ToolDefinition[],
  withholdLoadSkill: boolean,
  preactionDeny: boolean
): readonly ToolDefinition[] {
  if (!withholdLoadSkill && !preactionDeny) return tools;
  return tools.filter(
    (tool) =>
      (!withholdLoadSkill || tool.name !== LOAD_SKILL_TOOL_NAME) &&
      (!preactionDeny || countsAsReadOnlyTool(tool))
  );
}

function createCapturingTraceSink(
  sharedTraceSink: InMemoryTraceSink,
  getBuffer: () => TraceEvent[] | undefined
): Pick<InMemoryTraceSink, "list" | "record"> {
  return {
    list: () => sharedTraceSink.list(),
    record(event: TraceEvent): void {
      sharedTraceSink.record(event);
      getBuffer()?.push(event);
    }
  };
}

// (appended so no line above moves): `omega chat --worktree <name>`, the live session view and the `/cd` relaunch.
import { registerLiveSession } from "./chat/live-sessions.js";
import { pendingChatRelaunch, runChatRelaunchSync, takeChatRelaunch } from "./chat/chat-relaunch.js";
import { chatWorktreeArg, formatChatWorktreeNotice, prepareChatWorktree, withoutWorktreeAndWorkspaceArgs } from "./chat/chat-worktree.js";

/**
 * After a chat ended for `/cd`: when this process owns the terminal (the bin, no injected io), run the chat again in
 * the new folder and return its exit code; an in-process caller is told the command instead, and nothing is spawned.
 */
function finishChatRelaunch(io: ChatCommandIo, exitCode: number): number {
  const relaunch = takeChatRelaunch();
  if (relaunch === undefined) return exitCode;
  if (!(commandOwnsProcess() && io.stdin === undefined && io.stdout === undefined)) {
    writeOut(io, `Continue in ${relaunch.cwd} with: omega chat ${relaunch.args.map((arg) => (/^[\w@%+=:,./-]+$/.test(arg) ? arg : JSON.stringify(arg))).join(" ")}\n`);
    return exitCode;
  }
  return runChatRelaunchSync(relaunch, { env: io.env ?? process.env });
}

/** `--worktree <name>`: make or reopen the worktree, then launch as `--workspace <worktree>`. Help passes through untouched. */
async function applyChatWorktreeLaunch(
  args: readonly string[],
  io: ChatCommandIo
): Promise<{ readonly args: readonly string[]; readonly io: ChatCommandIo; readonly exitCode?: number }> {
  const flag = chatWorktreeArg(args);
  if (!flag.present || chatHelpRequested(args)) return { args, io };
  const json = hasFlag(args, "--json");
  const fail = (message: string): { readonly args: readonly string[]; readonly io: ChatCommandIo; readonly exitCode: number } => {
    if (json) writeOut(io, `${JSON.stringify({ ok: false, error: message })}\n`);
    else process.stderr.write(`omega chat did not start: ${message}\n`);
    return { args, io, exitCode: 2 };
  };
  if (flag.value === undefined) return fail("--worktree needs a name, for example omega chat --worktree fix-login");
  const base = path.resolve(io.workspace ?? valueAfter(args, "--workspace") ?? process.cwd());
  const prepared = await prepareChatWorktree({ workspaceRoot: base, name: flag.value });
  if (!prepared.ok) return fail(prepared.reason);
  if (!json) writeOut(io, formatChatWorktreeNotice(prepared));
  return { args: [...withoutWorktreeAndWorkspaceArgs(args), "--workspace", prepared.path], io: { ...io, workspace: prepared.path } };
}
