import { readTuiExitEpilogue } from "./exit-epilogue.js";
import { writeFileSync, writeSync } from "node:fs";
import path from "node:path";
import { render } from "ink";
import { stopStartupProgress } from "../../startup-progress.js";
import { createElement } from "react";
import { ChatApp, type ChatAppProps } from "./App.js";
import { TuiCrashBoundary } from "./components/TuiCrashBoundary.js";
import { getTelemetryClient } from "../../telemetry/index.js";
import { formatTuiRenderCrash } from "./turn-error-copy.js";
import {
  createLiveTuiController,
  TUI_TERMINAL_BENCH_RUNTIME_LIMITS_WITNESS_ENV,
  type LiveControllerLifecycleEvent,
} from "./live-controller.js";
import {
  createManagedTuiController,
  createManagedTuiUnavailableController,
  type ManagedTuiClient
} from "./managed-controller.js";
import {
  MANAGED_TUI_AUTH_CONFIGURATION_REQUIRED_MESSAGE,
  readManagedTuiBearer
} from "./managed-admission.js";
import { createDemoTuiController, DEMO_STATUS_LABEL } from "./mock-controller.js";
import { createWorkspaceTuiController, resolveWorkspaceTuiControllerSelection } from "./workspace-controller.js";
import { currentGitBranchAsync } from "../git-branch.js";
import { loadChatConfig, augmentArgsWithConfig } from "../config.js";
import { readOnboardingDismissal } from "../onboarding-persistence.js";
import { ensureWorkspaceOmegaDirGitignore } from "../omega-dir-gitignore.js";
import {
  buildTrustCeremony,
  resolveGitRootAsync,
} from "../directory-trust.js";
import { applyDirectoryTrustArgv, trustCeremonyNeededAfterArgv } from "../directory-trust-argv.js";
import { ciEnvironment } from "../directory-trust-line-card.js";
import { detectProviders } from "../onboarding-wizard.js";
import { profileConnectStore } from "../profiles.js";
import { vertexCredentialPresent } from "../vertex-backend.js";
import { loadGatewayAuth } from "../../gateway-auth-store.js";
import { CONNECT_VENDORS, defaultModelForVendor } from "../../connect/backend.js";
import { hasUsableStoredCredential, isUnusedClaudeToken, type ConnectVendor } from "../../connect/store.js";
import { fileTuiPreferencesStore, tuiPreferencesFilePath } from "./preferences.js";
import {
  nodeTerminalBackgroundIo,
  persistTerminalBackgroundProfile,
  registeredTerminalBackground, resolveTerminalBackground, shouldQueryTerminalBackground,
  terminalProfileKey,
} from "./terminal-background.js";
import { DEFAULT_TUI_THEME_NAME, resolveTuiTheme, setAutoThemeBackground } from "./theme.js";
import { consumeKeyboardEnhanceRestore, KEYBOARD_ENHANCE_DISABLE } from "./terminal-input.js";
import type { ChatCommandIo } from "../types.js";
import type { ChatTuiController, TuiStatus } from "./types.js";
import { TERMINAL_BENCH_RELEASE_GATE_ENV } from "../../terminal-bench-release-policy.js";
import {
  TUI_RELEASE_STARTUP_DIAGNOSTIC_KIND,
  TUI_RELEASE_STARTUP_DIAGNOSTIC_SUFFIX,
  TUI_RELEASE_TURN_DIAGNOSTIC_KIND,
  TUI_RELEASE_TURN_DIAGNOSTIC_SUFFIX,
} from "./release-runtime-evidence.js";

export {
  TUI_RELEASE_STARTUP_DIAGNOSTIC_KIND as TUI_TERMINAL_BENCH_STARTUP_DIAGNOSTIC_KIND,
  TUI_RELEASE_STARTUP_DIAGNOSTIC_SUFFIX as TUI_TERMINAL_BENCH_STARTUP_DIAGNOSTIC_SUFFIX,
  TUI_RELEASE_TURN_DIAGNOSTIC_KIND as TUI_TERMINAL_BENCH_TURN_DIAGNOSTIC_KIND,
  TUI_RELEASE_TURN_DIAGNOSTIC_SUFFIX as TUI_TERMINAL_BENCH_TURN_DIAGNOSTIC_SUFFIX,
};

export const TUI_SIM_LIFECYCLE_DIAGNOSTIC_ENV = "TUI_SIM_LIFECYCLE_DIAGNOSTIC_PATH" as const;
export const TUI_SIM_LIFECYCLE_DIAGNOSTIC_KIND = "omega-tui-simulation-lifecycle-diagnostic/v0" as const;

/** Persist the controller's already-redacted failure cause for a local PTY simulation. */
export function createTuiSimulationLifecycleObserver(
  env: NodeJS.ProcessEnv,
): ((event: LiveControllerLifecycleEvent) => void) | undefined {
  const target = env[TUI_SIM_LIFECYCLE_DIAGNOSTIC_ENV]?.trim();
  if (target === undefined || target.length === 0 || !path.isAbsolute(target)) return undefined;
  return (event) => {
    if (event.stage !== "startup.error" && event.stage !== "turn.error") return;
    try {
      writeFileSync(target, `${JSON.stringify({
        kind: TUI_SIM_LIFECYCLE_DIAGNOSTIC_KIND,
        stage: event.stage,
        detail: event.detail ?? "TUI failed without a diagnostic detail.",
      })}\n`, {
        encoding: "utf8",
        mode: 0o600,
        flag: "wx",
      });
    } catch {
      // The first redacted failure owns the immutable diagnostic.
    }
  };
}

/** Persist only the already-redacted controller cause, outside the model workspace. */
export function createTerminalBenchReleaseLifecycleObserver(
  env: NodeJS.ProcessEnv,
): ((event: LiveControllerLifecycleEvent) => void) | undefined {
  if (env[TERMINAL_BENCH_RELEASE_GATE_ENV] !== "1") return undefined;
  const runtimeWitness = env[TUI_TERMINAL_BENCH_RUNTIME_LIMITS_WITNESS_ENV]?.trim();
  if (runtimeWitness === undefined || runtimeWitness.length === 0 || !path.isAbsolute(runtimeWitness)) {
    return undefined;
  }
  return (event) => {
    const diagnostic = event.stage === "startup.error"
      ? {
          path: `${runtimeWitness}${TUI_RELEASE_STARTUP_DIAGNOSTIC_SUFFIX}`,
          kind: TUI_RELEASE_STARTUP_DIAGNOSTIC_KIND,
          fallback: "TUI startup failed without a diagnostic detail.",
        }
      : event.stage === "turn.error"
        ? {
            path: `${runtimeWitness}${TUI_RELEASE_TURN_DIAGNOSTIC_SUFFIX}`,
            kind: TUI_RELEASE_TURN_DIAGNOSTIC_KIND,
            fallback: "TUI turn failed without a diagnostic detail.",
          }
        : undefined;
    if (diagnostic === undefined) return;
    writeFileSync(diagnostic.path, `${JSON.stringify({
      kind: diagnostic.kind,
      stage: event.stage,
      detail: event.detail ?? diagnostic.fallback,
    })}\n`, {
      encoding: "utf8",
      mode: 0o600,
      flag: "wx",
    });
  };
}

