import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  FilePermissionStore,
  PermissionController,
  SANDBOX_SHELL_READS_UNCONFINED_WARNING,
  SANDBOX_SHELL_WRITES_UNCONFINED_WARNING,
  type PermissionRequestRecord,
  type SandboxConfinementReport
} from "@omega/core";
import { describe, expect, it } from "vitest";
import { ChatSlashRegistry } from "../chat-slash-registry.js";
import {
  createDefaultChatOperatorState,
  operatorSnapshot
} from "./operator-state.js";
import { createConfigSafetySlashCommands } from "./config-surface.js";
import { CHAT_HOME_SECRET_DIRS } from "./sandbox-policy.js";
import type {
  ChatConfigStatusInput,
  ChatPermissionsStatusInput
} from "./status-formatters.js";
import type { ChatWorkflowTurnReceipt } from "./workflow-turn-receipt.js";

// Pending requests expire after requestTtlMs (seven days by default), so fixtures are dated relative to the run, never fixed.
const REQUESTED_AT = new Date(Date.now() - 60_000).toISOString();
const CALLER_REQUESTED_AT = new Date(Date.now() - 120_000).toISOString();

function capture(): { readonly stdout: { write(value: string): boolean }; readonly text: () => string } {
  const buffer: string[] = [];
  return {
    stdout: {
      write(value: string): boolean {
        buffer.push(value);
        return true;
      }
    },
    text: () => buffer.join("")
  };
}

interface PendingTurnProbeContext {
  pendingTurnInput: string | undefined;
}

function configSafetySurface<Ctx = void>(
  workspaceRoot: string,
  options: { readonly json?: boolean; readonly workflowReceipt?: ChatWorkflowTurnReceipt } = {}
) {
  const out = capture();
  const state = createDefaultChatOperatorState();
  const buildConfigStatus = (): ChatConfigStatusInput => ({
    json: options.json ?? false,
    model: "fixture-model",
    providerId: "fixture-provider",
    backend: "echo",
    workspaceRoot,
    projectId: "fixture-project",
    rich: false,
    maxRetries: 0,
    learningEnabled: false,
    preactionDeny: true,
    operator: operatorSnapshot(state),
    config: {},
    mcpServerCount: 0,
    mcpToolCount: 0
  });
  const buildPermissionsStatus = (): ChatPermissionsStatusInput => ({
    json: options.json ?? false,
    workspaceRoot,
    preactionDeny: true,
    deniedCommands: ["rm", "shutdown"],
    forbiddenPaths: [".env", ".ssh"],
    tools: [],
    mcpToolNames: new Set(),
    operator: operatorSnapshot(state)
  });
  const registry = new ChatSlashRegistry<Ctx>().registerAll(createConfigSafetySlashCommands<Ctx>({
    io: { stdout: out.stdout },
    json: options.json ?? false,
    buildConfigStatus,
    buildPermissionsStatus,
    operatorState: state,
    rich: false,
    ...(options.workflowReceipt !== undefined ? { getLastWorkflowReceipt: () => options.workflowReceipt } : {})
  }));
  return { out, registry, state };
}

function parseJsonLine(text: string): Record<string, unknown> {
  const line = text.split("\n").find((item) => item.startsWith("{"));
  expect(line, "a JSON line was emitted").toBeDefined();
  return JSON.parse(line!) as Record<string, unknown>;
}

