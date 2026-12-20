import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  InMemoryMemoryStore,
  type ModelProvider,
  type ModelRequest,
  type ModelResponse,
  type ModelStreamEvent,
  type ToolDefinition,
} from "@omega/core";
import { chatAgent, chatMemberBaseAgentSpec } from "./agent-runtime.js";
import { resolveChatToolSurface } from "./tool-surface.js";
import {
  inspectTuiSelfAwarenessHooks,
  isTuiCapabilityInquiry,
  renderOmegaTuiSelfAwareness,
  type OmegaTuiSelfAwarenessInput,
} from "./tui-self-awareness.js";
import { createLiveTuiController } from "./tui/live-controller.js";
import type { ChatTuiController, TuiEventHandlers } from "./tui/types.js";
import { recordDirectoryTrustDecision } from "./directory-trust.js";
import { SKILL_FILE_ROOTS, skillFileRootLabel } from "./skill-files.js";

function fakeTool(name: string): ToolDefinition {
  return {
    name,
    description: `tool ${name}`,
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    async execute() {
      return { ok: true };
    },
  };
}

const SAMPLE_REGISTERED_COMMANDS = [
  "/help",
  "/model",
  "/plan",
  "/mode",
  "/status",
  "/compact",
  "/memory",
  "/remember",
  "/recall",
  "/skills",
  "/hooks",
  "/mcp",
  "/connect",
  "/agents",
  "/society",
  "/talk",
  "/tasks",
  "/background",
  "/workflow",
  "/sandbox",
  "/permissions",
  "/browser",
  "/schedule",
  "/eval",
  "/doctor",
  "/trust",
  "/init",
  "/instructions",
  "/diff",
  "/undo",
  "/redo",
  "/rewind",
  "/fork",
  "/resume",
  "/new",
  "/clear",
  "/cost",
  "/why",
  "/keys",
  "/keymap",
  "/stop",
  "/exit",
] as const;