export interface ManagedTuiDaemonConfig {
  readonly baseUrl: string;
}

/** Match the desktop daemon policy: local development may use HTTP, but remote managed traffic is HTTPS-only. */
export function isManagedTuiLoopbackHostname(hostname: string): boolean {
  const normalized = hostname.toLowerCase().replace(/\.$/, "");
  if (normalized === "localhost" || normalized === "::1" || normalized === "[::1]") return true;

  const octets = normalized.split(".");
  return octets.length === 4 &&
    octets[0] === "127" &&
    octets.every((octet) => /^\d{1,3}$/.test(octet) && Number(octet) <= 255);
}

/** Reject syntax which WHATWG URL would silently normalize from a path/query into an origin. */
function hasExactManagedTuiOriginSyntax(value: string): boolean {
  const scheme = /^https?:\/\//iu.exec(value);
  if (scheme === null) return false;
  const remainder = value.slice(scheme[0].length);
  const suffixIndex = remainder.search(/[/?#\\]/u);
  const suffix = suffixIndex < 0 ? "" : remainder.slice(suffixIndex);
  return suffix === "" || suffix === "/";
}

/** Canonicalize the configured managed origin without accepting credentials, paths, or insecure remote HTTP. */
export function normalizeManagedTuiDaemonUrl(raw: string | undefined): string | undefined {
  const value = raw?.trim();
  if (value === undefined || value.length === 0 || !hasExactManagedTuiOriginSyntax(value)) return undefined;
  try {
    const url = new URL(value);
    if (
      (url.protocol !== "http:" && url.protocol !== "https:") ||
      !url.hostname ||
      url.username.length > 0 ||
      url.password.length > 0 ||
      url.pathname !== "/" ||
      url.search.length > 0 ||
      url.hash.length > 0 ||
      url.origin === "null" ||
      (url.protocol === "http:" && !isManagedTuiLoopbackHostname(url.hostname))
    ) {
      return undefined;
    }
    return url.origin;
  } catch {
    return undefined;
  }
}

function configuredManagedTuiDaemonUrl(env: NodeJS.ProcessEnv): string | undefined {
  return env.OMEGA_DAEMON_URL ?? env.OMEGA_MANAGED_DAEMON_URL ?? env.OMEGA_BASE_URL;
}

/** A configured managed URL remains authoritative even when invalid, preventing silent local execution. */
export function hasManagedTuiDaemonConfiguration(args: readonly string[], env: NodeJS.ProcessEnv): boolean {
  const configuredUrl = configuredManagedTuiDaemonUrl(env);
  return !args.includes("--local") &&
    !args.includes("--in-process") &&
    configuredUrl !== undefined &&
    configuredUrl.trim().length > 0;
}

/**
 * Managed transport is automatic only for an explicitly configured daemon. `--local`/`--in-process`
 * remain an intentional escape hatch to the existing in-process controller.
 */
export function resolveManagedTuiDaemon(
  args: readonly string[],
  env: NodeJS.ProcessEnv
): ManagedTuiDaemonConfig | undefined {
  if (!hasManagedTuiDaemonConfiguration(args, env)) return undefined;
  const baseUrl = normalizeManagedTuiDaemonUrl(configuredManagedTuiDaemonUrl(env));
  if (baseUrl === undefined) return undefined;
  return { baseUrl };
}

/** A bounded availability probe avoids replacing the proven local controller with a dead configured endpoint. */
export async function isManagedTuiDaemonAvailable(
  config: ManagedTuiDaemonConfig,
  fetchImpl: typeof fetch | undefined = globalThis.fetch
): Promise<boolean> {
  if (typeof fetchImpl !== "function") return false;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 750);
  try {
    const response = await fetchImpl(`${config.baseUrl}/healthz`, { signal: controller.signal });
    return response.ok;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

type OmegaSdkModule = {
  readonly OmegaClient: new (options: { readonly baseUrl: string; readonly bearer?: string }) => ManagedTuiClient;
};

/**
 * Keep the SDK dynamically loaded so an unconfigured/local TUI does not need to load the managed client.
 * The explicit managed bearer is never added to args, messages, URLs, or persistent state.
 */
export async function createManagedTuiSdkClient(
  config: ManagedTuiDaemonConfig,
  bearer: string
): Promise<ManagedTuiClient> {
  const sdk = await import("@omega/managed-client") as unknown as OmegaSdkModule;
  return new sdk.OmegaClient({ baseUrl: config.baseUrl, bearer });
}

export interface ManagedTuiClientGateOptions {
  readonly fetchImpl?: typeof fetch | undefined;
  readonly createClient?: (
    config: ManagedTuiDaemonConfig,
    bearer: string
  ) => Promise<ManagedTuiClient>;
}

/** Construct the typed client only after explicit credentials and endpoint health are both established. */
export async function createManagedTuiClientForHealthyEndpoint(
  config: ManagedTuiDaemonConfig | undefined,
  bearer: string | undefined,
  options: ManagedTuiClientGateOptions = {}
): Promise<ManagedTuiClient | undefined> {
  if (config === undefined || bearer === undefined) return undefined;
  if (!await isManagedTuiDaemonAvailable(config, options.fetchImpl)) return undefined;
  try {
    return await (options.createClient ?? createManagedTuiSdkClient)(config, bearer);
  } catch {
    return undefined;
  }
}

type TuiTerminationSignal = "SIGTERM" | "SIGHUP" | "disconnect";
/** The termination signals plus `exit`, which Node also emits after an uncaught exception. */
type TuiLifecycleEvent = TuiTerminationSignal | "exit";

interface TuiLifecycleProcess {
  once(event: TuiLifecycleEvent, listener: () => void): unknown;
  removeListener(event: TuiLifecycleEvent, listener: () => void): unknown;
}

/**
 * Input modes the live TUI turns on: SGR mouse reporting, enhanced keyboard reporting (Kitty CSI-u
 * + xterm modifyOtherKeys), and bracketed paste. Restored synchronously on signal/crash because
 * React cleanups do not run there.
 */
export const TUI_INPUT_MODES_RESTORE = `\x1b[?1006l\x1b[?1000l${KEYBOARD_ENHANCE_DISABLE}\x1b[?2004l`;

interface TuiLifecycleOutput {
  write(value: string): unknown;
  /** Present on a real stdout; absent on the fake outputs the lifecycle tests pass. */
  readonly fd?: number;
}

/**
 * Write a terminal-restoring escape sequence so that nothing can swallow it (GATE-CT-007).
 *
 * `stream.write` appends to the stream's own JS-side queue. During teardown that queue can already
 * hold a frame Ink could not flush — the TUI runs stdout non-blocking on purpose — and the
 * `process.exit` that ends a signal path discards the whole queue, restore sequence included.
 *
 * A direct `writeSync` to the file descriptor goes to the kernel ahead of anything still queued in
 * userspace, which is exactly right here: the queued frame belongs to a UI that is going away, and
 * the terminal has to come back either way. Falls back to the stream when there is no descriptor to
 * write to, which is the case for the fake outputs in tests.
 */
function writeTerminalRestore(output: TuiLifecycleOutput, sequence: string): void {
  const fd = output.fd;
  if (typeof fd === "number") {
    try {
      writeSync(fd, sequence);
      return;
    } catch { /* EIO/EBADF: the terminal is already gone, and the stream will not do better */ }
  }
  try { output.write(sequence); } catch { /* stdout may already be gone */ }
}

interface TuiLifecycleInput {
  setRawMode?(mode: boolean): unknown;
  pause?(): unknown;
}

export const TUI_SHUTDOWN_TIMEOUT_MS = 1_500;

/**
 * Keep the TUI event loop readable while Ink floods the PTY. A blocking stdout write during a live
 * society/stream turn prevents stdin (`/exit`) and JS timers from running, so busy-exit needed SIGTERM.
 * Best-effort: the public `setBlocking` is missing on some Node TTY streams; the libuv handle is not.
 */
export function setTuiStdoutNonBlocking(stream: object = process.stdout): boolean {
  return setTuiStdoutBlockingMode(stream, false);
}

/**
 * The symmetric counterpart, for the teardown path (GATE-CT-007).
 *
 * Non-blocking stdout is right while the TUI is live and wrong the instant it is exiting. On a
 * non-blocking fd a `write` that does not fit is QUEUED, and `process.exit` discards whatever is
 * still queued — so the alternate-screen restore could be written, accepted, and never reach the
 * terminal. That left the operator's terminal in the alternate screen after a plain `kill`:
 * scrollback hidden, shell prompt painting into a buffer that is about to vanish.
 *
 * Nothing about responsiveness matters once teardown has started, so the stream goes back to
 * blocking and the restore sequence is written synchronously. It is eight bytes to a terminal that
 * is by definition still being read, and every call site keeps its try/catch for the case where the
 * far end is already gone.
 */
export function setTuiStdoutBlocking(stream: object = process.stdout): boolean {
  return setTuiStdoutBlockingMode(stream, true);
}

/** Best-effort: the public `setBlocking` is missing on some Node TTY streams; the libuv handle is not. */
function setTuiStdoutBlockingMode(stream: object, blocking: boolean): boolean {
  try {
    const handle = (stream as { _handle?: { setBlocking?: (blocking: boolean) => void } })._handle;
    const setBlocking = handle?.setBlocking;
    if (typeof setBlocking !== "function") {
      return false;
    }
    setBlocking.call(handle, blocking);
    return true;
  } catch {
    return false;
  }
}

function awaitBounded(promise: Promise<void>, timeoutMs: number): Promise<void> {
  return new Promise((resolve) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const finish = (): void => {
      if (settled) return;
      settled = true;
      if (timer !== undefined) {
        clearTimeout(timer);
      }
      resolve();
    };
    timer = setTimeout(finish, timeoutMs);
    timer.unref?.();
    void promise.then(finish, finish);
  });
}

export interface TuiLifecycleCleanupOptions {
  readonly controller: Pick<ChatTuiController, "stop" | "shutdown">;
  readonly output: TuiLifecycleOutput;
  readonly input: TuiLifecycleInput;
  readonly alternateScreen: boolean;
  /** Stop Ink while it still owns the alternate screen, before restoring the shell. */
  readonly freezeRenderer?: () => void;
  /** Print terminal-owned output after restoration, never through a live Ink renderer. */
  readonly afterRestore?: () => void;
  /** Also disable mouse reporting and bracketed paste ({@link TUI_INPUT_MODES_RESTORE}); set on a real TTY. */
  readonly restoreInputModes?: boolean; readonly restoreKeyboardEnhance?: () => boolean;
  readonly process?: TuiLifecycleProcess;
  /** Test seam; production exits after terminal cleanup has completed. */
  readonly terminate?: (code: number) => void;
  /** Signal handlers wait only this long for background teardown before process termination. */
  readonly shutdownTimeoutMs?: number;
}

export interface TuiLifecycleCleanup {
  cleanup(): void;
  /** Await controller-owned async cleanup after `cleanup()` has restored the terminal. */
  shutdown(): Promise<void>;
  dispose(): void;
  /**
   * `/exit` and signal paths: restore the terminal, bound shutdown, then terminate the process so a
   * model socket that ignores abort cannot pin the event loop.
   */
  exitProcess(code?: number): void;
}

/**
 * Restore terminal ownership exactly once. This runs before signal termination because Node does not run a
 * surrounding `finally` after `process.exit`; IPC `disconnect` covers parent loss for spawned PTTY harnesses.
 */
export function installTuiLifecycleCleanup(options: TuiLifecycleCleanupOptions): TuiLifecycleCleanup {
  const processRef = options.process ?? process;
  let cleaned = false;
  let terminating = false;
  let shutdownPromise: Promise<void> | undefined;
  const shutdown = (): Promise<void> => {
    if (shutdownPromise !== undefined) {
      return shutdownPromise;
    }
    try {
      shutdownPromise = Promise.resolve(options.controller.shutdown?.()).then(
        () => undefined,
        () => undefined
      );
    } catch {
      shutdownPromise = Promise.resolve();
    }
    return shutdownPromise;
  };
  const cleanup = (): void => {
    if (cleaned) return;
    cleaned = true;
    // The final Ink flush must also use blocking output, while the alternate screen is still owned.
    try { setTuiStdoutBlocking(options.output); } catch { /* not a TTY, or already detached */ }
    try { options.freezeRenderer?.(); } catch { /* restoration must survive a renderer failure */ }
    // Restore the terminal before synchronous controller teardown. A worktree removal can involve
    // git filesystem work; a signal must never leave the operator in raw/alternate-screen mode.
    try { options.input.setRawMode?.(false); } catch { /* stdin may already be detached */ }
    try { options.input.pause?.(); } catch { /* detached IPC/stdin is best-effort */ }
    // GATE-CT-007 — BEFORE the restore write, not after. The live TUI runs stdout non-blocking so a
    // PTY flood cannot stall stdin and timers; on a non-blocking fd a write that does not fit is
    // queued, and the `process.exit` at the end of `terminate` throws the queue away. That is how a
    // SIGTERM/SIGHUP could leave the terminal in the alternate screen: the sequence was written and
    // silently discarded. Blocking again makes this write land before anything can exit.
    const restore = `${options.restoreInputModes === true ? ((options.restoreKeyboardEnhance?.() ?? true) ? TUI_INPUT_MODES_RESTORE : "\x1b[?1006l\x1b[?1000l\x1b[?2004l") : ""}${options.alternateScreen ? "\x1b[?1049l" : ""}`;
    if (restore.length > 0) {
      writeTerminalRestore(options.output, restore);
    }
    try { options.controller.stop(); } catch { /* terminal restoration still takes priority */ }
    try { options.afterRestore?.(); } catch { /* a detached terminal must not prevent shutdown */ }
    void shutdown();
  };
  const dispose = (): void => {
    for (const [signal, listener] of Object.entries(listeners) as Array<[TuiTerminationSignal, () => void]>) {
      processRef.removeListener(signal, listener);
    }
    processRef.removeListener("exit", cleanup);
  };
  const terminate = (code: number): void => {
    if (terminating) return;
    terminating = true;
    cleanup();
    const requestedTimeout = options.shutdownTimeoutMs ?? TUI_SHUTDOWN_TIMEOUT_MS;
    const timeoutMs = Number.isFinite(requestedTimeout) ? Math.max(0, requestedTimeout) : TUI_SHUTDOWN_TIMEOUT_MS;
    void awaitBounded(shutdown(), timeoutMs).then(() => {
      dispose();
      (options.terminate ?? ((exitCode: number) => process.exit(exitCode === 0 ? relaunchChatAfterTuiExit() ?? exitCode : exitCode)))(code); // /cd restarts the chat in its new folder
    });
  };
  const listeners: Readonly<Record<TuiTerminationSignal, () => void>> = {
    SIGTERM: () => terminate(143),
    SIGHUP: () => terminate(129),
    disconnect: () => terminate(1)
  };
  for (const [signal, listener] of Object.entries(listeners) as Array<[TuiTerminationSignal, () => void]>) {
    processRef.once(signal, listener);
  }
  // An uncaught exception skips every signal path but still emits `exit`; only synchronous work
  // runs there, which is exactly what the terminal restore is.
  processRef.once("exit", cleanup);
  return {
    cleanup,
    shutdown,
    dispose,
    exitProcess: (code: number = 0) => terminate(code),
  };
}

interface TuiRejectionProcess {
  on(event: "unhandledRejection", listener: (reason: unknown) => void): unknown;
  removeListener(event: "unhandledRejection", listener: (reason: unknown) => void): unknown;
}

/**
 * A floating promise (an un-.catch'ed dynamic import, a fire-and-forget login flow) rejects AFTER its
 * caller moved on. Node's default answers with a hard crash dump mid-frame; the TUI answers with one
 * legible redacted line instead (same copy as a render crash) and keeps the session alive. Installed
 * for the life of the TUI only; the returned disposer restores the process's prior behavior on exit.
 */
export function installTuiUnhandledRejectionHandler(
  processRef: TuiRejectionProcess = process,
  write: (line: string) => void = (line) => { process.stderr.write(line); },
): () => void {
  const listener = (reason: unknown): void => {
    try {
      write(`${formatTuiRenderCrash(reason)}\n`);
    } catch {
      // The fallback reporter must never become the next unhandled failure.
    }
  };
  processRef.on("unhandledRejection", listener);
  return () => processRef.removeListener("unhandledRejection", listener);
}

function valueAfter(args: readonly string[], flag: string): string | undefined {
  const i = args.indexOf(flag);
  const value = i >= 0 && i + 1 < args.length ? args[i + 1] : undefined;
  return value !== undefined && value.trim().length > 0 && !value.startsWith("-")
    ? value
    : undefined;
}

/**
 * Resolve the TUI's workspace root the SAME way line-mode does: an explicit `io.workspace`, else the
 * `--workspace <dir>` CLI arg, else the process cwd. Pure + exported so the flag wiring is tested without
 * mounting Ink. (Before this, the TUI ignored `--workspace` and silently used cwd — QA-confirmed.)
 */
export function resolveTuiWorkspaceRoot(args: readonly string[], workspace?: string): string {
  return workspace ?? valueAfter(args, "--workspace") ?? process.cwd();
}

/**
 * Whether to open onboarding on launch. Explicit `--onboarding`/`--getstarted` always do. An explicit
 * `--backend` is also authoritative: the operator asked for a concrete route, so startup goes directly to
 * that route and lets its normal credential/error surface handle an unavailable provider. `--model` alone
 * only refines a route; it must not bypass onboarding when no backend/provider route was resolved. Otherwise
 * FIRST-RUN (no project `setup.completedAt`) auto-onboards even when an API key already exists, so a
 * brand-new `omega chat` greets the user with setup instead of silently bypassing the project-level flow.
 * A missing provider credential also opens onboarding to avoid an unusable echo prompt.
 * `--demo`/`--no-onboarding` suppress it. W1-11 — a DECLINE sticks: leaving the wizard without finishing persists
 * `setup.dismissedAt`, and a dismissed setup never auto-opens again (the welcome hint still points
 * at /getstarted). Pure + exported for tests.
 */
export function shouldOnboard(
  args: readonly string[],
  env: NodeJS.ProcessEnv,
  demo: boolean,
  setupCompleted: boolean,
  setupDismissed = false,
  remoteWorkspace = false,
  globalCredentialStored = false,
  savedRoute?: { readonly backend?: string; readonly model?: string },
): boolean {
  if (args.includes("--onboarding") || args.includes("--getstarted")) { return true; }
  if (remoteWorkspace) { return false; }
  if (demo || args.includes("--no-onboarding")) { return false; }
  if (setupDismissed) { return false; }
  if (valueAfter(args, "--backend") !== undefined) { return false; }
  // GLOBAL FAST-PATH (owner request): a deliberate prior login lives machine-wide in
  // ~/.omega/connect.json, but `setup.completedAt` is PER-PROJECT — so a user who already connected a
  // model was being re-onboarded in every new repo. If a global credential is already stored, the user
  // is set up; don't force the wizard again. (Ambient env keys still fall through to the first-run
  // behavior below, preserving the "greet a brand-new project with setup" intent; `/getstarted` and
  // `--onboarding` always reopen it on demand.)
  if (globalCredentialStored) { return false; }
  // A saved local Claude Code route uses the user's own `claude` CLI auth (no connect.json secret).
  if (savedRoute?.backend === "claude-code") { return false; }
  if (!setupCompleted) { return true; }
  // A completed keyless local route does not need an environment credential.
  // Startup still resolves the saved route and reports its own connection failures.
  if ((savedRoute?.backend === "ollama" || savedRoute?.backend === "lmstudio")
    && savedRoute.model !== undefined && savedRoute.model.trim().length > 0) { return false; }
  return !detectProviders(env).some((p) => p.configured);
}

/**
 * Launch the Ink chat TUI. `--tui --demo` runs the scripted mock (instant, offline — for seeing the UI);
 * otherwise a real streaming controller drives genuine model turns. Returns the process exit code.
 */
export interface PreparedChatTuiLaunch {
  readonly ChatAppComponent: typeof ChatApp;
  readonly CrashBoundaryComponent: typeof TuiCrashBoundary;
  readonly appProps: ChatAppProps;
  readonly lifecycle: TuiLifecycleCleanup;
  readonly disposeRejectionHandler: () => void;
  readonly bindUnmount: (unmount: () => void) => void;
  readonly openTerminalTitle: () => void;
  readonly exitOnCrash: (detail: string, error?: unknown) => void;
}

export interface PrepareChatTuiHooks {
  readonly alreadyInAltScreen?: boolean;
  readonly existingUnmount?: () => void;
  readonly skipOsc11Probe?: boolean;
}

export interface TuiGitContext {
  readonly gitRoot?: string;
  readonly branch?: string;
}

export interface TuiGitContextDeps {
  readonly resolveGitRoot?: (workspaceRoot: string) => Promise<string | undefined>;
  readonly currentGitBranch?: (workspaceRoot: string) => Promise<string | undefined>;
}

/** Resolve launch git context concurrently without blocking stdin on child-process waits. */
export async function resolveTuiGitContext(
  workspaceRoot: string,
  demo: boolean,
  deps: TuiGitContextDeps = {},
): Promise<TuiGitContext> {
  const [gitRoot, branch] = await Promise.all([
    demo
      ? Promise.resolve(undefined)
      : (deps.resolveGitRoot ?? resolveGitRootAsync)(workspaceRoot),
    (deps.currentGitBranch ?? currentGitBranchAsync)(workspaceRoot),
  ]);
  return {
    ...(gitRoot !== undefined ? { gitRoot } : {}),
    ...(branch !== undefined ? { branch } : {}),
  };
}

export async function prepareChatTuiLaunch(
  args: readonly string[],
  io: ChatCommandIo = {},
  hooks?: PrepareChatTuiHooks,
): Promise<PreparedChatTuiLaunch> {
  // A floating promise that rejects after its caller moved on must not take the session down with
  // Node's default crash dump — log the legible redacted line and keep running (audit finding).
  const disposeRejectionHandler = installTuiUnhandledRejectionHandler();
  // Honor `--workspace` from the CLI args, matching line-mode startup (startup-runtime.ts). Without this the
  // TUI silently fell back to process.cwd() and scoped the config, session store, and memory to the wrong
  // project when a user passed `--workspace <dir>` (QA-confirmed 2026-07-02).
  const workspaceRoot = resolveTuiWorkspaceRoot(args, io.workspace);
  const demo = args.includes("--demo");
  // An `.omega/` left without its self-ignoring `.gitignore` (older Omega, or a non-chat writer) gets
  // one before this session adds transcripts to it, so `git status` never advertises private state.
  if (!demo) {
    ensureWorkspaceOmegaDirGitignore(workspaceRoot);
  }
  // Respect the saved chat config (backend/model) so the TUI opens on the user's CONNECTED provider rather
  // than flashing the offline "echo" default before async startup catches up. The live controller resolves
  // this again internally; doing it here keeps the very first status frame honest. Demo stays offline.
  const config = demo ? undefined : loadChatConfig(workspaceRoot, io.env);
  const cfgArgs = config !== undefined ? [...augmentArgsWithConfig(args, config)] : [...args];
  const remoteWorkspace = demo ? undefined : resolveWorkspaceTuiControllerSelection(args, io.env ?? process.env, io.fetch);
  let model = remoteWorkspace !== undefined ? "workspace" : valueAfter(cfgArgs, "--model") ?? "echo";
  let backend = remoteWorkspace !== undefined ? "workspace" : valueAfter(cfgArgs, "--backend");
  const managedEnv = io.env ?? process.env;
  const managedDaemonConfigured = !demo && remoteWorkspace === undefined && hasManagedTuiDaemonConfiguration(args, managedEnv);
  const managedConfig = demo || remoteWorkspace !== undefined ? undefined : resolveManagedTuiDaemon(args, managedEnv);
  const managedBearer = managedConfig === undefined ? undefined : readManagedTuiBearer(managedEnv);
  const managedClient = await createManagedTuiClientForHealthyEndpoint(
    managedConfig,
    managedBearer,
    io.fetch !== undefined ? { fetchImpl: io.fetch } : {}
  );
  // A prior machine-wide login (a usable stored credential in ~/.omega/connect.json) means the user is
  // already set up — used both to skip re-onboarding in fresh projects AND to launch directly on that
  // stored provider when neither `--backend` nor `config.json` specifies one (Day-0 `omega setup` /
  // `omega login` -> `omega chat` must never fall back to offline `echo` + `offline echo — /login`).
  let globalCredentialStored = false;
  let storedDefaultVendor: ConnectVendor | undefined;
  let storedDefaultModel: string | undefined;
  if (!demo) {
    try {
      const connectConfig = await profileConnectStore(managedEnv).load();
      globalCredentialStored = hasUsableStoredCredential(connectConfig);
      if (globalCredentialStored) {
        const firstVendor = CONNECT_VENDORS.find((v) => {
          const cred = connectConfig.credentials[v];
          return cred !== undefined && !isUnusedClaudeToken(v, cred.authMode);
        });
        if (firstVendor !== undefined) {
          storedDefaultVendor = firstVendor;
          storedDefaultModel = defaultModelForVendor(firstVendor, connectConfig.credentials[firstVendor]?.authMode);
        }
      }
    } catch {
      globalCredentialStored = false;
    }
  }
  const hasExplicitOrAutoRoute =
    backend !== undefined ||
    valueAfter(cfgArgs, "--model") !== undefined ||
    loadGatewayAuth(managedEnv) !== undefined ||
    vertexCredentialPresent(managedEnv) ||
    Boolean(managedEnv.OMEGA_CHAT_LIVE?.trim());
  if (
    !demo &&
    remoteWorkspace === undefined &&
    !managedDaemonConfigured &&
    !hasExplicitOrAutoRoute &&
    storedDefaultVendor !== undefined
  ) {
    backend = storedDefaultVendor;
    model = storedDefaultModel ?? "echo";
    cfgArgs.push("--backend", storedDefaultVendor);
  }
  const onboarding = shouldOnboard(
    args,
    io.env ?? process.env,
    demo,
    config?.setup?.completedAt !== undefined,
    readOnboardingDismissal(workspaceRoot) !== undefined,
    remoteWorkspace !== undefined,
    globalCredentialStored,
    config,
  ) && !managedDaemonConfigured;

  // W3-05 — the directory trust ceremony: FIRST RUN PER DIRECTORY, gate before the first turn. It
  // composes with onboarding without double-prompting — each gate keys on its OWN persisted marker
  // (onboarding on `setup.dismissedAt`, trust on the per-directory decision log), and App mounts the
  // two overlays one-at-a-time (TUI-B08: trust FIRST, then setup). Demo stays offline; a directory
  // with a SAVED decision (trusted OR reduced) never re-prompts; Esc on the card saves nothing.
  const trustEnv = io.env ?? process.env;
  const gitContext = await resolveTuiGitContext(workspaceRoot, demo);
  const trustGitRoot = gitContext.gitRoot;
  // A session with no human cannot answer a security prompt, and the ceremony is deliberately
  // unanswerable by anything else (`consent-gesture.ts`). `--trust-directory` is the operator
  // answering in advance from argv — the one input a repo, a prompt and the model all cannot reach.
  // It writes through the same receipted log; TUI-B08: it may change a saved decision, and says so with
  // the receipt (widening `reduced` needs a terminal). A malformed assertion is reported and the ceremony
  // still runs, so a typo can never read as consent.
  // F29 — a VALID assertion whose receipt could not be saved (the store is machine-global and shared
  // by every running omega) still answers for THIS launch: it is held in hand, reported once on the
  // line below, and the ceremony is not mounted. Re-reading the store here is what used to strand a
  // `--trust-directory trusted` benchmark session in the modal after a concurrent launch clobbered it.
  const trustArgv = demo || remoteWorkspace !== undefined
    ? {}
    : applyDirectoryTrustArgv({
        args,
        workspaceRoot,
        env: trustEnv,
        ...(trustGitRoot !== undefined ? { gitRoot: trustGitRoot } : {}),
        // TUI-B08 — a recorded `reduced` may be re-decided `trusted` only by a person at a terminal. `--tui` forces
        // this interface without one, so the streams are checked rather than assumed.
        interactive: process.stdin.isTTY === true && process.stdout.isTTY === true,
      });
  // TUI-B08 — a line of ours wins the terminal, as a stdout write does (startup-progress.ts): stop the elapsed-time
  // line first, or the message lands on the end of it ("starting Omega… 2.1somega chat: …").
  if (trustArgv.error !== undefined || trustArgv.notice !== undefined) {
    stopStartupProgress();
  }
  if (trustArgv.error !== undefined) {
    process.stderr.write(`omega chat: ${trustArgv.error}\n`);
  }
  if (trustArgv.notice !== undefined) {
    process.stderr.write(`omega chat: ${trustArgv.notice}\n`);
  }
  // The launch card asks a person at a terminal only. With no terminal on stdin or stdout (a forced `--tui`), or in a CI
  // run, nobody answers: no card is mounted, and the directory stays undecided, which is reduced.
  const trustCardAnswerable = process.stdin.isTTY === true && process.stdout.isTTY === true && !ciEnvironment(trustEnv);
  const trustCeremony = !demo && remoteWorkspace === undefined && trustCardAnswerable && trustCeremonyNeededAfterArgv(trustArgv, { workspaceRoot, env: trustEnv })
    ? buildTrustCeremony({ workspaceRoot, ...(trustGitRoot !== undefined ? { gitRoot: trustGitRoot } : {}) })
    : undefined;

  const branch = gitContext.branch;
  const initialStatus: TuiStatus = {
    model: managedDaemonConfigured ? "managed" : model,
    // First-frame honesty: nothing requested a backend and the placeholder model is echo → this is the
    // implicit keyless fallback ("offline echo — /login"), not a real "echo" run. The live controller
    // re-derives and corrects this once startup resolves.
    ...(backend === undefined && model === "echo" && !demo && !managedDaemonConfigured ? { keylessFallback: true } : {}),
    ...(managedDaemonConfigured ? { providerId: "managed" } : backend !== undefined ? { providerId: backend } : {}),
    ...(branch !== undefined ? { branch } : {}),
    sandbox: true,
    turn: 0,
    inputTokens: 0,
    outputTokens: 0,
    costUsd: 0,
    costPriced: false,
    // Pre-start truth: no background lanes exist before the controller starts. This is NOT the
    // chip's data source — the live controller feeds `bgTasks` from its lane roster on every
    // status frame (W1-01), so the "N background" chip tracks real lanes from the first turn on.
    bgTasks: 0,
    busy: false,
    statusLabel: demo ? DEMO_STATUS_LABEL : "ready"
  };
  const lifecycleObservers = [
    createTerminalBenchReleaseLifecycleObserver(trustEnv),
    createTuiSimulationLifecycleObserver(trustEnv),
  ].filter((observer): observer is (event: LiveControllerLifecycleEvent) => void => observer !== undefined);

  const controller: ChatTuiController = demo
    ? createDemoTuiController()
    : remoteWorkspace !== undefined
      ? createWorkspaceTuiController(remoteWorkspace.options)
    : managedDaemonConfigured
      ? managedConfig !== undefined && managedClient !== undefined
        ? createManagedTuiController({
            client: managedClient,
            workspaceRoot: path.resolve(workspaceRoot),
            baseUrl: managedConfig.baseUrl
          })
        : createManagedTuiUnavailableController(
            MANAGED_TUI_AUTH_CONFIGURATION_REQUIRED_MESSAGE
          )
    : createLiveTuiController({
        io,
        args: cfgArgs,
        workspaceRoot: path.resolve(workspaceRoot),
        ...(lifecycleObservers.length > 0
          ? { onLifecycleEvent: (event: LiveControllerLifecycleEvent) => {
              for (const observer of lifecycleObservers) observer(event);
            } }
          : {}),
      }); if (!demo && remoteWorkspace === undefined && !managedDaemonConfigured && commandOwnsProcess()) trackTuiLiveSession(controller, path.resolve(workspaceRoot), io.env ?? process.env); // the live view

  // W2-11 / X02 — resolve the terminal background BEFORE Ink attaches to stdin, so an OSC-11 answer
  // that arrives in time is read here and never reaches the composer as keystrokes (a late one is
  // dropped by the input guard, terminal-input.ts). Cheap sources (env override, COLORFGBG, the
  // persisted per-profile measurement) always run; the raw-tty round trip (OSC 11, then the DA1
  // sentinel) is spent on a real tty for every theme but plain, a fresh install's `auto` included,
  // and its measured result is persisted per TERM_PROGRAM profile. Nothing detected registers no
  // background: `auto` opens on the neutral palette, and an explicitly chosen (saved) theme is drawn
  // in full, fill included. Demo stays offline+instant.
  if (!demo) {
    const env = io.env ?? process.env;
    const preferencesStore = fileTuiPreferencesStore(tuiPreferencesFilePath(env));
    const preferences = preferencesStore.load();
    const wantsOsc11 = !hooks?.skipOsc11Probe && shouldQueryTerminalBackground({
      theme: preferences.theme,
      env,
      isTTY: process.stdin.isTTY === true && process.stdout.isTTY === true,
    });
    const resolved = await resolveTerminalBackground({
      env,
      ...(preferences.backgrounds !== undefined ? { profiles: preferences.backgrounds } : {}),
      ...(wantsOsc11 ? { io: nodeTerminalBackgroundIo(process.stdin, process.stdout) } : {}),
    });
    setAutoThemeBackground(registeredTerminalBackground(resolved));
    if (resolved.source === "osc11") {
      // Only a REAL measurement is worth caching. Fail-soft: a failed save costs the next launch's
      // instant seed, never this session.
      persistTerminalBackgroundProfile(preferencesStore, terminalProfileKey(env), resolved.background);
    }
  }
  // X02 — a launch with no saved theme opens on `auto` (DEFAULT_TUI_THEME_NAME), resolved for the
  // background registered above; the App seeds it as the fallback palette.
  const launchTheme = resolveTuiTheme(DEFAULT_TUI_THEME_NAME);

  // R3 — full-screen app mode (opt-in `--fullscreen`): take over the terminal via the alternate-screen buffer so the
  // chat is a contained, immersive app (restored cleanly on exit). The App renders a fixed-height layout (header /
  // bounded transcript / pinned composer + status). Default stays the proven native-scrollback surface.
  const fullscreen = args.includes("--fullscreen");
  const plain = args.includes("--plain");
  const out = process.stdout;
  const altScreen = fullscreen && out.isTTY === true;
  if (altScreen && !hooks?.alreadyInAltScreen) { out.write("\x1b[?1049h\x1b[H"); } // enter alt-screen + cursor home
  setTuiStdoutNonBlocking(out);
  // The window/tab title: "omega · <task>" instead of "node" (terminal-title.ts). Off without a terminal, in CI, on
  // TERM=dumb and with OMEGA_NO_TERMINAL_TITLE set, and then notifications write no title either.
  const terminalTitle = terminalTitleEnabled({ isTTY: out.isTTY === true, env: io.env ?? process.env })
    ? createTerminalTitle({ write: (sequence) => { out.write(sequence); }, project: path.basename(path.resolve(workspaceRoot)) })
    : undefined;
  if (terminalTitle !== undefined) attachTerminalTitle(controller, terminalTitle);
  else silenceTerminalTitle();
  const originalStop = controller.stop.bind(controller);
  let unmountRenderer: (() => void) | undefined = hooks?.existingUnmount;
  let exitText = "";
  const lifecycle = installTuiLifecycleCleanup({
    controller: { stop: originalStop, ...(controller.shutdown !== undefined ? { shutdown: controller.shutdown.bind(controller) } : {}) },
    freezeRenderer: () => {
      try {
        exitText = readTuiExitEpilogue(controller);
        unmountRenderer?.();
      } finally { terminalTitle?.close((sequence) => writeTerminalRestore(out, sequence)); } // every exit path (/exit, Ctrl-C, a signal, a crash) gets the terminal's own title back, even when the renderer throws
    },
    afterRestore: () => { if (exitText.length > 0) out.write(exitText); },
    output: out,
    input: process.stdin,
    alternateScreen: altScreen,
    restoreInputModes: out.isTTY === true,
    restoreKeyboardEnhance: consumeKeyboardEnhanceRestore
  });
  let exitArmed = false;
  controller.stop = () => {
    if (exitArmed) return;
    exitArmed = true;
    // Stop rendering before controller callbacks can schedule another frame, then restore and
    // print the saved-session epilogue. Bounded shutdown still defeats a stuck model socket.
    lifecycle.exitProcess(0);
  };

  return {
    ChatAppComponent: ChatApp,
    CrashBoundaryComponent: TuiCrashBoundary,
    appProps: {
      controller,
      initialStatus,
      theme: launchTheme,
      onboarding,
      // First run with nothing to talk to: the login menu opens by itself once trust is answered.
      ...(launchAutoOpensLoginMenu({ onboarding, args, env: io.env ?? process.env, savedRoute: config })
        ? { autoOpenLoginMenu: true }
        : {}),
      ...(trustCeremony !== undefined ? { trustCeremony } : {}),
      workspaceRoot: path.resolve(workspaceRoot),
      ...(fullscreen ? { fullscreen: true } : {}),
      ...(plain ? { plain: true } : {}),
      ...(io.env !== undefined ? { env: io.env } : {}), ...launchMotionProps(io.env ?? process.env, process.stdout.isTTY === true)
    },
    lifecycle,
    disposeRejectionHandler,
    bindUnmount: (unmount) => { unmountRenderer = unmount; },
    openTerminalTitle: () => { terminalTitle?.open(); },
    exitOnCrash: (detail: string, error?: unknown) => {
      // Capture scrubbed crash metadata and hand it to the detached flusher without blocking exit.
      const telemetry = getTelemetryClient({ env: process.env });
      telemetry.captureCrash("tui_crash", error instanceof Error ? error : new Error(detail), { surface: "tui_render" });
      void telemetry.flushDetached().finally(() => {
        // The card is committed by the time this fires; give Ink a tick to flush the frame to the
        // terminal, then take the bounded-exit path with a failure code.
        setTimeout(() => lifecycle.exitProcess(1), 0);
      });
    },
  };
}

export async function runChatTui(args: readonly string[], io: ChatCommandIo = {}): Promise<number> {
  const prepared = await prepareChatTuiLaunch(args, io);
  // GATE-CT-004 — the startup indicator has done its job the moment the UI is about to paint. Erase
  // it deterministically here rather than relying on the stdout guard, so no frame can contain a
  // stale elapsed figure above the banner.
  stopStartupProgress();
  prepared.openTerminalTitle();
  const { waitUntilExit, unmount } = render(
    // Audit fix: the app tree sits behind an error boundary so a component throw renders an error
    // card (and exits non-zero via onCrash) instead of vanishing into a silent exit-0.
    createElement(prepared.CrashBoundaryComponent, {
      onCrash: prepared.exitOnCrash
    }, createElement(prepared.ChatAppComponent, prepared.appProps)),
    { exitOnCtrlC: false }
  );
  prepared.bindUnmount(unmount);
  let exitCode = 0;
  try {
    await waitUntilExit();
  } catch (error) {
    // Ink rejects waitUntilExit on a render error that escaped the boundary (e.g. thrown outside the
    // tree). A crashed UI must never read as a clean exit: say what happened and exit non-zero.
    exitCode = 1;
    try {
      process.stderr.write(`${formatTuiRenderCrash(error)}\n`);
    } catch {
      // stderr may already be gone; the non-zero exit still tells the truth.
    }
  } finally {
    prepared.disposeRejectionHandler();
    prepared.lifecycle.exitProcess(exitCode);
  }
  return exitCode;
}

// (appended so no line above moves): the live session view and the `/cd` relaunch.
import { registerLiveSession } from "../live-sessions.js";
import { runChatRelaunchSync, takeChatRelaunch } from "../chat-relaunch.js";
import { commandOwnsProcess } from "../../bin-process.js";

/** The live entry of this full-screen chat, closed before a `/cd` relaunch so the old folder's row is gone first. */
let tuiLiveSession: ReturnType<typeof registerLiveSession> | undefined;

/** After a clean exit that `/cd` asked for, run the chat again in its new folder (only when this process owns the terminal). */
function relaunchChatAfterTuiExit(): number | undefined {
  const request = takeChatRelaunch();
  if (request === undefined || !commandOwnsProcess()) return undefined;
  tuiLiveSession?.close();
  return runChatRelaunchSync(request);
}

/**
 * Keep this chat's live entry (`omega sessions --live`, `/sessions live`) current from what the controller already
 * reports: busy/idle and cost from status updates, and the approval cards it raises until each is answered.
 */
export function trackTuiLiveSession(controller: ChatTuiController, workspaceRoot: string, env: NodeJS.ProcessEnv): void {
  const live = registerLiveSession({ sessionId: controller.currentSessionId?.() ?? "starting", workspace: workspaceRoot, surface: "fullscreen", env });
  tuiLiveSession = live;
  const pending = new Set<string>();
  const sessionId = (): { readonly sessionId?: string } => {
    const id = controller.currentSessionId?.();
    return id !== undefined && id.length > 0 ? { sessionId: id } : {};
  };
  if (typeof controller.start !== "function") return;
  const start = controller.start.bind(controller);
  controller.start = (handlers) => start({
    ...handlers,
    onStatus: (status) => {
      handlers.onStatus(status);
      live.update({
        ...sessionId(),
        ...(status.busy !== undefined ? { state: status.busy ? "working" as const : "idle" as const } : {}),
        ...(typeof status.costUsd === "number" ? { costUsd: status.costUsd } : {}),
        ...(typeof status.costPriced === "boolean" ? { costPriced: status.costPriced } : {}),
        ...(typeof status.model === "string" && status.model.length > 0 ? { model: status.model } : {})
      });
    },
    onApproval: (request) => {
      handlers.onApproval(request);
      pending.add(request.id);
      live.update({ ...sessionId(), pendingApprovals: pending.size });
    },
    ...(handlers.onApprovalResolved !== undefined ? {
      onApprovalResolved: (id: string) => {
        handlers.onApprovalResolved?.(id);
        pending.delete(id);
        live.update({ pendingApprovals: pending.size });
      }
    } : {})
  });
  if (typeof controller.resolveApproval === "function") {
    const resolveApproval = controller.resolveApproval.bind(controller);
    controller.resolveApproval = (id, decision, cause) => {
      pending.delete(id);
      live.update({ pendingApprovals: pending.size });
      return resolveApproval(id, decision, cause);
    };
  }
  process.once("exit", () => live.close());
}

/**
 * Whether this launch opens the login menu by itself (`first-run-login.ts`): it already opens setup, and
 * nothing is usable — no provider in the environment, no saved route, no login on this machine to reuse.
 */
function launchAutoOpensLoginMenu(input: {
  readonly onboarding: boolean;
  readonly args: readonly string[];
  readonly env: NodeJS.ProcessEnv;
  readonly savedRoute: { readonly backend?: string; readonly model?: string } | undefined;
}): boolean {
  if (!input.onboarding) return false;
  let providerConfigured = true;
  let reusableLoginDetected = true;
  try {
    providerConfigured = detectProviders(input.env).some((provider) => provider.configured);
    reusableLoginDetected = detectReusableLogins().some((reuse) => authMenuOffers({ reuse }));
  } catch {
    // A failed read must never open a menu over a setup that could have used it: stay closed.
  }
  return shouldAutoOpenLoginMenu({
    onboarding: input.onboarding,
    args: input.args,
    providerConfigured,
    reusableLoginDetected,
    ...(input.savedRoute !== undefined ? { savedRoute: input.savedRoute } : {}),
  });
}

/** `OMEGA_REDUCED_MOTION=1` or a non-TTY stdout starts the session still (see `launchMotionOverride`). */
function launchMotionProps(env: NodeJS.ProcessEnv, stdoutIsTTY: boolean): { readonly motionOverride?: MotionLevel } {
  const motionOverride = launchMotionOverride(env, stdoutIsTTY);
  return motionOverride !== undefined ? { motionOverride } : {};
}

// Imported last (imports are hoisted) so the cited line numbers above keep their place.
import { detectReusableLogins } from "../reusable-login.js";
import { authMenuOffers } from "./auth-menu-offers.js";
import { shouldAutoOpenLoginMenu } from "./first-run-login.js";
import { launchMotionOverride, type MotionLevel } from "./motion.js";
import { attachTerminalTitle, createTerminalTitle, silenceTerminalTitle, terminalTitleEnabled } from "./terminal-title.js";