describe("config and permissions chat surface", () => {
  it("/debug-config echoes only the env vars chat reads: no OMEGA_CHAT_TOKEN_BUDGET, which nothing reads", async () => {
    const workspace = await mkdtemp(path.join(tmpdir(), "omega-chat-debug-config-env-"));
    try {
      const out = capture();
      const state = createDefaultChatOperatorState();
      const registry = new ChatSlashRegistry().registerAll(createConfigSafetySlashCommands({
        io: { stdout: out.stdout, env: { OMEGA_HOME: path.join(workspace, "home"), OMEGA_CHAT_COST_BUDGET_USD: "2", OMEGA_CHAT_TOKEN_BUDGET: "1000" } },
        json: true,
        buildConfigStatus: (): ChatConfigStatusInput => ({
          json: true, model: "fixture-model", providerId: "fixture-provider", backend: "echo", workspaceRoot: workspace,
          projectId: "fixture-project", rich: false, maxRetries: 0, learningEnabled: false, preactionDeny: true,
          operator: operatorSnapshot(state), config: {}, mcpServerCount: 0, mcpToolCount: 0
        }),
        buildPermissionsStatus: (): ChatPermissionsStatusInput => ({
          json: true, workspaceRoot: workspace, preactionDeny: true, deniedCommands: [], forbiddenPaths: [], tools: [],
          mcpToolNames: new Set(), operator: operatorSnapshot(state)
        }),
        operatorState: state,
        rich: false
      }));
      await expect(registry.dispatch("/debug-config --json", undefined)).resolves.toBe(true);
      const env = (parseJsonLine(out.text()) as { debugConfig?: { env?: Record<string, string> } }).debugConfig?.env ?? {};
      expect(env.OMEGA_CHAT_COST_BUDGET_USD).toBe("2");
      expect(env).not.toHaveProperty("OMEGA_CHAT_TOKEN_BUDGET");
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });

  it("answers /config why without a model turn and includes provenance on /settings", async () => {
    const workspace = await mkdtemp(path.join(tmpdir(), "omega-chat-config-why-"));
    try {
      const surface = configSafetySurface(workspace);
      await expect(surface.registry.dispatch("/config", undefined)).resolves.toBe(true);
      expect(surface.out.text()).toContain("model/provider     : fixture-model / fixture-provider [source: default]");
      await expect(surface.registry.dispatch("/config why model", undefined)).resolves.toBe(true);
      expect(surface.out.text()).toContain("model = fixture-model ← Omega built-in default says fixture-model");
      await expect(surface.registry.dispatch("/settings why model --json", undefined)).resolves.toBe(true);
      const receipt = JSON.parse(surface.out.text().split("\n").find((line) => line.startsWith("{"))!) as {
        configWhy?: { winner?: string; safety?: { modelTurn?: boolean } }
      };
      expect(receipt.configWhy).toMatchObject({ winner: "default", safety: { modelTurn: false } });
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });

  it("applies /config key=value settings and exposes config help without a model turn", async () => {
    const workspace = await mkdtemp(path.join(tmpdir(), "omega-chat-config-set-"));
    try {
      const surface = configSafetySurface<PendingTurnProbeContext>(workspace);
      const context: PendingTurnProbeContext = { pendingTurnInput: undefined };

      await expect(surface.registry.dispatch("/config --help --json", context)).resolves.toBe(true);
      await expect(surface.registry.dispatch("/config theme=plain statusline=false thinking=false title=Focus --json", context)).resolves.toBe(true);
      await expect(surface.registry.dispatch("/settings verbose=true raw=true effort=high --json", context)).resolves.toBe(true);
      await expect(surface.registry.dispatch("/config unknown=value --json", context)).resolves.toBe(true);
      // OT-FIX-TUI-2: line mode has no vim editing, so vim= and keymap= are refused and change nothing.
      await expect(surface.registry.dispatch("/config theme=color keymap=vim --json", context)).resolves.toBe(true);

      const lines = surface.out.text()
        .split("\n")
        .filter((line) => line.startsWith("{"))
        .map((line) => JSON.parse(line) as Record<string, unknown>);

      expect(lines[0]).toEqual({
        configHelp: expect.objectContaining({
          protocol: "omega-chat-config-help/v0",
          command: "/config --help",
          settable: expect.arrayContaining(["theme", "statusline", "thinking", "effort"]),
          safety: expect.objectContaining({
            sessionLocal: true,
            modelTurn: false,
            commandExecution: false
          })
        })
      });
      expect(lines[1]).toEqual({
        configSet: expect.objectContaining({
          protocol: "omega-chat-config-set/v0",
          command: "/config theme=plain statusline=false thinking=false title=Focus --json",
          invokedAs: "/config",
          ok: true,
          applied: expect.objectContaining({
            theme: "plain",
            statusline: false,
            thinking: false,
            fastMode: true,
            effort: "low",
            title: "Focus"
          }),
          richRendering: false,
          safety: expect.objectContaining({ modelTurn: false, commandExecution: false })
        })
      });
      expect(lines[2]).toEqual({
        configSet: expect.objectContaining({
          protocol: "omega-chat-config-set/v0",
          invokedAs: "/settings",
          applied: expect.objectContaining({
            verboseMode: true,
            rawMode: true,
            effort: "high",
            fastMode: false
          }),
          safety: expect.objectContaining({ modelTurn: false })
        })
      });
      expect(lines[3]).toEqual({
        commandError: expect.objectContaining({
          protocol: "omega-chat-command-error/v0",
          input: "/config unknown=value --json",
          token: "/config",
          reason: "unknown-key",
          args: "unknown=value"
        })
      });
      expect(lines[4]).toEqual({
        commandError: expect.objectContaining({
          protocol: "omega-chat-command-error/v0",
          token: "/config",
          reason: "full-screen-terminal-only",
          changed: false
        })
      });
      expect((lines[0]!.configHelp as { settable: string[] }).settable).not.toContain("keymap");
      expect(surface.state.theme).toBe("plain");
      expect(surface.state.statusline).toBe(false);
      expect(surface.state.keymap).toBe("default");
      expect(surface.state.vimMode).toBe(false);
      expect(surface.state.verboseMode).toBe(true);
      expect(surface.state.rawMode).toBe(true);
      expect(surface.state.effort).toBe("high");
      expect(context.pendingTurnInput).toBeUndefined();
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });

  // GATE-RW-204 — `/config fast=off` shares the `/fast` posture transitions, so it owes the
  // displaced effort back too. Starts from `high`, not the default: from the default a restore and
  // a reset both print "medium" and the bug stays invisible.
  it("restores the effort fast mode displaced when /config fast=off turns it back off", async () => {
    const workspace = await mkdtemp(path.join(tmpdir(), "omega-chat-config-fast-"));
    try {
      const surface = configSafetySurface(workspace);
      await expect(surface.registry.dispatch("/config effort=high --json", undefined)).resolves.toBe(true);
      expect({ effort: surface.state.effort, fastMode: surface.state.fastMode }).toEqual({ effort: "high", fastMode: false });

      await expect(surface.registry.dispatch("/config fast=on --json", undefined)).resolves.toBe(true);
      expect({ effort: surface.state.effort, fastMode: surface.state.fastMode }).toEqual({ effort: "low", fastMode: true });

      await expect(surface.registry.dispatch("/config fast=off --json", undefined)).resolves.toBe(true);
      expect({ effort: surface.state.effort, fastMode: surface.state.fastMode }).toEqual({ effort: "high", fastMode: false });
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });

  // f0009 — `/config style=…` is the output style, a setting of its own; it used to overwrite the
  // personality exactly as `/output-style` did.
  it("sets the output style without touching the personality", async () => {
    const workspace = await mkdtemp(path.join(tmpdir(), "omega-chat-config-style-"));
    try {
      const surface = configSafetySurface(workspace);
      await expect(surface.registry.dispatch("/config personality=terse --json", undefined)).resolves.toBe(true);
      await expect(surface.registry.dispatch("/config style=bullets --json", undefined)).resolves.toBe(true);
      expect({ personality: surface.state.personality, outputStyle: surface.state.outputStyle }).toEqual({ personality: "terse", outputStyle: "bullets" });
      await expect(surface.registry.dispatch("/config output-style=default --json", undefined)).resolves.toBe(true);
      expect({ personality: surface.state.personality, outputStyle: surface.state.outputStyle }).toEqual({ personality: "terse", outputStyle: "default" });
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });

  it("exposes native sandbox status without mutating sandbox policy", async () => {
    const workspace = await mkdtemp(path.join(tmpdir(), "omega-chat-sandbox-"));
    try {
      const surface = configSafetySurface(workspace);
      surface.state.approvedCommandPrefixes.push("git status");
      surface.state.extraReadDirs.push(path.join(workspace, "docs"));

      await expect(surface.registry.dispatch("/sandbox status --json", undefined)).resolves.toBe(true);
      await expect(surface.registry.dispatch("/sandbox off --json", undefined)).resolves.toBe(true);
      await expect(surface.registry.dispatch("/sandbox unsafe --json", undefined)).resolves.toBe(true);

      const lines = surface.out.text()
        .split("\n")
        .filter((line) => line.startsWith("{"))
        .map((line) => JSON.parse(line) as Record<string, unknown>);

      expect(lines[0]).toEqual({
        sandbox: expect.objectContaining({
          protocol: "omega-chat-sandbox-status/v0",
          command: "/sandbox --json",
          sourceCommand: "/sandbox status --json",
          status: "enabled",
          workspaceRoot: workspace,
          writableRoots: [workspace],
          readRoots: [workspace, path.join(workspace, "docs")],
          extraReadDirs: [path.join(workspace, "docs")],
          deniedCommands: ["rm", "shutdown"],
          forbiddenPaths: [".env", ".ssh"],
          approvalGate: expect.objectContaining({
            enabled: true,
            preactionDeny: true,
            sessionApprovals: ["git status"]
          }),
          commands: expect.objectContaining({
            status: "/sandbox --json",
            permissions: "/permissions --json",
            addReadDir: "/sandbox-add-read-dir <path>"
          }),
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
        })
      });
      expect(lines[1]).toEqual({
        sandbox: expect.objectContaining({
          protocol: "omega-chat-sandbox-status/v0",
          sourceCommand: "/sandbox off --json",
          status: "enabled",
          requestedMode: "off",
          request: {
            kind: "mode",
            requested: "off",
            applied: false,
            reason: "A running governed chat cannot weaken or disable its sandbox from inside chat."
          }
        })
      });
      expect(lines[2]).toEqual({
        commandError: expect.objectContaining({
          protocol: "omega-chat-command-error/v0",
          input: "/sandbox unsafe --json",
          token: "/sandbox",
          reason: "unexpected-arguments",
          valid: ["--json", "status --json", "on --json", "off --json"]
        })
      });
      expect(surface.state.extraReadDirs).toEqual([path.join(workspace, "docs")]);
      expect(surface.state.approvedCommandPrefixes).toEqual(["git status"]);
      expect(surface.out.text()).not.toContain("omega-chat-external-platform/v0");
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });

  it("states what shell execution actually honours instead of implying the file-tool roots cover it", async () => {
    const workspace = await mkdtemp(path.join(tmpdir(), "omega-chat-sandbox-enforcement-"));
    try {
      const surface = configSafetySurface(workspace);
      await expect(surface.registry.dispatch("/sandbox --json", undefined)).resolves.toBe(true);

      const receipt = (JSON.parse(
        surface.out.text().split("\n").filter((line) => line.startsWith("{"))[0]!
      ) as { sandbox: Record<string, unknown> }).sandbox;

      // The historical fields are the FILE-TOOL claim and stay exactly as they were.
      expect(receipt.writableRoots).toEqual([workspace]);
      expect(receipt.claimScope).toBe("file-tools");

      const enforcement = receipt.enforcement as SandboxConfinementReport;
      expect(enforcement.protocol).toBe("omega-sandbox-confinement/v1");
      expect(enforcement.fileTools.pathConfinement).toBe("enforced");
      // The gap the receipt used to hide: shell reads are never confined, in every configuration.
      expect(enforcement.shell.readConfinement).toBe("unenforced");
      expect(enforcement.shell.warnings).toContain(SANDBOX_SHELL_READS_UNCONFINED_WARNING);
      expect(["enforced", "unenforced"]).toContain(enforcement.shell.writeConfinement);
      if (enforcement.shell.writeConfinement === "unenforced") {
        expect(enforcement.shell.warnings).toContain(SANDBOX_SHELL_WRITES_UNCONFINED_WARNING);
        // No mechanism: the protected paths and denylist are only the text guard's, and it says so.
        expect(enforcement.shell.policyEnforcement).toBe("text-guard-only");
        expect(enforcement.shell.kernelRules).toBeUndefined();
      } else {
        expect(enforcement.shell.writableRoots).toContain(await realpath(workspace));
        // The kernel rules are derived from chat's own policy — the ones every shell command runs under.
        expect(enforcement.shell.policyEnforcement).toBe("kernel-and-text-guard");
        const rules = enforcement.shell.kernelRules!;
        expect(rules.secretPaths).toContain(path.join(await realpath(workspace), ".ssh"));
        // .env and secrets/ are toolchain config: never written; readable by programs the toolchain starts.
        expect(rules.toolchainConfigPaths).toContain(path.join(await realpath(workspace), ".env"));
        expect(rules.toolchainConfigPaths).toContain(path.join(await realpath(workspace), "secrets"));
        expect(rules.secretPaths).not.toContain(path.join(await realpath(workspace), ".env"));
        expect(rules.statePaths).toContain(path.join(await realpath(workspace), ".git"));
        expect(rules.statePaths).toContain(path.join(await realpath(workspace), ".omega"));
        expect(rules.execDeniedPrograms).toEqual(["mkfs", "reboot", "shutdown", "sudo"]);
        expect(rules.textGuardOnlyPrograms.map((entry) => entry.program)).toEqual(["rm", "dd"]);
      }
      // rm: asked every time while the shell is kernel-confined, refused outright otherwise — and the
      // receipt says which, from the same confinement fact the sandbox enforces.
      const confinedDelete = receipt.confinedDelete as { programs: string[]; posture: string; detail: string };
      expect(confinedDelete.programs).toEqual(["rm"]);
      expect(confinedDelete.posture).toBe(enforcement.shell.writeConfinement === "enforced" ? "ask-every-time" : "refused");
      expect(confinedDelete.detail).toMatch(enforcement.shell.writeConfinement === "enforced" ? /^asked every time/u : /^refused outright/u);

      const text = configSafetySurface(workspace);
      await expect(text.registry.dispatch("/sandbox status", undefined)).resolves.toBe(true);
      expect(text.out.text()).toMatch(enforcement.shell.writeConfinement === "enforced"
        ? /↳ rm {13}: asked every time \(high risk; never auto-run/u
        : /↳ rm {13}: refused outright/u);
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });

  it("lists an OMEGA_SHELL_KERNEL_READABLE entry that had no effect as ignored, with why", async () => {
    const workspace = await mkdtemp(path.join(tmpdir(), "omega-chat-sandbox-ignored-"));
    const previous = process.env.OMEGA_SHELL_KERNEL_READABLE;
    process.env.OMEGA_SHELL_KERNEL_READABLE = ".env, creds .ssh";
    try {
      const surface = configSafetySurface(workspace);
      await expect(surface.registry.dispatch("/sandbox status", undefined)).resolves.toBe(true);
      const text = surface.out.text();
      if (/kernel: no write/.test(text)) {
        // .env is toolchain config (already readable), creds is not one of chat's protected paths: neither
        // applied, and the receipt says so. The secret entry .ssh did apply.
        expect(text).toContain("kernel: ignored  : .env (toolchain config, already readable), creds (not a protected path) — named in OMEGA_SHELL_KERNEL_READABLE; only a secret entry is downgraded");
        expect(text).toContain("kernel: read ok  : .ssh (operator-downgrade; writes still denied)");
      }
    } finally {
      if (previous === undefined) delete process.env.OMEGA_SHELL_KERNEL_READABLE;
      else process.env.OMEGA_SHELL_KERNEL_READABLE = previous;
      await rm(workspace, { recursive: true, force: true });
    }
  });

  it("prints the shell gap in the human-readable sandbox status, not only in JSON", async () => {
    const workspace = await mkdtemp(path.join(tmpdir(), "omega-chat-sandbox-text-"));
    try {
      const surface = configSafetySurface(workspace);
      await expect(surface.registry.dispatch("/sandbox status", undefined)).resolves.toBe(true);
      const text = surface.out.text();
      expect(text).toContain("file tools       : confined to");
      // A Linux host whose mount + PID namespaces are enforced hides the home credential stores from the shell and
      // says so; every other host prints the gap as NOT CONFINED (or the kernel rows where a kernel confines reads).
      const partial = text.includes("    shell            : PARTIALLY CONFINED");
      if (partial) {
        expect(text).toContain("shell            : PARTIALLY CONFINED — Linux mount + PID namespaces hide home credential stores; writes outside the workspace and network remain unconfined");
        expect(text).toContain(`shell reads      : home credential stores hidden (${CHAT_HOME_SECRET_DIRS.map((store) => `~/${store}`).join(", ")}); other user-readable files remain readable`);
        expect(text).toContain("shell writes     : NOT kernel-confined — a command can write anywhere this user can write");
        expect(text).toContain("protected paths  : Linux mount namespace hides home credential stores + text guard checks command lines");
        expect(text).not.toContain("shell            : NOT CONFINED");
        return;
      }
      expect(text).toContain("NOT CONFINED");
      // Which layer holds the protected paths is stated in words, whichever it is on this host.
      expect(text).toMatch(/kernel: no read  : \.ssh[^\n]*\(contents|protected paths  : text guard only/);
      if (!/kernel: no read/.test(text)) {
        // Where no kernel confines the shell, the text says exactly what is and is not confined.
        expect(text).toContain(`shell reads      : NOT kernel-confined — a command can read any file this user can read, the home credential stores (${CHAT_HOME_SECRET_DIRS.map((store) => `~/${store}`).join(", ")}) included`);
        expect(text).toContain("shell writes     : NOT kernel-confined — a command can write anywhere this user can write");
        expect(text).toContain("text guard       : still applies — it refuses a command line that names a protected path; a program that starts another program (git, make, npm scripts, python -c) can reach them");
      }
      if (/kernel: no read/.test(text)) {
        expect(text).toContain("kernel: no write : .env, .git, .omega, secrets — whatever program asks (reads allowed: git status/diff/log and dotenv loaders work)");
        // The toolchain-config row states the owner's contract, and the caveat rows what the text guard
        // cannot stop: it sees names only, and chat runs a low-rated unnamed tree read without asking.
        expect(text).toContain("↳ toolchain cfg  : .env, secrets — the model cannot name them (text guard); programs the toolchain starts can read them; nothing can write them");
        expect(text).toContain("↳ caveat         : the text guard sees names only — a command that reads the tree without naming them (grep -r ., rg -uu, find -exec, tar, cp -R, a script or test the model wrote) reads .env, secrets and can print them");
        expect(text).toContain("↳ unprompted     : chat runs such a line without asking when it rates low; an inline interpreter you approve (python3 -c, node -e) is one more way");
        expect(text).not.toContain("every other harness");
        expect(text).not.toContain("kernel: ignored"); // nothing named in OMEGA_SHELL_KERNEL_READABLE
        expect(text).toMatch(/kernel: no move  : the workspace root.* — renaming or deleting it would carry the protected paths out/);
        expect(text).toContain("kernel: no exec  : mkfs*, reboot, shutdown, sudo");
        expect(text).toMatch(/text guard only  : rm — builds and package scripts run it/);
      }
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });

  it("/permissions says which layer holds the protected paths — the kernel, or the text guard alone", async () => {
    for (const mode of ["auto", "off"] as const) {
      const previous = process.env["OMEGA_SHELL_CONFINEMENT"];
      process.env["OMEGA_SHELL_CONFINEMENT"] = mode;
      const workspace = await mkdtemp(path.join(tmpdir(), "omega-chat-permissions-layer-"));
      try {
        const surface = configSafetySurface(workspace);
        await expect(surface.registry.dispatch("/permissions", undefined)).resolves.toBe(true);
        const text = surface.out.text();
        const kernel = process.platform === "darwin" && mode === "auto";
        expect(text, mode).toMatch(kernel
          ? /kernel-enforced \(no read or write: \.ssh[^;]*; no write: \.env, \.git, \.omega, secrets;.*no exec: mkfs\*, reboot, shutdown, sudo/
          : /protected paths are checked by the text guard only/);
      } finally {
        if (previous === undefined) delete process.env["OMEGA_SHELL_CONFINEMENT"];
        else process.env["OMEGA_SHELL_CONFINEMENT"] = previous;
        await rm(workspace, { recursive: true, force: true });
      }
    }
  });

  it("threads latest workflow cockpit evidence through safety status receipts", async () => {
    const workspace = await mkdtemp(path.join(tmpdir(), "omega-chat-safety-workflow-"));
    try {
      const receipt = safetyWorkflowReceipt();
      const surface = configSafetySurface<PendingTurnProbeContext>(workspace, { workflowReceipt: receipt });
      const context: PendingTurnProbeContext = { pendingTurnInput: undefined };

      await expect(surface.registry.dispatch("/config --json", context)).resolves.toBe(true);
      await expect(surface.registry.dispatch("/permissions --json", context)).resolves.toBe(true);
      await expect(surface.registry.dispatch("/allowed-tools queue --json", context)).resolves.toBe(true);
      await expect(surface.registry.dispatch("/sandbox --json", context)).resolves.toBe(true);

      const lines = surface.out.text()
        .split("\n")
        .filter((line) => line.startsWith("{"))
        .map((line) => JSON.parse(line) as Record<string, unknown>);
      const expectedWorkflow = {
        summary: "needs setup: next action Inspect /sandbox --json before changing safety posture.",
        blocker: "needs setup: next action Inspect /sandbox --json before changing safety posture.",
        inspect: "/route last --json",
        control: "/route elastic|auto|direct|organism|society",
        last: { available: true }
      };

      expect(lines[0]).toMatchObject({ config: { workflow: expectedWorkflow } });
      expect(lines[1]).toMatchObject({ permissions: { workflow: expectedWorkflow } });
      expect(lines[2]).toMatchObject({ permissionsQueue: { workflow: expectedWorkflow } });
      expect(lines[3]).toMatchObject({ sandbox: { workflow: expectedWorkflow } });
      expect(context.pendingTurnInput).toBeUndefined();

      const humanSurface = configSafetySurface(workspace, { workflowReceipt: receipt });
      await expect(humanSurface.registry.dispatch("/sandbox", undefined)).resolves.toBe(true);
      expect(humanSurface.out.text()).toContain("workflow         : needs setup: next action Inspect /sandbox --json before changing safety posture.");
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });

  it("/permissions queue shows the calls folded into a pending request, which an approval would also grant", async () => {
    const workspace = await mkdtemp(path.join(tmpdir(), "omega-chat-permissions-callers-"));
    try {
      const store = new FilePermissionStore(path.join(workspace, ".omega", "tool-permissions.json"));
      const caller = { sessionId: "session_other", traceId: "trace_other", requestedAt: CALLER_REQUESTED_AT };
      await store.createRequest(permissionRequestRecord({
        id: "perm_folded",
        callers: [{ ...caller, runId: "run_b", callId: "call_b" }, { ...caller, runId: "run_c", callId: "call_c" }]
      }));
      await store.createRequest(permissionRequestRecord({ id: "perm_single", callId: "call_single" }));

      const human = configSafetySurface(workspace);
      await expect(human.registry.dispatch("/permissions queue", undefined)).resolves.toBe(true);
      const rows = human.out.text().split("\n").filter((line) => line.startsWith("    - perm_"));
      expect(rows.find((line) => line.includes("perm_folded"))).toMatch(/ callers=\+2$/);
      expect(rows.find((line) => line.includes("perm_single"))).not.toContain("callers=");

      const json = configSafetySurface(workspace);
      await expect(json.registry.dispatch("/permissions queue --json", undefined)).resolves.toBe(true);
      const parsed = parseJsonLine(json.out.text()) as { permissionsQueue: { permissions: Array<{ id: string; callers: unknown[] }> } };
      expect(parsed.permissionsQueue.permissions.find((row) => row.id === "perm_folded")?.callers).toHaveLength(2);
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });

  it("bridges /permissions queue and grants as read-only permission-store receipts", async () => {
    const workspace = await mkdtemp(path.join(tmpdir(), "omega-chat-permissions-"));
    try {
      const storePath = path.join(workspace, ".omega", "tool-permissions.json");
      const store = new FilePermissionStore(storePath);
      await store.createRequest(permissionRequestRecord({ id: "perm_pending", callId: "call_pending" }));
      await store.createRequest(permissionRequestRecord({ id: "perm_approved", callId: "call_approved" }));
      await new PermissionController(store).approve("perm_approved", {
        reviewerId: "operator",
        reason: "Approved for config surface test."
      });

      const surface = configSafetySurface(workspace);
      surface.state.approvedCommandPrefixes.push("git status");
      surface.state.extraReadDirs.push(path.join(workspace, "docs"));

      await expect(surface.registry.dispatch("/permissions queue --json", undefined)).resolves.toBe(true);
      const queueParsed = parseJsonLine(surface.out.text()) as {
        permissionsQueue: {
          protocol: string;
          sourceCommand: string;
          kind: string;
          path: string;
          status: string;
          count: number;
          permissions: Array<{ id: string; status: string; toolName: string; argumentKeys: string[] }>;
          commands: { queue: string; grants: string; watchOnce: string; approveExternalOnly: string; rejectExternalOnly: string };
          bridge: { protocol: string; command: string; sourceCommand: string; kind: string; permissionStore: string; topLevelCommand: string; topLevelCommandNotRun: boolean; mode: string; chatExecutes: string; approvalsOrRejections: boolean; watchLoopStarted: boolean; commandExecution: boolean };
          next: string[];
          session: { sessionApprovals: string[]; extraReadDirs: string[]; forbiddenPaths: string[] };
          safety: { writes: boolean; watchLoop: boolean; approvalsOrRejections: boolean; modelTurn: boolean; topLevelCommandNotRun: boolean };
        };
      };
      expect(queueParsed.permissionsQueue).toMatchObject({
        protocol: "omega-chat-permissions-readonly/v0",
        sourceCommand: "/permissions queue --json",
        kind: "queue",
        path: storePath,
        status: "pending",
        count: 1,
        permissions: [
          expect.objectContaining({
            id: "perm_pending",
            status: "pending",
            toolName: "terminal_exec",
            argumentKeys: ["command"]
          })
        ],
        session: {
          sessionApprovals: ["git status"],
          extraReadDirs: [path.join(workspace, "docs")],
          forbiddenPaths: [".env", ".ssh"]
        },
        safety: {
          writes: false,
          watchLoop: false,
          approvalsOrRejections: false,
          modelTurn: false,
          topLevelCommandNotRun: true
        }
      });
      expect(queueParsed.permissionsQueue.bridge).toEqual({
        protocol: "omega-chat-permissions-bridge/v0",
        command: "/permissions queue --json",
        sourceCommand: "/permissions queue --json",
        kind: "queue",
        permissionStore: storePath,
        topLevelCommand: queueParsed.permissionsQueue.commands.queue,
        topLevelCommandNotRun: true,
        mode: "read-only-permission-store-inspection",
        chatExecutes: "permission-store-read",
        approvalsOrRejections: false,
        watchLoopStarted: false,
        commandExecution: false
      });
      expect(queueParsed.permissionsQueue.next).toEqual([
        "/permissions grants --json",
        "/permissions --json",
        "/commands permissions --json"
      ]);
      expect(queueParsed.permissionsQueue.commands.queue).toContain("omega permissions list");
      expect(queueParsed.permissionsQueue.commands.queue).toContain("--status pending --json");
      expect(queueParsed.permissionsQueue.commands.grants).toContain("omega permissions grants");
      expect(queueParsed.permissionsQueue.commands.approveExternalOnly).toContain("omega permissions approve <permissionId>");
      expect(queueParsed.permissionsQueue.commands.rejectExternalOnly).toContain("omega permissions reject <permissionId>");
      expect(JSON.stringify(queueParsed)).not.toContain("echo omega");

      const grantsSurface = configSafetySurface(workspace);
      await expect(grantsSurface.registry.dispatch("/permissions grants --json", undefined)).resolves.toBe(true);
      const grantsParsed = parseJsonLine(grantsSurface.out.text()) as {
        permissionsGrants: {
          protocol: string;
          sourceCommand: string;
          kind: string;
          path: string;
          status: string;
          count: number;
          grants: Array<{ requestId: string; status: string; reviewerId: string }>;
          commands: { grants: string };
          bridge: { protocol: string; command: string; sourceCommand: string; kind: string; permissionStore: string; topLevelCommand: string; topLevelCommandNotRun: boolean; mode: string; chatExecutes: string; approvalsOrRejections: boolean; watchLoopStarted: boolean; commandExecution: boolean };
          next: string[];
          safety: { writes: boolean; liveNetwork: boolean; commandExecution: boolean; topLevelCommandNotRun: boolean };
        };
      };
      expect(grantsParsed.permissionsGrants).toMatchObject({
        protocol: "omega-chat-permissions-readonly/v0",
        sourceCommand: "/permissions grants --json",
        kind: "grants",
        path: storePath,
        status: "active",
        count: 1,
        grants: [
          expect.objectContaining({
            requestId: "perm_approved",
            status: "active",
            reviewerId: "operator"
          })
        ],
        safety: {
          writes: false,
          liveNetwork: false,
          commandExecution: false,
          topLevelCommandNotRun: true
        }
      });
      expect(grantsParsed.permissionsGrants.bridge).toEqual({
        protocol: "omega-chat-permissions-bridge/v0",
        command: "/permissions grants --json",
        sourceCommand: "/permissions grants --json",
        kind: "grants",
        permissionStore: storePath,
        topLevelCommand: grantsParsed.permissionsGrants.commands.grants,
        topLevelCommandNotRun: true,
        mode: "read-only-permission-store-inspection",
        chatExecutes: "permission-store-read",
        approvalsOrRejections: false,
        watchLoopStarted: false,
        commandExecution: false
      });
      expect(grantsParsed.permissionsGrants.next).toEqual([
        "/permissions queue --json",
        "/permissions --json",
        "/commands permissions --json"
      ]);
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });

  it("dispatches /allowed-tools as the /permissions alias without queuing a model turn", async () => {
    const workspace = await mkdtemp(path.join(tmpdir(), "omega-chat-allowed-tools-"));
    try {
      const storePath = path.join(workspace, ".omega", "tool-permissions.json");
      const store = new FilePermissionStore(storePath);
      await store.createRequest(permissionRequestRecord({ id: "perm_pending", callId: "call_pending" }));
      await store.createRequest(permissionRequestRecord({ id: "perm_approved", callId: "call_approved" }));
      await new PermissionController(store).approve("perm_approved", {
        reviewerId: "operator",
        reason: "Approved for allowed-tools alias test."
      });

      const surface = configSafetySurface<PendingTurnProbeContext>(workspace);
      const context: PendingTurnProbeContext = { pendingTurnInput: undefined };

      await expect(surface.registry.dispatch("/allowed-tools --json", context)).resolves.toBe(true);
      await expect(surface.registry.dispatch("/permissions --json", context)).resolves.toBe(true);
      await expect(surface.registry.dispatch("/allowed-tools status --json", context)).resolves.toBe(true);
      await expect(surface.registry.dispatch("/allowed-tools queue --json", context)).resolves.toBe(true);
      await expect(surface.registry.dispatch("/allowed-tools grants --json", context)).resolves.toBe(true);

      const lines = surface.out.text()
        .split("\n")
        .filter((line) => line.startsWith("{"))
        .map((line) => JSON.parse(line) as Record<string, unknown>);

      expect(lines[0]).toEqual(lines[1]);
      expect(lines[2]).toEqual(lines[1]);
      expect(lines[3]).toEqual({
        permissionsQueue: expect.objectContaining({
          protocol: "omega-chat-permissions-readonly/v0",
          sourceCommand: "/allowed-tools queue --json",
          kind: "queue",
          count: 1,
          safety: expect.objectContaining({
            modelTurn: false,
            topLevelCommandNotRun: true
          }),
          bridge: expect.objectContaining({
            command: "/permissions queue --json",
            sourceCommand: "/allowed-tools queue --json",
            topLevelCommandNotRun: true,
            commandExecution: false
          })
        })
      });
      expect(lines[4]).toEqual({
        permissionsGrants: expect.objectContaining({
          protocol: "omega-chat-permissions-readonly/v0",
          sourceCommand: "/allowed-tools grants --json",
          kind: "grants",
          count: 1,
          safety: expect.objectContaining({
            modelTurn: false,
            topLevelCommandNotRun: true
          }),
          bridge: expect.objectContaining({
            command: "/permissions grants --json",
            sourceCommand: "/allowed-tools grants --json",
            topLevelCommandNotRun: true,
            commandExecution: false
          })
        })
      });
      expect(context.pendingTurnInput).toBeUndefined();
      expect(surface.out.text()).not.toContain("omega-chat-slash-extension/v0");
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });

  it("keeps /permissions status and rejects unknown permission arguments", async () => {
    const workspace = await mkdtemp(path.join(tmpdir(), "omega-chat-permissions-"));
    try {
      const surface = configSafetySurface(workspace);
      await expect(surface.registry.dispatch("/permissions --json", undefined)).resolves.toBe(true);
      await expect(surface.registry.dispatch("/allowed-tools grants --json", undefined)).resolves.toBe(true);
      await expect(surface.registry.dispatch("/permissions now --json", undefined)).resolves.toBe(true);

      const lines = surface.out.text().split("\n").filter((line) => line.startsWith("{"));
      expect(JSON.parse(lines[0]!) as Record<string, unknown>).toMatchObject({
        permissions: {
          workspace,
          approval: {
            preactionDeny: true,
            mode: "default",
            fileEdits: "asks before every file edit",
            irreversibleDeletes: "always asks; denied without approval"
          }
        }
      });
      expect(JSON.parse(lines[1]!) as Record<string, unknown>).toMatchObject({
        permissionsGrants: {
          protocol: "omega-chat-permissions-readonly/v0",
          kind: "grants",
          status: "active"
        }
      });
      expect(JSON.parse(lines[2]!) as Record<string, unknown>).toEqual({
        commandError: expect.objectContaining({
          protocol: "omega-chat-command-error/v0",
          input: "/permissions now --json",
          token: "/permissions",
          reason: "unexpected-arguments",
          args: "now --json",
          valid: ["--json", "status --json", "queue --json", "grants --json"],
          examples: ["/permissions --json", "/permissions status --json", "/permissions queue --json", "/permissions grants --json"]
        })
      });
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });
});

function permissionRequestRecord(overrides: Partial<PermissionRequestRecord> = {}): PermissionRequestRecord {
  const id = overrides.id ?? "perm_config_surface";
  return {
    id,
    status: "pending",
    toolName: "terminal_exec",
    callId: "call_config_surface",
    runId: "run_config_surface",
    traceId: "trace_config_surface",
    agentId: "agent_config_surface",
    sessionId: "session_config_surface",
    reason: "Terminal execution needs approval.",
    risk: "high",
    arguments: { command: "echo omega" },
    argumentKeys: ["command"],
    permissions: [
      {
        id: "terminal.execute",
        label: "Execute terminal command",
        surface: "terminal",
        grants: ["execute"],
        scope: "workspace",
        reason: "Run a command.",
        risk: "high",
        duration: "session"
      }
    ],
    requestedAt: REQUESTED_AT,
    updatedAt: REQUESTED_AT,
    metadata: { source: "config-surface-test" },
    ...overrides
  };
}

function safetyWorkflowReceipt(): ChatWorkflowTurnReceipt {
  return {
    protocol: "omega-chat-workflow-turn-receipt/v0",
    routeMode: "organism",
    source: "classifier",
    classifier: {
      route: "organism",
      reason: "safety surface integration work",
      signalCount: 3,
      signals: ["safety", "permissions", "workflow"],
      suggestedTool: "run_task_tree"
    },
    routeControl: true,
    execution: {
      modelTurn: true,
      suggestedTool: "run_task_tree",
      organismStatus: {
        toolCalled: true,
        toolName: "organism_status",
        resultId: "organism-status-safety",
        ok: false,
        fullCapabilityVisible: false,
        taskTreeCoreReady: true,
        statusOrgansReady: true,
        threeLaneToolsReady: true,
        nextActions: ["Inspect /sandbox --json before changing safety posture."]
      },
      taskTree: {
        expected: true,
        toolCalled: true,
        toolName: "run_task_tree",
        phase: "drive",
        stopReason: "preflight-blocked",
        organCoverage: {
          externalResearchNodeCount: 1,
          runtimeOrganNodeCount: 1,
          capabilityMapNodeCount: 1,
          coveredNodeCount: 3,
          coveredOrgans: ["external research", "runtime organs", "capability map"],
          fullStackOrganCoverage: true
        }
      }
    }
  };
}