const dirs: string[] = [];
const controllers: ChatTuiController[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

afterEach(async () => {
  vi.unstubAllEnvs();
  await Promise.allSettled(
    controllers.splice(0).map(async (controller) => {
      if (controller.shutdown !== undefined) await controller.shutdown();
      else controller.stop();
    }),
  );
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("Omega TUI Self-Awareness renderer", () => {
  it("grounds commands strictly in registeredSlashCommands and never hallucinates unregistered commands", () => {
    const minimal: OmegaTuiSelfAwarenessInput = {
      surface: "tui",
      registeredSlashCommands: ["/help", "/model", "/diff"],
      activeTools: ["file_read", "edit_file", "shell", "tool_search"],
      deferredTools: ["run_task_tree", "start_background_task"],
      model: "test-model",
      workspacePath: "/work/app",
      permissionMode: "default",
      mcpServers: [],
      loadedSkills: [],
      hooks: { status: "none", totalHooks: 0, events: [] },
      memory: { enabled: true, learningEnabled: true },
      sandbox: { mode: "local workspace", isolated: false },
      browser: { available: false },
    };

    const compact = renderOmegaTuiSelfAwareness(minimal, { detail: "compact" });
    expect(compact).toContain("# Omega TUI Self-Awareness");
    expect(compact).toContain("/help /model");
    expect(compact).toContain("/diff");
    expect(compact).not.toContain("/eval");
    expect(compact).not.toContain("/society");
    expect(compact).not.toContain("/swarm");
    expect(compact).not.toContain("/deploy");
    expect(compact).toContain("browser=unavailable");

    const detailed = renderOmegaTuiSelfAwareness(minimal, { detail: "detailed" });
    expect(detailed).toContain("3 registered commands live in this session");
    expect(detailed).toContain("Honesty Rule");
    expect(detailed).not.toContain("/swarm");
    expect(detailed).not.toContain("/deploy");
    expect(detailed).not.toContain("/eval");
    expect(detailed).toContain("unavailable in this session");
  });

  it("updates dynamically when MCP servers, skills, hooks, tools, sandbox, and browser state change", () => {
    const before: OmegaTuiSelfAwarenessInput = {
      surface: "tui",
      registeredSlashCommands: SAMPLE_REGISTERED_COMMANDS,
      activeTools: ["file_read", "edit_file", "grep", "shell", "tool_search"],
      deferredTools: ["browser_open", "delegate_to_society", "start_background_task"],
      model: "model-a",
      workspacePath: "/work/repo",
      permissionMode: "default",
      mcpServers: [],
      mcpToolCount: 0,
      loadedSkills: [],
      forgedTools: [],
      hooks: { status: "untrusted", totalHooks: 0, events: [] },
      memory: { enabled: true, learningEnabled: true, scopes: ["session", "workspace"] },
      instructionFiles: { loaded: [], withheldCount: 1 },
      sandbox: { mode: "local workspace", isolated: false },
      browser: { available: true, autonomy: "auto" },
    };

    const beforeText = renderOmegaTuiSelfAwareness(before, { detail: "detailed" });
    expect(beforeText).toContain("MCP: none connected");
    expect(beforeText).toContain("skills: 0 loaded");
    expect(beforeText).toContain("withheld until workspace is trusted");
    expect(beforeText).toContain("1 project file(s) withheld until /trust");
    expect(beforeText).toContain("available on demand via `tool_search`");
    expect(beforeText).toContain("autonomy=auto");

    const after: OmegaTuiSelfAwarenessInput = {
      ...before,
      registeredSlashCommands: [...SAMPLE_REGISTERED_COMMANDS, "/user:release-check"],
      activeTools: [
        "file_read",
        "edit_file",
        "grep",
        "shell",
        "tool_search",
        "browser_open",
        "delegate_to_society",
        "mcp_github_list_prs",
      ],
      deferredTools: [],
      model: "model-b",
      permissionMode: "auto-edit",
      mcpServers: [
        { name: "github", status: "connected", toolCount: 4 },
        { name: "linear", status: "unavailable" },
      ],
      mcpToolCount: 4,
      loadedSkills: ["pr-review", "release-audit"],
      forgedTools: ["lint_check"],
      hooks: { status: "active", totalHooks: 2, events: ["PreToolUse", "PostToolUse"] },
      instructionFiles: { loaded: ["AGENTS.md"], withheldCount: 0 },
      sandbox: { mode: "docker", isolated: true },
      browser: { available: true, mountedNow: true, autonomy: "approve" },
    };

    const afterText = renderOmegaTuiSelfAwareness(after, { detail: "detailed" });
    expect(afterText).toContain("model=model-b");
    expect(afterText).toContain("approval=auto-edit");
    expect(afterText).toContain("connected: github (4 tools); unavailable: linear");
    expect(afterText).toContain("2 loaded (pr-review, release-audit)");
    expect(afterText).toContain("1 forged tool (lint_check)");
    expect(afterText).toContain("2 active (PreToolUse, PostToolUse)");
    expect(afterText).toContain("loaded: AGENTS.md");
    expect(afterText).toContain("docker (hard-isolated)");
    expect(afterText).toContain("mounted now, autonomy=approve");
    expect(afterText).toContain("workspace extensions: /user:release-check");
    for (const root of SKILL_FILE_ROOTS) {
      expect(afterText).toContain(`\`${skillFileRootLabel(root)}\``);
    }
    expect(afterText).toBe(afterText.trim());
  });

  it("inspects workspace .omega/hooks.json truthfully across untrusted, missing, and active states", () => {
    const homeDir = makeTempDir("omega-hooks-home-");
    const ws = makeTempDir("omega-hooks-ws-");
    const env: NodeJS.ProcessEnv = { ...process.env, HOME: homeDir, OMEGA_HOME: path.join(homeDir, ".omega") };

    // Untrusted workspace withholds hooks.
    expect(inspectTuiSelfAwarenessHooks(ws, env)).toEqual({
      status: "untrusted",
      totalHooks: 0,
      events: [],
    });

    recordDirectoryTrustDecision({ workspaceRoot: ws, decision: "trusted", sessionId: "self-awareness-test", env });
    // Trusted workspace with no hooks.json reports none.
    expect(inspectTuiSelfAwarenessHooks(ws, env)).toEqual({
      status: "none",
      totalHooks: 0,
      events: [],
    });

    // Trusted workspace with real hooks.json reports active count and events.
    mkdirSync(path.join(ws, ".omega"), { recursive: true });
    writeFileSync(
      path.join(ws, ".omega", "hooks.json"),
      JSON.stringify({
        hooks: {
          PreToolUse: [{ matcher: "shell", type: "command", command: "true" }],
          PostToolUse: [{ matcher: "edit_file", type: "command", command: "true" }],
        },
      }),
      "utf8",
    );
    expect(inspectTuiSelfAwarenessHooks(ws, env)).toEqual({
      status: "active",
      totalHooks: 2,
      events: ["PreToolUse", "PostToolUse"],
    });
  });

  it("detects capability inquiries without false-triggering on coding requests", () => {
    expect(isTuiCapabilityInquiry("What can you do?")).toBe(true);
    expect(isTuiCapabilityInquiry("What can we do together in Omega?")).toBe(true);
    expect(isTuiCapabilityInquiry("How do I use slash commands, memory, subagents, MCP, and sandboxes?")).toBe(true);
    expect(isTuiCapabilityInquiry("What tools do you have available right now?")).toBe(true);
    expect(isTuiCapabilityInquiry("List all slash commands")).toBe(true);
    expect(isTuiCapabilityInquiry("How do I switch the color theme in this Omega chat app, and which themes exist? Be specific.")).toBe(true);
    expect(isTuiCapabilityInquiry("Which model are you running on right now, and what is the exact Omega command to switch models?")).toBe(true);
    expect(isTuiCapabilityInquiry("How do I update this Omega CLI to the latest version, and how do I roll back an update?")).toBe(true);
    expect(isTuiCapabilityInquiry("Can you browse the web, control a desktop computer, and spawn a team of sub-agents here?")).toBe(true);
    expect(isTuiCapabilityInquiry("What are all your live capabilities right now?")).toBe(true);
    expect(isTuiCapabilityInquiry("List your current active tools and subsystems")).toBe(true);

    expect(isTuiCapabilityInquiry("Fix the off-by-one bug in src/range.ts so range(0,3) returns [0,1,2].")).toBe(false);
    expect(isTuiCapabilityInquiry("The button does not render in the browser; fix src/Button.tsx.")).toBe(false);
    expect(isTuiCapabilityInquiry("Rename the subagent class in src/agents/subagent.ts to Worker.")).toBe(false);
    expect(isTuiCapabilityInquiry("Run the task tree tests and fix what fails.")).toBe(false);
  });

  it("wires into chatAgent cleanly on interactive core/full surfaces while keeping lean and sub-members clean", () => {
    const tools = [
      fakeTool("file_read"),
      fakeTool("edit_file"),
      fakeTool("shell"),
      fakeTool("tool_search"),
      fakeTool("browser_open"),
      fakeTool("delegate_to_society"),
    ];
    const selfAwareness: OmegaTuiSelfAwarenessInput = {
      surface: "tui",
      registeredSlashCommands: SAMPLE_REGISTERED_COMMANDS,
      permissionMode: "default",
      browser: { available: true, autonomy: "auto" },
    };

    const coreSurface = resolveChatToolSurface({ env: {}, tools });
    const coreAgent = chatAgent("fixture", tools, undefined, {
      toolSurface: coreSurface,
      tuiSelfAwareness: selfAwareness,
    });
    expect(coreAgent.spec.instructions).toContain("# Omega TUI Self-Awareness");
    expect(coreAgent.spec.instructions).toContain("on-demand (`tool_search`)");
    expect(coreAgent.spec.instructions).toBe(coreAgent.spec.instructions.trim());

    // Delegated society sub-members do NOT inherit interactive TUI slash-command instructions.
    const memberSpec = chatMemberBaseAgentSpec(coreAgent.spec, tools);
    expect(memberSpec.instructions).not.toContain("# Omega TUI Self-Awareness");

    // Full surface automatically renders the detailed capability guide.
    const fullSurface = resolveChatToolSurface({ env: { OMEGA_CHAT_TOOL_SURFACE: "full" }, tools });
    const fullAgent = chatAgent("fixture", tools, undefined, {
      toolSurface: fullSurface,
      tuiSelfAwareness: selfAwareness,
    });
    expect(fullAgent.spec.instructions).toContain("**Coding, Shell & Workspace:**");
    expect(fullAgent.spec.instructions).toContain("**Honesty Rule:**");

    // Headless one-shot lean surface omits interactive TUI self-awareness.
    const leanSurface = resolveChatToolSurface({ env: {}, tools, oneShot: true });
    const leanAgent = chatAgent("fixture", tools, undefined, {
      toolSurface: leanSurface,
      tuiSelfAwareness: selfAwareness,
    });
    expect(leanAgent.spec.instructions).not.toContain("# Omega TUI Self-Awareness");
  });
});

function physicalChars(request: ModelRequest): number {
  const messages = request.messages
    .map((message) => (typeof message.content === "string" ? message.content : JSON.stringify(message.content)))
    .join("");
  const tools = request.tools
    .map((tool) => JSON.stringify({ type: "function", name: tool.name, description: tool.description, parameters: tool.inputSchema }))
    .join(",");
  return messages.length + tools.length;
}

function systemText(request: ModelRequest): string {
  return request.messages
    .filter((message) => message.role === "system")
    .map((message) => String(message.content))
    .join("\n");
}

function noopHandlers(): TuiEventHandlers {
  return {
    onMessage: () => {},
    onStreamDelta: () => {},
    onStreamEnd: () => {},
    onTool: () => {},
    onThinking: () => {},
    onStatus: () => {},
    onApproval: () => {},
    onModelOptions: () => {},
    onSocietyTree: () => {},
    onExit: () => {},
  };
}

describe("Omega TUI Self-Awareness end-to-end on createLiveTuiController", () => {
  it("stays under 25K physical chars on coding turns, expands on capability questions, and reflects live posture changes", async () => {
    const cleanHome = makeTempDir("omega-self-aware-home-");
    const ws = makeTempDir("omega-self-aware-ws-");
    execFileSync("git", ["-C", ws, "init", "--quiet"], { stdio: "ignore" });
    const env: NodeJS.ProcessEnv = { ...process.env, HOME: cleanHome, OMEGA_HOME: path.join(cleanHome, ".omega") };

    const captured: ModelRequest[] = [];
    const provider: ModelProvider = {
      id: "fixture",
      supports: ["text"],
      async generate(request: ModelRequest): Promise<ModelResponse> {
        if (request.agent.id === "omega-chat") captured.push(request);
        return { content: "ok" };
      },
      async *stream(request: ModelRequest): AsyncIterable<ModelStreamEvent> {
        if (request.agent.id === "omega-chat") captured.push(request);
        yield { kind: "model.stream.delta", content: "ok" };
        yield { kind: "model.stream.completed", response: { content: "ok" } };
      },
    };

    const controller = createLiveTuiController({
      io: { provider, memory: new InMemoryMemoryStore(), workspace: ws, env },
      args: ["--model", "fixture", "--no-society-auto"],
      workspaceRoot: ws,
    });
    controllers.push(controller);
    await controller.start(noopHandlers());
    controller.setWorkflowMode?.("direct");

    // 1. Coding turn: compact self-awareness present + stays strictly under 25,000 physical chars.
    controller.submit("Fix the off-by-one bug in src/range.ts so range(0,3) returns [0,1,2].");
    await vi.waitFor(() => expect(captured.length).toBeGreaterThanOrEqual(1), { timeout: 15_000 });
    const codingReq = captured[0]!;
    const codingSystem = systemText(codingReq);
    expect(codingSystem).toContain("# Omega TUI Self-Awareness");
    expect(codingSystem).toContain("/plan /compact");
    expect(codingSystem).toContain("/rewind /fork");
    expect(codingSystem).not.toContain("**Honesty Rule:**");
    expect(physicalChars(codingReq)).toBeLessThan(25_000);

    // 2. Live session posture update + capability inquiry: detailed self-awareness reflects live state.
    controller.setPermissionMode?.("auto-edit");
    controller.setBrowserAutonomy?.("approve");
    controller.submit("What can we do together? How do I use slash commands, memory, subagents, MCP, and sandboxes?");
    await vi.waitFor(() => expect(captured.length).toBeGreaterThanOrEqual(2), { timeout: 15_000 });
    const inquiryReq = captured[1]!;
    const inquirySystem = systemText(inquiryReq);
    expect(inquirySystem).toContain("# Omega TUI Self-Awareness");
    expect(inquirySystem).toContain("**Coding, Shell & Workspace:**");
    expect(inquirySystem).toContain("**Slash Commands & Interactive Controls:**");
    expect(inquirySystem).toContain("**Memory, Skills, Hooks & Plans:**");
    expect(inquirySystem).toContain("**Multi-Agent Subagents & Teams:**");
    expect(inquirySystem).toContain("**MCP, Browser, Sandboxes & Deployments:**");
    expect(inquirySystem).toContain("**Honesty Rule:**");
    expect(inquirySystem).toContain("approval=auto-edit");
    expect(inquirySystem).toContain("autonomy=approve");
    expect(inquirySystem).toContain("/hooks");
    expect(inquirySystem).toContain("/mcp");
    expect(inquirySystem).toContain("/sandbox");
    expect(inquirySystem).toContain("/permissions");
    expect(inquirySystem).toContain("/rewind");
    expect(inquirySystem).toContain("/fork");
    expect(inquirySystem).toContain("**Model, Themes & CLI Maintenance:**");
    expect(inquirySystem).toContain("do NOT suggest `/workflow` to switch models");
    expect(inquirySystem).toContain("future-agi");
    expect(inquirySystem).toContain("catppuccin-mocha");
    expect(inquirySystem).toContain("paper-light");
    expect(inquirySystem).toContain("omega update rollback");
    expect(inquirySystem).not.toContain("/swarm");
    expect(inquirySystem).not.toContain("/deploy");
    expect(inquiryReq.agent.instructions).toBe(inquiryReq.agent.instructions.trim());
  }, 60_000);
});
