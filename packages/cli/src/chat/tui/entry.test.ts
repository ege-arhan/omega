import { closeSync, mkdtempSync, openSync, readFileSync, rmSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  createManagedTuiClientForHealthyEndpoint,
  createTerminalBenchReleaseLifecycleObserver,
  createTuiSimulationLifecycleObserver,
  hasManagedTuiDaemonConfiguration,
  installTuiLifecycleCleanup,
  installTuiUnhandledRejectionHandler,
  setTuiStdoutNonBlocking,
  isManagedTuiDaemonAvailable,
  isManagedTuiLoopbackHostname,
  normalizeManagedTuiDaemonUrl,
  resolveManagedTuiDaemon,
  shouldOnboard,
  resolveTuiWorkspaceRoot,
  resolveTuiGitContext,
  TUI_INPUT_MODES_RESTORE,
  TUI_TERMINAL_BENCH_STARTUP_DIAGNOSTIC_KIND,
  TUI_TERMINAL_BENCH_STARTUP_DIAGNOSTIC_SUFFIX,
  TUI_TERMINAL_BENCH_TURN_DIAGNOSTIC_KIND,
  TUI_TERMINAL_BENCH_TURN_DIAGNOSTIC_SUFFIX,
  TUI_SIM_LIFECYCLE_DIAGNOSTIC_KIND,
} from "./entry.js";
import type { ManagedTuiClient } from "./managed-controller.js";
import {
  persistOnboardingDismissal,
  persistOnboardingProviderChoice,
  readOnboardingDismissal,
} from "../onboarding-persistence.js";
import { projectChatConfigPath, readJsonFileSafely } from "../config.js";
import {
  consumeKeyboardEnhanceRestore,
  disableKeyboardEnhance,
  enableKeyboardEnhance,
  isKeyboardEnhanceActive,
} from "./terminal-input.js";

describe("local TUI production composition entry", () => {
  it("resolves git root and branch concurrently for launch context", async () => {
    const order: string[] = [];
    const context = await resolveTuiGitContext("/repo", false, {
      resolveGitRoot: async () => {
        order.push("root-start");
        await new Promise((resolve) => setTimeout(resolve, 5));
        order.push("root-end");
        return "/repo";
      },
      currentGitBranch: async () => {
        order.push("branch-start");
        await new Promise((resolve) => setTimeout(resolve, 1));
        order.push("branch-end");
        return "main";
      },
    });
    expect(context).toEqual({ gitRoot: "/repo", branch: "main" });
    expect(order.slice(0, 2)).toEqual(["root-start", "branch-start"]);
  });

  it("routes effective CLI/config args through the live controller instead of a direct runtime", () => {
    const source = readFileSync(new URL("./entry.tsx", import.meta.url), "utf8");

    expect(source).toContain(": createLiveTuiController({");
    expect(source).toContain("args: cfgArgs");
    expect(source).not.toContain("createOmega(");
    expect(source).not.toContain(".runtime.run(");
  });
});

