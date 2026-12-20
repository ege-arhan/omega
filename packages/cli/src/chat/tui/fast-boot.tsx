import { existsSync, readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { createElement, useEffect, useRef, useState } from "react";
import { Box, render, Text, useInput, useStdout } from "ink";
import { markBinOwnsProcess } from "../../bin-process.js";
import { stopStartupProgress } from "../../startup-progress.js";
import { chatLaunchError, shouldRouteToChatTui } from "../../chat-command/tui-routing.js";
import { chatPromptArgument, expandBackendModelArgument } from "../../chat-command/launch-args.js";
import { maybeShowChatUpdateNotice } from "../../chat-command/update-notice.js";
import { chatProviderCatalogEntryForBackend } from "../provider-catalog-data.js";
import { DEFAULT_MODELS } from "../../connect/vendor-metadata.js";
import type { ConnectVendor } from "../../connect/store.js";
import { useComposerDraft } from "./composer-draft.js";
import { Branding } from "./components/Branding.js";
import { Composer, type ComposerSubmitOptions } from "./components/Composer.js";
import { StatusBar } from "./components/StatusBar.js";
import { TipsBar } from "./components/TipsBar.js";
import { DEFAULT_MOTION_LEVEL, type MotionLevel } from "./motion.js";
import {
  DEFAULT_TUI_THEME_NAME,
  detectColorCapability,
  resolveSpinnerFrames,
  resolveTuiTheme,
  type TuiTheme,
} from "./theme.js";
import { configureCustomThemes, resolveDesignerTheme } from "./themes.js";
import type { PreparedChatTuiLaunch } from "./entry.js";

interface QueuedBootSubmit {
  readonly text: string;
  readonly options?: ComposerSubmitOptions;
}

interface FastBootSeed {
  readonly theme: TuiTheme;
  readonly model: string;
  readonly backend?: string;
  readonly tipsEnabled: boolean;
  readonly motionLevel: MotionLevel;
  readonly spinnerFrames: readonly string[];
  readonly workspaceRoot: string;
  readonly fullscreen: boolean;
  readonly demo: boolean;
  readonly statusLabel: string;
  readonly hasCachedBackground: boolean;
}

function ownFlagValue(args: readonly string[], flag: string): string | undefined {
  for (let i = 0; i < args.length; i += 1) {
    const tok = args[i]!;
    if (tok === flag && i + 1 < args.length && !args[i + 1]!.startsWith("-")) {
      return args[i + 1];
    }
    if (tok.startsWith(`${flag}=`)) {
      const val = tok.slice(flag.length + 1);
      return val.length > 0 ? val : undefined;
    }
  }
  return undefined;
}

function readJsonSafe(file: string): Record<string, unknown> | undefined {
  if (!existsSync(file)) return undefined;
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8")) as unknown;
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

function hasManagedSettingsPresent(env: NodeJS.ProcessEnv): boolean {
  if (
    Object.hasOwn(env, "OMEGA_MANAGED_SETTINGS_PATH") &&
    (env["OMEGA_MANAGED_SETTINGS_PATH"]?.trim().length ?? 0) > 0
  ) {
    return true;
  }
  if (
    Object.hasOwn(env, "OMEGA_MANAGED_POLICY_CACHE_PATH") &&
    (env["OMEGA_MANAGED_POLICY_CACHE_PATH"]?.trim().length ?? 0) > 0
  ) {
    return true;
  }
  const sysPath =
    process.platform === "darwin"
      ? "/Library/Application Support/Omega/managed-settings.json"
      : process.platform === "win32"
        ? path.join(env["ProgramData"] ?? "C:\\ProgramData", "Omega", "managed-settings.json")
        : "/etc/omega/managed-settings.json";
  return existsSync(sysPath);
}

function resolveOmegaDir(env: NodeJS.ProcessEnv): string {
  const override = env["OMEGA_HOME"]?.trim();
  if (override && override.length > 0) return path.resolve(override);
  const home = env["HOME"]?.trim();
  return path.join(home && home.length > 0 ? home : os.homedir(), ".omega");
}

function readFastBootSeed(args: readonly string[], env: NodeJS.ProcessEnv): FastBootSeed {
  configureCustomThemes(env);
  const demo = args.includes("--demo");
  const fullscreen = args.includes("--fullscreen");
  const plain = args.includes("--plain");
  const workspaceRoot = path.resolve(ownFlagValue(args, "--workspace") ?? process.cwd());
  const omegaDir = resolveOmegaDir(env);

  const prefs = readJsonSafe(path.join(omegaDir, "tui-preferences.json"));
  const globalCfg = demo ? undefined : readJsonSafe(path.join(omegaDir, "config.json"));
  const connectCfg = demo ? undefined : readJsonSafe(path.join(omegaDir, "connect.json"));

  const noColor = detectColorCapability(env) === "mono" || plain;
  const savedThemeName =
    typeof prefs?.["theme"] === "string"
      ? prefs["theme"]
      : typeof globalCfg?.["theme"] === "string"
        ? globalCfg["theme"]
        : undefined;
  const theme = noColor
    ? resolveTuiTheme("plain")
    : (resolveDesignerTheme(savedThemeName) ??
      resolveTuiTheme(savedThemeName ?? DEFAULT_TUI_THEME_NAME));

  const motionRaw = prefs?.["motion"];
  const motionLevel: MotionLevel =
    motionRaw === "off" || motionRaw === "reduced" || motionRaw === "full"
      ? motionRaw
      : DEFAULT_MOTION_LEVEL;
  const spinnerFrames = resolveSpinnerFrames(
    typeof prefs?.["indicator"] === "string" ? prefs["indicator"] : "dots",
  );

  const cfgFeatures =
    typeof globalCfg?.["features"] === "object" && globalCfg["features"] !== null
      ? (globalCfg["features"] as Record<string, unknown>)
      : undefined;
  const tipsEnabled =
    typeof prefs?.["tips"] === "boolean"
      ? prefs["tips"]
      : typeof cfgFeatures?.["tips"] === "boolean"
        ? cfgFeatures["tips"]
        : true;

  let backend = demo
    ? undefined
    : (ownFlagValue(args, "--backend") ??
      (typeof globalCfg?.["backend"] === "string" ? globalCfg["backend"] : undefined));
  let model =
    ownFlagValue(args, "--model") ??
    (!demo && typeof globalCfg?.["model"] === "string" ? globalCfg["model"] : undefined) ??
    "echo";

  if (!demo && backend === undefined && model === "echo" && connectCfg !== undefined) {
    const creds =
      typeof connectCfg["credentials"] === "object" && connectCfg["credentials"] !== null
        ? (connectCfg["credentials"] as Record<string, unknown>)
        : undefined;
    if (creds !== undefined) {
      const firstVendor = Object.keys(creds).find(
        (v): v is ConnectVendor =>
          v in DEFAULT_MODELS && creds[v] !== undefined && creds[v] !== null,
      );
      if (firstVendor !== undefined) {
        backend = firstVendor;
        model = DEFAULT_MODELS[firstVendor];
      }
    }
  }

  const backgrounds =
    typeof prefs?.["backgrounds"] === "object" && prefs["backgrounds"] !== null
      ? (prefs["backgrounds"] as Record<string, unknown>)
      : undefined;
  const hasCachedBackground =
    demo ||
    plain ||
    noColor ||
    (savedThemeName !== undefined && savedThemeName !== "auto") ||
    (backgrounds !== undefined && Object.keys(backgrounds).length > 0);

  return {
    theme,
    model,
    ...(backend !== undefined ? { backend } : {}),
    tipsEnabled,
    motionLevel,
    spinnerFrames,
    workspaceRoot,
    fullscreen,
    demo,
    statusLabel: demo ? "demo · ready" : "ready",
    hasCachedBackground,
  };
}

/** Value flags that fast-boot handles directly; every other value flag steps aside to `chatCommand`. */
export const FAST_BOOT_ALLOWED_VALUE_FLAGS: ReadonlySet<string> = new Set([
  "--backend",
  "--model",
  "--workspace",
]);

/** Boolean flags that fast-boot handles directly; every other flag steps aside to `chatCommand`. */
export const FAST_BOOT_ALLOWED_BOOL_FLAGS: ReadonlySet<string> = new Set([
  "--tui",
  "--demo",
  "--fullscreen",
  "--plain",
  "--onboarding",
  "--getstarted",
  "--no-onboarding",
]);

/**
 * Strict flag allowlist for fast-boot: returns `true` only when every argv token is a flag
 * fast-boot explicitly supports (with a non-empty, non-flag value for value flags). Any other
 * flag (such as `--worktree`, `--max-budget-usd`, `--spend-*`, `--verify-*`, `--continue`,
 * `--permission-profile`, unknown typos, positional prompts, or future `chatCommand` flags)
 * returns `false` so `chatCommand` runs its full pre-launch validation and setup before any UI.
 */
export function hasOnlyFastBootAllowedArgs(args: readonly string[]): boolean {
  for (let i = 0; i < args.length; i += 1) {
    const tok = args[i]!;
    if (!tok.startsWith("--") || tok === "--") {
      return false;
    }
    const eq = tok.indexOf("=");
    if (eq >= 0) {
      const flag = tok.slice(0, eq);
      const val = tok.slice(eq + 1);
      if (!FAST_BOOT_ALLOWED_VALUE_FLAGS.has(flag) || val.length === 0) {
        return false;
      }
      continue;
    }
    if (FAST_BOOT_ALLOWED_BOOL_FLAGS.has(tok)) {
      continue;
    }
    if (FAST_BOOT_ALLOWED_VALUE_FLAGS.has(tok)) {
      const next = args[i + 1];
      if (next === undefined || next.length === 0 || next.startsWith("-")) {
        return false;
      }
      i += 1;
      continue;
    }
    return false;
  }
  return true;
}

function readConfiguredBackend(raw: Record<string, unknown> | undefined): string | undefined {
  if (raw === undefined) return undefined;
  const chatSection =
    Object.hasOwn(raw, "chat") &&
    typeof raw["chat"] === "object" &&
    raw["chat"] !== null &&
    !Array.isArray(raw["chat"])
      ? (raw["chat"] as Record<string, unknown>)
      : undefined;
  const candidate =
    chatSection !== undefined &&
    Object.hasOwn(chatSection, "backend") &&
    typeof chatSection["backend"] === "string"
      ? chatSection["backend"]
      : Object.hasOwn(raw, "backend") && typeof raw["backend"] === "string"
        ? raw["backend"]
        : undefined;
  const trimmed = candidate?.trim();
  return trimmed && trimmed.length > 0 ? trimmed : undefined;
}

/**
 * Verify that any explicit `--backend` (or saved chat-config backend) is a built-in catalog
 * backend without loading `@omega/core`. Unknown names (e.g. `--backend nosuchvendor`), custom
 * providers from `OMEGA_PROVIDERS_FILE`, and canonical `<backend>/<model>` forms return `false`
 * so `chatCommand` runs `refuseUnknownChatBackend` before painting any UI.
 */
function hasFastBootKnownBackend(args: readonly string[], env: NodeJS.ProcessEnv): boolean {
  if (args.includes("--demo")) return true;
  let explicitBackend: string | undefined;
  for (let i = 0; i < args.length; i += 1) {
    const tok = args[i]!;
    if (tok === "--backend") {
      const val = args[i + 1];
      if (val === undefined || val.trim().length === 0 || val.startsWith("-")) return false;
      if (chatProviderCatalogEntryForBackend(val) === undefined) return false;
      explicitBackend = val;
      i += 1;
      continue;
    }
    if (tok.startsWith("--backend=")) {
      const val = tok.slice("--backend=".length);
      if (val.trim().length === 0 || chatProviderCatalogEntryForBackend(val) === undefined)
        return false;
      explicitBackend = val;
    }
  }
  if (explicitBackend !== undefined) return true;
  const workspaceRoot = path.resolve(ownFlagValue(args, "--workspace") ?? process.cwd());
  const projectCfg = readJsonSafe(path.join(workspaceRoot, ".omega", "chat.config.json"));
  const globalCfg = readJsonSafe(path.join(resolveOmegaDir(env), "config.json"));
  const savedBackend = readConfiguredBackend(projectCfg) ?? readConfiguredBackend(globalCfg);
  if (
    savedBackend !== undefined &&
    chatProviderCatalogEntryForBackend(savedBackend) === undefined
  ) {
    return false;
  }
  return true;
}

/** Optional runtime seams for deterministic unit tests of {@link tryRunFastChatTui}. */
export interface FastBootRuntimeHooks {
  readonly env?: NodeJS.ProcessEnv;
  readonly stdinIsTty?: boolean;
  readonly markOwnsProcess?: () => void;
  readonly startUpdateNotice?: (
    args: readonly string[],
    workspaceRoot: string,
    env: NodeJS.ProcessEnv,
  ) => void;
  readonly renderBoot?: (args: readonly string[], seed: FastBootSeed) => Promise<number>;
}

function BootableChatRoot({
  args,
  seed,
  altScreen,
  onReadyBind,
  onAbortEarly,
}: {
  readonly args: readonly string[];
  readonly seed: FastBootSeed;
  readonly altScreen: boolean;
  readonly onReadyBind: (prepared: PreparedChatTuiLaunch) => void;
  readonly onAbortEarly: () => void;
}) {
  const [prepared, setPrepared] = useState<PreparedChatTuiLaunch | undefined>(undefined);
  const [queued, setQueued] = useState<readonly QueuedBootSubmit[]>([]);
  const [ctrlCHint, setCtrlCHint] = useState(false);
  const lastCtrlCRef = useRef(0);
  const queuedRef = useRef<readonly QueuedBootSubmit[]>([]);
  const composerDraft = useComposerDraft({ subscribeToPaint: false });
  const { stdout } = useStdout();
  const cols = stdout?.columns ?? 80;
  const rows = stdout?.rows ?? 24;
  const cancelledRef = useRef(false);

  useEffect(() => {
    let active = true;
    // Yield via setImmediate so Ink flushes Frame 0 to stdout BEFORE synchronous ESM module loading runs.
    const handle = setImmediate(() => {
      void (async () => {
        try {
          const { prepareChatTuiLaunch } = await import("./entry.js");
          const result = await prepareChatTuiLaunch(
            args,
            {},
            {
              alreadyInAltScreen: altScreen,
              skipOsc11Probe: true,
            },
          );
          if (!active || cancelledRef.current) {
            result.disposeRejectionHandler();
            result.lifecycle.exitProcess(0);
            return;
          }
          onReadyBind(result);
          setPrepared(result);
        } catch (error) {
          process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
          onAbortEarly();
        }
      })();
    });
    return () => {
      active = false;
      clearImmediate(handle);
    };
  }, [args, altScreen, onReadyBind, onAbortEarly]);

  useInput(
    (_input, key) => {
      if (key.ctrl && _input === "d" && !composerDraft.hasNonWhitespace()) {
        cancelledRef.current = true;
        onAbortEarly();
        return;
      }
      if (key.ctrl && _input === "c") {
        if (composerDraft.hasNonWhitespace()) {
          composerDraft.clear();
          setCtrlCHint(false);
          lastCtrlCRef.current = 0;
          return;
        }
        const now = Date.now();
        if (now - lastCtrlCRef.current < 1500) {
          cancelledRef.current = true;
          onAbortEarly();
          return;
        }
        lastCtrlCRef.current = now;
        setCtrlCHint(true);
      }
    },
    { isActive: prepared === undefined },
  );

  if (prepared !== undefined) {
    const ChatAppComp = prepared.ChatAppComponent;
    const CrashBoundary = prepared.CrashBoundaryComponent;
    const draftAtSwap = composerDraft.read();
    const submitsAtSwap = queuedRef.current;
    return (
      <CrashBoundary onCrash={prepared.exitOnCrash}>
        <ChatAppComp
          {...prepared.appProps}
          {...(draftAtSwap.length > 0 ? { initialDraft: draftAtSwap } : {})}
          {...(submitsAtSwap.length > 0 ? { initialSubmits: submitsAtSwap } : {})}
        />
      </CrashBoundary>
    );
  }

  return (
    <Box flexDirection="column" {...(seed.fullscreen ? { height: Math.max(8, rows) } : {})}>
      <Box marginBottom={1} flexDirection="column">
        <Branding
          theme={seed.theme}
          model={seed.model}
          sandbox
          cwd={seed.workspaceRoot}
          columns={cols}
          tips
          quickStart
        />
      </Box>
      <Box flexDirection="column" flexShrink={0}>
        {queued.length > 0 ? (
          <Box flexDirection="column" paddingLeft={1}>
            {queued.slice(0, 4).map((q, i) => (
              <Text key={i} color={seed.theme.muted}>{`⏳ ${i + 1}. ${q.text}`}</Text>
            ))}
          </Box>
        ) : null}
        <Composer
          theme={seed.theme}
          draftStore={composerDraft}
          uncontrolledDraft
          value=""
          onChange={(next) => {
            composerDraft.edit(next);
          }}
          onSubmit={(text, options) => {
            const trimmed = text.trim();
            if (trimmed.length === 0) return;
            const nextList = [
              ...queuedRef.current,
              { text: trimmed, ...(options !== undefined ? { options } : {}) },
            ];
            queuedRef.current = nextList;
            setQueued(nextList);
            composerDraft.clear();
          }}
          busy={false}
          columns={cols}
          placeholder="type a task, or /help"
        />
        {ctrlCHint ? <Text color={seed.theme.warn}>{"press Ctrl-C again to exit"}</Text> : null}
        <StatusBar
          theme={seed.theme}
          status={{
            model: seed.model,
            ...(seed.backend !== undefined
              ? { backend: seed.backend }
              : { keylessFallback: !seed.demo }),
            sandbox: true,
            turn: 0,
            inputTokens: 0,
            outputTokens: 0,
            costUsd: 0,
            costPriced: false,
            bgTasks: 0,
            busy: false,
            statusLabel: seed.statusLabel,
          }}
          columns={cols}
          frames={seed.spinnerFrames}
          motion={seed.motionLevel}
        />
        <TipsBar
          theme={seed.theme}
          visible={seed.tipsEnabled && rows > 12}
          turnCount={0}
          motion={seed.motionLevel}
          columns={cols}
        />
      </Box>
    </Box>
  );
}

/**
 * Fast-boot interactive TTY `omega chat`: paints Frame 0 (~350ms, zero `@omega/core`) with a live
 * `<Composer>` accepting keystrokes while `@omega/core` & the backend controller hydrate in the background.
 * Returns `true` when handled (setting `process.exitCode`), or `false` to fall back to `cli-main.js`.
 */
export async function tryRunFastChatTui(
  rawArgs: readonly string[],
  hooks?: FastBootRuntimeHooks,
): Promise<boolean> {
  const env = hooks?.env ?? process.env;
  const stdinIsTty = hooks?.stdinIsTty ?? process.stdin.isTTY === true;
  if (rawArgs.includes("--help") || rawArgs.includes("-h")) return false;
  if (!shouldRouteToChatTui(rawArgs, {}, stdinIsTty)) return false;
  if (!hasOnlyFastBootAllowedArgs(rawArgs)) return false;

  // Step aside when managed settings apply so the full managed launch preflight can refuse
  // blocked `--model` or `--full-access` before Ink mounts (zero-core fast check).
  if (hasManagedSettingsPresent(env)) {
    return false;
  }

  const refusal = chatLaunchError(rawArgs, env);
  if (refusal !== undefined) {
    if (refusal.exitCode === 2 && refusal.stdout !== true) process.stderr.write(refusal.message);
    else process.stdout.write(refusal.message);
    process.exitCode = refusal.exitCode;
    return true;
  }

  const expandedArgs = expandBackendModelArgument(rawArgs);
  if (chatPromptArgument(expandedArgs) !== undefined) {
    return false;
  }
  if (!hasFastBootKnownBackend(expandedArgs, env)) {
    return false;
  }

  // The fast path IS the bin: claim process ownership so `/cd` relaunch and `omega sessions --live`
  // behave identically to `chatCommand`, and kick off the non-blocking update check.
  (hooks?.markOwnsProcess ?? markBinOwnsProcess)();

  const seed = readFastBootSeed(expandedArgs, env);
  if (hooks?.startUpdateNotice !== undefined) {
    hooks.startUpdateNotice(expandedArgs, seed.workspaceRoot, env);
  } else {
    void maybeShowChatUpdateNotice(expandedArgs, { workspace: seed.workspaceRoot, env });
  }
  if (hooks?.renderBoot !== undefined) {
    process.exitCode = await hooks.renderBoot(expandedArgs, seed);
    return true;
  }
  const out = process.stdout;
  const altScreen = seed.fullscreen && out.isTTY === true;
  if (altScreen) {
    out.write("\x1b[?1049h\x1b[H");
  }

  stopStartupProgress();
  let preparedRef: PreparedChatTuiLaunch | undefined;
  let unmountInstance: (() => void) | undefined;
  let abortedEarly = false;

  const abortEarly = (): void => {
    abortedEarly = true;
    unmountInstance?.();
    if (altScreen) {
      try {
        out.write("\x1b[?1049l");
      } catch {
        /* ignore */
      }
    }
  };

  const onSig = (): void => {
    if (preparedRef !== undefined) {
      preparedRef.lifecycle.exitProcess(0);
      return;
    }
    abortEarly();
  };
  process.once("SIGINT", onSig);
  process.once("SIGTERM", onSig);

  const { waitUntilExit, unmount } = render(
    createElement(BootableChatRoot, {
      args: expandedArgs,
      seed,
      altScreen,
      onReadyBind: (prep) => {
        preparedRef = prep;
        prep.bindUnmount(unmount);
        prep.openTerminalTitle();
      },
      onAbortEarly: abortEarly,
    }),
    { exitOnCtrlC: false },
  );
  unmountInstance = unmount;

  let exitCode = 0;
  try {
    await waitUntilExit();
  } catch {
    exitCode = 1;
  } finally {
    process.removeListener("SIGINT", onSig);
    process.removeListener("SIGTERM", onSig);
    if (preparedRef !== undefined) {
      preparedRef.disposeRejectionHandler();
      preparedRef.lifecycle.exitProcess(exitCode);
    } else if (abortedEarly && altScreen) {
      try {
        out.write("\x1b[?1049l");
      } catch {
        /* ignore */
      }
    }
  }
  process.exitCode = exitCode;
  return true;
}