describe("Terminal-Bench release startup diagnostics", () => {
  it("persists the controller's redacted startup cause beside the private runtime witness", () => {
    const root = mkdtempSync(path.join(os.tmpdir(), "omega-release-startup-diagnostic-"));
    try {
      const runtimeWitness = path.join(root, "runtime-limits.json");
      const observe = createTerminalBenchReleaseLifecycleObserver({
        TUI_SIM_TERMINAL_BENCH_RELEASE_GATE: "1",
        TUI_SIM_RELEASE_RUNTIME_LIMITS_WITNESS_PATH: runtimeWitness,
      });
      expect(observe).toBeTypeOf("function");
      observe?.({ atMs: 1, stage: "runtime.provider-deadline", detail: "none" });
      observe?.({ atMs: 2, stage: "startup.error", detail: "Error: exact redacted cause" });

      const diagnosticPath = `${runtimeWitness}${TUI_TERMINAL_BENCH_STARTUP_DIAGNOSTIC_SUFFIX}`;
      expect(JSON.parse(readFileSync(diagnosticPath, "utf8"))).toEqual({
        kind: TUI_TERMINAL_BENCH_STARTUP_DIAGNOSTIC_KIND,
        stage: "startup.error",
        detail: "Error: exact redacted cause",
      });
      expect(statSync(diagnosticPath).mode & 0o777).toBe(0o600);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("persists a redacted turn cause separately from startup failures", () => {
    const root = mkdtempSync(path.join(os.tmpdir(), "omega-release-turn-diagnostic-"));
    try {
      const runtimeWitness = path.join(root, "runtime-limits.json");
      const observe = createTerminalBenchReleaseLifecycleObserver({
        TUI_SIM_TERMINAL_BENCH_RELEASE_GATE: "1",
        TUI_SIM_RELEASE_RUNTIME_LIMITS_WITNESS_PATH: runtimeWitness,
      });
      observe?.({ atMs: 1, stage: "turn.error", detail: "Error: exact redacted turn cause" });

      const diagnosticPath = `${runtimeWitness}${TUI_TERMINAL_BENCH_TURN_DIAGNOSTIC_SUFFIX}`;
      expect(JSON.parse(readFileSync(diagnosticPath, "utf8"))).toEqual({
        kind: TUI_TERMINAL_BENCH_TURN_DIAGNOSTIC_KIND,
        stage: "turn.error",
        detail: "Error: exact redacted turn cause",
      });
      expect(statSync(diagnosticPath).mode & 0o777).toBe(0o600);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("is absent outside the exact release contract", () => {
    expect(createTerminalBenchReleaseLifecycleObserver({})).toBeUndefined();
    expect(createTerminalBenchReleaseLifecycleObserver({
      TUI_SIM_TERMINAL_BENCH_RELEASE_GATE: "1",
      TUI_SIM_RELEASE_RUNTIME_LIMITS_WITNESS_PATH: "relative.json",
    })).toBeUndefined();
  });
});

describe("TUI simulation lifecycle diagnostics", () => {
  it("persists the first redacted failure to an explicit absolute path", () => {
    const root = mkdtempSync(path.join(os.tmpdir(), "omega-tui-sim-diagnostic-"));
    try {
      const diagnosticPath = path.join(root, "turn-error.json");
      const observe = createTuiSimulationLifecycleObserver({
        TUI_SIM_LIFECYCLE_DIAGNOSTIC_PATH: diagnosticPath,
      });
      observe?.({ atMs: 1, stage: "runtime.run.start" });
      observe?.({ atMs: 2, stage: "turn.error", detail: "Error: redacted cause" });
      observe?.({ atMs: 3, stage: "turn.error", detail: "Error: later cause" });

      expect(JSON.parse(readFileSync(diagnosticPath, "utf8"))).toEqual({
        kind: TUI_SIM_LIFECYCLE_DIAGNOSTIC_KIND,
        stage: "turn.error",
        detail: "Error: redacted cause",
      });
      expect(statSync(diagnosticPath).mode & 0o777).toBe(0o600);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("stays disabled without an absolute simulation-owned path", () => {
    expect(createTuiSimulationLifecycleObserver({})).toBeUndefined();
    expect(createTuiSimulationLifecycleObserver({
      TUI_SIM_LIFECYCLE_DIAGNOSTIC_PATH: "relative.json",
    })).toBeUndefined();
  });
});

describe("shouldOnboard (first-run onboarding)", () => {
  // OMEGA_HOME points the Connect store at a nonexistent dir → no connect.json creds (isolates the test from the
  // real machine's login); no API-key env vars → no configured provider at all.
  const noCreds: NodeJS.ProcessEnv = { OMEGA_HOME: "/tmp/omega-nonexistent-home-xyz" };
  const withKey: NodeJS.ProcessEnv = { OMEGA_HOME: "/tmp/omega-nonexistent-home-xyz", ANTHROPIC_API_KEY: "sk-ant-test" };

  it("auto-onboards on a fresh project even when a provider key is already configured", () => {
    expect(shouldOnboard([], withKey, false, false)).toBe(true);
  });

  it("auto-onboards when provider credentials are missing, even after setup metadata exists", () => {
    expect(shouldOnboard([], noCreds, false, true)).toBe(true);
  });

  it("does NOT auto-onboard once setup is complete and a provider is configured", () => {
    expect(shouldOnboard([], withKey, false, true)).toBe(false);
  });

  it("always onboards with an explicit flag, even when configured", () => {
    expect(shouldOnboard(["--onboarding"], withKey, false, true)).toBe(true);
    expect(shouldOnboard(["--getstarted"], withKey, false, true)).toBe(true);
  });

  it("honors an explicit backend route instead of covering it with first-run setup", () => {
    expect(shouldOnboard(["--backend", "openai", "--model", "gpt-5.6-terra"], noCreds, false, false)).toBe(false);
    expect(shouldOnboard(["--backend", "openai"], noCreds, false, false)).toBe(false);
  });

  it("does not treat a missing, empty, or flag-shaped backend value as a concrete route", () => {
    expect(shouldOnboard(["--backend"], noCreds, false, false)).toBe(true);
    expect(shouldOnboard(["--backend", ""], noCreds, false, false)).toBe(true);
    expect(shouldOnboard(["--backend", "--model", "gpt-5.6-terra"], noCreds, false, false)).toBe(true);
  });

  it("does not treat --model alone as a resolved provider route", () => {
    expect(shouldOnboard(["--model", "gpt-5.6-terra"], noCreds, false, false)).toBe(true);
    expect(shouldOnboard(["--model", "gpt-5.6-terra"], noCreds, false, true)).toBe(true);
  });

  it("preserves the configured-provider bypass when --model is explicit", () => {
    expect(shouldOnboard(["--model", "claude-opus-4-8"], withKey, false, true)).toBe(false);
  });

  it("explicit onboarding still wins over an explicit provider route", () => {
    expect(shouldOnboard(["--onboarding", "--backend", "openai", "--model", "gpt-5.6-terra"], noCreds, false, false)).toBe(true);
    expect(shouldOnboard(["--getstarted", "--backend", "openai"], noCreds, false, false)).toBe(true);
  });

  it("--no-onboarding and --demo suppress the first-run auto-onboard", () => {
    expect(shouldOnboard(["--no-onboarding"], noCreds, false, false)).toBe(false);
    expect(shouldOnboard([], noCreds, true, false)).toBe(false); // demo
  });

  // GLOBAL FAST-PATH (owner request): a stored machine-wide login (7th arg) means "already set up" — a
  // fresh project must NOT re-onboard, even though its per-project setup.completedAt is missing.
  it("a stored global credential skips onboarding in a fresh project (no per-repo re-onboard)", () => {
    // fresh project (setupCompleted=false), no env key, but a global credential IS stored
    expect(shouldOnboard([], noCreds, false, false, false, false, true)).toBe(false);
    // without the stored credential the same fresh project still onboards (the control)
    expect(shouldOnboard([], noCreds, false, false, false, false, false)).toBe(true);
    // an explicit flag still reopens it even when globally set up
    expect(shouldOnboard(["--onboarding"], noCreds, false, false, false, false, true)).toBe(true);
  });

  // W1-11 — the decline sticks: a persisted `setup.dismissedAt` suppresses BOTH auto-open paths
  // (setup-incomplete and credentials-missing) so a declined wizard never re-nags on launch.
  it("a persisted dismissal suppresses auto-onboarding even when setup never completed", () => {
    expect(shouldOnboard([], withKey, false, false, true)).toBe(false);
    expect(shouldOnboard([], noCreds, false, false, true)).toBe(false); // keyless too — no re-nag
    expect(shouldOnboard([], noCreds, false, true, true)).toBe(false);
  });

  it("explicit --onboarding/--getstarted still open the wizard over a persisted dismissal", () => {
    expect(shouldOnboard(["--onboarding"], noCreds, false, false, true)).toBe(true);
    expect(shouldOnboard(["--getstarted"], withKey, false, false, true)).toBe(true);
  });

  it("does not block remote workspace mode on local provider onboarding", () => {
    expect(shouldOnboard(["--workspace-server", "https://workspace.example"], noCreds, false, false, false, true)).toBe(false);
    expect(shouldOnboard(["--onboarding", "--workspace-server", "https://workspace.example"], noCreds, false, false, false, true)).toBe(true);
  });
});

describe("W1-11 — onboarding decline sticks (setup.dismissedAt round-trip)", () => {
  const noCreds: NodeJS.ProcessEnv = { OMEGA_HOME: "/tmp/omega-nonexistent-home-xyz" };

  it("persistOnboardingDismissal writes setup.dismissedAt and the next launch skips the wizard", () => {
    const workspaceRoot = mkdtempSync(path.join(os.tmpdir(), "omega-dismiss-"));
    try {
      expect(readOnboardingDismissal(workspaceRoot)).toBeUndefined();
      const saved = persistOnboardingDismissal({ workspaceRoot, now: () => new Date("2026-07-04T10:00:00Z") });
      expect(saved.dismissedAt).toBe("2026-07-04T10:00:00.000Z");
      expect(readOnboardingDismissal(workspaceRoot)).toBe("2026-07-04T10:00:00.000Z");
      // The launch wiring: exit-without-complete + no explicit flag ⇒ no wizard next time.
      expect(shouldOnboard([], noCreds, false, false, readOnboardingDismissal(workspaceRoot) !== undefined)).toBe(false);
    } finally {
      rmSync(workspaceRoot, { recursive: true, force: true });
    }
  });

  it("dismissal never fakes completion and preserves a saved keyless (pending) choice", () => {
    const workspaceRoot = mkdtempSync(path.join(os.tmpdir(), "omega-dismiss-"));
    try {
      // A keyless user saved a provider choice (pending, NOT complete), then declined the wizard.
      persistOnboardingProviderChoice({ workspaceRoot, backend: "anthropic", model: "claude-opus-4-8", configured: false });
      persistOnboardingDismissal({ workspaceRoot, now: () => new Date("2026-07-04T10:00:00Z") });
      const raw = readJsonFileSafely(projectChatConfigPath(workspaceRoot)) as { setup?: Record<string, unknown> };
      expect(raw.setup?.dismissedAt).toBe("2026-07-04T10:00:00.000Z");
      expect(raw.setup?.pendingProvider).toBe("anthropic"); // the choice survives the decline
      expect(raw.setup?.completedAt).toBeUndefined(); // dismissal is never completion
    } finally {
      rmSync(workspaceRoot, { recursive: true, force: true });
    }
  });

  it("a later real completion stamps completedAt while keeping the dismissal history", () => {
    const workspaceRoot = mkdtempSync(path.join(os.tmpdir(), "omega-dismiss-"));
    try {
      persistOnboardingDismissal({ workspaceRoot, now: () => new Date("2026-07-04T10:00:00Z") });
      persistOnboardingProviderChoice({ workspaceRoot, backend: "anthropic", model: "claude-opus-4-8", configured: true });
      const raw = readJsonFileSafely(projectChatConfigPath(workspaceRoot)) as { setup?: Record<string, unknown> };
      expect(typeof raw.setup?.completedAt).toBe("string");
      expect(raw.setup?.dismissedAt).toBe("2026-07-04T10:00:00.000Z");
    } finally {
      rmSync(workspaceRoot, { recursive: true, force: true });
    }
  });
});

describe("resolveTuiWorkspaceRoot (--workspace honored, matching line-mode)", () => {
  it("uses the --workspace CLI arg when io.workspace is absent", () => {
    expect(resolveTuiWorkspaceRoot(["--tui", "--workspace", "/tmp/proj-a"])).toBe("/tmp/proj-a");
  });

  it("prefers an explicit io.workspace over the arg", () => {
    expect(resolveTuiWorkspaceRoot(["--workspace", "/tmp/proj-a"], "/tmp/proj-b")).toBe("/tmp/proj-b");
  });

  it("falls back to process.cwd() when neither is given", () => {
    expect(resolveTuiWorkspaceRoot(["--tui"])).toBe(process.cwd());
  });
});

describe("managed TUI transport selection", () => {
  it("does not accept daemon or broad API-key environment fallbacks and preserves explicit local fallback", () => {
    const env = {
      OMEGA_DAEMON_URL: "http://127.0.0.1:8787/",
      OMEGA_DAEMON_API_KEY: "daemon-secret",
      OMEGA_MANAGED_API_KEY: "managed-static-secret",
      OMEGA_API_KEY: "broad-secret",
      OMEGA_SERVER_API_KEY: "server-secret"
    } as NodeJS.ProcessEnv;

    expect(resolveManagedTuiDaemon([], env)).toEqual({ baseUrl: "http://127.0.0.1:8787" });
    expect(resolveManagedTuiDaemon(["--local"], env)).toBeUndefined();
    expect(resolveManagedTuiDaemon(["--in-process"], env)).toBeUndefined();
    expect(resolveManagedTuiDaemon([], {})).toBeUndefined();
  });

  it("accepts only exact HTTPS origins outside explicit loopback development", () => {
    expect(normalizeManagedTuiDaemonUrl("https://Daemon.Example.test:443/")).toBe("https://daemon.example.test");
    expect(normalizeManagedTuiDaemonUrl("http://127.42.0.9:8787/")).toBe("http://127.42.0.9:8787");
    expect(normalizeManagedTuiDaemonUrl("http://[::1]:8787")).toBe("http://[::1]:8787");
    expect(normalizeManagedTuiDaemonUrl("http://localhost:8787")).toBe("http://localhost:8787");
    expect(isManagedTuiLoopbackHostname("127.0.0.1")).toBe(true);
    expect(isManagedTuiLoopbackHostname("localhost.evil.test")).toBe(false);

    for (const value of [
      "http://daemon.example.test",
      "https://daemon.example.test/workspace",
      "https://daemon.example.test//",
      "https://daemon.example.test?tenant=one",
      "https://daemon.example.test/#fragment",
      "https://user:secret@daemon.example.test",
      "ftp://daemon.example.test",
      "https://daemon.example.test\\path"
    ]) {
      expect(normalizeManagedTuiDaemonUrl(value)).toBeUndefined();
    }
  });

  it("fails closed to managed-unavailable for an explicit invalid daemon URL unless local is requested", () => {
    const env = { OMEGA_DAEMON_URL: "http://daemon.example.test" } as NodeJS.ProcessEnv;
    expect(hasManagedTuiDaemonConfiguration([], env)).toBe(true);
    expect(resolveManagedTuiDaemon([], env)).toBeUndefined();
    expect(hasManagedTuiDaemonConfiguration(["--local"], env)).toBe(false);
    expect(resolveManagedTuiDaemon(["--local"], env)).toBeUndefined();
    expect(hasManagedTuiDaemonConfiguration([], { OMEGA_DAEMON_URL: "" })).toBe(false);
  });

  it("checks the daemon health endpoint before selecting managed transport", async () => {
    const config = { baseUrl: "http://127.0.0.1:8787" };
    const available = await isManagedTuiDaemonAvailable(config, async (url) => {
      expect(String(url)).toBe("http://127.0.0.1:8787/healthz");
      return new Response("ok", { status: 200 });
    });
    const unavailable = await isManagedTuiDaemonAvailable(config, async () => {
      throw new Error("network unavailable");
    });

    expect(available).toBe(true);
    expect(unavailable).toBe(false);
  });

  it("constructs the typed client only with an explicit bearer and a healthy endpoint", async () => {
    const config = { baseUrl: "http://127.0.0.1:8787" };
    const client = {} as ManagedTuiClient;
    const fetchImpl = vi.fn(async (url: string | URL | Request) => {
      expect(String(url)).toBe("http://127.0.0.1:8787/healthz");
      return new Response("ok", { status: 200 });
    });
    const createClient = vi.fn(async (
      selectedConfig: { readonly baseUrl: string },
      bearer: string
    ): Promise<ManagedTuiClient> => {
      expect(selectedConfig).toEqual(config);
      expect(bearer).toBe("managed-secret");
      return client;
    });

    await expect(
      createManagedTuiClientForHealthyEndpoint(config, "managed-secret", { fetchImpl, createClient })
    ).resolves.toBe(client);
    expect(fetchImpl).toHaveBeenCalledOnce();
    expect(createClient).toHaveBeenCalledOnce();
  });

  it("does not probe or construct without a bearer, and does not construct for an unhealthy endpoint", async () => {
    const config = { baseUrl: "http://127.0.0.1:8787" };
    const fetchImpl = vi.fn(async () => new Response("unavailable", { status: 503 }));
    const createClient = vi.fn(async (): Promise<ManagedTuiClient> => ({} as ManagedTuiClient));

    await expect(
      createManagedTuiClientForHealthyEndpoint(config, undefined, { fetchImpl, createClient })
    ).resolves.toBeUndefined();
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(createClient).not.toHaveBeenCalled();

    await expect(
      createManagedTuiClientForHealthyEndpoint(config, "managed-secret", { fetchImpl, createClient })
    ).resolves.toBeUndefined();
    expect(fetchImpl).toHaveBeenCalledOnce();
    expect(createClient).not.toHaveBeenCalled();
  });
});

describe("TUI terminal lifecycle cleanup", () => {
  function lifecycleFixture(options: {
    readonly shutdown?: () => Promise<void>;
    readonly shutdownTimeoutMs?: number;
    readonly output?: { readonly fd?: number; write(value: string): unknown };
    readonly freezeRenderer?: () => void;
    readonly restoreInputModes?: boolean;
    readonly restoreKeyboardEnhance?: () => boolean;
  } = {}) {
    const listeners = new Map<string, () => void>();
    const removed: string[] = [];
    const writes: string[] = [];
    const exits: number[] = [];
    let stops = 0;
    let shutdowns = 0;
    let rawModeCalls = 0;
    let pauses = 0;
    const cleanup = installTuiLifecycleCleanup({
      controller: {
        stop: () => { stops += 1; },
        shutdown: async () => {
          shutdowns += 1;
          await options.shutdown?.();
          return { ok: true };
        }
      },
      output: options.output ?? { write: (value: string) => { writes.push(value); } },
      input: {
        setRawMode: (value) => { expect(value).toBe(false); rawModeCalls += 1; },
        pause: () => { pauses += 1; }
      },
      alternateScreen: true,
      process: {
        once: (signal, listener) => { listeners.set(signal, listener); },
        removeListener: (signal) => { removed.push(signal); }
      },
      terminate: (code) => { exits.push(code); },
      ...(options.freezeRenderer !== undefined ? { freezeRenderer: options.freezeRenderer } : {}),
      ...(options.shutdownTimeoutMs !== undefined ? { shutdownTimeoutMs: options.shutdownTimeoutMs } : {}),
      ...(options.restoreInputModes !== undefined ? { restoreInputModes: options.restoreInputModes } : {}),
      ...(options.restoreKeyboardEnhance !== undefined ? { restoreKeyboardEnhance: options.restoreKeyboardEnhance } : {})
    });
    return {
      cleanup,
      listeners,
      removed,
      writes,
      exits,
      counts: () => ({ stops, shutdowns, rawModeCalls, pauses })
    };
  }

  // GATE-CT-007 / TM-DRIVE-SH — the alternate-screen restore was intermittently written and then
  // thrown away. The live TUI runs stdout NON-BLOCKING so a PTY flood cannot stall stdin and timers;
  // on a non-blocking fd a write that does not fit is queued behind whatever Ink could not flush,
  // and the `process.exit` ending a signal path discards the queue. Measured with the shipped
  // signal probe: 3 of 8 SIGTERM/SIGHUP runs left the terminal in the alternate screen. The restore
  // now goes straight to the file descriptor, ahead of anything queued in userspace: 48 of 48.
  it("writes the alternate-screen restore to the file descriptor, not the queued stream", () => {
    // A REAL descriptor, so this exercises the same `writeSync` the signal path takes. The stream's
    // own `write` must stay unused: that is the queue the restore used to be lost in.
    const target = path.join(mkdtempSync(path.join(os.tmpdir(), "omega-tui-restore-")), "fd.out");
    const fd = openSync(target, "w");
    const writes: string[] = [];
    try {
      const fixture = lifecycleFixture({ output: { fd, write: (value: string) => { writes.push(value); } } });
      fixture.cleanup.cleanup();
    } finally {
      closeSync(fd);
    }

    expect(readFileSync(target, "utf8")).toBe("\u001B[?1049l");
    expect(writes).toEqual([]);
  });

  it("falls back to the stream when the output has no file descriptor", () => {
    const fixture = lifecycleFixture();
    fixture.cleanup.cleanup();
    expect(fixture.writes).toEqual(["\u001B[?1049l"]);
  });

  it("restores alternate screen and input mode exactly once on normal cleanup", async () => {
    const fixture = lifecycleFixture();
    fixture.cleanup.cleanup();
    fixture.cleanup.cleanup();
    await fixture.cleanup.shutdown();
    fixture.cleanup.dispose();

    expect(fixture.counts()).toEqual({ stops: 1, shutdowns: 1, rawModeCalls: 1, pauses: 1 });
    expect(fixture.writes).toEqual(["\x1b[?1049l"]);
    expect(fixture.removed.sort()).toEqual(["SIGHUP", "SIGTERM", "disconnect", "exit"].sort());
  });

  // Mouse reporting (pager/pickers), enhanced keyboard modes (Kitty CSI-u + xterm modifyOtherKeys),
  // and bracketed paste (the whole session) were disabled only in React effect cleanups, which never
  // run on SIGTERM/SIGHUP or a crash — the shell was left printing `[<65;10;5M`, raw CSI-u codes,
  // and `[200~` around every paste.
  it("restores mouse reporting, enhanced keyboard modes, and bracketed paste together with the alternate screen", () => {
    const fixture = lifecycleFixture({ restoreInputModes: true });
    fixture.listeners.get("SIGTERM")!();
    const written = fixture.writes.join("");
    expect(written).toContain("\x1b[?1000l");
    expect(written).toContain("\x1b[?1006l");
    expect(written).toContain("\x1b[<u");
    expect(written).toContain("\x1b[>4;0m");
    expect(written.indexOf("\x1b[<u")).toBeLessThan(written.indexOf("\x1b[>4;0m"));
    expect(written).toContain("\x1b[?2004l");
    expect(written).toContain("\x1b[?1049l");
    expect(TUI_INPUT_MODES_RESTORE).toContain("\x1b[<u\x1b[>4;0m");
  });

  it("writes enhanced keyboard restore directly to the file descriptor on signal/exit cleanup", () => {
    const target = path.join(mkdtempSync(path.join(os.tmpdir(), "omega-tui-kbd-restore-")), "fd.out");
    const fd = openSync(target, "w");
    const writes: string[] = [];
    try {
      const fixture = lifecycleFixture({
        output: { fd, write: (value: string) => { writes.push(value); } },
        restoreInputModes: true,
      });
      fixture.listeners.get("SIGTERM")!();
    } finally {
      closeSync(fd);
    }
    const fdOutput = readFileSync(target, "utf8");
    expect(fdOutput).toContain("\x1b[<u");
    expect(fdOutput).toContain("\x1b[>4;0m");
    expect(fdOutput).toContain("\x1b[?2004l");
    expect(fdOutput).toContain("\x1b[?1049l");
    expect(writes).toEqual([]);
  });

  it("an uncaught crash (process 'exit') still restores the terminal exactly once", () => {
    const fixture = lifecycleFixture({ restoreInputModes: true });
    fixture.listeners.get("exit")!();
    fixture.listeners.get("exit")!();
    expect(fixture.counts().rawModeCalls).toBe(1);
    expect(fixture.writes.join("")).toContain("\x1b[<u");
    expect(fixture.writes.join("")).toContain("\x1b[>4;0m");
    expect(fixture.writes.join("")).toContain("\x1b[?2004l");
    expect(fixture.writes.join("")).toContain("\x1b[?1049l");
  });

  it("balances Kitty keyboard stack pop (at most one CSI < u across unmount, $EDITOR, pre-mount, and crash)", () => {
    const countPop = (text: string): number => text.split("\x1b[<u").length - 1;
    // 1) Normal exit: freezeRenderer unmounts App (which calls disableKeyboardEnhance) -> cleanup() must NOT pop a second time.
    const normalWrites: string[] = [];
    const normalOut = { write: (value: string) => { normalWrites.push(value); } };
    expect(enableKeyboardEnhance(normalOut)).toBe(true);
    const normal = lifecycleFixture({
      output: normalOut,
      freezeRenderer: () => { disableKeyboardEnhance(normalOut); },
      restoreInputModes: true,
      restoreKeyboardEnhance: consumeKeyboardEnhanceRestore,
    });
    normal.cleanup.cleanup();
    const normalAll = normalWrites.join("");
    expect(countPop(normalAll)).toBe(1);
    expect(normalAll).toContain("\x1b[?2004l");
    expect(isKeyboardEnhanceActive()).toBe(false);

    // 2) Signal/crash where freezeRenderer throws before unmount: cleanup() STILL pops exactly once.
    const crashWrites: string[] = [];
    const crashOut = { write: (value: string) => { crashWrites.push(value); } };
    expect(enableKeyboardEnhance(crashOut)).toBe(true);
    const crash = lifecycleFixture({
      output: crashOut,
      freezeRenderer: () => { throw new Error("renderer wedged"); },
      restoreInputModes: true,
      restoreKeyboardEnhance: consumeKeyboardEnhanceRestore,
    });
    crash.listeners.get("SIGTERM")!();
    expect(countPop(crashWrites.join(""))).toBe(1);
    expect(isKeyboardEnhanceActive()).toBe(false);

    // 3) Signal before ChatApp mounts (0 pushes) or while $EDITOR already popped: cleanup() emits 0 extra pops.
    const preMountWrites: string[] = [];
    const preMount = lifecycleFixture({
      output: { write: (value: string) => { preMountWrites.push(value); } },
      restoreInputModes: true,
      restoreKeyboardEnhance: consumeKeyboardEnhanceRestore,
    });
    preMount.listeners.get("SIGTERM")!();
    expect(countPop(preMountWrites.join(""))).toBe(0);
    expect(preMountWrites.join("")).toContain("\x1b[?2004l");
  });

  it.each([
    ["SIGTERM", 143],
    ["SIGHUP", 129],
    ["disconnect", 1]
  ] as const)("cleans terminal state before %s termination", async (signal, code) => {
    const fixture = lifecycleFixture();
    fixture.listeners.get(signal)!();
    fixture.listeners.get(signal)!();

    // Terminal state is restored synchronously; termination follows the resolved teardown promise.
    expect(fixture.exits).toEqual([]);
    expect(fixture.counts()).toEqual({ stops: 1, shutdowns: 1, rawModeCalls: 1, pauses: 1 });
    expect(fixture.writes).toEqual(["\x1b[?1049l"]);
    await vi.waitFor(() => expect(fixture.exits).toEqual([code]));
  });

  it("waits for feasible teardown after terminal restoration, then terminates", async () => {
    let releaseShutdown: () => void = () => {};
    const fixture = lifecycleFixture({
      shutdown: () => new Promise<void>((resolve) => { releaseShutdown = resolve; })
    });

    fixture.listeners.get("SIGTERM")!();
    expect(fixture.writes).toEqual(["\x1b[?1049l"]);
    expect(fixture.exits).toEqual([]);

    releaseShutdown();
    await vi.waitFor(() => expect(fixture.exits).toEqual([143]));
  });

  it("bounds a non-settling signal teardown instead of leaving the terminal process alive", async () => {
    const fixture = lifecycleFixture({
      shutdown: () => new Promise<void>(() => {}),
      shutdownTimeoutMs: 0
    });

    fixture.listeners.get("SIGHUP")!();
    expect(fixture.writes).toEqual(["\x1b[?1049l"]);
    await vi.waitFor(() => expect(fixture.exits).toEqual([129]));
  });

  it("/exit reuses the bounded teardown then terminates 0 (busy-turn sockets must not pin the process)", async () => {
    const fixture = lifecycleFixture({
      shutdown: () => new Promise<void>(() => {}),
      shutdownTimeoutMs: 0
    });
    fixture.cleanup.exitProcess(0);
    expect(fixture.writes).toEqual(["\x1b[?1049l"]);
    await vi.waitFor(() => expect(fixture.exits).toEqual([0]));
  });

  it("setTuiStdoutNonBlocking is a no-throw best-effort (missing handle returns false)", () => {
    expect(setTuiStdoutNonBlocking({})).toBe(false);
    expect(setTuiStdoutNonBlocking({ _handle: {} })).toBe(false);
    let blocking: boolean | undefined;
    expect(setTuiStdoutNonBlocking({
      _handle: { setBlocking: (value: boolean) => { blocking = value; } }
    })).toBe(true);
    expect(blocking).toBe(false);
  });
});

describe("installTuiUnhandledRejectionHandler (audit: no Node default crash on a floating rejection)", () => {
  it("logs a legible redacted line instead of crashing, and disposes cleanly", () => {
    const listeners = new Map<string, (reason: unknown) => void>();
    const written: string[] = [];
    const fakeProcess = {
      on: (event: string, listener: (reason: unknown) => void) => { listeners.set(event, listener); },
      removeListener: (event: string) => { listeners.delete(event); }
    };
    const dispose = installTuiUnhandledRejectionHandler(fakeProcess, (line) => { written.push(line); });

    expect(listeners.has("unhandledRejection")).toBe(true);
    listeners.get("unhandledRejection")?.(new Error("palette import failed: Bearer sk-ant-rejection-secret"));
    expect(written).toHaveLength(1);
    expect(written[0]).toContain("internal error");
    expect(written[0]).toContain("palette import failed");
    expect(written[0]).toContain("[TUI-CRASH-001]");
    expect(written[0]).not.toContain("sk-ant-rejection-secret");

    dispose();
    expect(listeners.has("unhandledRejection")).toBe(false);
  });
});
