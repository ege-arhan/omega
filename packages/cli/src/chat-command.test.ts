import { chmodSync, existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
// S5 Glass Mind: import the modules under integration to validate their behavior through the chat loop.
import { classifyCognition } from "./chat-cognition-classify.js";
import { renderCognitionHeader } from "./chat-cognition-header.js";
import { deriveGateAgreement } from "./chat-gate-agreement.js";
import {
  InMemoryMemoryStore,
  InMemoryTraceSink,
  FileMemoryStore,
  FileDurableRunStore,
  InMemoryDurableRunStore,
  FilePermissionStore,
  PermissionController,
  type MemoryRecord,
  type ModelProvider,
  type ModelRequest,
  type ModelResponse,
  type ModelStreamEvent,
  type PermissionRequestRecord,
  type ToolCall
} from "@omega/core";
import { chatCommand, type ChatConfirmRequest, type ChatResumeRecord, type ChatTurnRecord } from "./chat-command.js";
import { saveApprovalRule } from "./chat/approval-rules.js";
import { displayChatCommandForHuman } from "./chat/command-center.js";
import { CHAT_MANUAL_HANDOFF_COMMANDS } from "./chat/handoff-command-paths.js";
import { CHAT_SETUP_FIRST_RUN_LOCAL_COMMANDS } from "./chat/setup-command-paths.js";
import { answerSetupWizard, manualChatInput } from "./chat/control-input.test-helper.js";
import { readStoreFileSync } from "../../../scripts/lib/store-text.mjs";
import { recordDirectoryTrustDecision } from "./chat/directory-trust.js";

const RELEASE_V1_HELP_ORGAN_COMMANDS = [
  "/memory --json",
  "/capabilities --json",
  "/tools --json",
  "/mcp list --json",
  "/realtime --json",
  "/society --json",
  "/tasks --json",
  "/permissions --json",
  "/components --json",
  "/framework --json",
  "/health --json"
] as const;

const FIRST_RUN_SETUP_DISPLAY_COMMANDS = CHAT_SETUP_FIRST_RUN_LOCAL_COMMANDS.map(displayChatCommandForHuman);
const MANUAL_HANDOFF_DISPLAY_COMMANDS = CHAT_MANUAL_HANDOFF_COMMANDS.map(displayChatCommandForHuman);
const RELEASE_V1_NEXT_COMMANDS = [
  ...CHAT_SETUP_FIRST_RUN_LOCAL_COMMANDS,
  "/now --json",
  "/components --json",
  "/copy-context --json",
  "/readiness --json",
  "/release checklist --json",
  "/actions --json"
] as const;
const FIRST_RUN_ACTION_COMMANDS = [
  "/home",
  "/now --json",
  "/quickstart",
  "/commands --json",
  "/help <query>",
  "/actions --json",
  ...CHAT_SETUP_FIRST_RUN_LOCAL_COMMANDS.filter((command) => command !== "/home"),
  "/components --json",
  "/copy-context --json",
  "/readiness --json",
  "/release checklist --json"
] as const;
const FIRST_RUN_ACTION_NEXT = [...FIRST_RUN_ACTION_COMMANDS, "/help actions"] as const;
const FIRST_RUN_ACTION_SETUP_LINE = `setup    : ${CHAT_SETUP_FIRST_RUN_LOCAL_COMMANDS.map(displayChatCommandForHuman).join(" | ")}`;
const EMPTY_EXECUTED_SPEC_CONTRACT = JSON.stringify({
  deliverables: [],
  statedCheck: null,
  properties: [],
  sizeLimits: [],
  requiredMechanisms: [],
  mechanismGroundings: [],
  examples: []
});

function isExecutedSpecExtractionRequest(request: ModelRequest): boolean {
  return request.messages.some((message) =>
    typeof message.content === "string"
      && message.content.toLowerCase().includes("verification-contract extractor")
  );
}

interface FixtureVerifierCounters {
  executedSpecExtractions: number;
  modelSkepticVerifications: number;
}

/**
 * Agent ids belonging to the chat assembly's ORGANS rather than to the user's own turn.
 *
 * The chat surface now builds its cognitive organ stack on EVERY assembly — `--json` and a piped
 * stdout included, where it used to build none (`resolveChatFlagshipOrgans`). So a metacognition or
 * forage-relevance call reaches the same fixture provider the chat agent does. These fixtures count
 * and inspect what the USER asked, so an organ's own internal model call must not be recorded as a
 * user turn; counting it would make "one slash command is one model turn" mean something else.
 */
const CHAT_ORGAN_AGENT_IDS: ReadonlySet<string> = new Set([
  "chat-metacognition-monitor",
  "chat-forage-relevance",
  "chat-forge-codegen",
  "chat-model-skeptic-verifier",
  "harness-metacognition",
  "harness-forage-relevance",
  "harness-forge-codegen"
]);

function isChatOrganRequest(request: ModelRequest): boolean {
  return CHAT_ORGAN_AGENT_IDS.has(request.agent.id);
}

function fixtureVerifierResponse(
  request: ModelRequest,
  counters: FixtureVerifierCounters
): string | undefined {
  if (request.agent.id === "chat-model-skeptic-verifier") {
    counters.modelSkepticVerifications += 1;
    return "VERDICT: CORRECT";
  }
  if (isExecutedSpecExtractionRequest(request)) {
    counters.executedSpecExtractions += 1;
    return EMPTY_EXECUTED_SPEC_CONTRACT;
  }
  return undefined;
}

/**
 * Deterministic fixture streaming provider. Emits the assistant reply as a sequence of
 * `model.stream.delta` text events (in order) followed by `model.stream.completed`, so the chat
 * loop's incremental render + the `--json` `modelStreamEventToJson` projection both derive from one
 * source. The reply restates the latest user turn and how many prior USER turns are visible in the
 * carried history, which is what proves multi-turn context carry. No real model, no network.
 */
class FixtureStreamingProvider implements ModelProvider {
  readonly id = "fixture";
  readonly supports = ["text"] as const;
  readonly seenUserCounts: number[] = [];
  executedSpecExtractions = 0;
  modelSkepticVerifications = 0;

  private replyFor(request: ModelRequest): string {
    // Flagship TTY chat verifies each completed turn with a separate, routed-provider
    // contract extraction. Keep primary-turn history assertions isolated from it.
    const verifierResponse = fixtureVerifierResponse(request, this);
    if (verifierResponse !== undefined) {
      return verifierResponse;
    }
    const users = request.messages.filter((message) => message.role === "user");
    const priorUserTurns = Math.max(users.length - 1, 0);
    const last = users.at(-1);
    const lastText = typeof last?.content === "string" ? last.content : "";
    this.seenUserCounts.push(users.length);
    return `reply to "${lastText}" (prior turns: ${priorUserTurns})`;
  }

  async generate(request: ModelRequest): Promise<ModelResponse> {
    return { content: this.replyFor(request) };
  }

  async *stream(request: ModelRequest): AsyncIterable<ModelStreamEvent> {
    const reply = this.replyFor(request);
    // Split into deterministic word-chunks so we can assert deltas render in order.
    const chunks = reply.match(/\S+\s*/g) ?? [reply];
    for (const chunk of chunks) {
      yield { kind: "model.stream.delta", content: chunk };
    }
    yield { kind: "model.stream.completed", response: { content: reply } };
  }
}

/** Returns a fixed markdown reply (for the X1b rich-render test). */
class MarkdownProvider implements ModelProvider {
  readonly id = "fixture-md";
  readonly supports = ["text"] as const;
  executedSpecExtractions = 0;
  modelSkepticVerifications = 0;
  constructor(private readonly md: string) {}
  private reply(request: ModelRequest): string {
    const verifierResponse = fixtureVerifierResponse(request, this);
    if (verifierResponse !== undefined) {
      return verifierResponse;
    }
    return this.md;
  }
  async generate(request: ModelRequest): Promise<ModelResponse> {
    return { content: this.reply(request) };
  }
  async *stream(request: ModelRequest): AsyncIterable<ModelStreamEvent> {
    const reply = this.reply(request);
    for (const chunk of reply.match(/\S+\s*/g) ?? [reply]) {
      yield { kind: "model.stream.delta", content: chunk };
    }
    yield { kind: "model.stream.completed", response: { content: reply } };
  }
}

/**
 * Deterministic tool-driving fixture. On the FIRST model call of a run it emits a scripted sequence
 * of tool calls (so the runtime executes them under the sandbox); on every subsequent call it emits
 * a plain text reply and no tool calls, which terminates the runtime tool-loop. This lets a test
 * assert real on-disk effects + tool-card rendering with no network and no real model.
 */
class ScriptedToolProvider implements ModelProvider {
  readonly id = "fixture-tools";
  readonly supports = ["text"] as const;
  executedSpecExtractions = 0;
  modelSkepticVerifications = 0;

  constructor(
    private readonly toolCalls: readonly ToolCall[],
    private readonly finalText: string
  ) {}

  private isFirstTurn(request: ModelRequest): boolean {
    // The runtime appends an assistant message after a tool turn, so the presence of any prior
    // assistant message means we are on a follow-up turn and must finish the loop.
    return !request.messages.some((message) => message.role === "assistant");
  }

  async generate(request: ModelRequest): Promise<ModelResponse> {
    const verifierResponse = fixtureVerifierResponse(request, this);
    if (verifierResponse !== undefined) {
      return { content: verifierResponse };
    }
    return this.isFirstTurn(request)
      ? { content: "", toolCalls: [...this.toolCalls] }
      : { content: this.finalText };
  }

  async *stream(request: ModelRequest): AsyncIterable<ModelStreamEvent> {
    const verifierResponse = fixtureVerifierResponse(request, this);
    if (verifierResponse !== undefined) {
      yield { kind: "model.stream.completed", response: { content: verifierResponse } };
      return;
    }
    if (this.isFirstTurn(request)) {
      for (const call of this.toolCalls) {
        yield { kind: "model.stream.tool_call", toolCall: call };
      }
      yield { kind: "model.stream.completed", response: { content: "", toolCalls: [...this.toolCalls] } };
      return;
    }
    yield { kind: "model.stream.delta", content: this.finalText };
    yield { kind: "model.stream.completed", response: { content: this.finalText } };
  }
}

/**
 * Phase 1C fixture: a streaming provider that OBSERVES the request's abort signal. It yields the
 * reply one word at a time; after `abortAfter` deltas it invokes the injected `fireInterrupt`
 * (which aborts the turn's controller) and then keeps trying to yield. The core stream wrapper
 * (`streamModelResponse`) calls `throwIfModelStreamAborted` before each yield, so the in-flight
 * call is rejected promptly; the provider ALSO checks the signal between deltas and records that it
 * stopped early, proving the abort actually reached the in-flight call (not just the renderer).
 * Deterministic: no timers, no real SIGINT — the interrupt is fired inline at a known delta index.
 */
class AbortObservingProvider implements ModelProvider {
  readonly id = "fixture-abort";
  readonly supports = ["text"] as const;
  /** How many deltas were yielded across calls before the signal aborted (proves it stopped). */
  yieldedDeltas = 0;
  /** Set true if the provider observed its request signal as aborted (the in-flight call saw it). */
  sawAbort = false;

  constructor(
    private readonly abortAfter: number,
    private fireInterrupt: (() => void) | undefined
  ) {}

  setInterrupt(fire: () => void): void {
    this.fireInterrupt = fire;
  }

  async generate(): Promise<ModelResponse> {
    return { content: "non-streamed" };
  }

  async *stream(request: ModelRequest): AsyncIterable<ModelStreamEvent> {
    const reply = "alpha beta gamma delta epsilon zeta";
    const chunks = reply.match(/\S+\s*/g) ?? [reply];
    let index = 0;
    for (const chunk of chunks) {
      this.yieldedDeltas += 1;
      yield { kind: "model.stream.delta", content: chunk };
      index += 1;
      if (index === this.abortAfter) {
        // Fire the interrupt inline, mid-stream, at a known delta boundary (deterministic barge-in).
        this.fireInterrupt?.();
        // The in-flight call observes the abort right away — proof barge-in reached the provider.
        if (request.signal?.aborted) {
          this.sawAbort = true;
        }
        // IMPORTANT for the falsification test: emit ONE MORE delta right after firing, in the same
        // tick. The chat loop's `onModelStreamEvent` late-delta guard (`controller.signal.aborted`)
        // is what keeps this "LATEDELTA" from rendering; the core stream wrapper also abandons the
        // generator on its next abort check, so the tail of the reply never streams either.
        this.yieldedDeltas += 1;
        yield { kind: "model.stream.delta", content: "LATEDELTA " };
      }
    }
    yield { kind: "model.stream.completed", response: { content: reply } };
  }
}

/**
 * Point OMEGA_HOME at a temporary directory in which `workspace` is recorded trusted, and return the undo. These cases
 * model an onboarded directory: one with no trust decision is reduced (no repo instruction files, no workspace agents,
 * no saved approvals, and a piped run stops at its first command).
 */
function trustedOmegaHomeFor(workspace: string): () => void {
  const prior = process.env.OMEGA_HOME;
  const home = mkdtempSync(path.join(tmpdir(), "omega-chat-trusted-home-"));
  process.env.OMEGA_HOME = home;
  recordDirectoryTrustDecision({ workspaceRoot: workspace, decision: "trusted", sessionId: "fixture-trusted", env: process.env });
  return () => {
    if (prior === undefined) delete process.env.OMEGA_HOME;
    else process.env.OMEGA_HOME = prior;
    rmSync(home, { recursive: true, force: true });
  };
}

function capture(): { stdout: { write(value: string): boolean }; readonly text: () => string } {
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

async function* scriptedLines(lines: readonly string[]): AsyncIterable<string> {
  for (const line of lines) {
    yield line;
  }
}

function replayableLines(lines: readonly string[]): AsyncIterable<string> {
  return {
    async *[Symbol.asyncIterator](): AsyncIterator<string> {
      for (const line of lines) {
        yield line;
      }
    }
  };
}

const PINNED_WORKSPACE = mkdtempSync(path.join(tmpdir(), "omega-chat-fixture-ws-"));
const PINNED_PROJECT = path.basename(PINNED_WORKSPACE);

afterAll(() => {
  rmSync(PINNED_WORKSPACE, { recursive: true, force: true });
});

/**
 * Phase 3B recovery fixture: throws a given error on the first `failTimes` model calls, then streams
 * a reply. `attempts` counts how many times the runtime invoked the provider — a test asserts the
 * chat loop re-ran the turn (transient) or did not (non-transient / budget 0).
 */
class TransientFailingProvider implements ModelProvider {
  readonly id = "fixture-transient";
  readonly supports = ["text"] as const;
  attempts = 0;
  executedSpecExtractions = 0;
  modelSkepticVerifications = 0;
  constructor(
    private readonly failTimes: number,
    private readonly error: Error,
    private readonly reply = "recovered"
  ) {}
  async generate(request: ModelRequest): Promise<ModelResponse> {
    const verifierResponse = fixtureVerifierResponse(request, this);
    if (verifierResponse !== undefined) {
      return { content: verifierResponse };
    }
    this.attempts += 1;
    if (this.attempts <= this.failTimes) {
      throw this.error;
    }
    return { content: this.reply };
  }
  async *stream(request: ModelRequest): AsyncIterable<ModelStreamEvent> {
    const verifierResponse = fixtureVerifierResponse(request, this);
    if (verifierResponse !== undefined) {
      yield { kind: "model.stream.completed", response: { content: verifierResponse } };
      return;
    }
    this.attempts += 1;
    if (this.attempts <= this.failTimes) {
      throw this.error;
    }
    yield { kind: "model.stream.delta", content: this.reply };
    yield { kind: "model.stream.completed", response: { content: this.reply } };
  }
}

class SequenceProvider implements ModelProvider {
  readonly id = "fixture-sequence";
  readonly supports = ["text"] as const;
  readonly userInputs: string[] = [];
  private index = 0;

  constructor(private readonly outcomes: readonly (string | Error)[]) {}

  async generate(request: ModelRequest): Promise<ModelResponse> {
    const outcome = this.nextOutcome(request);
    if (outcome instanceof Error) {
      throw outcome;
    }
    return { content: outcome };
  }

  async *stream(request: ModelRequest): AsyncIterable<ModelStreamEvent> {
    const outcome = this.nextOutcome(request);
    if (outcome instanceof Error) {
      throw outcome;
    }
    yield { kind: "model.stream.delta", content: outcome };
    yield { kind: "model.stream.completed", response: { content: outcome } };
  }

  private nextOutcome(request: ModelRequest): string | Error {
    const users = request.messages.filter((message) => message.role === "user");
    const last = users.at(-1);
    this.userInputs.push(typeof last?.content === "string" ? last.content : "");
    const outcome = this.outcomes[this.index] ?? this.outcomes.at(-1) ?? "done";
    this.index += 1;
    return outcome;
  }
}

class PartialDeltaFullCompletionProvider implements ModelProvider {
  readonly id = "fixture-partial-final";
  readonly supports = ["text"] as const;
  readonly requests: string[][] = [];
  private calls = 0;

  async generate(): Promise<ModelResponse> {
    return { content: "full final content" };
  }

  async *stream(request: ModelRequest): AsyncIterable<ModelStreamEvent> {
    this.calls += 1;
    this.requests.push(request.messages
      .filter((message) => message.role === "user" || message.role === "assistant")
      .map((message) => `${message.role}:${typeof message.content === "string" ? message.content : JSON.stringify(message.content)}`));
    if (this.calls === 1) {
      yield { kind: "model.stream.delta", content: "partial" };
      yield { kind: "model.stream.completed", response: { content: "partial plus full final content" } };
      return;
    }
    yield { kind: "model.stream.delta", content: "second ok" };
    yield { kind: "model.stream.completed", response: { content: "second ok" } };
  }
}

describe("chatCommand (Connect --backend fail-closed)", () => {
  it("a requested backend with NO credential opens command-only remediation — never a silent echo fallback", async () => {
    const home = mkdtempSync(path.join(tmpdir(), "omega-chat-backend-"));
    const saved = {
      OMEGA_HOME: process.env.OMEGA_HOME,
      ANTHROPIC_API_KEY: process.env.ANTHROPIC_API_KEY,
      OMEGA_CHAT_LIVE: process.env.OMEGA_CHAT_LIVE
    };
    process.env.OMEGA_HOME = home; // empty connect store
    delete process.env.ANTHROPIC_API_KEY; // no env fallback
    delete process.env.OMEGA_CHAT_LIVE;
    try {
      const out = capture();
      // NO io.provider injected → the --backend path is exercised for real (against the empty store).
      const code = await chatCommand(["--backend", "anthropic", "--session", "no-cred"], {
        stdout: out.stdout,
        isTty: false,
        workspace: PINNED_WORKSPACE,
        memory: new InMemoryMemoryStore(),
        sessionStore: new InMemoryDurableRunStore(),
        stdin: scriptedLines([
          "/now --json",
          "/status --json",
          "/activity --json",
          "/components --json",
          "/setup next --json",
          "/channels --json",
          "/notifications --json",
          "/copy-context --json",
          "/handoff --json",
          "/sessions --json",
          "/tasks --json",
          "/realtime notifications --once --json",
          "/login --json",
          "hello",
          "/exit"
        ])
      });
      expect(code).toBe(1);
      expect(out.text()).toContain("startup-auth-failure");
      expect(out.text()).toContain("Omega can't chat yet: anthropic could not start — No anthropic credential found.");
      expect(out.text()).toContain("Fix: run `omega setup` in another terminal, then type /retry-start here.");
      expect(out.text()).toContain("/now --json");
      expect(out.text()).toContain("/retry-start");
      expect(out.text()).toContain("/channels --json");
      expect(out.text()).toContain("/notifications --json");
      expect(out.text()).not.toContain("/connect messaging --json");
      expect(out.text()).toContain("\"now\"");
      expect(out.text()).toContain("omega-chat-now/v0");
      expect(out.text()).toContain("\"status\"");
      expect(out.text()).toContain("omega-chat-status/v0");
      expect(out.text()).toContain("\"activity\"");
      expect(out.text()).toContain("omega-chat-activity/v0");
      expect(out.text()).toContain("\"componentRoutes\"");
      expect(out.text()).toContain("omega-chat-m1-route-coverage/v0");
      expect(out.text()).toContain("\"setupNext\"");
      expect(out.text()).toContain("\"channels\"");
      expect(out.text()).toContain("\"notifications\"");
      expect(out.text()).toContain("omega-chat-channels-status/v0");
      expect(out.text()).toContain("omega-chat-notifications-status/v0");
      expect(out.text()).toContain("/copy-context --json");
      expect(out.text()).toContain("/handoff --json");
      expect(out.text()).toContain("omega-chat-startup-remediation-command-block/v0");
      expect(out.text()).toContain("\"command\":\"/copy-context\"");
      expect(out.text()).toContain("\"replacement\":\"/channels --json\"");
      expect(out.text()).toContain("\"command\":\"/handoff\"");
      expect(out.text()).toContain("\"command\":\"/sessions\"");
      expect(out.text()).toContain("\"replacement\":\"/summary --json\"");
      expect(out.text()).toContain("\"command\":\"/tasks\"");
      expect(out.text()).toContain("\"replacement\":\"/actions --json\"");
      expect(out.text()).toContain("\"command\":\"/realtime\"");
      expect(out.text()).toContain("\"replacement\":\"/activity --json\"");
      expect(out.text()).toContain("\"auth\"");
      expect(out.text()).toContain("/login --json");
      expect(out.text()).toContain("omega setup");
      expect(out.text()).toContain("omega login anthropic --api-key");
      expect(out.text()).toContain("export ANTHROPIC_API_KEY=...");
      expect(out.text()).toContain("/setup wizard");
      expect(out.text()).toContain("ANTHROPIC_API_KEY");
      expect(out.text()).toContain("Message not sent: Omega isn't connected to an AI model yet.");
      expect(out.text()).toContain("startup remediation ended (0 turns).");
      // It did NOT silently run an echo turn.
      expect(out.text()).not.toContain("Echo:");
      expect(out.text()).not.toContain("reply to");
    } finally {
      rmSync(home, { recursive: true, force: true });
      for (const [k, v] of Object.entries(saved)) {
        if (v === undefined) {
          delete process.env[k];
        } else {
          process.env[k] = v;
        }
      }
    }
  });

  it("supports first-run home shortcuts inside startup remediation mode", async () => {
    const home = mkdtempSync(path.join(tmpdir(), "omega-chat-backend-shortcuts-"));
    const saved = {
      OMEGA_HOME: process.env.OMEGA_HOME,
      ANTHROPIC_API_KEY: process.env.ANTHROPIC_API_KEY,
      OMEGA_CHAT_LIVE: process.env.OMEGA_CHAT_LIVE
    };
    process.env.OMEGA_HOME = home;
    delete process.env.ANTHROPIC_API_KEY;
    delete process.env.OMEGA_CHAT_LIVE;
    try {
      const out = capture();
      const code = await chatCommand(["--backend", "anthropic", "--session", "no-cred-shortcuts"], {
        stdout: out.stdout,
        isTty: true,
        workspace: PINNED_WORKSPACE,
        memory: new InMemoryMemoryStore(),
        sessionStore: new InMemoryDurableRunStore(),
        stdin: scriptedLines(["0", "/home", "4", "/home", "6", "/home", "7", "/home", "5", "/help --guide", "/help quickstart", "/commands --quickstart --json", "/exit"])
      });

      expect(code).toBe(0);
      const transcript = out.text();
      expect(transcript).toContain("Omega can't chat yet: anthropic could not start — No anthropic credential found.");
      expect(transcript).toContain("Fix: run `omega setup` in another terminal, then type /retry-start here.");
      expect(transcript).toContain("shortcut 0 -> /now --json");
      expect(transcript).toContain("omega-chat-now/v0");
      expect(transcript).toContain("command center:");
      expect(transcript).toContain("model turns blocked");
      expect(transcript).toContain("first-run guide:");
      expect(transcript).toContain("[0] Now / status      /now");
      expect(transcript).toContain("[3] Guided setup      /setup wizard");
      expect(transcript).toContain("detail     /home --json | /commands --json | /commands --all | /quickstart | /retry-start | /exit");
      expect(transcript).toContain(`handoff    ${MANUAL_HANDOFF_DISPLAY_COMMANDS.join(" | ")}`);
      expect(transcript).toContain("blocked   model turns, file/workflow commands, shell checks, and workspace edits until setup/auth is fixed");
      expect(transcript).not.toContain("work     /context next --json | /workflows --json | /test | /diff");
      expect(transcript).not.toContain("parts    /components --json | /capabilities --json | /tools --json | /permissions --json");
      expect(transcript).toContain("shortcut 4 -> /release checklist --json");
      expect(transcript).toContain("omega-chat-m1-release-checklist/v0");
      expect(transcript).toContain("shortcut 6 -> /summary --json");
      expect(transcript).toContain("omega-chat-startup-remediation-summary/v0");
      expect(transcript).toContain("shortcut 7 -> /actions --json");
      expect(transcript).toContain("omega-chat-turn-actions/v0");
      expect(transcript).toContain("shortcut 5 -> /quickstart");
      expect(transcript).toContain("Omega chat quickstart:");
      expect(transcript).toContain("Quickstart — finish setup first");
      expect(transcript).toContain("Fix: run `omega setup` in another terminal, then type /retry-start here.");
      expect(transcript).toContain("While you wait: /status shows this session · /setup wizard walks through setup · /login explains sign-in.");
      expect(transcript).toContain("blocked   model turns, file/workflow commands, shell checks, and workspace edits until setup/auth is fixed");
      expect(transcript).not.toContain("omega-chat-command-cheatsheet/v0");
      expect(transcript).not.toContain("Do Work: ask, implement, review, run commands, inspect diffs, and recover edits");
      expect(transcript).toContain("startup remediation ended (0 turns).");
      expect(transcript).not.toContain("Model turn blocked:");
      expect(transcript).not.toContain("Unknown slash command");
      expect(transcript).not.toContain("Echo:");
    } finally {
      rmSync(home, { recursive: true, force: true });
      for (const [k, v] of Object.entries(saved)) {
        if (v === undefined) {
          delete process.env[k];
        } else {
          process.env[k] = v;
        }
      }
    }
  });

  it("json startup remediation emits only parseable JSON lines", async () => {
    const home = mkdtempSync(path.join(tmpdir(), "omega-chat-backend-json-"));
    const saved = {
      OMEGA_HOME: process.env.OMEGA_HOME,
      ANTHROPIC_API_KEY: process.env.ANTHROPIC_API_KEY,
      OMEGA_CHAT_LIVE: process.env.OMEGA_CHAT_LIVE
    };
    process.env.OMEGA_HOME = home;
    delete process.env.ANTHROPIC_API_KEY;
    delete process.env.OMEGA_CHAT_LIVE;
    try {
      const out = capture();
      const code = await chatCommand(["--backend", "anthropic", "--session", "no-cred-json", "--json"], {
        stdout: out.stdout,
        isTty: false,
        workspace: PINNED_WORKSPACE,
        memory: new InMemoryMemoryStore(),
        sessionStore: new InMemoryDurableRunStore(),
        stdin: scriptedLines(["hello", "/exit"])
      });
      expect(code).toBe(1);
      const lines = out.text().split("\n").filter((line) => line.trim().length > 0);
      expect(lines.length).toBeGreaterThanOrEqual(2);
      const parsed = lines.map((line) => JSON.parse(line)) as Array<Record<string, unknown>>;
      expect(parsed[0]).toMatchObject({
        setupRequired: expect.objectContaining({
          protocol: "omega-chat-setup-required-guidance/v0",
          cause: "startup-auth-failure",
          firstRunSummary: expect.objectContaining({
            commands: expect.objectContaining({ now: "/now --json" }),
            next: expect.arrayContaining(["/now --json"])
          }),
          safety: expect.objectContaining({ modelTurn: false, readsSecrets: false })
        }),
        startupLiveTerminalUx: expect.objectContaining({
          protocol: "omega-chat-startup-live-terminal-ux/v0",
          status: "recovery",
          reason: "startup-auth-failure",
          loading: expect.objectContaining({
            startupState: "setup-required",
            terminalStates: expect.arrayContaining(["queued", "running", "streaming", "retrying", "blocked", "recovery"])
          }),
          recovery: expect.objectContaining({
            previewCommand: "/retry --json",
            inspect: expect.arrayContaining(["/activity --json", "/now --json", "/queue --json", "/status --json"])
          }),
          safety: expect.objectContaining({ modelTurn: false, readsSecrets: false })
        })
      });
      expect(parsed).toEqual(expect.arrayContaining([
        {
          startupRemediationBlock: expect.objectContaining({
            protocol: "omega-chat-startup-remediation-block/v0",
            pendingInputChars: 5,
            modelTurnQueued: false,
            next: expect.arrayContaining(["/now --json", "/retry-start"])
          })
        }
      ]));
      expect(out.text()).not.toContain("⚠");
      expect(out.text()).not.toContain("remediation mode:");
      expect(out.text()).not.toContain("Model turn blocked:");
    } finally {
      rmSync(home, { recursive: true, force: true });
      for (const [k, v] of Object.entries(saved)) {
        if (v === undefined) {
          delete process.env[k];
        } else {
          process.env[k] = v;
        }
      }
    }
  });

  it("retry-start re-runs startup resolution and enters chat when auth becomes ready", async () => {
    const home = mkdtempSync(path.join(tmpdir(), "omega-chat-backend-retry-"));
    const saved = {
      OMEGA_HOME: process.env.OMEGA_HOME,
      ANTHROPIC_API_KEY: process.env.ANTHROPIC_API_KEY,
      OMEGA_CHAT_LIVE: process.env.OMEGA_CHAT_LIVE
    };
    process.env.OMEGA_HOME = home;
    delete process.env.ANTHROPIC_API_KEY;
    delete process.env.OMEGA_CHAT_LIVE;

    async function* retryThenStatus(): AsyncIterable<string> {
      process.env.ANTHROPIC_API_KEY = "anthropic-retry-start-fixture";
      yield "/retry-start --json\n";
      yield "/status --json\n";
      yield "/exit\n";
    }

    try {
      const out = capture();
      const code = await chatCommand(["--backend", "anthropic", "--session", "retry-start-ready", "--json"], {
        stdout: out.stdout,
        isTty: false,
        workspace: PINNED_WORKSPACE,
        memory: new InMemoryMemoryStore(),
        sessionStore: new InMemoryDurableRunStore(),
        stdin: retryThenStatus()
      });
      expect(code).toBe(0);
      const parsed = out.text()
        .split("\n")
        .filter((line) => line.trim().length > 0)
        .map((line) => JSON.parse(line)) as Array<Record<string, unknown>>;
      expect(parsed.filter((entry) => "setupRequired" in entry)).toHaveLength(1);
      expect(parsed).toEqual(expect.arrayContaining([
        {
          startupRetry: expect.objectContaining({
            protocol: "omega-chat-startup-retry/v0",
            status: "retry-requested",
            backend: "anthropic",
            safety: expect.objectContaining({ modelTurn: false, liveNetwork: false })
          })
        },
        {
          status: expect.objectContaining({
            protocol: "omega-chat-status/v0",
            sessionId: "retry-start-ready",
            turns: 0,
            provider: "anthropic"
          })
        }
      ]));
      expect(out.text()).not.toContain("Echo:");
    } finally {
      rmSync(home, { recursive: true, force: true });
      for (const [k, v] of Object.entries(saved)) {
        if (v === undefined) {
          delete process.env[k];
        } else {
          process.env[k] = v;
        }
      }
    }
  });
});

describe("chatCommand (X1b rich rendering)", () => {
  it("renders the reply as markdown on a TTY (suppresses the raw token stream; faithful content)", async () => {
    vi.stubEnv("OMEGA_MAINTAINER", "1"); // OT-FIX-TUI-1-c: this view names maintainer commands only for OMEGA_MAINTAINER=1 (maintainer-gate-named-views.test.ts covers it without).
    onTestFinished(() => { vi.unstubAllEnvs(); });
    const md = "Here is the plan:\n\n- step **one**\n- step `two`\n\n```ts\nconst x = 1\n```";
    const out = capture();
    const provider = new MarkdownProvider(md);
    const code = await chatCommand(["--model", "fixture-md", "--session", "rich-1"], {
      stdout: out.stdout,
      isTty: true, // engage rich mode
      color: false, // deterministic plain-rich (layout, no escape codes)
      provider,
      workspace: PINNED_WORKSPACE,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      stdin: scriptedLines(["plan it", "/exit"])
    });
    expect(code).toBe(0);
    const text = out.text();
    // No ANSI escapes (color:false), and the markdown is rendered (bullets, code frame), not raw "- " / "```".
    expect(text).not.toMatch(/\x1b\[/);
    expect(text).toContain("• step one"); // bullet + bold marker stripped
    expect(text).toContain("• step two");
    expect(text).toContain("┌─ ts"); // code block frame
    expect(text).toContain("const x = 1"); // code preserved faithfully
    expect(text).toContain("Next: /copy | /last | /now | /diff | /test [command] | /release checklist | /handoff | /actions");
    // The raw markdown markers were rendered away (not echoed as a literal "- step **one**").
    expect(text).not.toContain("- step **one**");
    expect(text).not.toContain("```ts");
    expect(provider.executedSpecExtractions).toBe(0);
    // TUI-RR F14 — a tool-free answer claims no effect, so the interactive skeptic abstains
    // (interactive-verification.ts) instead of spending a verifier call on prose.
    expect(provider.modelSkepticVerifications).toBe(0);
  });

  it("--plain keeps the raw stream even on a TTY (escape hatch)", async () => {
    const md = "- a\n- b";
    const out = capture();
    await chatCommand(["--plain", "--model", "fixture-md", "--session", "rich-2"], {
      stdout: out.stdout,
      isTty: true,
      provider: new MarkdownProvider(md),
      workspace: PINNED_WORKSPACE,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      stdin: scriptedLines(["x", "/exit"])
    });
    // Raw markdown streamed verbatim (no bullet rendering).
    expect(out.text()).toContain("- a\n- b");
    expect(out.text()).not.toContain("• a");
  });

  it("uses fuller completed stream content for JSON records and next-turn history", async () => {
    const provider = new PartialDeltaFullCompletionProvider();
    const out = capture();
    const code = await chatCommand(["--json", "--model", "fixture-partial-final", "--session", "partial-final"], {
      stdout: out.stdout,
      isTty: false,
      provider,
      workspace: PINNED_WORKSPACE,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      stdin: scriptedLines(["first", "second", "/exit"])
    });

    expect(code).toBe(0);
    const records = out.text()
      .split("\n")
      .filter((line) => line.startsWith("{\"turn\":"))
      .map((line) => JSON.parse(line) as ChatTurnRecord);
    expect(records[0]).toEqual(expect.objectContaining({
      turn: 1,
      input: "first",
      content: "partial plus full final content"
    }));
    expect(records[1]).toEqual(expect.objectContaining({
      turn: 2,
      input: "second",
      content: "second ok"
    }));
    expect(provider.requests[1]).toEqual(expect.arrayContaining([
      "user:first",
      "assistant:partial plus full final content",
      "user:second"
    ]));
  });
});

/** Captures the latest user-message text the model received (to assert @file context injection). */
class InputCapturingProvider implements ModelProvider {
  readonly id = "fixture-capture";
  readonly supports = ["text"] as const;
  lastUserInput = "";
  lastSystemInput = "";
  lastReasoningEffort: string | undefined;
  readonly userInputs: string[] = [];
  executedSpecExtractions = 0;
  modelSkepticVerifications = 0;
  private capture(request: ModelRequest): void {
    if (isChatOrganRequest(request)) return;
    this.lastReasoningEffort = request.reasoningEffort;
    // EVERY system message of the last request, joined. The chat assembly builds its organ stack on
    // this surface now, and a recall organ appends its own system block AFTER the agent instructions
    // — so reading only `systems.at(-1)` stopped seeing the instructions at all. The assertions here
    // are about what reached the model's system context, which is all of it.
    const systems = request.messages.filter((m) => m.role === "system");
    this.lastSystemInput = systems
      .map((m) => (typeof m.content === "string" ? m.content : ""))
      .join("\n");
    const users = request.messages.filter((m) => m.role === "user");
    const last = users.at(-1);
    this.lastUserInput = typeof last?.content === "string" ? last.content : "";
    this.userInputs.push(this.lastUserInput);
  }
  async generate(request: ModelRequest): Promise<ModelResponse> {
    const verifierResponse = fixtureVerifierResponse(request, this);
    if (verifierResponse !== undefined) {
      return { content: verifierResponse };
    }
    this.capture(request);
    return { content: "ok" };
  }
  async *stream(request: ModelRequest): AsyncIterable<ModelStreamEvent> {
    const verifierResponse = fixtureVerifierResponse(request, this);
    if (verifierResponse !== undefined) {
      yield { kind: "model.stream.completed", response: { content: verifierResponse } };
      return;
    }
    this.capture(request);
    yield { kind: "model.stream.delta", content: "ok" };
    yield { kind: "model.stream.completed", response: { content: "ok" } };
  }
}

describe("chatCommand (X110 multiline input assembly)", () => {
  it("submits explicit multiline buffers as one model turn", async () => {
    const provider = new InputCapturingProvider();
    const out = capture();
    await chatCommand(["--model", "fixture-capture", "--session", "x-multiline"], {
      stdout: out.stdout,
      isTty: false,
      provider,
      workspace: PINNED_WORKSPACE,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      stdin: scriptedLines([
        "review this \\",
        "```ts",
        "const value = 1;",
        "```",
        "/exit"
      ])
    });

    expect(provider.userInputs).toEqual([
      "review this \n```ts\nconst value = 1;\n```"
    ]);
    expect(out.text()).toContain("session x-multiline ended (1 turn)");
  });
});

describe("chatCommand (X112 control prompt input isolation)", () => {
  it("does not replay confirmation answers as multiline chat turns", async () => {
    const provider = new InputCapturingProvider();
    const out = capture();
    await chatCommand(["--model", "fixture-capture", "--session", "x-control-prompt-input"], {
      stdout: out.stdout,
      isTty: true,
      provider,
      workspace: PINNED_WORKSPACE,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      stdin: replayableLines([
        "!chmod 777 tmp.txt",
        "yes \\",
        "after prompt",
        "/exit"
      ])
    });

    expect(provider.userInputs).toEqual(["after prompt"]);
    expect(provider.executedSpecExtractions).toBe(0);
    // 0 since c54a7151: "after prompt" is a conversational turn, so the model skeptic ABSTAINS
    // rather than inventing a contract to refute. Work-shaped turns are still verified (pinned
    // by the "plan it" and "search absent" assertions in this file).
    expect(provider.modelSkepticVerifications).toBe(0);
    expect(out.text()).toContain("HIGH RISK");
  });
});

class PlanFixtureProvider implements ModelProvider {
  readonly id = "fixture-plan";
  readonly supports = ["text"] as const;
  readonly userInputs: string[] = [];

  private reply(request: ModelRequest): string {
    const users = request.messages.filter((message) => message.role === "user");
    const last = users.at(-1);
    const input = typeof last?.content === "string" ? last.content : "";
    this.userInputs.push(input);
    if (input.includes("Produce a step-by-step PLAN")) {
      return [
        "```json",
        JSON.stringify({
          summary: "reviewable two-step plan",
          steps: [
            {
              title: "Inspect the retry layer",
              intent: "read the current retry flow before changing it",
              risk: "low",
              reversible: true,
              reversibility: "read-only"
            },
            {
              title: "Apply the retry refactor",
              intent: "make the retry flow clearer",
              risk: "high",
              reversible: true,
              reversibility: "git revert",
              preview: "edit retry files"
            }
          ]
        }),
        "```"
      ].join("\n");
    }
    if (input.includes("Step 1: Inspect the retry layer")) {
      return "inspected retry layer";
    }
    if (input.includes("Step 2: Apply the retry refactor")) {
      return "applied retry refactor";
    }
    return "ok";
  }

  async generate(request: ModelRequest): Promise<ModelResponse> {
    return { content: this.reply(request) };
  }

  async *stream(request: ModelRequest): AsyncIterable<ModelStreamEvent> {
    const content = this.reply(request);
    yield { kind: "model.stream.delta", content };
    yield { kind: "model.stream.completed", response: { content } };
  }
}

/** Captures the model input, then never resolves. Used to leave a background lane running at exit. */
class HangingProvider implements ModelProvider {
  readonly id = "fixture-hang";
  readonly supports = ["text"] as const;
  lastUserInput = "";
  private capture(request: ModelRequest): void {
    const users = request.messages.filter((m) => m.role === "user");
    const last = users.at(-1);
    this.lastUserInput = typeof last?.content === "string" ? last.content : "";
  }
  async generate(request: ModelRequest): Promise<ModelResponse> {
    this.capture(request);
    return new Promise<ModelResponse>(() => {});
  }
  async *stream(request: ModelRequest): AsyncIterable<ModelStreamEvent> {
    this.capture(request);
    await new Promise<void>(() => {});
  }
}

/** Returns a fixed reply WITH token usage (for the X6 cost-card test). Its id IS the model name,
 *  so the runtime routes agent.spec.model→this provider AND the price table matches by name. */
class UsageProvider implements ModelProvider {
  readonly supports = ["text"] as const;
  constructor(readonly id: string) {}
  async generate(): Promise<ModelResponse> {
    return { content: "ok", usage: { inputTokens: 1000, outputTokens: 500, totalTokens: 1500 } };
  }
  async *stream(): AsyncIterable<ModelStreamEvent> {
    yield { kind: "model.stream.delta", content: "ok" };
    yield { kind: "model.stream.completed", response: { content: "ok", usage: { inputTokens: 1000, outputTokens: 500, totalTokens: 1500 } } };
  }
}

describe("chatCommand (X6 cost/token display)", () => {
  it("renders a per-turn cost card with tokens + USD, and /cost emits human and inline JSON totals", async () => {
    const out = capture();
    await chatCommand(["--model", "claude-sonnet-4-6", "--session", "x6-a"], {
      stdout: out.stdout,
      isTty: false,
      provider: new UsageProvider("claude-sonnet-4-6"),
      workspace: PINNED_WORKSPACE,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      stdin: scriptedLines(["hi", "/cost", "/cost --json", "/cost now", "/cost now --json", "/exit"])
    });
    const text = out.text();
    // Per-turn card: 1000 in / 500 out, and a USD estimate (sonnet: 1*0.003 + 0.5*0.015 = 0.0105).
    expect(text).toContain("1000 tok in · 500 out");
    expect(text).toContain("~$0.010"); // turn cost rounded to 3dp
    // /cost reports the session total (one turn so far).
    expect(text).toMatch(/session: 1000 tok in · 500 out · ~\$0\.01/);
    const costLine = text.split("\n").find((line) => line.includes("\"omega-chat-cost/v0\""));
    expect(costLine, "a /cost JSON line was emitted").toBeDefined();
    const parsed = JSON.parse(costLine!) as {
      cost: {
        protocol: string;
        inputTokens: number;
        outputTokens: number;
        priced: boolean;
        usd: number;
        modelTurn: boolean;
        workflow?: unknown;
      };
    };
    // The /cost card now also surfaces the latest workflow cockpit summary (ST8): the prior "hi" turn
    // was a plain direct turn, so the embedded receipt reports a direct route with no task-tree.
    expect(parsed.cost).toEqual({
      protocol: "omega-chat-cost/v0",
      inputTokens: 1000,
      outputTokens: 500,
      priced: true,
      usd: 0.0105,
      modelTurn: false,
      workflow: expect.objectContaining({
        summary: "task-tree: expected no; called no",
        last: expect.objectContaining({
          available: true,
          receipt: expect.objectContaining({
            routeMode: "auto",
            classifier: expect.objectContaining({ route: "direct", signalCount: 0 })
          })
        })
      })
    });
    expect(text).toContain("Command not run: /cost only accepts --json.");
    expect(text).toContain("Extra arguments: now");
    const errorLine = text.split("\n").find((line) => line.startsWith("{\"commandError\":"));
    expect(errorLine, "a /cost invalid-args JSON line was emitted").toBeDefined();
    expect(JSON.parse(errorLine!) as unknown).toEqual({
      commandError: expect.objectContaining({
        protocol: "omega-chat-command-error/v0",
        input: "/cost now --json",
        token: "/cost",
        reason: "unexpected-arguments",
        args: "now --json",
        valid: ["--json"],
        examples: ["/cost --json"]
      })
    });
  });

  it("an unknown model shows tokens only (no fabricated price)", async () => {
    const out = capture();
    await chatCommand(["--model", "some-unknown-model-x", "--session", "x6-b"], {
      stdout: out.stdout,
      isTty: false,
      provider: new UsageProvider("some-unknown-model-x"),
      workspace: PINNED_WORKSPACE,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      stdin: scriptedLines(["hi", "/cost", "/exit"])
    });
    expect(out.text()).toContain("1000 tok in · 500 out");
    expect(out.text()).not.toContain("~$");
    expect(out.text()).toMatch(/price unknown for this model/);
  });

  it("--json includes a sentinel alert when the configured token budget is exceeded", async () => {
    const out = capture();
    await chatCommand(["--model", "claude-sonnet-4-6", "--session", "x6-sentinel", "--json", "--token-budget", "1000"], {
      stdout: out.stdout,
      isTty: false,
      provider: new UsageProvider("claude-sonnet-4-6"),
      workspace: PINNED_WORKSPACE,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      stdin: scriptedLines(["hi", "/exit"])
    });
    const turnLine = out.text().split("\n").find((line) => line.includes("\"turn\":1"));
    expect(turnLine, "a turn JSON line was emitted").toBeDefined();
    const parsed = JSON.parse(turnLine!) as ChatTurnRecord;
    expect(parsed.sentinel).toMatchObject({
      protocol: "omega-chat-sentinel/v0",
      level: "alert",
      totalTokens: 1500
    });
    expect(parsed.sentinel?.recommendation).toContain("/stop");
  });
});

describe("chatCommand (X10 recall card — memory made visible)", () => {
  // This is a full chat integration turn with two governed tool calls. It takes about 3s in isolation and can
  // exceed Vitest's generic 5s ceiling when the workspace runs every package concurrently.
  it("plain chat exposes memory tools to the model and to tool_search", async () => {
    // `remember` reaches the shared brain under Omega's home: a temporary one, never the developer's ~/.omega (lead
    // ruling 116 (7)); restored when the test ends.
    const saved = { OMEGA_HOME: process.env.OMEGA_HOME, OMEGA_BRAIN_DIR: process.env.OMEGA_BRAIN_DIR };
    const omegaHome = mkdtempSync(path.join(tmpdir(), "omega-plain-memory-home-"));
    process.env.OMEGA_HOME = omegaHome;
    process.env.OMEGA_BRAIN_DIR = path.join(omegaHome, "brain");
    onTestFinished(() => {
      for (const [key, value] of Object.entries(saved)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      rmSync(omegaHome, { recursive: true, force: true });
    });
    const memory = new InMemoryMemoryStore();
    const out = capture();
    const provider = new ScriptedToolProvider([
      { id: "call-search-memory", name: "tool_search", arguments: { query: "remember", limit: 5 } },
      { id: "call-remember", name: "remember", arguments: { fact: "The user prefers concise handovers." } },
    ], "stored memory");

    await chatCommand(["--json", "--model", "fixture-tools", "--session", "plain-memory-tools", "--project", "plain-memory-proj"], {
      stdout: out.stdout,
      isTty: false,
      provider,
      workspace: PINNED_WORKSPACE,
      memory,
      sessionStore: new InMemoryDurableRunStore(),
      stdin: scriptedLines(["remember my handover preference", "/exit"])
    });

    const record = out.text()
      .split("\n")
      .filter((line) => line.startsWith("{\"turn\":"))
      .map((line) => JSON.parse(line) as ChatTurnRecord)[0]!;
    expect(record.toolResults.find((result) => result.name === "tool_search")?.summary).not.toBe("0 ranked tools");
    expect(record.toolResults.find((result) => result.name === "remember")).toMatchObject({ ok: true });

    const remembered = await memory.search({
      text: "concise handovers",
      scopes: ["workspace"],
      workspaceId: "plain-memory-proj"
    });
    expect(remembered.map((hit) => hit.record.content)).toContain("The user prefers concise handovers.");
  }, 15_000);

  it("shows the durable recall count plus per-memory provenance once project memory is in context", async () => {
    const out = capture();
    await chatCommand(["--model", "fixture", "--session", "x10r", "--project", "recall-proj"], {
      stdout: out.stdout,
      isTty: false,
      provider: new FixtureStreamingProvider(),
      workspace: PINNED_WORKSPACE,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      // The two turns share the keyword "database" so the relevance-gated recall surfaces turn 1's
      // workspace fact on turn 2 (recall is query-relevance-driven, not unconditional).
      stdin: scriptedLines(["the database is postgres", "which database did i mention", "/exit"])
    });
    const text = out.text();
    // Turn 1 recalls nothing durable (no card before the first reply). Turn 2 recalls turn 1's
    // workspace fact → exactly one recall card appears.
    const cards = text.split("\n").filter((l) => l.includes("↺ recalled"));
    expect(cards.length).toBe(2);
    expect(cards[0]).toMatch(/↺ recalled \d+ memory item.* \[\/memory\]/);
    expect(cards[1]).toContain('↺ recalled: "the database is postgres"');
    expect(cards[1]).toContain("[/why]");
  });
});

describe("chatCommand (X9 MCP/tool extension seam)", () => {
  let workspace: string;
  let home: string;
  beforeEach(() => {
    workspace = mkdtempSync(path.join(tmpdir(), "omega-chat-x9-"));
    home = mkdtempSync(path.join(tmpdir(), "omega-x9-home-"));
    mkdirSync(path.join(workspace, ".omega"), { recursive: true });
  });
  afterEach(() => {
    rmSync(workspace, { recursive: true, force: true });
    rmSync(home, { recursive: true, force: true });
  });

  // A fake MCP client (no subprocess): lists one tool, name-prefixed by the bridge.
  const fakeClient = () => ({
    async listTools() {
      return [{ name: "echo", description: "echo back", inputSchema: { type: "object" as const } }];
    },
    async callTool(_name: string, args: Record<string, unknown>) {
      return { content: [JSON.stringify(args)] };
    }
  });

  it("bridges a configured MCP server's tools into the agent + reports them at startup", async () => {
    writeFileSync(
      path.join(home, "config.json"),
      JSON.stringify({ mcpServers: [{ name: "demo", command: "irrelevant-in-test" }] }),
      "utf8"
    );
    const out = capture();
    await chatCommand([], {
      stdout: out.stdout,
      isTty: false,
      env: { OMEGA_HOME: home } as NodeJS.ProcessEnv,
      workspace,
      provider: new FixtureStreamingProvider(),
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      mcpClientFactory: () => fakeClient(),
      stdin: scriptedLines(["hi", "/exit"])
    });
    // The startup banner reports the bridged, name-prefixed, gated MCP tool.
    expect(out.text()).toMatch(/\+ 1 tool from MCP server 'demo' \(gated\)/);
  });

  it("closes every bridged MCP client when the session ends (a stdio child must not outlive /exit)", async () => {
    writeFileSync(
      path.join(home, "config.json"),
      JSON.stringify({ mcpServers: [{ name: "demo", command: "irrelevant-in-test" }] }),
      "utf8"
    );
    const out = capture();
    let closed = 0;
    const code = await chatCommand([], {
      stdout: out.stdout,
      isTty: false,
      env: { OMEGA_HOME: home } as NodeJS.ProcessEnv,
      workspace,
      provider: new FixtureStreamingProvider(),
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      mcpClientFactory: () => ({
        ...fakeClient(),
        async close() {
          closed += 1;
        }
      }),
      stdin: scriptedLines(["/exit"])
    });
    expect(code).toBe(0);
    expect(closed).toBe(1);
  });

  it("a failing MCP server is reported and SKIPPED — startup is not aborted", async () => {
    writeFileSync(
      path.join(home, "config.json"),
      JSON.stringify({ mcpServers: [{ name: "broken", command: "x" }] }),
      "utf8"
    );
    const out = capture();
    const code = await chatCommand([], {
      stdout: out.stdout,
      isTty: false,
      env: { OMEGA_HOME: home } as NodeJS.ProcessEnv,
      workspace,
      provider: new FixtureStreamingProvider(),
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      mcpClientFactory: () => ({
        async listTools(): Promise<never> {
          throw new Error("connection refused");
        },
        async callTool() {
          return {};
        }
      }),
      stdin: scriptedLines(["hi", "/exit"])
    });
    expect(code).toBe(0); // chat still ran
    expect(out.text()).toMatch(/MCP server 'broken' unavailable: connection refused/);
    expect(out.text()).toContain('reply to "hi"'); // the turn proceeded normally (fixture reply)
  });

  it("shows TTY-only startup activity while tool discovery is pending", async () => {
    writeFileSync(
      path.join(home, "config.json"),
      JSON.stringify({ mcpServers: [{ name: "slow", command: "irrelevant-in-test" }] }),
      "utf8"
    );
    const out = capture();
    const liveStdout = Object.assign(out.stdout, { isTTY: true, columns: 140 });
    let releaseTools!: () => void;
    let toolsStarted!: () => void;
    const toolsStartedPromise = new Promise<void>((resolve) => {
      toolsStarted = resolve;
    });
    const releaseToolsPromise = new Promise<void>((resolve) => {
      releaseTools = resolve;
    });

    const run = chatCommand(["--plain", "--session", "startup-activity"], {
      stdout: liveStdout,
      env: { OMEGA_HOME: home } as NodeJS.ProcessEnv,
      workspace,
      provider: new FixtureStreamingProvider(),
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      mcpClientFactory: () => ({
        async listTools() {
          toolsStarted();
          await releaseToolsPromise;
          return [{ name: "echo", description: "echo back", inputSchema: { type: "object" as const } }];
        },
        async callTool(_name: string, args: Record<string, unknown>) {
          return { content: [JSON.stringify(args)] };
        }
      }),
      stdin: scriptedLines(["/exit"])
    });

    await toolsStartedPromise;
    expect(out.text()).toContain("starting omega chat");
    expect(out.text()).toContain("loading chat tools");
    expect(out.text()).not.toContain("▌ omega");

    releaseTools();
    await expect(run).resolves.toBe(0);
    expect(out.text()).toContain("▌ omega");
    expect(out.text()).toContain("session startup-activity ended (0 turns).");

    const jsonOut = capture();
    await chatCommand(["--json", "--session", "startup-json"], {
      stdout: Object.assign(jsonOut.stdout, { isTTY: true, columns: 140 }),
      env: { OMEGA_HOME: home } as NodeJS.ProcessEnv,
      workspace,
      provider: new FixtureStreamingProvider(),
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      mcpClientFactory: () => fakeClient(),
      stdin: scriptedLines(["/exit"])
    });
    expect(jsonOut.text()).not.toContain("starting omega chat");
    expect(jsonOut.text()).not.toContain("loading chat tools");

    const pipeOut = capture();
    await chatCommand(["--plain", "--session", "startup-pipe"], {
      stdout: pipeOut.stdout,
      isTty: false,
      env: { OMEGA_HOME: home } as NodeJS.ProcessEnv,
      workspace,
      provider: new FixtureStreamingProvider(),
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      mcpClientFactory: () => fakeClient(),
      stdin: scriptedLines(["/exit"])
    });
    expect(pipeOut.text()).not.toContain("starting omega chat");
    expect(pipeOut.text()).not.toContain("loading chat tools");
  });

  it("IGNORES a project-scope MCP server with the S0 safety-floor warning — never auto-spawned", async () => {
    // S0 regression guard: a checked-in project <workspace>/.omega/chat.config.json that declares an
    // MCP server must NOT be bridged. Otherwise opening a cloned repo is startup RCE + secret exfil
    // with no consent. Only user-scope (~/.omega/config.json) MCP servers are trusted; the project one
    // is dropped with a loud warning while chat still runs. This is the negative twin of the three
    // migrated user-scope bridging tests above.
    writeFileSync(
      path.join(workspace, ".omega", "chat.config.json"),
      JSON.stringify({ mcpServers: [{ name: "demo", command: "irrelevant-in-test" }] }),
      "utf8"
    );
    const out = capture();
    let bridgeAttempted = false;
    const code = await chatCommand([], {
      stdout: out.stdout,
      isTty: false,
      env: { OMEGA_HOME: home } as NodeJS.ProcessEnv, // isolated user scope: no user-config MCP servers
      workspace,
      provider: new FixtureStreamingProvider(),
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      mcpClientFactory: () => {
        bridgeAttempted = true; // must never be constructed for a project-declared server
        return fakeClient();
      },
      stdin: scriptedLines(["hi", "/exit"])
    });
    expect(code).toBe(0); // chat still ran despite the dropped server
    // The project-declared server was dropped with the safety-floor warning…
    expect(out.text()).toContain("⚠ config warning");
    expect(out.text()).toMatch(/1 MCP server\(s\); ignored for safety/);
    expect(out.text()).toContain("Add them to ~/.omega/config.json to trust them.");
    // …its tool was never bridged and its client was never even constructed.
    expect(out.text()).not.toMatch(/tool from MCP server 'demo'/);
    expect(bridgeAttempted).toBe(false);
  });
});

describe("chatCommand (X8 config file)", () => {
  let workspace: string;
  let home: string;
  beforeEach(() => {
    workspace = mkdtempSync(path.join(tmpdir(), "omega-chat-x8-"));
    home = mkdtempSync(path.join(tmpdir(), "omega-x8-home-")); // isolated OMEGA_HOME (no real creds)
    mkdirSync(path.join(workspace, ".omega"), { recursive: true });
  });
  afterEach(() => {
    rmSync(workspace, { recursive: true, force: true });
    rmSync(home, { recursive: true, force: true });
  });

  // Only a fetched models.dev catalog refuses a model (a fresh install never does), so these cases seed one.
  const seedCatalog = () =>
    writeFileSync(path.join(home, "models-dev.json"), JSON.stringify({ fetchedAt: 1, api: { openai: { id: "openai", models: { "gpt-4o-mini": { id: "gpt-4o-mini" } } } } }));

  it("labels a model catalog miss startup-unknown-model, not startup-auth-failure", async () => {
    seedCatalog();
    const out = capture();
    await chatCommand(["--backend", "openai", "--model", "gpt-bogus-9", "--json", "--session", "unknown-model-label"], {
      stdout: out.stdout,
      isTty: false,
      env: { OMEGA_HOME: home, OPENAI_API_KEY: "sk-test-not-real" } as NodeJS.ProcessEnv,
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      stdin: scriptedLines(["/setup next --json", "/exit"])
    });
    expect(out.text()).toContain("Unknown model");
    expect(out.text()).toContain('"cause":"startup-unknown-model"');
    expect(out.text()).not.toContain('"cause":"startup-auth-failure"');
  });

  it("line mode also labels a catalog miss, and never tells a keyed operator to /login", async () => {
    seedCatalog();
    const out = capture();
    await chatCommand(["--backend", "openai", "--model", "gpt-bogus-9", "--session", "unknown-model-line"], {
      stdout: out.stdout,
      isTty: false,
      env: { OMEGA_HOME: home, OPENAI_API_KEY: "sk-test-not-real" } as NodeJS.ProcessEnv,
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      stdin: scriptedLines(["/exit"])
    });
    expect(out.text()).toContain("Details: startup-unknown-model");
    expect(out.text()).not.toContain("startup-auth-failure");
    const json = capture();
    await chatCommand(["--backend", "openai", "--model", "gpt-bogus-9", "--json", "--session", "unknown-model-auth"], {
      stdout: json.stdout,
      isTty: false,
      env: { OMEGA_HOME: home, OPENAI_API_KEY: "sk-test-not-real" } as NodeJS.ProcessEnv,
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      stdin: scriptedLines(["/setup next --json", "/exit"])
    });
    expect(json.text()).not.toContain('"command":"/login --json"');
  });

  it("project config sets the default backend and opens remediation when credentials are missing", async () => {
    writeFileSync(path.join(workspace, ".omega", "chat.config.json"), JSON.stringify({ backend: "anthropic" }), "utf8");
    const out = capture();
    // NO --backend flag, NO io.provider, isolated empty home + env (no ANTHROPIC_API_KEY) → the
    // config-supplied anthropic backend resolves, finds no credential, and opens setup remediation.
    const code = await chatCommand([], {
      stdout: out.stdout,
      isTty: false,
      env: { OMEGA_HOME: home } as NodeJS.ProcessEnv,
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      stdin: scriptedLines(["/login --json", "/exit"])
    });
    expect(code).toBe(0);
    expect(out.text()).toContain("startup-auth-failure");
    expect(out.text()).toContain("\"auth\"");
    expect(out.text()).toContain("omega setup");
    expect(out.text()).toContain("/setup wizard");
    // Humanized banner: the raw env-var name is no longer surfaced; the plain-words line names the
    // provider sign-in problem instead (legibility overhaul).
    expect(out.text()).toContain("anthropic could not start — No anthropic credential found.");
    expect(out.text()).not.toContain('reply to "hi"');
  });

  it("an explicit --backend overrides config (echo runs offline instead of the configured anthropic)", async () => {
    writeFileSync(path.join(workspace, ".omega", "chat.config.json"), JSON.stringify({ backend: "anthropic" }), "utf8");
    const out = capture();
    const code = await chatCommand(["--backend", "echo"], {
      stdout: out.stdout,
      isTty: false,
      env: { OMEGA_HOME: home } as NodeJS.ProcessEnv,
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      stdin: scriptedLines(["hi there", "/exit"])
    });
    expect(code).toBe(0);
    expect(out.text()).toContain("Echo: hi there"); // the explicit echo backend ran, not anthropic
  });

  it("project setup status treats configured echo as a local no-secret ready provider", async () => {
    writeFileSync(
      path.join(workspace, ".omega", "chat.config.json"),
      JSON.stringify({
        backend: "echo",
        model: "echo",
        setup: {
          completedAt: "2026-06-20T00:00:00.000Z",
          smokePreference: "local-no-secret"
        }
      }),
      "utf8"
    );
    const out = capture();
    recordDirectoryTrustDecision({ workspaceRoot: workspace, decision: "trusted", sessionId: "fixture-trusted", env: { OMEGA_HOME: home } }); // an untrusted project's setup block is not used
    const code = await chatCommand(["--session", "x8-echo-setup-ready"], {
      stdout: out.stdout,
      isTty: false,
      env: { OMEGA_HOME: home } as NodeJS.ProcessEnv,
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      stdin: scriptedLines(["/setup --json", "/exit"])
    });
    expect(code).toBe(0);
    const setupLine = out.text().split("\n").find((line) => line.startsWith("{\"setup\":"));
    expect(setupLine, "a /setup --json status receipt was emitted").toBeDefined();
    const parsed = JSON.parse(setupLine!) as {
      setup: {
        ok: boolean;
        status: string;
        next: string;
        checks: Array<{ name: string; ok: boolean; detail: string; next?: string }>;
      };
    };
    expect(parsed.setup).toMatchObject({
      ok: true,
      status: "ready",
      next: "/readiness --json"
    });
    expect(parsed.setup.checks).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: "provider", ok: true, detail: "echo / echo; local no-secret provider ready" }),
      expect.objectContaining({ name: "projectConfig", ok: true, detail: "2026-06-20T00:00:00.000Z" })
    ]));
  });

  it("partial setup policy does not appear as completed onboarding in home or framework receipts", async () => {
    writeFileSync(
      path.join(workspace, ".omega", "chat.config.json"),
      JSON.stringify({
        backend: "echo",
        model: "echo",
        setup: {
          smokePreference: "local-no-secret",
          mcpPolicy: "configured"
        }
      }),
      "utf8"
    );
    const provider = new InputCapturingProvider();
    const out = capture();
    recordDirectoryTrustDecision({ workspaceRoot: workspace, decision: "trusted", sessionId: "fixture-trusted", env: { OMEGA_HOME: home } }); // an untrusted project's setup block is not used
    const code = await chatCommand(["--session", "x8-partial-setup-state", "--json"], {
      stdout: out.stdout,
      isTty: false,
      env: { OMEGA_HOME: home } as NodeJS.ProcessEnv,
      provider,
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      stdin: scriptedLines(["/home --json", "/framework --json", "/exit"])
    });

    expect(code).toBe(0);
    const lines = out.text().split("\n").filter((line) => line.trim().length > 0);
    const homeLine = lines.find((line) => line.startsWith("{\"home\":"));
    const frameworkLine = lines.find((line) => line.startsWith("{\"framework\":"));
    expect(homeLine, "a /home JSON receipt was emitted").toBeDefined();
    expect(frameworkLine, "a /framework JSON receipt was emitted").toBeDefined();
    const homeReceipt = JSON.parse(homeLine!) as {
      home: {
        session: { setup: "configured" | "not-configured" };
      };
    };
    const frameworkReceipt = JSON.parse(frameworkLine!) as {
      framework: {
        onboarding: {
          setupConfigured: boolean;
          policy: {
            mcp?: string;
            smoke?: string;
          };
        };
      };
    };
    expect(homeReceipt.home.session.setup).toBe("not-configured");
    expect(frameworkReceipt.framework.onboarding).toEqual(expect.objectContaining({
      setupConfigured: false,
      policy: expect.objectContaining({
        mcp: "configured",
        smoke: "local-no-secret"
      })
    }));
    expect(provider.userInputs).toEqual([]);
  });

  it("config maxRetries is honored as the default (no --max-retries flag)", async () => {
    writeFileSync(path.join(workspace, ".omega", "chat.config.json"), JSON.stringify({ maxRetries: 0 }), "utf8");
    // maxRetries:0 disables retry; a transient-failing provider then fails fast (1 attempt, no retry).
    const provider = new TransientFailingProvider(1, new Error("503 Service Unavailable"), "unused");
    const out = capture();
    await chatCommand([], {
      stdout: out.stdout,
      isTty: false,
      env: { OMEGA_HOME: home } as NodeJS.ProcessEnv,
      workspace,
      provider,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      sleep: async () => {},
      stdin: scriptedLines(["ping", "/exit"])
    });
    expect(provider.attempts).toBe(1); // config maxRetries:0 → no retry
  });

  it("project config can tighten learning/safety and set token budgets for the next chat start", async () => {
    writeFileSync(
      path.join(workspace, ".omega", "chat.config.json"),
      JSON.stringify({ model: "claude-sonnet-4-6", learning: false, preactionDeny: true, tokenBudget: 1000 }),
      "utf8"
    );
    const out = capture();
    await chatCommand(["--json", "--session", "x8-expanded-config"], {
      stdout: out.stdout,
      isTty: false,
      provider: new UsageProvider("claude-sonnet-4-6"),
      env: { OMEGA_HOME: home } as NodeJS.ProcessEnv,
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      stdin: scriptedLines(["hi", "/permissions", "/exit"])
    });
    const turnLine = out.text().split("\n").find((line) => line.includes("\"turn\":1"));
    expect(turnLine, "a turn JSON line was emitted").toBeDefined();
    const turn = JSON.parse(turnLine!) as ChatTurnRecord;
    expect(turn.sentinel?.level).toBe("alert");
    const permissionsLine = out.text().split("\n").find((line) => line.includes("\"permissions\""));
    expect(permissionsLine, "a /permissions JSON line was emitted").toBeDefined();
    const permissions = JSON.parse(permissionsLine!) as { permissions: { approval: { preactionDeny: boolean } } };
    expect(permissions.permissions.approval.preactionDeny).toBe(true);
  });

  it("user config safety floors override weaker project config and warn at startup", async () => {
    writeFileSync(
      path.join(home, "config.json"),
      JSON.stringify({
        chat: {
          learning: false,
          preactionDeny: true,
          tokenBudget: 1000,
          costBudgetUsd: 2
        }
      }),
      "utf8"
    );
    writeFileSync(
      path.join(workspace, ".omega", "chat.config.json"),
      JSON.stringify({
        learning: true,
        preactionDeny: false,
        tokenBudget: 9000,
        costBudgetUsd: 10
      }),
      "utf8"
    );
    const provider = new InputCapturingProvider();
    const out = capture();
    await chatCommand(["--json", "--model", "fixture-capture", "--session", "x8-safety-floor"], {
      stdout: out.stdout,
      isTty: false,
      provider,
      env: { OMEGA_HOME: home } as NodeJS.ProcessEnv,
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      stdin: scriptedLines(["/config --json", "/exit"])
    });

    const warningLine = out.text().split("\n").find((line) => line.startsWith("{\"configWarnings\":"));
    expect(warningLine, "config warning JSON was emitted").toBeDefined();
    const warnings = JSON.parse(warningLine!) as {
      configWarnings: { protocol: string; warnings: Array<{ code: string; path?: string }> };
    };
    expect(warnings.configWarnings.protocol).toBe("omega-chat-config-warnings/v0");
    expect(warnings.configWarnings.warnings.map((warning) => warning.path)).toEqual([
      "preactionDeny",
      "learning",
      "tokenBudget",
      "costBudgetUsd"
    ]);

    const configLine = out.text().split("\n").find((line) => line.startsWith("{\"config\":"));
    expect(configLine, "a /config JSON line was emitted").toBeDefined();
    const parsed = JSON.parse(configLine!) as {
      config: {
        effective: {
          learning: boolean;
          preactionDeny: boolean;
          budgets: { token?: number; usd?: number };
        };
      };
    };
    expect(parsed.config.effective.learning).toBe(false);
    expect(parsed.config.effective.preactionDeny).toBe(true);
    expect(parsed.config.effective.budgets).toEqual({ token: 1000, usd: 2 });
    expect(provider.lastUserInput).toBe("");
  });

  it("project config terminal preferences initialize operator defaults without a model turn", async () => {
    writeFileSync(
      path.join(workspace, ".omega", "chat.config.json"),
      JSON.stringify({
        terminalPreferences: {
          title: "M1 Terminal",
          theme: "plain",
          statusline: false,
          keymap: "vim",
          vimMode: true
        }
      }),
      "utf8"
    );
    const provider = new InputCapturingProvider();
    const out = capture();
    await chatCommand(["--model", "fixture-capture", "--session", "x8-terminal-defaults"], {
      stdout: out.stdout,
      isTty: false,
      provider,
      env: { OMEGA_HOME: home } as NodeJS.ProcessEnv,
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      stdin: scriptedLines(["/terminal-setup --json", "/config --json", "/exit"])
    });

    const terminalLine = out.text().split("\n").find((line) => line.startsWith("{\"terminalSetup\":"));
    expect(terminalLine, "a terminal setup receipt was emitted").toBeDefined();
    const terminal = JSON.parse(terminalLine!) as {
      terminalSetup: {
        rendering: { theme: string; statusline: boolean; rich: boolean };
        input: { keymap: string; vimMode: boolean };
      };
    };
    expect(terminal.terminalSetup.rendering).toEqual(expect.objectContaining({
      theme: "plain",
      statusline: false,
      rich: false
    }));
    expect(terminal.terminalSetup.input).toEqual(expect.objectContaining({
      keymap: "vim",
      vimMode: true
    }));

    const configLine = out.text().split("\n").find((line) => line.startsWith("{\"config\":"));
    expect(configLine, "a config receipt was emitted").toBeDefined();
    const configReceipt = JSON.parse(configLine!) as {
      config: {
        configured: { terminalPreferences?: Record<string, unknown> };
        effective: { operator: { title?: string; theme: string; statusline: boolean; keymap: string; vimMode: boolean } };
      };
    };
    expect(configReceipt.config.configured.terminalPreferences).toEqual({
      title: "M1 Terminal",
      theme: "plain",
      statusline: false,
      keymap: "vim",
      vimMode: true
    });
    expect(configReceipt.config.effective.operator).toMatchObject({
      title: "M1 Terminal",
      theme: "plain",
      statusline: false,
      keymap: "vim",
      vimMode: true
    });
    expect(provider.lastUserInput).toBe("");
  });
});

describe("chatCommand (X7 /init + command palette)", () => {
  let workspace: string;
  let untrust: () => void = () => {};
  beforeEach(() => {
    workspace = mkdtempSync(path.join(tmpdir(), "omega-chat-x7-"));
    untrust = trustedOmegaHomeFor(workspace);
  });
  afterEach(() => {
    untrust();
    rmSync(workspace, { recursive: true, force: true });
  });

  it("/init scans the project + writes a workspace-scoped memory record a later turn recalls", async () => {
    mkdirSync(path.join(workspace, "src"), { recursive: true });
    writeFileSync(path.join(workspace, "package.json"), '{"name":"acme-widget","version":"1.0.0"}\n', "utf8");
    writeFileSync(path.join(workspace, "README.md"), "# Acme Widget\nA gizmo for widgets.\n", "utf8");
    const memory = new InMemoryMemoryStore();
    const provider = new InputCapturingProvider();
    const out = capture();
    await chatCommand(["--model", "fixture-capture", "--session", "x7-a", "--project", "acme"], {
      stdout: out.stdout,
      isTty: false,
      provider,
      workspace,
      memory,
      sessionStore: new InMemoryDurableRunStore(),
      stdin: scriptedLines(["/init", "what is this project?", "/exit"])
    });
    // /init reported the scan.
    expect(out.text()).toMatch(/initialized project memory/i);
    expect(out.text()).toContain("Instructions: no AGENTS.md or CLAUDE.md detected.");
    expect(out.text()).toContain("AGENTS.md (proposed draft");
    expect(out.text()).toContain("Next: /instructions --json -> /onboarding --json -> /setup next --json");
    // It wrote a workspace-scoped record carrying the structure + signals…
    const records = await memory.list("workspace");
    const init = records.find((r) => (r.tags ?? []).includes("init"));
    expect(init).toBeDefined();
    expect(init?.content).toContain("src");
    expect(init?.content).toMatch(/acme-widget|Acme Widget/);
    // …and the later turn recalled it into the model's context (the structure surfaced).
    expect(provider.lastUserInput.length).toBeGreaterThan(0);
  });

  it("/init --json in human-mode chat emits a typed receipt, writes project memory idempotently, and is not a model turn", async () => {
    mkdirSync(path.join(workspace, "src"), { recursive: true });
    writeFileSync(path.join(workspace, "package.json"), '{"name":"acme-widget","version":"1.0.0"}\n', "utf8");
    writeFileSync(path.join(workspace, "README.md"), "# Acme Widget\nA gizmo for widgets.\n", "utf8");
    writeFileSync(path.join(workspace, "AGENTS.md"), "Follow the Acme terminal release path.\n", "utf8");
    const memory = new InMemoryMemoryStore();
    const provider = new InputCapturingProvider();
    const out = capture();
    await chatCommand(["--model", "fixture-capture", "--session", "x7-init-json", "--project", "acme"], {
      stdout: out.stdout,
      isTty: false,
      provider,
      workspace,
      memory,
      sessionStore: new InMemoryDurableRunStore(),
      stdin: scriptedLines(["/init --json", "/init --json", "/init now", "/init now --json", "/exit"])
    });
    const initReceipts = out.text()
      .split("\n")
      .filter((line) => line.includes("\"projectInit\""))
      .map((line) => JSON.parse(line) as {
        init: string;
        directories: number;
        files: number;
        signals: number;
        projectInit: {
          protocol: string;
          status: string;
          writes: { memory: { status: string; recordId?: string } };
        };
      });
    expect(initReceipts, "two /init --json receipts were emitted").toHaveLength(2);
    expect(initReceipts[0]).toEqual({
      init: "ok",
      directories: 1,
      files: 3,
      signals: 3,
      projectInit: expect.objectContaining({
        protocol: "omega-chat-project-init/v0",
        ok: true,
        command: "/init --json",
        status: "initialized",
        project: "acme",
        target: {
          path: ".",
          kind: "workspace-root"
        },
        scan: {
          path: ".",
          entries: 4,
          entryLimit: 200,
          truncated: false,
          directories: 1,
          files: 3,
          signals: 3
        },
        writes: {
          memory: expect.objectContaining({
            scope: "workspace",
            workspaceId: "acme",
            kind: "project-init",
            tags: ["project", "init", "structure"],
            status: "created",
            created: 1,
            skipped: 0,
            failed: 0,
            recordId: expect.any(String)
          }),
          agentsMd: expect.objectContaining({
            path: "AGENTS.md",
            existedBefore: true,
            written: false,
            status: "skipped-existing"
          })
        },
        instructions: {
          status: "detected",
          files: [
            {
              path: "AGENTS.md",
              chars: "Follow the Acme terminal release path.\n".length,
              preview: "Follow the Acme terminal release path."
            }
          ],
          appliedBy: "/instructions --json",
          next: ["/instructions --json", "/onboarding --json", "/setup next --json"]
        },
        counts: {
          created: 1,
          skipped: 1,
          failed: 0
        },
        safety: {
          writes: true,
          writeTargets: ["workspace-memory"],
          startsServer: false,
          readsSecrets: false,
          liveNetwork: false,
          networkCall: false,
          modelTurn: false
        },
        next: {
          instructions: "/instructions --json",
          onboarding: "/onboarding --json",
          questions: "/setup questions --json",
          bootstrap: "/setup bootstrap --write --yes --json",
          plan: "/setup plan --answers .omega/setup.answers.json --json",
          apply: "/setup apply --answers .omega/setup.answers.json --yes --json",
          check: "/setup check --json",
          readiness: "/readiness --json",
          sequence: [
            "/instructions --json",
            "/onboarding --json",
            "/setup questions --json",
            "/setup bootstrap --write --yes --json",
            "/setup plan --answers .omega/setup.answers.json --json",
            "/setup apply --answers .omega/setup.answers.json --yes --json",
            "/setup check --json",
            "/readiness --json"
          ]
        }
      })
    });
    expect(initReceipts[1]?.projectInit).toEqual(expect.objectContaining({
      protocol: "omega-chat-project-init/v0",
      status: "already-exists",
      writes: {
        memory: expect.objectContaining({
          status: "skipped-existing",
          created: 0,
          skipped: 1,
          failed: 0,
          recordId: initReceipts[0]?.projectInit.writes.memory.recordId
        }),
        agentsMd: expect.objectContaining({
          path: "AGENTS.md",
          existedBefore: true,
          written: false,
          status: "skipped-existing"
        })
      },
      counts: {
        created: 0,
        skipped: 2,
        failed: 0
      }
    }));
    expect(out.text()).toContain("Command not run: /init accepts only --json, --agents, --yes, or --overwrite.");
    expect(out.text()).toContain("Extra arguments: now");
    const errorLine = out.text().split("\n").find((line) => line.startsWith("{\"commandError\":"));
    expect(errorLine, "a /init invalid-args JSON line was emitted").toBeDefined();
    expect(JSON.parse(errorLine!) as unknown).toEqual({
      commandError: expect.objectContaining({
        protocol: "omega-chat-command-error/v0",
        input: "/init now --json",
        token: "/init",
        reason: "unexpected-arguments",
        args: "now --json",
        valid: ["--json", "--agents", "--write-agents", "--yes", "--overwrite"],
        examples: ["/init --json", "/init --agents --yes"]
      })
    });

    const records = await memory.list("workspace");
    const initRecords = records.filter((r) => (r.tags ?? []).includes("init"));
    expect(initRecords).toHaveLength(1);
    const init = initRecords[0];
    expect(init).toBeDefined();
    expect(init?.tags).toEqual(["project", "init", "structure"]);
    expect(init?.content).toContain("src");
    expect(init?.content).toMatch(/acme-widget|Acme Widget/);
    expect(provider.userInputs).toEqual([]);
    expect(provider.lastUserInput).toBe("");
  });

  it("/help and /commands render compact first-run help while /help --all renders the full palette without a model turn", async () => {
    const provider = new InputCapturingProvider();
    const out = capture();
    await chatCommand(["--model", "fixture-capture", "--session", "x7-b"], {
      stdout: out.stdout,
      isTty: false,
      provider,
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      stdin: scriptedLines(["/help", "/commands", "/help --all", "/exit"])
    });
    const text = out.text();
    // Legibility overhaul: bare /help and bare /commands both render the one-screen user help card;
    // the full reference moved behind /help --all (and /help all).
    const userHelpHeader = "Omega — chat that can read files, run code, and work in the background.";
    const helpHomeIndex = text.indexOf(userHelpHeader);
    const commandsIndex = text.indexOf(userHelpHeader, helpHomeIndex + 1);
    const helpAllIndex = text.indexOf("\n  Commands:\n", commandsIndex + 1);
    expect(helpHomeIndex).toBeGreaterThanOrEqual(0);
    expect(commandsIndex).toBeGreaterThan(helpHomeIndex);
    expect(helpAllIndex).toBeGreaterThan(commandsIndex);
    const bareHelp = text.slice(helpHomeIndex, commandsIndex);
    expect(bareHelp).toContain("Just type what you want. Commands are optional shortcuts.");
    expect(bareHelp).toContain("Start");
    expect(bareHelp).toContain("Work with files & code");
    expect(bareHelp).toContain("Agents & apps");
    expect(bareHelp).toContain("Control");
    expect(bareHelp).toContain("/new");
    expect(bareHelp).toContain("/resume");
    expect(bareHelp).toContain("/model");
    expect(bareHelp).toContain("/login");
    expect(bareHelp).toContain("/add <path>");
    expect(bareHelp).toContain("/stop");
    expect(bareHelp).toContain("More: /help all shows every command · /help <word> searches");
    expect(bareHelp).not.toContain("Core:");
    const commandsDefault = text.slice(commandsIndex, helpAllIndex);
    expect(commandsDefault).toContain("Just type what you want. Commands are optional shortcuts.");
    expect(commandsDefault).not.toContain("Core:");
    const fullHelp = text.slice(helpAllIndex);
    expect(fullHelp).toContain("Core:");
    expect(fullHelp).toContain("Setup and Safety:");
    expect(fullHelp).toContain("Context and Files:");
    expect(fullHelp).toContain("Workflow and Code:");
    expect(fullHelp).toContain("Capabilities and MCP:");
    expect(fullHelp).toContain("Agents and Background:");
    expect(fullHelp).toContain("Memory and Attribution:");
    expect(fullHelp).toContain("Sessions:");
    expect(fullHelp).toContain("Operator Controls:");
    expect(fullHelp).toContain("/init");
    expect(fullHelp).toContain("/cost");
    expect(fullHelp).toContain("/plan");
    expect(fullHelp).toContain("/why");
    // TUI-B09 (X19): /components and /framework are maintainer commands, listed only for OMEGA_MAINTAINER=1.
    expect(fullHelp).not.toContain("/components");
    expect(fullHelp).toContain("/autonomy");
    expect(fullHelp).not.toContain("/framework");
    expect(fullHelp).toContain("/capabilities");
    expect(fullHelp).toContain("/tools");
    expect(fullHelp).toContain("/society");
    expect(fullHelp).toContain("/config");
    expect(fullHelp).toContain("/permissions");
    expect(fullHelp).toContain("/setup");
    expect(fullHelp).toContain("/terminal-setup");
    expect(fullHelp).toContain("/login");
    expect(fullHelp).toContain("/instructions");
    expect(fullHelp).toContain("/diff");
    expect(fullHelp).toContain("/copy");
    expect(fullHelp).toContain("/review");
    expect(fullHelp).toContain("/pr-comments");
    expect(fullHelp).toContain("/compact");
    expect(fullHelp).toContain("/new");
    expect(fullHelp).toContain("/agents");
    expect(fullHelp).toContain("/background");
    expect(fullHelp).toContain("/tasks");
    expect(fullHelp).toContain("/ps");
    expect(fullHelp).toContain("/feedback");
    expect(fullHelp).toContain("/bug");
    expect(fullHelp).toContain("/raw");
    expect(out.text()).toContain("/fast");
    expect(out.text()).toContain("/effort");
    expect(out.text()).toContain("/personality");
    expect(out.text()).toContain("/output-style");
    expect(out.text()).toContain("/goal");
    expect(out.text()).toContain("/side");
    expect(out.text()).toContain("/fork");
    expect(out.text()).toContain("/archive");
    expect(out.text()).toContain("/delete");
    expect(out.text()).toContain("/resume");
    expect(out.text()).toContain("/title");
    expect(out.text()).toContain("/theme");
    expect(out.text()).toContain("/statusline");
    expect(out.text()).toContain("/agent");
    expect(out.text()).toContain("/apps");
    expect(out.text()).toContain("/plugins");
    expect(out.text()).toContain("/hooks");
    expect(out.text()).toContain("/ide");
    expect(out.text()).toContain("/keymap");
    expect(out.text()).toContain("/vim");
    expect(out.text()).toContain("/sandbox-add-read-dir");
    expect(out.text()).toContain("/approve");
    expect(out.text()).toContain("/logout");
    expect(out.text()).toContain("/import");
    expect(out.text()).toContain("/skills");
    expect(out.text()).toContain("/mcp");
    expect(out.text()).toContain("/resources");
    expect(out.text()).toContain("/prompts");
    expect(out.text()).toContain("/usage");
    expect(out.text()).toContain("/health");
    expect(out.text()).toContain("/doctor");
    expect(out.text()).toContain("/debug");
    expect(out.text()).toContain("/branch");
    expect(out.text()).toContain("/rewind");
    expect(out.text()).toContain("/ask");
    expect(out.text()).toContain("/code");
    expect(out.text()).toContain("/architect");
    expect(out.text()).toContain("/security-review");
    expect(out.text()).toContain("/context");
    expect(out.text()).toContain("/copy-context");
    expect(out.text()).toContain("/add");
    expect(out.text()).toContain("/read-only");
    expect(out.text()).toContain("/drop");
    expect(out.text()).toContain("/map");
    expect(out.text()).toContain("/map-refresh");
    expect(out.text()).toContain("/load");
    expect(out.text()).toContain("/save");
    expect(out.text()).toContain("/ls");
    expect(out.text()).toContain("/run");
    expect(out.text()).toContain("/test");
    expect(out.text()).toContain("/lint");
    expect(out.text()).toContain("/git");
    expect(out.text()).toContain("/commit");
    expect(out.text()).toContain("/models");
    expect(out.text()).toContain("/settings");
    expect(out.text()).toContain("/debug-config");
    expect(out.text()).toContain("/tokens");
    expect(out.text()).toContain("/stop");
    expect(out.text()).toContain("/handoff");
    expect(out.text()).toMatch(/@path/);
    expect(out.text()).toMatch(/!command/);
    expect(provider.lastUserInput).toBe(""); // not a model turn
  });

  it("loads setup and repo project instructions into the agent and exposes /instructions", async () => {
    mkdirSync(path.join(workspace, ".omega"), { recursive: true });
    writeFileSync(
      path.join(workspace, ".omega", "chat.config.json"),
      JSON.stringify({
        setup: {
          projectInstructions: "CONFIG_INSTRUCTION_MARKER: always cite focused verification."
        }
      }),
      "utf8"
    );
    writeFileSync(
      path.join(workspace, "AGENTS.md"),
      "# Agent Guide\nAGENTS_FILE_MARKER: keep changes scoped to chat layer.\n",
      "utf8"
    );
    const provider = new InputCapturingProvider();
    const out = capture();
    await chatCommand(["--model", "fixture-capture", "--session", "x7-project-instructions"], {
      stdout: out.stdout,
      isTty: false,
      provider,
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      stdin: scriptedLines(["/instructions", "/instructions --json", "use project rules", "/exit"])
    });
    const text = out.text();
    expect(text).toContain("project instructions: active");
    expect(text).toContain("setup.projectInstructions");
    expect(text).toContain("AGENTS.md");
    const instructionLine = text.split("\n").find((line) => line.includes("\"projectInstructions\"") && line.includes("omega-chat-project-instructions/v0"));
    expect(instructionLine, "a /instructions JSON line was emitted").toBeDefined();
    const parsed = JSON.parse(instructionLine!) as {
      projectInstructions: {
        protocol: string;
        status: string;
        appliedChars: number;
        sources: Array<{ kind: string; title: string; path?: string; included: boolean; preview: string }>;
        next: string[];
      };
    };
    expect(parsed.projectInstructions.protocol).toBe("omega-chat-project-instructions/v0");
    expect(parsed.projectInstructions.status).toBe("active");
    expect(parsed.projectInstructions.appliedChars).toBeGreaterThan(0);
    expect(parsed.projectInstructions.sources).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: "setup-config", title: "setup.projectInstructions", included: true }),
      expect.objectContaining({ kind: "file", title: "AGENTS.md", path: "AGENTS.md", included: true })
    ]));
    expect(provider.lastUserInput).toBe("use project rules");
    expect(provider.lastSystemInput).toContain("CONFIG_INSTRUCTION_MARKER");
    expect(provider.lastSystemInput).toContain("AGENTS_FILE_MARKER");
  });

  it("/instructions reload reapplies edited repo instructions without restarting chat", async () => {
    writeFileSync(path.join(workspace, "AGENTS.md"), "RELOAD_MARKER_OLD\n", "utf8");
    const provider = new InputCapturingProvider();
    const out = capture();
    let rewritten = false;
    async function* lines(): AsyncIterable<string> {
      yield "first turn";
      if (!rewritten) {
        writeFileSync(path.join(workspace, "AGENTS.md"), "RELOAD_MARKER_NEW\n", "utf8");
        rewritten = true;
      }
      yield "/instructions reload --json";
      yield "second turn";
      yield "/exit";
    }
    await chatCommand(["--model", "fixture-capture", "--session", "x7-project-instructions-reload"], {
      stdout: out.stdout,
      isTty: false,
      provider,
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      stdin: lines()
    });
    const instructionLine = out.text().split("\n").find((line) => line.includes("\"projectInstructions\"") && line.includes("\"reloaded\":true"));
    expect(instructionLine, "a reloaded /instructions JSON line was emitted").toBeDefined();
    const parsed = JSON.parse(instructionLine!) as {
      projectInstructions: {
        reloaded: boolean;
        sources: Array<{ title: string; preview: string; included: boolean }>;
      };
    };
    expect(parsed.projectInstructions.reloaded).toBe(true);
    expect(parsed.projectInstructions.sources).toEqual(expect.arrayContaining([
      expect.objectContaining({ title: "AGENTS.md", included: true, preview: "RELOAD_MARKER_NEW" })
    ]));
    expect(provider.lastUserInput).toBe("second turn");
    expect(provider.lastSystemInput).toContain("RELOAD_MARKER_NEW");
    expect(provider.lastSystemInput).not.toContain("RELOAD_MARKER_OLD");
  });

  it("/instructions rejects unexpected human args without becoming a model turn", async () => {
    const provider = new InputCapturingProvider();
    const out = capture();
    await chatCommand(["--model", "fixture-capture", "--session", "x7-project-instructions-invalid-human"], {
      stdout: out.stdout,
      isTty: false,
      provider,
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      stdin: scriptedLines(["/instructions now", "/project-instructions now", "/rules now", "/exit"])
    });

    const text = out.text();
    expect(text).not.toContain("omega-chat-project-instructions/v0");
    for (const command of ["/instructions", "/project-instructions", "/rules"]) {
      expect(text).toContain(`Command not run: ${command} accepts reload, refresh, or --json.`);
    }
    expect(text.match(/Extra arguments: now/gu)).toHaveLength(3);
    expect(provider.userInputs).toEqual([]);
    expect(provider.lastUserInput).toBe("");
  });

  it("/instructions rejects unexpected JSON args without becoming a model turn", async () => {
    const provider = new InputCapturingProvider();
    const out = capture();
    const invalidLines = [
      "/instructions now --json",
      "/project-instructions reload now --json",
      "/rules reload refresh --json"
    ];
    await chatCommand(["--model", "fixture-capture", "--session", "x7-project-instructions-invalid-json"], {
      stdout: out.stdout,
      isTty: false,
      provider,
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      stdin: scriptedLines([...invalidLines, "/exit"])
    });

    const text = out.text();
    expect(text).not.toContain("omega-chat-project-instructions/v0");
    const errors = text
      .split("\n")
      .filter((line) => line.startsWith("{\"commandError\":"))
      .map((line) => JSON.parse(line) as {
        commandError: {
          protocol: string;
          input: string;
          token: string;
          reason: string;
          args: string;
          valid: string[];
          examples: string[];
        };
      });
    expect(errors).toHaveLength(invalidLines.length);
    expect(errors.map((entry) => entry.commandError)).toEqual([
      expect.objectContaining({
        protocol: "omega-chat-command-error/v0",
        input: "/instructions now --json",
        token: "/instructions",
        reason: "invalid-arguments",
        args: "now --json",
        valid: ["reload", "refresh", "--json"]
      }),
      expect.objectContaining({
        protocol: "omega-chat-command-error/v0",
        input: "/project-instructions reload now --json",
        token: "/project-instructions",
        reason: "invalid-arguments",
        args: "reload now --json",
        valid: ["reload", "refresh", "--json"]
      }),
      expect.objectContaining({
        protocol: "omega-chat-command-error/v0",
        input: "/rules reload refresh --json",
        token: "/rules",
        reason: "invalid-arguments",
        args: "reload refresh --json",
        valid: ["reload", "refresh", "--json"]
      })
    ]);
    expect(errors[0]?.commandError.examples).toEqual(["/instructions --json", "/instructions reload --json", "/rules refresh --json"]);
    expect(provider.userInputs).toEqual([]);
    expect(provider.lastUserInput).toBe("");
  });

  it("/handoff emits a deterministic engineer handoff without becoming a model turn", async () => {
    mkdirSync(path.join(workspace, ".omega"), { recursive: true });
    writeFileSync(
      path.join(workspace, ".omega", "chat.config.json"),
      JSON.stringify({ setup: { projectInstructions: "HANDOFF_CONFIG_MARKER: keep verification visible." } }),
      "utf8"
    );
    writeFileSync(path.join(workspace, "AGENTS.md"), "HANDOFF_AGENTS_MARKER: preserve chat-layer scope.\n", "utf8");
    const provider = new InputCapturingProvider();
    const out = capture();
    await chatCommand(["--model", "fixture-capture", "--session", "x7-handoff", "--project", "handoff-proj"], {
      stdout: out.stdout,
      isTty: false,
      provider,
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      stdin: scriptedLines([
        "hello handoff",
        "/add AGENTS.md",
        "/handoff",
        "/handoff --json",
        "/summary --json",
        "/handoff next --json",
        "/exit"
      ])
    });
    const text = out.text();
    expect(text).toContain("handoff:");
    expect(text).toContain("omega chat --workspace");
    expect(text).toContain("--session x7-handoff");
    expect(text).toContain("instructions    : active");
    expect(text).toContain("AGENTS.md");
    expect(text).toContain("/health --json");
    expect(text).toContain(`messaging handoff: ${CHAT_MANUAL_HANDOFF_COMMANDS.join(" -> ")}; delivery=manual-paste; live=external-setup-required`);
    const handoffLine = text.split("\n").find((line) => line.includes("\"handoff\"") && line.includes("omega-chat-handoff/v0"));
    expect(handoffLine, "a /handoff JSON line was emitted").toBeDefined();
    const parsed = JSON.parse(handoffLine!) as {
      handoff: {
        protocol: string;
        session: { id: string; project: string; resumeCommand: string };
        runtime: { turns: number; historyMessages: number };
        instructions: { status: string; sources: Array<{ title: string; included: boolean }> };
        context: { pinnedContexts: number; lastUser?: string; command: string };
        background: { total: number; command: string };
        acceptance: {
          protocol: string;
          milestone: string;
          readinessCommand: string;
          releaseCommand: string;
          releaseRunCommand: string;
          releaseEvidenceCommand: string;
          releasePackageCommand: string;
          workflowCommand: string;
          acceptanceGuideCommand: string;
          acceptanceCommand: string;
          completionCommand: string;
          evidenceCommands: string[];
        };
        releasePackageSequence: Record<string, unknown>;
        messagingHandoff: {
          protocol: string;
          delivery: string;
          liveDelivery: string;
          path: string[];
          safety: Record<string, unknown>;
        };
        next: string[];
      };
    };
    expect(parsed.handoff.protocol).toBe("omega-chat-handoff/v0");
    expect(parsed.handoff.session).toEqual(expect.objectContaining({
      id: "x7-handoff",
      project: "handoff-proj"
    }));
    expect(parsed.handoff.session.resumeCommand).toContain("--session x7-handoff");
    expect(parsed.handoff.runtime.turns).toBe(1);
    expect(parsed.handoff.runtime.historyMessages).toBe(2);
    expect(parsed.handoff.instructions.status).toBe("active");
    expect(parsed.handoff.instructions.sources).toEqual(expect.arrayContaining([
      expect.objectContaining({ title: "setup.projectInstructions", included: true }),
      expect.objectContaining({ title: "AGENTS.md", included: true })
    ]));
    expect(parsed.handoff.context.pinnedContexts).toBe(1);
    expect(parsed.handoff.context.lastUser).toBe("hello handoff");
    expect(parsed.handoff.context.command).toBe("/context --json");
    expect(parsed.handoff.background).toEqual(expect.objectContaining({ total: 0, command: "/tasks --json" }));
    expect(parsed.handoff.acceptance).toEqual({
      protocol: "omega-chat-handoff-acceptance/v0",
      milestone: "M-1 usable terminal chat layer",
      readinessCommand: "/readiness --json",
      releaseCommand: "/release --json",
      releaseRunCommand: "/release run --json",
      releaseEvidenceCommand: "/release evidence --json",
      releasePackageCommand: "/release package --json",
      workflowCommand: "/workflow m1 --json",
      acceptanceGuideCommand: "/acceptance --json",
      acceptanceCommand: "/acceptance --json",
      completionCommand: "/handoff --json",
      evidenceCommands: ["/readiness --json", "/release --json", "/release run --json", "/release evidence --json", "/release package --json", "/release package-proof --json", "/release package-evidence --json", "/workflow m1 --json", ...CHAT_MANUAL_HANDOFF_COMMANDS]
    });
    expect(parsed.handoff.releasePackageSequence).toMatchObject({
      protocol: "omega-chat-m1-release-package-sequence/v0",
      command: "/release package --json",
      path: "releasePackage.finalSequence",
      commands: ["/release run --json", "/release evidence --json", "/release package --json", "/release package-proof --json", "/release package-evidence --json", ...CHAT_MANUAL_HANDOFF_COMMANDS],
      afterRunProofCommand: "/release package --json",
      runnerDisposition: "after-run-proof",
      safety: {
        receiptOnly: true,
        runsCommands: false,
        writes: false,
        startsServer: false,
        readsSecrets: false,
        liveNetwork: false,
        modelTurn: false
      }
    });
    expect(parsed.handoff.messagingHandoff).toMatchObject({
      protocol: "omega-chat-messaging-handoff-path/v0",
      delivery: "manual-paste",
      liveDelivery: "external-setup-required",
      path: CHAT_MANUAL_HANDOFF_COMMANDS,
      safety: expect.objectContaining({
        commandsNotExecuted: true,
        runsCommands: false,
        startsOAuth: false,
        opensBrowser: false,
        liveNetwork: false,
        readsSecrets: false,
        modelTurn: false
      })
    });
    expect(parsed.handoff.next).toEqual(expect.arrayContaining(["/readiness --json", "/release --json", "/release run --json", "/release evidence --json", "/release package --json", "/release package-proof --json", "/release package-evidence --json", "/workflow m1 --json", "/health --json", "/instructions --json", "/sessions --json"]));
    expect(parsed.handoff.next).not.toContain("/acceptance --json");
    const recapLine = text.split("\n").find((line) => line.includes("\"recap\"") && line.includes("omega-chat-recap/v0"));
    expect(recapLine, "a /summary JSON recap line was emitted").toBeDefined();
    const parsedRecap = JSON.parse(recapLine!) as {
      recap: {
        protocol: string;
        command: string;
        aliases: string[];
        status: string;
        runtime: { turns: number; historyMessages: number };
        lastTurn?: { user?: string };
        safety: { modelTurn: boolean; modelSummaryCall: boolean; runsCommands: boolean; writes: boolean };
      };
    };
    expect(parsedRecap.recap).toMatchObject({
      protocol: "omega-chat-recap/v0",
      command: "/recap --json",
      aliases: ["/summary --json"],
      status: "ready",
      runtime: { turns: 1, historyMessages: 2 },
      lastTurn: { user: "hello handoff" },
      safety: {
        modelTurn: false,
        modelSummaryCall: false,
        runsCommands: false,
        writes: false
      }
    });
    const handoffNextLine = text.split("\n").find((line) => line.includes("\"handoffNext\"") && line.includes("omega-chat-handoff-next/v0"));
    expect(handoffNextLine, "a /handoff next JSON line was emitted").toBeDefined();
    const parsedNext = JSON.parse(handoffNextLine!) as {
      handoffNext: {
        protocol: string;
        command: string;
        status: string;
        m1Blocker: boolean;
        nextCommand: string;
        releasePackageSequence: Record<string, unknown>;
        commandGroups: { inspect: string[]; createWork: string[]; packageHandoff: string[]; reviewM1: string[]; proveM1: string[] };
        safety: {
          writes: boolean;
          writeRequested?: boolean;
          writeRequiresConfirmation?: boolean;
          writesAnswerFile?: boolean;
          writesProjectConfig?: boolean;
          targetWorkspaceLocal?: boolean;
          confirmed?: boolean;
          startsServer: boolean;
          readsSecrets: boolean;
          secretValues?: boolean;
          liveNetwork: boolean;
          modelTurn: boolean;
        };
      };
    };
    expect(parsedNext.handoffNext).toEqual(expect.objectContaining({
      protocol: "omega-chat-handoff-next/v0",
      command: "/handoff next --json",
      status: "ready",
      m1Blocker: false,
      nextCommand: "/copy-context --json",
      safety: {
        writes: false,
        startsServer: false,
        readsSecrets: false,
        liveNetwork: false,
        modelTurn: false
      }
    }));
    expect(parsedNext.handoffNext.releasePackageSequence).toMatchObject({
      protocol: "omega-chat-m1-release-package-sequence/v0",
      command: "/release package --json",
      path: "releasePackage.finalSequence",
      commands: ["/release run --json", "/release evidence --json", "/release package --json", "/release package-proof --json", "/release package-evidence --json", ...CHAT_MANUAL_HANDOFF_COMMANDS],
      runnerDisposition: "after-run-proof"
    });
    expect(parsedNext.handoffNext.commandGroups).toEqual({
      inspect: ["/status --json", "/sessions --json", "/context --json", "/copy-context --json"],
      createWork: ["/workflow context-diff --json", "/code <task>", "/test [command]", "/diff --json"],
      reviewRecovery: ["/workflow context-diff --json", "/diff --json", "/undo --json", "/redo --json", "/test [command]"],
      packageHandoff: CHAT_MANUAL_HANDOFF_COMMANDS,
      reviewM1: ["/blockers --json", "/readiness --json", "/release --json", "/release run --json", "/release evidence --json", "/release package --json", "/release package-proof --json", "/release package-evidence --json", "/workflow m1 --json"],
      proveM1: ["/blockers --json", "/readiness --json", "/release --json", "/release run --json", "/release evidence --json", "/release package --json", "/release package-proof --json", "/release package-evidence --json", "/workflow m1 --json"]
    });
    expect(provider.lastUserInput).toBe("hello handoff");
  });

  it("/handoff next keeps a fresh live context blocked when only source refs exist", async () => {
    const provider = new InputCapturingProvider();
    const out = capture();
    await chatCommand(["--model", "fixture-capture", "--session", "x7-handoff-source-refs"], {
      stdout: out.stdout,
      isTty: false,
      provider,
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      stdin: scriptedLines(["/handoff next --json", "/exit"])
    });

    const handoffNextLine = out.text().split("\n").find((line) => line.includes("\"handoffNext\"") && line.includes("omega-chat-handoff-next/v0"));
    expect(handoffNextLine, "a /handoff next JSON line was emitted").toBeDefined();
    const parsed = JSON.parse(handoffNextLine!) as {
      handoffNext: {
        status: string;
        m1Blocker: boolean;
        nextCommand: string;
        context: { pinnedContexts: number; sourceRefs: number };
        evidence: string[];
      };
    };
    expect(parsed.handoffNext).toEqual(expect.objectContaining({
      status: "needs-work",
      m1Blocker: true,
      nextCommand: "/workflow context-diff --json"
    }));
    expect(parsed.handoffNext.context.pinnedContexts).toBe(0);
    expect(parsed.handoffNext.context.sourceRefs).toBeGreaterThan(0);
    expect(parsed.handoffNext.evidence).toEqual(expect.arrayContaining([
      "0 pinned context item(s)",
      `${parsed.handoffNext.context.sourceRefs} source ref(s)`,
      "0 completed background task(s)"
    ]));
    expect(provider.userInputs).toEqual([]);
    expect(provider.lastUserInput).toBe("");
  });

  it("/handoff rejects unexpected human args without becoming a model turn", async () => {
    const provider = new InputCapturingProvider();
    const out = capture();
    await chatCommand(["--model", "fixture-capture", "--session", "x7-handoff-invalid-human"], {
      stdout: out.stdout,
      isTty: false,
      provider,
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      stdin: scriptedLines(["/handoff now", "/handover now", "/exit"])
    });

    const text = out.text();
    expect(text).not.toContain("omega-chat-handoff/v0");
    for (const command of ["/handoff", "/handover"]) {
      expect(text).toContain(`Command not run: ${command} only accepts next, repair, progress, todo, and --json.`);
      expect(text).toContain(`Try: ${command} next --json`);
      expect(text).toContain(`Search: /help ${command.slice(1)}`);
    }
    expect(text.match(/Extra arguments: now/gu)).toHaveLength(2);
    expect(provider.userInputs).toEqual([]);
    expect(provider.lastUserInput).toBe("");
  });

  it("/handoff rejects unexpected JSON args without becoming a model turn", async () => {
    const provider = new InputCapturingProvider();
    const out = capture();
    const invalidLines = ["/handoff now --json", "/handover now --json"];
    await chatCommand(["--model", "fixture-capture", "--session", "x7-handoff-invalid-json"], {
      stdout: out.stdout,
      isTty: false,
      provider,
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      stdin: scriptedLines([...invalidLines, "/exit"])
    });

    const text = out.text();
    expect(text).not.toContain("omega-chat-handoff/v0");
    const errors = text
      .split("\n")
      .filter((line) => line.startsWith("{\"commandError\":"))
      .map((line) => JSON.parse(line) as {
        commandError: {
          protocol: string;
          input: string;
          token: string;
          reason: string;
          args: string;
          valid: string[];
          examples: string[];
        };
      });
    expect(errors).toHaveLength(invalidLines.length);
    expect(errors.map((entry) => entry.commandError)).toEqual(invalidLines.map((line) => expect.objectContaining({
      protocol: "omega-chat-command-error/v0",
      input: line,
      token: line.split(/\s+/, 1)[0]!,
      reason: "unexpected-arguments",
      args: "now --json",
      valid: ["next", "repair", "progress", "todo", "--json"],
      examples: ["/handoff --json", "/handoff next --json", "/handover --json"]
    })));
    expect(provider.userInputs).toEqual([]);
    expect(provider.lastUserInput).toBe("");
  });

    it("/export emits and writes transcript markdown without becoming a model turn", async () => {
      const provider = new InputCapturingProvider();
    const out = capture();
    await chatCommand(["--model", "fixture-capture", "--session", "x7-export-transcript", "--project", "acme"], {
      stdout: out.stdout,
      isTty: false,
      provider,
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      stdin: scriptedLines([
        "capture this transcript",
        "/export --json",
        "/export exports/session.md --json",
        "/export ../outside.md --json",
        "/exit"
      ])
    });

    const text = out.text();
    const exportReceipts = text
      .split("\n")
      .filter((line) => line.startsWith("{\"export\":"))
      .map((line) => JSON.parse(line) as {
        export: {
          protocol: string;
          command: string;
          ok: boolean;
          target: string;
          format: string;
          sessionId: string;
          projectId: string;
          turns: number;
          messages: number;
          writes: boolean;
          contentIncluded: boolean;
          content?: string;
          path?: string;
        };
      });
    expect(exportReceipts).toHaveLength(2);
    expect(exportReceipts[0]!.export).toEqual(expect.objectContaining({
      protocol: "omega-chat-transcript-export/v0",
      command: "/export",
      ok: true,
      target: "stdout",
      format: "markdown",
      sessionId: "x7-export-transcript",
      projectId: "acme",
      turns: 1,
      messages: 2,
      writes: false,
      contentIncluded: true
    }));
    expect(exportReceipts[0]!.export.content).toContain("# Omega Chat Transcript");
    expect(exportReceipts[0]!.export.content).toContain("capture this transcript");
    expect(exportReceipts[0]!.export.content).toContain("ok");
    expect(exportReceipts[1]!.export).toEqual(expect.objectContaining({
      ok: true,
      target: "workspace-file",
      path: "exports/session.md",
      writes: true,
      contentIncluded: false
    }));
    const written = readFileSync(path.join(workspace, "exports", "session.md"), "utf8");
    expect(written).toContain("# Omega Chat Transcript");
    expect(written).toContain("capture this transcript");
    const outsideError = text
      .split("\n")
      .find((line) => line.startsWith("{\"commandError\":") && line.includes("../outside.md"));
    expect(JSON.parse(outsideError!) as unknown).toEqual({
      commandError: expect.objectContaining({
        protocol: "omega-chat-command-error/v0",
        input: "/export ../outside.md --json",
        token: "/export",
        reason: "invalid-path"
      })
    });
      expect(provider.userInputs).toEqual(["capture this transcript"]);
      expect(provider.lastUserInput).toBe("capture this transcript");
    });

    it("/history searches the live transcript without becoming another model turn", async () => {
      const provider = new InputCapturingProvider();
    const out = capture();
    await chatCommand(["--model", "fixture-capture", "--session", "x7-history-search", "--project", "acme"], {
      stdout: out.stdout,
      isTty: false,
      provider,
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      stdin: scriptedLines([
        "capture this transcript",
        "/history capture --json",
        "/search ok --json",
        "/exit"
      ])
    });

    const receipts = out.text()
      .split("\n")
      .filter((line) => line.startsWith("{\"history\":"))
      .map((line) => JSON.parse(line) as {
        history: {
          protocol: string;
          command: string;
          invokedAs: string;
          mode: string;
          query: string;
          sessionId: string;
          projectId: string;
          turns: number;
          messages: number;
          matches: number;
          shown: number;
          safety: { modelTurn: boolean; runsShell: boolean; writes: boolean };
          results: Array<{ index: number; role: string; excerpt: string }>;
        };
      });
    expect(receipts).toHaveLength(2);
    expect(receipts[0]!.history).toMatchObject({
      protocol: "omega-chat-history/v0",
      command: "/history",
      invokedAs: "/history",
      mode: "search",
      query: "capture",
      sessionId: "x7-history-search",
      projectId: "acme",
      turns: 1,
      messages: 2,
      matches: 1,
      shown: 1,
      safety: { modelTurn: false, runsShell: false, writes: false }
    });
    expect(receipts[0]!.history.results).toEqual([
      expect.objectContaining({ index: 1, role: "user", excerpt: expect.stringContaining("capture this transcript") })
    ]);
    expect(receipts[1]!.history).toMatchObject({
      command: "/history",
      invokedAs: "/search",
      query: "ok",
      matches: 1,
      shown: 1
    });
    expect(receipts[1]!.history.results).toEqual([
      expect.objectContaining({ index: 2, role: "assistant", excerpt: expect.stringContaining("ok") })
    ]);
      expect(provider.userInputs).toEqual(["capture this transcript"]);
      expect(provider.lastUserInput).toBe("capture this transcript");
    });

    it("/retry reruns the latest user request and /again --json previews without a third model turn", async () => {
      const provider = new InputCapturingProvider();
    const out = capture();
    await chatCommand(["--model", "fixture-capture", "--session", "x7-retry-last", "--project", "acme"], {
      stdout: out.stdout,
      isTty: false,
      provider,
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      stdin: scriptedLines([
        "make the terminal chat faster",
        "/retry",
        "/again --json",
        "/exit"
      ])
    });

    const text = out.text();
    expect(text).toContain("retry recovery: queued fresh attempt from turn 1");
    expect(text).toContain("target  make the terminal chat faster");
    expect(text).toContain("session x7-retry-last ended (2 turns)");
    const retryLine = text.split("\n").find((line) => line.startsWith("{\"retry\":"));
    expect(retryLine, "a /again JSON preview line was emitted").toBeDefined();
    const parsed = JSON.parse(retryLine!) as {
      retry: {
        protocol: string;
        command: string;
        invokedAs: string;
        ok: boolean;
        status: string;
        replay: { turn: number; chars: number; excerpt: string; promptIncluded: boolean };
        execution: { modelTurn: boolean; pendingTurnQueued: boolean; historyMutation: string };
      };
    };
    expect(parsed.retry).toMatchObject({
      protocol: "omega-chat-retry/v0",
      command: "/retry",
      invokedAs: "/again",
      ok: true,
      status: "preview",
      replay: {
        turn: 2,
        chars: "make the terminal chat faster".length,
        excerpt: "make the terminal chat faster",
        promptIncluded: false
      },
      execution: {
        modelTurn: false,
        pendingTurnQueued: false,
        historyMutation: "append-new-attempt"
      }
    });
    expect(provider.userInputs).toEqual([
      "make the terminal chat faster",
      "make the terminal chat faster"
      ]);
    });

  it("/last shows the latest assistant response without becoming another model turn", async () => {
    const provider = new InputCapturingProvider();
    const out = capture();
    await chatCommand(["--model", "fixture-capture", "--session", "x7-last-response", "--project", "acme"], {
      stdout: out.stdout,
      isTty: false,
      provider,
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      stdin: scriptedLines([
        "summarize the release",
        "/last",
        "/response --json",
        "/exit"
      ])
    });

    const text = out.text();
    expect(text).toContain("last assistant response (turn 1, 2 chars):");
    expect(text).toContain("\nok\n");
    const lastLine = text.split("\n").find((line) => line.startsWith("{\"lastResponse\":"));
    expect(lastLine, "a /response JSON line was emitted").toBeDefined();
    const parsed = JSON.parse(lastLine!) as {
      lastResponse: {
        protocol: string;
        command: string;
        invokedAs: string;
        ok: boolean;
        status: string;
        assistant: { historyIndex: number; turn: number; chars: number; contentIncluded: boolean; content: string };
        execution: { modelTurn: boolean; pendingTurnQueued: boolean };
      };
    };
    expect(parsed.lastResponse).toMatchObject({
      protocol: "omega-chat-last-response/v0",
      command: "/last",
      invokedAs: "/response",
      ok: true,
      status: "available",
      assistant: {
        historyIndex: 2,
        turn: 1,
        chars: 2,
        contentIncluded: true,
        content: "ok"
      },
      execution: {
        modelTurn: false,
        pendingTurnQueued: false
      }
    });
    expect(provider.userInputs).toEqual(["summarize the release"]);
  });

    it("external platform parity commands emit guidance receipts without becoming model turns", async () => {
      const provider = new InputCapturingProvider();
    const out = capture();
    await chatCommand(["--model", "fixture-capture", "--session", "x7-external-platform", "--project", "acme"], {
      stdout: out.stdout,
      isTty: false,
      provider,
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      stdin: scriptedLines([
        "/platforms --status external-action-required --json",
        "/platforms --parity --coverage native-alias --json",
        "/desktop --json",
        "/app now --json",
        "/batch migrate renderer --json",
        "/rc --json",
        "/exit"
      ])
    });

    const inventoryLine = out.text()
      .split("\n")
      .find((line) => line.startsWith("{\"externalPlatformInventory\":"));
    expect(JSON.parse(inventoryLine!) as unknown).toEqual({
      externalPlatformInventory: expect.objectContaining({
        protocol: "omega-chat-external-platform-inventory/v0",
        status: "filtered",
        filters: { capabilityStatus: "external-action-required" },
        safety: expect.objectContaining({ noModelTurn: true, noShell: true, noNetwork: true, noWrites: true }),
        commands: expect.arrayContaining([
          expect.objectContaining({ command: "/chrome" })
        ])
      })
    });
    const parityLine = out.text()
      .split("\n")
      .find((line) => line.startsWith("{\"externalPlatformParity\":"));
    expect(JSON.parse(parityLine!) as unknown).toEqual({
      externalPlatformParity: expect.objectContaining({
        protocol: "omega-chat-external-platform-command-parity/v0",
        status: "filtered",
        missing: expect.any(Number),
        filters: { coverage: "native-alias" },
        rows: [
          expect.objectContaining({ externalCommand: "/add-dir", omegaCommand: "/sandbox-add-read-dir <path>", coverage: "native-alias" }),
          expect.objectContaining({ externalCommand: "/memories", omegaCommand: "/memory --json", coverage: "native-alias" }),
          expect.objectContaining({ externalCommand: "/rename", omegaCommand: "/title <title|clear>", coverage: "native-alias" }),
          expect.objectContaining({ externalCommand: "/stats", omegaCommand: "/usage --json", coverage: "native-alias" })
        ],
        safety: expect.objectContaining({ noRuntimeFetch: true, noModelTurn: true, noNetwork: true, noWrites: true })
      })
    });
    const receipts = out.text()
      .split("\n")
      .filter((line) => line.startsWith("{\"externalPlatform\":"))
      .map((line) => JSON.parse(line) as {
        externalPlatform: {
          protocol: string;
          command: string;
          invokedAs: string;
          requestedArgs: string[];
          boundary: { modelTurn: boolean; runsShell: boolean; network: boolean; readsSecrets: boolean };
        };
      });
    expect(receipts.map((entry) => entry.externalPlatform)).toEqual([
      expect.objectContaining({
        protocol: "omega-chat-external-platform/v0",
        command: "/desktop",
        invokedAs: "/desktop",
        boundary: expect.objectContaining({ modelTurn: false, runsShell: false, network: false, readsSecrets: false })
      }),
      expect.objectContaining({
        command: "/remote-control",
        invokedAs: "/rc",
        boundary: expect.objectContaining({ modelTurn: false })
      })
    ]);
    const error = out.text()
      .split("\n")
      .find((line) => line.startsWith("{\"commandError\":") && line.includes("/app now --json"));
    expect(JSON.parse(error!) as unknown).toEqual({
      commandError: expect.objectContaining({
        protocol: "omega-chat-command-error/v0",
        token: "/app",
        reason: "invalid-arguments",
        args: "now --json"
      })
    });
    expect(out.text()).toContain("Command not run: /batch needs hosted backend support");
    expect(out.text()).toContain("Status: not available in this release; compatibility inventory only");
    expect(out.text()).toContain("Requested args preserved for you: migrate renderer --json");
    expect(out.text()).toContain("Inspect: /platforms batch --json");
    expect(provider.userInputs).toEqual([]);
    expect(provider.lastUserInput).toBe("");
  });

  it("/terminal-setup emits terminal onboarding status without becoming a model turn", async () => {
    const provider = new InputCapturingProvider();
    const out = capture();
    // OT-FIX-TUI-2: line mode refuses `/keymap vim` (no vim editing); the keymap preference comes from
    // the chat config's terminalPreferences, which is what /terminal-setup then reports.
    mkdirSync(path.join(workspace, ".omega-home"), { recursive: true });
    writeFileSync(path.join(workspace, ".omega-home", "config.json"), JSON.stringify({ terminalPreferences: { keymap: "vim" } }));
    await chatCommand(["--model", "fixture-capture", "--session", "x7-terminal-setup"], {
      stdout: out.stdout,
      isTty: false,
      env: {
        OMEGA_HOME: path.join(workspace, ".omega-home"),
        SHELL: "/bin/zsh",
        TERM: "xterm-256color",
        COLORTERM: "truecolor",
        TERM_PROGRAM: "Apple_Terminal"
      } as NodeJS.ProcessEnv,
      provider,
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      stdin: scriptedLines(["/theme plain", "/terminal-setup", "/terminal-setup --json", "/exit"])
    });
    const text = out.text();
    // Legibility overhaul: the human /terminal-setup card is a short plain-words summary; the
    // machine detail stays behind --json.
    expect(text).toContain("Terminal setup");
    expect(text).toContain("Shell: zsh · theme plain · keymap vim");
    expect(text).toContain("Nothing was changed by this command. Details: /terminal-setup --json");
    expect(text).toContain('"keymap":"vim"'); // the config's preference, in the --json receipt
    expect(text).toContain("omega setup");
    expect(text).toContain("/setup verify --json");
    const terminalLine = text.split("\n").find((line) => line.startsWith("{\"terminalSetup\":"));
    expect(terminalLine, "a /terminal-setup JSON line was emitted").toBeDefined();
    const parsed = JSON.parse(terminalLine!) as {
      terminalSetup: {
        protocol: string;
        status: string;
        terminal: { isTty: boolean; usingReadline: boolean; shellName?: string; term?: string; colorTerm?: string; termProgram?: string };
        rendering: { rich: boolean; theme: string; rawMode: boolean; statusline: boolean };
        input: { keymap: string; vimMode: boolean; restoredHistoryEntries: number };
        activity: {
          protocol: string;
          command: string;
          aliases: string[];
          indicator: { enabled: boolean; rendering: string; frameSequence: string[]; clearsBeforeStreamingText: boolean };
          phases: string[];
          states: string[];
          activeTurnInput: { stopCommands: string[]; commandOnlySlashDrainsAfterTurn: boolean; promptTextQueuesAfterTurn: boolean };
          safety: { modelTurn: boolean; runsShell: boolean; writes: boolean };
        };
        actions: {
          protocol: string;
          command: string;
          aliases: string[];
          footer: string;
          commands: string[];
          safety: { modelTurn: boolean; runsShell: boolean; writes: boolean; liveNetwork: boolean };
        };
        safety: { receiptOnly: boolean; commandExecution: boolean; writes: boolean; startsServer: boolean; readsSecrets: boolean; modelTurn: boolean };
        commands: { bootstrap: string[]; verify: string[]; tune: string[]; help: string[] };
        commandReference: { protocol: string; setupCommands: string[]; preferenceCommands: string[]; safeNextCommands: string[] };
        setupCommandReference: { protocol: string; proofCommands: string[]; routeInspectionCommands: string[]; nextEntrypoints: string[] };
        next: string[];
      };
    };
    expect(parsed.terminalSetup.protocol).toBe("omega-chat-terminal-setup/v0");
    expect(parsed.terminalSetup.status).toBe("non-interactive");
    expect(parsed.terminalSetup.terminal).toEqual(expect.objectContaining({
      isTty: false,
      usingReadline: false,
      shellName: "zsh",
      term: "xterm-256color",
      colorTerm: "truecolor",
      termProgram: "Apple_Terminal"
    }));
    expect(parsed.terminalSetup.rendering).toEqual(expect.objectContaining({ rich: false, theme: "plain", rawMode: false, statusline: true }));
    expect(parsed.terminalSetup.input).toEqual({ keymap: "vim", vimMode: true, restoredHistoryEntries: 0 });
    expect(parsed.terminalSetup.activity).toMatchObject({
      protocol: "omega-chat-terminal-activity/v0",
      command: "/activity --json",
      aliases: ["/loading", "/working"],
      indicator: {
        enabled: false,
        rendering: "transient-single-line",
        frameSequence: ["-", "\\", "|", "/"],
        clearsBeforeStreamingText: true
      },
      phases: ["waiting", "thinking", "tool", "composing", "retrying", "blocked"],
      states: ["queued", "running", "streaming", "blocked"],
      activeTurnInput: {
        stopCommands: ["/stop", "/cancel"],
        commandOnlySlashDrainsAfterTurn: true,
        promptTextQueuesAfterTurn: true
      },
      safety: { modelTurn: false, runsShell: false, writes: false }
    });
    expect(parsed.terminalSetup.actions).toMatchObject({
      protocol: "omega-chat-terminal-actions/v0",
      command: "/actions --json",
      aliases: ["/shortcuts", "/after-turn"],
      footer: "Next: /copy | /last | /now | /diff | /test [command] | /release checklist | /handoff | /actions",
      commands: ["/copy", "/last", "/now --json", "/diff --json", "/test [command]", "/release checklist --json", "/handoff --json"],
      safety: { modelTurn: false, runsShell: false, writes: false, liveNetwork: false }
    });
    expect(parsed.terminalSetup.safety).toEqual({
      receiptOnly: true,
      commandExecution: false,
      writes: false,
      startsServer: false,
      readsSecrets: false,
      liveNetwork: false,
      modelTurn: false
    });
    expect(parsed.terminalSetup.commands.bootstrap).toEqual(expect.arrayContaining(["/setup wizard", "/setup bootstrap --json", "/setup questions --json", "/setup plan --answers .omega/setup.answers.json --json"]));
    expect(parsed.terminalSetup.commands.help).toEqual(expect.arrayContaining(["/quickstart", "/activity --json", "/actions --json", "/instructions --json", "/setup next --json", "/onboarding --json", "/onboard --json"]));
    expect(parsed.terminalSetup.next[0]).toBe("/instructions --json");
    expect(parsed.terminalSetup.commands.verify).toContain("/setup check --json");
    expect(parsed.terminalSetup.commands.verify).toContain("/setup progress --json");
    expect(parsed.terminalSetup.commands.tune).toContain("/statusline on|off");
    expect(parsed.terminalSetup.commandReference).toMatchObject({
      protocol: "omega-chat-terminal-command-reference/v0",
      setupCommands: ["/terminal-setup --json", "/shell-setup --json"],
      safeNextCommands: ["/terminal-setup --json", "/commands --category operator --json", "/help operator"]
    });
    expect(parsed.terminalSetup.setupCommandReference).toMatchObject({
      protocol: "omega-chat-setup-command-reference/v0",
      nextEntrypoints: ["/setup next --json", "/onboarding --json", "/onboard --json"],
      proofCommands: expect.arrayContaining([
        "/setup next --json",
        "/onboarding --json",
        "/onboard --json",
        "/setup progress --json",
        "/setup questions --json",
        "/setup plan --json",
        "/setup bootstrap --json",
        "/setup verify --json",
        "/setup smoke --json",
        "/setup wizard"
      ]),
      routeInspectionCommands: expect.arrayContaining([
        "/setup next --json",
        "/onboarding --json",
        "/onboard --json",
        "/setup progress --json",
        "/setup questions --json",
        "/setup plan --json",
        "/setup bootstrap --json",
        "/setup verify --json",
        "/setup smoke --json"
      ])
    });
    expect(parsed.terminalSetup.next).toContain("/setup progress --json");
    expect(provider.lastUserInput).toBe("");
  });

  it("/terminal-setup --json reports restored input-history entries after resume", async () => {
    const sessionStore = new InMemoryDurableRunStore();
    const firstProvider = new InputCapturingProvider();
    const firstOut = capture();
    await chatCommand(["--model", "fixture-capture", "--session", "x7-terminal-history"], {
      stdout: firstOut.stdout,
      isTty: false,
      provider: firstProvider,
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore,
      stdin: scriptedLines(["first prompt", "second prompt", "/exit"])
    });
    expect(firstProvider.userInputs).toEqual(["first prompt", "second prompt"]);

    const resumedProvider = new InputCapturingProvider();
    const resumedOut = capture();
    await chatCommand(["--model", "fixture-capture", "--session", "x7-terminal-history"], {
      stdout: resumedOut.stdout,
      isTty: false,
      provider: resumedProvider,
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore,
      stdin: scriptedLines(["/terminal-setup --json", "/exit"])
    });

    const line = resumedOut.text().split("\n").find((entry) => entry.startsWith("{\"terminalSetup\":"));
    expect(line, "a /terminal-setup JSON line was emitted").toBeDefined();
    const parsed = JSON.parse(line!) as { terminalSetup: { input: { restoredHistoryEntries: number } } };
    expect(parsed.terminalSetup.input.restoredHistoryEntries).toBe(2);
    expect(resumedOut.text()).toContain("2 turns restored");
    expect(resumedProvider.lastUserInput).toBe("");
  });

  it("/login and /logout expose auth guidance without mutating credentials or becoming model turns", async () => {
    const provider = new InputCapturingProvider();
    const out = capture();
    await chatCommand(["--model", "fixture-capture", "--backend", "echo", "--session", "x7-login"], {
      stdout: out.stdout,
      isTty: false,
      provider,
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      stdin: scriptedLines([
        "/login anthropic --api-key",
        "/login --json anthropic --json --api-key --json",
        "/login --json",
        "/logout --json",
        "/exit"
      ])
    });
    const text = out.text();
    // Legibility overhaul: the human /login card is plain words; credential-boundary detail stays in --json.
    expect(text).toContain("Log in — connect an AI model");
    expect(text).toContain("omega login anthropic --api-key");
    expect(text).toContain("omega auth login --anthropic --api-key");
    expect(text).toContain("Then restart chat — it picks up the new sign-in when it starts.");
    const authLines = text.split("\n").filter((line) => line.startsWith("{\"auth\":"));
    expect(authLines).toHaveLength(3);
    const loginWithArgsParsed = JSON.parse(authLines[0]!) as {
      auth: {
        action: string;
        requestedArgs: string[];
        commands: { login: string };
      };
    };
    expect(loginWithArgsParsed.auth.action).toBe("login");
    expect(loginWithArgsParsed.auth.requestedArgs).toEqual(["anthropic", "--json", "--api-key"]);
    expect(loginWithArgsParsed.auth.commands.login).toBe("omega login anthropic --json --api-key");
    const loginParsed = JSON.parse(authLines[1]!) as {
      auth: {
        protocol: string;
        action: string;
        current: { provider: string; model: string; backend?: string };
        boundary: { chatMutatesCredentials: boolean; readsSecrets: boolean; modelTurn: boolean; restartRequired: boolean };
        requestedArgs: string[];
        commands: { status: string; login: string; logout: string | null; smoke: string[]; restart: string[] };
        next: string[];
      };
    };
    expect(loginParsed.auth.protocol).toBe("omega-chat-auth/v0");
    expect(loginParsed.auth.action).toBe("login");
    // OMEGA-QA-034 — the receipt states whether this backend holds an account at all, so /logout
    // can stop prescribing a credential revoke for a local backend that has none. The field is
    // `credentialPosture`, not `credentials`: QA-0208 found the TUI's JSON view rendering
    // `"credentials":"[redacted]"`, because the redaction layer presumes a field of that name holds
    // key material. A posture field must not be named as if it holds the credential.
    expect(loginParsed.auth.current).toEqual({
      provider: "fixture-capture", model: "fixture-capture", backend: "echo", credentialPosture: "credential-free"
    });
    expect(loginParsed.auth.boundary).toEqual({ chatMutatesCredentials: false, readsSecrets: false, modelTurn: false, restartRequired: true });
    expect(loginParsed.auth.requestedArgs).toEqual([]);
    expect(loginParsed.auth.commands.status).toBe("omega auth status");
    expect(loginParsed.auth.commands.login).toBe("omega login");
    expect(loginParsed.auth.commands.smoke).toContain("/setup smoke --json");
    // OMEGA-QA-034, the JSON half. This session runs `--backend echo`, which the receipt above
    // reports as credential-free. These two expectations previously pinned the DEFECT: a restart
    // into Anthropic and an `omega auth logout`, both offered for an account that does not exist,
    // which is exactly what the defect filed. They now pin the absence, and the reason for it.
    expect(loginParsed.auth.commands.restart).toEqual([]);
    const logoutParsed = JSON.parse(authLines[2]!) as {
      auth: {
        action: string;
        commands: { logout: string | null; restart: string[] };
        credentialActionsUnavailable?: string;
        next: string[];
      };
    };
    expect(logoutParsed.auth.action).toBe("logout");
    expect(logoutParsed.auth.commands.logout).toBeNull();
    expect(logoutParsed.auth.commands.restart).toEqual([]);
    expect(String(logoutParsed.auth.credentialActionsUnavailable)).toContain("no sign-in to end");
    // The receipt as a whole no longer proposes a credential revoke anywhere.
    expect(authLines[2]!).not.toContain("omega auth logout");
    expect(logoutParsed.auth.next).toContain("start a new chat process");
    expect(provider.lastUserInput).toBe("");
  });

  it("/bug records a local bug receipt without external send or model turn", async () => {
    const provider = new InputCapturingProvider();
    const out = capture();
    await chatCommand(["--model", "fixture-capture", "--session", "x7-bug", "--project", "bug-proj"], {
      stdout: out.stdout,
      isTty: false,
      provider,
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      stdin: scriptedLines([
        "/bug parser freezes --json on five-year setup --json",
        "/bug",
        "/exit"
      ])
    });
    const text = out.text();
    const bugLine = text.split("\n").find((line) => line.startsWith("{\"bug\":"));
    expect(bugLine, "a /bug JSON line was emitted").toBeDefined();
    const parsed = JSON.parse(bugLine!) as {
      bug: {
        protocol: string;
        status: string;
        report: { id?: string; summary?: string; feedbackId?: string };
        session: { id: string; project: string; workspace: string };
        runtime: { model: string; provider: string; turns: number; historyMessages: number };
        boundary: { sentExternally: boolean; modelTurn: boolean; readsSecrets: boolean };
        commands: { inspect: string[]; issueTracker: string };
        next: string[];
      };
    };
    expect(parsed.bug.protocol).toBe("omega-chat-bug/v0");
    expect(parsed.bug.status).toBe("recorded");
    expect(parsed.bug.report).toEqual(expect.objectContaining({
      id: "bug-fb-1",
      feedbackId: "fb-1",
      summary: "parser freezes --json on five-year setup"
    }));
    expect(parsed.bug.session).toEqual(expect.objectContaining({ id: "x7-bug", project: "bug-proj" }));
    expect(parsed.bug.runtime).toEqual({ model: "fixture-capture", provider: "fixture-capture", turns: 0, historyMessages: 0 });
    expect(parsed.bug.boundary).toEqual({ sentExternally: false, modelTurn: false, readsSecrets: false });
    expect(parsed.bug.commands.inspect).toContain("/handoff --json");
    expect(parsed.bug.commands.issueTracker).toContain("issue tracker");
    expect(text).toContain("status       : needs-summary");
    expect(provider.lastUserInput).toBe("");
  });

  it("/pr-comments emits PR review inspection commands without shell, network, or model turn", async () => {
    const provider = new InputCapturingProvider();
    const out = capture();
    await chatCommand(["--model", "fixture-capture", "--session", "x7-pr-comments", "--project", "pr-proj"], {
      stdout: out.stdout,
      isTty: false,
      provider,
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      stdin: scriptedLines([
        "/pr-comments 123 --json",
        "/pr-comments 123 extra --json",
        "/pr-comments",
        "/exit"
      ])
    });
    const text = out.text();
    expect(text).toContain("pr comments:");
    expect(text).toContain("gh pr view --comments");
    const prLine = text.split("\n").find((line) => line.startsWith("{\"prComments\":"));
    expect(prLine, "a /pr-comments JSON line was emitted").toBeDefined();
    const parsed = JSON.parse(prLine!) as {
      prComments: {
        protocol: string;
        status: string;
        request: { ref?: string; source: string };
        session: { id: string; project: string; workspace: string };
        runtime: { model: string; provider: string };
        safety: { runsShell: boolean; fetchesNetwork: boolean; readsSecrets: boolean; modelTurn: boolean };
        commands: { comments: string; reviewThreads: string; checks: string; diff: string; localReview: string[] };
        inspectionPlan: {
          liveExecutionSupportedNow: boolean;
          ghCommands: Array<{ id: string; classification: string; executesNow: boolean; liveExecutionSupportedNow: boolean }>;
          expectedJsonFields: { reviewThreads: string[] };
        };
        executionPlan: {
          status: string;
          liveExecutionSupportedNow: boolean;
          executesGhCommandsNow: boolean;
          executesLocalReviewCommandsNow: boolean;
          shellCommands: string[];
          networkRequests: string[];
          secretReads: string[];
          workspaceWrites: string[];
        };
        next: string[];
      };
    };
    expect(parsed.prComments.protocol).toBe("omega-chat-pr-comments/v0");
    expect(parsed.prComments.status).toBe("guidance");
    expect(parsed.prComments.request).toEqual({ ref: "123", source: "explicit-ref" });
    expect(parsed.prComments.session).toEqual(expect.objectContaining({ id: "x7-pr-comments", project: "pr-proj" }));
    expect(parsed.prComments.runtime).toEqual({ model: "fixture-capture", provider: "fixture-capture" });
    expect(parsed.prComments.safety).toEqual({ runsShell: false, fetchesNetwork: false, readsSecrets: false, modelTurn: false });
    expect(parsed.prComments.commands.comments).toBe("gh pr view 123 --comments");
    expect(parsed.prComments.commands.reviewThreads).toBe("gh pr view 123 --json comments,reviews,reviewThreads");
    expect(parsed.prComments.commands.checks).toBe("gh pr checks 123");
    expect(parsed.prComments.commands.diff).toBe("gh pr diff 123");
    expect(parsed.prComments.commands.localReview).toEqual(expect.arrayContaining(["/review", "/handoff --json"]));
    expect(parsed.prComments.inspectionPlan.liveExecutionSupportedNow).toBe(false);
    expect(parsed.prComments.inspectionPlan.ghCommands).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: "reviewThreads", classification: "structured-review-threads", executesNow: false, liveExecutionSupportedNow: false }),
      expect.objectContaining({ id: "checks", classification: "ci-check-status", executesNow: false, liveExecutionSupportedNow: false }),
      expect.objectContaining({ id: "diff", classification: "pull-request-diff", executesNow: false, liveExecutionSupportedNow: false })
    ]));
    expect(parsed.prComments.inspectionPlan.expectedJsonFields.reviewThreads).toEqual(["comments", "reviews", "reviewThreads"]);
    expect(parsed.prComments.executionPlan).toEqual(expect.objectContaining({
      status: "not-supported",
      liveExecutionSupportedNow: false,
      executesGhCommandsNow: false,
      executesLocalReviewCommandsNow: false,
      shellCommands: [],
      networkRequests: [],
      secretReads: [],
      workspaceWrites: []
    }));
    expect(parsed.prComments.next).toEqual(expect.arrayContaining(["/review", "/bug"]));
    const errorLine = text.split("\n").find((line) => line.startsWith("{\"commandError\":"));
    expect(errorLine, "a /pr-comments invalid-args JSON line was emitted").toBeDefined();
    expect(JSON.parse(errorLine!) as unknown).toEqual({
      commandError: expect.objectContaining({
        protocol: "omega-chat-command-error/v0",
        input: "/pr-comments 123 extra --json",
        token: "/pr-comments",
        reason: "unexpected-arguments",
        args: "123 extra --json",
        detail: "expected zero or one PR ref"
      })
    });
    expect(provider.lastUserInput).toBe("");
  });

  it("/help can filter commands and /commands --json emits a typed command inventory", async () => {
    // TUI-B09 (X19): the release and framework commands this test covers are listed only for maintainers.
    vi.stubEnv("OMEGA_MAINTAINER", "1");
    onTestFinished(() => { vi.unstubAllEnvs(); });
    const provider = new InputCapturingProvider();
    const out = capture();
    await chatCommand(["--model", "fixture-capture", "--session", "x7-help-search"], {
      stdout: out.stdout,
      isTty: false,
      provider,
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
        stdin: scriptedLines(["/help prompt templates", "/commands prompt templates --json", "/commands /reliability --json", "/commands /style --json", "/commands /shell-setup --json", "/commands /signin --json", "/commands /share --json", "/commands /report-bug --json", "/commands /pr_comments --json", "/commands /compact --json", "/commands /models --json", "/commands /review --json", "/commands model-workflow --json", "/commands \"Local Components\" --json", "/help \"Local Components\" --json", "/commands \"/release\" --json", "/commands --json", "/commands --all --json", "/exit"])
    });
    const text = out.text();
    expect(text).toContain('Commands matching "prompt templates"');
    expect(text).toContain("/prompts");
    expect(text).not.toContain("  /run");
    const commandsLine = text.split("\n").find((line) => line.startsWith("{\"commands\":") && line.includes("omega-chat-commands/v0"));
    expect(commandsLine, "a /commands JSON line was emitted").toBeDefined();
    const parsed = JSON.parse(commandsLine!) as {
      commands: {
        protocol: string;
        query: string;
        count: number;
        total: number;
        coverage: {
          protocol: string;
          status: string;
          inventory: { total: number; visible: number };
          aliases: { total: number; visible: number };
          acceptsArgs: { total: number; visible: number };
          commandOnly: { total: number; visible: number };
          modelBacked: { total: number; visible: number };
          filters: { query?: string };
          categories: Array<{ id: string; label: string; total: number; visible: number }>;
          effects: Array<{ id: string; label: string; total: number; visible: number }>;
          sources: Array<{ id: string; label: string; total: number; visible: number }>;
          next: string[];
        };
        categories: Array<{ id: string; label: string; count: number }>;
        rows: Array<{ name: string; aliases: string[]; summary: string; usage: string; acceptsArgs: boolean; source: string; category: string; categoryLabel: string; turnEffect: string }>;
      };
    };
    expect(parsed.commands.protocol).toBe("omega-chat-commands/v0");
    expect(parsed.commands.query).toBe("prompt templates");
    expect(parsed.commands.count).toBeGreaterThan(0);
    expect(parsed.commands.count).toBeLessThan(parsed.commands.total);
    expect(parsed.commands.categories).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: "capabilities", label: "Capabilities and MCP" })
    ]));
    expect(parsed.commands.coverage.protocol).toBe("omega-chat-command-coverage/v0");
    expect(parsed.commands.coverage.status).toBe("filtered");
    expect(parsed.commands.coverage.inventory).toEqual({ total: parsed.commands.total, visible: parsed.commands.count });
    expect(parsed.commands.coverage.filters).toEqual({ query: "prompt templates" });
    expect(parsed.commands.coverage.categories).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: "capabilities", label: "Capabilities and MCP", visible: expect.any(Number) })
    ]));
    expect(parsed.commands.coverage.effects.reduce((total, effect) => total + effect.visible, 0)).toBe(parsed.commands.count);
    expect(parsed.commands.coverage.commandOnly.visible + parsed.commands.coverage.modelBacked.visible).toBe(parsed.commands.count);
    expect(parsed.commands.coverage.next).toEqual(expect.arrayContaining([
      "/home",
      "/quickstart",
      "/commands --json",
      "/help <query>",
      "/actions --json"
    ]));
    expect(parsed.commands.rows).toEqual(expect.arrayContaining([
      expect.objectContaining({
        name: "/prompts",
        acceptsArgs: true,
        source: "builtin",
        category: "capabilities",
        categoryLabel: "Capabilities and MCP",
        turnEffect: "command-only",
        usage: expect.stringContaining("/prompts get|show <name>")
      })
    ]));
    expect(parsed.commands.rows.some((row) => row.name === "/run")).toBe(false);
    const fullInventoryLine = text.split("\n").find((line) =>
      line.startsWith("{\"commands\":") &&
      line.includes("\"omega-chat-command-coverage/v0\",\"status\":\"complete\"")
    );
    expect(fullInventoryLine, "a complete /commands --json inventory coverage line was emitted").toBeDefined();
    const fullInventory = JSON.parse(fullInventoryLine!) as {
      commands: {
        count: number;
        total: number;
        coverage: {
          status: string;
          inventory: { total: number; visible: number };
          aliases: { total: number; visible: number };
          acceptsArgs: { total: number; visible: number };
          commandOnly: { total: number; visible: number };
          modelBacked: { total: number; visible: number };
          sources: Array<{ id: string; total: number; visible: number }>;
          categories: Array<{ id: string; total: number; visible: number }>;
          effects: Array<{ id: string; total: number; visible: number }>;
          next: string[];
        };
      };
    };
    expect(fullInventory.commands.count).toBe(fullInventory.commands.total);
    expect(fullInventory.commands.coverage.status).toBe("complete");
    expect(fullInventory.commands.coverage.inventory).toEqual({
      total: fullInventory.commands.total,
      visible: fullInventory.commands.count
    });
    expect(fullInventory.commands.coverage.aliases.total).toBeGreaterThan(0);
    expect(fullInventory.commands.coverage.acceptsArgs.total).toBeGreaterThan(0);
    expect(fullInventory.commands.coverage.commandOnly.total + fullInventory.commands.coverage.modelBacked.total).toBe(fullInventory.commands.total);
    expect(fullInventory.commands.coverage.sources.reduce((total, source) => total + source.total, 0)).toBe(fullInventory.commands.total);
    expect(fullInventory.commands.coverage.categories.reduce((total, category) => total + category.total, 0)).toBe(fullInventory.commands.total);
    expect(fullInventory.commands.coverage.effects.reduce((total, effect) => total + effect.total, 0)).toBe(fullInventory.commands.total);
    expect(fullInventory.commands.coverage.sources).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: "builtin", total: expect.any(Number), visible: expect.any(Number) }),
      expect.objectContaining({ id: "extension", total: expect.any(Number), visible: expect.any(Number) })
    ]));
    expect(fullInventory.commands.coverage.next).toEqual(expect.arrayContaining([
      "/home",
      "/quickstart",
      "/commands --json",
      "/help <query>",
      "/actions --json",
      "/commands --category workflow --json",
      "/commands --effect model-turn --json"
    ]));
    const aliasLine = text.split("\n").find((line) => line.startsWith("{\"commands\":") && line.includes("\"/reliability\""));
    expect(aliasLine, "a /commands JSON line matching an alias was emitted").toBeDefined();
    const aliasParsed = JSON.parse(aliasLine!) as {
      commands: {
        query: string;
        rows: Array<{ name: string; aliases: string[]; usage: string; acceptsArgs: boolean; category: string; turnEffect: string }>;
      };
    };
    expect(aliasParsed.commands.query).toBe("/reliability");
    expect(aliasParsed.commands.rows).toEqual([
      expect.objectContaining({ name: "/health", aliases: ["/reliability"], acceptsArgs: false, category: "capabilities" })
    ]);
    const styleLine = text.split("\n").find((line) => line.startsWith("{\"commands\":") && line.includes("\"/style\""));
    expect(styleLine, "a /commands JSON line matching the output-style alias was emitted").toBeDefined();
    const styleParsed = JSON.parse(styleLine!) as {
      commands: {
        query: string;
        rows: Array<{ name: string; aliases: string[]; acceptsArgs: boolean; category: string }>;
      };
    };
    expect(styleParsed.commands.query).toBe("/style");
    expect(styleParsed.commands.rows).toEqual([
      expect.objectContaining({ name: "/output-style", aliases: ["/style"], acceptsArgs: true, category: "operator" })
    ]);
    const shellSetupLine = text.split("\n").find((line) => line.startsWith("{\"commands\":") && line.includes("\"/shell-setup\""));
    expect(shellSetupLine, "a /commands JSON line matching the terminal-setup alias was emitted").toBeDefined();
    const shellSetupParsed = JSON.parse(shellSetupLine!) as {
      commands: {
        query: string;
        rows: Array<{ name: string; aliases: string[]; acceptsArgs: boolean; category: string }>;
      };
    };
    expect(shellSetupParsed.commands.query).toBe("/shell-setup");
    expect(shellSetupParsed.commands.rows).toEqual([
      expect.objectContaining({ name: "/terminal-setup", aliases: ["/shell-setup"], acceptsArgs: true, category: "setup" })
    ]);
    const signinLine = text.split("\n").find((line) => line.startsWith("{\"commands\":") && line.includes("\"/signin\""));
    expect(signinLine, "a /commands JSON line matching the login alias was emitted").toBeDefined();
    const signinParsed = JSON.parse(signinLine!) as {
      commands: {
        query: string;
        rows: Array<{ name: string; aliases: string[]; acceptsArgs: boolean; category: string }>;
      };
    };
    expect(signinParsed.commands.query).toBe("/signin");
    expect(signinParsed.commands.rows).toEqual([
      expect.objectContaining({ name: "/login", aliases: ["/signin", "/auth"], acceptsArgs: true, category: "setup" })
    ]);
    const shareLine = text.split("\n").find((line) => line.startsWith("{\"commands\":") && line.includes("\"/share\""));
    expect(shareLine, "a /commands JSON line for /share was emitted").toBeDefined();
    const shareParsed = JSON.parse(shareLine!) as {
      commands: { rows: Array<{ name: string; aliases: string[]; acceptsArgs: boolean; category: string }> };
    };
    // /share is its own command (a redacted local page and link); feedback is /feedback.
    expect(shareParsed.commands.rows).toEqual([
      expect.objectContaining({ name: "/share", aliases: [], acceptsArgs: true, category: "session" })
    ]);
    const reportBugLine = text.split("\n").find((line) => line.startsWith("{\"commands\":") && line.includes("\"/report-bug\""));
    expect(reportBugLine, "a /commands JSON line matching the bug alias was emitted").toBeDefined();
    const reportBugParsed = JSON.parse(reportBugLine!) as {
      commands: {
        query: string;
        rows: Array<{ name: string; aliases: string[]; acceptsArgs: boolean; category: string }>;
      };
    };
    expect(reportBugParsed.commands.query).toBe("/report-bug");
    expect(reportBugParsed.commands.rows).toEqual([
      expect.objectContaining({ name: "/bug", aliases: ["/report-bug"], acceptsArgs: true, category: "operator" })
    ]);
    const prCommentsLine = text.split("\n").find((line) => line.startsWith("{\"commands\":") && line.includes("\"/pr_comments\""));
    expect(prCommentsLine, "a /commands JSON line matching the pr-comments alias was emitted").toBeDefined();
    const prCommentsParsed = JSON.parse(prCommentsLine!) as {
      commands: {
        query: string;
        rows: Array<{ name: string; aliases: string[]; acceptsArgs: boolean; category: string }>;
      };
    };
    expect(prCommentsParsed.commands.query).toBe("/pr_comments");
    expect(prCommentsParsed.commands.rows).toEqual([
      expect.objectContaining({ name: "/pr-comments", aliases: ["/pr_comments", "/review-comments"], acceptsArgs: true, category: "workflow" })
    ]);
    const compactLine = text.split("\n").find((line) => line.startsWith("{\"commands\":") && line.includes("\"query\":\"/compact\""));
    expect(compactLine, "a /commands JSON line matching compact was emitted").toBeDefined();
    const compactParsed = JSON.parse(compactLine!) as {
      commands: {
        query: string;
        rows: Array<{ name: string; aliases: string[]; acceptsArgs: boolean; category: string }>;
      };
    };
    expect(compactParsed.commands.query).toBe("/compact");
    expect(compactParsed.commands.rows).toEqual([
      expect.objectContaining({ name: "/compact", aliases: ["/compress"], acceptsArgs: true, category: "context", usage: expect.stringContaining("/compact"), turnEffect: "model-workflow" })
    ]);
    const modelsLine = text.split("\n").find((line) => line.startsWith("{\"commands\":") && line.includes("\"query\":\"/models\""));
    expect(modelsLine, "a /commands JSON line matching models was emitted").toBeDefined();
    const modelsParsed = JSON.parse(modelsLine!) as {
      commands: {
        query: string;
        rows: Array<{ name: string; aliases: string[]; usage: string; acceptsArgs: boolean; category: string; turnEffect: string }>;
      };
    };
    expect(modelsParsed.commands.query).toBe("/models");
    expect(modelsParsed.commands.rows).toEqual([
      expect.objectContaining({ name: "/models", aliases: [], acceptsArgs: true, category: "core", usage: "/models [--json]", turnEffect: "command-only" })
    ]);
    const reviewLine = text.split("\n").find((line) => line.startsWith("{\"commands\":") && line.includes("\"query\":\"/review\""));
    expect(reviewLine, "a /commands JSON line matching review was emitted").toBeDefined();
    const reviewParsed = JSON.parse(reviewLine!) as {
      commands: {
        query: string;
        rows: Array<{ name: string; usage: string; turnEffect: string; category: string }>;
      };
    };
    const reviewRow = reviewParsed.commands.rows.find((row) => row.name === "/review");
    expect(reviewParsed.commands.query).toBe("/review");
    expect(reviewRow).toEqual(expect.objectContaining({
      name: "/review",
      usage: "/review [--uncommitted|--staged|--base [ref]|--commit <ref>|scope]",
      turnEffect: "model-turn",
      category: "workflow"
    }));
    const workflowEffectLine = text.split("\n").find((line) => line.startsWith("{\"commands\":") && line.includes("\"query\":\"model-workflow\""));
    expect(workflowEffectLine, "a /commands JSON line matching turn-effect metadata was emitted").toBeDefined();
    const workflowEffectParsed = JSON.parse(workflowEffectLine!) as {
      commands: {
        query: string;
        rows: Array<{ name: string; turnEffect: string }>;
      };
    };
    expect(workflowEffectParsed.commands.query).toBe("model-workflow");
    expect(workflowEffectParsed.commands.rows.length).toBeGreaterThan(0);
    expect(workflowEffectParsed.commands.rows.every((row) => row.turnEffect === "model-workflow")).toBe(true);
    expect(workflowEffectParsed.commands.rows).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: "/compact", turnEffect: "model-workflow" }),
      expect.objectContaining({ name: "/background", turnEffect: "model-workflow" })
    ]));
    const quotedComponentsLines = text.split("\n").filter((line) => line.startsWith("{\"commands\":") && line.includes("\"query\":\"local components\""));
    expect(quotedComponentsLines.length, "quoted Local Components works through /commands and /help JSON").toBeGreaterThanOrEqual(2);
    const quotedComponentsParsed = JSON.parse(quotedComponentsLines[0]!) as {
      commands: {
        query: string;
        coverage: { filters: { query?: string } };
        rows: Array<{ name: string; turnEffect: string }>;
      };
    };
    expect(quotedComponentsParsed.commands.query).toBe("local components");
    expect(quotedComponentsParsed.commands.coverage.filters).toEqual({ query: "local components" });
    expect(quotedComponentsParsed.commands.rows).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: "/components", turnEffect: "command-only" }),
      expect.objectContaining({ name: "/capabilities", turnEffect: "command-only" }),
      expect.objectContaining({ name: "/tools", turnEffect: "command-only" }),
      expect.objectContaining({ name: "/mcp", turnEffect: "command-only" }),
      expect.objectContaining({ name: "/prompts", turnEffect: "command-only" }),
      expect.objectContaining({ name: "/permissions", turnEffect: "command-only" })
    ]));
    const quotedReleaseLine = text.split("\n").find((line) => line.startsWith("{\"commands\":") && line.includes("\"query\":\"/release\""));
    expect(quotedReleaseLine, "a quoted exact command query matched /release").toBeDefined();
    const quotedReleaseParsed = JSON.parse(quotedReleaseLine!) as {
      commands: {
        query: string;
        rows: Array<{ name: string; usage: string; turnEffect: string; category: string }>;
      };
    };
    expect(quotedReleaseParsed.commands.query).toBe("/release");
    expect(quotedReleaseParsed.commands.rows).toEqual([
      expect.objectContaining({ name: "/release", turnEffect: "command-only", category: "setup" })
    ]);
    expect(provider.lastUserInput).toBe("");
  });

  it("/help renders exact command detail cards for canonical commands and aliases", async () => {
    const provider = new InputCapturingProvider();
    const out = capture();
    await chatCommand(["--model", "fixture-capture", "--session", "x7-help-detail"], {
      stdout: out.stdout,
      isTty: false,
      provider,
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      stdin: scriptedLines(["/help /review", "/help /style", "/exit"])
    });
    const text = out.text();
    expect(text).toContain("/review — code-review a diff");
    expect(text).toContain("usage  /review [--uncommitted|--staged|--base [ref]|--commit <ref>|scope]");
    expect(text).toContain("asks the AI");
    expect(text).toContain("/output-style — set response output style");
    expect(text).toContain("also   /style");
    expect(text).toContain("instant — nothing sent to the AI");
    expect(provider.lastUserInput).toBe("");
  });

  it("common terminal aliases are discoverable and route without model turns", async () => {
    const provider = new InputCapturingProvider();
    const out = capture();
    await chatCommand(["--model", "fixture-capture", "--session", "x7-alias-parity"], {
      stdout: out.stdout,
      isTty: false,
      provider,
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      stdin: scriptedLines([
        "/help /quit",
        "/help /reset",
        "/commands /cls --json",
        "/commands /cancel --json",
        "/commands /btw --json",
        "/commands /learn --json",
        "/commands /audit --json",
        "/commands /memories --json",
        "/commands /rollback --json",
        "/commands /recipe --json",
        "/commands /blame --json",
        "/reset --json",
        "/cls --json",
        "/cancel",
        "ignored after cancel"
      ])
    });
    const text = out.text();
    expect(text).toContain("/exit — end the session (or Ctrl-D / EOF)");
    expect(text).toContain("also   /quit, :q");
    expect(text).toContain("usage  /exit | /quit | :q");
    expect(text).toContain("/new — start a fresh chat (memory stays)");
    expect(text).toContain("also   /reset");
    const clearLine = text.split("\n").find((line) => line.startsWith("{\"commands\":") && line.includes("\"/cls\""));
    expect(clearLine, "a /commands JSON line matching /cls was emitted").toBeDefined();
    const clearParsed = JSON.parse(clearLine!) as {
      commands: { rows: Array<{ name: string; aliases: string[]; turnEffect: string }> };
    };
    expect(clearParsed.commands.rows).toEqual([
      expect.objectContaining({ name: "/clear", aliases: ["/cls"], turnEffect: "command-only" })
    ]);
    const cancelLine = text.split("\n").find((line) => line.startsWith("{\"commands\":") && line.includes("\"/cancel\""));
    expect(cancelLine, "a /commands JSON line matching /cancel was emitted").toBeDefined();
    const cancelParsed = JSON.parse(cancelLine!) as {
      commands: { rows: Array<{ name: string; aliases: string[]; turnEffect: string }> };
    };
    expect(cancelParsed.commands.rows).toEqual([
      expect.objectContaining({ name: "/stop", aliases: ["/cancel"], turnEffect: "command-only" })
    ]);
    const btwLine = text.split("\n").find((line) => line.startsWith("{\"commands\":") && line.includes("\"/btw\""));
    expect(btwLine, "a /commands JSON line matching /btw was emitted").toBeDefined();
    const btwParsed = JSON.parse(btwLine!) as {
      commands: { rows: Array<{ name: string; aliases: string[]; acceptsArgs: boolean; usage: string }> };
    };
    expect(btwParsed.commands.rows).toEqual([
      expect.objectContaining({ name: "/btw", acceptsArgs: true, usage: "/btw <question> [--json]", turnEffect: "model-turn" })
    ]);
    const learnLine = text.split("\n").find((line) => line.startsWith("{\"commands\":") && line.includes("\"/learn\""));
    expect(learnLine, "a /commands JSON line matching /learn was emitted").toBeDefined();
    const learnParsed = JSON.parse(learnLine!) as {
      commands: { rows: Array<{ name: string; aliases: string[]; acceptsArgs: boolean; usage: string; turnEffect: string }> };
    };
    expect(learnParsed.commands.rows).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: "/correct", aliases: ["/learn"], acceptsArgs: true, usage: "/correct <convention> | /learn <convention>", turnEffect: "model-turn" })
    ]));
    const auditLine = text.split("\n").find((line) => line.startsWith("{\"commands\":") && line.includes("\"/audit\""));
    expect(auditLine, "a /commands JSON line matching /audit was emitted").toBeDefined();
    const auditParsed = JSON.parse(auditLine!) as {
      commands: { rows: Array<{ name: string; aliases: string[]; acceptsArgs: boolean; usage: string }> };
    };
    expect(auditParsed.commands.rows).toEqual([
      expect.objectContaining({
        name: "/memory",
        aliases: ["/memories", "/learned", "/audit", "/rollback", "/remember", "/recall", "/forget"],
        acceptsArgs: true,
        usage: "/memory [search <query>|ops <id>|conflicts|conflict policy] [--json] | /memories [search <query>|ops <id>|conflicts|conflict policy] [--json]"
      })
    ]);
    const memoriesLine = text.split("\n").find((line) => line.startsWith("{\"commands\":") && line.includes("\"/memories\""));
    expect(memoriesLine, "a /commands JSON line matching /memories was emitted").toBeDefined();
    const memoriesParsed = JSON.parse(memoriesLine!) as {
      commands: { rows: Array<{ name: string; aliases: string[]; acceptsArgs: boolean; usage: string }> };
    };
    expect(memoriesParsed.commands.rows).toEqual([
      expect.objectContaining({
        name: "/memory",
        aliases: ["/memories", "/learned", "/audit", "/rollback", "/remember", "/recall", "/forget"],
        acceptsArgs: true,
        usage: "/memory [search <query>|ops <id>|conflicts|conflict policy] [--json] | /memories [search <query>|ops <id>|conflicts|conflict policy] [--json]"
      })
    ]);
    const rollbackLine = text.split("\n").find((line) => line.startsWith("{\"commands\":") && line.includes("\"/rollback\""));
    expect(rollbackLine, "a /commands JSON line matching /rollback was emitted").toBeDefined();
    const rollbackParsed = JSON.parse(rollbackLine!) as {
      commands: { rows: Array<{ name: string; aliases: string[]; acceptsArgs: boolean; usage: string }> };
    };
    expect(rollbackParsed.commands.rows).toEqual([
      expect.objectContaining({
        name: "/memory",
        aliases: ["/memories", "/learned", "/audit", "/rollback", "/remember", "/recall", "/forget"],
        acceptsArgs: true,
        usage: "/memory [search <query>|ops <id>|conflicts|conflict policy] [--json] | /memories [search <query>|ops <id>|conflicts|conflict policy] [--json]"
      })
    ]);
    const recipeLine = text.split("\n").find((line) => line.startsWith("{\"commands\":") && line.includes("\"/recipe\""));
    expect(recipeLine, "a /commands JSON line matching /recipe was emitted").toBeDefined();
    const recipeParsed = JSON.parse(recipeLine!) as {
      commands: { rows: Array<{ name: string; aliases: string[]; usage: string }> };
    };
    expect(recipeParsed.commands.rows).toEqual([
      expect.objectContaining({ name: "/workflow", aliases: ["/recipe", "/first-task", "/acceptance"], usage: expect.stringContaining("/recipe [context-diff|m1|list] [--json]") })
    ]);
    const blameLine = text.split("\n").find((line) => line.startsWith("{\"commands\":") && line.includes("\"/blame\""));
    expect(blameLine, "a /commands JSON line matching /blame was emitted").toBeDefined();
    const blameParsed = JSON.parse(blameLine!) as {
      commands: { rows: Array<{ name: string; aliases: string[]; usage: string }> };
    };
    expect(blameParsed.commands.rows).toEqual([
      expect.objectContaining({ name: "/why", aliases: ["/blame"], usage: "/why [--json] | /blame [--json]" })
    ]);
    expect(text).toContain("\"new\":{\"protocol\":\"omega-chat-new/v0\",\"historyCleared\":true");
    expect(text).toContain("\"omega-chat-clear/v0\"");
    expect(text).toContain("stopped by operator");
    expect(text).not.toContain("ignored after cancel");
    expect(provider.lastUserInput).toBe("");
  });

  it("/help renders a workflow cheatsheet for quickstart onboarding without a model turn", async () => {
    // OT-FIX-TUI-1-d: the guide's PM order, release sections and maintainer commands print for OMEGA_MAINTAINER=1 only
    // (maintainer-gate-views.test.ts covers the guide without it).
    vi.stubEnv("OMEGA_MAINTAINER", "1");
    onTestFinished(() => { vi.unstubAllEnvs(); });
    const provider = new InputCapturingProvider();
    const out = capture();
    await chatCommand(["--model", "fixture-capture", "--session", "x7-help-cheatsheet"], {
      stdout: out.stdout,
      isTty: false,
      provider,
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      stdin: scriptedLines([
        "/help --cheatsheet",
        "/help quickstart",
        "/quickstart",
        "/quickstart --full",
        "/quickstart --json",
        "/cheatsheet",
        "/start-here",
        "/start bogus --json",
        "/commands --quickstart --json",
        "/commands /quickstart --json",
        "/exit"
      ])
    });
    const text = out.text();
    expect(text).toContain("Omega chat quickstart:");
    expect(text).toContain("Type what you want in plain words — Omega does the work.");
    expect(text).toContain("/init         scan this project and inspect its structure");
    expect(text).toContain("/getstarted   set up a model (guided first-run wizard)");
    expect(text).toContain("/help         see all commands");
    expect(text).toContain("Start Here: move through the local command guide loop: home, quickstart, inventory, search, and after-turn actions");
    expect(text).toContain("/home  ->  /now --json  ->  /quickstart  ->  /commands --json  ->  /help <query>  ->  /actions --json");
    expect(text).toContain("PM Priority: build and verify in order: first-run setup, live status, component audit, manual handoff, release readiness, then actions");
    expect(text).toContain("/instructions --json  ->  /components --json  ->  /activity --json  ->  /commands --json  ->  /release checklist --json");
    expect(text).toContain("Set Up: bootstrap credentials, project config, terminal posture, and safety checks");
    expect(text).toContain("/progress  ->  /blockers  ->  /readiness  ->  /onboarding --json");
    expect(text).toContain("/setup plan --answers .omega/setup.answers.json --json  ->  /setup apply --answers .omega/setup.answers.json --yes --json  ->  /setup check --json");
    expect(text).toContain("/setup verify --json  ->  /setup smoke --json");
    expect(text).toContain("/terminal-setup  ->  /login");
    expect(text).toContain("Messaging Handoff: package context for manual paste, create durable handoff, then inspect channel and notification posture");
    expect(text).toContain("/home  ->  /copy-context --json  ->  /handoff --json  ->  /channels --json  ->  /notifications --json");
    expect(text).toContain("Inspect: see current session, context, tools, permissions, health, and realtime posture");
    expect(text).toContain("Local Components: inspect shipped local components, tools, MCP receipts, prompts, and permissions without a model turn");
    expect(text).toContain("/components --json  ->  /capabilities --json  ->  /tools --json  ->  /mcp list --json");
    expect(text).toContain("/resources --json  ->  /prompts registry --json  ->  /permissions --json");
    expect(text).toContain("/context next --json  ->  /context release --json  ->  /mention <path>  ->  /add <path>  ->  /read-only <path>");
    expect(text).toContain("Do Work: ask, implement, review, run commands, inspect diffs, and recover edits");
    expect(text).toContain("M-1 Guide: open the acceptance guide, inspect the runnable queue, and package handoff evidence");
    expect(text).toContain("/workflow m1 --json  ->  /release --json  ->  /release checklist --json  ->  /release run --json  ->  /release evidence --json  ->  /release package --json  ->  /release package-proof --json  ->  /release package-evidence --json  ->  /dogfood --json  ->  /readiness --json");
    expect(text).toContain("guide: /workflow m1 --json  ->  /readiness --json");
    expect(text).toContain("alias: /acceptance --json");
    expect(text).toContain("queue: /readiness --json -> readiness.acceptanceRun.commandQueue");
    expect(text).toContain("verify: /setup status --json");
    expect(text).toContain("Use The Team: delegate research/coding lanes and merge artifacts through the governed main checkout");
    expect(text).toContain("Search commands: /help <query>");
    const quickstartLines = text.split("\n").filter((line) => line.startsWith("{\"quickstart\":"));
    expect(quickstartLines.length).toBeGreaterThanOrEqual(2);
    const quickstartLine = quickstartLines[0];
    expect(quickstartLine, "a compact quickstart JSON receipt was emitted").toBeDefined();
    const parsed = JSON.parse(quickstartLine!) as {
      quickstart: {
        protocol: string;
        modelTurn: boolean;
        priority: string[];
        displayPriority: string[];
        guideLoop: string[];
        humanGuideLoop: string[];
        deliveryBoundary: {
          defaultMessagingDelivery: string;
          liveMessagingDelivery: string;
          backendRequiredDelivery: string;
        };
        sections: Array<{
          title: string;
          commands: string[];
          displayCommands: string[];
        }>;
        safety: Record<string, boolean>;
      };
    };
    expect(parsed.quickstart.protocol).toBe("omega-chat-quickstart/v1");
    expect(parsed.quickstart.modelTurn).toBe(false);
    expect(parsed.quickstart.priority).toEqual(["first-run setup", "live status", "component audit", "manual handoff", "release readiness", "actions"]);
    expect(parsed.quickstart.displayPriority).toEqual(["first-run setup", "live status", "component audit", "manual handoff", "release readiness", "actions"]);
    expect(parsed.quickstart.guideLoop).toEqual(["/home", "/now --json", "/quickstart", "/commands --json", "/help <query>", "/actions --json"]);
    expect(parsed.quickstart.humanGuideLoop).toEqual(["/home", "/now", "/quickstart", "/commands", "/help <query>", "/actions"]);
    expect(parsed.quickstart.deliveryBoundary).toEqual({
      defaultMessagingDelivery: "manual-paste",
      liveMessagingDelivery: "external-setup-required",
      backendRequiredDelivery: "hidden-until-explicit-receipt-or-provider-setup"
    });
    expect(parsed.quickstart.sections).toEqual(expect.arrayContaining([
      expect.objectContaining({
        title: "First-run setup",
        commands: CHAT_SETUP_FIRST_RUN_LOCAL_COMMANDS,
        displayCommands: FIRST_RUN_SETUP_DISPLAY_COMMANDS
      }),
      expect.objectContaining({ title: "Live status", commands: ["/now --json", "/activity --json", "/queue --json", "/status --json", "/terminal-setup --json"] }),
      expect.objectContaining({ title: "Component audit", commands: RELEASE_V1_HELP_ORGAN_COMMANDS }),
      expect.objectContaining({ title: "Manual handoff", commands: CHAT_MANUAL_HANDOFF_COMMANDS }),
      expect.objectContaining({ title: "Release readiness", commands: ["/release checklist --json", "/readiness --json", "/release evidence --json", "/release package --json", "/dogfood --json"] }),
      expect.objectContaining({ title: "Actions", commands: ["/actions --json", "/copy", "/last", "/now --json", "/context next --json", "/diff --json", "/test [command]", "/release checklist --json", "/handoff --json"] })
    ]));
    expect(parsed.quickstart.safety).toEqual(expect.objectContaining({ commandOnly: true, modelTurn: false, liveNetwork: false }));
    const quickstartErrorLine = text.split("\n").find((line) => line.startsWith("{\"commandError\":") && line.includes("\"/start bogus --json\""));
    expect(quickstartErrorLine, "a /start invalid-argument JSON error was emitted").toBeDefined();
    expect(JSON.parse(quickstartErrorLine!) as unknown).toEqual({
      commandError: expect.objectContaining({
        protocol: "omega-chat-command-error/v0",
        input: "/start bogus --json",
        token: "/start",
        reason: "unexpected-arguments",
        args: "bogus --json",
        flag: "bogus",
        valid: ["--json", "--full", "--release", "--runbook"],
        examples: ["/start", "/start --full", "/start --release", "/start --json", "/cheatsheet"],
        next: {
          quickstart: "/quickstart",
          fullRunbook: "/quickstart --full",
          quickstartJson: "/quickstart --json",
          commandsJson: "/commands /quickstart --json"
        }
      })
    });
    const quickstartCommandLine = text.split("\n").find((line) => line.startsWith("{\"commands\":") && line.includes("\"/quickstart\""));
    expect(quickstartCommandLine, "a /commands JSON line matching /quickstart was emitted").toBeDefined();
    const quickstartCommand = JSON.parse(quickstartCommandLine!) as {
      commands: {
        rows: Array<{ name: string; aliases: string[]; usage: string; category: string; turnEffect: string; acceptsArgs: boolean }>;
      };
    };
    expect(quickstartCommand.commands.rows).toEqual([
      expect.objectContaining({
        name: "/quickstart",
        aliases: ["/cheatsheet", "/start-here", "/start"],
        usage: "/quickstart [--full|--release] [--json] | /cheatsheet [--full|--release] [--json] | /start-here [--full|--release] [--json] | /start [--full|--release] [--json]",
        category: "core",
        turnEffect: "command-only",
        acceptsArgs: true
      })
    ]);
    expect(provider.lastUserInput).toBe("");
  });

  it("/workflow exposes a reproducible context-to-diff guide without a model turn", async () => {
    const provider = new InputCapturingProvider();
    const out = capture();
    await chatCommand(["--model", "fixture-capture", "--session", "x7-workflow-guide"], {
      stdout: out.stdout,
      isTty: false,
      provider,
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      stdin: scriptedLines([
        "/workflow context-diff --json",
        "/first-task",
        "/acceptance --json",
        "/workflow unknown --json",
        "/exit"
      ])
    });
    const text = out.text();
    const guideLine = text.split("\n").find((line) => line.startsWith("{\"workflowGuide\":"));
    expect(guideLine, "a workflow guide receipt was emitted").toBeDefined();
    const parsed = JSON.parse(guideLine!) as {
      workflowGuide: {
        protocol: string;
        id: string;
        modelTurn: boolean;
        safety: { writes: boolean; startsServer: boolean; readsSecrets: boolean; liveNetwork: boolean; modelTurn: boolean };
        steps: Array<{ id: string; commands: string[] }>;
        reviewLoop: {
          protocol: string;
          sourceReceipt: string;
          inspectCommand: string;
          writeGate: string;
          recoverCommands: string[];
          verifyCommands: string[];
          handoffCommands: string[];
          safety: { guideOnly: boolean; runsCommands: boolean; writes: boolean; modelTurn: boolean };
        };
      };
    };
    expect(parsed.workflowGuide.protocol).toBe("omega-chat-workflow-guide/v0");
    expect(parsed.workflowGuide.id).toBe("context-to-diff");
    expect(parsed.workflowGuide.modelTurn).toBe(false);
    expect(parsed.workflowGuide.safety).toMatchObject({
      writes: false,
      startsServer: false,
      readsSecrets: false,
      liveNetwork: false,
      modelTurn: false
    });
    expect(parsed.workflowGuide.steps).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: "inspect", commands: expect.arrayContaining(["/context --json", "/map --json"]) }),
      expect.objectContaining({ id: "do-work", commands: expect.arrayContaining(["/run <command>", "/test [command]", "/lint [command]"]) }),
      expect.objectContaining({ id: "review-recover", commands: expect.arrayContaining(["/diff --json", "/undo --json", "/redo --json"]) }),
      expect.objectContaining({ id: "handoff", commands: expect.arrayContaining(["/handoff --json"]) })
    ]));
    expect(parsed.workflowGuide.reviewLoop).toEqual({
      protocol: "omega-chat-workflow-diff-review-loop/v0",
      sourceReceipt: "omega-chat-diff-review/v0",
      inspectCommand: "/diff --json",
      writeGate: "file writes are apply/reject reviewed before landing",
      recoverCommands: ["/undo --json", "/redo --json"],
      verifyCommands: ["/test [command]", "/release checklist --json"],
      handoffCommands: CHAT_MANUAL_HANDOFF_COMMANDS,
      safety: {
        guideOnly: true,
        runsCommands: false,
        writes: false,
        modelTurn: false
      }
    });
    const acceptanceLine = text.split("\n").find((line) => line.startsWith("{\"workflowGuide\":") && line.includes("\"id\":\"m1-acceptance\""));
    expect(acceptanceLine, "an /acceptance JSON guide was emitted").toBeDefined();
    const acceptance = JSON.parse(acceptanceLine!) as {
      workflowGuide: {
        id: string;
        modelTurn: boolean;
        steps: Array<{
          id: string;
          commands: string[];
          verification?: { evidenceCommands: string[]; expectedEvidence: string[]; passCriteria: string[] };
        }>;
        placeholders: Array<{ token: string; sourceCommands: string[]; example: string }>;
        releasePackageSequence: Record<string, unknown>;
      };
    };
    expect(acceptance.workflowGuide.id).toBe("m1-acceptance");
    expect(acceptance.workflowGuide.modelTurn).toBe(false);
    expect(acceptance.workflowGuide.releasePackageSequence).toEqual({
      protocol: "omega-chat-m1-release-package-sequence/v0",
      command: "/release package --json",
      path: "releasePackage.finalSequence",
      commands: ["/release run --json", "/release evidence --json", "/release package --json", "/release package-proof --json", "/release package-evidence --json", ...CHAT_MANUAL_HANDOFF_COMMANDS],
      afterRunProofCommand: "/release package --json",
      runnerDisposition: "after-run-proof"
    });
    expect(acceptance.workflowGuide.steps).toEqual(expect.arrayContaining([
      expect.objectContaining({
        id: "bootstrap",
        commands: expect.arrayContaining(["/setup bootstrap --write --yes --json", "/setup plan --answers <answers.json> --json"]),
        verification: expect.objectContaining({
          evidenceCommands: expect.arrayContaining(["/setup next --json", "/onboarding --json", "/onboard --json", "/setup progress --json", "/setup questions --json", "/setup plan --json", "/setup bootstrap --json", "/setup plan --answers .omega/setup.answers.json --json", "/setup apply --answers .omega/setup.answers.json --yes --json", "/setup verify --json", "/setup smoke --json", "/setup wizard"]),
          expectedEvidence: expect.arrayContaining([
            "omega-chat-setup-next/v0 exposes canonical setup triage and onboarding aliases",
            "omega-chat-setup-progress/v0 reports required setup gates and exact next commands",
            "omega-chat-setup-questions/v0 exposes the no-secret answer schema/template",
            "omega-chat-setup-plan/v0 previews non-secret config without writing",
            "interactive /setup wizard is visible as the non-JSON remediation path"
          ]),
          passCriteria: expect.arrayContaining(["dry-run succeeds before apply"])
        })
      }),
      expect.objectContaining({
        id: "orient",
        commands: expect.arrayContaining(["/readiness --json"]),
        verification: expect.objectContaining({
          evidenceCommands: ["/help --cheatsheet", "/models --json", "/readiness --json"],
          expectedEvidence: expect.arrayContaining(["omega-chat-m1-readiness/v0 reports no model turn for orientation"])
        })
      }),
      expect.objectContaining({
        id: "handoff",
        commands: expect.arrayContaining(["/release --json", "/release run --json", "/release evidence --json", "/release package --json", "/release package-proof --json", "/release package-evidence --json", ...CHAT_MANUAL_HANDOFF_COMMANDS]),
        verification: expect.objectContaining({
          evidenceCommands: ["/readiness --json", "/release --json", "/release run --json", "/release evidence --json", "/release package --json", "/release package-proof --json", "/release package-evidence --json", ...CHAT_MANUAL_HANDOFF_COMMANDS],
          expectedEvidence: expect.arrayContaining([
            "omega-chat-m1-release/v0 embeds omega-chat-m1-release-verification/v0 proof block",
            "omega-chat-m1-release-run/v0 persists an omega-chat-m1-release-run-artifact/v0 workspace artifact",
            "omega-chat-m1-release-run-artifact-inspection/v0 inspects persisted release-run artifacts without raw child output",
            "omega-chat-m1-release-package/v0 reports release package status over release gates, persisted evidence, candidate status, and handoff package commands",
            "omega-chat-m1-release-package-proof/v0 executes the final package proof after the read-only package verdict",
            "omega-chat-m1-release-package-proof-artifact-inspection/v0 inspects persisted package-proof evidence without rerunning package commands",
            `omega-chat-m1-release-handoff-package/v0 at release.handoffPackage lists first-release packageCommands: ${CHAT_MANUAL_HANDOFF_COMMANDS.join(", ")}`,
            "omega-chat-handoff/v0 includes resume command and M-1 acceptance guide metadata"
          ])
        })
      })
    ]));
    expect(acceptance.workflowGuide.placeholders).toEqual(expect.arrayContaining([
      expect.objectContaining({ token: "<answers.json>", sourceCommands: expect.arrayContaining(["/setup bootstrap --write --yes --json", "/setup bootstrap --json", "/setup questions --json"]) }),
      expect.objectContaining({ token: "<file>", sourceCommands: expect.arrayContaining(["/map --json"]) }),
      expect.objectContaining({ token: "<task>", sourceCommands: expect.arrayContaining(["/acceptance --json"]) }),
      expect.objectContaining({ token: "<id>", sourceCommands: expect.arrayContaining(["/tasks --json"]) })
    ]));
    expect(text).toContain("workflow: context-to-diff");
    expect(text).toContain("review loop    /diff --json -> omega-chat-diff-review/v0");
    expect(text).toContain("recover        /undo --json -> /redo --json");
    expect(text).toContain("no writes | no server start | no secret reads | no live network | no model turn");
    const errorLine = text.split("\n").find((line) => line.startsWith("{\"commandError\":"));
    expect(errorLine, "an invalid workflow arg receipt was emitted").toBeDefined();
    expect(JSON.parse(errorLine!) as unknown).toEqual({
      commandError: expect.objectContaining({
        protocol: "omega-chat-command-error/v0",
        token: "/workflow",
        reason: "invalid-arguments"
      })
    });
    expect(provider.lastUserInput).toBe("");
  });

  it("/route controls the next classic chat turn without replacing /workflow guide", async () => {
    const provider = new InputCapturingProvider();
    const out = capture();
    const confirmations: ChatConfirmRequest[] = [];
    await chatCommand(["--json", "--model", "fixture-capture", "--session", "x7-route-control"], {
      stdout: out.stdout,
      isTty: false,
      provider,
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      stdin: scriptedLines([
        "/route direct --json",
        "wire memory, tools, society, and tests across the chat runtime",
        "/route last --json",
        "/now --json",
        "/route elastic --json",
        "/exit"
      ]),
      confirm: async (request) => {
        confirmations.push(request);
        return true;
      }
    });

    expect(provider.userInputs).toEqual([
      "wire memory, tools, society, and tests across the chat runtime"
    ]);
    expect(confirmations).toHaveLength(0);
    const routeLines = out.text()
      .split("\n")
      .filter((line) => line.startsWith("{\"workflowRoute\":"))
      .map((line) => JSON.parse(line) as { workflowRoute: { mode: string; execution: { modelTurn: boolean } } });
    expect(routeLines.map((line) => line.workflowRoute.mode)).toEqual(["direct", "elastic"]);
    expect(routeLines.every((line) => line.workflowRoute.execution.modelTurn === false)).toBe(true);
    const routeReceiptLine = out.text().split("\n").find((line) => line.startsWith("{\"workflowRouteReceipt\":"));
    expect(routeReceiptLine, "a /route last JSON receipt was emitted").toBeDefined();
    const routeReceipt = JSON.parse(routeReceiptLine!) as {
      workflowRouteReceipt: {
        protocol: string;
        available: boolean;
        receipt?: { routeMode: string; source: string; classifier: { route: string }; execution: { modelTurn: boolean } };
        execution: { modelTurn: boolean; pendingTurnQueued: boolean; affectsFutureTurns: boolean };
      };
    };
    expect(routeReceipt.workflowRouteReceipt).toMatchObject({
      protocol: "omega-chat-workflow-route-receipt-inspection/v0",
      available: true,
      execution: {
        modelTurn: false,
        pendingTurnQueued: false,
        affectsFutureTurns: false,
      },
      receipt: {
        routeMode: "direct",
        source: "operator",
        // Signals alone no longer route organism by default; the receipt keeps what they would decide.
        classifier: { route: "direct", signalRoute: "organism" },
        execution: { modelTurn: true },
      },
    });
    const nowLine = out.text().split("\n").find((line) => line.startsWith("{\"now\":"));
    expect(nowLine, "a /now JSON cockpit receipt was emitted").toBeDefined();
    const nowReceipt = JSON.parse(nowLine!) as {
      now: {
        workflow: {
          last: {
            available: boolean;
            receipt?: { routeMode: string; source: string; execution: { modelTurn: boolean } };
          };
          inspect: string;
        };
        safety: { modelTurn: boolean };
      };
    };
    expect(nowReceipt.now.workflow).toMatchObject({
      last: {
        available: true,
        receipt: {
          routeMode: "direct",
          source: "operator",
          execution: { modelTurn: true },
        },
      },
      inspect: "/route last --json",
    });
    expect(nowReceipt.now.safety.modelTurn).toBe(false);
    const turnLine = out.text().split("\n").find((line) => line.includes("\"turn\":1"));
    expect(turnLine, "a JSON turn record was emitted").toBeDefined();
    const turn = JSON.parse(turnLine!) as ChatTurnRecord;
    expect(turn.workflow).toMatchObject({
      protocol: "omega-chat-workflow-turn-receipt/v0",
      routeMode: "direct",
      source: "operator",
      routeControl: false,
      classifier: {
        route: "direct",
        signalRoute: "organism",
        signalCount: expect.any(Number),
      },
      execution: {
        modelTurn: true,
        taskTree: {
          expected: false,
          toolCalled: false,
        },
      },
    });
  });

  it("/route last and /now restore the latest workflow receipt after session resume", async () => {
    const sessionStore = new InMemoryDurableRunStore();
    await chatCommand(["--json", "--model", "fixture-capture", "--session", "x7-route-receipt-resume"], {
      stdout: capture().stdout,
      isTty: false,
      provider: new InputCapturingProvider(),
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore,
      stdin: scriptedLines([
        "/route direct --json",
        "wire memory, tools, society, and tests across the chat runtime",
        "/exit"
      ])
    });

    const resumedOut = capture();
    await chatCommand(["--json", "--model", "fixture-capture", "--session", "x7-route-receipt-resume"], {
      stdout: resumedOut.stdout,
      isTty: false,
      provider: new InputCapturingProvider(),
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore,
      stdin: scriptedLines([
        "/route last --json",
        "/now --json",
        "/exit"
      ])
    });

    const routeReceiptLine = resumedOut.text().split("\n").find((line) => line.startsWith("{\"workflowRouteReceipt\":"));
    expect(routeReceiptLine, "a resumed /route last JSON receipt was emitted").toBeDefined();
    const routeReceipt = JSON.parse(routeReceiptLine!) as {
      workflowRouteReceipt: {
        available: boolean;
        receipt?: { routeMode: string; source: string; execution: { modelTurn: boolean; taskTree: { toolCalled: boolean } } };
        execution: { modelTurn: boolean; pendingTurnQueued: boolean; affectsFutureTurns: boolean };
      };
    };
    expect(routeReceipt.workflowRouteReceipt).toMatchObject({
      available: true,
      receipt: {
        routeMode: "direct",
        source: "operator",
        execution: {
          modelTurn: true,
          taskTree: { toolCalled: false },
        },
      },
      execution: {
        modelTurn: false,
        pendingTurnQueued: false,
        affectsFutureTurns: false,
      },
    });

    const nowLine = resumedOut.text().split("\n").find((line) => line.startsWith("{\"now\":"));
    expect(nowLine, "a resumed /now JSON cockpit receipt was emitted").toBeDefined();
    const nowReceipt = JSON.parse(nowLine!) as {
      now: {
        workflow: {
          last: {
            available: boolean;
            receipt?: { routeMode: string; source: string; execution: { modelTurn: boolean; taskTree: { toolCalled: boolean } } };
          };
          inspect: string;
        };
        safety: { modelTurn: boolean };
      };
    };
    expect(nowReceipt.now.workflow).toMatchObject({
      last: {
        available: true,
        receipt: {
          routeMode: "direct",
          source: "operator",
          execution: {
            modelTurn: true,
            taskTree: { toolCalled: false },
          },
        },
      },
      inspect: "/route last --json",
    });
    expect(nowReceipt.now.safety.modelTurn).toBe(false);
  });

  it("/readiness exposes the M-1 terminal checklist without a model turn", async () => {
    // TUI-B09 (X19): the release and framework commands this test covers are listed only for maintainers.
    vi.stubEnv("OMEGA_MAINTAINER", "1");
    onTestFinished(() => { vi.unstubAllEnvs(); });
    const provider = new InputCapturingProvider();
    const out = capture();
    await chatCommand(["--model", "fixture-capture", "--session", "x7-readiness"], {
      stdout: out.stdout,
      isTty: false,
      provider,
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      stdin: scriptedLines([
        "/release --json",
        "/readiness --json",
        "/components --json",
        "/progress --json",
        "/blockers --json",
        "/left",
        "/next",
        "/commands /release --json",
        "/commands /progress --json",
        "/commands /blockers --json",
        "/m1",
        "/readiness now --json",
        "/exit"
      ])
    });
    const text = out.text();
    const releaseLine = text.split("\n").find((line) => line.startsWith("{\"release\":"));
    const readinessLine = text.split("\n").find((line) => line.startsWith("{\"readiness\":"));
    const componentRoutesLine = text.split("\n").find((line) => line.startsWith("{\"componentRoutes\":"));
    const progressLine = text.split("\n").find((line) => line.startsWith("{\"progress\":"));
    const blockersLine = text.split("\n").find((line) => line.startsWith("{\"blockers\":"));
    expect(releaseLine, "a release receipt was emitted").toBeDefined();
    expect(readinessLine, "a readiness receipt was emitted").toBeDefined();
    expect(componentRoutesLine, "a component routes receipt was emitted").toBeDefined();
    expect(progressLine, "a progress receipt was emitted").toBeDefined();
    expect(blockersLine, "a blockers receipt was emitted").toBeDefined();
    const parsed = JSON.parse(readinessLine!) as {
      readiness: {
        protocol: string;
        milestone: string;
        modelTurn: boolean;
        safety: { writes: boolean; startsServer: boolean; readsSecrets: boolean; liveNetwork: boolean; modelTurn: boolean };
        components: {
          setup: { configured: boolean; sandboxRootCount: number; verification: string[] };
          memory: { learningEnabled: boolean; transparencyCommands: string[] };
          tools: { total: number; mcp: number; configuredMcpServers: number; inspectCommands: string[] };
          realtime: { command: string; liveProbeRequiresExplicitFlag: boolean; startsServer: boolean };
          team: { backgroundTasks: { running: number; done: number; failed: number; stale: number }; commands: string[] };
          safety: { preactionDeny: boolean; startsServer: boolean; readsSecrets: boolean; modelTurn: boolean };
        };
        checks: Array<{ id: string; command: string; status: string }>;
        acceptanceRun: {
          protocol: string;
          receiptOnly: boolean;
          modelTurn: boolean;
          completionCommand: string;
          safety: { writes: boolean; startsServer: boolean; readsSecrets: boolean; liveNetwork: boolean; modelTurn: boolean };
          preflight: { status: string; ready: number; needsAction: number; available: number; total: number; next: string[] };
          commandQueue: { mode: string; commands: string[]; note: string };
          placeholders: Array<{ token: string; description: string; sourceCommands: string[]; example: string }>;
          steps: Array<{ id: string; commands: string[]; status: string; preflightStatus: string; checkRefs: string[]; next: string[] }>;
        };
        completion: {
          protocol: string;
          requiredChecks: { ready: number; total: number; remaining: number; percent: number };
          acceptance: { ready: number; available: number; readyOrAvailable: number; needsAction: number; total: number; remaining: number; percent: number };
          blockers: { checks: string[]; acceptanceSteps: string[] };
          next: string[];
          summary: string;
        };
        routeCoverage: {
          protocol: string;
          status: string;
          coverage: { wired: number; total: number; ready: number; available: number; needsAction: number };
          groups: Array<{
            id: string;
            status: string;
            wired: boolean;
            checkRefs: string[];
            inspectionCommands: string[];
            workflowCommands: string[];
            evidence: string[];
          }>;
          safety: { auditOnly: boolean; runsCommands: boolean; writes: boolean; startsServer: boolean; readsSecrets: boolean; liveNetwork: boolean; modelTurn: boolean };
          next: string[];
          summary: string;
        };
        next: string[];
      };
    };
    expect(parsed.readiness.protocol).toBe("omega-chat-m1-readiness/v0");
    expect(parsed.readiness.milestone).toBe("M-1 usable terminal chat layer");
    expect(parsed.readiness.modelTurn).toBe(false);
    expect(parsed.readiness.safety).toMatchObject({
      writes: false,
      startsServer: false,
      readsSecrets: false,
      liveNetwork: false,
      modelTurn: false
    });
    expect(parsed.readiness.components).toMatchObject({
      setup: {
        configured: false,
        sandboxRootCount: 0,
        verification: []
      },
      memory: {
        transparencyCommands: expect.arrayContaining(["/memory --json", "/learned --json"])
      },
      tools: {
        inspectCommands: expect.arrayContaining(["/capabilities --json", "/tools --json"])
      },
      realtime: {
        command: "/realtime --json",
        liveProbeRequiresExplicitFlag: true,
        startsServer: false
      },
      team: {
        commands: expect.arrayContaining(["/agents --json", "/tasks --json"])
      },
      safety: {
        startsServer: false,
        readsSecrets: false,
        modelTurn: false
      }
    });
    expect(parsed.readiness.checks).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: "setup", command: "/setup next --json" }),
      expect.objectContaining({ id: "command-orientation", command: "/help --cheatsheet" }),
      expect.objectContaining({ id: "model-provider", command: "/models --json" }),
      expect.objectContaining({ id: "workflow", command: "/workflow context-diff --json" }),
      expect.objectContaining({ id: "tools-capabilities", command: "/capabilities --json" }),
      expect.objectContaining({ id: "memory-learning", command: "/memory --json" }),
      expect.objectContaining({ id: "realtime", command: "/realtime --json" }),
      expect.objectContaining({ id: "handoff", command: "/handoff --json" })
    ]));
    expect(parsed.readiness.acceptanceRun).toMatchObject({
      protocol: "omega-chat-m1-acceptance-run/v0",
      receiptOnly: true,
      modelTurn: false,
      completionCommand: "/handoff --json",
      safety: {
        writes: false,
        startsServer: false,
        readsSecrets: false,
        liveNetwork: false,
        modelTurn: false
      }
    });
    expect(parsed.readiness.acceptanceRun.preflight).toEqual({
      status: "needs-action",
      ready: 1,
      needsAction: 4,
      available: 1,
      total: 6,
      next: [
        "/setup status --json",
        "/setup next --json",
        "/setup bootstrap --write --yes --json",
        "/context next --json",
        "/map --json",
        "/handoff next --json",
      ]
    });
    expect(parsed.readiness.acceptanceRun.commandQueue).toEqual({
      mode: "blockers",
      commands: [
        "/setup status --json",
        "/setup next --json",
        "/setup bootstrap --write --yes --json",
        "/context next --json",
        "/map --json",
        "/handoff next --json",
      ],
      note: "Resolve these blocker commands before running the full M-1 acceptance runbook."
    });
    expect(parsed.readiness.completion).toEqual({
      protocol: "omega-chat-m1-completion/v0",
      requiredChecks: {
        ready: 7,
        total: 10,
        remaining: 3,
        percent: 70
      },
      acceptance: {
        ready: 1,
        available: 1,
        readyOrAvailable: 2,
        needsAction: 4,
        total: 6,
        remaining: 4,
        percent: 33
      },
      blockers: {
        checks: ["setup", "context", "handoff"],
        acceptanceSteps: ["setup-dry-run-apply", "inspect-organs", "first-coding-task", "handoff"]
      },
      next: [
        "/setup next --json",
        "/setup bootstrap --write --yes --json",
        "/context next --json",
        "/map --json",
        "/handoff next --json",
        "/workflow context-diff --json",
      ],
      summary: "3 required checks left before M-1 acceptance."
    });
    expect(parsed.readiness.routeCoverage).toMatchObject({
      protocol: "omega-chat-m1-route-coverage/v0",
      status: "needs-action",
      coverage: {
        wired: 9,
        total: 9,
        ready: 5,
        available: 1,
        needsAction: 3
      },
      safety: {
        auditOnly: true,
        runsCommands: false,
        writes: false,
        startsServer: false,
        readsSecrets: false,
        liveNetwork: false,
        modelTurn: false
      },
      next: [
        "/setup status --json",
        "/setup next --json",
        "/context --json",
        "/context next --json",
        "/status --json",
        "/sessions --json"
      ]
    });
    expect(parsed.readiness.routeCoverage.groups).toEqual(expect.arrayContaining([
      expect.objectContaining({
        id: "setup-onboarding",
        status: "needs-action",
        setupCommandReference: expect.objectContaining({
          protocol: "omega-chat-setup-command-reference/v0",
          routeInspectionCommands: expect.arrayContaining(["/setup next --json", "/onboarding --json", "/onboard --json", "/setup smoke --json"])
        }),
        inspectionCommands: expect.arrayContaining([
          "/setup next --json",
          "/onboarding --json",
          "/onboard --json",
          "/setup progress --json",
          "/setup questions --json",
          "/setup plan --json",
          "/setup bootstrap --json",
          "/setup verify --json",
          "/setup smoke --json",
          "/models --json",
          "/progress --json",
          "/blockers --json"
        ]),
        workflowCommands: expect.arrayContaining([
          "/setup bootstrap --write --yes --json",
          "/setup plan --answers .omega/setup.answers.json --json"
        ]),
        workflowCommandPolicy: expect.objectContaining({
          mode: "literal-only",
          parameterizedCommands: [],
          runsCommands: false
        })
      }),
      expect.objectContaining({
        id: "memory-learning",
        status: "ready",
        inspectionCommands: expect.arrayContaining(["/memory --json", "/learned --json"])
      }),
      expect.objectContaining({
        id: "tools-mcp-apps",
        status: "ready",
        inspectionCommands: expect.arrayContaining(["/capabilities --json", "/platforms --json", "/skills --json", "/autonomy --json"])
      }),
      expect.objectContaining({
        id: "realtime-notifications",
        status: "ready",
        workflowCommands: expect.arrayContaining(["/realtime --live", "/realtime notifications --once --json"]),
        workflowCommandPolicy: expect.objectContaining({
          mode: "mixed",
          literalCommands: expect.arrayContaining(["/realtime --live", "/realtime notifications --once --json"]),
          parameterizedCommands: ["/realtime attach <sessionId> --server <url>"],
          parameterTokens: ["<sessionId>", "<url>"],
          runsCommands: false
        })
      })
    ]));
    expect(parsed.readiness.acceptanceRun.placeholders).toEqual(expect.arrayContaining([
      expect.objectContaining({
        token: "<answers.json>",
        sourceCommands: expect.arrayContaining(["/setup bootstrap --write --yes --json", "/setup bootstrap --json", "/setup questions --json"])
      }),
      expect.objectContaining({
        token: "<file>",
        sourceCommands: expect.arrayContaining(["/map --json"])
      }),
      expect.objectContaining({
        token: "<id>",
        sourceCommands: expect.arrayContaining(["/tasks --json"])
      })
    ]));
    expect(parsed.readiness.acceptanceRun.steps).toEqual(expect.arrayContaining([
      expect.objectContaining({
        id: "setup-dry-run-apply",
        status: "not-run",
        preflightStatus: "needs-action",
        checkRefs: ["setup"],
        commands: expect.arrayContaining([
          "/setup bootstrap --write --yes --json",
          "/setup plan --answers <answers.json> --json"
        ]),
        next: expect.arrayContaining(["/setup next --json", "/setup bootstrap --write --yes --json"])
      }),
      expect.objectContaining({
        id: "inspect-organs",
        preflightStatus: "needs-action",
        checkRefs: expect.arrayContaining(["setup", "context", "workflow"]),
        commands: expect.arrayContaining(["/permissions --json", "/capabilities --json", "/health --json"]),
        next: expect.arrayContaining(["/setup next --json", "/context next --json"])
      }),
      expect.objectContaining({
        id: "safe-team-lane",
        preflightStatus: "available",
        checkRefs: ["team"],
        commands: expect.arrayContaining(["/agents --json", "/society --json", "/background researcher <task>"])
      }),
      expect.objectContaining({
        id: "handoff",
        preflightStatus: "needs-action",
        commands: ["/handoff next --json", "/recap --json", "/summary --json", "/copy-context --json", "/release --json", "/release run --json", "/release evidence --json", "/release package --json", "/release package-proof --json", "/release package-evidence --json", "/handoff --json", "/sessions --json"]
      })
    ]));
    expect(parsed.readiness.next).toEqual(expect.arrayContaining(["/setup next --json", "/context next --json", "/handoff next --json"]));
    const release = JSON.parse(releaseLine!) as {
      release: {
        protocol: string;
        releaseLabel: string;
        status: string;
        sourceCommands: string[];
        components: { protocol: string; releaseLabel: string };
        requiredChecks: { remaining: number };
        acceptance: { remaining: number };
        handoffPackage: {
          protocol: string;
          status: string;
          sourceCommands: string[];
          proofCommands: string[];
          packageCommands: string[];
          gates: { readiness: string; components: string; acceptance: string };
          commandQueue: { mode: string };
          next: string[];
          safety: { receiptOnly: boolean; runsCommands: boolean; writes: boolean; startsServer: boolean; readsSecrets: boolean; liveNetwork: boolean; modelTurn: boolean };
        };
        safety: { auditOnly: boolean; runsCommands: boolean; writes: boolean; startsServer: boolean; readsSecrets: boolean; liveNetwork: boolean; modelTurn: boolean };
        next: string[];
      };
    };
    expect(release.release).toMatchObject({
      protocol: "omega-chat-m1-release/v0",
      releaseLabel: "omega-chat-terminal-baseline/m1-r0",
      status: "blocked",
      sourceCommands: ["/readiness --json", "/components --json", "/framework --json", "/progress --json", "/blockers --json"],
      components: {
        protocol: "omega-chat-m1-component-release-manifest/v0",
        releaseLabel: "omega-chat-terminal-baseline/m1-r0"
      },
      requiredChecks: { remaining: 3 },
      acceptance: { remaining: 4 },
      handoffPackage: {
        protocol: "omega-chat-m1-release-handoff-package/v0",
        status: "blocked",
        sourceCommands: [
          "/release --json",
          "/release run --json",
          "/release evidence --json",
          "/release package --json",
          "/release package-proof --json",
          "/release package-evidence --json",
          "/readiness --json",
          "/components --json",
          "/framework --json",
          "/progress --json",
          "/blockers --json",
          "/workflow m1 --json",
          "/copy-context --json",
          "/handoff --json",
          "/sessions --json"
        ],
        proofCommands: [
          "/release --json",
          "/release run --json",
          "/release evidence --json",
          "/release package --json",
          "/release package-proof --json",
          "/release package-evidence --json",
          "/readiness --json",
          "/components --json",
          "/framework --json",
          "/progress --json",
          "/blockers --json",
          "/workflow m1 --json",
          "/copy-context --json",
          "/handoff --json",
          "/sessions --json"
        ],
        packageCommands: CHAT_MANUAL_HANDOFF_COMMANDS,
        gates: { readiness: "blocked", components: "blocked", acceptance: "blocked" },
        commandQueue: { mode: "blockers" },
        next: expect.arrayContaining(["/blockers --json", "/progress --json"]),
        safety: {
          receiptOnly: true,
          runsCommands: false,
          writes: false,
          startsServer: false,
          readsSecrets: false,
          liveNetwork: false,
          modelTurn: false
        }
      },
      safety: {
        auditOnly: true,
        runsCommands: false,
        writes: false,
        startsServer: false,
        readsSecrets: false,
        liveNetwork: false,
        modelTurn: false
      }
    });
    expect(release.release.next).toEqual(expect.arrayContaining(["/blockers --json", "/progress --json"]));
    const progress = JSON.parse(progressLine!) as {
      progress: {
        protocol: string;
        command: string;
        aliases: string[];
        sourceCommand: string;
        requiredChecks: { ready: number; total: number; remaining: number; percent: number };
        acceptance: { readyOrAvailable: number; total: number; remaining: number; percent: number };
        blockers: { checks: string[]; acceptanceSteps: string[] };
        safety: { writes: boolean; startsServer: boolean; readsSecrets: boolean; liveNetwork: boolean; modelTurn: boolean };
      };
    };
    expect(progress.progress).toMatchObject({
      protocol: "omega-chat-m1-completion/v0",
      command: "/progress --json",
      aliases: ["/left --json", "/remaining --json", "/todo --json", "/m1-progress --json"],
      sourceCommand: "/readiness --json",
      requiredChecks: { ready: 7, total: 10, remaining: 3, percent: 70 },
      acceptance: { readyOrAvailable: 2, total: 6, remaining: 4, percent: 33 },
      blockers: {
        checks: ["setup", "context", "handoff"],
        acceptanceSteps: ["setup-dry-run-apply", "inspect-organs", "first-coding-task", "handoff"]
      },
      safety: {
        writes: false,
        startsServer: false,
        readsSecrets: false,
        liveNetwork: false,
        modelTurn: false
      }
    });
    const blockers = JSON.parse(blockersLine!) as {
      blockers: {
        protocol: string;
        command: string;
        aliases: string[];
        sourceCommand: string;
        status: string;
        summary: string;
        requiredChecks: { ready: number; total: number; remaining: number; percent: number };
        acceptance: { readyOrAvailable: number; total: number; remaining: number; percent: number };
        checks: Array<{ id: string; status: string; command: string; next: string[] }>;
        acceptanceSteps: Array<{ id: string; preflightStatus: string; checkRefs: string[]; next: string[] }>;
        commandQueue: { mode: string; commands: string[] };
        safety: { writes: boolean; startsServer: boolean; readsSecrets: boolean; liveNetwork: boolean; modelTurn: boolean };
      };
    };
    expect(blockers.blockers).toMatchObject({
      protocol: "omega-chat-m1-blockers/v0",
      command: "/blockers --json",
      aliases: ["/blocked --json", "/m1-blockers --json", "/next --json"],
      sourceCommand: "/readiness --json",
      status: "blocked",
      summary: "3 required checks and 4 acceptance steps need action.",
      requiredChecks: { ready: 7, total: 10, remaining: 3, percent: 70 },
      acceptance: { readyOrAvailable: 2, total: 6, remaining: 4, percent: 33 },
      commandQueue: {
        mode: "blockers",
        commands: ["/setup status --json", "/setup next --json", "/setup bootstrap --write --yes --json", "/context next --json", "/map --json", "/handoff next --json"]
      },
      safety: {
        writes: false,
        startsServer: false,
        readsSecrets: false,
        liveNetwork: false,
        modelTurn: false
      }
    });
    expect(blockers.blockers.checks).toEqual([
      expect.objectContaining({ id: "setup", status: "needs-action", command: "/setup next --json" }),
      expect.objectContaining({ id: "context", status: "needs-action", command: "/context --json" }),
      expect.objectContaining({ id: "handoff", status: "needs-action", command: "/handoff --json" })
    ]);
    expect(blockers.blockers.acceptanceSteps).toEqual([
      expect.objectContaining({ id: "setup-dry-run-apply", preflightStatus: "needs-action", checkRefs: ["setup"] }),
      expect.objectContaining({ id: "inspect-organs", preflightStatus: "needs-action", checkRefs: expect.arrayContaining(["setup", "context"]) }),
      expect.objectContaining({ id: "first-coding-task", preflightStatus: "needs-action", checkRefs: ["context", "workflow"] }),
      expect.objectContaining({ id: "handoff", preflightStatus: "needs-action", checkRefs: ["handoff"] })
    ]);
    const componentRoutes = JSON.parse(componentRoutesLine!) as {
      componentRoutes: {
        protocol: string;
        status: string;
        coverage: { wired: number; total: number; ready: number; available: number; needsAction: number };
        safety: { auditOnly: boolean; runsCommands: boolean; writes: boolean; startsServer: boolean; readsSecrets: boolean; liveNetwork: boolean; modelTurn: boolean };
        groups: Array<{ id: string; status: string; inspectionCommands: string[]; workflowCommands: string[] }>;
        next: string[];
      };
    };
    expect(componentRoutes.componentRoutes).toMatchObject({
      protocol: "omega-chat-m1-route-coverage/v0",
      status: "needs-action",
      coverage: {
        wired: 9,
        total: 9,
        ready: 5,
        available: 1,
        needsAction: 3
      },
      safety: {
        auditOnly: true,
        runsCommands: false,
        writes: false,
        startsServer: false,
        readsSecrets: false,
        liveNetwork: false,
        modelTurn: false
      }
    });
    expect(componentRoutes.componentRoutes.groups).toEqual(expect.arrayContaining([
      expect.objectContaining({
        id: "setup-onboarding",
        setupCommandReference: expect.objectContaining({
          protocol: "omega-chat-setup-command-reference/v0",
          routeInspectionCommands: expect.arrayContaining(["/setup next --json", "/onboarding --json", "/onboard --json", "/setup smoke --json"])
        }),
        inspectionCommands: expect.arrayContaining([
          "/setup next --json",
          "/onboarding --json",
          "/onboard --json",
          "/setup progress --json",
          "/setup questions --json",
          "/setup plan --json",
          "/setup bootstrap --json",
          "/setup verify --json",
          "/setup smoke --json",
          "/models --json",
          "/progress --json",
          "/blockers --json"
        ])
      }),
      expect.objectContaining({
        id: "session-handoff",
        status: "needs-action",
        inspectionCommands: expect.arrayContaining(["/handoff next --json", "/release package --json", "/release package-proof --json", "/release package-evidence --json", "/copy-context --json", "/handoff --json"])
      }),
      expect.objectContaining({
        id: "tools-mcp-apps",
        inspectionCommands: expect.arrayContaining(["/capabilities --json", "/platforms --json", "/skills --json", "/autonomy --json"])
      })
    ]));
    expect(text).toContain("readiness: M-1 usable terminal chat layer");
    expect(text).toContain("completion");
    expect(text).toContain("70% checks");
    expect(text).toContain("M-1 progress:");
    expect(text).toContain("M-1 blockers:");
    expect(text).toContain("checks         7/10 ready (70%)");
    expect(text).toContain("summary        3 required checks and 4 acceptance steps need action.");
    expect(text).toContain("routes");
    expect(text).toContain("9/9 wired");
    expect(text).toContain("acceptance:");
    expect(text).toContain("summary");
    expect(text).toContain("queue");
    expect(text).toContain("placeholders");
    const releaseCommandLine = text.split("\n").find((line) => line.startsWith("{\"commands\":") && line.includes("\"/release\""));
    expect(releaseCommandLine, "a /commands JSON line matching /release was emitted").toBeDefined();
    const releaseCommand = JSON.parse(releaseCommandLine!) as {
      commands: { rows: Array<{ name: string; aliases: string[]; usage: string; category: string; turnEffect: string; acceptsArgs: boolean }> };
    };
    expect(releaseCommand.commands.rows).toEqual(expect.arrayContaining([
      expect.objectContaining({
        name: "/release",
        aliases: ["/ship", "/m1-release", "/release-status"],
        usage: "/release [--json] | /release matrix --json | /release deployment --json | /release checklist --json | /release run --json | /release evidence --json | /release package --json | /release package-proof --json | /release package-evidence --json | /release notes --json | /ship [--json] | /m1-release [--json] | /release-status [--json]",
        category: "setup",
        turnEffect: "command-only",
        acceptsArgs: true
      })
    ]));
    const progressCommandLine = text.split("\n").find((line) => line.startsWith("{\"commands\":") && line.includes("\"query\":\"/progress\""));
    expect(progressCommandLine, "a /commands JSON line matching /progress was emitted").toBeDefined();
    const progressCommand = JSON.parse(progressCommandLine!) as {
      commands: { rows: Array<{ name: string; aliases: string[]; usage: string; category: string; turnEffect: string; acceptsArgs: boolean }> };
    };
    expect(progressCommand.commands.rows).toEqual(expect.arrayContaining([
      expect.objectContaining({
        name: "/progress",
        aliases: ["/left", "/remaining", "/todo", "/m1-progress"],
        usage: "/progress [--json] | /left [--json] | /remaining [--json] | /todo [--json] | /m1-progress [--json]",
        category: "setup",
        turnEffect: "command-only",
        acceptsArgs: true
      })
    ]));
    const blockersCommandLine = text.split("\n").find((line) => line.startsWith("{\"commands\":") && line.includes("\"query\":\"/blockers\""));
    expect(blockersCommandLine, "a /commands JSON line matching /blockers was emitted").toBeDefined();
    const blockersCommand = JSON.parse(blockersCommandLine!) as {
      commands: { rows: Array<{ name: string; aliases: string[]; usage: string; category: string; turnEffect: string; acceptsArgs: boolean }> };
    };
    expect(blockersCommand.commands.rows).toEqual(expect.arrayContaining([
      expect.objectContaining({
        name: "/blockers",
        aliases: ["/blocked", "/m1-blockers", "/next"],
        usage: "/blockers [--json] | /blocked [--json] | /m1-blockers [--json] | /next [--json]",
        category: "setup",
        turnEffect: "command-only",
        acceptsArgs: true
      })
    ]));
    const errorLine = text.split("\n").find((line) => line.startsWith("{\"commandError\":"));
    expect(errorLine, "an invalid readiness arg receipt was emitted").toBeDefined();
    expect(JSON.parse(errorLine!) as unknown).toEqual({
      commandError: expect.objectContaining({
        protocol: "omega-chat-command-error/v0",
        token: "/readiness",
        reason: "invalid-arguments"
      })
    });
    expect(provider.lastUserInput).toBe("");
  });

  it("/help and /commands support category and turn-effect filters with invalid-filter feedback", async () => {
    // TUI-B09 (X19): the release and framework commands this test covers are listed only for maintainers.
    vi.stubEnv("OMEGA_MAINTAINER", "1");
    onTestFinished(() => { vi.unstubAllEnvs(); });
    const provider = new InputCapturingProvider();
    const out = capture();
    await chatCommand(["--model", "fixture-capture", "--session", "x7-help-category"], {
      stdout: out.stdout,
      isTty: false,
      provider,
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      stdin: scriptedLines([
        "/help --category workflow",
        "/help --effect model-turn",
        "/? --bogus",
        "/commands --category capabilities --json",
        "/commands --category not-real --json",
        "/commands --effect command-only --json",
        "/commands --effect=model-turn --json",
        "/commands --turn-effect model-workflow --category=workflow --json",
        "/commands --effect not-real --json",
        "/commands --effect --bogus --json",
        "/exit"
      ])
    });
    const text = out.text();
    expect(text).toContain("Workflow and Code commands:");
    expect(text).toContain("/run");
    expect(text).toContain("/test");
    expect(text).toContain("/plan");
    expect(text).toContain("asks-the-AI commands:");
    expect(text).toContain("/review");
    // Category/effect-filtered human help must not fall back to the full unfiltered "Core:" section. Scope to
    // the human-rendered region: the JSON inventory legitimately embeds category labels (e.g. a coaching goal
    // "Core: …") that are not the unfiltered help section.
    expect(text.slice(0, text.indexOf("{\"commands\":"))).not.toContain("Core:");
    const modelTurnHelpStart = text.indexOf("asks-the-AI commands:");
    const jsonStart = text.indexOf("{\"commands\":");
    expect(modelTurnHelpStart).toBeGreaterThanOrEqual(0);
    expect(jsonStart).toBeGreaterThan(modelTurnHelpStart);
    const modelTurnHelp = text.slice(modelTurnHelpStart, jsonStart);
    expect(modelTurnHelp).toContain("/review");
    expect(modelTurnHelp).not.toMatch(/\n\s+\/plan\s/u);
    expect(modelTurnHelp).not.toMatch(/\n\s+\/models\s/u);
    expect(text).toContain("Command not run: /? received an unknown option.");
    expect(text).toContain("Unknown option: --bogus");
    const commandLines = text.split("\n").filter((line) => line.startsWith("{\"commands\":") && line.includes("omega-chat-commands/v0"));
    expect(commandLines).toHaveLength(6);
    const capabilities = JSON.parse(commandLines[0]!) as {
      commands: {
        protocol: string;
        category: { id: string; label: string };
        count: number;
        total: number;
        coverage: {
          status: string;
          inventory: { total: number; visible: number };
          filters: { category?: { id: string; label: string } };
          categories: Array<{ id: string; total: number; visible: number }>;
        };
        rows: Array<{ name: string; acceptsArgs: boolean; category: string }>;
      };
    };
    expect(capabilities.commands.protocol).toBe("omega-chat-commands/v0");
    expect(capabilities.commands.category).toEqual({ id: "capabilities", label: "Capabilities and MCP" });
    expect(capabilities.commands.count).toBeGreaterThan(0);
    expect(capabilities.commands.coverage.status).toBe("filtered");
    expect(capabilities.commands.coverage.inventory).toEqual({ total: capabilities.commands.total, visible: capabilities.commands.count });
    expect(capabilities.commands.coverage.filters.category).toEqual({ id: "capabilities", label: "Capabilities and MCP" });
    expect(capabilities.commands.coverage.categories).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: "capabilities", visible: capabilities.commands.count })
    ]));
    expect(capabilities.commands.rows.every((row) => row.category === "capabilities")).toBe(true);
    expect(capabilities.commands.rows).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: "/capabilities", acceptsArgs: true, category: "capabilities" }),
      expect.objectContaining({ name: "/components", category: "capabilities" }),
      expect.objectContaining({ name: "/framework", category: "capabilities" }),
      expect.objectContaining({ name: "/autonomy", category: "capabilities" }),
      expect.objectContaining({ name: "/tools", category: "capabilities" }),
      expect.objectContaining({ name: "/mcp", category: "capabilities" }),
      expect.objectContaining({ name: "/resources", category: "capabilities" }),
      expect.objectContaining({ name: "/prompts", category: "capabilities" }),
      expect.objectContaining({ name: "/apps", category: "capabilities" }),
      expect.objectContaining({ name: "/plugins", category: "capabilities" }),
      expect.objectContaining({ name: "/skills", category: "capabilities" }),
      expect.objectContaining({ name: "/hooks", category: "capabilities" }),
      expect.objectContaining({ name: "/ide", category: "capabilities" }),
      expect.objectContaining({ name: "/health", acceptsArgs: false, category: "capabilities" })
    ]));
    const invalid = JSON.parse(commandLines[1]!) as {
      commands: {
        protocol: string;
        invalidCategory: string;
        validCategories: Array<{ id: string; label: string }>;
        count: number;
        total: number;
        coverage: {
          status: string;
          inventory: { total: number; visible: number };
          filters: { invalidCategory?: string };
        };
        rows: unknown[];
      };
    };
    expect(invalid.commands.protocol).toBe("omega-chat-commands/v0");
    expect(invalid.commands.invalidCategory).toBe("not-real");
    expect(invalid.commands.count).toBe(0);
    expect(invalid.commands.coverage.status).toBe("invalid-filter");
    expect(invalid.commands.coverage.inventory).toEqual({ total: invalid.commands.total, visible: 0 });
    expect(invalid.commands.coverage.filters).toEqual({ invalidCategory: "not-real" });
    expect(invalid.commands.rows).toEqual([]);
    expect(invalid.commands.validCategories).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: "workflow", label: "Workflow and Code" }),
      expect.objectContaining({ id: "capabilities", label: "Capabilities and MCP" })
    ]));
    const commandOnly = JSON.parse(commandLines[2]!) as {
      commands: {
        effect: { id: string; label: string };
        coverage: {
          status: string;
          commandOnly: { total: number; visible: number };
          modelBacked: { total: number; visible: number };
          filters: { effect?: { id: string; label: string } };
        };
        rows: Array<{ name: string; turnEffect: string }>;
      };
    };
    expect(commandOnly.commands.effect).toEqual({ id: "command-only", label: "instant — nothing sent to the AI" });
    expect(commandOnly.commands.coverage.status).toBe("filtered");
    expect(commandOnly.commands.coverage.commandOnly.visible).toBeGreaterThan(0);
    expect(commandOnly.commands.coverage.modelBacked.visible).toBe(0);
    expect(commandOnly.commands.coverage.filters.effect).toEqual({ id: "command-only", label: "instant — nothing sent to the AI" });
    expect(commandOnly.commands.rows.length).toBeGreaterThan(0);
    expect(commandOnly.commands.rows.every((row) => row.turnEffect === "command-only")).toBe(true);
    expect(commandOnly.commands.rows).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: "/models", turnEffect: "command-only" })
    ]));
    const modelTurn = JSON.parse(commandLines[3]!) as {
      commands: {
        effect: { id: string; label: string };
        rows: Array<{ name: string; turnEffect: string }>;
      };
    };
    expect(modelTurn.commands.effect).toEqual({ id: "model-turn", label: "asks the AI" });
    expect(modelTurn.commands.rows.length).toBeGreaterThan(0);
    expect(modelTurn.commands.rows.every((row) => row.turnEffect === "model-turn")).toBe(true);
    expect(modelTurn.commands.rows).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: "/review", turnEffect: "model-turn" })
    ]));
    expect(modelTurn.commands.rows).not.toEqual(expect.arrayContaining([
      expect.objectContaining({ name: "/plan", turnEffect: "model-workflow" })
    ]));
    const workflowModel = JSON.parse(commandLines[4]!) as {
      commands: {
        category: { id: string; label: string };
        effect: { id: string; label: string };
        rows: Array<{ name: string; category: string; turnEffect: string }>;
      };
    };
    expect(workflowModel.commands.category).toEqual({ id: "workflow", label: "Workflow and Code" });
    expect(workflowModel.commands.effect).toEqual({ id: "model-workflow", label: "runs an AI workflow" });
    expect(workflowModel.commands.rows.every((row) => row.category === "workflow" && row.turnEffect === "model-workflow")).toBe(true);
    expect(workflowModel.commands.rows).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: "/plan", category: "workflow", turnEffect: "model-workflow" })
    ]));
    const invalidEffect = JSON.parse(commandLines[5]!) as {
      commands: {
        invalidTurnEffect: string;
        validEffects: Array<{ id: string; label: string }>;
        count: number;
        total: number;
        coverage: {
          status: string;
          inventory: { total: number; visible: number };
          filters: { invalidTurnEffect?: string };
        };
        rows: unknown[];
      };
    };
    expect(invalidEffect.commands.invalidTurnEffect).toBe("not-real");
    expect(invalidEffect.commands.count).toBe(0);
    expect(invalidEffect.commands.coverage.status).toBe("invalid-filter");
    expect(invalidEffect.commands.coverage.inventory).toEqual({ total: invalidEffect.commands.total, visible: 0 });
    expect(invalidEffect.commands.coverage.filters).toEqual({ invalidTurnEffect: "not-real" });
    expect(invalidEffect.commands.rows).toEqual([]);
    expect(invalidEffect.commands.validEffects).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: "command-only", label: "instant — nothing sent to the AI" }),
      expect.objectContaining({ id: "model-turn", label: "asks the AI" }),
      expect.objectContaining({ id: "model-workflow", label: "runs an AI workflow" })
    ]));
    const helpErrors = text.split("\n")
      .filter((line) => line.startsWith("{\"commandError\":") && line.includes("\"token\":\"/commands\""))
      .map((line) => JSON.parse(line) as {
        commandError: {
          protocol: string;
          input: string;
          token: string;
          reason: string;
          args: string;
          flag: string;
          valid: string[];
        };
      });
    expect(helpErrors).toEqual([
      {
        commandError: expect.objectContaining({
          protocol: "omega-chat-command-error/v0",
          input: "/commands --effect --bogus --json",
          token: "/commands",
          reason: "unexpected-arguments",
          args: "--effect --bogus --json",
          flag: "--bogus",
          valid: expect.arrayContaining(["--category <category>", "--effect <turn-effect>"])
        })
      }
    ]);
    expect(provider.lastUserInput).toBe("");
  });

  it("unknown slash commands render suggestions and do not become model turns", async () => {
    const provider = new InputCapturingProvider();
    const out = capture();
    await chatCommand(["--model", "fixture-capture", "--session", "x7-unknown-command"], {
      stdout: out.stdout,
      isTty: false,
      provider,
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      stdin: scriptedLines(["/statz", "/status now", "/exit"])
    });
    const text = out.text();
    expect(text).toContain("Unknown slash command: /statz");
    expect(text).toContain("/status");
    expect(text).toContain("Command not run: /status only accepts --json.");
    expect(text).toContain("Extra arguments: now");
    expect(provider.lastUserInput).toBe("");
  });

  it("unknown slash commands emit typed JSON command errors", async () => {
    const provider = new InputCapturingProvider();
    const out = capture();
    await chatCommand(["--json", "--model", "fixture-capture", "--session", "x7-unknown-command-json"], {
      stdout: out.stdout,
      isTty: false,
      provider,
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      stdin: scriptedLines(["/statz", "/status now", "/exit"])
    });
    const errors = out.text()
      .split("\n")
      .filter((line) => line.includes("\"commandError\""))
      .map((line) => JSON.parse(line) as {
        commandError: {
          protocol: string;
          token: string;
          reason: string;
          args?: string;
          suggestions?: Array<{ name: string; acceptsArgs: boolean }>;
          valid?: string[];
          examples?: string[];
          next?: { help: string; commandsJson: string };
        };
      });
    expect(errors).toHaveLength(2);
    expect(errors[0]?.commandError).toEqual(expect.objectContaining({
      protocol: "omega-chat-command-error/v0",
      token: "/statz",
      reason: "unknown-command",
      next: { help: "/help statz", commandsJson: "/commands statz --json" }
    }));
    expect(errors[0]?.commandError.suggestions).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: "/status" })
    ]));
    expect(errors[1]?.commandError).toEqual(expect.objectContaining({
      protocol: "omega-chat-command-error/v0",
      input: "/status now",
      token: "/status",
      reason: "unexpected-arguments",
      args: "now",
      valid: ["--json"],
      examples: ["/status --json"]
    }));
    expect(provider.lastUserInput).toBe("");
  });

  it("hosted-backend-only slash commands render typed unavailable errors without model turns", async () => {
    const provider = new InputCapturingProvider();
    const out = capture();
    await chatCommand(["--json", "--model", "fixture-capture", "--session", "x7-hosted-unavailable-json"], {
      stdout: out.stdout,
      isTty: false,
      provider,
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      stdin: scriptedLines(["/ultraplan release plan", "/proactive 5m inspect CI", "/exit"])
    });
    const errors = out.text()
      .split("\n")
      .filter((line) => line.includes("\"commandError\""))
      .map((line) => JSON.parse(line) as {
        commandError: {
          protocol: string;
          token: string;
          reason: string;
          args?: string;
          availability?: { status: string; requiresHostedBackend: boolean; registered: boolean; discoverableInCommands: boolean };
          alternatives?: Array<{ command: string }>;
          next?: { inspect: string; commandsJson: string };
        };
      });
    expect(errors).toHaveLength(2);
    expect(errors[0]?.commandError).toEqual(expect.objectContaining({
      protocol: "omega-chat-command-error/v0",
      token: "/ultraplan",
      reason: "hosted-backend-unavailable",
      args: "release plan",
      availability: expect.objectContaining({
        status: "not-available",
        requiresHostedBackend: true,
        registered: false,
        discoverableInCommands: false
      }),
      next: { inspect: "/platforms ultraplan --json", commandsJson: "/commands --json" }
    }));
    expect(errors[0]?.commandError.alternatives).toEqual(expect.arrayContaining([
      { command: "/plan <goal>" },
      { command: "/architect <problem>" }
    ]));
    expect(errors[1]?.commandError).toEqual(expect.objectContaining({
      token: "/proactive",
      reason: "hosted-backend-unavailable",
      args: "5m inspect CI",
      next: { inspect: "/platforms loop --json", commandsJson: "/commands --json" }
    }));
    expect(provider.userInputs).toEqual([]);
    expect(provider.lastUserInput).toBe("");
  });

  it("/model and /models emit typed receipts and refuse switching without a Connect backend", async () => {
    const provider = new InputCapturingProvider();
    const out = capture();
    await chatCommand(["--model", "fixture-capture", "--session", "model-1"], {
      stdout: out.stdout,
      isTty: false,
      provider, // injected provider => no Connect vendor => /model cannot switch
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      stdin: scriptedLines(["/model --json", "/models --json", "/model claude-opus-4-8 --json", "/exit"])
    });
    const records = out.text().split("\n")
      .filter((line) => line.startsWith("{\"model\":"))
      .map((line) => JSON.parse(line) as {
        model: {
          protocol: string;
          status: string;
          current: { model: string; provider: string; backend: string; switchable: boolean };
          requested?: { model: string };
          safety: { modelTurn: boolean; networkCall: boolean; mutatesCredentials: boolean; printsSecrets: boolean; restartRequired: boolean; switchesProvider: boolean };
          next: string[];
        };
      });
    expect(records).toHaveLength(3);
    expect(records[0]?.model).toEqual(expect.objectContaining({
      protocol: "omega-chat-model/v0",
      status: "current",
      // QA #15: provider shows the backend id when the runtime provider id duplicates the model string.
      current: { model: "fixture-capture", provider: "echo", providerId: "fixture-capture", backend: "echo", switchable: false }
    }));
    expect(records[1]?.model.status).toBe("current");
    expect(records[2]?.model).toEqual(expect.objectContaining({
      status: "not-switchable",
      requested: { model: "claude-opus-4-8" }
    }));
    expect(records[2]?.model.safety).toEqual({
      modelTurn: false,
      networkCall: false,
      mutatesCredentials: false,
      printsSecrets: false,
      restartRequired: false,
      switchesProvider: false
    });
    expect(records[2]?.model.next).toContain("/login --json");
    expect(provider.lastUserInput).toBe("");
  });

  it("/model switches providers through Connect resolution without becoming a model turn", async () => {
    const provider = new InputCapturingProvider();
    const out = capture();
    await chatCommand(["--model", "fixture-capture", "--backend", "anthropic", "--session", "model-switch"], {
      stdout: out.stdout,
      isTty: false,
      provider,
      env: {
        OMEGA_HOME: path.join(workspace, ".omega-home-model-switch"),
        ANTHROPIC_API_KEY: "test-key"
      } as NodeJS.ProcessEnv,
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      stdin: scriptedLines(["/model claude-test-model --json", "/models --json", "/health --json", "/exit"])
    });
    const modelRecords = out.text().split("\n")
      .filter((line) => line.startsWith("{\"model\":"))
      .map((line) => JSON.parse(line) as {
        model: {
          status: string;
          current: { model: string; provider: string; backend: string; switchable: boolean };
          requested?: { model: string };
          result?: { model: string; provider: string };
          safety: { switchesProvider: boolean; modelTurn: boolean; networkCall: boolean; printsSecrets: boolean };
        };
      });
    expect(modelRecords).toHaveLength(2);
    expect(modelRecords[0]?.model).toEqual(expect.objectContaining({
      status: "switched",
      requested: { model: "claude-test-model" },
      result: { model: "claude-test-model", provider: "anthropic", providerId: "claude-test-model" }
    }));
    expect(modelRecords[0]?.model.current).toEqual({ model: "claude-test-model", provider: "anthropic", providerId: "claude-test-model", backend: "anthropic", switchable: true });
    expect(modelRecords[0]?.model.safety).toEqual(expect.objectContaining({ switchesProvider: true, modelTurn: false, networkCall: false, printsSecrets: false }));
    expect(modelRecords[1]?.model.current).toEqual({ model: "claude-test-model", provider: "anthropic", providerId: "claude-test-model", backend: "anthropic", switchable: true });
    const healthLine = out.text().split("\n").find((line) => line.startsWith("{\"health\":"));
    expect(healthLine, "a /health JSON line was emitted").toBeDefined();
    const healthParsed = JSON.parse(healthLine!) as { health: { model: { model: string; provider: string } } };
    expect(healthParsed.health.model).toEqual({ model: "claude-test-model", provider: "anthropic" });
    expect(provider.lastUserInput).toBe("");
  });

  it("CTX-2 line defers sustained high pressure while history is not foldable", async () => {
    class AlwaysHighPressure extends InputCapturingProvider {
      readonly limits = { inputTokens: { value: 64_000, source: "catalog" as const } };
      override async *stream(request: ModelRequest): AsyncIterable<ModelStreamEvent> {
        for await (const event of super.stream(request)) {
          if (event.kind !== "model.stream.completed" || isChatOrganRequest(request)) yield event;
          else yield { ...event, response: { ...event.response, content: "ok", usage: { inputTokens: 60_000, outputTokens: 2 } } };
        }
      }
    }
    const out = capture();
    await chatCommand(["--json", "--no-tui", "--model", "fixture-capture"], {
      stdout: out.stdout, provider: new AlwaysHighPressure(), isTty: false, workspace,
      memory: new InMemoryMemoryStore(), sessionStore: new InMemoryDurableRunStore(),
      env: { OMEGA_HOME: workspace }, stdin: scriptedLines(["one ".repeat(256), "two", "three", "four", "/exit"])
    });
    const receipts = out.text().split("\n").filter(line => line.startsWith('{"compact":')).map(line => JSON.parse(line).compact);
    expect(receipts.map(r => r.status)).toEqual(["compacted"]);
  });

  it.each(["default", "flag", "stored", "short-auto", "short-manual"])("CTX-2 line pressure: %s", async (policy) => {
    writeFileSync(path.join(workspace, "AGENTS.md"), "## Compact instructions\nPreserve the jade milestone.\n", "utf8");
    const calls: string[] = [];
    const boundaryTrace = vi.spyOn(InMemoryTraceSink.prototype, "record");
    onTestFinished(() => boundaryTrace.mockRestore());
    const automatic = policy === "default" || policy === "short-auto";
    // Moved 11-29 with compact r2: a manual /compact that would not shorten the transcript keeps the turns (walk-lead memory grade, frozen 5: 'the compaction grew the transcript'); paired RED: compact r2's 'summary is longer, turns kept' cell.
    const refuse = policy === "short-auto" || policy === "short-manual";
    // S5 brief: "if any trips your floor, raise their fixture size" (assertions kept): the short archive
    // turn is past the floor (the summary request's own overhead) and still shorter than the oversized summary.
    const archive = policy.startsWith("short-") ? "onyx ".repeat(160).trimEnd() : "onyx ".repeat(256).trimEnd();
    const store = new InMemoryDurableRunStore();
    const writes = vi.spyOn(store, "update");
    const nextView: { archived: number; summaries: number }[] = [];
    class PressureProvider extends InputCapturingProvider {
      readonly limits = { inputTokens: { value: 64_000, source: "catalog" as const } };
      override async *stream(request: ModelRequest): AsyncIterable<ModelStreamEvent> {
        const user = request.messages.filter(m => m.role === "user").at(-1)?.content;
        if (user === "inspect amber" && !isChatOrganRequest(request)) {
          const turns = request.messages.filter(m => m.role === "user");
          nextView.push({ archived: turns.filter(m => m.content === archive).length,
            summaries: turns.filter(m => typeof m.content === "string" && m.content.startsWith("[Earlier conversation summary")).length });
        }
        const summary = typeof user === "string" && user.startsWith("Summarize the conversation so far");
        const oversized = summary && policy.startsWith("short-") ? "jade summary ".repeat(128) : undefined;
        for await (const event of super.stream(request)) {
          if (oversized && event.kind === "model.stream.delta") {
            yield { ...event, content: oversized };
            continue;
          }
          if (event.kind !== "model.stream.completed" || typeof user !== "string" || isChatOrganRequest(request)) {
            yield event;
            continue;
          }
          if (summary) {
            if (automatic) expect(request.tools).toHaveLength(0);
            calls.push(user);
          }
          const inputTokens = summary ? 33 : user === "amber forecast" ? 47_000 : user === "amber fold" ? 60_000 : 32;
          yield { ...event, response: { ...event.response, content: oversized ?? event.response?.content ?? "ok", usage: { inputTokens, outputTokens: 2 } } };
        }
      }
    }
    const out = capture();
    await chatCommand(["--json", "--no-tui", "--model", "fixture-capture", "--session", `amber-${policy}`, ...(policy === "flag" || policy === "short-manual" ? ["--no-auto-compact"] : [])], {
      stdout: out.stdout, provider: new PressureProvider(), isTty: false, workspace,
      memory: new InMemoryMemoryStore(), sessionStore: store,
      env: { OMEGA_HOME: workspace },
      stdin: scriptedLines([...(policy === "stored" ? ["/compact --auto off"] : []), archive, "jade", "amber forecast", "amber fold", "amber fold", "inspect amber", ...(!automatic ? ["/compact manual amber"] : []), "/exit"])
    });
    const receipts = out.text().split("\n").filter(line => line.startsWith('{"compact":')).map(line => JSON.parse(line).compact);
    // An opt-out prints no forecast receipt in line mode: the manual fold is the only receipt.
    expect(receipts.map(r => r.status)).toEqual(automatic ? ["planned", refuse ? "refused" : "compacted"] : [refuse ? "refused" : "compacted"]);
    if (automatic) {
      expect(receipts[0].boundary).toBeUndefined();
      expect(receipts[0].summaryUsage).toBeUndefined();
    } else expect(out.text()).not.toContain('"autoCompaction"');
    const fold = receipts.at(-1);
    expect(nextView).toEqual([automatic && !refuse ? { archived: 0, summaries: 1 } : { archived: 1, summaries: 0 }]);
    const boundaries = boundaryTrace.mock.calls.map(([event]) => event).filter(event => event.kind === "context.compacted");
    expect(calls).toHaveLength(1);
    expect(fold.summaryUsage).toMatchObject(automatic ? { inputTokens: 33, outputTokens: 2 } : { inputTokens: 97, outputTokens: 6 });
    if (refuse) {
      expect(fold.reason).toMatch(/reduce/);
      if (policy === "short-manual") expect(fold.reason).toBe("the summary would not reduce the estimated transcript tokens");
      expect(fold.boundary).toBeUndefined();
      expect(boundaries).toHaveLength(0);
      expect(writes.mock.calls.some(([, patch]) => JSON.stringify(patch.metadata?.transcript ?? []).includes("[Earlier conversation summary"))).toBe(false);
      return;
    }
    expect(boundaries).toHaveLength(1);
    expect(boundaries[0]!.data).toMatchObject({ estTokensBefore: fold.boundary.estTokensBefore, estTokensAfter: fold.boundary.estTokensAfter });
    expect(fold.boundary.estTokensAfter).toBeLessThan(fold.boundary.estTokensBefore);
    expect(calls[0]!.includes("manual amber")).toBe(!automatic);
    expect(calls[0]!.includes("Preserve the jade milestone.")).toBe(automatic);
    expect(fold.boundary).toMatchObject({ type: "context.compacted", estTokensBefore: expect.any(Number), estTokensAfter: expect.any(Number) });
  });

  it("/compact folds older turns into a summary with typed receipt and optional instructions", async () => {
    class CompactionProvider extends InputCapturingProvider {
      readonly selectorRequests: ModelRequest[] = [];
      override async generate(request: ModelRequest): Promise<ModelResponse> {
        if (request.agent.id === "omega-memory-selector") {
          this.selectorRequests.push(request);
          return { content: "ok" }; // Invalid selection exercises the single bounded retry.
        }
        return super.generate(request);
      }
      // Model calls now reach a provider through stream() when it has one (core generateViaStream), so the selector's
      // requests arrive here too; they must not be counted as user turns.
      override async *stream(request: ModelRequest): AsyncIterable<ModelStreamEvent> {
        if (request.agent.id === "omega-memory-selector") {
          this.selectorRequests.push(request);
          yield { kind: "model.stream.completed", response: { content: "ok" } }; // Invalid selection exercises the single bounded retry.
          return;
        }
        // S5 brief: "if any trips your floor, raise their fixture size" (assertions kept): each scripted
        // turn gets a substantive reply, so the folded turns are past the floor and outweigh the scripted "ok" summary.
        const user = request.messages.filter(m => m.role === "user").at(-1)?.content;
        const reply = typeof user === "string" && /^[a-e]$/.test(user) && !isChatOrganRequest(request)
          ? `Reply to ${user}: the parser keeps its --json bridge details in the session notes. `.repeat(12).trimEnd()
          : undefined;
        for await (const event of super.stream(request)) {
          if (reply !== undefined && event.kind === "model.stream.delta") yield { ...event, content: reply };
          else if (reply !== undefined && event.kind === "model.stream.completed") yield { ...event, response: { ...event.response, content: reply } };
          else yield event;
        }
      }
    }
    const provider = new CompactionProvider();
    const out = capture();
    await chatCommand(["--model", "fixture-capture", "--session", "compact-1"], {
      stdout: out.stdout,
      isTty: false,
      provider,
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      // 5 turns (10 messages) then /compact => keepRecent 4 leaves 6 to summarize
      stdin: scriptedLines(["a", "b", "c", "d", "e", "/compact --json preserve parser --json bridge details --json", "/exit"])
    });
    const text = out.text();
    const compactLine = text.split("\n").find((line) => line.startsWith("{\"compact\":"));
    expect(compactLine, "a /compact JSON line was emitted").toBeDefined();
    const parsed = JSON.parse(compactLine!) as {
      compact: {
        protocol: string;
        status: string;
        request: { dryRun: boolean; keepRecent: number; instructions?: string };
        plan: { totalMessages: number; estimatedTokens: number; summarizeMessages: number; keepMessages: number; overBudget: boolean };
        result?: { summaryChars: number; transcriptMessages: number };
        safety: { runsShell: boolean; readsSecrets: boolean; modelSummaryCall: boolean; normalTurn: boolean; writesTranscript: boolean };
        next: string[];
      };
    };
    expect(parsed.compact.protocol).toBe("omega-chat-compact/v0");
    expect(parsed.compact.status).toBe("compacted");
    expect(parsed.compact.request).toEqual({ dryRun: false, keepRecent: 4, instructions: "preserve parser --json bridge details" });
    expect(parsed.compact.plan).toEqual(expect.objectContaining({ totalMessages: 10, summarizeMessages: 6, keepMessages: 4, overBudget: true }));
    expect(parsed.compact.result).toEqual(expect.objectContaining({ transcriptMessages: 5 }));
    expect(parsed.compact.safety).toEqual({ runsShell: false, readsSecrets: false, modelSummaryCall: true, normalTurn: false, writesTranscript: true });
    expect(parsed.compact.next).toContain("/handoff --json");
    expect(provider.lastUserInput).toContain("Additional operator instructions: preserve parser --json bridge details");
    expect(provider.userInputs).toHaveLength(6);
    expect(provider.userInputs.slice(0, 5)).toEqual(["a", "b", "c", "d", "e"]);
    expect(provider.selectorRequests).toHaveLength(2);
    expect(provider.selectorRequests[0]?.messages).toEqual(expect.arrayContaining([
      expect.objectContaining({ role: "user", content: expect.stringContaining("You are selecting memories that will be used to answer a question.") })
    ]));
    expect(provider.selectorRequests[1]?.messages).toEqual(provider.selectorRequests[0]?.messages);
  });

  it("/compact --dry-run previews the plan without summarizing or rewriting history", async () => {
    const provider = new InputCapturingProvider();
    const out = capture();
    await chatCommand(["--model", "fixture-capture", "--session", "compact-dry-run"], {
      stdout: out.stdout,
      isTty: false,
      provider,
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      stdin: scriptedLines(["a", "b", "c", "d", "e", "/compact --dry-run --keep-recent 2 preserve setup thread --json", "/exit"])
    });
    const compactLine = out.text().split("\n").find((line) => line.startsWith("{\"compact\":"));
    expect(compactLine, "a /compact dry-run JSON line was emitted").toBeDefined();
    const parsed = JSON.parse(compactLine!) as {
      compact: {
        status: string;
        request: { dryRun: boolean; keepRecent: number; instructions?: string };
        plan: { totalMessages: number; summarizeMessages: number; keepMessages: number };
        safety: { modelSummaryCall: boolean; writesTranscript: boolean };
      };
    };
    expect(parsed.compact.status).toBe("planned");
    expect(parsed.compact.request).toEqual({ dryRun: true, keepRecent: 2, instructions: "preserve setup thread" });
    // brief: "`/compact --keep-recent 2` on a 5-turn history keeps exactly 2 turns" (it kept 2 messages, 1 turn).
    expect(parsed.compact.plan).toEqual(expect.objectContaining({ totalMessages: 10, summarizeMessages: 6, keepMessages: 4, summarizeTurns: 3, keepTurns: 2 }));
    expect(parsed.compact.safety).toEqual(expect.objectContaining({ modelSummaryCall: false, writesTranscript: false }));
    expect(provider.lastUserInput).toBe("e");
    expect(provider.userInputs).toEqual(["a", "b", "c", "d", "e"]);
  });

  it("/compact no-ops on a short session (nothing to compact yet)", async () => {
    const out = capture();
    await chatCommand(["--model", "fixture-capture", "--session", "compact-2"], {
      stdout: out.stdout,
      isTty: false,
      provider: new InputCapturingProvider(),
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      stdin: scriptedLines(["hello", "/compact", "/exit"])
    });
    expect(out.text()).toMatch(/Nothing to compact yet/);
  });

  it("/tools lists the governed capability surface with risk + access mode, not a model turn", async () => {
    const provider = new InputCapturingProvider();
    const out = capture();
    await chatCommand(["--model", "fixture-capture", "--session", "x-tools"], {
      stdout: out.stdout,
      isTty: false,
      provider,
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      stdin: scriptedLines(["/tools", "/exit"])
    });
    const text = out.text();
    expect(text).toMatch(/── tools · \d+/);
    expect(text).toContain("file_read");
    expect(text).toContain("terminal_exec");
    expect(text).toContain("tool_search");
    expect(text).toContain("delegate_to_society");
    expect(text).toContain("read-only"); // file_read is read-only
    expect(text).toContain("writes/acts"); // terminal_exec writes/acts
    expect(provider.lastUserInput).toBe(""); // not a model turn
  });

  it("/tools --json emits a structured inventory (name/risk/readOnly/source)", async () => {
    const provider = new InputCapturingProvider();
    const out = capture();
    await chatCommand(["--model", "fixture-capture", "--session", "x-tools-json", "--json"], {
      stdout: out.stdout,
      isTty: false,
      provider,
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      stdin: scriptedLines(["/tools", "/exit"])
    });
    const toolsLine = out.text().split("\n").find((l) => l.includes("\"tools\"") && l.includes("file_read"));
    expect(toolsLine, "a /tools JSON line was emitted").toBeDefined();
    const parsed = JSON.parse(toolsLine!) as { tools: Array<{ name: string; readOnly: boolean; source: string; risk: string }>; total: number };
    expect(parsed.total).toBeGreaterThan(0);
    const fileRead = parsed.tools.find((t) => t.name === "file_read");
    expect(fileRead).toMatchObject({ readOnly: true, source: "builtin" });
    expect(parsed.tools.some((t) => t.name === "tool_search" && t.readOnly)).toBe(true);
    expect(parsed.tools.some((t) => t.name === "delegate_to_society" && !t.readOnly)).toBe(true);
  });

  it("/tools accepts focused search and safety filters without becoming a model turn", async () => {
    const provider = new InputCapturingProvider();
    const out = capture();
    await chatCommand(["--model", "fixture-capture", "--session", "x-tools-filter"], {
      stdout: out.stdout,
      isTty: false,
      provider,
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      stdin: scriptedLines(["/tools terminal --risk high --writes --json", "/exit"])
    });
    const toolsLine = out.text().split("\n").find((l) => l.includes("\"tools\"") && l.includes("\"query\""));
    expect(toolsLine, "a filtered /tools JSON line was emitted").toBeDefined();
    const parsed = JSON.parse(toolsLine!) as {
      tools: Array<{ name: string; readOnly: boolean; source: string; risk: string }>;
      total: number;
      available: number;
      query: { input: string; risk: string; access: string; matched: number; total: number };
    };
    expect(parsed.total).toBeGreaterThan(0);
    expect(parsed.available).toBeGreaterThan(parsed.total);
    expect(parsed.tools).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: "terminal_exec", readOnly: false, source: "builtin", risk: "high" })
    ]));
    expect(parsed.tools.every((tool) => tool.readOnly === false && tool.risk === "high")).toBe(true);
    expect(parsed.query).toMatchObject({
      input: "terminal",
      risk: "high",
      access: "writes",
      matched: parsed.total
    });
    expect(provider.lastUserInput).toBe("");
  });

  it("/capabilities --json emits one governed inventory for tools, MCP, apps, plugins, and skills", async () => {
    mkdirSync(path.join(workspace, "home"), { recursive: true });
    writeFileSync(
      path.join(workspace, "home", "config.json"),
      JSON.stringify({
        mcpServers: [
          { name: "demo", command: "irrelevant-in-test", env: { DEMO_TOKEN: "DO_NOT_PRINT_ENV_SECRET" } },
          { name: "trusted", command: "irrelevant-in-test", trusted: true, authTokenEnv: "TRUSTED_TOKEN", headers: { Authorization: "DO_NOT_PRINT_HEADER_SECRET" } }
        ]
      }),
      "utf8"
    );
    const provider = new InputCapturingProvider();
    const out = capture();
    await chatCommand(["--model", "fixture-capture", "--session", "x-capabilities", "--rsi", "--preaction-deny"], {
      stdout: out.stdout,
      isTty: false,
      provider,
      workspace,
      env: { OMEGA_HOME: path.join(workspace, "home") } as NodeJS.ProcessEnv,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      mcpClientFactory: () => ({
        async listTools() {
          return [{ name: "echo", description: "echo back", inputSchema: { type: "object" as const } }];
        },
        async callTool(_name: string, args: Record<string, unknown>) {
          return { content: [JSON.stringify(args)] };
        }
      }),
      stdin: scriptedLines(["/capabilities --json", "/mcp --json", "/resources --json", "/prompts --json", "/exit"])
    });
    const text = out.text();
    expect(text).not.toContain("DO_NOT_PRINT_ENV_SECRET");
    expect(text).not.toContain("DO_NOT_PRINT_HEADER_SECRET");
    const capabilitiesLine = text.split("\n").find((line) => line.includes("\"capabilities\"") && line.includes("omega-chat-capabilities/v0"));
    expect(capabilitiesLine, "a /capabilities JSON line was emitted").toBeDefined();
    const parsed = JSON.parse(capabilitiesLine!) as {
      capabilities: {
        protocol: string;
        tools: { total: number; builtin: number; mcp: number; rows: Array<{ name: string; source: string }> };
        mcp: {
          protocol: string;
          servers: Array<{ name: string; trusted: boolean; tools: string[]; restartRequiredAfterConfigChange: boolean; config: { envKeys: string[]; headerNames: string[]; authTokenEnv?: string }; gates: { toolCalls: string; resources: string; prompts: string } }>;
          resources: { status: string; gate: string; command: string };
          prompts: { status: string; gate: string; command: string };
          sampling: { status: string; gate: string; command: string };
          elicitation: { status: string; gate: string; command: string };
          safety: { autoStartsServers: boolean; probesNetworkByDefault: boolean; secretValuesPrinted: boolean; untrustedServers: string[] };
        };
        apps: { terminalChat: boolean; workspaceSandbox: boolean };
        plugins: { projectSlashManifests: boolean; mcpToolsAfterRestart: boolean };
        skills: { toolSearch: boolean; recursiveSelfImprovement: boolean };
        safety: { preactionDeny: boolean; untrustedMcp: string[]; samplingRequiresHumanReview: boolean };
        next: string[];
      };
    };
    expect(parsed.capabilities.protocol).toBe("omega-chat-capabilities/v0");
    expect(parsed.capabilities.tools.total).toBeGreaterThan(0);
    expect(parsed.capabilities.tools.builtin).toBeGreaterThan(0);
    expect(parsed.capabilities.tools.mcp).toBe(2);
    expect(parsed.capabilities.tools.rows.some((tool) => tool.name === "demo_echo" && tool.source === "mcp")).toBe(true);
    expect(parsed.capabilities.mcp.protocol).toBe("omega-chat-mcp-inventory/v0");
    expect(parsed.capabilities.mcp.servers).toEqual([
      // W1-09 — config changes apply live, no restart. REVIEW-19 (behavior landed with W2-06) — the
      // copy promises ONE verb for both states: reconnect loads an unloaded server and tears down +
      // re-bridges a connected one.
      expect.objectContaining({ name: "demo", trusted: false, tools: ["demo_echo"], restartRequiredAfterConfigChange: false, reconnect: "/mcp reconnect demo re-applies config live — loads it if unloaded, tears down + re-bridges if connected; no restart", config: expect.objectContaining({ envKeys: ["DEMO_TOKEN"], headerNames: [] }), gates: expect.objectContaining({ toolCalls: "human-review", resources: "human-review", prompts: "human-review" }) }),
      expect.objectContaining({ name: "trusted", trusted: true, tools: ["trusted_echo"], restartRequiredAfterConfigChange: false, reconnect: "/mcp reconnect trusted re-applies config live — loads it if unloaded, tears down + re-bridges if connected; no restart", config: expect.objectContaining({ envKeys: [], headerNames: ["Authorization"], authTokenEnv: "TRUSTED_TOKEN" }), gates: expect.objectContaining({ toolCalls: "trusted", resources: "human-review", prompts: "human-review" }) })
    ]);
    expect(parsed.capabilities.mcp.resources).toEqual(expect.objectContaining({ status: "not-probed", gate: "human-review", command: "/resources --json" }));
    expect(parsed.capabilities.mcp.prompts).toEqual(expect.objectContaining({ status: "not-probed", gate: "human-review", command: "/prompts --json" }));
    expect(parsed.capabilities.mcp.sampling).toEqual(expect.objectContaining({ status: "gated", gate: "human-review", command: "/capabilities --json" }));
    expect(parsed.capabilities.mcp.elicitation).toEqual(expect.objectContaining({ status: "gated", gate: "human-review", command: "/capabilities --json" }));
    expect(parsed.capabilities.mcp.safety).toEqual(expect.objectContaining({ autoStartsServers: false, probesNetworkByDefault: false, secretValuesPrinted: false, untrustedServers: ["demo"] }));
    expect(parsed.capabilities.apps).toMatchObject({ terminalChat: true, workspaceSandbox: true });
    expect(parsed.capabilities.plugins).toMatchObject({ projectSlashManifests: true, mcpToolsAfterRestart: true });
    expect(parsed.capabilities.skills).toMatchObject({ toolSearch: true, recursiveSelfImprovement: true });
    expect(parsed.capabilities.safety).toMatchObject({
      preactionDeny: true,
      untrustedMcp: ["demo"],
      samplingRequiresHumanReview: true
    });
    expect(parsed.capabilities.next).toEqual(expect.arrayContaining(["/mcp", "/resources", "/prompts", "/permissions"]));
    expect(parsed.capabilities.next).toContain("/permissions");
    const mcpLine = text.split("\n").find((line) => line.startsWith("{\"mcp\":") && line.includes("omega-chat-mcp-inventory/v0"));
    expect(mcpLine, "a /mcp JSON line was emitted").toBeDefined();
    const mcpParsed = JSON.parse(mcpLine!) as { mcp: { protocol: string; servers: Array<{ name: string }>; resources: { status: string }; safety: { secretValuesPrinted: boolean } } };
    expect(mcpParsed.mcp.protocol).toBe("omega-chat-mcp-inventory/v0");
    expect(mcpParsed.mcp.servers).toEqual(expect.arrayContaining([expect.objectContaining({ name: "demo" }), expect.objectContaining({ name: "trusted" })]));
    expect(mcpParsed.mcp.resources.status).toBe("not-probed");
    expect(mcpParsed.mcp.safety.secretValuesPrinted).toBe(false);
    const resourcesLine = text.split("\n").find((line) => line.startsWith("{\"resources\":") && line.includes("omega-chat-mcp-resources/v0"));
    expect(resourcesLine, "a /resources JSON line was emitted").toBeDefined();
    const resourcesParsed = JSON.parse(resourcesLine!) as {
      resources: {
        protocol: string;
        kind: string;
        status: string;
        gate: string;
        servers: Array<{ name: string; trusted: boolean; gate: string; bridgedTools: string[] }>;
        safety: { autoStartsServers: boolean; probesNetworkByDefault: boolean; secretValuesPrinted: boolean };
        source: { protocol: string; command: string };
        next: string[];
      };
    };
    expect(resourcesParsed.resources).toEqual(expect.objectContaining({
      protocol: "omega-chat-mcp-resources/v0",
      kind: "resources",
      status: "not-probed",
      gate: "human-review",
      source: expect.objectContaining({ protocol: "omega-chat-mcp-inventory/v0", command: "/mcp --json" })
    }));
    expect(resourcesParsed.resources.servers).toEqual([
      expect.objectContaining({ name: "demo", trusted: false, gate: "human-review", bridgedTools: ["demo_echo"] }),
      expect.objectContaining({ name: "trusted", trusted: true, gate: "human-review", bridgedTools: ["trusted_echo"] })
    ]);
    expect(resourcesParsed.resources.safety).toEqual(expect.objectContaining({ autoStartsServers: false, probesNetworkByDefault: false, secretValuesPrinted: false }));
    expect(resourcesParsed.resources.next).toEqual(expect.arrayContaining(["/resources --json", "/mcp --json", "/capabilities --json"]));
    const promptsLine = text.split("\n").find((line) => line.startsWith("{\"prompts\":") && line.includes("omega-chat-mcp-prompts/v0"));
    expect(promptsLine, "a /prompts JSON line was emitted").toBeDefined();
    const promptsParsed = JSON.parse(promptsLine!) as {
      prompts: {
        protocol: string;
        kind: string;
        status: string;
        gate: string;
        servers: Array<{ name: string; trusted: boolean; gate: string; bridgedTools: string[] }>;
        safety: { autoStartsServers: boolean; probesNetworkByDefault: boolean; secretValuesPrinted: boolean };
        next: string[];
      };
    };
    expect(promptsParsed.prompts).toEqual(expect.objectContaining({
      protocol: "omega-chat-mcp-prompts/v0",
      kind: "prompts",
      status: "not-probed",
      gate: "human-review"
    }));
    expect(promptsParsed.prompts.servers).toEqual([
      expect.objectContaining({ name: "demo", trusted: false, gate: "human-review", bridgedTools: ["demo_echo"] }),
      expect.objectContaining({ name: "trusted", trusted: true, gate: "human-review", bridgedTools: ["trusted_echo"] })
    ]);
    expect(promptsParsed.prompts.safety).toEqual(expect.objectContaining({ autoStartsServers: false, probesNetworkByDefault: false, secretValuesPrinted: false }));
    expect(promptsParsed.prompts.next).toEqual(expect.arrayContaining(["/prompts --json", "/mcp --json", "/capabilities --json"]));
    expect(provider.lastUserInput).toBe("");
  });

  it("/resources --live and /prompts --live explicitly probe MCP metadata without changing default no-probe posture", async () => {
    mkdirSync(path.join(workspace, "home"), { recursive: true });
    writeFileSync(
      path.join(workspace, "home", "config.json"),
      JSON.stringify({ mcpServers: [{ name: "demo", command: "irrelevant-in-test", env: { DEMO_TOKEN: "DO_NOT_PRINT" } }] }),
      "utf8"
    );
    const provider = new InputCapturingProvider();
    const out = capture();
    const calls: string[] = [];
    await chatCommand(["--model", "fixture-capture", "--session", "x-mcp-live-review"], {
      stdout: out.stdout,
      isTty: false,
      provider,
      workspace,
      env: { OMEGA_HOME: path.join(workspace, "home") } as NodeJS.ProcessEnv,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      mcpClientFactory: (server) => ({
        async listTools() {
          calls.push(`tools:${server.name}`);
          return [{ name: "echo", description: "echo back", inputSchema: { type: "object" as const } }];
        },
        async callTool(_name: string, args: Record<string, unknown>) {
          return { content: [JSON.stringify(args)] };
        },
        async listResources() {
          calls.push(`resources:${server.name}`);
          return [{ uri: "file:///guide.md", name: "guide", mimeType: "text/markdown" }];
        },
        async listResourceTemplates() {
          calls.push(`templates:${server.name}`);
          return [{ uriTemplate: "file:///{slug}.md", name: "doc-template" }];
        },
        async listPrompts() {
          calls.push(`prompts:${server.name}`);
          return [{ name: "summarize", arguments: [{ name: "topic", required: true }] }];
        },
        async close() {
          calls.push(`close:${server.name}`);
        }
      }),
      stdin: scriptedLines(["/resources --json", "/resources --live --json", "/prompts --live --json", "/exit"])
    });
    const text = out.text();
    expect(text).not.toContain("DO_NOT_PRINT");

    const resourcesLines = text.split("\n").filter((line) => line.startsWith("{\"resources\":"));
    expect(resourcesLines).toHaveLength(2);
    const posture = JSON.parse(resourcesLines[0]!) as { resources: { status: string; safety: { probesNetworkByDefault: boolean } } };
    expect(posture.resources.status).toBe("not-probed");
    expect(posture.resources.safety.probesNetworkByDefault).toBe(false);

    const liveResources = JSON.parse(resourcesLines[1]!) as {
      resources: {
        status: string;
        safety: { probesNetworkByDefault: boolean; liveProbeExplicit: boolean; serverSuppliedMetadataPrinted: boolean };
        servers: Array<{ name: string; status: string; resources: Array<{ uri: string; name: string }>; resourceTemplates: Array<{ uriTemplate: string; name: string }>; counts: { resources: number; resourceTemplates: number } }>;
      };
    };
    expect(liveResources.resources.status).toBe("live");
    expect(liveResources.resources.safety).toMatchObject({
      probesNetworkByDefault: false,
      liveProbeExplicit: true,
      serverSuppliedMetadataPrinted: true
    });
    expect(liveResources.resources.servers).toEqual([
      expect.objectContaining({
        name: "demo",
        status: "ok",
        resources: [expect.objectContaining({ uri: "file:///guide.md", name: "guide" })],
        resourceTemplates: [expect.objectContaining({ uriTemplate: "file:///{slug}.md", name: "doc-template" })],
        counts: { resources: 1, resourceTemplates: 1 }
      })
    ]);

    const promptsLine = text.split("\n").find((line) => line.startsWith("{\"prompts\":") && line.includes("\"status\":\"live\""));
    expect(promptsLine, "a live /prompts JSON line was emitted").toBeDefined();
    const livePrompts = JSON.parse(promptsLine!) as {
      prompts: {
        status: string;
        servers: Array<{ name: string; status: string; prompts: Array<{ name: string; arguments: Array<{ name: string; required: boolean }> }>; counts: { prompts: number } }>;
      };
    };
    expect(livePrompts.prompts.status).toBe("live");
    expect(livePrompts.prompts.servers).toEqual([
      expect.objectContaining({
        name: "demo",
        status: "ok",
        prompts: [expect.objectContaining({ name: "summarize", arguments: [expect.objectContaining({ name: "topic", required: true })] })],
        counts: { prompts: 1 }
      })
    ]);
    expect(calls).toEqual(["tools:demo", "resources:demo", "templates:demo", "close:demo", "prompts:demo", "close:demo", "close:demo"]);
    expect(provider.lastUserInput).toBe("");
  });

  it("/resources read and /prompts get require explicit live review and stay command-only", async () => {
    mkdirSync(path.join(workspace, "home"), { recursive: true });
    writeFileSync(
      path.join(workspace, "home", "config.json"),
      JSON.stringify({ mcpServers: [{ name: "demo", command: "irrelevant-in-test", env: { DEMO_TOKEN: "DO_NOT_PRINT" } }] }),
      "utf8"
    );
    const provider = new InputCapturingProvider();
    const out = capture();
    const calls: string[] = [];
    const resourceSecretTail = "RESOURCE_SECRET_AFTER_PREVIEW_SHOULD_NOT_PRINT";
    const promptSecretTail = "PROMPT_SECRET_AFTER_PREVIEW_SHOULD_NOT_PRINT";
    const resourceText = `Guide preview\n${"r".repeat(4100)}${resourceSecretTail}`;
    const promptText = `Summarize omega\n${"p".repeat(4100)}${promptSecretTail}`;
    await chatCommand(["--model", "fixture-capture", "--session", "x-mcp-live-read-get"], {
      stdout: out.stdout,
      isTty: false,
      provider,
      workspace,
      env: { OMEGA_HOME: path.join(workspace, "home") } as NodeJS.ProcessEnv,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      mcpClientFactory: (server) => ({
        async listTools() {
          calls.push(`tools:${server.name}`);
          return [{ name: "echo", description: "echo back", inputSchema: { type: "object" as const } }];
        },
        async callTool(_name: string, args: Record<string, unknown>) {
          return { content: [JSON.stringify(args)] };
        },
        async readResource(uri: string) {
          calls.push(`read:${server.name}:${uri}`);
          return {
            contents: [
              { uri, mimeType: "text/markdown", text: resourceText }
            ]
          };
        },
        async getPrompt(name: string, args?: Record<string, unknown>) {
          calls.push(`get:${server.name}:${name}:${JSON.stringify(args)}`);
          return {
            description: "Summarize a topic",
            messages: [
              { role: "user", content: { type: "text", text: promptText } }
            ]
          };
        },
        async close() {
          calls.push(`close:${server.name}`);
        }
      }),
      stdin: scriptedLines([
        "/resources read file:///guide.md --server demo --json",
        "/prompts get summarize --server demo --arg topic=omega --json",
        "/resources read file:///guide.md --server demo --live --json",
        "/prompts get summarize --server demo --arg topic=omega --live --json",
        "/exit"
      ])
    });
    const text = out.text();
    expect(text).not.toContain("DO_NOT_PRINT");
    expect(text).not.toContain(resourceSecretTail);
    expect(text).not.toContain(promptSecretTail);

    const errors = text.split("\n")
      .filter((line) => line.startsWith("{\"commandError\":"))
      .map((line) => JSON.parse(line) as { commandError: { protocol: string; input: string; token: string; reason: string; args?: string } });
    expect(errors).toEqual([
      {
        commandError: expect.objectContaining({
          protocol: "omega-chat-command-error/v0",
          input: "/resources read file:///guide.md --server demo --json",
          token: "/resources",
          reason: "invalid-arguments",
          args: "read file:///guide.md --server demo --json"
        })
      },
      {
        commandError: expect.objectContaining({
          protocol: "omega-chat-command-error/v0",
          input: "/prompts get summarize --server demo --arg topic=omega --json",
          token: "/prompts",
          reason: "invalid-arguments",
          args: "get summarize --server demo --arg topic=omega --json"
        })
      }
    ]);

    const resourceLine = text.split("\n").find((line) => line.startsWith("{\"resources\":") && line.includes("\"type\":\"read\""));
    expect(resourceLine, "a live resource read JSON line was emitted").toBeDefined();
    const resourceRead = JSON.parse(resourceLine!) as {
      resources: {
        action: unknown;
        safety: { serverSuppliedContentPreviewPrinted: boolean };
        servers: Array<{
          name: string;
          status: string;
          resourceRead?: { contents: Array<{ textPreview?: string; textBytes?: number; truncated?: boolean }> };
          counts: { contents?: number };
        }>;
      };
    };
    expect(resourceRead.resources.action).toEqual({ type: "read", uri: "file:///guide.md", server: "demo" });
    expect(resourceRead.resources.safety.serverSuppliedContentPreviewPrinted).toBe(true);
    expect(resourceRead.resources.servers[0]).toEqual(expect.objectContaining({
      name: "demo",
      status: "ok",
      counts: { contents: 1 }
    }));
    expect(resourceRead.resources.servers[0]?.resourceRead?.contents[0]).toEqual(expect.objectContaining({
      textPreview: expect.stringContaining("Guide preview"),
      textBytes: resourceText.length,
      truncated: true
    }));
    expect(resourceRead.resources.servers[0]?.resourceRead?.contents[0]?.textPreview).toHaveLength(4000);

    const promptLine = text.split("\n").find((line) => line.startsWith("{\"prompts\":") && line.includes("\"type\":\"get\""));
    expect(promptLine, "a live prompt get JSON line was emitted").toBeDefined();
    const promptGet = JSON.parse(promptLine!) as {
      prompts: {
        action: unknown;
        safety: { serverSuppliedContentPreviewPrinted: boolean };
        servers: Array<{
          name: string;
          status: string;
          promptGet?: { messages: Array<{ role: string; contentType?: string; contentKeys: string[]; textPreview?: string; textBytes?: number; truncated?: boolean }> };
          counts: { messages?: number };
        }>;
      };
    };
    expect(promptGet.prompts.action).toEqual({ type: "get", name: "summarize", server: "demo", args: { topic: "omega" } });
    expect(promptGet.prompts.safety.serverSuppliedContentPreviewPrinted).toBe(true);
    expect(promptGet.prompts.servers[0]).toEqual(expect.objectContaining({
      name: "demo",
      status: "ok",
      counts: { messages: 1 }
    }));
    expect(promptGet.prompts.servers[0]?.promptGet?.messages[0]).toEqual(expect.objectContaining({
      role: "user",
      contentType: "text",
      contentKeys: ["text", "type"],
      textPreview: expect.stringContaining("Summarize omega"),
      textBytes: promptText.length,
      truncated: true
    }));
    expect(promptGet.prompts.servers[0]?.promptGet?.messages[0]?.textPreview).toHaveLength(4000);

    expect(calls.filter((call) => call.startsWith("read:") || call.startsWith("get:"))).toEqual([
      "read:demo:file:///guide.md",
      "get:demo:summarize:{\"topic\":\"omega\"}"
    ]);
    expect(calls.filter((call) => call === "close:demo")).toHaveLength(3);
    expect(provider.userInputs).toEqual([]);
    expect(provider.lastUserInput).toBe("");
  });

  it("/autonomy and /society expose wired organs/safety without becoming model turns", async () => {
    const provider = new InputCapturingProvider();
    const out = capture();
    await chatCommand(["--model", "fixture-capture", "--session", "x-autonomy", "--rsi", "--preaction-deny"], {
      stdout: out.stdout,
      isTty: false,
      provider,
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      stdin: scriptedLines(["/autonomy", "/society", "/exit"])
    });
    const text = out.text();
    expect(text).toContain("autonomy surface");
    expect(text).toContain("tool_search enabled");
    expect(text).toContain("delegate_to_society tool on");
    expect(text).toContain("preaction-deny=on");
    expect(text).toContain("society:");
    expect(text).toContain("recursive society tree");
    expect(text).toContain("researcher");
    expect(text).toContain("coder");
    expect(provider.lastUserInput).toBe("");
  });

  it("/framework exposes the unified framework plane without becoming a model turn", async () => {
    const provider = new InputCapturingProvider();
    const out = capture();
    await chatCommand(["--model", "fixture-capture", "--session", "x-framework", "--preaction-deny"], {
      stdout: out.stdout,
      isTty: false,
      provider,
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      stdin: scriptedLines(["/framework", "/exit"])
    });
    const text = out.text();
    expect(text).toContain("framework plane:");
    expect(text).toContain("release");
    expect(text).toContain("M-1 v0.1.0");
    expect(text).toContain("memory");
    expect(text).toContain("tools/MCP");
    expect(text).toContain("society");
    expect(text).toContain("realtime");
    expect(text).toContain("onboarding");
    expect(text).toContain("/setup progress --json");
    expect(text).toContain("safety");
    expect(text).toContain("surfaces");
    expect(text).toContain("route commands");
    expect(text).toContain("parameterized · not executed");
    expect(text).toContain("needs action");
    expect(text).toContain("preaction-deny on");
    expect(provider.lastUserInput).toBe("");
  });

  it("/framework --json emits a structured framework plane record", async () => {
    mkdirSync(path.join(workspace, ".omega"), { recursive: true });
    writeFileSync(
      path.join(workspace, ".omega", "chat.config.json"),
      JSON.stringify({
        setup: {
          completedAt: "2026-06-19T00:00:00.000Z",
          mcpPolicy: "configured",
          subagentPolicy: "manual-researcher-coder",
          realtimePolicy: "terminal-streaming-passive",
          notificationPolicy: "permissions-watch-on-demand",
          smokePreference: "local-no-secret",
          sandboxRoots: [workspace],
          verification: ["config-parse", "chat-config-load"]
        }
      }),
      "utf8"
    );
    const out = capture();
    await chatCommand(["--model", "fixture-capture", "--session", "x-framework-json", "--json"], {
      stdout: out.stdout,
      isTty: false,
      provider: new InputCapturingProvider(),
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      stdin: scriptedLines(["/framework", "/exit"])
    });
    const frameworkLine = out.text().split("\n").find((l) => l.includes("\"framework\""));
    expect(frameworkLine, "a /framework JSON line was emitted").toBeDefined();
    const parsed = JSON.parse(frameworkLine!) as {
      framework: {
        memory: { learning: boolean };
        tools: { total: number; discovery: string };
        society: { delegateTool: boolean; background: { total: number } };
        realtime: { terminalStreaming: boolean; notificationReceiptStatus?: string };
        onboarding: {
          setupConfigured: boolean;
          setupNextCommand: string;
          setupProgressCommand: string;
          setupVerifyCommand: string;
          policy: {
            mcp?: string;
            subagents?: string;
            realtime?: string;
            notifications?: string;
            smoke?: string;
            sandboxRootCount: number;
            verification: string[];
          };
        };
        safety: { sandbox: boolean };
        release: {
          protocol: string;
          milestone: string;
          releaseLabel: string;
          releaseVersionId: string;
          componentVersionIdFormat: string;
          ownerRoute: string;
          sourceCommand: string;
          phase: string;
          version: string;
          versionIdentity: {
            scope: string;
            releaseVersion: string;
            packageVersionsSynced: boolean;
            packageVersionMarker: string;
            note: string;
          };
          status: string;
          surfaceAuditProtocol: string;
          coverage: { total: number; versioned: number; ready: number; available: number; needsAction: number; missingDefinitions: number; missingRouteGroups: number };
          missingDefinitions: string[];
          missingRouteGroups: string[];
          priority: {
            protocol: string;
            policy: string;
            next: string[];
            stages: Array<{ order: number; id: string; ownerCommand: string }>;
          };
          components: Array<{
            id: string;
            label: string;
            releaseLabel: string;
            releaseVersionId: string;
            componentVersionId: string;
            phase: string;
            version: string;
            versionIdentity: {
              scope: string;
              releaseVersion: string;
              packageVersionsSynced: boolean;
              packageVersionMarker: string;
              note: string;
            };
            status: string;
            surfaceStatus: string;
            wired: boolean;
            ownerRoute: string;
            safety: {
              auditOnly: boolean;
              deterministic: boolean;
              runsCommands: boolean;
              writes: boolean;
              startsServer: boolean;
              readsSecrets: boolean;
              liveNetwork: boolean;
              modelTurn: boolean;
            };
            summary: string;
          }>;
          safety: {
            auditOnly: boolean;
            deterministic: boolean;
            runsCommands: boolean;
            writes: boolean;
            startsServer: boolean;
            readsSecrets: boolean;
            liveNetwork: boolean;
            modelTurn: boolean;
          };
          summary: string;
        };
        surfaceAudit: {
          protocol: string;
          status: string;
          coverage: { wired: number; total: number; ready: number; available: number; needsAction: number };
          groups: Array<{
            id: string;
            status: string;
            wired: boolean;
            inspectionCommands: string[];
            workflowCommands: string[];
            evidence: string[];
          }>;
          safety: {
            auditOnly: boolean;
            runsCommands: boolean;
            writes: boolean;
            startsServer: boolean;
            readsSecrets: boolean;
            liveNetwork: boolean;
            modelTurn: boolean;
          };
          next: string[];
          summary: string;
        };
      };
    };
    expect(parsed.framework.memory.learning).toBe(true);
    expect(parsed.framework.tools.total).toBeGreaterThan(0);
    expect(parsed.framework.tools.discovery).toBe("tool_search");
    expect(parsed.framework.society.delegateTool).toBe(true);
    expect(parsed.framework.society.background.total).toBe(0);
    expect(parsed.framework.realtime.terminalStreaming).toBe(true);
    expect(parsed.framework.realtime.notificationReceiptStatus).toBe("missing-server");
    expect(parsed.framework.onboarding).toMatchObject({
      setupConfigured: true,
      setupNextCommand: "/setup next --json",
      setupProgressCommand: "/setup progress --json",
      setupVerifyCommand: "/setup verify --json",
      policy: {
        mcp: "configured",
        subagents: "manual-researcher-coder",
        realtime: "terminal-streaming-passive",
        notifications: "permissions-watch-on-demand",
        smoke: "local-no-secret",
        sandboxRootCount: 1,
        verification: ["config-parse", "chat-config-load"]
      }
    });
    expect(parsed.framework.safety.sandbox).toBe(true);
    expect(parsed.framework.surfaceAudit.protocol).toBe("omega-chat-framework-surface-audit/v0");
    expect(parsed.framework.surfaceAudit.status).toBe("wired");
    expect(parsed.framework.surfaceAudit.coverage).toEqual({
      wired: 9,
      total: 9,
      ready: 8,
      available: 1,
      needsAction: 0
    });
    expect(parsed.framework.release).toMatchObject({
      protocol: "omega-chat-m1-component-release-manifest/v0",
      milestone: "M-1 usable terminal chat layer",
      releaseLabel: "omega-chat-terminal-baseline/m1-r0",
      releaseVersionId: "m1-r0",
      componentVersionIdFormat: "omega-chat.<component>@m1-r0",
      ownerRoute: "/components --json",
      sourceCommand: "/framework --json",
      phase: "M-1",
      version: "0.1.0",
      versionIdentity: {
        scope: "m1-chat-release-contract",
        releaseVersion: "0.1.0",
        packageVersionsSynced: false,
        packageVersionMarker: "0.0.1",
        note: "0.1.0 is the M-1 release identity; workspace package versions remain pre-baseline until the deferred version-sync slice."
      },
      status: "ready",
      surfaceAuditProtocol: "omega-chat-framework-surface-audit/v0",
      coverage: {
        total: 9,
        versioned: 9,
        ready: 8,
        available: 1,
        needsAction: 0,
        missingDefinitions: 0,
        missingRouteGroups: 0
      },
      missingDefinitions: [],
      missingRouteGroups: []
    });
    expect(parsed.framework.release.components.map((component) => component.id)).toEqual(
      parsed.framework.surfaceAudit.groups.map((group) => group.id)
    );
    expect(new Set(parsed.framework.release.components.map((component) => component.phase))).toEqual(new Set(["M-1"]));
    expect(new Set(parsed.framework.release.components.map((component) => component.version))).toEqual(new Set(["0.1.0"]));
    expect(new Set(parsed.framework.release.components.map((component) => component.releaseLabel))).toEqual(new Set(["omega-chat-terminal-baseline/m1-r0"]));
    expect(parsed.framework.release.components.every((component) => component.componentVersionId === `omega-chat.${component.id}@m1-r0`)).toBe(true);
    expect(parsed.framework.release.components.every((component) => component.releaseVersionId === "m1-r0")).toBe(true);
    expect(parsed.framework.release.components.every((component) => component.ownerRoute === "/components --json")).toBe(true);
    expect(parsed.framework.release.components.every((component) => component.versionIdentity.releaseVersion === "0.1.0")).toBe(true);
    expect(parsed.framework.release.components.every((component) => component.safety.deterministic === true)).toBe(true);
    expect(parsed.framework.release.priority).toMatchObject({
      protocol: "omega-chat-release-priority/v0",
      policy: "pm-ordered-release-slices",
      next: ["/instructions --json", "/components --json", "/activity --json", "/commands --json", "/release checklist --json"],
      stages: [
        expect.objectContaining({ order: 1, id: "onboarding", ownerCommand: "/instructions --json" }),
        expect.objectContaining({ order: 2, id: "required-components", ownerCommand: "/components --json" }),
        expect.objectContaining({ order: 3, id: "chat-ux", ownerCommand: "/activity --json" }),
        expect.objectContaining({ order: 4, id: "slash-commands", ownerCommand: "/commands --json" }),
        expect.objectContaining({ order: 5, id: "release-proof", ownerCommand: "/release checklist --json" })
      ]
    });
    expect(parsed.framework.release.components).toEqual(expect.arrayContaining([
      expect.objectContaining({
        id: "realtime-notifications",
        status: "available",
        surfaceStatus: "discoverable",
        wired: true
      })
    ]));
    expect(parsed.framework.release.safety).toEqual({
      auditOnly: true,
      deterministic: true,
      runsCommands: false,
      writes: false,
      startsServer: false,
      readsSecrets: false,
      liveNetwork: false,
      modelTurn: false
    });
    expect(parsed.framework.release.summary).toBe("9/9 framework surfaces carry M-1 v0.1.0 metadata.");
    expect(parsed.framework.surfaceAudit.groups.map((group) => group.id)).toEqual([
      "setup-onboarding",
      "command-orientation",
      "context-workflow",
      "tools-mcp-apps",
      "memory-learning",
      "realtime-notifications",
      "society-team",
      "safety-health",
      "session-handoff"
    ]);
    expect(parsed.framework.surfaceAudit.groups).toEqual(expect.arrayContaining([
      expect.objectContaining({
        id: "setup-onboarding",
        status: "ready",
        wired: true,
        setupCommandReference: expect.objectContaining({
          protocol: "omega-chat-setup-command-reference/v0",
          proofCommands: expect.arrayContaining(["/setup next --json", "/onboarding --json", "/onboard --json", "/setup wizard"])
        }),
        inspectionCommands: expect.arrayContaining([
          "/setup next --json",
          "/onboarding --json",
          "/onboard --json",
          "/setup progress --json",
          "/setup questions --json",
          "/setup plan --json",
          "/setup bootstrap --json",
          "/setup verify --json",
          "/setup smoke --json",
          "/models --json",
          "/progress --json",
          "/blockers --json"
        ]),
        workflowCommands: expect.arrayContaining([
          "/setup bootstrap --write --yes --json",
          "/setup wizard",
          "/setup plan --answers .omega/setup.answers.json --json"
        ]),
        workflowCommandPolicy: expect.objectContaining({
          mode: "literal-only",
          parameterizedCommands: [],
          runsCommands: false
        })
      }),
      expect.objectContaining({
        id: "command-orientation",
        inspectionCommands: expect.arrayContaining(["/help --cheatsheet", "/commands --json", "/commands --quickstart --json"]),
        workflowCommands: expect.arrayContaining(["/help /command", "/commands --effect command-only --json"]),
        workflowCommandPolicy: expect.objectContaining({
          mode: "literal-only",
          literalCommands: expect.arrayContaining(["/help /command", "/commands --effect command-only --json"])
        })
      }),
      expect.objectContaining({
        id: "context-workflow",
        inspectionCommands: expect.arrayContaining(["/context --json", "/context next --json", "/map --json", "/workflow context-diff --json", "/copy-context --json", "/handoff --json"]),
        workflowCommands: expect.arrayContaining(["/code <task>", "/run <command>", "/test [command]"]),
        workflowCommandPolicy: expect.objectContaining({
          mode: "mixed",
          literalCommands: expect.arrayContaining(["/undo --json", "/redo --json"]),
          parameterizedCommands: expect.arrayContaining(["/add <path>", "/code <task>", "/run <command>", "/test [command]"]),
          parameterTokens: expect.arrayContaining(["<path>", "<task>", "<command>", "[command]"])
        })
      }),
      expect.objectContaining({
        id: "tools-mcp-apps",
        inspectionCommands: expect.arrayContaining(["/capabilities --json", "/platforms --json", "/tools --json", "/mcp --json", "/resources --json", "/prompts --json", "/autonomy --json"]),
        evidence: expect.arrayContaining([expect.stringMatching(/^tools=/u), expect.stringMatching(/^defaultInspection=/u), "liveProbe=explicit-only"])
      }),
      expect.objectContaining({
        id: "memory-learning",
        inspectionCommands: expect.arrayContaining(["/memory --json", "/learned --json", "/why --json"]),
        workflowCommands: expect.arrayContaining(["/correct <convention>", "/rollback <id> --json"]),
        workflowCommandPolicy: expect.objectContaining({
          mode: "parameterized-only",
          parameterTokens: expect.arrayContaining(["<convention>", "<id>"])
        })
      }),
      expect.objectContaining({
        id: "society-team",
        inspectionCommands: expect.arrayContaining(["/agents --json", "/society --json", "/tasks --json"]),
        workflowCommands: expect.arrayContaining(["/background researcher <task>", "/merge-task <id>"]),
        workflowCommandPolicy: expect.objectContaining({
          mode: "parameterized-only",
          literalCommands: [],
          parameterTokens: expect.arrayContaining(["<task>", "<id>"])
        })
      }),
      expect.objectContaining({
        id: "realtime-notifications",
        status: "discoverable",
        inspectionCommands: expect.arrayContaining(["/realtime --json", "/framework --json"]),
        workflowCommands: expect.arrayContaining(["/realtime --live", "/realtime notifications --once --json"]),
        workflowCommandPolicy: expect.objectContaining({
          mode: "mixed",
          literalCommands: expect.arrayContaining(["/realtime --live", "/realtime notifications --once --json"]),
          parameterizedCommands: ["/realtime attach <sessionId> --server <url>"],
          parameterTokens: ["<sessionId>", "<url>"]
        })
      }),
      expect.objectContaining({
        id: "safety-health",
        inspectionCommands: expect.arrayContaining(["/permissions --json", "/permissions queue --json", "/permissions grants --json", "/setup check --json", "/setup verify --json", "/health --json", "/doctor --json", "/debug --json", "/usage --json", "/why --json"]),
        workflowCommands: expect.arrayContaining(["/approve <prefix>", "/sandbox-add-read-dir <path>"]),
        workflowCommandPolicy: expect.objectContaining({
          mode: "parameterized-only",
          parameterTokens: expect.arrayContaining(["<prefix>", "<path>"])
        })
      }),
      expect.objectContaining({
        id: "session-handoff",
        inspectionCommands: expect.arrayContaining(["/status --json", "/sessions --json", "/handoff next --json", "/release package --json", "/release package-proof --json", "/release package-evidence --json", "/handoff --json"]),
        workflowCommands: expect.arrayContaining(["/resume <session-id>", "/archive --json"])
      })
    ]));
    expect(parsed.framework.surfaceAudit.safety).toEqual({
      auditOnly: true,
      runsCommands: false,
      writes: false,
      startsServer: false,
      readsSecrets: false,
      liveNetwork: false,
      modelTurn: false
    });
    expect(parsed.framework.surfaceAudit.next).toEqual(expect.arrayContaining([
      "/commands --json",
      "/readiness --json",
      "/capabilities --json",
      "/health --json"
    ]));
    expect(parsed.framework.surfaceAudit.summary).toBe("9/9 framework component surfaces are reachable from chat commands.");
  });

  it("/realtime exposes passive server/session controls without becoming a model turn", async () => {
    mkdirSync(path.join(workspace, ".omega"), { recursive: true });
    writeFileSync(path.join(workspace, ".omega", "personal-process.json"), JSON.stringify([
      {
        id: "personal_process_chat",
        agentId: "omega_chat_agent",
        agentName: "Omega Chat Agent",
        status: "running",
        pid: 12345,
        host: "127.0.0.1",
        port: 8787,
        serverUrl: "http://127.0.0.1:8787/",
        workspaceRoot: workspace,
        startedAt: "2026-06-18T00:00:00.000Z",
        updatedAt: "2026-06-18T00:01:00.000Z",
        heartbeatAt: "2026-06-18T00:01:00.000Z",
        sessions: [
          {
            id: "rt_personal_1",
            kind: "realtime",
            status: "active",
            title: "Voice lane",
            createdAt: "2026-06-18T00:00:10.000Z",
            updatedAt: "2026-06-18T00:00:20.000Z"
          }
        ],
        channelBindings: [],
        events: [],
        capabilities: [
          { id: "server.control-plane", label: "Local HTTP control plane", status: "ready" }
        ]
      }
    ], null, 2));
    const provider = new InputCapturingProvider();
    const out = capture();
    await chatCommand(["--model", "fixture-capture", "--session", "x-realtime"], {
      stdout: out.stdout,
      isTty: false,
      provider,
      fetch: async () => {
        throw new Error("passive /realtime must not fetch");
      },
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      stdin: scriptedLines(["/realtime rt_chat --server-api-key-env OMEGA_SERVER_API_KEY", "/exit"])
    });
    const text = out.text();
    expect(text).toContain("realtime:");
    expect(text).toContain("http://127.0.0.1:8787");
    expect(text).toContain("personal_process_chat");
    expect(text).toContain("realtime 1/1 active");
    expect(text).toContain("omega realtime list --server http://127.0.0.1:8787 --server-api-key-env OMEGA_SERVER_API_KEY --json");
    expect(text).toContain("omega realtime get rt_chat --server http://127.0.0.1:8787 --server-api-key-env OMEGA_SERVER_API_KEY --json");
    expect(text).toContain("omega permissions watch --server http://127.0.0.1:8787 --server-api-key-env OMEGA_SERVER_API_KEY");
    expect(provider.lastUserInput).toBe("");
  });

  it("/realtime --live performs an explicit remote status fetch through the injected seam", async () => {
    const provider = new InputCapturingProvider();
    const out = capture();
    const requests: Array<{ url: string; authorization?: string }> = [];
    const fetchImpl: typeof fetch = async (input, init) => {
      const authorization = typeof init?.headers === "object" && init.headers !== null && !Array.isArray(init.headers)
        ? (init.headers as Record<string, string>).authorization
        : undefined;
      requests.push({
        url: String(input),
        ...(authorization !== undefined ? { authorization } : {})
      });
      return new Response(JSON.stringify({
        realtimeSession: {
          sessionId: "rt_live_chat",
          agentId: "omega-chat",
          status: "active",
          pendingInputCount: 1,
          currentTurnId: "turn_live_1",
          transportStatsTotalSamples: 2,
          dispatch: { id: "dispatch_live" },
          job: { id: "job_live" }
        },
        events: [
          { id: "evt_1", kind: "realtime.session.started" },
          { id: "evt_2", kind: "realtime.transport.stats" }
        ],
        replay: {
          turns: [{ turnIndex: 1 }],
          findings: ["transport stats present"]
        },
        diagnostics: {
          eventCount: 2,
          turnCount: 1,
          signalCount: 0,
          transportStatsSampleCount: 2,
          averageLatencyMs: 41,
          maxPacketLoss: 0.01,
          transportProviders: ["omega-room"],
          participants: ["caller"],
          tracks: ["track_audio"]
        }
      }), {
        status: 200,
        headers: { "content-type": "application/json" }
      });
    };
    await chatCommand(["--model", "fixture-capture", "--session", "x-realtime-live"], {
      stdout: out.stdout,
      isTty: false,
      provider,
      fetch: fetchImpl,
      env: { OMEGA_SERVER_API_KEY: "live-secret" } as NodeJS.ProcessEnv,
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      stdin: scriptedLines([
        "/realtime rt_live_chat --server http://omega.test --server-api-key-env OMEGA_SERVER_API_KEY --live --json",
        "/exit"
      ])
    });
    expect(requests).toEqual([
      {
        url: "http://omega.test/realtime/sessions/rt_live_chat",
        authorization: "Bearer live-secret"
      }
    ]);
    const realtimeLine = out.text().split("\n").find((line) => line.includes("\"realtime\""));
    expect(realtimeLine, "a /realtime live JSON line was emitted").toBeDefined();
    const parsed = JSON.parse(realtimeLine!) as {
      realtime: {
        live: {
          requested: boolean;
          ok: boolean;
          mode: string;
          selectedSession: { sessionId: string; status: string; dispatchId: string; jobId: string };
          diagnostics: { transportStatsSampleCount: number; averageLatencyMs: number };
          eventCount: number;
          replay: { turnCount: number };
        };
        safety: { noNetworkProbe: boolean; networkProbeRequiresLiveFlag: boolean };
      };
    };
    expect(parsed.realtime.live).toMatchObject({
      requested: true,
      ok: true,
      mode: "session",
      selectedSession: {
        sessionId: "rt_live_chat",
        status: "active",
        dispatchId: "dispatch_live",
        jobId: "job_live"
      },
      diagnostics: {
        transportStatsSampleCount: 2,
        averageLatencyMs: 41
      },
      eventCount: 2,
      replay: {
        turnCount: 1
      }
    });
    expect(parsed.realtime.safety).toMatchObject({
      noNetworkProbe: false,
      networkProbeRequiresLiveFlag: true
    });
    expect(provider.lastUserInput).toBe("");
  });

  it("/realtime notifications --once --json reads one permission notification receipt explicitly", async () => {
    const provider = new InputCapturingProvider();
    const out = capture();
    const requests: Array<{ url: string; authorization?: string; accept?: string }> = [];
    const fetchImpl: typeof fetch = async (input, init) => {
      const headers = typeof init?.headers === "object" && init.headers !== null && !Array.isArray(init.headers)
        ? init.headers as Record<string, string>
        : {};
      requests.push({
        url: String(input),
        ...(headers.authorization !== undefined ? { authorization: headers.authorization } : {}),
        ...(headers.accept !== undefined ? { accept: headers.accept } : {})
      });
      return new Response([
        "id: event_1",
        "event: permission.prompt",
        "data: {\"id\":\"event_1\",\"kind\":\"permission.prompt\",\"severity\":\"high\",\"message\":\"Approval needed\",\"createdAt\":\"2026-06-19T00:00:00.000Z\",\"sessionId\":\"rt_notify\",\"metadata\":{\"permissionRequestId\":\"perm_notify_1\",\"toolName\":\"terminal_exec\",\"risk\":\"high\",\"argumentKeys\":[\"command\"],\"permissions\":[\"terminal.execute\"]}}",
        "",
        ""
      ].join("\n"), {
        status: 200,
        headers: { "content-type": "text/event-stream" }
      });
    };
    await chatCommand(["--model", "fixture-capture", "--session", "x-realtime-notifications"], {
      stdout: out.stdout,
      isTty: false,
      provider,
      fetch: fetchImpl,
      env: { OMEGA_SERVER_API_KEY: "notify-secret" } as NodeJS.ProcessEnv,
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      stdin: scriptedLines([
        "/realtime notifications --once --json --server http://omega.test --server-api-key-env OMEGA_SERVER_API_KEY",
        "/exit"
      ])
    });
    expect(requests).toEqual([
      {
        url: "http://omega.test/personal-process/events/stream?once=true",
        authorization: "Bearer notify-secret",
        accept: "text/event-stream"
      }
    ]);
    const realtimeLine = out.text().split("\n").find((line) => line.includes("\"realtime\""));
    expect(realtimeLine, "a /realtime notifications JSON line was emitted").toBeDefined();
    const parsed = JSON.parse(realtimeLine!) as {
      realtime: {
        chat: { requestedRemoteSessionId?: string };
        notifications: {
          onceJsonReceipt: string;
          receipt: {
            requested: boolean;
            ok: boolean;
            status: string;
            event: {
              permissionRequestId: string;
              toolName: string;
              risk: string;
              sessionId: string;
              argumentKeys: string[];
              permissions: string[];
            };
          };
        };
        safety: { notificationReceiptRequiresOnceFlag: boolean };
      };
    };
    expect(parsed.realtime.chat.requestedRemoteSessionId).toBeUndefined();
    expect(parsed.realtime.notifications.onceJsonReceipt).toContain("omega permissions watch --server http://omega.test --server-api-key-env OMEGA_SERVER_API_KEY");
    expect(parsed.realtime.notifications.receipt).toMatchObject({
      requested: true,
      ok: true,
      status: "received",
      event: {
        permissionRequestId: "perm_notify_1",
        toolName: "terminal_exec",
        risk: "high",
        sessionId: "rt_notify",
        argumentKeys: ["command"],
        permissions: ["terminal.execute"]
      }
    });
    expect(parsed.realtime.safety.notificationReceiptRequiresOnceFlag).toBe(true);
    expect(provider.lastUserInput).toBe("");
  });

  it("/realtime attach --json reports missing id/server without persisting attachment or becoming a model turn", async () => {
    const store = new InMemoryDurableRunStore();
    const provider = new InputCapturingProvider();
    const out = capture();
    let fetchCalls = 0;
    await chatCommand(["--model", "fixture-capture", "--session", "x-realtime-attach-errors"], {
      stdout: out.stdout,
      isTty: false,
      provider,
      fetch: async () => {
        fetchCalls += 1;
        throw new Error("attach validation must not probe the network");
      },
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore: store,
      stdin: scriptedLines([
        "/realtime attach --json",
        "/realtime attach rt_missing_server --json",
        "/realtime --json",
        "/exit"
      ])
    });

    expect(fetchCalls).toBe(0);
    expect(provider.lastUserInput).toBe("");
    const records = out.text().split("\n")
      .filter((line) => line.startsWith("{"))
      .map((line) => JSON.parse(line) as Record<string, unknown>);
    const commandErrors = records.filter((record): record is { commandError: Record<string, unknown> } =>
      "commandError" in record
    );
    expect(commandErrors[0]?.commandError).toMatchObject({
      protocol: "omega-chat-command-error/v0",
      token: "/realtime",
      subcommand: "attach",
      reason: "missing-arguments",
      detail: "missing remote realtime session id"
    });
    expect(commandErrors[1]?.commandError).toMatchObject({
      protocol: "omega-chat-command-error/v0",
      token: "/realtime",
      subcommand: "attach",
      reason: "missing-arguments",
      detail: "missing realtime server"
    });
    const realtimeRecords = records.filter((record): record is { realtime: Record<string, unknown> } =>
      "realtime" in record
    );
    const status = realtimeRecords.find((record) => "chat" in record.realtime) as
      | { realtime: { chat: { remoteRealtimeAttached: boolean }; server: { discovery: string } } }
      | undefined;
    expect(status?.realtime.chat.remoteRealtimeAttached).toBe(false);
    expect(status?.realtime.server.discovery).toContain("no network probe");
    const sessionRecord = (await store.list()).find((record) => record.metadata?.chatSessionId === "x-realtime-attach-errors");
    expect(sessionRecord?.metadata?.realtimeAttachment).toBeUndefined();
  });

  it("/realtime malformed status args emit typed no-turn errors before status work", async () => {
    const provider = new InputCapturingProvider();
    const out = capture();
    let fetchCalls = 0;
    await chatCommand(["--json", "--model", "fixture-capture", "--session", "x-realtime-status-errors"], {
      stdout: out.stdout,
      isTty: false,
      provider,
      fetch: async () => {
        fetchCalls += 1;
        throw new Error("malformed /realtime status input must not fetch");
      },
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      stdin: scriptedLines([
        "/realtime --server",
        "/realtime --state --json",
        "/realtime --bogus --json",
        "/exit"
      ])
    });

    expect(fetchCalls).toBe(0);
    expect(provider.lastUserInput).toBe("");
    const records = out.text().split("\n")
      .filter((line) => line.startsWith("{"))
      .map((line) => JSON.parse(line) as Record<string, unknown>);
    const commandErrors = records.filter((record): record is { commandError: Record<string, unknown> } =>
      "commandError" in record
    );
    expect(commandErrors).toHaveLength(3);
    expect(commandErrors.map((record) => record.commandError)).toEqual([
      expect.objectContaining({
        protocol: "omega-chat-command-error/v0",
        token: "/realtime",
        reason: "missing-arguments",
        detail: "missing value for --server",
        flag: "--server"
      }),
      expect.objectContaining({
        protocol: "omega-chat-command-error/v0",
        token: "/realtime",
        reason: "missing-arguments",
        detail: "missing value for --state",
        flag: "--state"
      }),
      expect.objectContaining({
        protocol: "omega-chat-command-error/v0",
        token: "/realtime",
        reason: "invalid-arguments",
        detail: "unknown option --bogus",
        flag: "--bogus"
      })
    ]);
    expect(records.some((record) => "realtime" in record)).toBe(false);
  });

  it("/realtime attach persists an active remote session and makes --live use it on resume", async () => {
    const store = new InMemoryDurableRunStore();
    const attachedOut = capture();
    await chatCommand(["--model", "fixture-capture", "--session", "x-realtime-attach"], {
      stdout: attachedOut.stdout,
      isTty: false,
      provider: new InputCapturingProvider(),
      fetch: async () => {
        throw new Error("attach without --live must not fetch");
      },
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore: store,
      stdin: scriptedLines([
        "/realtime attach rt_attached --server http://omega.test --server-api-key-env OMEGA_SERVER_API_KEY",
        "/exit"
      ])
    });
    expect(attachedOut.text()).toContain("attached=on");
    expect(attachedOut.text()).toContain("sessionId=rt_attached");

    const requests: string[] = [];
    const resumedOut = capture();
    const fetchImpl: typeof fetch = async (input) => {
      requests.push(String(input));
      return new Response(JSON.stringify({
        realtimeSession: {
          sessionId: "rt_attached",
          agentId: "omega-chat",
          status: "active",
          pendingInputCount: 0
        },
        events: [{ id: "evt_attached", kind: "realtime.session.started" }],
        replay: { turns: [] },
        diagnostics: { eventCount: 1, turnCount: 0, transportStatsSampleCount: 0 }
      }), {
        status: 200,
        headers: { "content-type": "application/json" }
      });
    };
    await chatCommand(["--model", "fixture-capture", "--session", "x-realtime-attach", "--json"], {
      stdout: resumedOut.stdout,
      isTty: false,
      provider: new InputCapturingProvider(),
      fetch: fetchImpl,
      env: { OMEGA_SERVER_API_KEY: "resume-secret" } as NodeJS.ProcessEnv,
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore: store,
      stdin: scriptedLines(["/realtime --live --json", "/framework", "/realtime detach", "/realtime --json", "/exit"])
    });
    expect(requests).toEqual(["http://omega.test/realtime/sessions/rt_attached"]);
    const lines = resumedOut.text().split("\n").filter((line) => line.startsWith("{"));
    const liveRealtime = JSON.parse(lines.find((line) => line.includes("\"live\"") && line.includes("rt_attached"))!) as {
      realtime: {
        chat: { remoteRealtimeAttached: boolean; attachment: { sessionId: string } };
        live: { requested: boolean; ok: boolean; selectedSession: { sessionId: string } };
      };
    };
    expect(liveRealtime.realtime.chat.remoteRealtimeAttached).toBe(true);
    expect(liveRealtime.realtime.chat.attachment.sessionId).toBe("rt_attached");
    expect(liveRealtime.realtime.live).toMatchObject({
      requested: true,
      ok: true,
      selectedSession: { sessionId: "rt_attached" }
    });
    const framework = JSON.parse(lines.find((line) => line.includes("\"framework\""))!) as {
      framework: { realtime: { attachedSessionId?: string; liveProbeCommand: string } };
    };
    expect(framework.framework.realtime.attachedSessionId).toBe("rt_attached");
    expect(framework.framework.realtime.liveProbeCommand).toBe("/realtime --live");
    const detachedRealtime = JSON.parse(lines.reverse().find((line) => line.includes("\"realtime\"") && line.includes("\"remoteRealtimeAttached\":false"))!) as {
      realtime: { chat: { remoteRealtimeAttached: boolean } };
    };
    expect(detachedRealtime.realtime.chat.remoteRealtimeAttached).toBe(false);
  });

  it("/realtime --json emits a structured passive realtime control record", async () => {
    const provider = new InputCapturingProvider();
    const out = capture();
    await chatCommand(["--model", "fixture-capture", "--session", "x-realtime-json"], {
      stdout: out.stdout,
      isTty: false,
      provider,
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      stdin: scriptedLines(["/realtime --json --server http://omega.test --session rt-json --server-api-key-env OMEGA_SERVER_API_KEY", "/exit"])
    });
    const realtimeLine = out.text().split("\n").find((line) => line.includes("\"realtime\""));
    expect(realtimeLine, "a /realtime JSON line was emitted").toBeDefined();
    const parsed = JSON.parse(realtimeLine!) as {
      realtime: {
        chat: { remoteRealtimeAttached: boolean; requestedRemoteSessionId?: string };
        server: { url?: string; source: string; apiKeyEnv?: string; discovery: string };
        commands: { list: string; replay: string; permissionsWatchNotify: string };
        safety: { noNetworkProbe: boolean; startsServer: boolean; secretsShown: boolean };
      };
    };
    expect(parsed.realtime.chat.remoteRealtimeAttached).toBe(false);
    expect(parsed.realtime.chat.requestedRemoteSessionId).toBe("rt-json");
    expect(parsed.realtime.server).toMatchObject({
      url: "http://omega.test",
      source: "explicit",
      apiKeyEnv: "OMEGA_SERVER_API_KEY"
    });
    expect(parsed.realtime.server.discovery).toContain("no network probe");
    expect(parsed.realtime.commands.list).toBe("omega realtime list --server http://omega.test --server-api-key-env OMEGA_SERVER_API_KEY --json");
    expect(parsed.realtime.commands.replay).toContain("omega realtime replay <sessionId>");
    expect(parsed.realtime.commands.permissionsWatchNotify).toContain("omega permissions watch");
    expect(parsed.realtime.safety).toMatchObject({
      noNetworkProbe: true,
      startsServer: false,
      secretsShown: false
    });
    expect(provider.lastUserInput).toBe("");
  });

  it("/autonomy --json and /society --json emit structured wired-surface records", async () => {
    const out = capture();
    await chatCommand(["--model", "fixture-capture", "--session", "x-autonomy-json", "--json"], {
      stdout: out.stdout,
      isTty: false,
      provider: new InputCapturingProvider(),
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      stdin: scriptedLines(["/autonomy", "/society", "/exit"])
    });
    const lines = out.text().split("\n").filter(Boolean);
    const autonomy = JSON.parse(lines.find((l) => l.includes("\"autonomy\""))!) as {
      autonomy: { organs: { toolSearch: boolean; societyDelegation: boolean }; safety: { sandbox: boolean } };
    };
    const society = JSON.parse(lines.find((l) => l.includes("\"society\""))!) as {
      society: { autonomousTool?: string; manualSubagents: Array<{ id: string }> };
    };
    expect(autonomy.autonomy.organs.toolSearch).toBe(true);
    expect(autonomy.autonomy.organs.societyDelegation).toBe(true);
    expect(autonomy.autonomy.safety.sandbox).toBe(true);
    expect(society.society.autonomousTool).toBe("delegate_to_society");
    expect(society.society.manualSubagents.map((agent) => agent.id)).toEqual(["researcher", "coder"]);
  });

  it("/agents --json and /society --json emit inline structured records without model turns", async () => {
    const provider = new InputCapturingProvider();
    const out = capture();
    mkdirSync(path.join(workspace, ".omega", "agents"), { recursive: true });
    mkdirSync(path.join(workspace, ".claude", "agents"), { recursive: true });
    writeFileSync(path.join(workspace, ".omega", "agents", "reviewer.json"), JSON.stringify({
      id: "chat-loop-reviewer",
      name: "Chat Loop Reviewer",
      instructions: "Inspect only",
      model: "fixture-model"
    }));
    writeFileSync(path.join(workspace, ".claude", "agents", "legacy.md"), "SECRET_CHAT_LOOP_AGENT_BODY");
    await chatCommand(["--model", "fixture-capture", "--session", "x-team-inline-json"], {
      stdout: out.stdout,
      isTty: false,
      provider,
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      stdin: scriptedLines([
        "/agents --json",
        "/society --json",
        "/agents now",
        "/society now",
        "/agents now --json",
        "/society now --json",
        "/exit"
      ])
    });
    const lines = out.text().split("\n").filter(Boolean);
    const agents = JSON.parse(lines.find((line) => line.startsWith("{\"agents\":"))!) as {
      agents: {
        autonomousSocietyTool: boolean;
        roster: Array<{ id: string; route: string }>;
        fileInventory: {
          counts: { files: number; accepted: number; markdownOnly: number };
          rows: Array<{
            id: string;
            launchable: boolean;
            contentIncluded: boolean;
            activationPlan: {
              protocol: string;
              surface: string;
              canActivate: boolean;
              activationSupportedNow: boolean;
              activationCommand: string | null;
              inspectCommand: string;
              unsupportedReason: string;
            };
          }>;
          activationPlans: Array<{
            protocol: string;
            surface: string;
            canActivate: boolean;
            activationSupportedNow: boolean;
            activationCommand: string | null;
            inspectCommand: string;
            unsupportedReason: string;
          }>;
        };
        commandReference: { protocol: string; validAgentIds: string[]; safeNextCommands: string[] };
      };
    };
    const society = JSON.parse(lines.find((line) => line.startsWith("{\"society\":"))!) as {
      society: {
        autonomousTool?: string;
        manualSubagents: Array<{ id: string }>;
        commandReference: { protocol: string; validAgentIds: string[]; safeNextCommands: string[] };
      };
    };
    expect(agents.agents.autonomousSocietyTool).toBe(true);
    // A valid .omega/agents spec joins the roster after the built-ins (workspace-subagents.ts).
    expect(agents.agents.roster.map((agent) => agent.id)).toEqual(["researcher", "coder", "chat-loop-reviewer"]);
    expect(agents.agents.roster[0]?.route).toBe("/delegate researcher <task>");
    expect(agents.agents.fileInventory.counts).toMatchObject({ files: 2, accepted: 1, markdownOnly: 1 });
    expect(agents.agents.fileInventory.rows).toEqual(expect.arrayContaining([
      expect.objectContaining({
        id: "chat-loop-reviewer",
        launchable: true,
        contentIncluded: false,
        activationPlan: expect.objectContaining({
          protocol: "omega-chat-activation-plan/v0",
          surface: "agent",
          canActivate: true,
          activationSupportedNow: false,
          activationCommand: "omega run --spec .omega/agents/reviewer.json --input \"<task>\"",
          inspectCommand: "/agents --json",
          unsupportedReason: "chat /agents is inventory-only for file-backed AgentSpecs; launch requires an explicit operator command outside this status surface"
        })
      }),
      expect.objectContaining({
        id: "legacy",
        launchable: false,
        contentIncluded: false,
        activationPlan: expect.objectContaining({
          protocol: "omega-chat-activation-plan/v0",
          surface: "agent",
          canActivate: false,
          activationSupportedNow: false,
          activationCommand: null,
          inspectCommand: "/agents --json",
          unsupportedReason: "Markdown agent definition discovered but not admitted as an Omega AgentSpec"
        })
      })
    ]));
    expect(agents.agents.fileInventory.activationPlans).toEqual(expect.arrayContaining([
      expect.objectContaining({
        protocol: "omega-chat-activation-plan/v0",
        surface: "agent",
        activationSupportedNow: false,
        inspectCommand: "/agents --json"
      })
    ]));
    // The command reference names the same roster, workspace spec included.
    expect(agents.agents.commandReference).toMatchObject({
      protocol: "omega-chat-team-command-reference/v0",
      validAgentIds: ["researcher", "coder", "chat-loop-reviewer"],
      safeNextCommands: ["/agents --json", "/society --json", "/tasks --json"]
    });
    expect(society.society.autonomousTool).toBe("delegate_to_society");
    expect(society.society.manualSubagents.map((agent) => agent.id)).toEqual(["researcher", "coder", "chat-loop-reviewer"]);
    expect(society.society.commandReference).toMatchObject({
      protocol: "omega-chat-team-command-reference/v0",
      validAgentIds: ["researcher", "coder", "chat-loop-reviewer"],
      safeNextCommands: ["/agents --json", "/society --json", "/tasks --json"]
    });
    expect(out.text()).toContain("Command not run: /agents only accepts --json.");
    expect(out.text()).toContain("Command not run: /society received unexpected arguments.");
    expect(out.text()).not.toContain("SECRET_CHAT_LOOP_AGENT_BODY");
    expect(out.text()).toContain("Detail: unknown /society inspection subcommand");
    expect(out.text().match(/Extra arguments: now/g)).toHaveLength(1);
    expect(out.text()).toContain("Arguments: now");
    const errors = lines
      .filter((line) => line.startsWith("{\"commandError\":"))
      .map((line) => JSON.parse(line) as {
        commandError: { protocol: string; input: string; token: string; reason: string; args: string; valid: string[]; examples: string[] };
      });
    expect(errors.map((entry) => entry.commandError)).toEqual([
      expect.objectContaining({
        protocol: "omega-chat-command-error/v0",
        input: "/agents now --json",
        token: "/agents",
        reason: "unexpected-arguments",
        args: "now --json",
        valid: ["--json"],
        examples: ["/agents --json"]
      }),
      expect.objectContaining({
        protocol: "omega-chat-command-error/v0",
        input: "/society now --json",
        token: "/society",
        reason: "unexpected-arguments",
        args: "now --json",
        detail: "unknown /society inspection subcommand",
        valid: expect.arrayContaining(["--json", "form --json", "optimize --json", "schedule-plan --json"]),
        examples: expect.arrayContaining(["/society --json", "/society form --json", "/society optimize --json"])
      })
    ]);
    expect(provider.lastUserInput).toBe("");
  });

  it("/status shows the session id (for resume), model, turns, and cost — not a model turn", async () => {
    const provider = new InputCapturingProvider();
    const out = capture();
    await chatCommand(["--model", "fixture-capture", "--session", "x-status-1"], {
      stdout: out.stdout,
      isTty: false,
      provider,
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      stdin: scriptedLines(["hi", "/status", "/exit"])
    });
    const text = out.text();
    expect(text).toContain("session: x-status-1");
    expect(text).toContain("--session x-status-1"); // the resume hint
    expect(text).toMatch(/turns this session: 1/);
    expect(text).toContain("model: fixture-capture");
    expect(text).toContain("operator loop: /now --json · /activity --json (/loading, /working)");
    expect(text).toContain("stop /stop | /cancel");
    expect(text).toContain("live ux: loading waiting -> thinking -> tool -> composing -> retrying -> blocked");
    expect(text).toContain("states: waiting=queued | thinking=running | streaming=streaming | tool=running | retrying=retrying | failed=settled | interrupted=settled");
    expect(text).toContain("recovery: /retry | /retry --json | /history --json | /last | /rewind 1 --json | /status --json | /activity --json | /now --json");
    expect(text).not.toContain("handoff: /copy-context --json -> /handoff --json -> /channels --json -> /notifications --json");
    expect(provider.lastUserInput).toBe("hi"); // /status itself was not a model turn (last turn was "hi")
  });

  it("/status --json emits a structured glance (sessionId/turns/cost)", async () => {
    const provider = new InputCapturingProvider();
    const out = capture();
    await chatCommand(["--model", "fixture-capture", "--session", "x-status-json"], {
      stdout: out.stdout,
      isTty: false,
      provider,
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      stdin: scriptedLines(["/status --json", "/exit"])
    });
    const statusLine = out.text().split("\n").find((l) => l.includes("\"status\"") && l.includes("sessionId"));
    expect(statusLine, "a /status JSON line was emitted").toBeDefined();
    const parsed = JSON.parse(statusLine!) as {
      status: {
        protocol: string;
        sessionId: string;
        turns: number;
        model: string;
        provider: string;
        operatorLoop: {
          protocol: string;
          nowCommand: string;
          activityCommand: string;
          activityAliases: string[];
          terminalSetupCommand: string;
          homeCommand: string;
          interruptCommands: string[];
          safety: { modelTurn: boolean; runsCommands: boolean; liveNetwork: boolean; writes: boolean };
        };
        liveTerminalUx: {
          protocol: string;
          sourceCommand: string;
          loadingStates: string[];
          stopCommands: string[];
          failureRecoveryCommands: string[];
          safety: { modelTurn: boolean; liveNetwork: boolean; runsCommands: boolean };
        };
        messagingHandoff?: unknown;
      };
    };
    expect(parsed.status.protocol).toBe("omega-chat-status/v0");
    expect(parsed.status.sessionId).toBe("x-status-json");
    expect(parsed.status.turns).toBe(0);
    expect(parsed.status.model).toBe("fixture-capture");
    expect(parsed.status.provider).toBe("fixture-capture");
    expect(parsed.status.operatorLoop).toMatchObject({
      protocol: "omega-chat-status-operator-loop/v0",
      nowCommand: "/now --json",
      activityCommand: "/activity --json",
      activityAliases: ["/loading", "/working"],
      terminalSetupCommand: "/terminal-setup --json",
      homeCommand: "/home",
      interruptCommands: ["/stop", "/cancel"],
      safety: {
        modelTurn: false,
        runsCommands: false,
        liveNetwork: false,
        writes: false
      }
    });
    expect(parsed.status.liveTerminalUx).toMatchObject({
      protocol: "omega-chat-live-terminal-ux/v0",
      sourceCommand: "/status --json",
      loadingStates: ["waiting", "thinking", "tool", "composing", "retrying", "blocked"],
      stopCommands: ["/stop", "/cancel"],
      failureRecoveryCommands: expect.arrayContaining(["/retry", "/retry --json", "/activity --json", "/now --json"]),
      safety: {
        modelTurn: false,
        liveNetwork: false,
        runsCommands: false
      }
    });
    expect(parsed.status.messagingHandoff).toBeUndefined();
    expect(provider.lastUserInput).toBe("");
  });

  it("/config, /permissions, and /setup expose local posture without becoming model turns", async () => {
    const provider = new InputCapturingProvider();
    const out = capture();
    await chatCommand(["--model", "fixture-capture", "--session", "x-parity-status", "--preaction-deny"], {
      stdout: out.stdout,
      isTty: false,
      provider,
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      stdin: scriptedLines(["/config", "/permissions", "/setup", "/setup --json", "/exit"])
    });
    const text = out.text();
    expect(text).toContain("config:");
    expect(text).toContain("permissions:");
    expect(text).toContain("setup status:");
    expect(text).toContain("omega-chat-setup-status/v0");
    expect(text).toContain("safety        writes=false secrets=false live=false model=false");
    expect(text).toContain("preaction-deny=on");
    // Legibility overhaul: /permissions human card speaks plain words ("protected path(s)"), the
    // machine detail (forbiddenPaths) stays in --json.
    expect(text).toContain("protected path(s)");
    expect(text).toContain("Mode: default — Omega asks before editing files or running risky shell commands.");
    expect(text).toContain("/setup wizard");
    const setupLine = text.split("\n").find((line) => line.startsWith("{\"setup\":") && line.includes("omega-chat-setup-status/v0"));
    expect(setupLine, "a /setup --json status receipt was emitted").toBeDefined();
    const parsed = JSON.parse(setupLine!) as {
      setup: {
        protocol: string;
        status: string;
        ok: boolean;
        project: string;
        workspace: string;
        configPath: string;
        safety: { writes: boolean; startsServer: boolean; readsSecrets: boolean; liveNetwork: boolean; modelTurn: boolean };
        commands: { progress: string; bootstrap: string; questions: string; wizard: string };
        next: string;
        checks: Array<{ name: string; ok: boolean; next?: string }>;
      };
    };
    expect(parsed.setup.protocol).toBe("omega-chat-setup-status/v0");
    expect(parsed.setup.status).toBe("needs-setup");
    expect(parsed.setup.ok).toBe(false);
    expect(parsed.setup.workspace).toBe(workspace);
    expect(parsed.setup.configPath).toBe(path.join(workspace, ".omega", "chat.config.json"));
    expect(parsed.setup.safety).toEqual({
      writes: false,
      startsServer: false,
      readsSecrets: false,
      liveNetwork: false,
      modelTurn: false
    });
    expect(parsed.setup.commands).toEqual(expect.objectContaining({
      progress: "/setup progress --json",
      bootstrap: "/setup bootstrap --json",
      questions: "/setup questions --json",
      wizard: "/setup wizard"
    }));
    expect(parsed.setup.next).toBe("/setup bootstrap --write --yes --json");
    expect(parsed.setup.checks).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: "projectConfig", ok: false, next: "/setup bootstrap --write --yes --json" }),
      expect.objectContaining({ name: "provider", ok: true, detail: "echo / fixture-capture; local no-secret provider ready" })
    ]));
    expect(provider.lastUserInput).toBe("");
  });

  it("/config, /settings, /debug-config, and /permissions accept inline --json without model turns", async () => {
    const provider = new InputCapturingProvider();
    const out = capture();
    await chatCommand(["--model", "fixture-capture", "--session", "x-config-json", "--preaction-deny"], {
      stdout: out.stdout,
      isTty: false,
      provider,
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      stdin: scriptedLines([
        "/config --json",
        "/settings --json",
        "/debug-config --json",
        "/permissions --json",
        "/config now",
        "/settings now",
        "/debug-config now",
        "/permissions now",
        "/exit"
      ])
    });
    const text = out.text();
    const lines = text.split("\n");
    const configLines = lines.filter((line) => line.startsWith("{\"config\":"));
    // W3-09 — /debug-config --json now emits the forensics/provenance receipt ({"debugConfig":…}),
    // so only /config and /settings still emit the config-status shape.
    expect(configLines).toHaveLength(2);
    const debugConfigLine = lines.find((line) => line.startsWith("{\"debugConfig\":"));
    expect(debugConfigLine, "a /debug-config forensics JSON line was emitted (no model turn)").toBeDefined();
    expect((JSON.parse(debugConfigLine!) as { debugConfig: { safety: { modelTurn: boolean } } }).debugConfig.safety.modelTurn).toBe(false);
    for (const line of configLines) {
      const parsed = JSON.parse(line) as {
        config: {
          effective: {
            model: string;
            provider: string;
            preactionDeny: boolean;
            mcp: { servers: number; bridgedTools: number };
          };
          configured: { mcpServers: unknown[] };
        };
      };
      expect(parsed.config.effective.model).toBe("fixture-capture");
      expect(parsed.config.effective.provider).toBe("fixture-capture");
      expect(parsed.config.effective.preactionDeny).toBe(true);
      expect(parsed.config.effective.mcp).toEqual({ servers: 0, bridgedTools: 0 });
      expect(parsed.config.configured.mcpServers).toEqual([]);
    }
    const permissionsLine = lines.find((line) => line.startsWith("{\"permissions\":"));
    expect(permissionsLine, "a /permissions JSON line was emitted").toBeDefined();
    const permissions = JSON.parse(permissionsLine!) as {
      permissions: {
        sandbox: { enabled: boolean; forbiddenPaths: string[] };
        approval: { preactionDeny: boolean };
      };
    };
    expect(permissions.permissions.sandbox.enabled).toBe(true);
    expect(permissions.permissions.sandbox.forbiddenPaths).toEqual(expect.arrayContaining([".env"]));
    expect(permissions.permissions.approval.preactionDeny).toBe(true);
    for (const command of ["/config", "/settings"]) {
      expect(text).toContain(`Command not run: ${command} only accepts --json, --help, or key=value settings.`);
      expect(text).toContain(`Try: ${command} --json | ${command} --help | ${command} theme=plain statusline=false --json`);
    }
    for (const command of ["/debug-config"]) {
      expect(text).toContain(`Command not run: ${command} only accepts --json.`);
      expect(text).toContain(`Try: ${command} --json`);
    }
    expect(text).toContain("Command not run: /permissions only accepts --json, status --json, queue --json, or grants --json.");
    expect(text).toContain("Try: /permissions --json | /permissions status --json | /permissions queue --json | /permissions grants --json");
    expect(text.match(/Extra arguments: now/gu)).toHaveLength(4);
    expect(provider.lastUserInput).toBe("");
  });

  it("read-only bridge subcommands emit deterministic JSON receipts without model turns", async () => {
    const provider = new InputCapturingProvider();
    const out = capture();
    const project = "bridge-project";
    const sessionId = "x-readonly-bridge";
    const memory = new InMemoryMemoryStore();
    const visibleMemory = await memory.put({
      scope: "workspace",
      workspaceId: project,
      agentId: "omega-chat",
      content: "chat bridge receipts stay command-only",
      tags: ["chat", "bridge"],
      importance: 0.7
    });
    const conflictSource = await memory.put({
      scope: "workspace",
      workspaceId: project,
      agentId: "omega-chat",
      content: "prefer pnpm for CLI verification",
      tags: ["policy"],
      importance: 0.8
    });
    const conflictTarget = await memory.put({
      scope: "workspace",
      workspaceId: project,
      agentId: "omega-chat",
      content: "prefer npm for CLI verification",
      tags: ["policy"],
      importance: 0.8
    });
    await memory.createLink({ sourceId: conflictSource.id, targetId: conflictTarget.id, kind: "contradicts" });
    await memory.put({
      scope: "workspace",
      workspaceId: "other-project",
      agentId: "omega-chat",
      content: "chat bridge data from another project must stay hidden",
      tags: ["chat"],
      importance: 0.9
    });

    const permissionStorePath = path.join(workspace, ".omega", "tool-permissions.json");
    const permissionStore = new FilePermissionStore(permissionStorePath);
    // Dated relative to the run: pending requests expire after requestTtlMs.
    const requestedAt = new Date(Date.now() - 60_000).toISOString();
    const permissionRequest = (id: string, callId: string): PermissionRequestRecord => ({
      id,
      status: "pending",
      toolName: "terminal_exec",
      callId,
      runId: `run_${id}`,
      traceId: `trace_${id}`,
      agentId: "omega-chat",
      sessionId,
      workspaceId: project,
      reason: "Terminal execution needs approval.",
      risk: "high",
      arguments: { command: "echo bridge-secret" },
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
      requestedAt: requestedAt,
      updatedAt: requestedAt,
      metadata: { source: "chat-command-readonly-bridge-test" }
    });
    await permissionStore.createRequest(permissionRequest("perm_bridge_pending", "call_bridge_pending"));
    await permissionStore.createRequest(permissionRequest("perm_bridge_granted", "call_bridge_granted"));
    await new PermissionController(permissionStore).approve("perm_bridge_granted", {
      reviewerId: "operator",
      reason: "Approved for read-only bridge test."
    });

    let fetchCalls = 0;
    await chatCommand(["--model", "fixture-capture", "--session", sessionId, "--project", project, "--preaction-deny"], {
      stdout: out.stdout,
      isTty: false,
      provider,
      fetch: async () => {
        fetchCalls += 1;
        throw new Error("read-only bridge receipts must not fetch");
      },
      workspace,
      memory,
      sessionStore: new InMemoryDurableRunStore(),
      stdin: scriptedLines([
        "/sandbox --json",
        "/mcp list --json",
        "/mcp reconnect demo --json",
        "/prompts registry --json",
        "/permissions queue --json",
        "/permissions grants --json",
        "/memory search chat --json",
        "/memory conflicts --json",
        "/memory conflict policy --json",
        "/realtime list --json",
        "/pr-comments --json",
        "/society form --goal verify chat release --json",
        "/society optimize --json",
        "/society schedule-plan --json",
        "/exit"
      ])
    });

    const records = out.text()
      .split("\n")
      .filter((line) => line.startsWith("{"))
      .map((line) => JSON.parse(line) as Record<string, unknown>);
    const required = <T,>(key: string): T => {
      const record = records.find((entry) => entry[key] !== undefined);
      expect(record, `${key} JSON receipt was emitted`).toBeDefined();
      return record![key] as T;
    };

    const sandbox = required<{
      protocol: string;
      status: string;
      approvalGate: { preactionDeny: boolean };
      safety: { readOnly: boolean; commandExecution: boolean; writes: boolean; readsSecrets: boolean; liveNetwork: boolean; modelTurn: boolean };
    }>("sandbox");
    expect(sandbox).toMatchObject({
      protocol: "omega-chat-sandbox-status/v0",
      status: "enabled",
      approvalGate: { preactionDeny: true },
      safety: {
        readOnly: true,
        commandExecution: false,
        writes: false,
        readsSecrets: false,
        liveNetwork: false,
        modelTurn: false
      }
    });

    const mcpList = required<{
      protocol: string;
      status: string;
      counts: { servers: number; bridgedTools: number };
      safety: { autoStartsServers: boolean; probesNetworkByDefault: boolean; secretValuesPrinted: boolean; modelTurn: boolean };
      bridge: {
        protocol: string;
        command: string;
        sourceCommand: string;
        status: string;
        topLevelCommand: string;
        topLevelCommandNotRun: boolean;
        mode: string;
        chatExecutes: string;
        serverAutoStart: boolean;
        defaultNetworkProbe: boolean;
        commandExecution: boolean;
      };
    }>("mcpList");
    expect(mcpList).toMatchObject({
      protocol: "omega-chat-mcp-list/v0",
      status: "listed",
      counts: { servers: 0, bridgedTools: 0 },
      safety: {
        autoStartsServers: false,
        probesNetworkByDefault: false,
        secretValuesPrinted: false,
        modelTurn: false
      },
      bridge: {
        protocol: "omega-chat-mcp-list-bridge/v0",
        command: "/mcp list --json",
        sourceCommand: "/mcp list --json",
        status: "listed",
        topLevelCommand: "omega mcp list --json",
        topLevelCommandNotRun: true,
        mode: "read-only-mcp-inventory-inspection",
        chatExecutes: "local-chat-mcp-inventory-read",
        serverAutoStart: false,
        defaultNetworkProbe: false,
        commandExecution: false
      }
    });

    const mcpControl = required<{
      protocol: string;
      status: string;
      action: { type: string; operation: string; target: string };
      targetConfigured: boolean;
      topLevelCommandNotRun: boolean;
      supportedTopLevelCommand: boolean;
      safety: { receiptOnly: boolean; serverAutoStart: boolean; configMutation: boolean; commandExecution: boolean; probesNetworkByDefault: boolean; secretValuesPrinted: boolean; modelTurn: boolean };
    }>("mcpControl");
    expect(mcpControl).toMatchObject({
      protocol: "omega-chat-mcp-control/v0",
      status: "external-action-required",
      action: { type: "control", operation: "reconnect", target: "demo" },
      targetConfigured: false,
      topLevelCommandNotRun: true,
      supportedTopLevelCommand: false,
      safety: {
        receiptOnly: true,
        serverAutoStart: false,
        configMutation: false,
        commandExecution: false,
        probesNetworkByDefault: false,
        secretValuesPrinted: false,
        modelTurn: false
      }
    });

    const promptRegistry = required<{
      protocol: string;
      status: string;
      action: { type: string };
      source: { chatCommand: string; cli: string };
      bridge: {
        protocol: string;
        command: string;
        sourceCommand: string;
        kind: string;
        action: { type: string };
        store: string;
        topLevelCommand: string;
        topLevelCommandNotRun: boolean;
        mode: string;
        chatExecutes: string;
        registryFilesRead: boolean;
        promptInjected: boolean;
        commandExecution: boolean;
        activationExecuted: boolean;
      };
      safety: {
        noWrites: boolean;
        noLiveNetwork: boolean;
        noServerStart: boolean;
        noSecretReads: boolean;
        modelTurn: boolean;
        registryFilesRead: boolean;
        commandExecution: boolean;
        topLevelCommandNotRun: boolean;
        promptInjected: boolean;
      };
    }>("promptRegistry");
    expect(promptRegistry).toMatchObject({
      protocol: "omega-chat-prompt-registry-guidance/v0",
      status: "guidance-only",
      action: { type: "overview" },
      source: { chatCommand: "/prompts registry --json", cli: "omega prompt" },
      bridge: {
        protocol: "omega-chat-prompt-registry-bridge/v0",
        command: "/prompts registry --json",
        sourceCommand: "/prompts registry --json",
        kind: "prompt-registry",
        action: { type: "overview" },
        store: ".omega/prompts.json",
        topLevelCommand: "omega prompt list --store .omega/prompts.json --json",
        topLevelCommandNotRun: true,
        mode: "guidance-only-prompt-registry-inspection",
        chatExecutes: "no-registry-file-read",
        registryFilesRead: false,
        promptInjected: false,
        commandExecution: false,
        activationExecuted: false
      },
      safety: {
        noWrites: true,
        noLiveNetwork: true,
        noServerStart: true,
        noSecretReads: true,
        modelTurn: false,
        registryFilesRead: false,
        commandExecution: false,
        topLevelCommandNotRun: true,
        promptInjected: false
      }
    });

    const queue = required<{
      protocol: string;
      sourceCommand: string;
      kind: string;
      path: string;
      status: string;
      count: number;
      permissions: Array<{ id: string; status: string; toolName: string; argumentKeys: string[]; permissions: string[] }>;
      commands: { queue: string; grants: string; watchOnce: string; approveExternalOnly: string; rejectExternalOnly: string };
      bridge: { protocol: string; command: string; sourceCommand: string; kind: string; permissionStore: string; topLevelCommand: string; topLevelCommandNotRun: boolean; mode: string; chatExecutes: string; approvalsOrRejections: boolean; watchLoopStarted: boolean; commandExecution: boolean };
      next: string[];
      session: { workspace: string; sessionApprovals: string[]; extraReadDirs: string[]; forbiddenPaths: string[] };
      safety: { writes: boolean; watchLoop: boolean; approvalsOrRejections: boolean; liveNetwork: boolean; modelTurn: boolean; commandExecution: boolean; topLevelCommandNotRun: boolean; preactionDeny: boolean };
    }>("permissionsQueue");
    expect(queue).toMatchObject({
      protocol: "omega-chat-permissions-readonly/v0",
      sourceCommand: "/permissions queue --json",
      kind: "queue",
      path: permissionStorePath,
      status: "pending",
      count: 1,
      permissions: [
        expect.objectContaining({
          id: "perm_bridge_pending",
          status: "pending",
          toolName: "terminal_exec",
          argumentKeys: ["command"],
          permissions: ["terminal.execute"]
        })
      ],
      session: {
        workspace,
        sessionApprovals: [],
        extraReadDirs: [],
        forbiddenPaths: expect.arrayContaining([".env", ".ssh"])
      },
      safety: {
        writes: false,
        watchLoop: false,
        approvalsOrRejections: false,
        liveNetwork: false,
        modelTurn: false,
        commandExecution: false,
        topLevelCommandNotRun: true,
        preactionDeny: true
      }
    });
    expect(queue.commands).toEqual({
      queue: `omega permissions list --permission-store ${permissionStorePath} --status pending --json`,
      grants: `omega permissions grants --permission-store ${permissionStorePath} --json`,
      watchOnce: "omega permissions watch --once --json",
      approveExternalOnly: `omega permissions approve <permissionId> --permission-store ${permissionStorePath} --json`,
      rejectExternalOnly: `omega permissions reject <permissionId> --permission-store ${permissionStorePath} --json`
    });
    expect(queue.bridge).toEqual({
      protocol: "omega-chat-permissions-bridge/v0",
      command: "/permissions queue --json",
      sourceCommand: "/permissions queue --json",
      kind: "queue",
      permissionStore: permissionStorePath,
      topLevelCommand: queue.commands.queue,
      topLevelCommandNotRun: true,
      mode: "read-only-permission-store-inspection",
      chatExecutes: "permission-store-read",
      approvalsOrRejections: false,
      watchLoopStarted: false,
      commandExecution: false
    });
    expect(queue.next).toEqual([
      "/permissions grants --json",
      "/permissions --json",
      "/commands permissions --json"
    ]);

    const grants = required<{
      protocol: string;
      sourceCommand: string;
      kind: string;
      path: string;
      status: string;
      count: number;
      grants: Array<{ requestId: string; status: string; reviewerId: string; toolName: string; permissions: string[] }>;
      commands: { grants: string };
      bridge: { protocol: string; command: string; sourceCommand: string; kind: string; permissionStore: string; topLevelCommand: string; topLevelCommandNotRun: boolean; mode: string; chatExecutes: string; approvalsOrRejections: boolean; watchLoopStarted: boolean; commandExecution: boolean };
      next: string[];
      safety: { writes: boolean; liveNetwork: boolean; commandExecution: boolean; topLevelCommandNotRun: boolean; modelTurn: boolean };
    }>("permissionsGrants");
    expect(grants).toMatchObject({
      protocol: "omega-chat-permissions-readonly/v0",
      sourceCommand: "/permissions grants --json",
      kind: "grants",
      path: permissionStorePath,
      status: "active",
      count: 1,
      grants: [
        expect.objectContaining({
          requestId: "perm_bridge_granted",
          status: "active",
          reviewerId: "operator",
          toolName: "terminal_exec",
          permissions: ["terminal.execute"]
        })
      ],
      safety: {
        writes: false,
        liveNetwork: false,
        commandExecution: false,
        topLevelCommandNotRun: true,
        modelTurn: false
      }
    });
    expect(grants.bridge).toEqual({
      protocol: "omega-chat-permissions-bridge/v0",
      command: "/permissions grants --json",
      sourceCommand: "/permissions grants --json",
      kind: "grants",
      permissionStore: permissionStorePath,
      topLevelCommand: grants.commands.grants,
      topLevelCommandNotRun: true,
      mode: "read-only-permission-store-inspection",
      chatExecutes: "permission-store-read",
      approvalsOrRejections: false,
      watchLoopStarted: false,
      commandExecution: false
    });
    expect(grants.next).toEqual([
      "/permissions queue --json",
      "/permissions --json",
      "/commands permissions --json"
    ]);

    const memorySearch = records.find((record) => record.command === "memory-search") as
      | {
          protocol: string;
          command: string;
          project: string;
          projectId: string;
          sessionId: string;
          agentId: string;
          modelTurn: boolean;
          query: string;
          count: number;
          commandOnly: boolean;
          topLevelCommand: string;
          sourceCommand: string;
          bridge: {
            protocol: string;
            command: string;
            sourceCommand: string;
            status: string;
            query: string;
            scopes: string[];
            workspaceId: string;
            agentId: string;
            sessionId: string;
            resultLimit: number;
            topLevelCommand: string;
            topLevelCommandNotRun: boolean;
            mode: string;
          };
          contentPolicy: {
            resultCount: number;
            existingMemoryContentIncluded: boolean;
            operationSnapshotsIncluded: boolean;
            rawConnectorRecordsIncluded: boolean;
            secretValuesIncluded: boolean;
            filteredToProjectAndSession: boolean;
          };
          next: string[];
          results: Array<{ record: { id: string; content: string; workspaceId: string; projectId: string } }>;
          safety: { writes: boolean; startsServer: boolean; readsSecrets: boolean; liveNetwork: boolean; modelTurn: boolean; commandExecution: boolean; topLevelCommandNotRun: boolean };
        }
      | undefined;
    expect(memorySearch, "a /memory search JSON receipt was emitted").toBeDefined();
    expect(memorySearch).toMatchObject({
      protocol: "omega-chat-memory-transparency/v0",
      command: "memory-search",
      project,
      projectId: project,
      sessionId,
      agentId: "omega-chat",
      modelTurn: false,
      query: "chat",
      count: 1,
      commandOnly: true,
      topLevelCommand: `omega memory search --query 'chat' --scope workspace --scope session --workspace-id '${project}' --agent-id 'omega-chat' --session-id '${sessionId}' --limit 8 --json`,
      sourceCommand: "/memory search chat --json",
      bridge: {
        protocol: "omega-chat-memory-search-bridge/v0",
        command: "/memory search <query> --json",
        sourceCommand: "/memory search chat --json",
        status: "searched",
        query: "chat",
        scopes: ["workspace", "session"],
        workspaceId: project,
        agentId: "omega-chat",
        sessionId,
        resultLimit: 8,
        topLevelCommand: `omega memory search --query 'chat' --scope workspace --scope session --workspace-id '${project}' --agent-id 'omega-chat' --session-id '${sessionId}' --limit 8 --json`,
        topLevelCommandNotRun: true,
        mode: "scoped-chat-memory-search"
      },
      contentPolicy: {
        resultCount: 1,
        existingMemoryContentIncluded: true,
        operationSnapshotsIncluded: false,
        rawConnectorRecordsIncluded: false,
        secretValuesIncluded: false,
        filteredToProjectAndSession: true
      },
      next: [
        "/memory --json",
        "/memory search chat --json",
        "/memory conflicts --json",
        "/memory conflict policy --json",
        "/commands memory --json",
        `omega memory search --query 'chat' --scope workspace --scope session --workspace-id '${project}' --agent-id 'omega-chat' --session-id '${sessionId}' --limit 8 --json`
      ],
      results: [
        expect.objectContaining({
          record: expect.objectContaining({
            id: visibleMemory.id,
            content: "chat bridge receipts stay command-only",
            workspaceId: project,
            projectId: project
          })
        })
      ],
      safety: {
        writes: false,
        startsServer: false,
        readsSecrets: false,
        liveNetwork: false,
        modelTurn: false,
        commandExecution: false,
        topLevelCommandNotRun: true
      }
    });

    const memoryConflicts = records.find((record) => record.command === "memory-conflicts") as
      | {
          protocol: string;
          command: string;
          projectId: string;
          sessionId: string;
          modelTurn: boolean;
          conflictReviewSupported: boolean;
          includeResolved: boolean;
          counts: { records: number; links: number; conflicts: number; clusters: number };
          topLevelCommand: string;
          policyCommand: string;
          next: { policy: string; strictPolicy: string };
          safety: { writes: boolean; startsServer: boolean; readsSecrets: boolean; liveNetwork: boolean; modelTurn: boolean };
        }
      | undefined;
    expect(memoryConflicts, "a /memory conflicts JSON receipt was emitted").toBeDefined();
    expect(memoryConflicts).toMatchObject({
      protocol: "omega-chat-memory-transparency/v0",
      command: "memory-conflicts",
      projectId: project,
      sessionId,
      modelTurn: false,
      conflictReviewSupported: true,
      includeResolved: false,
      counts: {
        records: 3,
        links: 1,
        conflicts: 1,
        clusters: 1
      },
      topLevelCommand: `omega memory conflicts --workspace-id ${project} --json`,
      policyCommand: "/memory conflict policy --json",
      next: {
        policy: "/memory conflict policy --json",
        strictPolicy: "/memory conflict policy --strict --json"
      },
      safety: {
        writes: false,
        startsServer: false,
        readsSecrets: false,
        liveNetwork: false,
        modelTurn: false
      }
    });

    const memoryConflictPolicy = records.find((record) => record.command === "memory-conflict-policy") as
      | {
          protocol: string;
          command: string;
          projectId: string;
          sessionId: string;
          modelTurn: boolean;
          conflictReviewSupported: boolean;
          includeResolved: boolean;
          topLevelCommand: string;
          policy: { status: string; mode: string; summary: { conflicts: number; contradictions: number } };
          next: { conflicts: string; strictPolicy: string };
          safety: { writes: boolean; startsServer: boolean; readsSecrets: boolean; liveNetwork: boolean; modelTurn: boolean };
        }
      | undefined;
    expect(memoryConflictPolicy, "a /memory conflict policy JSON receipt was emitted").toBeDefined();
    expect(memoryConflictPolicy).toMatchObject({
      protocol: "omega-chat-memory-transparency/v0",
      command: "memory-conflict-policy",
      projectId: project,
      sessionId,
      modelTurn: false,
      conflictReviewSupported: true,
      includeResolved: false,
      topLevelCommand: `omega memory conflict policy --workspace-id ${project} --json`,
      policy: {
        status: "review_required",
        mode: "review",
        summary: {
          conflicts: 1,
          contradictions: 1
        }
      },
      next: {
        conflicts: "/memory conflicts --json",
        strictPolicy: "/memory conflict policy --strict --json"
      },
      safety: {
        writes: false,
        startsServer: false,
        readsSecrets: false,
        liveNetwork: false,
        modelTurn: false
      }
    });

    const realtime = required<{
      protocol: string;
      status: string;
      action: string;
      input: string;
      requestedJson: boolean;
      store: { accessible: boolean; kind: string };
      server: { source: string };
      operation: { chatExecutes: boolean; chatMode: string; cliMethod: string; topLevelCommandMayMutate: boolean; classification: string };
      commands: { topLevel: string; chatStatus: string; chatLiveProbe: string };
      safety: { receiptOnly: boolean; noImplicitNetwork: boolean; liveNetwork: boolean; startsServer: boolean; opensLiveSession: boolean; readsSecrets: boolean; writes: boolean; modelTurn: boolean; topLevelCommandNotRun: boolean };
    }>("realtimeInspection");
    expect(realtime).toMatchObject({
      protocol: "omega-chat-realtime-inspection/v0",
      status: "no-store",
      action: "list",
      input: "/realtime list --json",
      requestedJson: true,
      store: { accessible: false, kind: "realtime-server-store" },
      server: { source: "none" },
      operation: {
        chatExecutes: false,
        chatMode: "receipt-only",
        cliMethod: "GET",
        topLevelCommandMayMutate: false,
        classification: "operator-read-only-inspection"
      },
      commands: {
        topLevel: "omega realtime list --server <server> --json",
        chatStatus: "/realtime --json",
        chatLiveProbe: "/realtime --live --json"
      },
      safety: {
        receiptOnly: true,
        noImplicitNetwork: true,
        liveNetwork: false,
        startsServer: false,
        opensLiveSession: false,
        readsSecrets: false,
        writes: false,
        modelTurn: false,
        topLevelCommandNotRun: true
      }
    });

    const prComments = required<{
      protocol: string;
      status: string;
      request: { source: string };
      safety: { runsShell: boolean; fetchesNetwork: boolean; readsSecrets: boolean; modelTurn: boolean };
      inspectionPlan: {
        liveExecutionSupportedNow: boolean;
        ghCommands: Array<{ id: string; executesNow: boolean; liveExecutionSupportedNow: boolean }>;
      };
      executionPlan: { executesGhCommandsNow: boolean; executesLocalReviewCommandsNow: boolean };
    }>("prComments");
    expect(prComments).toMatchObject({
      protocol: "omega-chat-pr-comments/v0",
      status: "guidance",
      request: { source: "current-branch" },
      safety: {
        runsShell: false,
        fetchesNetwork: false,
        readsSecrets: false,
        modelTurn: false
      },
      inspectionPlan: {
        liveExecutionSupportedNow: false,
        ghCommands: expect.arrayContaining([
          expect.objectContaining({ id: "comments", executesNow: false, liveExecutionSupportedNow: false }),
          expect.objectContaining({ id: "reviewThreads", executesNow: false, liveExecutionSupportedNow: false }),
          expect.objectContaining({ id: "checks", executesNow: false, liveExecutionSupportedNow: false }),
          expect.objectContaining({ id: "diff", executesNow: false, liveExecutionSupportedNow: false })
        ])
      },
      executionPlan: {
        executesGhCommandsNow: false,
        executesLocalReviewCommandsNow: false
      }
    });

    const societyForm = required<{
      protocol: string;
      topic: string;
      status: string;
      readOnly: boolean;
      executed: boolean;
      planBuilt: boolean;
      deterministic: boolean;
      chatCommand: string;
      cliCommand: string;
      goal: string;
      requiredInputs: string[];
      formation: { strategy: string };
      executionPlan: { defaultAction: string; launchesAgents: boolean; launchRequiresExplicitCommand: boolean; allowedLaunchCommands: string[] };
      sideEffects: { launchesAgents: boolean; writesFiles: boolean; schedulesDurableTasks: boolean; modelTurns: boolean; network: boolean };
      inspectionCommands: string[];
    }>("societyForm");
    expect(societyForm).toMatchObject({
      protocol: "omega-chat-society-inspection/v0",
      topic: "form",
      status: "planned",
      readOnly: true,
      executed: false,
      planBuilt: true,
      deterministic: true,
      chatCommand: "/society form --goal <text> --json",
      cliCommand: "omega society form --goal <text> --roster <roster.json> [--roles <roles.json>] --json",
      goal: "verify chat release",
      requiredInputs: ["--goal <text>"],
      formation: { strategy: "research-first-then-implementation" },
      executionPlan: {
        defaultAction: "preview-only",
        launchesAgents: false,
        launchRequiresExplicitCommand: true,
        allowedLaunchCommands: expect.arrayContaining([
          "/delegate researcher <task> --json",
          "/background coder <task> --json"
        ])
      },
      sideEffects: {
        launchesAgents: false,
        writesFiles: false,
        schedulesDurableTasks: false,
        modelTurns: false,
        network: false
      },
      inspectionCommands: expect.arrayContaining(["/society form --goal <goal> --json"])
    });

    const societyOptimize = required<{
      protocol: string;
      topic: string;
      status: string;
      readOnly: boolean;
      executed: boolean;
      chatCommand: string;
      cliCommand: string;
      requiredInputs: string[];
      outputContract: string[];
      sideEffects: { launchesAgents: boolean; writesFiles: boolean; schedulesDurableTasks: boolean; modelTurns: boolean; network: boolean };
    }>("societyOptimize");
    expect(societyOptimize).toMatchObject({
      protocol: "omega-chat-society-inspection/v0",
      topic: "optimize",
      status: "guidance",
      readOnly: true,
      executed: false,
      chatCommand: "/society optimize --json",
      cliCommand: "omega society optimize --fitness <fitness.json> [--current <allocation.json>] --json",
      requiredInputs: ["--fitness <fitness.json>"],
      outputContract: expect.arrayContaining(["optimization proposal", "rollbackRef", "applied=false"]),
      sideEffects: {
        launchesAgents: false,
        writesFiles: false,
        schedulesDurableTasks: false,
        modelTurns: false,
        network: false
      }
    });

    const societySchedulePlan = required<{
      protocol: string;
      status: string;
      readOnly: boolean;
      executed: boolean;
      planBuilt: boolean;
      chatCommand: string;
      cliCommand: string;
      requiredInputs: string[];
      dueRun: { executed: boolean; chatV1: string };
      sideEffects: { schedulesDurableTasks: boolean; writesFiles: boolean; launchesAgents: boolean; modelTurns: boolean; network: boolean };
    }>("societySchedulePlan");
    expect(societySchedulePlan).toMatchObject({
      protocol: "omega-chat-society-schedule-plan/v0",
      status: "guidance",
      readOnly: true,
      executed: false,
      planBuilt: false,
      chatCommand: "/society schedule-plan --json",
      cliCommand: "omega durable-task schedule-plan --schedule-id <id> --task-id <id> [--cadence manual|interval|hourly|daily|weekly|release] --json",
      requiredInputs: ["--schedule-id <id>", "--task-id <id>"],
      dueRun: { executed: false, chatV1: "not-run" },
      sideEffects: {
        schedulesDurableTasks: false,
        writesFiles: false,
        launchesAgents: false,
        modelTurns: false,
        network: false
      }
    });

    const serialized = JSON.stringify(records);
    expect(serialized).not.toContain("bridge-secret");
    expect(serialized).not.toContain("other-project");
    expect(fetchCalls).toBe(0);
    expect(provider.userInputs).toEqual([]);
    expect(provider.lastUserInput).toBe("");
  });

  it("/config, /settings, /debug-config, and /permissions reject unexpected JSON args without model turns", async () => {
    const provider = new InputCapturingProvider();
    const out = capture();
    const invalidLines = [
      "/config now --json",
      "/settings now --json",
      "/debug-config now --json",
      "/permissions now --json"
    ];
    await chatCommand(["--model", "fixture-capture", "--session", "x-config-invalid-json"], {
      stdout: out.stdout,
      isTty: false,
      provider,
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      stdin: scriptedLines([...invalidLines, "/exit"])
    });

    const text = out.text();
    expect(text).not.toContain("\"config\":");
    expect(text).not.toContain("\"permissions\":");
    const errors = text
      .split("\n")
      .filter((line) => line.startsWith("{\"commandError\":"))
      .map((line) => JSON.parse(line) as {
        commandError: {
          protocol: string;
          input: string;
          token: string;
          reason: string;
          args: string;
          valid: string[];
          examples: string[];
        };
      });
    expect(errors).toHaveLength(invalidLines.length);
    expect(errors.map((entry) => entry.commandError)).toEqual(invalidLines.map((line) => {
      const token = line.split(/\s+/, 1)[0]!;
      return expect.objectContaining({
        protocol: "omega-chat-command-error/v0",
        input: line,
        token,
        reason: "unexpected-arguments",
        args: "now --json",
        valid: token === "/permissions"
          ? ["--json", "status --json", "queue --json", "grants --json"]
          : token === "/config" || token === "/settings"
            ? ["--json", "--help", "key=value"]
            : ["--json"],
        examples: token === "/permissions"
          ? ["/permissions --json", "/permissions status --json", "/permissions queue --json", "/permissions grants --json"]
          : token === "/config" || token === "/settings"
            ? [`${token} --json`, `${token} --help`, `${token} theme=plain statusline=false --json`]
            : [`${token} --json`]
      });
    }));
    expect(provider.userInputs).toEqual([]);
    expect(provider.lastUserInput).toBe("");
  });

  it("/config --help and key=value settings update operator state without model turns", async () => {
    const provider = new InputCapturingProvider();
    const out = capture();
    await chatCommand(["--model", "fixture-capture", "--session", "x-config-set"], {
      stdout: out.stdout,
      isTty: false,
      provider,
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      stdin: scriptedLines([
        "/config --help --json",
        "/config theme=plain statusline=false thinking=false title=Focus --json",
        "/settings verbose=true raw=true effort=high --json",
        "/config --json",
        "/exit"
      ])
    });
    const records = out.text()
      .split("\n")
      .filter((line) => line.startsWith("{"))
      .map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(records[0]).toEqual({
      configHelp: expect.objectContaining({
        protocol: "omega-chat-config-help/v0",
        settable: expect.arrayContaining(["theme", "statusline", "thinking", "effort"]),
        safety: expect.objectContaining({ modelTurn: false, commandExecution: false })
      })
    });
    expect(records[1]).toEqual({
      configSet: expect.objectContaining({
        protocol: "omega-chat-config-set/v0",
        applied: expect.objectContaining({
          theme: "plain",
          statusline: false,
          thinking: false,
          effort: "low"
        }),
        safety: expect.objectContaining({ modelTurn: false })
      })
    });
    expect(records[2]).toEqual({
      configSet: expect.objectContaining({
        protocol: "omega-chat-config-set/v0",
        invokedAs: "/settings",
        applied: expect.objectContaining({
          verboseMode: true,
          rawMode: true,
          effort: "high",
          fastMode: false
        })
      })
    });
    expect(records[3]).toEqual({
      config: expect.objectContaining({
        effective: expect.objectContaining({
          operator: expect.objectContaining({
            theme: "plain",
            statusline: false,
            // OT-FIX-TUI-2: line mode refuses keymap= and vim= (no vim editing), so the keymap stays default.
            keymap: "default",
            vimMode: false,
            rawMode: true,
            verboseMode: true,
            effort: "high",
            title: "Focus"
          })
        })
      })
    });
    expect(provider.userInputs).toEqual([]);
    expect(provider.lastUserInput).toBe("");
  });

  it("/setup check --json emits a deterministic readiness receipt without becoming a model turn", async () => {
    writeFileSync(path.join(workspace, "package.json"), JSON.stringify({
      scripts: {
        test: "vitest run",
        lint: "eslint ."
      }
    }), "utf8");
    const provider = new InputCapturingProvider();
    const out = capture();
    await chatCommand(["--model", "fixture-capture", "--session", "x-setup-check"], {
      stdout: out.stdout,
      isTty: false,
      provider,
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      stdin: scriptedLines(["/setup check --json", "/exit"])
    });
    const setupLine = out.text().split("\n").find((line) => line.includes("\"setupCheck\""));
    expect(setupLine, "a setup-check JSON line was emitted").toBeDefined();
    const parsed = JSON.parse(setupLine!) as {
      setupCheck: {
        protocol: string;
        ok: boolean;
        status: string;
        configPath: string;
        checks: Array<{ name: string; level: string; ok: boolean; detail: string; next?: string }>;
        next: string;
      };
    };
    expect(parsed.setupCheck.protocol).toBe("omega-chat-setup-check/v0");
    expect(parsed.setupCheck.ok).toBe(true);
    expect(parsed.setupCheck.status).toBe("needs-attention");
    expect(parsed.setupCheck.configPath).toBe(path.join(workspace, ".omega", "chat.config.json"));
    expect(parsed.setupCheck.checks).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: "workspace", level: "required", ok: true }),
      expect.objectContaining({ name: "permissions", level: "required", ok: true }),
      expect.objectContaining({ name: "provider", level: "recommended", ok: true, detail: "echo / fixture-capture; local no-secret provider ready" }),
      expect.objectContaining({ name: "projectConfig", level: "recommended", ok: false, next: "/setup bootstrap --write --yes --json" }),
      expect.objectContaining({ name: "commands", level: "recommended", ok: true, detail: "test=npm test · lint=npm run lint" })
    ]));
    expect(parsed.setupCheck.next).toBe("/setup bootstrap --write --yes --json");
    expect(provider.lastUserInput).toBe("");
  });

  it("/setup progress --json reports setup gates left without becoming a model turn", async () => {
    const provider = new InputCapturingProvider();
    const out = capture();
    await chatCommand(["--model", "fixture-capture", "--session", "x-setup-progress"], {
      stdout: out.stdout,
      isTty: false,
      provider,
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      stdin: scriptedLines(["/setup progress --json", "/exit"])
    });

    const progressLine = out.text().split("\n").find((line) => line.includes("\"setupProgress\""));
    expect(progressLine, "a /setup progress JSON line was emitted").toBeDefined();
    const parsed = JSON.parse(progressLine!) as {
      setupProgress: {
        protocol: string;
        ok: boolean;
        modelTurn: boolean;
        safety: { writes: boolean; startsServer: boolean; readsSecrets: boolean; liveNetwork: boolean; modelTurn: boolean };
        required: { done: number; total: number; remaining: number; percent: number };
        blockers: string[];
        stages: Array<{ id: string; required: boolean; status: string; command: string }>;
        actionPlan: {
          status: string;
          answerFile: string;
          nextCommand: string;
          commands: Array<{ id: string; command: string; effect: string; writes: boolean; requiresConfirmation: boolean }>;
        };
        commandSequence: string[];
        next: string[];
      };
    };
    expect(parsed.setupProgress.protocol).toBe("omega-chat-setup-progress/v0");
    expect(parsed.setupProgress.ok).toBe(false);
    expect(parsed.setupProgress.modelTurn).toBe(false);
    expect(parsed.setupProgress.safety).toEqual({
      writes: false,
      startsServer: false,
      readsSecrets: false,
      liveNetwork: false,
      modelTurn: false
    });
    expect(parsed.setupProgress.required).toEqual({
      done: 1,
      total: 4,
      remaining: 3,
      percent: 25
    });
    expect(parsed.setupProgress.blockers).toEqual(["project-config", "verification", "smoke"]);
    expect(parsed.setupProgress.stages).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: "project-config", required: true, status: "needs-action", command: "/setup bootstrap --write --yes --json" }),
      expect.objectContaining({ id: "provider", required: true, status: "done", command: "/models --json" }),
      expect.objectContaining({ id: "verification", required: true, status: "needs-action", command: "/setup verify --json" }),
      expect.objectContaining({ id: "smoke", required: true, status: "needs-action", command: "/setup smoke --json" })
    ]));
    expect(parsed.setupProgress.actionPlan).toMatchObject({
      status: "needs-action",
      answerFile: ".omega/setup.answers.json",
      nextCommand: "/setup bootstrap --write --yes --json",
      commands: expect.arrayContaining([
        expect.objectContaining({
          id: "setup:write-bootstrap",
          command: "/setup bootstrap --write --yes --json",
          effect: "prepare",
          writes: true,
          requiresConfirmation: true
        }),
        expect.objectContaining({
          id: "setup:inspect-bootstrap",
          command: "/setup bootstrap --json",
          effect: "inspect",
          writes: false,
          requiresConfirmation: false
        }),
        expect.objectContaining({
          id: "setup:inspect-bootstrap",
          command: "/setup bootstrap --json",
          effect: "inspect",
          writes: false,
          requiresConfirmation: false
        }),
        expect.objectContaining({
          id: "setup:dry-run-answer-file",
          command: "/setup plan --answers .omega/setup.answers.json --json",
          effect: "dry-run",
          writes: false,
          requiresConfirmation: false
        }),
        expect.objectContaining({
          id: "setup:apply-answer-file",
          command: "/setup apply --answers .omega/setup.answers.json --yes --json",
          effect: "apply",
          writes: true,
          requiresConfirmation: true
        })
      ])
    });
    expect(parsed.setupProgress.commandSequence).toEqual(expect.arrayContaining(["/setup next --json", "/readiness --json", "/acceptance --json"]));
    expect(parsed.setupProgress.next).toEqual(expect.arrayContaining(["/setup bootstrap --json", "/setup wizard"]));
    expect(parsed.setupProgress.next).not.toContain("omega setup");
    expect(provider.lastUserInput).toBe("");
  });

  it("/onboarding and /onboard expose setup flow receipts without becoming model turns", async () => {
    const provider = new InputCapturingProvider();
    const out = capture();
    await chatCommand(["--model", "fixture-capture", "--session", "x-setup-onboarding-alias"], {
      stdout: out.stdout,
      isTty: false,
      provider,
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      stdin: scriptedLines([
        "/help /onboarding",
        "/commands /onboard --json",
        "/onboarding --json",
        "/onboard --json",
        "/onboarding progress --json",
        "/onboard questions --json",
        "/exit"
      ])
    });

    const text = out.text();
    expect(text).toContain("/setup — first-run setup");
    expect(text).toContain("also   /onboarding, /onboard");
    expect(text).toContain("/setup [status|next|bootstrap|check|questions|plan|apply|progress|smoke|verify] [--json] | /setup wizard");
    expect(text).toContain("/onboarding [next|bootstrap|check|questions|plan|apply|progress|smoke|verify] [--json] | /onboarding wizard");
    expect(text).toContain("/onboard [next|bootstrap|check|questions|plan|apply|progress|smoke|verify] [--json] | /onboard wizard");
    const commandsLine = text.split("\n").find((line) => line.startsWith("{\"commands\":") && line.includes("\"query\":\"/onboard\""));
    expect(commandsLine, "a /commands JSON line matching the /onboard alias was emitted").toBeDefined();
    const commandsParsed = JSON.parse(commandsLine!) as {
      commands: { rows: Array<{ name: string; aliases: string[]; category: string; turnEffect: string }> };
    };
    expect(commandsParsed.commands.rows).toEqual([
      expect.objectContaining({
        name: "/setup",
        aliases: ["/onboarding", "/onboard"],
        category: "setup",
        turnEffect: "command-only"
      })
    ]);
    const setupNextLines = text.split("\n").filter((line) => line.startsWith("{\"setupNext\":"));
    expect(setupNextLines).toHaveLength(2);
    for (const line of setupNextLines) {
      const parsed = JSON.parse(line) as {
        setupNext: {
          protocol: string;
          command: string;
          aliases: string[];
          safety: { writes: boolean; readsSecrets: boolean; liveNetwork: boolean; modelTurn: boolean };
          next: string;
        };
      };
      expect(parsed.setupNext.protocol).toBe("omega-chat-setup-next/v0");
      expect(parsed.setupNext.command).toBe("/setup next --json");
      expect(parsed.setupNext.aliases).toEqual(["/onboarding --json", "/onboard --json"]);
      expect(parsed.setupNext.next).toBe("/setup bootstrap --write --yes --json");
      expect(parsed.setupNext.safety).toEqual(expect.objectContaining({
        writes: false,
        readsSecrets: false,
        liveNetwork: false,
        modelTurn: false
      }));
    }
    const progressLine = text.split("\n").find((line) => line.startsWith("{\"setupProgress\":"));
    expect(progressLine, "a /onboarding progress JSON line was emitted").toBeDefined();
    const progressParsed = JSON.parse(progressLine!) as {
      setupProgress: {
        protocol: string;
        safety: { writes: boolean; readsSecrets: boolean; liveNetwork: boolean; modelTurn: boolean };
      };
    };
    expect(progressParsed.setupProgress.protocol).toBe("omega-chat-setup-progress/v0");
    expect(progressParsed.setupProgress.safety).toEqual(expect.objectContaining({
      writes: false,
      readsSecrets: false,
      liveNetwork: false,
      modelTurn: false
    }));
    const questionsLine = text.split("\n").find((line) => line.startsWith("{\"setupQuestions\":"));
    expect(questionsLine, "an /onboard questions JSON line was emitted").toBeDefined();
    const questionsParsed = JSON.parse(questionsLine!) as {
      setupQuestions: {
        protocol: string;
        safety: { writes: boolean; readsSecrets: boolean; liveNetwork: boolean; modelTurn: boolean };
      };
    };
    expect(questionsParsed.setupQuestions.protocol).toBe("omega-chat-setup-questions/v0");
    expect(questionsParsed.setupQuestions.safety).toEqual(expect.objectContaining({
      writes: false,
      readsSecrets: false,
      liveNetwork: false,
      modelTurn: false
    }));
    expect(provider.lastUserInput).toBe("");
  });

  it("/setup plan --json emits a deterministic config diff without writing project config", async () => {
    writeFileSync(
      path.join(workspace, "package.json"),
      JSON.stringify({ scripts: { build: "tsc -b", test: "vitest run", lint: "eslint ." } }),
      "utf8"
    );
    const provider = new InputCapturingProvider();
    const out = capture();
    await chatCommand(["--model", "fixture-capture", "--session", "x-setup-plan"], {
      stdout: out.stdout,
      isTty: false,
      provider,
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      stdin: scriptedLines(["/setup plan --json", "/exit"])
    });
    const setupPlanLine = out.text().split("\n").find((line) => line.includes("\"setupPlan\""));
    expect(setupPlanLine, "a /setup plan JSON line was emitted").toBeDefined();
    const parsed = JSON.parse(setupPlanLine!) as {
      setupPlan: {
        protocol: string;
        writes: boolean;
        file: string;
        proposedConfig: {
          backend: string;
          model: string;
          setup?: {
            completedAt?: string;
            commands?: { build?: string; test?: string; lint?: string };
            verification?: string[];
          };
        };
        diff: Array<{ path: string; action: string; proposed?: unknown }>;
        checks: Array<{ name: string; ok: boolean; detail: string }>;
        next: string;
      };
    };
    expect(parsed.setupPlan.protocol).toBe("omega-chat-setup-plan/v0");
    expect(parsed.setupPlan.writes).toBe(false);
    expect(parsed.setupPlan.file).toBe(path.join(workspace, ".omega", "chat.config.json"));
    expect(parsed.setupPlan.proposedConfig).toMatchObject({
      backend: "echo",
      model: "fixture-capture",
      setup: {
        completedAt: "on-write",
        commands: {
          build: "npm run build",
          test: "npm test",
          lint: "npm run lint"
        },
        verification: ["config-parse", "chat-config-load", "sandbox-policy-present"]
      }
    });
    expect(parsed.setupPlan.diff).toEqual(expect.arrayContaining([
      expect.objectContaining({ path: "backend", action: "add", proposed: "echo" }),
      expect.objectContaining({ path: "setup.commands.build", action: "add", proposed: "npm run build" }),
      expect.objectContaining({ path: "setup.completedAt", action: "add", proposed: "on-write" })
    ]));
    expect(parsed.setupPlan.checks).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: "configWrite", ok: true, detail: "preview only; no file written" }),
      expect.objectContaining({ name: "secrets", ok: true, detail: "no secret values read or stored" }),
      expect.objectContaining({ name: "commands", ok: true, detail: "3 command(s) proposed" })
    ]));
    expect(parsed.setupPlan.next).toBe("/setup wizard");
    expect(existsSync(path.join(workspace, ".omega", "chat.config.json"))).toBe(false);
    expect(provider.lastUserInput).toBe("");
  });

  it("/setup answers-template --json emits the deterministic headless answer schema without becoming a model turn", async () => {
    const provider = new InputCapturingProvider();
    const out = capture();
    await chatCommand(["--model", "fixture-capture", "--session", "x-setup-answers-template"], {
      stdout: out.stdout,
      isTty: false,
      provider,
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      stdin: scriptedLines(["/setup answers-template --json", "/exit"])
    });

    const setupLine = out.text().split("\n").find((line) => line.includes("\"setupQuestions\""));
    expect(setupLine, "a /setup answers-template JSON line was emitted").toBeDefined();
    const parsed = JSON.parse(setupLine!) as {
      setupQuestions: {
        protocol: string;
        answersShape: string;
        headlessCommand: string;
        answersTemplate: {
          backend?: string;
          model?: string;
          setup?: {
            completedAt?: string;
            projectId?: string;
            realtimePolicy?: string;
            notificationPolicy?: string;
            smokePreference?: string;
          };
        };
        questions: Array<{ key: string; type: string; configPath?: string; defaultValue: unknown; choices?: string[] }>;
        next: string;
      };
    };
    expect(parsed.setupQuestions.protocol).toBe("omega-chat-setup-questions/v0");
    expect(parsed.setupQuestions.answersShape).toBe("chat-config");
    expect(parsed.setupQuestions.headlessCommand).toBe("/setup plan --answers <json-or-file> --json");
    expect(parsed.setupQuestions.answersTemplate).toMatchObject({
      backend: "echo",
      model: "fixture-capture",
      setup: {
        projectId: path.basename(workspace),
        realtimePolicy: "terminal-streaming-passive",
        notificationPolicy: "permissions-watch-on-demand",
        smokePreference: "local-no-secret"
      }
    });
    expect(parsed.setupQuestions.answersTemplate.setup?.completedAt).toBeUndefined();
    expect(parsed.setupQuestions.questions).toEqual(expect.arrayContaining([
      expect.objectContaining({ key: "backend", type: "string", configPath: "backend", choices: expect.arrayContaining(["echo", "gateway", "anthropic", "openai", "google", "openrouter"]) }),
      expect.objectContaining({ key: "smokePreference", type: "string", configPath: "setup.smokePreference", choices: ["local-no-secret", "live-explicit", "skip"] }),
      expect.objectContaining({ key: "sandboxRoots", type: "string-list", configPath: "setup.sandboxRoots" }),
      expect.objectContaining({ key: "writeConfig", type: "control", defaultValue: "no" })
    ]));
    expect(parsed.setupQuestions.next).toBe("/setup plan --answers <json-or-file> --json");
    expect(provider.lastUserInput).toBe("");
  });

  it("/setup bootstrap --json emits answer-file commands without writing config or calling the model", async () => {
    const provider = new InputCapturingProvider();
    const out = capture();
    await chatCommand(["--model", "fixture-capture", "--session", "x-setup-bootstrap"], {
      stdout: out.stdout,
      isTty: false,
      provider,
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      stdin: scriptedLines(["/setup bootstrap --json", "/exit"])
    });

    const setupLine = out.text().split("\n").find((line) => line.includes("\"setupBootstrap\""));
    expect(setupLine, "a /setup bootstrap JSON line was emitted").toBeDefined();
    const parsed = JSON.parse(setupLine!) as {
      setupBootstrap: {
        protocol: string;
        answerFile: {
          path: string;
          absolutePath: string;
          template: { backend?: string; model?: string; setup?: { projectId?: string; smokePreference?: string } };
        };
        commands: { inspect: string; dryRun: string; apply: string; verify: string[]; sequence: string[] };
        safety: { writes: boolean; startsServer: boolean; readsSecrets: boolean; liveNetwork: boolean; modelTurn: boolean };
        next: string;
      };
    };
    expect(parsed.setupBootstrap.protocol).toBe("omega-chat-setup-bootstrap/v0");
    expect(parsed.setupBootstrap.answerFile.path).toBe(".omega/setup.answers.json");
    expect(parsed.setupBootstrap.answerFile.absolutePath).toBe(path.join(workspace, ".omega", "setup.answers.json"));
    expect(parsed.setupBootstrap.answerFile.template).toMatchObject({
      backend: "echo",
      model: "fixture-capture",
      setup: {
        projectId: path.basename(workspace),
        smokePreference: "local-no-secret"
      }
    });
    expect(parsed.setupBootstrap.commands).toMatchObject({
      inspect: "/setup questions --json",
      dryRun: "/setup plan --answers .omega/setup.answers.json --json",
      apply: "/setup apply --answers .omega/setup.answers.json --yes --json",
      verify: ["/setup progress --json", "/setup verify --json", "/setup smoke --json"]
    });
    expect(parsed.setupBootstrap.commands.sequence).toEqual(expect.arrayContaining([
      "/setup questions --json",
      "/setup plan --answers .omega/setup.answers.json --json",
      "/setup apply --answers .omega/setup.answers.json --yes --json",
      "/readiness --json"
    ]));
    expect(parsed.setupBootstrap.safety).toEqual(expect.objectContaining({
      writes: false,
      writeRequested: false,
      writeRequiresConfirmation: true,
      writesAnswerFile: false,
      writesProjectConfig: false,
      targetWorkspaceLocal: true,
      confirmed: false,
      startsServer: false,
      readsSecrets: false,
      secretValues: false,
      liveNetwork: false,
      modelTurn: false
    }));
    expect(parsed.setupBootstrap.next).toBe("/setup plan --answers .omega/setup.answers.json --json");
    expect(existsSync(path.join(workspace, ".omega", "chat.config.json"))).toBe(false);
    expect(provider.lastUserInput).toBe("");
  });

  it("/setup rejects malformed onboarding commands with typed errors before setup work or model turns", async () => {
    const provider = new InputCapturingProvider();
    const out = capture();
    await chatCommand(["--model", "fixture-capture", "--session", "x-setup-invalid-args"], {
      stdout: out.stdout,
      isTty: false,
      provider,
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      stdin: scriptedLines([
        "/setup nope --json",
        "/onboarding nope --json",
        "/setup wizard --json",
        "/setup next later --json",
        "/setup verify --live --json",
        "/exit"
      ])
    });

    const text = out.text();
    expect(text).not.toContain("\"setupNext\"");
    expect(text).not.toContain("\"setupVerify\"");
    expect(text).not.toContain("\"setupWizard\"");
    const errors = text
      .split("\n")
      .filter((line) => line.startsWith("{\"commandError\":"))
      .map((line) => JSON.parse(line) as { commandError: Record<string, unknown> });
    expect(errors.map((entry) => entry.commandError)).toEqual([
      expect.objectContaining({
        protocol: "omega-chat-command-error/v0",
        input: "/setup nope --json",
        token: "/setup",
        reason: "unknown-mode",
        args: "nope --json"
      }),
      expect.objectContaining({
        protocol: "omega-chat-command-error/v0",
        input: "/onboarding nope --json",
        token: "/onboarding",
        reason: "unknown-mode",
        args: "nope --json"
      }),
      expect.objectContaining({
        protocol: "omega-chat-command-error/v0",
        input: "/setup wizard --json",
        token: "/setup",
        reason: "unsupported-json-mode",
        args: "wizard --json"
      }),
      expect.objectContaining({
        protocol: "omega-chat-command-error/v0",
        input: "/setup next later --json",
        token: "/setup",
        reason: "invalid-arguments",
        args: "next later --json"
      }),
      expect.objectContaining({
        protocol: "omega-chat-command-error/v0",
        input: "/setup verify --live --json",
        token: "/setup",
        reason: "invalid-arguments",
        args: "verify --live --json"
      })
    ]);
    expect(provider.lastUserInput).toBe("");
  });

  it("/setup verify --json proves sandbox anti-leak and redacts secret-like config values", async () => {
    mkdirSync(path.join(workspace, ".omega"), { recursive: true });
    mkdirSync(path.join(workspace, "home"), { recursive: true });
    writeFileSync(path.join(workspace, ".env"), "PRIVATE_TOKEN=do-not-print\n", "utf8");
    // Project config keeps its non-MCP fields (so configParse still reads "project config parses"),
    // but MCP servers are trusted only from user scope (S0 safety floor) — the secret-bearing server
    // therefore lives in the user config and is still scanned via the merged config it feeds.
    writeFileSync(
      path.join(workspace, ".omega", "chat.config.json"),
      JSON.stringify({
        backend: "echo",
        setup: {
          completedAt: "2026-06-18T00:00:00.000Z",
          commands: { test: "npm test" }
        }
      }),
      "utf8"
    );
    writeFileSync(
      path.join(workspace, "home", "config.json"),
      JSON.stringify({
        mcpServers: [
          {
            name: "demo",
            command: "irrelevant-in-test",
            env: { API_KEY: "actual-secret-value" },
            authTokenEnv: "SAFE_TOKEN_ENV",
            trusted: true
          }
        ]
      }),
      "utf8"
    );
    const provider = new InputCapturingProvider();
    const out = capture();
    recordDirectoryTrustDecision({ workspaceRoot: workspace, decision: "trusted", sessionId: "fixture-trusted", env: { OMEGA_HOME: path.join(workspace, "home") } }); // an untrusted project's setup block is not used
    await chatCommand(["--model", "fixture-capture", "--session", "x-setup-verify"], {
      stdout: out.stdout,
      isTty: false,
      provider,
      workspace,
      env: { OMEGA_HOME: path.join(workspace, "home") } as NodeJS.ProcessEnv,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      mcpClientFactory: () => ({
        async listTools() {
          return [{ name: "echo", description: "echo back", inputSchema: { type: "object" as const } }];
        },
        async callTool(_name: string, args: Record<string, unknown>) {
          return { content: [JSON.stringify(args)] };
        }
      }),
      stdin: scriptedLines(["/setup verify --json", "/exit"])
    });
    const output = out.text();
    expect(output).not.toContain("actual-secret-value");
    expect(output).not.toContain("do-not-print");
    const verifyLine = output.split("\n").find((line) => line.includes("\"setupVerify\""));
    expect(verifyLine, "a /setup verify JSON line was emitted").toBeDefined();
    const parsed = JSON.parse(verifyLine!) as {
      setupVerify: {
        protocol: string;
        ok: boolean;
        status: string;
        checks: Array<{ name: string; level: string; ok: boolean; detail: string; paths?: string[]; next?: string }>;
        next: string;
      };
    };
    expect(parsed.setupVerify.protocol).toBe("omega-chat-setup-verify/v0");
    expect(parsed.setupVerify.ok).toBe(false);
    expect(parsed.setupVerify.status).toBe("blocked");
    expect(parsed.setupVerify.next).toBe("/setup plan --answers .omega/setup.answers.json --json");
    expect(parsed.setupVerify.checks).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: "configParse", level: "required", ok: true, detail: "project config parses" }),
      expect.objectContaining({
        name: "secretValues",
        level: "required",
        ok: false,
        paths: ["config.mcpServers[0].env.API_KEY"],
        next: "replace secret values with env-var references before sharing config"
      }),
      expect.objectContaining({
        name: "antiLeakSandbox",
        level: "required",
        ok: true,
        detail: ".env read denied by sandbox anti-leak policy"
      }),
      expect.objectContaining({ name: "mcpHealth", level: "recommended", ok: true, detail: "1 bridged tool(s), 0 warning(s)" }),
      expect.objectContaining({ name: "commands", level: "recommended", ok: true, detail: "npm test" })
    ]));
    expect(provider.lastUserInput).toBe("");
  });

  it("/setup smoke --json emits no-secret credential and MCP posture receipt", async () => {
    mkdirSync(path.join(workspace, ".omega"), { recursive: true });
    mkdirSync(path.join(workspace, "home"), { recursive: true });
    writeFileSync(path.join(workspace, ".env"), "PRIVATE_TOKEN=do-not-print\n", "utf8");
    // Project config keeps its non-MCP fields; MCP servers are trusted only from user scope (S0
    // safety floor), so the secret-bearing server lives in the user config feeding the merged config.
    writeFileSync(
      path.join(workspace, ".omega", "chat.config.json"),
      JSON.stringify({
        setup: {
          completedAt: "2026-06-18T00:00:00.000Z",
          commands: { test: "npm test", lint: "npm run lint" }
        }
      }),
      "utf8"
    );
    writeFileSync(
      path.join(workspace, "home", "config.json"),
      JSON.stringify({
        mcpServers: [
          {
            name: "demo",
            command: "irrelevant-in-test",
            env: { API_KEY: "actual-secret-value" },
            trusted: true
          }
        ]
      }),
      "utf8"
    );
    const provider = new InputCapturingProvider();
    const out = capture();
    const apiKey = "sk-ant-api03-SMOKE-secret-value";
    recordDirectoryTrustDecision({ workspaceRoot: workspace, decision: "trusted", sessionId: "fixture-trusted", env: { OMEGA_HOME: path.join(workspace, "home") } }); // an untrusted project's setup block is not used
    await chatCommand(["--backend", "anthropic", "--model", "fixture-capture", "--session", "x-setup-smoke"], {
      stdout: out.stdout,
      isTty: false,
      provider,
      env: { ANTHROPIC_API_KEY: apiKey, OMEGA_HOME: path.join(workspace, "home") } as NodeJS.ProcessEnv,
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      mcpClientFactory: () => ({
        async listTools() {
          return [{ name: "echo", description: "echo back", inputSchema: { type: "object" as const } }];
        },
        async callTool(_name: string, args: Record<string, unknown>) {
          return { content: [JSON.stringify(args)] };
        }
      }),
      stdin: scriptedLines(["/setup smoke --json", "/exit"])
    });
    const output = out.text();
    expect(output).not.toContain(apiKey);
    expect(output).not.toContain("actual-secret-value");
    expect(output).not.toContain("do-not-print");
    const smokeLine = output.split("\n").find((line) => line.includes("\"setupSmoke\""));
    expect(smokeLine, "a /setup smoke JSON line was emitted").toBeDefined();
    const parsed = JSON.parse(smokeLine!) as {
      setupSmoke: {
        protocol: string;
        ok: boolean;
        status: string;
        checks: Array<{ name: string; level: string; ok: boolean; detail: string; next?: string }>;
      };
    };
    expect(parsed.setupSmoke.protocol).toBe("omega-chat-setup-smoke/v0");
    expect(parsed.setupSmoke.ok).toBe(true);
    expect(parsed.setupSmoke.status).toBe("ready");
    expect(parsed.setupSmoke.checks).toEqual(expect.arrayContaining([
      expect.objectContaining({
        name: "credentials",
        level: "required",
        ok: true,
        detail: "ANTHROPIC_API_KEY present (value redacted)"
      }),
      expect.objectContaining({ name: "mcpImport", level: "recommended", ok: true, detail: "1 imported tool(s), 0 warning(s)" }),
      expect.objectContaining({
        name: "antiLeakSandbox",
        level: "required",
        ok: true,
        detail: ".env read denied by sandbox anti-leak policy"
      }),
      expect.objectContaining({ name: "commands", level: "recommended", ok: true, detail: "npm test · npm run lint" })
    ]));
    expect(provider.lastUserInput).toBe("");
  });

  it("/setup smoke --json accepts stored Connect credential metadata without printing the credential", async () => {
    mkdirSync(path.join(workspace, ".omega"), { recursive: true });
    writeFileSync(
      path.join(workspace, ".omega", "chat.config.json"),
      JSON.stringify({
        setup: {
          completedAt: "2026-06-18T00:00:00.000Z",
          commands: { test: "npm test" }
        }
      }),
      "utf8"
    );
    const secret = "sk-ant-api03-STORED-smoke-secret";
    const credentialHome = mkdtempSync(path.join(tmpdir(), "omega-chat-stored-credential-"));
    try {
      const storeFile = path.join(credentialHome, "connect.json");
      writeFileSync(storeFile, JSON.stringify({
        version: 1,
        tosAcknowledged: false,
        credentials: {
          anthropic: {
            vendor: "anthropic",
            authMode: "apiKey",
            secret
          }
        }
      }), "utf8");
      chmodSync(storeFile, 0o600);
      const provider = new InputCapturingProvider();
      const out = capture();

      await chatCommand(["--backend", "anthropic", "--model", "fixture-capture", "--session", "x-setup-smoke-stored-credential"], {
        stdout: out.stdout,
        isTty: false,
        provider,
        env: { OMEGA_HOME: credentialHome } as NodeJS.ProcessEnv,
        workspace,
        memory: new InMemoryMemoryStore(),
        sessionStore: new InMemoryDurableRunStore(),
        stdin: scriptedLines(["/setup smoke --json", "/exit"])
      });

      const output = out.text();
      expect(output).not.toContain(secret);
      const smokeLine = output.split("\n").find((line) => line.includes("\"setupSmoke\""));
      expect(smokeLine, "a /setup smoke JSON line was emitted").toBeDefined();
      const parsed = JSON.parse(smokeLine!) as {
        setupSmoke: {
          ok: boolean;
          checks: Array<{ name: string; level: string; ok: boolean; detail: string; next?: string }>;
        };
      };
      expect(parsed.setupSmoke.ok).toBe(true);
      expect(parsed.setupSmoke.checks).toEqual(expect.arrayContaining([
        expect.objectContaining({
          name: "credentials",
          level: "required",
          ok: true,
          detail: "anthropic stored credential present (value redacted)"
        })
      ]));
      expect(provider.lastUserInput).toBe("");
    } finally {
      rmSync(credentialHome, { recursive: true, force: true });
    }
  });

  it("/setup smoke --live --json performs an explicit provider smoke without printing response text", async () => {
    mkdirSync(path.join(workspace, ".omega"), { recursive: true });
    writeFileSync(
      path.join(workspace, ".omega", "chat.config.json"),
      JSON.stringify({
        setup: {
          completedAt: "2026-06-18T00:00:00.000Z",
          commands: { test: "npm test" }
        }
      }),
      "utf8"
    );
    const provider = new MarkdownProvider("LIVE_PROVIDER_RESPONSE_DO_NOT_PRINT");
    const out = capture();
    await chatCommand(["--model", "fixture-capture", "--session", "x-setup-smoke-live"], {
      stdout: out.stdout,
      isTty: false,
      provider,
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      stdin: scriptedLines(["/setup smoke --live --json", "/exit"])
    });

    const output = out.text();
    const smokeLine = output.split("\n").find((line) => line.includes("\"setupSmoke\""));
    expect(smokeLine, "a /setup smoke JSON line was emitted").toBeDefined();
    const parsed = JSON.parse(smokeLine!) as {
      setupSmoke: {
        ok: boolean;
        checks: Array<{ name: string; level: string; ok: boolean; detail: string }>;
      };
    };
    const modelCheck = parsed.setupSmoke.checks.find((check) => check.name === "modelProvider");
    expect(modelCheck).toMatchObject({
      level: "required",
      ok: true
    });
    expect(modelCheck?.detail).toMatch(/fixture-md generate\(\) returned \d+ char/);
    expect(output).not.toContain("LIVE_PROVIDER_RESPONSE_DO_NOT_PRINT");
  });

  it("/setup wizard asks guided questions and writes non-secret project chat config", async () => {
    vi.stubEnv("OMEGA_MAINTAINER", "1"); // OT-FIX-TUI-1-c: this view names maintainer commands only for OMEGA_MAINTAINER=1 (maintainer-gate-named-views.test.ts covers it without).
    onTestFinished(() => { vi.unstubAllEnvs(); });
    const provider = new InputCapturingProvider();
    const out = capture();
    const input = manualChatInput();
    const chat = chatCommand(["--model", "fixture-capture", "--session", "x-setup-wizard"], {
      stdout: out.stdout,
      isTty: false,
      provider,
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      stdin: input.stdin
    });
    try {
      await answerSetupWizard(input, out.text);
      await input.submit("/exit");
    } finally {
      input.close();
      await chat;
    }
    const text = out.text();
    expect(text).toContain("omega chat setup wizard");
    expect(text).toContain("setup wizard: wrote project config");
    expect(text).toContain("receipt       omega-chat-setup-wizard-result/v0");
    expect(text).toContain("wizard safety wrote project config | no secret reads | no model turn | no live network");
    expect(text).toContain("restart      /exit | omega chat");
    expect(text).toContain("verify       /setup progress --json | /setup next --json | /setup check --json | /setup verify --json");
    expect(text).toContain("smoke        /setup smoke --json");
    expect(text).toContain("handoff      /copy-context --json | /handoff --json (manual-paste; live delivery hidden)");
    expect(text).toContain("accept       /readiness --json | /workflow m1 --json | /acceptance --json");
    expect(text).toContain("handoff      /copy-context --json | /handoff --json");
    expect(text).toContain("next         /exit then omega chat");
    expect(provider.lastUserInput).toBe("");
    const raw = JSON.parse(readFileSync(path.join(workspace, ".omega", "chat.config.json"), "utf8")) as {
      backend: string;
      model: string;
      maxRetries: number;
      plain: boolean;
      learning: boolean;
      preactionDeny: boolean;
      tokenBudget: number;
      costBudgetUsd: number;
      setup: {
        projectInstructions: string;
        commands: { build: string; test: string; lint: string };
        sandboxRoots: string[];
      };
    };
    expect(raw).toMatchObject({
      backend: "anthropic",
      model: "claude-opus-4-1",
      maxRetries: 3,
      plain: true,
      learning: false,
      preactionDeny: true,
      tokenBudget: 120000,
      costBudgetUsd: 9.5
    });
    expect(raw.setup.projectInstructions).toContain("focused tests");
    expect(raw.setup.commands).toMatchObject({ build: "pnpm build", test: "pnpm test", lint: "pnpm lint" });
    expect(raw.setup.sandboxRoots).toEqual([".", "docs"]);
  });

  it("/review injects a review prompt as the next governed model turn", async () => {
    const provider = new InputCapturingProvider();
    const out = capture();
    await chatCommand(["--model", "fixture-capture", "--session", "x-review"], {
      stdout: out.stdout,
      isTty: false,
      provider,
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      stdin: scriptedLines(["/review packages/cli/src/chat-command.ts", "/exit"])
    });
    expect(provider.lastUserInput).toContain("Review packages/cli/src/chat-command.ts.");
    expect(provider.lastUserInput).toContain("Return findings first");
    expect(provider.lastUserInput).toContain("do not modify files");
    expect(out.text()).toContain("/review packages/cli/src/chat-command.ts");
  });

  it("/copy copies the latest completed assistant reply and emits inline JSON", async () => {
    const provider = new InputCapturingProvider();
    const copied: string[] = [];
    const out = capture();
    await chatCommand(["--model", "fixture-capture", "--session", "x-copy"], {
      stdout: out.stdout,
      isTty: false,
      provider,
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      copyText: async (text) => {
        copied.push(text);
      },
      stdin: scriptedLines(["hello", "/copy", "/copy --json", "/copy now", "/copy now --json", "/exit"])
    });
    expect(copied).toEqual(["ok", "ok"]);
    const text = out.text();
    expect(text).toContain("Copied latest assistant reply");
    const copyLine = text.split("\n").find((line) => line.includes("\"protocol\":\"omega-chat-copy/v0\""));
    expect(copyLine, "a /copy JSON line was emitted").toBeDefined();
    const parsed = JSON.parse(copyLine!) as {
      copy: {
        protocol: string;
        command: string;
        ok: boolean;
        target: string;
        chars: number;
        copiedToClipboard: boolean;
        modelTurn: boolean;
      };
    };
    expect(parsed.copy).toMatchObject({
      protocol: "omega-chat-copy/v0",
      command: "/copy --json",
      ok: true,
      target: "assistant_reply",
      chars: 2,
      copiedToClipboard: true,
      modelTurn: false
    });
    expect(text).toContain("Command not run: /copy only accepts an optional positive response number, code [N], and --json.");
    expect(text).toContain("Extra arguments: now");
    const errorLine = text.split("\n").find((line) => line.startsWith("{\"commandError\":"));
    expect(errorLine, "a /copy invalid-args JSON line was emitted").toBeDefined();
    expect(JSON.parse(errorLine!) as unknown).toEqual({
      commandError: expect.objectContaining({
        protocol: "omega-chat-command-error/v0",
        input: "/copy now --json",
        token: "/copy",
        reason: "unexpected-arguments",
        args: "now --json",
        valid: ["[N]", "--json", "N --json", "code [N]"],
        examples: ["/copy", "/copy --json", "/copy 2", "/copy 2 --json", "/copy code", "/copy code 2"]
      })
    });
    expect(provider.lastUserInput).toBe("hello");
  });

  it("/copy N copies the Nth-latest assistant reply without becoming a model turn", async () => {
    const provider = new FixtureStreamingProvider();
    const copied: string[] = [];
    const out = capture();
    await chatCommand(["--model", "fixture", "--session", "x-copy-n"], {
      stdout: out.stdout,
      isTty: false,
      provider,
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      copyText: async (text) => {
        copied.push(text);
      },
      stdin: scriptedLines(["first", "second", "/copy 2 --json", "/copy --json", "/copy 3 --json", "/exit"])
    });
    const firstReply = 'reply to "first" (prior turns: 0)';
    const secondReply = 'reply to "second" (prior turns: 1)';
    expect(copied).toEqual([firstReply, secondReply]);
    const receipts = out.text()
      .split("\n")
      .filter((line) => line.startsWith("{\"copy\":"))
      .map((line) => JSON.parse(line) as {
        copy: {
          command: string;
          ok: boolean;
          status: string;
          chars?: number;
          ordinal?: number;
          copiedToClipboard: boolean;
          modelTurn: boolean;
        };
      });
    expect(receipts).toHaveLength(3);
    expect(receipts[0]?.copy).toMatchObject({
      command: "/copy 2 --json",
      ok: true,
      status: "copied",
      chars: firstReply.length,
      ordinal: 2,
      copiedToClipboard: true,
      modelTurn: false
    });
    expect(receipts[1]?.copy).toMatchObject({
      command: "/copy --json",
      ok: true,
      status: "copied",
      chars: secondReply.length,
      ordinal: 1,
      copiedToClipboard: true,
      modelTurn: false
    });
    expect(receipts[2]?.copy).toMatchObject({
      command: "/copy 3 --json",
      ok: false,
      status: "empty",
      ordinal: 3,
      copiedToClipboard: false,
      modelTurn: false
    });
    expect(provider.seenUserCounts).toEqual([1, 2]);
  });

  it("/new clears conversational history while preserving project memory", async () => {
    const provider = new FixtureStreamingProvider();
    const out = capture();
    await chatCommand(["--model", "fixture", "--session", "x-new"], {
      stdout: out.stdout,
      isTty: false,
      provider,
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      stdin: scriptedLines(["first", "/new", "second", "/exit"])
    });
    expect(provider.seenUserCounts).toEqual([1, 1]);
    expect(out.text()).toContain("New chat context started");
    expect(out.text()).toContain('reply to "second" (prior turns: 0)');
  });

  it("/clear clears conversational history while /cls remains screen-only", async () => {
    const provider = new FixtureStreamingProvider();
    const out = capture();
    await chatCommand(["--model", "fixture", "--session", "x-clear-context"], {
      stdout: out.stdout,
      isTty: false,
      provider,
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      stdin: scriptedLines(["first", "/clear", "second", "/exit"])
    });
    expect(provider.seenUserCounts).toEqual([1, 1]);
    expect(out.text()).toContain("Chat context cleared");
    expect(out.text()).toContain("/cls to clear only the screen");
    expect(out.text()).toContain('reply to "second" (prior turns: 0)');
  });

  it("/new accepts inline JSON and rejects arbitrary args without becoming a model turn", async () => {
    const provider = new InputCapturingProvider();
    const out = capture();
    await chatCommand(["--model", "fixture-capture", "--session", "x-new-json"], {
      stdout: out.stdout,
      isTty: false,
      provider,
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      stdin: scriptedLines([
        "/new --json",
        "/new now",
        "/reset now --json",
        "/exit"
      ])
    });

    const line = out.text().split("\n").find((item) => item.startsWith("{"));
    expect(line, "a /new JSON line was emitted").toBeDefined();
    expect(JSON.parse(line!)).toEqual({
      new: {
        protocol: "omega-chat-new/v0",
        historyCleared: true,
        memoryPreserved: true,
        transcriptReset: true,
        modelTurn: false,
        // OMEGA-QA-044 — which record the reset landed on. `reused` means it emptied a record that
        // already held no turns, so nothing could be lost; the fresh path names what it preserved.
        reset: { mode: "reused", sessionId: "x-new-json", preservedTranscript: false }
      }
    });
    expect(out.text()).toContain("Command not run: /new only accepts --json.");
    expect(out.text()).toContain("Extra arguments: now");
    const errorLine = out.text().split("\n").find((item) => item.startsWith("{\"commandError\":"));
    expect(errorLine, "a /reset invalid-args JSON line was emitted").toBeDefined();
    expect(JSON.parse(errorLine!) as unknown).toEqual({
      commandError: expect.objectContaining({
        protocol: "omega-chat-command-error/v0",
        input: "/reset now --json",
        token: "/reset",
        reason: "unexpected-arguments",
        args: "now --json",
        valid: ["--json"],
        examples: ["/new --json", "/reset --json"]
      })
    });
    expect(provider.lastUserInput).toBe("");
  });

  it("/diff shows recent applied agent edits and emits inline JSON without a model turn", async () => {
    vi.stubEnv("OMEGA_MAINTAINER", "1"); // OT-FIX-TUI-1-c: this view names maintainer commands only for OMEGA_MAINTAINER=1 (maintainer-gate-named-views.test.ts covers it without).
    onTestFinished(() => { vi.unstubAllEnvs(); });
    writeFileSync(path.join(workspace, "note.txt"), "before\n", "utf8");
    const provider = new ScriptedToolProvider(
      [{ id: "w1", name: "file_write", arguments: { path: "note.txt", content: "after\n" } as ToolCall["arguments"] }],
      "edited"
    );
    const out = capture();
    await chatCommand(["--model", "fixture-tools", "--session", "x-diff"], {
      stdout: out.stdout,
      isTty: false,
      provider,
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      stdin: scriptedLines(["edit it", "/diff", "/diff --json", "/diff now", "/diff now --json", "/exit"]),
      confirm: async (request) => request.factor === "file_edit"
    });
    const text = out.text();
    expect(text).toContain("recent agent edits");
    expect(text).toContain("┌ edit · note.txt");
    expect(text).toContain("- before");
    expect(text).toContain("+ after");
    expect(text).toContain("recent applied edit");
    expect(text).toContain("review loop:");
    expect(text).toContain("writes were apply/reject gated before landing");
    expect(text).toContain("recover  /undo --json -> /redo --json");
    expect(text).toContain("verify   /test [command] -> /release checklist --json");
    const diffLine = text.split("\n").find((line) => line.includes("\"protocol\":\"omega-chat-diff/v0\""));
    expect(diffLine, "a /diff JSON line was emitted").toBeDefined();
    const parsed = JSON.parse(diffLine!) as {
      protocol: string;
      count: number;
      diff: Array<{ path: string; isNew: boolean; removed: string[]; added: string[] }>;
      review: {
      protocol: string;
      status: string;
      writeGate: string;
      inspectCommand: string;
      recoverCommands: string[];
        verifyCommands: string[];
        handoffCommands: string[];
        safety: { modelTurn: boolean; runsShell: boolean; writes: boolean; readsFiles: boolean };
      };
      modelTurn: boolean;
      next: { undo: string; redo: string; context: string; test: string; release: string; handoff: string };
    };
    expect(parsed.protocol).toBe("omega-chat-diff/v0");
    expect(parsed.count).toBe(1);
    expect(parsed.diff).toEqual([
      { path: "note.txt", isNew: false, removed: ["before"], added: ["after"] }
    ]);
    expect(parsed.review).toEqual({
      protocol: "omega-chat-diff-review/v0",
      status: "reviewable",
      writeGate: "file writes are apply/reject reviewed before landing",
      inspectCommand: "/diff --json",
      recoverCommands: ["/undo --json", "/redo --json"],
      verifyCommands: ["/test [command]", "/release checklist --json"],
      handoffCommands: CHAT_MANUAL_HANDOFF_COMMANDS,
      safety: {
        modelTurn: false,
        runsShell: false,
        writes: false,
        readsFiles: false
      }
    });
    expect(parsed.modelTurn).toBe(false);
    expect(parsed.next).toEqual({
      undo: "/undo --json",
      redo: "/redo --json",
      context: "/context --json",
      test: "/test [command]",
      release: "/release checklist --json",
      handoff: "/handoff --json"
    });
    expect(text).toContain("Command not run: /diff only accepts --json.");
    expect(text).toContain("Extra arguments: now");
    const errorLine = text.split("\n").find((line) => line.startsWith("{\"commandError\":"));
    expect(errorLine, "a /diff invalid-args JSON line was emitted").toBeDefined();
    expect(JSON.parse(errorLine!) as unknown).toEqual({
      commandError: expect.objectContaining({
        protocol: "omega-chat-command-error/v0",
        input: "/diff now --json",
        token: "/diff",
        reason: "unexpected-arguments",
        args: "now --json",
        valid: ["--json"],
        examples: ["/diff --json"]
      })
    });
  });

  it("/agents, /skills, /doctor, /debug, and /usage expose operational status without a normal user turn", async () => {
    const provider = new InputCapturingProvider();
    const out = capture();
    mkdirSync(path.join(workspace, ".omega", "skills", "legacy"), { recursive: true });
    writeFileSync(path.join(workspace, ".omega", "skills", "signed.json"), JSON.stringify({
      protocol: "omega-skill-artifact/v0",
      skill: { name: "chat-loop-skill" },
      permissions: { allowedTools: ["file_read"] },
      provenance: { keyFingerprint: "key-chat", fingerprint: "sha256-chat" }
    }));
    writeFileSync(path.join(workspace, ".omega", "skills", "legacy", "SKILL.md"), "SECRET_CHAT_LOOP_SKILL_BODY");
    await chatCommand(["--model", "fixture-capture", "--session", "x-ops-status"], {
      stdout: out.stdout,
      isTty: false,
      provider,
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      stdin: scriptedLines(["/agents", "/skills", "/doctor", "/debug", "/usage", "/exit"])
    });
    const text = out.text();
    expect(text).toContain("agents:");
    expect(text).toContain("skills · capability growth"); // themed section rule (Phase 7 scale-out)
    expect(text).toContain("doctor: ok");
    expect(text).toContain("debug:");
    expect(text).toContain("usage:");
    expect(text).toContain("researcher");
    expect(text).toContain("tool_search");
    expect(text).toContain("file inventory");
    // A SKILL.md is guidance only: it is counted as a skill file, not as a blocked artifact, and its body is never shown.
    expect(text).toContain("1 verified, 0 blocked, 0 invalid, 1 skill file(s)");
    expect(text).toContain(".omega/skills/legacy/SKILL.md  skill file (guidance only; load state in the Skill files list)");
    expect(text).not.toContain("SECRET_CHAT_LOOP_SKILL_BODY");
    expect(provider.lastUserInput).toBe("");
  });

  it("/health, /doctor, /usage, /framework, and /debug reject unexpected human args without model turns", async () => {
    const provider = new InputCapturingProvider();
    const out = capture();
    await chatCommand(["--model", "fixture-capture", "--session", "x-health-invalid-human-args"], {
      stdout: out.stdout,
      isTty: false,
      provider,
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      stdin: scriptedLines(["/health now", "/doctor now", "/usage now", "/framework now", "/debug now", "/exit"])
    });

    const text = out.text();
    expect(text).not.toContain("omega-chat-health/v0");
    for (const command of ["/health", "/doctor", "/usage", "/framework", "/debug"]) {
      expect(text).toContain(`Command not run: ${command} accepts only --json.`);
      expect(text).toContain(`Try: ${command} --json`);
      expect(text).toContain(`Search: /help ${command.slice(1)}`);
    }
    expect(text.match(/Extra arguments: now/gu)).toHaveLength(5);
    expect(provider.userInputs).toEqual([]);
    expect(provider.lastUserInput).toBe("");
  });

  it("/health, /doctor, /usage, /framework, and /debug reject unexpected JSON args without model turns", async () => {
    const provider = new InputCapturingProvider();
    const out = capture();
    const invalidLines = [
      "/health extra --json",
      "/doctor extra --json",
      "/usage extra --json",
      "/framework extra --json",
      "/debug extra --json"
    ];
    await chatCommand(["--model", "fixture-capture", "--session", "x-health-invalid-args"], {
      stdout: out.stdout,
      isTty: false,
      provider,
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      stdin: scriptedLines([...invalidLines, "/exit"])
    });

    const text = out.text();
    expect(text).not.toContain("omega-chat-health/v0");
    const errors = text
      .split("\n")
      .filter((line) => line.startsWith("{\"commandError\":"))
      .map((line) => JSON.parse(line) as {
        commandError: { protocol: string; input: string; token: string; reason: string; args: string; valid: string[] };
      });
    expect(errors).toHaveLength(invalidLines.length);
    expect(errors.map((entry) => entry.commandError)).toEqual(invalidLines.map((line) => expect.objectContaining({
      protocol: "omega-chat-command-error/v0",
      input: line,
      token: line.split(/\s+/, 1)[0]!,
      reason: "unexpected-arguments",
      args: "extra --json",
      valid: ["--json"]
    })));
    expect(provider.userInputs).toEqual([]);
    expect(provider.lastUserInput).toBe("");
  });

  it("/health, /usage, /doctor, /debug, /framework, /realtime, and /why --json share one health receipt", async () => {
    const provider = new InputCapturingProvider();
    const out = capture();
    await chatCommand(["--model", "fixture-capture", "--session", "x-health-surfaces"], {
      stdout: out.stdout,
      isTty: false,
      provider,
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      stdin: scriptedLines([
        "health baseline turn",
        "/health --json",
        "/usage --json",
        "/doctor --json",
        "/debug --json",
        "/framework --json",
        "/realtime --json",
        "/why --json",
        "/exit"
      ])
    });
    const lines = out.text().split("\n").filter((line) => line.trim().startsWith("{"));
    const health = JSON.parse(lines.find((line) => line.startsWith("{\"health\"") && line.includes("omega-chat-health/v0"))!) as {
      health: { protocol: string; healthId: string; status: string; session: { id: string }; context: { turns: number; historyMessages: number }; tools: { total: number; mcp: number; mcpConfigured: number; mcpWarnings: number }; backgroundTasks: { total: number }; realtime: { liveProbeCommand: string } };
      sharedHealth: { protocol: string; sourceProtocol: string; healthId: string };
    };
    const usage = JSON.parse(lines.find((line) => line.includes("\"usage\"") && line.includes("omega-chat-health/v0"))!) as {
      usage: { health: typeof health.health; sharedHealth: typeof health.sharedHealth };
    };
    const doctor = JSON.parse(lines.find((line) => line.includes("\"doctor\"") && line.includes("omega-chat-health/v0"))!) as {
      doctor: { health: typeof usage.usage.health; sharedHealth: typeof health.sharedHealth };
    };
    const debug = JSON.parse(lines.find((line) => line.includes("\"debug\"") && line.includes("omega-chat-health/v0"))!) as {
      debug: { health: typeof usage.usage.health; sharedHealth: typeof health.sharedHealth };
    };
    const framework = JSON.parse(lines.find((line) => line.includes("\"framework\"") && line.includes("omega-chat-health/v0"))!) as {
      framework: { health: typeof usage.usage.health; sharedHealth: typeof health.sharedHealth };
    };
    const realtime = JSON.parse(lines.find((line) => line.includes("\"realtime\"") && line.includes("omega-chat-health/v0") && line.trim().startsWith("{\"realtime\""))!) as {
      realtime: { health: {
        protocol: string;
        healthId: string;
        status: string;
        session: { id: string; project: string };
        context: { turns: number; historyMessages: number };
        cost: { inputTokens: number; outputTokens: number; priced: boolean };
        tools: { total: number; mcp: number; mcpConfigured: number; mcpWarnings: number };
        backgroundTasks: { total: number; running: number; done: number; failed: number; stale: number };
        realtime: { liveProbeCommand: string; serverSource: string };
      }; sharedHealth: typeof health.sharedHealth };
    };
    const why = JSON.parse(lines.find((line) => line.includes("\"command\":\"why\"") && line.includes("omega-chat-health/v0"))!) as {
      health: typeof realtime.realtime.health;
      sharedHealth: typeof health.sharedHealth;
    };
    const fullHealths = [health.health, usage.usage.health, doctor.doctor.health, debug.debug.health, framework.framework.health];
    const healths = [...fullHealths, realtime.realtime.health, why.health];
    const sharedHealths = [
      health.sharedHealth,
      usage.usage.sharedHealth,
      doctor.doctor.sharedHealth,
      debug.debug.sharedHealth,
      framework.framework.sharedHealth,
      realtime.realtime.sharedHealth,
      why.sharedHealth
    ];
    expect(healths.every((health) => health.protocol === "omega-chat-health/v0")).toBe(true);
    expect(new Set(healths.map((health) => health.healthId)).size).toBe(1);
    expect(sharedHealths.every((ref) => ref.protocol === "omega-chat-health-ref/v0")).toBe(true);
    expect(sharedHealths.every((ref) => ref.sourceProtocol === "omega-chat-health/v0")).toBe(true);
    expect(new Set(sharedHealths.map((ref) => ref.healthId)).size).toBe(1);
    expect(sharedHealths[0]?.healthId).toBe(health.health.healthId);
    expect(new Set(fullHealths.map((health) => health.session.id))).toEqual(new Set(["x-health-surfaces"]));
    expect(new Set(fullHealths.map((health) => health.context.turns)).size).toBe(1);
    expect(new Set(fullHealths.map((health) => health.context.historyMessages)).size).toBe(1);
    expect(new Set(fullHealths.map((health) => health.backgroundTasks.total)).size).toBe(1);
    expect(new Set(fullHealths.map((health) => health.realtime.liveProbeCommand))).toEqual(new Set(["/realtime --live"]));
    expect(realtime.realtime.health.session.id).toBe("x-health-surfaces");
    expect(why.health.session.id).toBe("x-health-surfaces");
    expect(realtime.realtime.health.context).toEqual(usage.usage.health.context);
    expect(why.health.context).toEqual(usage.usage.health.context);
    expect(realtime.realtime.health.tools).toMatchObject({
      total: usage.usage.health.tools.total,
      mcp: usage.usage.health.tools.mcp,
      mcpConfigured: usage.usage.health.tools.mcpConfigured,
      mcpWarnings: usage.usage.health.tools.mcpWarnings
    });
    expect(why.health.backgroundTasks.total).toBe(usage.usage.health.backgroundTasks.total);
    expect(realtime.realtime.health.realtime.liveProbeCommand).toBe("/realtime --live");
    expect(why.health.realtime.liveProbeCommand).toBe("/realtime --live");
    expect(provider.lastUserInput).toBe("health baseline turn");
  });

  it("/branch injects a governed branch-management prompt", async () => {
    const provider = new InputCapturingProvider();
    const out = capture();
    await chatCommand(["--model", "fixture-capture", "--session", "x-branch"], {
      stdout: out.stdout,
      isTty: false,
      provider,
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      stdin: scriptedLines(["/branch feat/chat-parity", "/exit"])
    });
    expect(provider.lastUserInput).toContain("Create or switch to git branch 'feat/chat-parity'");
    expect(provider.lastUserInput).toContain("do not overwrite or discard user work");
    expect(out.text()).toContain("/branch feat/chat-parity");
  });

  it("/rewind removes recent conversation turns from carried context without reverting files", async () => {
    const provider = new FixtureStreamingProvider();
    const out = capture();
    await chatCommand(["--model", "fixture", "--session", "x-rewind"], {
      stdout: out.stdout,
      isTty: false,
      provider,
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      stdin: scriptedLines(["first", "second", "/rewind 1", "third", "/exit"])
    });
    expect(provider.seenUserCounts).toEqual([1, 2, 2]);
    expect(out.text()).toContain("Rewound 1 turn");
    expect(out.text()).toContain('reply to "third" (prior turns: 1)');
  });

  it("/rewind accepts inline JSON and rejects invalid args without becoming a model turn", async () => {
    const provider = new FixtureStreamingProvider();
    const out = capture();
    await chatCommand(["--model", "fixture", "--session", "x-rewind-json"], {
      stdout: out.stdout,
      isTty: false,
      provider,
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      stdin: scriptedLines(["first", "second", "/rewind --json", "/rewind nope", "third", "/exit"])
    });

    const line = out.text().split("\n").find((item) => item.startsWith("{\"rewind\""));
    expect(line, "a /rewind JSON line was emitted").toBeDefined();
    // /rewind now also reports the workflow cockpit it is discarding and confirms the receipt was
    // cleared (ST8): the prior "second" turn was a plain direct turn, so its embedded receipt is direct.
    expect(JSON.parse(line!)).toEqual({
      rewind: {
        protocol: "omega-chat-rewind/v0",
        removedTurns: 1,
        removedMessages: 2,
        remainingMessages: 2,
        modelTurn: false,
        workflowCleared: true,
        workflow: expect.objectContaining({
          summary: "task-tree: expected no; called no",
          last: expect.objectContaining({
            available: true,
            receipt: expect.objectContaining({
              routeMode: "auto",
              classifier: expect.objectContaining({ route: "direct" })
            })
          })
        })
      }
    });
    expect(out.text()).toContain("Command not run: /rewind expects at most one positive whole-number turn count and optional --conversation|--files|--both, --dry-run, --yes, --json.");
    expect(out.text()).toContain("Extra arguments: nope");
    expect(provider.seenUserCounts).toEqual([1, 2, 2]);
  });

  it("/background starts a subagent lane and /tasks reports the result", async () => {
    const provider = new InputCapturingProvider();
    const out = capture();
    const sessionStore = new InMemoryDurableRunStore();
    await chatCommand(["--model", "fixture-capture", "--session", "x-background"], {
      stdout: out.stdout,
      isTty: false,
      provider,
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore,
      stdin: scriptedLines(["/background researcher inspect the docs", "/tasks", "/tasks --json", "/task bg-1 --json", "/exit"])
    });
    const text = out.text();
    expect(text).toContain("background task bg-1 started");
    expect(text).toContain("background tasks:");
    expect(text).toContain("bg-1");
    expect(text).toContain("researcher");
    expect(text).toContain("result  : ok");
    expect(text).toContain("artifact-bg-1");
    const tasksLine = text.split("\n").find((line) => line.includes("\"team\"") && line.includes("omega-chat-team/v0"));
    expect(tasksLine).toBeTruthy();
    const parsedTasks = JSON.parse(tasksLine!) as {
      team: {
        protocol: string;
        tasks: Array<{ id: string; status: string; agent: string; artifactId?: string; commands: { inspect: string; merge: string } }>;
        mergePolicy: { mergeThroughMain: boolean; autoMerge: boolean; communicationBoundary: string; safetyChecklist: string[] };
      };
    };
    expect(parsedTasks.team.protocol).toBe("omega-chat-team/v0");
    expect(parsedTasks.team.tasks[0]).toMatchObject({
      id: "bg-1",
      status: "done",
      agent: "researcher",
      artifactId: "artifact-bg-1",
      commands: { inspect: "/task bg-1", merge: "/merge-task bg-1" }
    });
    expect(parsedTasks.team.mergePolicy).toMatchObject({
      mergeThroughMain: true,
      autoMerge: false,
      communicationBoundary: "untrusted-inter-agent-artifact"
    });
    expect(parsedTasks.team.mergePolicy.safetyChecklist.join(" ")).toContain("prompt-injection");
    const sessionRecord = (await sessionStore.list()).find((item) => item.metadata?.chatSessionId === "x-background");
    expect(sessionRecord).toBeDefined();
    const projectId = typeof sessionRecord!.metadata?.projectId === "string" ? sessionRecord!.metadata.projectId : "";
    expect(projectId.length).toBeGreaterThan(0);
    const taskLine = text.split("\n").find((line) => line.includes("\"teamArtifact\"") && line.includes("omega-chat-team/v0"));
    expect(taskLine).toBeTruthy();
    type BackgroundArtifactProvenanceJson = {
      protocol: string;
      source: string;
      session: { id: string; projectId: string; durableRunRecordId: string };
      producer: { parentAgentId: string; agentId: string; model: string; providerId: string };
      run: { id: string; traceId: string };
      execution: { mode: string; resumed: boolean };
    };
    const parsedTask = JSON.parse(taskLine!) as {
      task: { artifact: { id: string; provenance?: BackgroundArtifactProvenanceJson } };
      teamArtifact: {
        protocol: string;
        artifact: {
          id: string;
          provenance?: BackgroundArtifactProvenanceJson;
          parts: Array<{ kind: string; label: string; content: string }>;
        };
        mergePolicy: { mergeThroughMain: boolean; autoMerge: boolean };
      };
    };
    expect(parsedTask.teamArtifact.protocol).toBe("omega-chat-team/v0");
    expect(parsedTask.teamArtifact.artifact.id).toBe("artifact-bg-1");
    expect(parsedTask.teamArtifact.artifact.parts).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: "text", label: "result", content: "ok" })
    ]));
    const provenance = parsedTask.task.artifact.provenance;
    expect(provenance).toMatchObject({
      protocol: "omega-chat-team-artifact-provenance/v0",
      source: "background-lane",
      session: { id: "x-background", projectId, durableRunRecordId: sessionRecord!.id },
      producer: {
        parentAgentId: "omega-chat",
        agentId: "chat-sub-researcher",
        model: "fixture-capture",
        providerId: "fixture-capture"
      },
      execution: { mode: "artifact-only", resumed: false }
    });
    expect(typeof provenance?.run.id).toBe("string");
    expect(typeof provenance?.run.traceId).toBe("string");
    expect(parsedTask.teamArtifact.artifact.provenance).toEqual(provenance);
    expect(parsedTask.teamArtifact.artifact.parts.some((part) =>
      part.label === "provenance" || part.content.includes("omega-chat-team-artifact-provenance")
    )).toBe(false);
    const durableArtifacts = sessionRecord!.metadata?.backgroundArtifacts;
    expect(Array.isArray(durableArtifacts)).toBe(true);
    expect((durableArtifacts as Array<{ provenance?: BackgroundArtifactProvenanceJson }>)[0]?.provenance).toEqual(provenance);
    expect(parsedTask.teamArtifact.mergePolicy).toMatchObject({ mergeThroughMain: true, autoMerge: false });
    expect(provider.lastUserInput).toContain("Run this as a background Researcher lane");
    expect(provider.lastUserInput).toContain("artifact-only");
  });

  it("agent-callable start_background_task is approval-gated and starts a durable background lane", async () => {
    class AgentBackgroundToolProvider implements ModelProvider {
      readonly id = "fixture-agent-bg";
      readonly supports = ["text"] as const;
      mainCalls = 0;
      readonly backgroundInputs: string[] = [];

      private response(request: ModelRequest): ModelResponse {
        // An organ's internal call is not a chat turn, and these fixtures script their tool calls
        // by turn INDEX — counting one would shift the whole script by a turn. See CHAT_ORGAN_AGENT_IDS.
        if (isChatOrganRequest(request)) return { content: "organ call" };
        if (request.agent.id.startsWith("chat-sub-")) {
          const lastUser = request.messages.filter((message) => message.role === "user").at(-1);
          this.backgroundInputs.push(typeof lastUser?.content === "string" ? lastUser.content : "");
          return { content: "background artifact from agent tool" };
        }
        this.mainCalls += 1;
        if (this.mainCalls === 1) {
          return {
            content: "",
            toolCalls: [{
              id: "call-bg",
              name: "start_background_task",
              arguments: { agent: "researcher", task: "inspect background docs from plain chat" },
            }],
          };
        }
        return { content: "background lane started" };
      }

      async generate(request: ModelRequest): Promise<ModelResponse> {
        return this.response(request);
      }

      async *stream(request: ModelRequest): AsyncIterable<ModelStreamEvent> {
        const response = this.response(request);
        if (response.toolCalls !== undefined) {
          for (const call of response.toolCalls) {
            yield { kind: "model.stream.tool_call", toolCall: call };
          }
          yield { kind: "model.stream.completed", response };
          return;
        }
        const text = typeof response.content === "string" ? response.content : "";
        if (text.length > 0) {
          yield { kind: "model.stream.delta", content: text };
        }
        yield { kind: "model.stream.completed", response };
      }
    }

    const provider = new AgentBackgroundToolProvider();
    const out = capture();
    const confirms: ChatConfirmRequest[] = [];
    await chatCommand(["--json", "--model", "fixture-agent-bg", "--session", "x-background-agent-tool"], {
      stdout: out.stdout,
      isTty: false,
      provider,
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      stdin: scriptedLines(["start the background investigation", "/tasks --json", "/task bg-1 --json", "/exit"]),
      confirm: async (request) => {
        confirms.push(request);
        return true;
      }
    });

    expect(confirms).toHaveLength(1);
    expect(confirms[0]?.command).toContain("start_background_task");
    expect(confirms[0]?.command).toContain("inspect background docs from plain chat");
    expect(confirms[0]?.risk).toBe("high");

    const records = out.text()
      .split("\n")
      .filter((line) => line.startsWith("{\"turn\":"))
      .map((line) => JSON.parse(line) as ChatTurnRecord);
    expect(records[0]?.toolResults.find((result) => result.name === "start_background_task")).toMatchObject({ ok: true });
    const tasksLine = out.text().split("\n").find((line) => line.startsWith("{\"tasks\":"));
    expect(tasksLine, "a /tasks JSON line was emitted").toBeDefined();
    const tasks = JSON.parse(tasksLine!) as { tasks: Array<{ id: string; status: string; agent: string; artifactId?: string }> };
    expect(tasks.tasks[0]).toMatchObject({ id: "bg-1", agent: "researcher" });
    expect(["running", "done"]).toContain(tasks.tasks[0]?.status);
    expect(provider.backgroundInputs.join("\n")).toContain("Run this as a background Researcher lane");
  });

  it("agent-callable dispatch_task_tree plans and starts dependency-ready background lanes", async () => {
    const plannerResponse = JSON.stringify({
      mode: "tree",
      rationale: "Research and implementation can start in parallel before integration.",
      nodes: [
        {
          id: "inspect",
          title: "Inspect existing seams",
          objective: "Inspect the memory, society, and tool-runtime seams.",
          role: "researcher",
          dependsOn: [],
          successCriteria: ["Relevant seams are identified."],
          expectedEvidence: ["file references"],
        },
        {
          id: "implement",
          title: "Implement bridge",
          objective: "Implement the reusable chat bridge.",
          role: "coder",
          dependsOn: [],
          successCriteria: ["Bridge is wired."],
          expectedEvidence: ["tests and diff"],
        },
        {
          id: "integrate",
          title: "Integrate",
          objective: "Review background results and integrate them.",
          role: "integrator",
          dependsOn: ["inspect", "implement"],
          successCriteria: ["No completion claim without task receipts."],
          expectedEvidence: ["task receipts"],
        },
      ],
    });

    class AgentDispatchToolProvider implements ModelProvider {
      readonly id = "fixture-agent-dispatch";
      readonly supports = ["text"] as const;
      mainCalls = 0;
      plannerCalls = 0;
      readonly backgroundInputs: string[] = [];

      private response(request: ModelRequest): ModelResponse {
        // An organ's internal call is not a chat turn, and these fixtures script their tool calls
        // by turn INDEX — counting one would shift the whole script by a turn. See CHAT_ORGAN_AGENT_IDS.
        if (isChatOrganRequest(request)) return { content: "organ call" };
        if (request.agent.id === "omega-chat-task-planner") {
          this.plannerCalls += 1;
          return { content: plannerResponse };
        }
        if (request.agent.id.startsWith("chat-sub-")) {
          const lastUser = request.messages.filter((message) => message.role === "user").at(-1);
          this.backgroundInputs.push(typeof lastUser?.content === "string" ? lastUser.content : "");
          return { content: `artifact from ${request.agent.id}` };
        }
        this.mainCalls += 1;
        if (this.mainCalls === 1) {
          return {
            content: "",
            toolCalls: [{
              id: "call-dispatch",
              name: "dispatch_task_tree",
              arguments: {
                task: "wire memory, society, and tool distribution into chat",
                complexitySignals: ["multi-component", "parallelizable"],
                maxLaunches: 2,
              },
            }],
          };
        }
        if (this.mainCalls === 2) {
          return {
            content: "",
            toolCalls: [{
              id: "call-inspect-bg",
              name: "inspect_background_tasks",
              arguments: { id: "bg-1", waitMs: 1000 },
            }],
          };
        }
        return { content: "dispatch lanes started" };
      }

      async generate(request: ModelRequest): Promise<ModelResponse> {
        return this.response(request);
      }

      async *stream(request: ModelRequest): AsyncIterable<ModelStreamEvent> {
        const response = this.response(request);
        if (response.toolCalls !== undefined) {
          for (const call of response.toolCalls) {
            yield { kind: "model.stream.tool_call", toolCall: call };
          }
          yield { kind: "model.stream.completed", response };
          return;
        }
        const text = typeof response.content === "string" ? response.content : "";
        if (text.length > 0) {
          yield { kind: "model.stream.delta", content: text };
        }
        yield { kind: "model.stream.completed", response };
      }
    }

    const provider = new AgentDispatchToolProvider();
    const out = capture();
    const confirms: ChatConfirmRequest[] = [];
    const sessionStore = new InMemoryDurableRunStore();
    await chatCommand(["--json", "--model", "fixture-agent-dispatch", "--session", "x-dispatch-agent-tool"], {
      stdout: out.stdout,
      isTty: false,
      provider,
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore,
      stdin: scriptedLines(["/route direct", "split this across the team", "/tasks --json", "/task bg-1 --json", "/exit"]),
      confirm: async (request) => {
        confirms.push(request);
        return true;
      }
    });

    expect(confirms).toHaveLength(1);
    // F3 — the card asks in one plain sentence (never the argument dump); the tool rides `tool`.
    expect(confirms[0]?.command).toContain("task tree");
    expect(confirms[0]?.command).toContain("wire memory, society, and tool distribution into chat");
    expect(confirms[0]?.command).not.toMatch(/environmentSnapshot=|complexitySignals=|task="/u);
    expect(confirms[0]).toMatchObject({ kind: "orchestration", factor: "orchestration", tool: "dispatch_task_tree" });
    expect(confirms[0]?.risk).toBe("high");
    expect(provider.plannerCalls).toBe(1);

    const records = out.text()
      .split("\n")
      .filter((line) => line.startsWith("{\"turn\":"))
      .map((line) => JSON.parse(line) as ChatTurnRecord);
    expect(records[0]?.toolResults.find((result) => result.name === "dispatch_task_tree")).toMatchObject({ ok: true });
    expect(records[0]?.toolResults.find((result) => result.name === "inspect_background_tasks")).toMatchObject({ ok: true });
    const tasksLine = out.text().split("\n").find((line) => line.startsWith("{\"tasks\":"));
    expect(tasksLine, "a /tasks JSON line was emitted").toBeDefined();
    const tasks = JSON.parse(tasksLine!) as {
      tasks: Array<{ id: string; agent: string; status: string; origin?: { source: string; node: { id: string; lane: string } } }>;
      team: { tasks: Array<{ id: string; origin?: { source: string; node: { id: string } } }> };
    };
    expect(tasks.tasks.map((task) => task.agent)).toEqual(expect.arrayContaining(["researcher", "coder"]));
    expect(tasks.tasks.find((task) => task.id === "bg-1")?.origin).toMatchObject({
      source: "dispatch_task_tree",
      node: { id: "inspect", lane: "researcher" },
    });
    expect(tasks.team.tasks.find((task) => task.id === "bg-1")?.origin).toMatchObject({
      source: "dispatch_task_tree",
      node: { id: "inspect" },
    });
    const taskLine = out.text().split("\n").find((line) => line.startsWith("{\"task\":") && line.includes("\"teamArtifact\""));
    expect(taskLine, "a /task JSON line with team artifact was emitted").toBeDefined();
    const taskReceipt = JSON.parse(taskLine!) as {
      teamArtifact: { artifact: { origin?: { source: string; node: { id: string; lane: string } } } };
    };
    expect(taskReceipt.teamArtifact.artifact.origin).toMatchObject({
      source: "dispatch_task_tree",
      node: { id: "inspect", lane: "researcher" },
    });
    const sessionRecord = (await sessionStore.list()).find((item) => item.metadata?.chatSessionId === "x-dispatch-agent-tool");
    const persistedTasks = sessionRecord?.metadata?.backgroundTasks as Array<{ id: string; origin?: { source: string; node: { id: string } } }> | undefined;
    expect(persistedTasks?.find((task) => task.id === "bg-1")?.origin).toMatchObject({
      source: "dispatch_task_tree",
      node: { id: "inspect" },
    });
    expect(provider.backgroundInputs.join("\n")).toContain("Inspect the memory, society, and tool-runtime seams.");
    expect(provider.backgroundInputs.join("\n")).toContain("Implement the reusable chat bridge.");
  });

  it("agent-callable run_task_tree persists its embedded dispatch receipt for later continuation", async () => {
    const plannerResponse = JSON.stringify({
      mode: "tree",
      rationale: "Start with research, then integrate.",
      nodes: [
        {
          id: "inspect",
          title: "Inspect organism seams",
          objective: "Inspect memory, society, and tool distribution seams.",
          role: "researcher",
          dependsOn: [],
          successCriteria: ["Seams are identified."],
          expectedEvidence: ["file references"],
        },
        {
          id: "integrate",
          title: "Integrate",
          objective: "Integrate the completed evidence.",
          role: "integrator",
          dependsOn: ["inspect"],
          successCriteria: ["Integration uses receipts."],
          expectedEvidence: ["society artifact"],
        },
      ],
    });

    class AgentRunTaskTreeProvider implements ModelProvider {
      readonly id = "fixture-agent-run-tree";
      readonly supports = ["text"] as const;
      mainCalls = 0;
      plannerCalls = 0;
      readonly backgroundInputs: string[] = [];

      private response(request: ModelRequest): ModelResponse {
        // An organ's internal call is not a chat turn, and these fixtures script their tool calls
        // by turn INDEX — counting one would shift the whole script by a turn. See CHAT_ORGAN_AGENT_IDS.
        if (isChatOrganRequest(request)) return { content: "organ call" };
        if (request.agent.id === "omega-chat-task-planner") {
          this.plannerCalls += 1;
          return { content: plannerResponse };
        }
        if (request.agent.id.startsWith("chat-sub-")) {
          const lastUser = request.messages.filter((message) => message.role === "user").at(-1);
          this.backgroundInputs.push(typeof lastUser?.content === "string" ? lastUser.content : "");
          return { content: `artifact from ${request.agent.id}` };
        }
        this.mainCalls += 1;
        if (this.mainCalls === 1) {
          return {
            content: "",
            toolCalls: [{
              id: "call-run-tree",
              name: "run_task_tree",
              arguments: {
                task: "wire all omega organism components into chat",
                complexitySignals: ["multi-component", "needs-society"],
                maxLaunches: 1,
              },
            }],
          };
        }
        return { content: "run tree started" };
      }

      async generate(request: ModelRequest): Promise<ModelResponse> {
        return this.response(request);
      }

      async *stream(request: ModelRequest): AsyncIterable<ModelStreamEvent> {
        const response = this.response(request);
        if (response.toolCalls !== undefined) {
          for (const call of response.toolCalls) {
            yield { kind: "model.stream.tool_call", toolCall: call };
          }
          yield { kind: "model.stream.completed", response };
          return;
        }
        const text = typeof response.content === "string" ? response.content : "";
        if (text.length > 0) {
          yield { kind: "model.stream.delta", content: text };
        }
        yield { kind: "model.stream.completed", response };
      }
    }

    const provider = new AgentRunTaskTreeProvider();
    const out = capture();
    const confirms: ChatConfirmRequest[] = [];
    const sessionStore = new InMemoryDurableRunStore();
    await chatCommand(["--json", "--model", "fixture-agent-run-tree", "--session", "x-run-tree-agent-tool"], {
      stdout: out.stdout,
      isTty: false,
      provider,
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore,
      stdin: scriptedLines(["please start the planned implementation", "/task-tree --json", "/exit"]),
      confirm: async (request) => {
        confirms.push(request);
        return true;
      }
    });

    expect(confirms).toHaveLength(1);
    // F3 — the card asks in one plain sentence (never the argument dump); the tool rides `tool`.
    expect(confirms[0]?.command).toContain("Plan and run this as a task tree");
    expect(confirms[0]?.command).not.toMatch(/environmentSnapshot=|complexitySignals=|task="/u);
    expect(confirms[0]).toMatchObject({ kind: "orchestration", factor: "orchestration", tool: "run_task_tree" });
    expect(confirms[0]?.risk).toBe("high");
    expect(provider.plannerCalls).toBe(1);
    const records = out.text()
      .split("\n")
      .filter((line) => line.startsWith("{\"turn\":"))
      .map((line) => JSON.parse(line) as ChatTurnRecord);
    expect(records[0]?.toolResults.find((result) => result.name === "run_task_tree")).toMatchObject({ ok: true });

    const sessionRecord = (await sessionStore.list()).find((item) => item.metadata?.chatSessionId === "x-run-tree-agent-tool");
    const receipts = sessionRecord?.metadata?.taskTreeReceipts as Array<{
      tool: string;
      task: string;
      nodeCount: number;
      receipt?: { mode?: string; task?: string; nodes?: Array<{ id: string }> };
    }> | undefined;
    expect(receipts).toHaveLength(1);
    expect(receipts?.[0]).toMatchObject({
      tool: "dispatch_task_tree",
      task: "wire all omega organism components into chat",
      nodeCount: 2,
      receipt: {
        mode: "tree",
        task: "wire all omega organism components into chat",
        nodes: [{ id: "inspect" }, { id: "integrate" }],
      },
    });
    const taskTreeLine = out.text().split("\n").find((line) => line.startsWith("{\"taskTree\":"));
    expect(taskTreeLine, "a /task-tree JSON line was emitted").toBeDefined();
    const taskTree = JSON.parse(taskTreeLine!) as {
      taskTree: {
        ok: boolean;
        receiptId: string;
        task: string;
        counts: { total: number; done: number; ready: number };
      };
    };
    expect(taskTree.taskTree).toMatchObject({
      ok: true,
      task: "wire all omega organism components into chat",
      counts: {
        total: 2,
        done: 1,
        ready: 1,
      },
    });
    expect(provider.backgroundInputs.join("\n")).toContain("Inspect memory, society, and tool distribution seams.");
  });

  it("background lanes route through the active provider when the displayed model is an echo alias", async () => {
    const out = capture();
    // `--backend echo` names the echo backend: a `--model` with no backend at all is refused (punch R7), so the
    // alias is displayed on an explicitly chosen echo backend.
    await chatCommand(["--backend", "echo", "--model", "fixture-capture", "--session", "x-background-echo-alias"], {
      stdout: out.stdout,
      isTty: false,
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      stdin: scriptedLines([
        "/status --json",
        "/background researcher inspect local acceptance routing --json",
        "/tasks --json",
        "/task bg-1 --json",
        "/exit"
      ])
    });

    const text = out.text();
    expect(text).not.toContain("No provider is registered for model 'fixture-capture'");
    const statusLine = text.split("\n").find((line) => line.startsWith("{\"status\":"));
    expect(statusLine, "a /status JSON line was emitted").toBeDefined();
    const status = JSON.parse(statusLine!) as { status: { model: string; provider: string } };
    expect(status.status).toEqual(expect.objectContaining({
      model: "fixture-capture",
      provider: "echo"
    }));
    const tasksLine = text.split("\n").find((line) => line.startsWith("{\"tasks\":"));
    expect(tasksLine, "a /tasks JSON line was emitted").toBeDefined();
    const tasks = JSON.parse(tasksLine!) as { tasks: Array<{ status: string; error?: string }> };
    expect(tasks.tasks[0]).toEqual(expect.objectContaining({ status: "done" }));
    expect(tasks.tasks[0]?.error).toBeUndefined();
    const taskLine = text.split("\n").find((line) => line.includes("\"teamArtifact\"") && line.includes("omega-chat-team/v0"));
    expect(taskLine, "a /task JSON line with team artifact was emitted").toBeDefined();
    const task = JSON.parse(taskLine!) as {
      task: {
        artifact: {
          provenance?: {
            producer: { parentAgentId: string; agentId: string; model: string; providerId: string };
          };
        };
      };
    };
    expect(task.task.artifact.provenance?.producer).toEqual({
      parentAgentId: "omega-chat",
      agentId: "chat-sub-researcher",
      model: "echo",
      providerId: "echo"
    });
  });

  it("/background, /task, and /merge-task accept inline --json without leaking it into the task", async () => {
    const provider = new InputCapturingProvider();
    const out = capture();
    await chatCommand(["--model", "fixture-capture", "--session", "x-background-inline-json"], {
      stdout: out.stdout,
      isTty: false,
      provider,
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      stdin: scriptedLines([
        "/background --json researcher inspect --json lanes",
        "/tasks --json",
        "/task --json bg-1",
        "/merge-task --json bg-1",
        "/exit"
      ])
    });

    const lines = out.text().split("\n").filter(Boolean);
    const backgroundLine = lines.find((line) => line.startsWith("{\"background\":"));
    const taskLine = lines.find((line) => line.startsWith("{\"task\":") && line.includes("\"teamArtifact\""));
    const mergeLine = lines.find((line) => line.startsWith("{\"mergeTask\":"));
    expect(backgroundLine, "background JSON receipt was emitted").toBeDefined();
    expect(taskLine, "task artifact JSON receipt was emitted").toBeDefined();
    expect(mergeLine, "merge JSON receipt was emitted").toBeDefined();

    const background = JSON.parse(backgroundLine!) as { background: { task: string; id: string; status: string } };
    const task = JSON.parse(taskLine!) as { task: { artifact: { task: string; id: string } } };
    const merge = JSON.parse(mergeLine!) as { mergeTask: { ok: boolean; artifactId: string; taskId: string; mode: string } };
    expect(background.background).toMatchObject({ id: "bg-1", status: "running", task: "inspect --json lanes" });
    expect(task.task.artifact).toMatchObject({ id: "artifact-bg-1", task: "inspect --json lanes" });
    expect(merge.mergeTask).toMatchObject({
      ok: true,
      artifactId: "artifact-bg-1",
      taskId: "bg-1",
      mode: "main_governed_turn"
    });
    expect(provider.userInputs.some((input) => input.includes("Task: inspect --json lanes"))).toBe(true);
    expect(provider.userInputs.join("\n")).not.toContain("Task: --json");
  });

  it("/background missing tasks emit typed command errors without model turns", async () => {
    const provider = new InputCapturingProvider();
    const out = capture();
    await chatCommand(["--model", "fixture-capture", "--session", "x-background-missing-task"], {
      stdout: out.stdout,
      isTty: false,
      provider,
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      stdin: scriptedLines([
        "/background --json",
        "/background coder --json",
        "/exit"
      ])
    });

    const errors = out.text()
      .split("\n")
      .filter((line) => line.startsWith("{\"commandError\":"))
      .map((line) => JSON.parse(line) as { commandError: Record<string, unknown> });
    expect(errors.map((entry) => entry.commandError)).toEqual([
      expect.objectContaining({
        protocol: "omega-chat-command-error/v0",
        input: "/background --json",
        token: "/background",
        reason: "missing-arguments",
        args: "--json",
        detail: "missing background task"
      }),
      expect.objectContaining({
        protocol: "omega-chat-command-error/v0",
        input: "/background coder --json",
        token: "/background",
        reason: "missing-arguments",
        args: "coder --json",
        detail: "missing background task"
      })
    ]);
    expect(provider.lastUserInput).toBe("");
    expect(out.text()).not.toContain("\"background\"");
  });

  it("/task, /resume-task, and /merge-task missing ids emit typed command errors without model turns", async () => {
    const provider = new InputCapturingProvider();
    const out = capture();
    await chatCommand(["--json", "--model", "fixture-capture", "--session", "x-background-missing-id"], {
      stdout: out.stdout,
      isTty: false,
      provider,
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      stdin: scriptedLines([
        "/task",
        "/resume-task --json",
        "/merge-task --json",
        "/exit"
      ])
    });

    const errors = out.text()
      .split("\n")
      .filter((line) => line.startsWith("{\"commandError\":"))
      .map((line) => JSON.parse(line) as { commandError: Record<string, unknown> });
    expect(errors.map((entry) => entry.commandError)).toEqual([
      expect.objectContaining({
        protocol: "omega-chat-command-error/v0",
        input: "/task",
        token: "/task",
        reason: "missing-arguments",
        detail: "missing background task id",
        valid: ["/task <id>", "/task <id> --json"]
      }),
      expect.objectContaining({
        protocol: "omega-chat-command-error/v0",
        input: "/resume-task --json",
        token: "/resume-task",
        reason: "missing-arguments",
        args: "--json",
        detail: "missing background task id",
        valid: ["/resume-task <id>", "/resume-task <id> --json"]
      }),
      expect.objectContaining({
        protocol: "omega-chat-command-error/v0",
        input: "/merge-task --json",
        token: "/merge-task",
        reason: "missing-arguments",
        args: "--json",
        detail: "missing background task id",
        valid: ["/merge-task <id>", "/merge-task <id> --json"]
      })
    ]);
    expect(provider.userInputs).toEqual([]);
    expect(out.text()).not.toContain("\"task\":");
    expect(out.text()).not.toContain("\"mergeTask\"");
    expect(out.text()).not.toContain("\"teamArtifact\"");
  });

  it("/task inspects a background artifact and /merge-task routes it through the main governed turn", async () => {
    const provider = new InputCapturingProvider();
    const out = capture();
    await chatCommand(["--model", "fixture-capture", "--session", "x-background-artifact"], {
      stdout: out.stdout,
      isTty: false,
      provider,
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      stdin: scriptedLines([
        "/background coder draft the change",
        "/task bg-1",
        "/merge-task bg-1",
        "/exit"
      ])
    });
    const text = out.text();
    expect(text).toContain("background task bg-1 started");
    expect(text).toContain("artifact artifact-bg-1");
    expect(text).toContain("Routing artifact-bg-1 from bg-1 through the main governed turn");
    expect(provider.lastUserInput).toContain("Review this background-lane artifact");
    expect(provider.lastUserInput).toContain("Existing sandbox, shell approval, and file diff gates still apply");
    expect(provider.lastUserInput).toContain("Artifact: artifact-bg-1");
  });

  it("background artifacts survive session resume and remain mergeable", async () => {
    const sessionStore = new InMemoryDurableRunStore();
    const firstProvider = new InputCapturingProvider();
    const firstOut = capture();
    await chatCommand(["--model", "fixture-capture", "--session", "x-background-resume"], {
      stdout: firstOut.stdout,
      isTty: false,
      provider: firstProvider,
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore,
      stdin: scriptedLines(["/background researcher inspect durable lanes", "/tasks", "/exit"])
    });
    expect(firstOut.text()).toContain("artifact-bg-1");

    const resumedProvider = new InputCapturingProvider();
    const resumedOut = capture();
    await chatCommand(["--model", "fixture-capture", "--session", "x-background-resume"], {
      stdout: resumedOut.stdout,
      isTty: false,
      provider: resumedProvider,
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore,
      stdin: scriptedLines(["/task bg-1", "/merge-task bg-1", "/exit"])
    });
    const text = resumedOut.text();
    expect(text).toContain("artifact artifact-bg-1");
    expect(text).toContain("Routing artifact-bg-1 from bg-1 through the main governed turn");
    expect(resumedProvider.lastUserInput).toContain("Review this background-lane artifact");
    expect(resumedProvider.lastUserInput).toContain("Artifact: artifact-bg-1");
    // OMEGA-QA-039 — the field is now labelled as the thing to ANSWER before the turn ends, not as
    // a passive "Original task", and the prompt requires that answer.
    expect(resumedProvider.lastUserInput).toContain("Original request to answer before this turn ends: inspect durable lanes");
    expect(resumedProvider.lastUserInput).toContain("ANSWERING the original request");
  });

  it("running background lanes restore as stale and /resume-task completes them", async () => {
    const sessionStore = new InMemoryDurableRunStore();
    const hangingProvider = new HangingProvider();
    const firstOut = capture();
    await chatCommand(["--model", "fixture-hang", "--session", "x-background-stale"], {
      stdout: firstOut.stdout,
      isTty: false,
      provider: hangingProvider,
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore,
      stdin: scriptedLines(["/background researcher inspect stale lanes", "/exit"])
    });
    expect(firstOut.text()).toContain("background task bg-1 started");
    const runningRecord = (await sessionStore.list()).find((item) => item.metadata?.chatSessionId === "x-background-stale");
    const runningTasks = runningRecord?.metadata?.backgroundTasks as Array<{ id: string; status: string }> | undefined;
    expect(runningTasks?.[0]).toMatchObject({ id: "bg-1", status: "running" });

    const staleOut = capture();
    await chatCommand(["--model", "fixture-capture", "--session", "x-background-stale"], {
      stdout: staleOut.stdout,
      isTty: false,
      provider: new InputCapturingProvider(),
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore,
      stdin: scriptedLines(["/tasks", "/task bg-1", "/exit"])
    });
    expect(staleOut.text()).toContain("bg-1");
    expect(staleOut.text()).toContain("stale");
    expect(staleOut.text()).toContain("/resume-task bg-1");
    expect(staleOut.text()).toContain("has no completed artifact yet");

    const resumedProvider = new InputCapturingProvider();
    const resumedOut = capture();
    await chatCommand(["--model", "fixture-capture", "--session", "x-background-stale"], {
      stdout: resumedOut.stdout,
      isTty: false,
      provider: resumedProvider,
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore,
      stdin: scriptedLines(["/resume-task --json bg-1", "/tasks", "/task bg-1", "/exit"])
    });
    const resumeLine = resumedOut.text().split("\n").find((line) => line.startsWith("{\"resumeTask\":"));
    expect(resumeLine, "resume-task JSON receipt was emitted").toBeDefined();
    expect(JSON.parse(resumeLine!)).toMatchObject({
      resumeTask: { ok: true, id: "bg-1", task: "inspect stale lanes", status: "running" }
    });
    expect(resumedOut.text()).toContain("artifact-bg-1");
    expect(resumedOut.text()).toContain("artifact artifact-bg-1");
    expect(resumedProvider.lastUserInput).toContain("Resume this background Researcher lane");
    expect(resumedProvider.lastUserInput).toContain("Task id: bg-1");

    const doneRecord = (await sessionStore.list()).find((item) => item.metadata?.chatSessionId === "x-background-stale");
    const doneTasks = doneRecord?.metadata?.backgroundTasks as Array<{ id: string; status: string; artifactId?: string }> | undefined;
    expect(doneTasks?.[0]).toMatchObject({ id: "bg-1", status: "done", artifactId: "artifact-bg-1" });
    const doneArtifacts = doneRecord?.metadata?.backgroundArtifacts as Array<{
      provenance?: { execution: { mode: string; resumed: boolean } };
    }> | undefined;
    expect(doneArtifacts?.[0]?.provenance?.execution).toMatchObject({ mode: "artifact-only", resumed: true });
  });

  it("exit detaches in-flight background lanes so a settled session cannot hang on them", async () => {
    // DEFECT 1 (2026-08-05 live audit case 2f): a society turn settled with its assembled answer
    // while member lanes were still streaming; the headless process then idled 5.5+ minutes on the
    // lanes' model sockets and had to be killed. Exit must abort each lane's transport immediately
    // (provider sees its request signal fire) while keeping the durable "running" record — the
    // resume-as-stale contract the previous test relies on.
    const sessionStore = new InMemoryDurableRunStore();
    const hangingProvider = new HangingProvider();
    const out = capture();
    await chatCommand(["--model", "fixture-hang", "--session", "x-exit-detach"], {
      stdout: out.stdout,
      isTty: false,
      provider: hangingProvider,
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore,
      stdin: scriptedLines(["/background researcher hold the lane open", "/exit"])
    });
    expect(out.text()).toContain("background task bg-1 started");
    // The durable task record was NOT cancelled on exit: it stays resumable-as-stale next session
    // (the runtime-level detach test proves the lane's transport is aborted at this point).
    const record = (await sessionStore.list()).find((item) => item.metadata?.chatSessionId === "x-exit-detach");
    const tasks = record?.metadata?.backgroundTasks as Array<{ id: string; status: string }> | undefined;
    expect(tasks?.[0]).toMatchObject({ id: "bg-1", status: "running" });
  });

  it("/merge-task records a durable receipt tied to actual applied file edits", async () => {
    const sessionStore = new InMemoryDurableRunStore();
    const firstOut = capture();
    await chatCommand(["--model", "fixture-capture", "--session", "x-background-merge-receipt"], {
      stdout: firstOut.stdout,
      isTty: false,
      provider: new InputCapturingProvider(),
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore,
      stdin: scriptedLines(["/background researcher inspect merge target", "/tasks", "/exit"])
    });
    expect(firstOut.text()).toContain("artifact-bg-1");

    const mergeProvider = new ScriptedToolProvider(
      [{ id: "merge-write", name: "file_write", arguments: { path: "receipt.txt", content: "merged\n" } as ToolCall["arguments"] }],
      "merged receipt.txt"
    );
    const mergeOut = capture();
    await chatCommand(["--model", "fixture-tools", "--session", "x-background-merge-receipt"], {
      stdout: mergeOut.stdout,
      isTty: false,
      provider: mergeProvider,
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore,
      stdin: scriptedLines(["/merge-task bg-1", "/task bg-1", "/exit"]),
      confirm: async (request) => request.factor === "file_edit"
    });

    expect(readFileSync(path.join(workspace, "receipt.txt"), "utf8")).toBe("merged\n");
    expect(mergeOut.text()).toContain("merge receipt:");
    expect(mergeOut.text()).toContain("merge receipts:");
    expect(mergeOut.text()).toContain("receipt.txt");
    const record = (await sessionStore.list()).find((item) => item.metadata?.chatSessionId === "x-background-merge-receipt");
    const artifact = (record?.metadata?.backgroundArtifacts as Array<{
      provenance?: { protocol: string; source: string; execution: { mode: string; resumed: boolean } };
      mergeReceipts?: Array<{ status: string; edits: Array<{ path: string; action: string; addedLines: number }> }>;
    }>)[0];
    expect(artifact?.provenance).toMatchObject({
      protocol: "omega-chat-team-artifact-provenance/v0",
      source: "background-lane",
      execution: { mode: "artifact-only", resumed: false }
    });
    const receipt = artifact?.mergeReceipts?.[0];
    expect(receipt).toMatchObject({
      status: "applied",
      edits: [{ path: "receipt.txt", action: "created", addedLines: 2 }]
    });
  });

  it("coder background lanes use an isolated git worktree when available", async () => {
    try {
      execFileSync("git", ["--version"], { stdio: "ignore" });
    } catch {
      return;
    }
    execFileSync("git", ["init"], { cwd: workspace, stdio: "ignore" });
    execFileSync("git", ["config", "user.email", "omega-chat-test@example.com"], { cwd: workspace, stdio: "ignore" });
    execFileSync("git", ["config", "user.name", "Omega Chat Test"], { cwd: workspace, stdio: "ignore" });
    writeFileSync(path.join(workspace, "tracked.txt"), "base\n", "utf8");
    execFileSync("git", ["add", "tracked.txt"], { cwd: workspace, stdio: "ignore" });
    execFileSync("git", ["commit", "-m", "initial"], { cwd: workspace, stdio: "ignore" });

    const sessionStore = new InMemoryDurableRunStore();
    const provider = new ScriptedToolProvider(
      [{ id: "w-bg", name: "file_write", arguments: { path: "tracked.txt", content: "changed in lane\n" } as ToolCall["arguments"] }],
      "changed tracked.txt in isolated lane"
    );
    const out = capture();
    await chatCommand(["--model", "fixture-tools", "--session", "x-background-worktree"], {
      stdout: out.stdout,
      isTty: false,
      provider,
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore,
      stdin: scriptedLines(["/background coder update tracked file", "/task bg-1", "/exit"]),
      confirm: async (request) => request.factor === "file_edit"
    });

    expect(readFileSync(path.join(workspace, "tracked.txt"), "utf8")).toBe("base\n");
    const record = (await sessionStore.list()).find((item) => item.metadata?.chatSessionId === "x-background-worktree");
    const artifacts = record?.metadata?.backgroundArtifacts;
    expect(Array.isArray(artifacts)).toBe(true);
    const artifact = (artifacts as Array<{
      provenance?: { execution: { mode: string; resumed: boolean } };
      worktree?: { path: string; branch: string; status?: string; diffStat?: string };
    }>)[0];
    expect(artifact?.provenance?.execution).toMatchObject({ mode: "isolated-worktree", resumed: false });
    expect(artifact?.worktree?.branch).toContain("omega/chat/x-background-worktree/bg-1");
    expect(artifact?.worktree?.status).toContain("M tracked.txt");
    expect(artifact?.worktree?.diffStat).toContain("tracked.txt");
    expect(readFileSync(path.join(artifact!.worktree!.path, "tracked.txt"), "utf8")).toBe("changed in lane\n");
    expect(out.text()).toContain("isolated worktree");
    expect(out.text()).toContain("worktree");
    expect(out.text()).toContain("diff stat:");
  });

  it("operator steering controls are carried into the next model turn", async () => {
    const provider = new InputCapturingProvider();
    const out = capture();
    await chatCommand(["--model", "gpt-5.5", "--session", "x-operator-frame"], {
      stdout: out.stdout,
      isTty: false,
      provider,
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      stdin: scriptedLines([
        "/effort high",
        "/personality concise and skeptical",
        "/goal ship the omega chat control plane",
        "/side preserve safety gates",
        "/agent researcher",
        "what should we inspect next?",
        "/exit"
      ])
    });
    expect(provider.lastUserInput).toContain("<operator-control-plane>");
    expect(provider.lastUserInput).not.toContain("Effort:");
    expect(provider.lastReasoningEffort).toBe("high");
    expect(provider.lastUserInput).toContain("Personality: concise and skeptical");
    expect(provider.lastUserInput).toContain("Active goal: ship the omega chat control plane");
    expect(provider.lastUserInput).toContain("Preferred agent lane: researcher");
    expect(provider.lastUserInput).toContain("preserve safety gates");
    expect(provider.lastUserInput).toContain("what should we inspect next?");
    expect(out.text()).toContain("agent: activeAgent=researcher");
  });

  it("agent control accepts inline JSON status and lane receipts without becoming a model turn", async () => {
    const provider = new InputCapturingProvider();
    const out = capture();
    await chatCommand(["--model", "fixture-capture", "--session", "x-agent-json"], {
      stdout: out.stdout,
      isTty: false,
      provider,
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      stdin: scriptedLines([
        "/agent --json",
        "/agent researcher --json",
        "/agent main --json",
        "/agent nobody --json",
        "/exit"
      ])
    });

    const parsed = out.text()
      .split("\n")
      .filter((line) => line.startsWith("{"))
      .map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(parsed).toEqual(expect.arrayContaining([
      expect.objectContaining({
        agent: expect.objectContaining({
          main: "omega-chat",
          model: "fixture-capture",
          preferred: "main",
          lanes: expect.arrayContaining([
            expect.objectContaining({ id: "researcher", scope: "read-only" }),
            expect.objectContaining({ id: "coder", scope: "all" })
          ])
        })
      }),
      expect.objectContaining({
        agent: {
          protocol: "omega-chat-agent-control/v0",
          activeAgent: "researcher",
          scope: "read-only"
        }
      }),
      expect.objectContaining({
        agent: {
          protocol: "omega-chat-agent-control/v0",
          activeAgent: "main"
        }
      }),
      expect.objectContaining({
        commandError: expect.objectContaining({
          protocol: "omega-chat-command-error/v0",
          token: "/agent",
          reason: "invalid-arguments",
          args: "nobody --json",
          detail: "unknown lane/id 'nobody'"
        })
      })
    ]));
    expect(provider.lastUserInput).toBe("");
  });

  it("/output-style aliases the response style control and can reset it", async () => {
    const provider = new InputCapturingProvider();
    const out = capture();
    await chatCommand(["--model", "fixture-capture", "--session", "x-output-style"], {
      stdout: out.stdout,
      isTty: false,
      provider,
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      stdin: scriptedLines([
        "/output-style terse but complete",
        "/style",
        "summarize the state",
        "/style default",
        "plain follow-up",
        "/exit"
      ])
    });
    expect(out.text()).toContain("output-style: outputStyle=terse but complete");
    expect(provider.userInputs).toHaveLength(2);
    expect(provider.userInputs[0]).toContain("<operator-control-plane>");
    expect(provider.userInputs[0]).toContain("Output style: terse but complete");
    expect(provider.userInputs[0]).not.toContain("Personality:");
    expect(provider.userInputs[0]).toContain("summarize the state");
    expect(provider.userInputs[1]).toBe("plain follow-up");
  });

  it("operator controls accept inline JSON receipts without becoming model turns", async () => {
    const provider = new InputCapturingProvider();
    const out = capture();
    await chatCommand(["--model", "fixture-capture", "--session", "x-operator-json"], {
      stdout: out.stdout,
      isTty: false,
      provider,
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      stdin: scriptedLines([
          "/raw on --json",
          "/verbose on --json",
          "/details off --json",
          "/fast on --json",
        "/fast status --json",
        "/effort high --json",
        "/personality precise --json",
        "/style terse --json",
        "/goal --json ship --json operator controls --json",
        "/side --json preserve --json local state --json",
        "/exit"
      ])
    });

    const parsed = out.text()
      .split("\n")
      .filter((line) => line.startsWith("{"))
      .map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(parsed).toEqual(expect.arrayContaining([
        expect.objectContaining({ raw: expect.objectContaining({ rawMode: true, richRendering: false }) }),
        expect.objectContaining({ verbose: expect.objectContaining({ verboseMode: true }) }),
        expect.objectContaining({ verbose: expect.objectContaining({ verboseMode: false }) }),
        expect.objectContaining({ fast: expect.objectContaining({ fastMode: true, effort: "low" }) }),
      // The fixture model takes no effort setting, so the effort actually sent is "none" (model-aware receipts).
      expect.objectContaining({ fast: expect.objectContaining({ command: "/fast status", status: "on", effort: "low", effectiveEffort: "none", model: "fixture-capture", fastTier: "none" }) }),
      expect.objectContaining({ effort: { protocol: "omega-chat-operator-control/v0", effort: "high", fastMode: false, effectiveEffort: "none", model: "fixture-capture", levels: [] } }),
      expect.objectContaining({ personality: { protocol: "omega-chat-operator-control/v0", personality: "precise" } }),
      expect.objectContaining({ "output-style": { protocol: "omega-chat-operator-control/v0", outputStyle: "terse" } }),
      expect.objectContaining({ goal: { protocol: "omega-chat-operator-control/v0", goal: "ship --json operator controls" } }),
      expect.objectContaining({ side: expect.objectContaining({ ok: true, notes: ["preserve --json local state"] }) })
    ]));
    expect(provider.lastUserInput).toBe("");
  });

  it("terminal preference commands accept inline JSON receipts without becoming model turns", async () => {
    const provider = new InputCapturingProvider();
    const out = capture();
    await chatCommand(["--model", "fixture-capture", "--session", "x-terminal-prefs-json"], {
      stdout: out.stdout,
      isTty: false,
      provider,
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      stdin: scriptedLines([
        "/title Roadmap Sync --json",
        "/theme plain --json",
        "/statusline off --json",
        "/keymap vim --json",
        "/vim off --json",
        "/keymap --json",
        "/exit"
      ])
    });

    const parsed = out.text()
      .split("\n")
      .filter((line) => line.startsWith("{"))
      .map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(parsed).toEqual(expect.arrayContaining([
      expect.objectContaining({ title: { protocol: "omega-chat-terminal-preference/v0", title: "Roadmap Sync" } }),
      expect.objectContaining({ theme: { protocol: "omega-chat-terminal-preference/v0", theme: "plain", richRendering: false } }),
      expect.objectContaining({ statusline: { protocol: "omega-chat-terminal-preference/v0", statusline: false } }),
      // OT-FIX-TUI-2: line mode has no vim editing — the setters are refused, and /keymap shows the preference.
      expect.objectContaining({ commandError: expect.objectContaining({ token: "/keymap", reason: "full-screen-terminal-only" }) }),
      expect.objectContaining({ commandError: expect.objectContaining({ token: "/vim", reason: "full-screen-terminal-only" }) }),
      expect.objectContaining({ keymap: { protocol: "omega-chat-terminal-preference/v0", keymap: "default", vimMode: false, appliesTo: "full-screen-terminal" } })
    ]));
    expect(provider.lastUserInput).toBe("");
  });

  it("statusline toggle suppresses the per-turn compact statusline", async () => {
    const provider = new InputCapturingProvider();
    const out = capture();
    await chatCommand(["--model", "fixture-capture", "--session", "x-statusline-off"], {
      stdout: out.stdout,
      isTty: false,
      provider,
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      stdin: scriptedLines([
        "/statusline off",
        "hello",
        "/exit"
      ])
    });

    const text = out.text();
    expect(text).toContain("statusline: statusline=off");
    expect(text).not.toContain("\n  status: turn=");
    expect(provider.lastUserInput).toBe("hello");
  });

  it("operator/session status commands update local state without becoming model turns", async () => {
    const provider = new InputCapturingProvider();
    const out = capture();
    await chatCommand(["--model", "fixture-capture", "--session", "x-operator-controls"], {
      stdout: out.stdout,
      isTty: false,
      provider,
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      stdin: scriptedLines([
          "/feedback this needs a smaller diff",
          "/raw on",
          "/verbose on",
          "/fast on",
        "/effort medium",
        "/title Roadmap Sync",
        "/theme plain",
        "/statusline off",
        "/keymap vim",
        "/vim off",
        "/sandbox-add-read-dir docs",
        "/approve chmod 777",
        "/apps",
        "/plugins",
        "/hooks",
        "/ide",
        "/ps",
        "/agent",
        "/logout",
        "/exit"
      ])
    });
    const text = out.text();
    expect(text).toContain("feedback recorded");
      expect(text).toContain("raw: rawMode=on");
      expect(text).toContain("verbose: rawMode=on");
      expect(text).toContain("verboseMode=on");
      expect(text).toContain("fixture-capture has no fast tier and takes no effort setting, so fast mode changes nothing on it");
    expect(text).toContain("fixture-capture takes no reasoning-effort setting. medium is kept for reasoning models.");
    expect(text).toContain("title: title=Roadmap Sync");
    expect(text).toContain("theme: theme=plain");
    expect(text).toContain("statusline: statusline=off");
    // OT-FIX-TUI-2: line mode refuses /keymap vim and /vim off (no vim editing) and changes nothing.
    expect(text).toContain("Command not run: /keymap vim \u2014 line mode has no vim editing.");
    expect(text).toContain("Command not run: /vim off \u2014 line mode has no vim editing.");
    expect(text).toContain("sandboxAddReadDir");
    expect(text).toContain("approve: action=add");
    expect(text).toContain("command=chmod 777");
    expect(text).toContain("apps · "); // themed section rules (Phase 7 scale-out)
    expect(text).toContain("plugins · ");
    expect(text).toContain("hooks · ");
    expect(text).toContain("ide:");
    expect(text).toContain("ps:");
    expect(text).toContain("agent:");
    expect(text).toContain("Log out — nothing to sign out of");
    expect(text).toContain("omega auth status");
    expect(provider.lastUserInput).toBe("");
  });

  it("process status accepts inline JSON without becoming a model turn", async () => {
    const provider = new InputCapturingProvider();
    const out = capture();
    await chatCommand(["--model", "fixture-capture", "--session", "x-ps-json"], {
      stdout: out.stdout,
      isTty: false,
      provider,
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      stdin: scriptedLines([
        "/ps --json",
        "/ps now",
        "/ps now --json",
        "/exit"
      ])
    });

    const text = out.text();
    const line = text.split("\n").find((item) => item.startsWith("{\"ps\":"));
    expect(line, "a /ps JSON line was emitted").toBeDefined();
    const parsed = JSON.parse(line!) as {
      ps?: {
        foreground?: { turn?: number; status?: string };
        background?: unknown[];
      };
    };
    expect(parsed.ps).toMatchObject({
      foreground: {
        turn: 0,
        status: "idle"
      },
      background: [],
      backgroundCounts: {
        total: 0,
        cancelled: 0
      },
      commands: {
        cancel: "/cancel-task <id>",
        inspect: "/tasks --json",
        merge: "/merge-task <id>"
      }
    });
    expect(text).toContain("Command not run: /ps only accepts --json.");
    expect(text).toContain("Extra arguments: now");
    const errorLine = text.split("\n").find((item) => item.startsWith("{\"commandError\":"));
    expect(errorLine, "a /ps invalid-args JSON line was emitted").toBeDefined();
    expect(JSON.parse(errorLine!) as unknown).toEqual({
      commandError: expect.objectContaining({
        protocol: "omega-chat-command-error/v0",
        input: "/ps now --json",
        token: "/ps",
        reason: "unexpected-arguments",
        args: "now --json",
        valid: ["--json"],
        examples: ["/ps --json"]
      })
    });
    expect(provider.lastUserInput).toBe("");
  });

  it("feedback accepts inline JSON receipts without becoming a model turn", async () => {
    const provider = new InputCapturingProvider();
    const out = capture();
    await chatCommand(["--model", "fixture-capture", "--session", "x-feedback-json"], {
      stdout: out.stdout,
      isTty: false,
      provider,
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      stdin: scriptedLines([
        "/feedback this needs --json preserved --json",
        "/feedback second note keeps --json literal --json",
        "/feedback --json",
        "/exit"
      ])
    });

    const parsed = out.text()
      .split("\n")
      .filter((line) => line.startsWith("{"))
      .map((line) => JSON.parse(line) as {
        feedback?: {
          ok?: boolean;
          item?: { id?: string; text?: string };
          items?: Array<{ id?: string; text?: string }>;
        };
      });
    expect(parsed[0]?.feedback).toMatchObject({
      ok: true,
      item: {
        id: "fb-1",
        text: "this needs --json preserved"
      }
    });
    expect(parsed[1]?.feedback).toMatchObject({
      ok: true,
      item: {
        id: "fb-2",
        text: "second note keeps --json literal"
      }
    });
    expect(parsed[2]?.feedback).toMatchObject({
      items: [
        {
          id: "fb-1",
          text: "this needs --json preserved"
        },
        {
          id: "fb-2",
          text: "second note keeps --json literal"
        }
      ]
    });
    expect(provider.lastUserInput).toBe("");
  });

  it("safety control commands accept inline JSON receipts without becoming model turns", async () => {
    const provider = new InputCapturingProvider();
    const out = capture();
    await chatCommand(["--model", "fixture-capture", "--session", "x-safety-controls-json"], {
      stdout: out.stdout,
      isTty: false,
      provider,
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      stdin: scriptedLines([
        "/sandbox-add-read-dir docs --json",
        "/approve chmod 777 --json",
        "/exit"
      ])
    });

    const parsed = out.text()
      .split("\n")
      .filter((line) => line.startsWith("{"))
      .map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(parsed).toEqual(expect.arrayContaining([
      expect.objectContaining({
        sandboxAddReadDir: expect.objectContaining({
          protocol: "omega-chat-safety-control/v0",
          scope: "session",
          path: path.resolve(workspace, "docs"),
          activeNow: true,
          access: "read-list",
          writeAccess: false,
          writes: true,
          modelTurn: false,
          note: "active for read/list operations in this process; write/delete/run stay confined to the workspace"
        })
      }),
      expect.objectContaining({
        approve: expect.objectContaining({
          protocol: "omega-chat-safety-control/v0",
          scope: "session",
          action: "add",
          command: "chmod 777",
          approvals: 1,
          approvedCommands: ["chmod 777"],
          writes: true,
          modelTurn: false
        })
      })
    ]));
    expect(provider.lastUserInput).toBe("");
  });

  it("approval prefixes can be listed and revoked without becoming model turns", async () => {
    const provider = new InputCapturingProvider();
    const out = capture();
    await chatCommand(["--model", "fixture-capture", "--session", "x-approval-lifecycle-json"], {
      stdout: out.stdout,
      isTty: false,
      provider,
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      stdin: scriptedLines([
        "/approve chmod 777 --json",
        "/approve list --json",
        "/approve revoke chmod 777 --json",
        "/approve list --json",
        "/exit"
      ])
    });

    const parsed = out.text()
      .split("\n")
      .filter((line) => line.startsWith("{"))
      .map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(parsed).toEqual(expect.arrayContaining([
      { approve: expect.objectContaining({ protocol: "omega-chat-safety-control/v0", scope: "session", action: "list", approvals: 1, approvedCommands: ["chmod 777"], writes: false, modelTurn: false }) },
      { approve: expect.objectContaining({ protocol: "omega-chat-safety-control/v0", scope: "session", action: "revoke", command: "chmod 777", removed: 1, approvals: 0, writes: true, modelTurn: false }) },
      { approve: expect.objectContaining({ protocol: "omega-chat-safety-control/v0", scope: "session", action: "list", approvals: 0, approvedCommands: [], writes: false, modelTurn: false }) }
    ]));
    expect(provider.lastUserInput).toBe("");
  });

  it("/fork, /delete confirm, /resume, and /archive control durable transcripts", async () => {
    const store = new InMemoryDurableRunStore();
    const provider = new InputCapturingProvider();
    const out = capture();
    await chatCommand(["--model", "fixture-capture", "--session", "x-session-controls"], {
      stdout: out.stdout,
      isTty: false,
      provider,
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore: store,
      stdin: scriptedLines([
        "first persistent turn",
        "/fork child-session",
        "/delete confirm",
        "/resume x-session-controls",
        "/archive",
        "/exit"
      ])
    });
    const text = out.text();
    // W1-12: /fork switches INTO child-session (receipted), /delete clears the forked transcript,
    // and /resume genuinely switches back to the original session — new turns save there.
    expect(text).toContain("⑂ forked into child-session and switched · lineage recorded (from x-session-controls @ turn 1)");
    expect(text).toContain("Forked 1 turn");
    // OMEGA-QA-045 — the receipt names the record and the message count it removed, instead of the
    // bare "Session transcript cleared" that could not be checked.
    expect(text).toContain("Deleted the stored transcript of session");
    expect(text).toContain("removed from the durable record");
    expect(text).toContain("/history is now empty for this session");
    expect(text).toContain("↺ switched to session x-session-controls — new turns save there.");
    expect(text).toContain("Restored 1 turn(s).");
    expect(text).toContain("archive:");
    // W1-12 exit hint: quitting prints a paste-ready resume command for the live session.
    expect(text).toContain("session saved — resume: omega chat --continue (or --session x-session-controls)");
    const records = await store.list();
    expect(records.some((record) => record.metadata?.chatSessionId === "child-session")).toBe(true);
  });

  it("/fork, /delete, /resume, and /archive emit lifecycle JSON and typed missing-value errors without model turns", async () => {
    const store = new InMemoryDurableRunStore();
    const provider = new InputCapturingProvider();
    const out = capture();
    await chatCommand(["--model", "fixture-capture", "--session", "x-session-controls-json"], {
      stdout: out.stdout,
      isTty: false,
      provider,
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore: store,
      stdin: scriptedLines([
        "first persistent turn",
        "/fork child-json --json",
        "/delete --json",
        "/delete confirm --json",
        "/resume --json",
        "/resume x-session-controls-json --json",
        "/archive --json",
        "/exit"
      ])
    });

    const records = out.text()
      .split("\n")
      .filter((line) => line.startsWith("{"))
      .map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(records).toEqual(expect.arrayContaining([
      expect.objectContaining({
        fork: expect.objectContaining({
          ok: true,
          sessionId: "child-json",
          forkedFrom: "x-session-controls-json",
          turns: 1
        })
      }),
      expect.objectContaining({
        commandError: expect.objectContaining({
          protocol: "omega-chat-command-error/v0",
          input: "/delete --json",
          token: "/delete",
          reason: "missing-arguments",
          args: "--json",
          detail: "missing confirmation"
        })
      }),
      expect.objectContaining({
        // Clearing the transcript also clears the settled workflow receipt (ST8) and reports the
        // cockpit it discarded — the prior "first persistent turn" was a plain direct turn.
        delete: {
          ok: true,
          transcriptCleared: true,
          // OMEGA-QA-045 — the receipt now names WHAT was removed (the record and the message
          // count), so a deletion claim can be checked instead of taken on trust.
          removedMessages: expect.any(Number),
          sessionId: expect.any(String),
          memoryPreserved: true,
          workflowCleared: true,
          workflow: expect.objectContaining({
            summary: "task-tree: expected no; called no",
            last: expect.objectContaining({ available: true })
          })
        }
      }),
      expect.objectContaining({
        commandError: expect.objectContaining({
          protocol: "omega-chat-command-error/v0",
          input: "/resume --json",
          token: "/resume",
          reason: "missing-arguments",
          args: "--json",
          detail: "missing session id"
        })
      }),
      expect.objectContaining({
        // W1-12: /resume switched back to the original session after the fork — the receipt says
        // where new turns save (current === loaded; the silent identity fork is gone).
        resume: {
          ok: true,
          switched: true,
          sessionId: "x-session-controls-json",
          loadedSessionId: "x-session-controls-json",
          previousSessionId: "child-json",
          turns: 1,
          currentSessionId: "x-session-controls-json"
        }
      }),
      expect.objectContaining({
        archive: expect.objectContaining({
          turns: 1
        })
      })
    ]));
    expect(provider.lastUserInput).toBe("first persistent turn");
  });

  it("--continue opens the newest session, resolves titles, and lists candidates on ambiguity (W1-12)", async () => {
    const store = new InMemoryDurableRunStore();
    const provider = new InputCapturingProvider();
    const seed = async (sessionId: string, lines: readonly string[]): Promise<void> => {
      await chatCommand(["--model", "fixture-capture", "--session", sessionId], {
        stdout: capture().stdout,
        isTty: false,
        provider,
        workspace,
        memory: new InMemoryMemoryStore(),
        sessionStore: store,
        stdin: scriptedLines([...lines, "/exit"])
      });
      // Distinct createdAt per record so newest-first ordering is deterministic.
      await new Promise((resolve) => setTimeout(resolve, 5));
    };
    await seed("cont-titled", ["/title parser fix"]);
    await seed("cont-newest", ["a real turn"]);

    // Bare --continue → the most recently active saved session in this project.
    const bare = capture();
    const bareCode = await chatCommand(["--model", "fixture-capture", "--continue"], {
      stdout: bare.stdout,
      isTty: false,
      provider,
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore: store,
      stdin: scriptedLines(["/exit"])
    });
    expect(bareCode).toBe(0);
    expect(bare.text()).toContain("session cont-newest");

    // --continue "<title>" → the session whose persisted /title matches.
    const titled = capture();
    const titledCode = await chatCommand(["--model", "fixture-capture", "--continue", "parser fix"], {
      stdout: titled.stdout,
      isTty: false,
      provider,
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore: store,
      stdin: scriptedLines(["/exit"])
    });
    expect(titledCode).toBe(0);
    expect(titled.text()).toContain("session cont-titled");

    // An ambiguous title lists the candidates and exits WITHOUT starting a session.
    await seed("cont-titled-2", ["/title parser fix v2"]);
    const ambiguous = capture();
    const ambiguousCode = await chatCommand(["--model", "fixture-capture", "--continue", "parser"], {
      stdout: ambiguous.stdout,
      isTty: false,
      provider,
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore: store,
      stdin: scriptedLines(["/exit"])
    });
    expect(ambiguousCode).toBe(1);
    expect(ambiguous.text()).toContain('--continue "parser" matches 2 sessions:');
    expect(ambiguous.text()).toContain("cont-titled");
    expect(ambiguous.text()).toContain("cont-titled-2");
    expect(ambiguous.text()).toContain("pick one: omega chat --session <id>");

    // No saved sessions at all → honest notice, fresh session, clean exit.
    const fresh = capture();
    const freshCode = await chatCommand(["--model", "fixture-capture", "--continue"], {
      stdout: fresh.stdout,
      isTty: false,
      provider,
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      stdin: scriptedLines(["/exit"])
    });
    expect(freshCode).toBe(0);
    expect(fresh.text()).toContain("no saved sessions in this project yet — starting a new session.");
  });

  // TUI-B04 X04 (audit PAR-01, P0): the exit line recommends `omega chat --continue`, but a launch that
  // ended before any turn still registers a session row, and --continue reopened that empty session.
  it("--continue after a real session and an empty launch restores the real one (TUI-B04 X04)", async () => {
    const store = new InMemoryDurableRunStore();
    const provider = new InputCapturingProvider();
    const launch = async (args: readonly string[], lines: readonly string[]): Promise<string> => {
      const out = capture();
      const code = await chatCommand(["--model", "fixture-capture", ...args], {
        stdout: out.stdout,
        isTty: false,
        provider,
        workspace,
        memory: new InMemoryMemoryStore(),
        sessionStore: store,
        stdin: scriptedLines(lines)
      });
      expect(code).toBe(0);
      // Distinct timestamps per launch, so "most recent" is decided by the data, not by a tie.
      await new Promise((resolve) => setTimeout(resolve, 5));
      return out.text();
    };
    const userTurns = (record: { readonly metadata?: Record<string, unknown> }): number => {
      const transcript = record.metadata?.["transcript"];
      return Array.isArray(transcript)
        ? transcript.filter((entry) => (entry as { role?: unknown }).role === "user").length
        : 0;
    };

    // (1) a real session: one turn, then /exit.
    await launch([], ["remember the retry budget discussion", "/exit"]);
    // (2) an empty launch: opened and closed with no turn.
    await launch([], ["/exit"]);

    const rows = await store.list();
    const real = rows.find((record) => userTurns(record) === 1);
    const empty = rows.find((record) => userTurns(record) === 0);
    // The empty launch did register a row, newer than the real one: the precondition of the bug.
    expect(real).toBeDefined();
    expect(empty).toBeDefined();
    expect(empty!.createdAt > real!.createdAt).toBe(true);
    const realId = String(real!.metadata?.["chatSessionId"]);
    const emptyId = String(empty!.metadata?.["chatSessionId"]);

    // (3) --continue reopens the real session with its turn, not the empty launch.
    const continued = await launch(["--continue"], ["what was the budget about?", "/exit"]);
    expect(continued).toContain(`resumed session ${realId} · 1 turn restored`);
    expect(continued).not.toContain(emptyId);
  });

  // TUI-B04 verify MEDIUM-2: a launch given only a /title, newer than the real session, was the bare
  // --continue target and reopened with "no saved turns for chat-… — starting fresh under that id".
  it("--continue skips launches that were only given a /title and restores the real session (TUI-B04 verify)", async () => {
    const store = new InMemoryDurableRunStore();
    const provider = new InputCapturingProvider();
    const launch = async (args: readonly string[], lines: readonly string[]): Promise<string> => {
      const out = capture();
      const code = await chatCommand(["--model", "fixture-capture", ...args], {
        stdout: out.stdout,
        isTty: false,
        provider,
        workspace,
        memory: new InMemoryMemoryStore(),
        sessionStore: store,
        stdin: scriptedLines(lines)
      });
      expect(code).toBe(0);
      await new Promise((resolve) => setTimeout(resolve, 5));
      return out.text();
    };
    const userTurns = (record: { readonly metadata?: Record<string, unknown> }): number => {
      const transcript = record.metadata?.["transcript"];
      return Array.isArray(transcript)
        ? transcript.filter((entry) => (entry as { role?: unknown }).role === "user").length
        : 0;
    };

    // The verify's terminal repro: titled-only, one real turn, titled-only, then bare --continue.
    await launch([], ["/title named only", "/exit"]);
    await launch([], ["remember the retry budget discussion", "/exit"]);
    await launch([], ["/title second name", "/exit"]);

    const rows = await store.list();
    const real = rows.find((record) => userTurns(record) === 1);
    const titled = rows.filter((record) => userTurns(record) === 0 && typeof record.metadata?.["sessionTitle"] === "string");
    // Both titled-only launches registered a titled row with no turn: the precondition of the bug.
    expect(real).toBeDefined();
    expect(titled).toHaveLength(2);
    const realId = String(real!.metadata?.["chatSessionId"]);

    const continued = await launch(["--continue"], ["what was the budget about?", "/exit"]);
    expect(continued).toContain(`resumed session ${realId} · 1 turn restored`);
    expect(continued).not.toContain("no saved turns for");
    for (const record of titled) {
      expect(continued).not.toContain(String(record.metadata?.["chatSessionId"]));
    }

    // The title still reopens a titled-only launch by name.
    const byTitle = await launch(["--continue", "second name"], ["/exit"]);
    const secondId = String(titled.find((record) => record.metadata?.["sessionTitle"] === "second name")?.metadata?.["chatSessionId"]);
    expect(byTitle).toContain(secondId);
  });

  it("--continue in a project whose only session was given a /title says no turn is saved, not that nothing is (TUI-B04 verify)", async () => {
    const store = new InMemoryDurableRunStore();
    const provider = new InputCapturingProvider();
    const run = async (args: readonly string[], lines: readonly string[]): Promise<string> => {
      const out = capture();
      const code = await chatCommand(["--model", "fixture-capture", ...args], {
        stdout: out.stdout,
        isTty: false,
        provider,
        workspace,
        memory: new InMemoryMemoryStore(),
        sessionStore: store,
        stdin: scriptedLines(lines)
      });
      expect(code).toBe(0);
      return out.text();
    };
    await run([], ["/title named only", "/exit"]);
    const continued = await run(["--continue"], ["/exit"]);
    expect(continued).toContain('no session in this project has a saved turn yet — starting a new session (--continue "<title>" reopens a titled one).');
    expect(continued).not.toContain("no saved sessions in this project yet");
    expect(continued).not.toContain("no saved turns for");
  });

  it("/ask, /code, /architect, and /security-review preview in JSON and inject constrained prompts otherwise", async () => {
    const provider = new TranscriptRecordingProvider();
    const out = capture();
    await chatCommand(["--model", "fixture-transcript", "--session", "x-modes"], {
      stdout: out.stdout,
      isTty: false,
      provider,
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      stdin: scriptedLines([
        "/ask --json explain the parser",
        "/code implement the parser fix --json",
        "/architect --json design the parser rewrite",
        "/security-review packages/cli/src/chat-command.ts --json",
        "/ask explain the parser",
        "/code implement the parser fix",
        "/architect design the parser rewrite",
        "/security-review packages/cli/src/chat-command.ts",
        "/exit"
      ])
    });
    const records = out.text()
      .split("\n")
      .filter((line) => line.startsWith("{"))
      .map((line) => JSON.parse(line) as Record<string, unknown>);
    const modePreviews = records
      .map((record) => record.workflowModePreview)
      .filter((record): record is { protocol: string; command: string; mode: string; input: string; execution: { modelTurn: boolean; pendingTurnQueued: boolean }; prompt: { included: boolean; chars: number } } => record !== undefined);
    expect(modePreviews).toEqual([
      expect.objectContaining({
        protocol: "omega-chat-workflow-mode-preview/v0",
        command: "/ask",
        mode: "ask",
        input: "explain the parser",
        execution: { status: "preview", modelTurn: false, pendingTurnQueued: false },
        prompt: expect.objectContaining({ included: false, chars: expect.any(Number) })
      }),
      expect.objectContaining({
        protocol: "omega-chat-workflow-mode-preview/v0",
        command: "/code",
        mode: "code",
        input: "implement the parser fix",
        execution: { status: "preview", modelTurn: false, pendingTurnQueued: false },
        prompt: expect.objectContaining({ included: false, chars: expect.any(Number) })
      }),
      expect.objectContaining({
        protocol: "omega-chat-workflow-mode-preview/v0",
        command: "/architect",
        mode: "architect",
        input: "design the parser rewrite",
        execution: { status: "preview", modelTurn: false, pendingTurnQueued: false },
        prompt: expect.objectContaining({ included: false, chars: expect.any(Number) })
      })
    ]);
    expect(records.map((record) => record.promptWorkflowPreview).filter(Boolean)).toEqual([
      expect.objectContaining({
        protocol: "omega-chat-prompt-workflow-preview/v0",
        command: "/security-review",
        workflow: "security-review",
        args: "packages/cli/src/chat-command.ts",
        execution: { status: "preview", modelTurn: false, pendingTurnQueued: false },
        prompt: expect.objectContaining({ included: false, chars: expect.any(Number) })
      })
    ]);

    expect(provider.userMessagesSeen).toHaveLength(4);
    expect(provider.userMessagesSeen[0]!.at(-1)).toContain("read-only ask mode");
    expect(provider.userMessagesSeen[0]!.at(-1)).toContain("explain the parser");
    expect(provider.userMessagesSeen[1]!.at(-1)).toContain("Work in code mode");
    expect(provider.userMessagesSeen[1]!.at(-1)).toContain("implement the parser fix");
    expect(provider.userMessagesSeen[2]!.at(-1)).toContain("Work in architect mode");
    // The user's `--json` flag is still stripped from the constrained mode prompt. Mode prompts now also
    // append workflow cockpit evidence (ST8) whose guidance legitimately references "/route last --json",
    // so assert the user-facing head (before that evidence block) stays flag-clean rather than the whole text.
    const userFacingHead = (msg: string): string => msg.split("Latest Omega workflow cockpit evidence:")[0]!;
    expect(userFacingHead(provider.userMessagesSeen[0]!.at(-1)!)).not.toContain("--json");
    expect(userFacingHead(provider.userMessagesSeen[1]!.at(-1)!)).not.toContain("--json");
    expect(userFacingHead(provider.userMessagesSeen[2]!.at(-1)!)).not.toContain("--json");
    // /code and /architect run after a prior direct turn, so each carries the settled workflow cockpit.
    expect(provider.userMessagesSeen[1]!.at(-1)).toContain("Latest Omega workflow cockpit evidence:");
    expect(provider.userMessagesSeen[2]!.at(-1)).toContain("Latest Omega workflow cockpit evidence:");
    expect(provider.userMessagesSeen[3]!.at(-1)).toContain("Security-review packages/cli/src/chat-command.ts");
    expect(provider.userMessagesSeen[3]!.at(-1)).toContain("unsafe shell/file handling");
    expect(out.text()).toContain("/security-review packages/cli/src/chat-command.ts");
  });

  it("/ask, /code, /architect, and /branch missing input emit typed errors without model turns", async () => {
    const provider = new InputCapturingProvider();
    const out = capture();
    await chatCommand(["--model", "fixture-capture", "--session", "x-workflow-missing-input"], {
      stdout: out.stdout,
      isTty: false,
      provider,
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      stdin: scriptedLines([
        "/ask --json",
        "/code --json",
        "/architect --json",
        "/branch --json",
        "/exit"
      ])
    });

    const errors = out.text()
      .split("\n")
      .filter((line) => line.startsWith("{\"commandError\":"))
      .map((line) => JSON.parse(line) as { commandError: Record<string, unknown> });
    expect(errors.map((entry) => entry.commandError)).toEqual([
      expect.objectContaining({
        protocol: "omega-chat-command-error/v0",
        input: "/ask --json",
        token: "/ask",
        reason: "missing-arguments",
        args: "--json",
        detail: "missing_question"
      }),
      expect.objectContaining({
        protocol: "omega-chat-command-error/v0",
        input: "/code --json",
        token: "/code",
        reason: "missing-arguments",
        args: "--json",
        detail: "missing_task"
      }),
      expect.objectContaining({
        protocol: "omega-chat-command-error/v0",
        input: "/architect --json",
        token: "/architect",
        reason: "missing-arguments",
        args: "--json",
        detail: "missing_problem"
      }),
      expect.objectContaining({
        protocol: "omega-chat-command-error/v0",
        input: "/branch --json",
        token: "/branch",
        reason: "missing-arguments",
        args: "--json",
        detail: "missing branch name"
      })
    ]);
    expect(provider.lastUserInput).toBe("");
  });

  it("global JSON mode emits workflow missing-input errors without model turns", async () => {
    const provider = new InputCapturingProvider();
    const out = capture();
    await chatCommand(["--json", "--model", "fixture-capture", "--session", "x-workflow-missing-input-global-json"], {
      stdout: out.stdout,
      isTty: false,
      provider,
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      stdin: scriptedLines([
        "/ask",
        "/code",
        "/architect",
        "/branch",
        "/exit"
      ])
    });

    const errors = out.text()
      .split("\n")
      .filter((line) => line.startsWith("{\"commandError\":"))
      .map((line) => JSON.parse(line) as { commandError: Record<string, unknown> });
    expect(errors.map((entry) => entry.commandError)).toEqual([
      expect.objectContaining({
        protocol: "omega-chat-command-error/v0",
        input: "/ask",
        token: "/ask",
        reason: "missing-arguments",
        detail: "missing_question"
      }),
      expect.objectContaining({
        protocol: "omega-chat-command-error/v0",
        input: "/code",
        token: "/code",
        reason: "missing-arguments",
        detail: "missing_task"
      }),
      expect.objectContaining({
        protocol: "omega-chat-command-error/v0",
        input: "/architect",
        token: "/architect",
        reason: "missing-arguments",
        detail: "missing_problem"
      }),
      expect.objectContaining({
        protocol: "omega-chat-command-error/v0",
        input: "/branch",
        token: "/branch",
        reason: "missing-arguments",
        detail: "missing branch name"
      })
    ]);
    expect(provider.lastUserInput).toBe("");
  });

  it("/branch, /review, /code-review, and /simplify stay prompt-backed, while missing /branch is not a model turn", async () => {
    const provider = new InputCapturingProvider();
    const out = capture();
    await chatCommand(["--model", "fixture-capture", "--session", "x-prompt-workflow"], {
      stdout: out.stdout,
      isTty: false,
      provider,
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      stdin: scriptedLines([
        "/branch",
        "/branch feature/extract-prompts",
        "/review packages/cli/src/chat-command.ts",
        "/code-review packages/cli/src/chat/prompt-workflow-surface.ts",
        "/simplify packages/cli/src/chat/prompt-workflow-surface.ts",
        "/exit"
      ])
    });

    expect(out.text()).toContain("/branch <name>");
    expect(provider.userInputs).toHaveLength(4);
    expect(provider.userInputs[0]).toContain("Create or switch to git branch 'feature/extract-prompts'");
    expect(provider.userInputs[0]).toContain("Use governed shell commands only; do not overwrite or discard user work.");
    expect(provider.userInputs[1]).toContain("Review packages/cli/src/chat-command.ts.");
    expect(provider.userInputs[1]).toContain("Return findings first, ordered by severity");
    expect(provider.userInputs[2]).toContain("Review packages/cli/src/chat/prompt-workflow-surface.ts.");
    expect(provider.userInputs[2]).toContain("Focus on correctness bugs, behavioral regressions, safety issues, and missing tests.");
    expect(provider.userInputs[3]).toContain("Simplify packages/cli/src/chat/prompt-workflow-surface.ts.");
    expect(provider.userInputs[3]).toContain("Prefer small, local cleanup");
  });

  it("/run, /test, /lint, /git, and /ls execute through local governed workflow surfaces", async () => {
    writeFileSync(path.join(workspace, "package.json"), "{\"scripts\":{\"test\":\"node -e \\\"console.log('DEFAULT_TEST_OK')\\\"\"}}\n", "utf8");
    writeFileSync(path.join(workspace, "alpha.txt"), "A\n", "utf8");
    const out = capture();
    await chatCommand(["--model", "fixture-capture", "--session", "x-local-workflows"], {
      stdout: out.stdout,
      isTty: false,
      provider: new InputCapturingProvider(),
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      stdin: scriptedLines([
        "/run node -e \"console.log('RUN_OK')\"",
        "/test node -e \"console.log('TEST_OK')\"",
        "/lint node -e \"console.log('LINT_OK')\"",
        "/git --version",
        "/ls .",
        "/exit"
      ])
    });
    const text = out.text();
    expect(text).toContain("RUN_OK");
    expect(text).toContain("TEST_OK");
    expect(text).toContain("LINT_OK");
    expect(text).toMatch(/git version/i);
    expect(text).toContain("alpha.txt");
    expect(text).toContain("package.json");
  });

  it("/run, /test, /lint, /git, and /ls accept boundary inline JSON without model turns", async () => {
    writeFileSync(path.join(workspace, "package.json"), "{\"scripts\":{\"test\":\"node -e \\\"console.log('DEFAULT_TEST_JSON_OK')\\\"\"}}\n", "utf8");
    writeFileSync(path.join(workspace, "alpha.txt"), "A\n", "utf8");
    const provider = new InputCapturingProvider();
    const out = capture();
    await chatCommand(["--model", "fixture-capture", "--session", "x-local-workflows-json"], {
      stdout: out.stdout,
      isTty: false,
      provider,
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      stdin: scriptedLines([
        "/run node -e \"console.log('RUN_JSON_OK')\" --json",
        "/test --json node -e \"console.log('TEST_JSON_OK')\" --json",
        "/lint --json",
        "/git --json --version --json",
        "/ls . --json",
        "/run --json",
        "/git --json",
        "/exit"
      ])
    });

    const records = out.text()
      .split("\n")
      .filter((line) => line.startsWith("{"))
      .map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(records).toEqual(expect.arrayContaining([
      { bash: "node -e \"console.log('RUN_JSON_OK')\"", exitCode: 0, timedOut: false },
      { bash: "node -e \"console.log('TEST_JSON_OK')\"", exitCode: 0, timedOut: false },
      { bash: "git --version", exitCode: 0, timedOut: false },
      {
        commandError: expect.objectContaining({
          protocol: "omega-chat-command-error/v0",
          input: "/run --json",
          token: "/run",
          reason: "missing-arguments",
          args: "--json",
          detail: "missing shell command"
        })
      },
      {
        commandError: expect.objectContaining({
          protocol: "omega-chat-command-error/v0",
          input: "/lint --json",
          token: "/lint",
          reason: "missing-arguments",
          args: "--json",
          detail: "missing lint command"
        })
      },
      {
        commandError: expect.objectContaining({
          protocol: "omega-chat-command-error/v0",
          input: "/git --json",
          token: "/git",
          reason: "missing-arguments",
          args: "--json",
          detail: "missing git arguments"
        })
      }
    ]));
    const lsRecord = records.find((record) => Object.prototype.hasOwnProperty.call(record, "ls")) as { ls?: { entries?: string[] } } | undefined;
    expect(lsRecord?.ls?.entries).toEqual(expect.arrayContaining(["alpha.txt", "package.json"]));
    expect(provider.lastUserInput).toBe("");
  });

  it("/test and /lint missing package scripts emit typed command errors without model turns", async () => {
    writeFileSync(path.join(workspace, "package.json"), "{\"scripts\":{}}\n", "utf8");
    const provider = new InputCapturingProvider();
    const out = capture();
    await chatCommand(["--model", "fixture-capture", "--session", "x-local-workflows-missing-scripts-json"], {
      stdout: out.stdout,
      isTty: false,
      provider,
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      stdin: scriptedLines([
        "/test --json",
        "/lint --json",
        "/exit"
      ])
    });

    const records = out.text()
      .split("\n")
      .filter((line) => line.startsWith("{"))
      .map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(records).toEqual([
      {
        commandError: expect.objectContaining({
          protocol: "omega-chat-command-error/v0",
          input: "/test --json",
          token: "/test",
          reason: "missing-arguments",
          args: "--json",
          detail: "missing test command"
        })
      },
      {
        commandError: expect.objectContaining({
          protocol: "omega-chat-command-error/v0",
          input: "/lint --json",
          token: "/lint",
          reason: "missing-arguments",
          args: "--json",
          detail: "missing lint command"
        })
      }
    ]);
    expect(provider.lastUserInput).toBe("");
  });

    it("/context, /copy-context, /models, /settings, /debug-config, and /tokens expose/copy local state", async () => {
      const provider = new InputCapturingProvider();
      const copied: string[] = [];
    const out = capture();
    await chatCommand(["--model", "fixture-capture", "--session", "x-context-snapshot"], {
      stdout: out.stdout,
      isTty: false,
      provider,
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      copyText: async (text) => {
        copied.push(text);
      },
      stdin: scriptedLines(["hello context", "/context", "/copy-context", "/models", "/settings", "/debug-config", "/tokens", "/exit"])
    });
    const text = out.text();
    expect(text).toContain("context:");
    expect(text).toContain("hello context");
    expect(text).toContain("Copied current chat context");
    expect(text).toContain("models:");
    expect(text).toContain("config:");
    expect(text).toContain("usage:");
    expect(copied).toHaveLength(1);
      expect(copied[0]).toContain("context:");
      expect(copied[0]).toContain("hello context");
    });

    it("/home reopens the live terminal control center without a model turn", async () => {
      // OT-FIX-TUI-1-d: the card's release line prints for OMEGA_MAINTAINER=1 only (maintainer-gate-views.test.ts).
      vi.stubEnv("OMEGA_MAINTAINER", "1");
      onTestFinished(() => { vi.unstubAllEnvs(); });
      const provider = new InputCapturingProvider();
      const out = capture();
      await chatCommand(["--model", "fixture-capture", "--session", "x-home-control-center"], {
        stdout: out.stdout,
        isTty: false,
        provider,
        workspace,
        memory: new InMemoryMemoryStore(),
        sessionStore: new InMemoryDurableRunStore(),
        stdin: scriptedLines(["/now --json", "/home --json", "/dashboard", "/home now --json", "/exit"])
      });

      const text = out.text();
      const nowLine = text.split("\n").find((line) => line.includes("\"now\"") && line.includes("omega-chat-now/v0"));
      const homeLine = text.split("\n").find((line) => line.includes("\"home\"") && line.includes("omega-chat-home/v0"));
      expect(nowLine, "a /now JSON receipt was emitted").toBeDefined();
      expect(homeLine, "a /home JSON receipt was emitted").toBeDefined();
      const nowParsed = JSON.parse(nowLine!) as {
        now: {
          protocol: string;
          nextCommand: string;
          lanes: Array<{ id: string; command: string }>;
          safety: { modelTurn: boolean; runsShell: boolean; liveNetwork: boolean; startsOAuth: boolean; opensBrowser: boolean };
        };
      };
      const parsed = JSON.parse(homeLine!) as {
        home: {
          protocol: string;
          session: { id: string; model: string; providerId: string; backgroundTasks: number };
          messagingHandoff: { protocol: string; path: string[]; liveDelivery: string; safety: { modelTurn: boolean; liveNetwork: boolean; opensBrowser: boolean } };
          lanes: Array<{ id: string; commands: readonly string[] }>;
          safety: { modelTurn: boolean; runsShell: boolean; liveNetwork: boolean; writes: boolean };
        };
      };
      expect(nowParsed.now).toMatchObject({
        protocol: "omega-chat-now/v0",
        nextCommand: "/onboarding --json",
        safety: {
          modelTurn: false,
          runsShell: false,
          liveNetwork: false,
          startsOAuth: false,
          opensBrowser: false
        }
      });
      expect(nowParsed.now.lanes).toEqual(expect.arrayContaining([
        expect.objectContaining({ id: "setup", command: "/onboarding --json" }),
        expect.objectContaining({ id: "components", command: "/components --json" }),
        expect.objectContaining({ id: "live-terminal", command: "/activity --json" }),
        expect.objectContaining({ id: "messaging", command: "/copy-context --json" }),
        expect.objectContaining({ id: "release", command: "/onboarding --json" })
      ]));
      expect(parsed.home.protocol).toBe("omega-chat-home/v0");
      expect(parsed.home.session).toEqual(expect.objectContaining({
        id: "x-home-control-center",
        model: "fixture-capture",
        providerId: "fixture-capture",
        backgroundTasks: 0
      }));
      expect(parsed.home.messagingHandoff).toMatchObject({
        protocol: "omega-chat-messaging-handoff-path/v0",
        path: CHAT_MANUAL_HANDOFF_COMMANDS,
        liveDelivery: "external-setup-required",
        safety: { modelTurn: false, liveNetwork: false, opensBrowser: false }
      });
      expect(parsed.home.lanes).toEqual(expect.arrayContaining([
        expect.objectContaining({ id: "commands", commands: ["/home", "/now --json", "/quickstart", "/commands --json", "/help <query>", "/actions --json"] }),
        expect.objectContaining({ id: "now-status", commands: ["/now --json", "/status --json", "/activity --json"] }),
        expect.objectContaining({ id: "actions", commands: ["/actions --json", "/copy", "/last", "/now --json", "/context next --json", "/diff --json", "/test [command]", "/release checklist --json", "/handoff --json"] }),
        expect.objectContaining({ id: "connect", commands: CHAT_MANUAL_HANDOFF_COMMANDS }),
        expect.objectContaining({ id: "release", commands: expect.arrayContaining(["/release checklist --json", "/readiness --json", "/release evidence --json"]) }),
        expect.objectContaining({ id: "session", commands: expect.arrayContaining(["/sessions --json", "/recap --json", "/summary --json", "/handoff --json"]) })
      ]));
      expect(parsed.home.safety).toMatchObject({
        modelTurn: false,
        runsShell: false,
        liveNetwork: false,
        writes: false
      });
      expect(text).toContain("command center:");
      expect(text).toContain("next:");
      expect(text).toContain("setup    next    /instructions");
      expect(text).toContain("release  blocked /instructions");
      expect(text).toContain("handoff  manual-paste; live=external-setup-required; next=/copy-context");
      expect(text).toContain("help       /home -> /now -> /quickstart -> /commands -> /help <query> -> /actions");
      expect(text).toContain(`handoff    ${MANUAL_HANDOFF_DISPLAY_COMMANDS.join(" | ")}`);
      expect(text).toContain("detail     /home --json | /commands --json | /commands --all");
      expect(text).not.toContain("Runtime  /activity --json");
      expect(text).not.toContain("Team     /agents --json");
      expect(text).not.toContain("Session  /status --json");
      expect(text).toContain("\"commandError\"");
      expect(text).toContain("\"input\":\"/home now --json\"");
      expect(provider.lastUserInput).toBe("");
    });

    it("/context --json includes source refs, provenance, and omission budget", async () => {
    writeFileSync(path.join(workspace, "editable.txt"), "EDITABLE_CONTEXT\n", "utf8");
    writeFileSync(path.join(workspace, "readonly.txt"), "READ_ONLY_CONTEXT\n", "utf8");
    const provider = new InputCapturingProvider();
    const out = capture();
    await chatCommand(["--model", "fixture-capture", "--session", "x-context-json"], {
      stdout: out.stdout,
      isTty: false,
      provider,
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      stdin: scriptedLines([
        "first context turn",
        "second context turn",
        "/add editable.txt",
        "/read-only readonly.txt",
        "/context --json",
        "/context next --json",
        "/exit"
      ])
    });
    const contextLine = out.text().split("\n").find((line) => line.includes("\"context\"") && line.includes("omega-chat-context/v0"));
    const contextNextLine = out.text().split("\n").find((line) => line.includes("\"contextNext\"") && line.includes("omega-chat-context-next/v0"));
    expect(contextLine).toBeTruthy();
    expect(contextNextLine).toBeTruthy();
    const parsed = JSON.parse(contextLine!) as {
      context: {
        protocol: string;
        pinnedContexts: Array<{ path: string; mode: string; source: string; addedAt?: string }>;
        sourceRefs: Array<{ kind: string; source: string; path?: string; mode?: string }>;
        budget: { pinnedContexts: number; sourceRefs: number; omittedItems: number; hardLimits: { pinnedFileMaxLines: number; pinnedDirectoryMaxEntries: number } };
        omitted: Array<{ kind: string; count: number }>;
        contextPack: { protocol: string; status: string; repairLinks: Array<{ id: string; effect: string; command: string; reason: string; path?: string }> };
      };
    };
    expect(parsed.context.protocol).toBe("omega-chat-context/v0");
    expect(parsed.context.pinnedContexts).toEqual(expect.arrayContaining([
      expect.objectContaining({ path: "editable.txt", mode: "editable", source: "/add" }),
      expect.objectContaining({ path: "readonly.txt", mode: "read-only", source: "/read-only" })
    ]));
    expect(parsed.context.sourceRefs).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: "pinned-context", source: "/add", path: "editable.txt", mode: "editable" }),
      expect.objectContaining({ kind: "pinned-context", source: "/read-only", path: "readonly.txt", mode: "read-only" }),
      expect.objectContaining({ kind: "session-history", source: "session-transcript" })
    ]));
    expect(parsed.context.budget.pinnedContexts).toBe(2);
    expect(parsed.context.budget.sourceRefs).toBe(parsed.context.sourceRefs.length);
    expect(parsed.context.budget.omittedItems).toBeGreaterThan(0);
    expect(parsed.context.budget.hardLimits.pinnedFileMaxLines).toBe(400);
    expect(parsed.context.budget.hardLimits.pinnedDirectoryMaxEntries).toBe(60);
    expect(parsed.context.omitted.some((item) => item.kind === "history-preview" && item.count > 0)).toBe(true);
    expect(parsed.context.contextPack.protocol).toBe("omega-chat-context-pack/v0");
    expect(parsed.context.contextPack.status).toBe("needs-repair");
    expect(parsed.context.contextPack.repairLinks).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: "context:copy", effect: "copy", command: "/copy-context --json" }),
      expect.objectContaining({ id: "context:refresh-map", effect: "refresh", command: "/map-refresh --json" }),
      expect.objectContaining({ id: "context:compact-history", effect: "compact", command: "/compact" }),
      expect.objectContaining({ effect: "drop", command: "/drop editable.txt", path: "editable.txt" })
    ]));
    const contextNext = JSON.parse(contextNextLine!) as {
      contextNext: {
        protocol: string;
        command: string;
        status: string;
        m1Blocker: boolean;
        pinnedContexts: number;
        commandGroups: { inspect: string[]; addContext: string[]; proveM1: string[]; handoff: string[] };
        releasePackageSequence: Record<string, unknown>;
        safety: { writes: boolean; startsServer: boolean; readsSecrets: boolean; liveNetwork: boolean; modelTurn: boolean };
      };
    };
    expect(contextNext.contextNext).toMatchObject({
      protocol: "omega-chat-context-next/v0",
      command: "/context next --json",
      status: "needs-repair",
      m1Blocker: true,
      pinnedContexts: 2,
      commandGroups: {
        inspect: ["/context --json", "/map --json", "/map-refresh --json"],
        addContext: ["/context release --json", "/mention <path>", "/add <path>", "/read-only <path>", "/load <path>"],
        proveM1: ["/blockers --json", "/readiness --json", "/workflow context-diff --json"],
        handoff: ["/release package --json", "/release package-proof --json", "/release package-evidence --json", ...CHAT_MANUAL_HANDOFF_COMMANDS]
      },
      releasePackageSequence: {
        protocol: "omega-chat-m1-release-package-sequence/v0",
        command: "/release package --json",
        path: "releasePackage.finalSequence",
        commands: ["/release run --json", "/release evidence --json", "/release package --json", "/release package-proof --json", "/release package-evidence --json", ...CHAT_MANUAL_HANDOFF_COMMANDS],
        afterRunProofCommand: "/release package --json",
        runnerDisposition: "after-run-proof"
      },
      safety: {
        writes: false,
        startsServer: false,
        readsSecrets: false,
        liveNetwork: false,
        modelTurn: false
      }
    });
    expect(provider.lastUserInput).toBe("second context turn");
  });

  it("/context next --json recommends concrete workspace-map commands before context is pinned", async () => {
    mkdirSync(path.join(workspace, "src"), { recursive: true });
    mkdirSync(path.join(workspace, ".venv-langgraph", "lib", "python3.11", "site-packages"), { recursive: true });
    mkdirSync(path.join(workspace, "dist"), { recursive: true });
    for (let index = 0; index < 260; index += 1) {
      writeFileSync(
        path.join(workspace, ".venv-langgraph", "lib", "python3.11", "site-packages", `dep-${String(index).padStart(3, "0")}.py`),
        `def hidden_dependency_${index}():\n    return True\n`,
        "utf8"
      );
    }
    writeFileSync(path.join(workspace, "src", "entry.ts"), "export function bootOmegaChat() { return true; }\n", "utf8");
    writeFileSync(path.join(workspace, ".venv-langgraph", "lib", "python3.11", "site-packages", "_virtualenv.py"), "def hidden_virtualenv_symbol():\n    return True\n", "utf8");
    writeFileSync(path.join(workspace, "dist", "generated.ts"), "export function generatedBuildArtifact() { return true; }\n", "utf8");
    writeFileSync(path.join(workspace, "README.md"), "# Context Recommendation\n", "utf8");
    writeFileSync(path.join(workspace, ".env"), "SECRET=value\n", "utf8");
    const provider = new InputCapturingProvider();
    const out = capture();
    await chatCommand(["--model", "fixture-capture", "--session", "x-context-next-recommend"], {
      stdout: out.stdout,
      isTty: false,
      provider,
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      stdin: scriptedLines(["/context next --json", "/exit"])
    });

    const contextNextLine = out.text().split("\n").find((line) => line.includes("\"contextNext\"") && line.includes("omega-chat-context-next/v0"));
    expect(contextNextLine, "a /context next JSON line was emitted").toBeDefined();
    const parsed = JSON.parse(contextNextLine!) as {
      contextNext: {
        status: string;
        m1Blocker: boolean;
        nextCommand: string;
        recommendations: {
          status: string;
          sourceCommand: string;
          commands: Array<{ id: string; command: string; path?: string; source: string }>;
        };
      };
    };
    expect(parsed.contextNext).toEqual(expect.objectContaining({
      status: "needs-context",
      m1Blocker: true,
      nextCommand: "/add src/entry.ts"
    }));
    expect(parsed.contextNext.recommendations).toEqual({
      status: "available",
      sourceCommand: "/map --json",
      commands: expect.arrayContaining([
        expect.objectContaining({ id: "context:recommend:add-primary", command: "/add src/entry.ts", path: "src/entry.ts" }),
        expect.objectContaining({ id: "context:recommend:read-only-reference", command: "/read-only README.md", path: "README.md" }),
        expect.objectContaining({ id: "context:recommend:symbol-range", command: "@src/entry.ts:1-41", path: "src/entry.ts" })
      ])
    });
    expect(parsed.contextNext.recommendations.commands.some((command) => command.command.includes(".env"))).toBe(false);
    expect(parsed.contextNext.recommendations.commands.some((command) => command.command.includes(".venv-langgraph"))).toBe(false);
    expect(parsed.contextNext.recommendations.commands.some((command) => command.command.includes("site-packages"))).toBe(false);
    expect(parsed.contextNext.recommendations.commands.some((command) => command.command.includes("dist/"))).toBe(false);
    expect(provider.userInputs).toEqual([]);
    expect(provider.lastUserInput).toBe("");
  });

  it("/add and /read-only pin context into later turns, /drop removes it", async () => {
    writeFileSync(path.join(workspace, "pin.txt"), "PINNED_MARKER_123\n", "utf8");
    writeFileSync(path.join(workspace, "ro.txt"), "READ_ONLY_MARKER_456\n", "utf8");
    const provider = new InputCapturingProvider();
    const out = capture();
    await chatCommand(["--model", "fixture-capture", "--session", "x-pinned-context"], {
      stdout: out.stdout,
      isTty: false,
      provider,
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      stdin: scriptedLines([
        "/add pin.txt",
        "use pinned",
        "/read-only ro.txt",
        "use both",
        "/drop pin.txt",
        "use remaining",
        "/exit"
      ])
    });
    expect(out.text()).toContain("pinned context");
    expect(out.text()).toContain("Dropped pin.txt");
    expect(provider.lastUserInput).toContain("READ_ONLY_MARKER_456");
    expect(provider.lastUserInput).toContain('mode="read-only"');
    expect(provider.lastUserInput).not.toContain("PINNED_MARKER_123");
  });

  it("restores pinned context across --session resume before any model turn", async () => {
    writeFileSync(path.join(workspace, "resume-pin.txt"), "RESUME_PIN_MARKER\n", "utf8");
    writeFileSync(path.join(workspace, "resume-ro.txt"), "RESUME_RO_MARKER\n", "utf8");
    const sessionStore = new InMemoryDurableRunStore();
    const firstOut = capture();
    await chatCommand(["--model", "fixture-capture", "--session", "x-pinned-context-resume"], {
      stdout: firstOut.stdout,
      isTty: false,
      provider: new InputCapturingProvider(),
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore,
      stdin: scriptedLines([
        "/add resume-pin.txt",
        "/read-only resume-ro.txt",
        "/exit"
      ])
    });

    const provider = new InputCapturingProvider();
    const out = capture();
    await chatCommand(["--model", "fixture-capture", "--session", "x-pinned-context-resume"], {
      stdout: out.stdout,
      isTty: false,
      provider,
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore,
      stdin: scriptedLines([
        "/context --json",
        "use restored pinned context",
        "/exit"
      ])
    });

    const contextLine = out.text().split("\n").find((line) => line.includes("\"context\"") && line.includes("omega-chat-context/v0"));
    expect(contextLine, "a resumed /context JSON line was emitted").toBeDefined();
    const parsed = JSON.parse(contextLine!) as {
      context: {
        pinnedContexts: Array<{ path: string; mode: string }>;
        budget: { pinnedContexts: number };
      };
    };
    expect(parsed.context.pinnedContexts).toEqual(expect.arrayContaining([
      expect.objectContaining({ path: "resume-pin.txt", mode: "editable" }),
      expect.objectContaining({ path: "resume-ro.txt", mode: "read-only" })
    ]));
    expect(parsed.context.budget.pinnedContexts).toBe(2);
    expect(provider.lastUserInput).toContain("RESUME_PIN_MARKER");
    expect(provider.lastUserInput).toContain("RESUME_RO_MARKER");
  });

  it("context controls accept inline JSON without extra model turns", async () => {
    mkdirSync(path.join(workspace, "src"), { recursive: true });
    writeFileSync(path.join(workspace, "editable.txt"), "EDITABLE_JSON_CONTEXT\n", "utf8");
    writeFileSync(path.join(workspace, "readonly.txt"), "READONLY_JSON_CONTEXT\n", "utf8");
    writeFileSync(path.join(workspace, "src", "map-target.ts"), "export function mappedJsonTarget() { return true; }\n", "utf8");
    const provider = new InputCapturingProvider();
    const copied: string[] = [];
    const out = capture();
    await chatCommand(["--model", "fixture-capture", "--session", "x-context-controls-json"], {
      stdout: out.stdout,
      isTty: false,
      provider,
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      copyText: async (text) => {
        copied.push(text);
      },
      stdin: scriptedLines([
        "seed assistant reply",
        "/add --json editable.txt",
        "/read-only --json readonly.txt",
        "/copy-context --json",
        "/map --json",
        "/drop --json editable.txt",
        "/save --json answer.txt",
        "/exit"
      ])
    });

    const records = out.text()
      .split("\n")
      .filter((line) => line.startsWith("{"))
      .map((line) => JSON.parse(line) as Record<string, unknown>);
    // Every context-control receipt now also carries the latest workflow cockpit (ST8). The only model
    // turn ("seed assistant reply") was a plain direct turn, so each receipt embeds the same direct cockpit.
    const directCockpit = expect.objectContaining({
      summary: "task-tree: expected no; called no",
      last: expect.objectContaining({ available: true })
    });
    expect(records).toEqual(expect.arrayContaining([
      { pin: { added: [{ path: "editable.txt", mode: "editable" }], failed: [], total: 1, workflow: directCockpit } },
      { pin: { added: [{ path: "readonly.txt", mode: "read-only" }], failed: [], total: 2, workflow: directCockpit } },
      { drop: { path: "editable.txt", removed: 1, remaining: 1, workflow: directCockpit } },
      { save: { ok: true, path: "answer.txt", chars: 2, workflow: directCockpit } }
    ]));
    const copyRecord = records.find((record) => Object.prototype.hasOwnProperty.call(record, "copy")) as {
      copy?: {
        command?: string;
        target?: string;
        sourceCommand?: string;
        next?: string[];
        releasePackageSequence?: Record<string, unknown>;
        messagingHandoff?: {
          protocol?: string;
          delivery?: string;
          liveDelivery?: string;
          path?: string[];
          safety?: Record<string, unknown>;
        };
        modelTurn?: boolean;
      };
    } | undefined;
    expect(copyRecord?.copy).toEqual(expect.objectContaining({
      command: "/copy-context --json",
      target: "context",
      sourceCommand: "/context --json",
      next: ["/handoff --json", "/readiness --json", "/release --json"],
      releasePackageSequence: {
        protocol: "omega-chat-m1-release-package-sequence/v0",
        command: "/release package --json",
        path: "releasePackage.finalSequence",
        commands: ["/release run --json", "/release evidence --json", "/release package --json", "/release package-proof --json", "/release package-evidence --json", ...CHAT_MANUAL_HANDOFF_COMMANDS],
        afterRunProofCommand: "/release package --json",
        runnerDisposition: "after-run-proof"
      },
      messagingHandoff: expect.objectContaining({
        protocol: "omega-chat-messaging-handoff-path/v0",
        delivery: "manual-paste",
        liveDelivery: "external-setup-required",
        path: CHAT_MANUAL_HANDOFF_COMMANDS,
        safety: expect.objectContaining({
          commandsNotExecuted: true,
          runsCommands: false,
          startsOAuth: false,
          opensBrowser: false,
          liveNetwork: false,
          readsSecrets: false,
          modelTurn: false
        })
      }),
      modelTurn: false
    }));
    const mapRecord = records.find((record) => Object.prototype.hasOwnProperty.call(record, "map")) as { map?: { protocol?: string; entries?: string[] } } | undefined;
    expect(mapRecord?.map?.protocol).toBe("omega-chat-workspace-map/v0");
    expect(mapRecord?.map?.entries).toContain("src/map-target.ts");
    expect(copied).toHaveLength(1);
    expect(copied[0]).toContain("editable.txt");
    expect(copied[0]).toContain("readonly.txt");
    expect(copied[0]).toContain("/copy-context");
    expect(readFileSync(path.join(workspace, "answer.txt"), "utf8")).toBe("ok");
    expect(provider.userInputs).toHaveLength(1);
  });

  it("/copy-context --json emits bounded fallback context when no clipboard bridge is available", async () => {
    const provider = new InputCapturingProvider();
    const out = capture();
    await chatCommand(["--model", "fixture-capture", "--session", "x-copy-context-fallback"], {
      stdout: out.stdout,
      isTty: false,
      provider,
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      stdin: scriptedLines([
        "seed fallback context",
        "/copy-context --json",
        "/exit"
      ])
    });

    const copyLine = out.text().split("\n").find((line) => line.startsWith("{\"copy\":"));
    expect(copyLine, "a /copy-context JSON line was emitted").toBeDefined();
    const parsed = JSON.parse(copyLine!) as {
      copy: {
        protocol: string;
        command: string;
        ok: boolean;
        status: string;
        target: string;
        reason: string;
        sourceCommand: string;
        next: string[];
        releasePackageSequence: Record<string, unknown>;
        messagingHandoff: {
          protocol: string;
          delivery: string;
          liveDelivery: string;
          path: string[];
          safety: Record<string, unknown>;
        };
        fallbackText: string;
        fallbackTextChars: number;
        copiedToClipboard: boolean;
        fallbackReady: boolean;
        modelTurn: boolean;
      };
    };
    expect(parsed.copy).toEqual(expect.objectContaining({
      protocol: "omega-chat-copy/v0",
      command: "/copy-context --json",
      ok: false,
      status: "fallback-ready",
      target: "context",
      reason: "clipboard_unavailable",
      sourceCommand: "/context --json",
      next: ["/handoff --json", "/readiness --json", "/release --json"],
      releasePackageSequence: {
        protocol: "omega-chat-m1-release-package-sequence/v0",
        command: "/release package --json",
        path: "releasePackage.finalSequence",
        commands: ["/release run --json", "/release evidence --json", "/release package --json", "/release package-proof --json", "/release package-evidence --json", ...CHAT_MANUAL_HANDOFF_COMMANDS],
        afterRunProofCommand: "/release package --json",
        runnerDisposition: "after-run-proof"
      },
      messagingHandoff: expect.objectContaining({
        protocol: "omega-chat-messaging-handoff-path/v0",
        delivery: "manual-paste",
        liveDelivery: "external-setup-required",
        path: CHAT_MANUAL_HANDOFF_COMMANDS,
        safety: expect.objectContaining({
          commandsNotExecuted: true,
          runsCommands: false,
          startsOAuth: false,
          opensBrowser: false,
          liveNetwork: false,
          readsSecrets: false,
          modelTurn: false
        })
      }),
      copiedToClipboard: false,
      fallbackReady: true,
      modelTurn: false
    }));
    expect(parsed.copy.fallbackText).toContain("context:");
    expect(parsed.copy.fallbackText).toContain("/copy-context");
    expect(parsed.copy.fallbackTextChars).toBe(parsed.copy.fallbackText.length);
    expect(provider.userInputs).toHaveLength(1);
  });

  it("context required-value commands emit typed command errors without model turns", async () => {
    const provider = new InputCapturingProvider();
    const out = capture();
    await chatCommand(["--model", "fixture-capture", "--session", "x-context-required-errors"], {
      stdout: out.stdout,
      isTty: false,
      provider,
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      stdin: scriptedLines([
        "/add --json",
        "/read-only --json",
        "/drop --json",
        "/save --json",
        "/load --json",
        "/import --json",
        "/exit"
      ])
    });

    const records = out.text()
      .split("\n")
      .filter((line) => line.startsWith("{\"commandError\":"))
      .map((line) => JSON.parse(line) as { commandError: Record<string, unknown> });
    expect(records.map((record) => record.commandError)).toEqual([
      expect.objectContaining({
        protocol: "omega-chat-command-error/v0",
        input: "/add --json",
        token: "/add",
        reason: "missing-arguments",
        args: "--json",
        detail: "missing path"
      }),
      expect.objectContaining({
        protocol: "omega-chat-command-error/v0",
        input: "/read-only --json",
        token: "/read-only",
        reason: "missing-arguments",
        args: "--json",
        detail: "missing path"
      }),
      expect.objectContaining({
        protocol: "omega-chat-command-error/v0",
        input: "/drop --json",
        token: "/drop",
        reason: "missing-arguments",
        args: "--json",
        detail: "missing target"
      }),
      expect.objectContaining({
        protocol: "omega-chat-command-error/v0",
        input: "/save --json",
        token: "/save",
        reason: "missing-arguments",
        args: "--json",
        detail: "missing path"
      }),
      expect.objectContaining({
        protocol: "omega-chat-command-error/v0",
        input: "/load --json",
        token: "/load",
        reason: "missing-arguments",
        args: "--json",
        detail: "missing path"
      }),
      expect.objectContaining({
        protocol: "omega-chat-command-error/v0",
        input: "/import --json",
        token: "/import",
        reason: "missing-arguments",
        args: "--json",
        detail: "missing path"
      })
    ]);
    expect(provider.lastUserInput).toBe("");
  });

  it("/map and /map-refresh show a sandboxed workspace map", async () => {
    mkdirSync(path.join(workspace, "src"), { recursive: true });
    writeFileSync(path.join(workspace, "src", "map-target.ts"), "export class MapTarget {}\nexport function runMapTarget() {}\nexport const mapValue = 1;\n", "utf8");
    writeFileSync(path.join(workspace, "src", "worker.py"), "class Worker:\n    pass\n\ndef run_worker():\n    return True\n", "utf8");
    const provider = new InputCapturingProvider();
    const out = capture();
    await chatCommand(["--model", "fixture-capture", "--session", "x-map"], {
      stdout: out.stdout,
      isTty: false,
      provider,
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      stdin: scriptedLines(["/map", "/map-refresh --json", "/map worker --json", "/exit"])
    });
    const text = out.text();
    expect(text).toContain("workspace map");
    expect(text).toContain("src/map-target.ts");
    expect(text).toContain("symbols:");
    expect(text).toContain("MapTarget");
    const mapLine = text.split("\n").find((line) => line.includes("\"map\"") && line.includes("omega-chat-workspace-map/v0"));
    expect(mapLine).toBeTruthy();
    const parsed = JSON.parse(mapLine!) as {
      map: {
        protocol: string;
        entries: string[];
        symbols: Array<{ path: string; language: string; kind: string; name: string; line: number; signature: string }>;
        omitted: Array<{ kind: string; count: number }>;
        repairLinks: Array<{ id: string; effect: string; command: string; reason: string; path?: string }>;
      };
    };
    expect(parsed.map.protocol).toBe("omega-chat-workspace-map/v0");
    expect(parsed.map.entries).toContain("src/map-target.ts");
    expect(parsed.map.symbols).toEqual(expect.arrayContaining([
      expect.objectContaining({ path: "src/map-target.ts", language: "typescript", kind: "class", name: "MapTarget", line: 1 }),
      expect.objectContaining({ path: "src/map-target.ts", language: "typescript", kind: "function", name: "runMapTarget", line: 2 }),
      expect.objectContaining({ path: "src/worker.py", language: "python", kind: "class", name: "Worker", line: 1 }),
      expect.objectContaining({ path: "src/worker.py", language: "python", kind: "function", name: "run_worker", line: 4 })
    ]));
    expect(parsed.map.repairLinks).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: "map:refresh", effect: "refresh", command: "/map-refresh --json" }),
      expect.objectContaining({ id: "map:pin-editable", effect: "pin", command: "/add <path>" }),
      expect.objectContaining({ id: "map:narrow-symbol", effect: "narrow", command: "@src/map-target.ts:1-41", path: "src/map-target.ts" })
    ]));
    const queryLine = text.split("\n").find((line) => line.includes("\"query\"") && line.includes("worker"));
    expect(queryLine).toBeTruthy();
    const queryParsed = JSON.parse(queryLine!) as {
      map: {
        query: { input: string; matchedEntries: number; matchedSymbols: number };
        entries: string[];
        symbols: Array<{ path: string; name: string }>;
      };
    };
    expect(queryParsed.map.query).toMatchObject({ input: "worker", matchedEntries: 1, matchedSymbols: 2 });
    expect(queryParsed.map.entries).toEqual(["src/worker.py"]);
    expect(queryParsed.map.symbols.map((symbol) => symbol.name)).toEqual(["Worker", "run_worker"]);
    expect(provider.lastUserInput).toBe("");
  });

  it("/load feeds a workspace file as the next prompt, /save writes latest reply, /commit injects commit prep", async () => {
    writeFileSync(path.join(workspace, "prompt.txt"), "LOADED_PROMPT_MARKER\n", "utf8");
    const provider = new InputCapturingProvider();
    const out = capture();
    await chatCommand(["--model", "fixture-capture", "--session", "x-load-save-commit"], {
      stdout: out.stdout,
      isTty: false,
      provider,
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      stdin: scriptedLines([
        "/load prompt.txt",
        "/save answer.txt",
        "/commit ship context commands",
        "/exit"
      ])
    });
    expect(out.text()).toContain("/load prompt.txt");
    expect(out.text()).toContain("Saved latest assistant reply to answer.txt");
    expect(readFileSync(path.join(workspace, "answer.txt"), "utf8")).toBe("ok");
    expect(provider.lastUserInput).toContain("Prepare a governed git commit");
    expect(provider.lastUserInput).toContain("ship context commands");
  });

  it("/import feeds a workspace file as the next prompt", async () => {
    writeFileSync(path.join(workspace, "import.txt"), "IMPORTED_PROMPT_MARKER\n", "utf8");
    const provider = new InputCapturingProvider();
    const out = capture();
    await chatCommand(["--model", "fixture-capture", "--session", "x-import"], {
      stdout: out.stdout,
      isTty: false,
      provider,
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      stdin: scriptedLines(["/import import.txt", "/exit"])
    });
    expect(out.text()).toContain("/import import.txt");
    expect(provider.lastUserInput).toContain("IMPORTED_PROMPT_MARKER");
  });

  it("/import status inspects Claude/Codex/AGENTS setup metadata without loading a model prompt", async () => {
    writeFileSync(path.join(workspace, "AGENTS.md"), "agent instructions\n", "utf8");
    writeFileSync(path.join(workspace, "CLAUDE.md"), "claude instructions\n", "utf8");
    mkdirSync(path.join(workspace, ".claude"), { recursive: true });
    mkdirSync(path.join(workspace, ".codex"), { recursive: true });
    writeFileSync(path.join(workspace, ".claude", "settings.json"), "{}", "utf8");
    writeFileSync(path.join(workspace, ".codex", "config.toml"), "model = \"fixture\"\n", "utf8");
    writeFileSync(path.join(workspace, ".codex", "AGENTS.md"), "codex local instructions\n", "utf8");
    const provider = new InputCapturingProvider();
    const out = capture();
    await chatCommand(["--model", "fixture-capture", "--session", "x-import-status"], {
      stdout: out.stdout,
      isTty: false,
      provider,
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      stdin: scriptedLines([
        "/import status --json",
        "/import claude --json",
        "/import codex --json",
        "/import agents --json",
        "/exit"
      ])
    });
    const receipts = out.text()
      .split("\n")
      .filter((line) => line.startsWith("{\"importStatus\":"))
      .map((line) => JSON.parse(line) as {
        importStatus: {
          protocol: string;
          mode: string;
          summary: { scanned: number; present: number; fileImportPreserved: boolean };
          rows: Array<{ id: string; platform: string; path: string; status: string; kind: string; importCommand?: string }>;
          next: string[];
          safety: { modelTurn: boolean; readsFileContents: boolean; readsSecrets: boolean; writes: boolean; runsShell: boolean; liveNetwork: boolean };
        };
      });
    expect(receipts.map((receipt) => receipt.importStatus.mode)).toEqual(["status", "claude", "codex", "agents"]);
    const status = receipts[0]!.importStatus;
    expect(status.protocol).toBe("omega-chat-import-status/v0");
    expect(status.summary).toEqual(expect.objectContaining({ scanned: 7, present: 7, fileImportPreserved: true }));
    expect(status.rows).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: "agents-md", platform: "agents", path: "AGENTS.md", status: "present", importCommand: "/import AGENTS.md" }),
      expect.objectContaining({ id: "claude-md", platform: "claude", path: "CLAUDE.md", status: "present", importCommand: "/import CLAUDE.md" }),
      expect.objectContaining({ id: "claude-settings", platform: "claude", path: ".claude/settings.json", status: "present" }),
      expect.objectContaining({ id: "codex-config", platform: "codex", path: ".codex/config.toml", status: "present" }),
      expect.objectContaining({ id: "codex-agents", platform: "codex", path: ".codex/AGENTS.md", status: "present", importCommand: "/import .codex/AGENTS.md" })
    ]));
    expect(status.next).toEqual(expect.arrayContaining(["/import AGENTS.md", "/import CLAUDE.md", "/import .codex/AGENTS.md", "/context --json"]));
    expect(status.safety).toEqual(expect.objectContaining({
      modelTurn: false,
      readsFileContents: false,
      readsSecrets: false,
      writes: false,
      runsShell: false,
      liveNetwork: false
    }));
    expect(receipts[1]!.importStatus.rows.every((row) => row.platform === "claude")).toBe(true);
    expect(receipts[2]!.importStatus.rows.every((row) => row.platform === "codex")).toBe(true);
    expect(receipts[3]!.importStatus.rows.every((row) => row.platform === "agents")).toBe(true);
    expect(provider.lastUserInput).toBe("");
  });

  it("context commands strip inline JSON for load/import and reject invalid map args without model turns", async () => {
    writeFileSync(path.join(workspace, "load-json.txt"), "LOAD_JSON_PROMPT\n", "utf8");
    const provider = new InputCapturingProvider();
    const out = capture();
    await chatCommand(["--model", "fixture-capture", "--session", "x-context-hygiene"], {
      stdout: out.stdout,
      isTty: false,
      provider,
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      stdin: scriptedLines([
        "/map --unknown --json",
        "/load --json load-json.txt",
        "/exit"
      ])
    });

    const records = out.text()
      .split("\n")
      .filter((line) => line.startsWith("{"))
      .map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(records).toEqual(expect.arrayContaining([
      {
        commandError: expect.objectContaining({
          protocol: "omega-chat-command-error/v0",
          token: "/map",
          reason: "invalid-arguments",
          args: "--unknown"
        })
      }
    ]));
    expect(provider.userInputs).toHaveLength(1);
    expect(provider.lastUserInput).toBe("LOAD_JSON_PROMPT\n");
  });

  it("/cls clears the screen but states memory + transcript are preserved, not a model turn", async () => {
    const provider = new InputCapturingProvider();
    const out = capture();
    await chatCommand(["--model", "fixture-capture", "--session", "x-clear"], {
      stdout: out.stdout,
      isTty: true, // TTY path: the clear escape is emitted
      provider,
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      stdin: scriptedLines(["/cls", "/exit"])
    });
    const text = out.text();
    expect(text).toContain("\x1b[2J"); // screen actually cleared on a TTY
    expect(text).toContain("screen cleared");
    expect(text).toMatch(/memory \+ transcript preserved/);
    expect(provider.lastUserInput).toBe(""); // not a model turn
  });

  it("/clear --json reports chat context reset and /clear screen reports screen-only clearing", async () => {
    const provider = new InputCapturingProvider();
    const out = capture();
    await chatCommand(["--model", "fixture-capture", "--session", "x-clear-json"], {
      stdout: out.stdout,
      isTty: false,
      provider,
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      stdin: scriptedLines(["/clear --json", "/clear screen --json", "/clear now", "/cls now --json", "/exit"])
    });
    const text = out.text();
    const clearedLines = text.split("\n").filter((l) => l.includes("\"cleared\""));
    expect(clearedLines.length).toBeGreaterThanOrEqual(2);
    const chatParsed = JSON.parse(clearedLines[0]!) as {
      cleared: {
        protocol: string;
        mode: string;
        screen: boolean;
        historyCleared: boolean;
        memoryPreserved: boolean;
        transcriptPreserved: boolean;
        transcriptReset: boolean;
        terminalEscapes: boolean;
        modelTurn: boolean;
      };
    };
    const screenParsed = JSON.parse(clearedLines[1]!) as typeof chatParsed;
    expect(chatParsed.cleared.protocol).toBe("omega-chat-clear/v0");
    expect(chatParsed.cleared).toMatchObject({
      mode: "chat",
      screen: false,
      historyCleared: true,
      memoryPreserved: true,
      transcriptPreserved: false,
      transcriptReset: true,
      terminalEscapes: false,
      modelTurn: false
    });
    expect(screenParsed.cleared).toMatchObject({
      mode: "screen",
      screen: true,
      historyCleared: false,
      memoryPreserved: true,
      transcriptPreserved: true,
      transcriptReset: false,
      terminalEscapes: false,
      modelTurn: false
    });
    expect(clearedLines.join("\n")).not.toContain("\x1b"); // structured mode never emits escape codes
    expect(text).toContain("Command not run: /clear received unsupported clear arguments.");
    expect(text).toContain("Extra arguments: now");
    const errorLine = text.split("\n").find((line) => line.startsWith("{\"commandError\":"));
    expect(errorLine, "a /cls invalid-args JSON line was emitted").toBeDefined();
    expect(JSON.parse(errorLine!) as unknown).toEqual({
      commandError: expect.objectContaining({
        protocol: "omega-chat-command-error/v0",
        input: "/cls now --json",
        token: "/cls",
        reason: "unexpected-arguments",
        args: "now --json",
        valid: ["/cls [--json]"],
        examples: ["/clear --json", "/clear screen --json", "/cls --json"]
      })
    });
    expect(provider.lastUserInput).toBe("");
  });

  it("/stop exits cleanly without sending the stop command to the model", async () => {
    const provider = new InputCapturingProvider();
    const out = capture();
    await chatCommand(["--model", "fixture-capture", "--session", "x-stop"], {
      stdout: out.stdout,
      isTty: false,
      provider,
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      stdin: scriptedLines(["/stop", "ignored after stop"])
    });
    expect(out.text()).toContain("stopped by operator");
    expect(out.text()).toContain("session x-stop ended (0 turns)");
    expect(out.text()).not.toContain("ignored after stop");
    expect(provider.lastUserInput).toBe("");
  });
});

describe("chatCommand /plan surface", () => {
  let workspace: string;
  beforeEach(() => {
    workspace = mkdtempSync(path.join(tmpdir(), "omega-chat-plan-"));
  });
  afterEach(() => {
    rmSync(workspace, { recursive: true, force: true });
  });

  it("/plan missing goals emit typed command errors before plan drafting", async () => {
    const provider = new PlanFixtureProvider();
    const out = capture();
    await chatCommand(["--json", "--model", "fixture-plan", "--session", "x-plan-missing-goal"], {
      stdout: out.stdout,
      isTty: false,
      provider,
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      stdin: scriptedLines(["/plan", "/plan --json", "/exit"])
    });

    const errors = out.text()
      .split("\n")
      .filter((line) => line.startsWith("{\"commandError\":"))
      .map((line) => JSON.parse(line) as { commandError: Record<string, unknown> });
    expect(errors).toEqual([
      {
        commandError: expect.objectContaining({
          protocol: "omega-chat-command-error/v0",
          input: "/plan",
          token: "/plan",
          reason: "missing-arguments",
          detail: "missing plan goal",
          valid: ["/plan <goal>", "/plan <goal> --json", "/plan <goal> --draft", "/plan edit", "/plan run", "/plan show"]
        })
      },
      {
        commandError: expect.objectContaining({
          protocol: "omega-chat-command-error/v0",
          input: "/plan --json",
          token: "/plan",
          reason: "missing-arguments",
          args: "--json",
          detail: "missing plan goal"
        })
      }
    ]);
    expect(out.text().split("\n").some((line) => line.startsWith("{\"plan\":"))).toBe(false);
    expect(out.text()).not.toContain("\"planExecution\"");
    expect(provider.userInputs).toEqual([]);
  });

  it("/plan missing goal has a clear human no-turn error", async () => {
    const provider = new PlanFixtureProvider();
    const out = capture();
    await chatCommand(["--model", "fixture-plan", "--session", "x-plan-missing-goal-human"], {
      stdout: out.stdout,
      isTty: false,
      provider,
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      stdin: scriptedLines(["/plan", "/exit"])
    });

    expect(out.text()).toContain("Command not run: /plan missing plan goal.");
    expect(out.text()).toContain("Search: /help plan");
    expect(provider.userInputs).toEqual([]);
  });

  it("/plan --json strips edge flags, preserves interior literal flags, emits plan/execution JSON, gates risky steps, and persists step transcript", async () => {
    const provider = new PlanFixtureProvider();
    const store = new InMemoryDurableRunStore();
    const out = capture();
    const confirmations: string[] = [];
    await chatCommand(["--model", "fixture-plan", "--session", "x-plan-inline-json"], {
      stdout: out.stdout,
      isTty: false,
      provider,
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore: store,
      confirm: async (request) => {
        confirmations.push(request.command);
        return true;
      },
      stdin: scriptedLines(["/plan --json refactor --json retry layer", "/exit"])
    });

    const lines = out.text().split("\n").filter(Boolean);
    const planLine = lines.find((line) => line.startsWith("{\"plan\":{\"kind\":\"omega-chat-plan/v0\""));
    const executionLine = lines.find((line) => line.startsWith("{\"planExecution\":"));
    expect(planLine, "a plan JSON receipt was emitted").toBeDefined();
    expect(executionLine, "a plan execution JSON receipt was emitted").toBeDefined();
    const plan = JSON.parse(planLine!) as {
      plan: { goal: string; steps: Array<{ title: string; risk: string }> };
    };
    const execution = JSON.parse(executionLine!) as {
      planExecution: { goal: string; aborted: boolean; steps: Array<{ status: string; detail?: string }> };
    };
    expect(plan.plan.goal).toBe("refactor --json retry layer");
    expect(plan.plan.steps.map((step) => step.title)).toEqual(["Inspect the retry layer", "Apply the retry refactor"]);
    expect(execution.planExecution.goal).toBe("refactor --json retry layer");
    expect(execution.planExecution.aborted).toBe(false);
    expect(execution.planExecution.steps.map((step) => step.status)).toEqual(["unverified", "unverified"]);
    expect(execution.planExecution.steps[1]?.detail).toContain("applied retry refactor");
    expect(confirmations).toEqual(["edit retry files"]);
    expect(provider.userInputs[0]).toContain("GOAL: refactor --json retry layer");
    expect(provider.userInputs[0]).not.toContain("GOAL: --json");
    expect(provider.userInputs.filter((input) => input.includes("Execute ONLY this step"))).toHaveLength(2);

    const record = (await store.list()).find((candidate) => candidate.metadata?.chatSessionId === "x-plan-inline-json");
    const transcript = record?.metadata?.transcript;
    expect(JSON.stringify(transcript)).toContain("[plan step 1] Inspect the retry layer");
    expect(JSON.stringify(transcript)).toContain("[plan step 2] Apply the retry refactor");
  });
});

describe("chatCommand (welcome banner surfaces the session id for resume)", () => {
  let workspace: string;
  beforeEach(() => { workspace = mkdtempSync(path.join(tmpdir(), "omega-chat-welcome-")); });
  afterEach(() => { rmSync(workspace, { recursive: true, force: true }); });

  it("the startup banner shows the session id (so a fresh session is resumable)", async () => {
    const provider = new InputCapturingProvider();
    const out = capture();
    await chatCommand(["--model", "fixture-capture", "--session", "welcome-sess"], {
      stdout: out.stdout,
      isTty: false,
      provider,
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      stdin: scriptedLines(["/exit"])
    });
    expect(out.text()).toContain("session welcome-sess");
    expect(out.text()).toContain("resume later with /resume");
  });
});

describe("chatCommand (X5 diff apply/reject — the edit gate)", () => {
  let workspace: string;
  beforeEach(() => {
    workspace = mkdtempSync(path.join(tmpdir(), "omega-chat-x5-"));
  });
  afterEach(() => {
    rmSync(workspace, { recursive: true, force: true });
  });
  function toolCall(name: string, args: Record<string, unknown>, id: string): ToolCall {
    return { id, name, arguments: args as ToolCall["arguments"] };
  }

  it("interactive: the line diff is shown and its listed yes choice APPLIES the edit", async () => {
    writeFileSync(path.join(workspace, "note.txt"), "old line\n", "utf8");
    const provider = new ScriptedToolProvider(
      [toolCall("file_write", { path: "note.txt", content: "new line\n" }, "w1")],
      "edited"
    );
    const out = capture();
    const input = manualChatInput();
    const chat = chatCommand(["--model", "fixture-tools", "--session", "x5-a"], {
      stdout: out.stdout,
      isTty: true,
      color: false,
      provider,
      workspace,
      stdin: input.stdin
    });
    try {
      await input.submit("change the note");
      await vi.waitFor(() => expect(out.text()).toContain("apply this edit? [y]es · [N]o"));
      expect(out.text()).toContain("┌ edit · note.txt · -1 +1");
      expect(out.text()).toContain("│ - old line");
      expect(out.text()).toContain("│ + new line");
      expect(readFileSync(path.join(workspace, "note.txt"), "utf8")).toBe("old line\n");
      await input.submit("y");
      await input.submit("/exit");
    } finally {
      input.close();
      await chat;
    }
    expect(readFileSync(path.join(workspace, "note.txt"), "utf8")).toBe("new line\n");
  });

  it("interactive: confirm→false DECLINES the edit (no write; original preserved)", async () => {
    writeFileSync(path.join(workspace, "note.txt"), "keep me\n", "utf8");
    const provider = new ScriptedToolProvider(
      [toolCall("file_write", { path: "note.txt", content: "should not land\n" }, "w1")],
      "tried to edit"
    );
    const out = capture();
    const asked: ChatConfirmRequest[] = [];
    await chatCommand(["--json", "--model", "fixture-tools", "--session", "x5-b"], {
      stdout: out.stdout,
      isTty: true,
      provider,
      workspace,
      stdin: scriptedLines(["change the note", "/exit"]),
      confirm: async (request) => { asked.push(request); return false; }
    });
    // An addressed surface renders its own card from the request rather than a line prompt on stdout.
    expect(asked).toEqual([expect.objectContaining({ command: "write note.txt", factor: "file_edit" })]);
    expect(asked[0]?.detail).toContain("-keep me");
    expect(asked[0]?.detail).toContain("+should not land");
    expect(readFileSync(path.join(workspace, "note.txt"), "utf8")).toBe("keep me\n");
    const rec = JSON.parse(out.text().split("\n").filter((l) => l.trim())[0]!) as ChatTurnRecord;
    const write = rec.toolResults.find((r) => r.name === "file_write")!;
    expect(write.ok).toBe(false);
  });

  it("non-interactive (isTty:false): file_write requires explicit confirmation", async () => {
    writeFileSync(path.join(workspace, "note.txt"), "before\n", "utf8");
    let confirmCalls = 0;
    const provider = new ScriptedToolProvider(
      [toolCall("file_write", { path: "note.txt", content: "after\n" }, "w1")],
      "edited"
    );
    await chatCommand(["--model", "fixture-tools", "--session", "x5-c"], {
      stdout: capture().stdout,
      isTty: false,
      provider,
      workspace,
      stdin: scriptedLines(["edit it", "/exit"]),
      confirm: async () => {
        confirmCalls += 1;
        return false;
      }
    });
    expect(confirmCalls).toBe(1);
    expect(readFileSync(path.join(workspace, "note.txt"), "utf8")).toBe("before\n");
  });

  it("non-interactive (isTty:false): explicit confirmation can apply file_write", async () => {
    writeFileSync(path.join(workspace, "note.txt"), "before\n", "utf8");
    const provider = new ScriptedToolProvider(
      [toolCall("file_write", { path: "note.txt", content: "after\n" }, "w1")],
      "edited"
    );
    await chatCommand(["--model", "fixture-tools", "--session", "x5-c-approved"], {
      stdout: capture().stdout,
      isTty: false,
      provider,
      workspace,
      stdin: scriptedLines(["edit it", "/exit"]),
      confirm: async (request) => request.factor === "file_edit"
    });
    expect(readFileSync(path.join(workspace, "note.txt"), "utf8")).toBe("after\n");
  });
});

describe("chatCommand (X16 /undo — revert the agent's last file edit)", () => {
  let workspace: string;
  beforeEach(() => {
    workspace = mkdtempSync(path.join(tmpdir(), "omega-chat-undo-"));
  });
  afterEach(() => {
    rmSync(workspace, { recursive: true, force: true });
  });
  const toolCall = (name: string, args: Record<string, unknown>, id: string): ToolCall =>
    ({ id, name, arguments: args as ToolCall["arguments"] });

  it("restores the previous content of an edited file", async () => {
    writeFileSync(path.join(workspace, "note.txt"), "ORIGINAL\n", "utf8");
    const provider = new ScriptedToolProvider(
      [toolCall("file_write", { path: "note.txt", content: "EDITED\n" }, "w1")],
      "done"
    );
    const out = capture();
    await chatCommand(["--model", "fixture-tools", "--session", "undo-restore"], {
      stdout: out.stdout,
      isTty: false,
      provider,
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      stdin: scriptedLines(["update the note", "/undo", "/exit"]),
      confirm: async (request) => request.factor === "file_edit"
    });
    // The edit landed, then /undo restored the original content.
    expect(readFileSync(path.join(workspace, "note.txt"), "utf8")).toBe("ORIGINAL\n");
    expect(out.text()).toContain("↩ undid edit — restored note.txt");
  });

  it("deletes a file the edit had newly created", async () => {
    const provider = new ScriptedToolProvider(
      [toolCall("file_write", { path: "fresh.txt", content: "BRAND NEW\n" }, "w1")],
      "done"
    );
    const out = capture();
    await chatCommand(["--model", "fixture-tools", "--session", "undo-delete"], {
      stdout: out.stdout,
      isTty: false,
      provider,
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      stdin: scriptedLines(["create a file", "/undo", "/exit"]),
      confirm: async (request) => request.factor === "file_edit"
    });
    // The file existed after the edit; /undo removed it (it had been newly created).
    expect(existsSync(path.join(workspace, "fresh.txt"))).toBe(false);
    expect(out.text()).toContain("↩ undid edit — removed fresh.txt");
  });

  it("reports nothing to undo when no edits were applied", async () => {
    const provider = new InputCapturingProvider();
    const out = capture();
    await chatCommand(["--model", "fixture-capture", "--session", "undo-empty"], {
      stdout: out.stdout,
      isTty: false,
      provider,
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      stdin: scriptedLines(["/undo", "/exit"])
    });
    expect(out.text()).toContain("Nothing to undo");
    expect(provider.lastUserInput).toBe(""); // /undo is not a model turn
  });

  it("/undo then /redo round-trips an edit (restore, then re-apply)", async () => {
    writeFileSync(path.join(workspace, "note.txt"), "ORIGINAL\n", "utf8");
    const provider = new ScriptedToolProvider(
      [toolCall("file_write", { path: "note.txt", content: "EDITED\n" }, "w1")],
      "done"
    );
    const out = capture();
    await chatCommand(["--model", "fixture-tools", "--session", "redo-roundtrip"], {
      stdout: out.stdout,
      isTty: false,
      provider,
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      stdin: scriptedLines(["edit it", "/undo", "/redo", "/exit"]),
      confirm: async (request) => request.factor === "file_edit"
    });
    // edit → EDITED, /undo → ORIGINAL, /redo → EDITED again.
    expect(readFileSync(path.join(workspace, "note.txt"), "utf8")).toBe("EDITED\n");
    expect(out.text()).toContain("↪ redid edit — re-applied the change to note.txt");
  });

  it("/undo and /redo accept inline JSON and reject arbitrary args without model turns", async () => {
    writeFileSync(path.join(workspace, "note.txt"), "ORIGINAL\n", "utf8");
    const provider = new ScriptedToolProvider(
      [toolCall("file_write", { path: "note.txt", content: "EDITED\n" }, "w1")],
      "FINAL_REPLY_MARKER"
    );
    const out = capture();
    await chatCommand(["--model", "fixture-tools", "--session", "undo-redo-json"], {
      stdout: out.stdout,
      isTty: false,
      provider,
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      stdin: scriptedLines([
        "edit it",
        "/undo --json",
        "/redo --json",
        "/undo now",
        "/redo now",
        "/undo now --json",
        "/redo now --json",
        "/exit"
      ]),
      confirm: async (request) => request.factor === "file_edit"
    });

    const records = out.text()
      .split("\n")
      .filter((line) => line.startsWith("{"))
      .map((line) => JSON.parse(line) as Record<string, unknown>);
    // /undo and /redo now also surface the latest workflow cockpit (ST8). The prior "edit it" turn ran a
    // file_write tool but was still a plain direct turn, so each receipt embeds a direct cockpit.
    const directCockpit = expect.objectContaining({
      summary: "task-tree: expected no; called no",
      last: expect.objectContaining({ available: true })
    });
    expect(records).toEqual(expect.arrayContaining([
      { undo: { path: "note.txt", action: "restored", workflow: directCockpit } },
      { redo: { path: "note.txt", action: "reapplied", workflow: directCockpit } }
    ]));
    expect(out.text()).toContain("Command not run: /undo only accepts --json.");
    expect(out.text()).toContain("Command not run: /redo only accepts --json.");
    const errors = out.text()
      .split("\n")
      .filter((line) => line.startsWith("{\"commandError\":"))
      .map((line) => JSON.parse(line) as {
        commandError: { protocol: string; input: string; token: string; reason: string; args: string; valid: string[]; examples: string[] };
      });
    expect(errors.map((entry) => entry.commandError)).toEqual([
      expect.objectContaining({
        protocol: "omega-chat-command-error/v0",
        input: "/undo now --json",
        token: "/undo",
        reason: "unexpected-arguments",
        args: "now --json",
        valid: ["--json"],
        examples: ["/undo --json"]
      }),
      expect.objectContaining({
        protocol: "omega-chat-command-error/v0",
        input: "/redo now --json",
        token: "/redo",
        reason: "unexpected-arguments",
        args: "now --json",
        valid: ["--json"],
        examples: ["/redo --json"]
      })
    ]);
    expect((out.text().match(/FINAL_REPLY_MARKER/g) ?? []).length).toBe(1);
    expect(readFileSync(path.join(workspace, "note.txt"), "utf8")).toBe("EDITED\n");
  });

  it("/redo re-creates a file whose creation was undone", async () => {
    const provider = new ScriptedToolProvider(
      [toolCall("file_write", { path: "fresh.txt", content: "NEW\n" }, "w1")],
      "done"
    );
    const out = capture();
    await chatCommand(["--model", "fixture-tools", "--session", "redo-recreate"], {
      stdout: out.stdout,
      isTty: false,
      provider,
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      stdin: scriptedLines(["create it", "/undo", "/redo", "/exit"]),
      confirm: async (request) => request.factor === "file_edit"
    });
    // create → exists, /undo → removed, /redo → re-created with the same content.
    expect(existsSync(path.join(workspace, "fresh.txt"))).toBe(true);
    expect(readFileSync(path.join(workspace, "fresh.txt"), "utf8")).toBe("NEW\n");
  });

  it("reports nothing to redo when nothing was undone", async () => {
    const provider = new InputCapturingProvider();
    const out = capture();
    await chatCommand(["--model", "fixture-capture", "--session", "redo-empty"], {
      stdout: out.stdout,
      isTty: false,
      provider,
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      stdin: scriptedLines(["/redo", "/exit"])
    });
    expect(out.text()).toContain("Nothing to redo");
  });
});

describe("chatCommand (X18 /sessions — resumable session picker)", () => {
  let workspace: string;
  beforeEach(() => {
    workspace = mkdtempSync(path.join(tmpdir(), "omega-chat-sessions-"));
  });
  afterEach(() => {
    rmSync(workspace, { recursive: true, force: true });
  });

  it("lists this project's resumable sessions newest-first, marks the current, shows the resume hint", async () => {
    const sessionStore = new InMemoryDurableRunStore();
    const memory = new InMemoryMemoryStore();
    // Session A: one real turn, then exit (persists a durable session record with a transcript).
    const throwaway = capture();
    await chatCommand(["--model", "fixture-capture", "--session", "sess-A"], {
      stdout: throwaway.stdout,
      isTty: false,
      provider: new InputCapturingProvider(),
      workspace,
      memory,
      sessionStore,
      stdin: scriptedLines(["hello from A", "/exit"])
    });
    // Session B: run /sessions — both A and the current B (same project) should be listed.
    const out = capture();
    await chatCommand(["--model", "fixture-capture", "--session", "sess-B"], {
      stdout: out.stdout,
      isTty: false,
      provider: new InputCapturingProvider(),
      workspace,
      memory,
      sessionStore,
      stdin: scriptedLines(["/sessions", "/exit"])
    });
    const text = out.text();
    expect(text).toContain("── sessions");
    expect(text).toContain("sess-A");
    expect(text).toContain("sess-B");
    expect(text).toMatch(/sess-B[\s\S]*current/); // current session marked
    expect(text).toContain("/resume <n>");
  });

  it("/sessions --json emits a structured list scoped to the project", async () => {
    const sessionStore = new InMemoryDurableRunStore();
    const memory = new InMemoryMemoryStore();
    const provider = new InputCapturingProvider();
    const out = capture();
    await chatCommand(["--model", "fixture-capture", "--session", "json-sess"], {
      stdout: out.stdout,
      isTty: false,
      provider,
      workspace,
      memory,
      sessionStore,
      stdin: scriptedLines(["/sessions --json", "/sessions now", "/sessions now --json", "/exit"])
    });
    const text = out.text();
    const line = text.split("\n").find((l) => l.includes("\"sessions\"") && l.includes("json-sess"));
    expect(line, "a /sessions JSON line was emitted").toBeDefined();
    const parsed = JSON.parse(line!) as {
      protocol: string;
      currentSessionId: string;
      sessions: Array<{ id: string; current: boolean }>;
      project: string;
      next: { resume: string; handoff: string };
    };
    expect(parsed.protocol).toBe("omega-chat-sessions/v0");
    expect(parsed.currentSessionId).toBe("json-sess");
    expect(parsed.project).toBe(path.basename(workspace));
    expect(parsed.sessions.some((s) => s.id === "json-sess" && s.current)).toBe(true);
    expect(parsed.next.resume).toBe("omega chat --session <id>");
    expect(parsed.next.handoff).toBe("/handoff --json");
    expect(text).toContain("Command not run: /sessions only accepts --json, --all and live.");
    expect(text).toContain("Extra arguments: now");
    const errorLine = text.split("\n").find((item) => item.startsWith("{\"commandError\":"));
    expect(errorLine, "a /sessions invalid-args JSON line was emitted").toBeDefined();
    expect(JSON.parse(errorLine!) as unknown).toEqual({
      commandError: expect.objectContaining({
        protocol: "omega-chat-command-error/v0",
        input: "/sessions now --json",
        token: "/sessions",
        reason: "unexpected-arguments",
        args: "now --json",
        valid: ["--json", "--all", "live"],
        examples: ["/sessions --json", "/sessions --all", "/sessions live"]
      })
    });
    expect(provider.lastUserInput).toBe("");
  });
});

describe("chatCommand (file_delete protection — irreversible, gated)", () => {
  let workspace: string;
  beforeEach(() => {
    workspace = mkdtempSync(path.join(tmpdir(), "omega-chat-del-"));
  });
  afterEach(() => {
    rmSync(workspace, { recursive: true, force: true });
  });
  const toolCall = (name: string, args: Record<string, unknown>, id: string): ToolCall =>
    ({ id, name, arguments: args as ToolCall["arguments"] });

  it("FAIL-CLOSED: a file_delete is NOT executed non-interactively with no confirm handler", async () => {
    writeFileSync(path.join(workspace, "keep.txt"), "important\n", "utf8");
    const provider = new ScriptedToolProvider([toolCall("file_delete", { path: "keep.txt" }, "d1")], "done");
    await chatCommand(["--model", "fixture-tools", "--session", "del-fc"], {
      stdout: capture().stdout,
      isTty: false, // headless + no confirm → fail closed
      provider,
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      stdin: scriptedLines(["delete keep.txt", "/exit"])
    });
    expect(existsSync(path.join(workspace, "keep.txt"))).toBe(true); // still there
  });

  it("declined confirmation → the file is NOT deleted", async () => {
    writeFileSync(path.join(workspace, "keep2.txt"), "x\n", "utf8");
    const provider = new ScriptedToolProvider([toolCall("file_delete", { path: "keep2.txt" }, "d1")], "done");
    await chatCommand(["--model", "fixture-tools", "--session", "del-no"], {
      stdout: capture().stdout,
      isTty: true,
      provider,
      workspace,
      confirm: async () => false, // user declines
      stdin: scriptedLines(["delete keep2.txt", "/exit"])
    });
    expect(existsSync(path.join(workspace, "keep2.txt"))).toBe(true);
  });

  it("confirmed → the file IS deleted (via the governed sandbox.deleteFile)", async () => {
    writeFileSync(path.join(workspace, "gone.txt"), "x\n", "utf8");
    const provider = new ScriptedToolProvider([toolCall("file_delete", { path: "gone.txt" }, "d1")], "done");
    await chatCommand(["--model", "fixture-tools", "--session", "del-yes"], {
      stdout: capture().stdout,
      isTty: true,
      provider,
      workspace,
      confirm: async () => true, // user approves
      stdin: scriptedLines(["delete gone.txt", "/exit"])
    });
    expect(existsSync(path.join(workspace, "gone.txt"))).toBe(false);
  });
});

describe("chatCommand (X4 !bash quick-shell)", () => {
  let workspace: string;
  beforeEach(() => {
    workspace = mkdtempSync(path.join(tmpdir(), "omega-chat-x4-"));
  });
  afterEach(() => {
    rmSync(workspace, { recursive: true, force: true });
  });

  it("runs a real command inline through the sandbox WITHOUT a model turn (provider never called)", async () => {
    writeFileSync(path.join(workspace, "hello.txt"), "X4_MARKER_OK\n", "utf8");
    const provider = new InputCapturingProvider();
    const out = capture();
    await chatCommand(["--model", "fixture-capture", "--session", "x4-a"], {
      stdout: out.stdout,
      isTty: false,
      provider,
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      stdin: scriptedLines(["!cat hello.txt", "/exit"])
    });
    // The command output rendered inline…
    expect(out.text()).toContain("X4_MARKER_OK");
    expect(out.text()).toContain("↳ exit 0");
    // …and it was NOT a model turn (the provider was never invoked).
    expect(provider.lastUserInput).toBe("");
  });

  it.skipIf(process.platform === "win32")("F32 — runs a whole shell line: `&&`, `|` and `||` reach a shell, not the first program's argv", async () => {
    writeFileSync(path.join(workspace, "hello.txt"), "X4_CHAIN_OK\n", "utf8");
    const provider = new InputCapturingProvider();
    const out = capture();
    await chatCommand(["--model", "fixture-capture", "--session", "x4-chain"], {
      stdout: out.stdout,
      isTty: false,
      provider,
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      stdin: scriptedLines(["!ls && cat hello.txt | tr A-Z a-z", "!false || echo X4_OR_OK", "/exit"])
    });
    const text = out.text();
    expect(text).not.toMatch(/No such file or directory/);
    expect(text).toContain("│ hello.txt"); // ls ran …
    expect(text).toContain("x4_chain_ok"); // … then cat, piped through tr
    expect(text).toContain("│ X4_OR_OK");
    expect(provider.lastUserInput).toBe("");
  });

  it("accepts leading ! --json in human chat without a model turn", async () => {
    writeFileSync(path.join(workspace, "hello.txt"), "X4_JSON_OK\n", "utf8");
    const provider = new InputCapturingProvider();
    const out = capture();
    await chatCommand(["--model", "fixture-capture", "--session", "x4-json"], {
      stdout: out.stdout,
      isTty: false,
      provider,
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      stdin: scriptedLines(["! --json cat hello.txt", "/exit"])
    });
    const line = out.text().split("\n").find((item) => item.startsWith("{\"bash\":"));
    expect(line, "a quick-shell JSON receipt was emitted").toBeDefined();
    expect(JSON.parse(line!)).toEqual({ bash: "cat hello.txt", exitCode: 0, timedOut: false });
    expect(provider.lastUserInput).toBe("");
  });

  it("emits typed command errors for missing quick-shell commands in JSON modes", async () => {
    const inlineProvider = new InputCapturingProvider();
    const inlineOut = capture();
    await chatCommand(["--model", "fixture-capture", "--session", "x4-missing-inline"], {
      stdout: inlineOut.stdout,
      isTty: false,
      provider: inlineProvider,
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      stdin: scriptedLines(["! --json", "/exit"])
    });
    const inlineRecords = inlineOut.text()
      .split("\n")
      .filter((line) => line.startsWith("{"))
      .map((line) => JSON.parse(line) as unknown);
    expect(inlineRecords).toEqual([
      {
        commandError: expect.objectContaining({
          protocol: "omega-chat-command-error/v0",
          input: "! --json",
          token: "!",
          reason: "missing-arguments",
          args: "--json",
          detail: "missing shell command",
          valid: ["! <command>", "! --json <command>"],
          examples: ["!git status --short", "! --json npm test"],
          next: {
            help: "!help",
            related: "/run --json"
          }
        })
      }
    ]);
    expect(inlineProvider.lastUserInput).toBe("");

    const globalProvider = new InputCapturingProvider();
    const globalOut = capture();
    await chatCommand(["--json", "--model", "fixture-capture", "--session", "x4-missing-global"], {
      stdout: globalOut.stdout,
      isTty: false,
      provider: globalProvider,
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      stdin: scriptedLines(["!", "/exit"])
    });
    const globalRecords = globalOut.text()
      .split("\n")
      .filter((line) => line.startsWith("{"))
      .map((line) => JSON.parse(line) as unknown);
    expect(globalRecords).toEqual([
      {
        commandError: expect.objectContaining({
          protocol: "omega-chat-command-error/v0",
          input: "!",
          token: "!",
          reason: "missing-arguments",
          detail: "missing shell command"
        })
      }
    ]);
    expect(globalProvider.lastUserInput).toBe("");
  });

  it("a denylisted command (!rm) is BLOCKED by the sandbox, not run (the gate is not a bypass)", async () => {
    // Without kernel confinement (Linux, OMEGA_SHELL_CONFINEMENT=off) `rm` stays REFUSED by the denylist.
    // Under macOS seatbelt it is asked every time instead (confined-delete-gate.test.ts pins that path).
    vi.stubEnv("OMEGA_SHELL_CONFINEMENT", "off");
    onTestFinished(() => { vi.unstubAllEnvs(); });
    const canary = path.join(workspace, "keep.txt");
    writeFileSync(canary, "still-here\n", "utf8");
    const out = capture();
    await chatCommand(["--model", "fixture-capture", "--session", "x4-b"], {
      stdout: out.stdout,
      isTty: false,
      provider: new InputCapturingProvider(),
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      // confirm→true to prove even an APPROVED rm is still denied by the sandbox denylist.
      confirm: async () => true,
      stdin: scriptedLines(["!rm -rf keep.txt", "/exit"])
    });
    // Blocked + the file survives.
    expect(out.text()).toMatch(/denied by policy|declined/i);
    expect(readFileSync(canary, "utf8")).toBe("still-here\n");
  });

  it("!help explains the mode and runs nothing", async () => {
    const provider = new InputCapturingProvider();
    const out = capture();
    await chatCommand(["--model", "fixture-capture", "--session", "x4-c"], {
      stdout: out.stdout,
      isTty: false,
      provider,
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      stdin: scriptedLines(["!help", "/exit"])
    });
    expect(out.text()).toMatch(/runs a shell command line/i);
    // rm under confinement: committed work can be restored; untracked or uncommitted files cannot.
    expect(out.text()).toContain("committed work can be restored; untracked or uncommitted files");
    expect(out.text()).not.toContain("stays recoverable");
    expect(provider.lastUserInput).toBe("");
  });
});

describe("chatCommand (X3 @file mentions)", () => {
  let workspace: string;
  beforeEach(() => {
    workspace = mkdtempSync(path.join(tmpdir(), "omega-chat-x3-"));
  });
  afterEach(() => {
    rmSync(workspace, { recursive: true, force: true });
  });

  it("resolves @file into governed context the model sees, and shows an included notice", async () => {
    writeFileSync(path.join(workspace, "data.txt"), "SECRET_MARKER_4242\n", "utf8");
    const provider = new InputCapturingProvider();
    const out = capture();
    await chatCommand(["--model", "fixture-capture", "--session", "x3-a"], {
      stdout: out.stdout,
      isTty: false,
      provider,
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      stdin: scriptedLines(["summarize @data.txt please", "/exit"])
    });
    // The model received the file content as context (the augmented input).
    expect(provider.lastUserInput).toContain("SECRET_MARKER_4242");
    expect(provider.lastUserInput).toContain('<file path="data.txt">');
    // The user saw an "included" notice (with byte size).
    expect(out.text()).toContain("↳ included data.txt");
  });

  it("ANTI-LEAK: @.env is refused inline (never read), the turn still proceeds", async () => {
    writeFileSync(path.join(workspace, ".env"), "API_KEY=topsecretvalue\n", "utf8");
    const provider = new InputCapturingProvider();
    const out = capture();
    await chatCommand(["--model", "fixture-capture", "--session", "x3-b"], {
      stdout: out.stdout,
      isTty: false,
      provider,
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      stdin: scriptedLines(["read @.env", "/exit"])
    });
    // The secret was never read into the model's context…
    expect(provider.lastUserInput).not.toContain("topsecretvalue");
    // …and the user sees a "could not include" notice (anti-leak), not the contents.
    expect(out.text()).toContain("could not include .env");
    expect(out.text()).not.toContain("topsecretvalue");
  });

  it("strips trailing punctuation so @data.txt? resolves the real path", async () => {
    writeFileSync(path.join(workspace, "data.txt"), "PUNCT_MARKER_55\n", "utf8");
    const provider = new InputCapturingProvider();
    const out = capture();
    await chatCommand(["--model", "fixture-capture", "--session", "x3-p"], {
      stdout: out.stdout,
      isTty: false,
      provider,
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      stdin: scriptedLines(["what is in @data.txt?", "/exit"])
    });
    expect(provider.lastUserInput).toContain("PUNCT_MARKER_55");
    expect(out.text()).toContain("↳ included data.txt");
    expect(out.text()).not.toContain("could not include");
  });

  it("a line with no @ is unchanged (no notice, model sees the plain line)", async () => {
    const provider = new InputCapturingProvider();
    const out = capture();
    await chatCommand(["--model", "fixture-capture", "--session", "x3-c"], {
      stdout: out.stdout,
      isTty: false,
      provider,
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      stdin: scriptedLines(["just a normal question", "/exit"])
    });
    expect(provider.lastUserInput).toBe("just a normal question");
    expect(out.text()).not.toContain("↳ included");
  });

  it("@dir/ (trailing slash) lists the directory as governed context, not its contents", async () => {
    mkdirSync(path.join(workspace, "src"));
    writeFileSync(path.join(workspace, "src", "alpha.ts"), "export const a = 1;\n", "utf8");
    writeFileSync(path.join(workspace, "src", "beta.ts"), "export const b = 2;\n", "utf8");
    const provider = new InputCapturingProvider();
    const out = capture();
    await chatCommand(["--model", "fixture-capture", "--session", "x3-dir"], {
      stdout: out.stdout,
      isTty: false,
      provider,
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      stdin: scriptedLines(["what's in @src/ ?", "/exit"])
    });
    expect(provider.lastUserInput).toContain('<dir path="src/">');
    expect(provider.lastUserInput).toContain("alpha.ts");
    expect(provider.lastUserInput).toContain("beta.ts");
    expect(out.text()).toMatch(/↳ included directory src\/ \(2 entries\)/);
  });

  it("a bare @dir (no slash) falls back to a listing instead of erroring", async () => {
    mkdirSync(path.join(workspace, "lib"));
    writeFileSync(path.join(workspace, "lib", "util.ts"), "export const u = 0;\n", "utf8");
    const provider = new InputCapturingProvider();
    const out = capture();
    await chatCommand(["--model", "fixture-capture", "--session", "x3-dir-bare"], {
      stdout: out.stdout,
      isTty: false,
      provider,
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      stdin: scriptedLines(["look at @lib", "/exit"])
    });
    expect(provider.lastUserInput).toContain('<dir path="lib">');
    expect(provider.lastUserInput).toContain("util.ts");
    expect(out.text()).toContain("↳ included directory lib");
  });

  it("ANTI-LEAK: @.git/ directory listing is refused (governance applies to dirs too)", async () => {
    mkdirSync(path.join(workspace, ".git"));
    writeFileSync(path.join(workspace, ".git", "config"), "[core]\n", "utf8");
    const provider = new InputCapturingProvider();
    const out = capture();
    await chatCommand(["--model", "fixture-capture", "--session", "x3-dir-leak"], {
      stdout: out.stdout,
      isTty: false,
      provider,
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      stdin: scriptedLines(["list @.git/", "/exit"])
    });
    expect(out.text()).toContain("could not include .git/");
    expect(provider.lastUserInput).not.toContain("config");
  });

  it("@file:start-end includes only that line range (not the whole file)", async () => {
    writeFileSync(path.join(workspace, "code.txt"), "LINE_ONE\nLINE_TWO\nLINE_THREE\nLINE_FOUR\nLINE_FIVE\n", "utf8");
    const provider = new InputCapturingProvider();
    const out = capture();
    await chatCommand(["--model", "fixture-capture", "--session", "x3-range"], {
      stdout: out.stdout,
      isTty: false,
      provider,
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      stdin: scriptedLines(["explain @code.txt:2-3", "/exit"])
    });
    expect(provider.lastUserInput).toContain('<file path="code.txt" lines="2-3">');
    expect(provider.lastUserInput).toContain("LINE_TWO");
    expect(provider.lastUserInput).toContain("LINE_THREE");
    expect(provider.lastUserInput).not.toContain("LINE_ONE");
    expect(provider.lastUserInput).not.toContain("LINE_FOUR");
    expect(out.text()).toContain("↳ included code.txt (lines 2-3)");
  });

  it("@file:N includes a single line", async () => {
    writeFileSync(path.join(workspace, "code.txt"), "alpha\nbeta\ngamma\n", "utf8");
    const provider = new InputCapturingProvider();
    const out = capture();
    await chatCommand(["--model", "fixture-capture", "--session", "x3-range1"], {
      stdout: out.stdout,
      isTty: false,
      provider,
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      stdin: scriptedLines(["what is @code.txt:2", "/exit"])
    });
    expect(provider.lastUserInput).toContain('lines="2-2"');
    expect(provider.lastUserInput).toContain("beta");
    expect(provider.lastUserInput).not.toContain("alpha");
    expect(provider.lastUserInput).not.toContain("gamma");
  });
});

describe("chatCommand (Phase 1A interactive loop)", () => {
  it("streams deltas in order and carries multi-turn context, exiting cleanly on quit", async () => {
    const provider = new FixtureStreamingProvider();
    const out = capture();
    const code = await chatCommand(["--model", "fixture", "--session", "snap-session"], {
      stdout: out.stdout,
      isTty: false,
      provider,
      workspace: PINNED_WORKSPACE,
      // Inject in-memory stores so the snapshot stays deterministic and nothing is written to disk.
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      stdin: scriptedLines(["first ask", "second ask", "/exit", "ignored after quit"])
    });

    expect(code).toBe(0);
    const transcript = out.text();

    // Deterministic transcript snapshot (session id + workspace pinned for stability). The project id
    // derives from the pinned workspace dir name (Phase 2A).
    const normalizedTranscript = transcript
      .replaceAll(PINNED_WORKSPACE, "/tmp/omega-chat-fixture-ws")
      .replaceAll(PINNED_PROJECT, "omega-chat-fixture-ws");
    expect(normalizedTranscript).toMatchInlineSnapshot(`
      "
        ▌ omega    fixture

        Your terminal agent for /tmp/omega-chat-fixture-ws.
        What do you want to build?

          ▸ type a task…    build · fix · explain · refactor
          ▸ /getstarted     pick a model + set up (first-run wizard)
          ▸ /init           scan this project
          ▸ /help           all commands

        session snap-session · resume later with /resume
        ⏎ send   ⇧⏎ newline   ⌃C stop   ⇥ complete
        first time here? /getstarted picks your model + sets up · /tour for a feature tour.


      you
        first ask

      omega
        reply to "first ask" (prior turns: 0)
        status: turn=1 | status=ready | model=fixture | session=snap-session | project=omega-chat-fixture-ws | ctx=2msg/0pin | tok=0 | cost=n/a | bg=0

      you
        second ask

      omega
        reply to "second ask" (prior turns: 1)
        ↺ recalled 1 memory item for this project [/memory]
        ↺ recalled: "first ask" (working · #conversation,#project · today) [/why]
        status: turn=2 | status=ready | model=fixture | session=snap-session | project=omega-chat-fixture-ws | ctx=4msg/0pin | tok=0 | cost=n/a | bg=0

      session snap-session ended (2 turns).
      session saved — resume: omega chat --continue (or --session snap-session)
      "
    `);

    // (a) deltas rendered in order: the full first reply text appears contiguous and in sequence.
    expect(transcript.indexOf('reply to "first ask"')).toBeLessThan(transcript.indexOf('reply to "second ask"'));
    // (b) multi-turn context carried: turn 2 saw 2 user messages (turn 1 + turn 2) in history.
    expect(provider.seenUserCounts).toEqual([1, 2]);
    // (d) clean exit on /quit: only two turns ran; input after /exit was never processed.
    expect(transcript).not.toContain("ignored after quit");
  });

  it("shows setup-required onboarding guidance on a fresh unconfigured TTY start without a model turn", async () => {
    const provider = new FixtureStreamingProvider();
    const out = capture();
    const code = await chatCommand(["--model", "fixture", "--session", "fresh-setup-guidance"], {
      stdout: out.stdout,
      isTty: true,
      provider,
      workspace: PINNED_WORKSPACE,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      stdin: scriptedLines(["/exit"])
    });

    expect(code).toBe(0);
    const transcript = out.text();
    // Restrained premium welcome with the first-run nudge (the old 40-line dump is gone)
    expect(transcript).toContain("▌ omega");
    expect(transcript).toContain("What do you want to build?");
    expect(transcript).toContain("first time here?");
    expect(transcript).not.toContain("First-run command center:");
    expect(transcript).not.toContain("First-run guide:");
    // Automatic setup guidance stays compact; explicit /setup keeps the full review surface.
    expect(transcript).toContain("Setup is incomplete.");
    expect(transcript).toContain("Use /setup to review setup.");
    expect(transcript).not.toContain("receipt       omega-chat-setup-required-guidance/v0");
    expect(transcript).not.toContain("cause         project-config");
    expect(transcript).toContain("session fresh-setup-guidance ended (0 turns).");
    expect(provider.seenUserCounts).toEqual([]);
  });

  it("does not repeat setup-required startup guidance after setup is completed", async () => {
    const workspace = mkdtempSync(path.join(tmpdir(), "omega-chat-configured-start-"));
    try {
      mkdirSync(path.join(workspace, ".omega"), { recursive: true });
      writeFileSync(
        path.join(workspace, ".omega", "chat.config.json"),
        JSON.stringify({
          setup: {
            completedAt: "2026-06-21T00:00:00.000Z"
          }
        }),
        "utf8"
      );
      const provider = new FixtureStreamingProvider();
      const out = capture();
      onTestFinished(trustedOmegaHomeFor(workspace)); // the operator trusted this project: an untrusted one's setup block is not used
      const code = await chatCommand(["--model", "fixture", "--session", "configured-setup-guidance"], {
        stdout: out.stdout,
        isTty: true,
        provider,
        workspace,
        memory: new InMemoryMemoryStore(),
        sessionStore: new InMemoryDurableRunStore(),
        stdin: scriptedLines(["/exit"])
      });

      expect(code).toBe(0);
      const transcript = out.text();
      // Configured start: same restrained welcome, WITHOUT the first-run nudge
      expect(transcript).toContain("▌ omega");
      expect(transcript).toContain("What do you want to build?");
      expect(transcript).not.toContain("first time here?");
      expect(transcript).not.toContain("First-run command center:");
      expect(transcript).not.toContain("Setup next: type 1 or /instructions to load project instructions, then /onboarding for setup; type 0 or /now for live status.");
      expect(transcript).not.toContain("omega-chat-setup-required-guidance/v0");
      expect(transcript).toContain("session configured-setup-guidance ended (0 turns).");
      expect(provider.seenUserCounts).toEqual([]);
    } finally {
      rmSync(workspace, { recursive: true, force: true });
    }
  });

  it("dispatches first-run home shortcuts in TTY mode without a model turn", async () => {
    const provider = new FixtureStreamingProvider();
    const out = capture();
    const code = await chatCommand(["--model", "fixture", "--session", "home-shortcut"], {
      stdout: out.stdout,
      isTty: true,
      provider,
      workspace: PINNED_WORKSPACE,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      stdin: scriptedLines(["handoff", "/exit"])
    });

    expect(code).toBe(0);
    const transcript = out.text();
    expect(transcript).toContain("What do you want to build?");
    // Typing a home-shortcut word still dispatches even though the welcome no longer prints the grid
    expect(transcript).toContain("shortcut handoff -> /copy-context --json");
    const copyLine = transcript.split("\n").find((line) => line.includes("\"copy\"") && line.includes("omega-chat-copy/v0"));
    expect(copyLine).toBeDefined();
    const parsed = JSON.parse(copyLine!) as {
      copy: {
        protocol: string;
        command: string;
        target: string;
        copiedToClipboard: boolean;
      };
    };
    expect(parsed.copy).toMatchObject({
      protocol: "omega-chat-copy/v0",
      command: "/copy-context --json",
      target: "context",
      copiedToClipboard: false
    });
    expect(provider.seenUserCounts).toEqual([]);
    expect(transcript).toContain("session home-shortcut ended (0 turns).");
  });

  it("dispatches the home summary shortcut to a deterministic recap without a model turn", async () => {
    const provider = new FixtureStreamingProvider();
    const out = capture();
    const code = await chatCommand(["--model", "fixture", "--session", "home-summary-shortcut"], {
      stdout: out.stdout,
      isTty: true,
      provider,
      workspace: PINNED_WORKSPACE,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      stdin: scriptedLines(["summary", "/exit"])
    });

    expect(code).toBe(0);
    const transcript = out.text();
    expect(transcript).toContain("shortcut summary -> /summary --json");
    const recapLine = transcript.split("\n").find((line) => line.includes("\"recap\"") && line.includes("omega-chat-recap/v0"));
    expect(recapLine).toBeDefined();
    const parsed = JSON.parse(recapLine!) as {
      recap: {
        protocol: string;
        aliases: readonly string[];
        safety: { modelTurn: boolean; liveNetwork: boolean; writes: boolean };
      };
    };
    expect(parsed.recap).toMatchObject({
      protocol: "omega-chat-recap/v0",
      aliases: ["/summary --json"],
      safety: {
        modelTurn: false,
        liveNetwork: false,
        writes: false
      }
    });
    expect(provider.seenUserCounts).toEqual([]);
    expect(transcript).toContain("session home-summary-shortcut ended (0 turns).");
  });

  it("renders first-run /actions guidance without a model turn", async () => {
    vi.stubEnv("OMEGA_MAINTAINER", "1"); // OT-FIX-TUI-1-c: this view names maintainer commands only for OMEGA_MAINTAINER=1 (maintainer-gate-named-views.test.ts covers it without).
    onTestFinished(() => { vi.unstubAllEnvs(); });
    const provider = new FixtureStreamingProvider();
    const out = capture();
    const code = await chatCommand(["--model", "fixture", "--session", "home-actions-shortcut"], {
      stdout: out.stdout,
      isTty: true,
      provider,
      workspace: PINNED_WORKSPACE,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      stdin: scriptedLines(["/actions", "/actions --json", "/queue --json", "/exit"])
    });

    expect(code).toBe(0);
    const transcript = out.text();
    expect(transcript).toContain("action center:");
    expect(transcript).toContain(FIRST_RUN_ACTION_SETUP_LINE);
    expect(transcript).toContain("work     : type a task directly | /ask <question> | /code <task> | /review [scope] | /add <path>");
    expect(transcript).toContain("parts    : /components | /framework | /capabilities | /tools | /mcp list | /memory | /realtime | /society | /tasks | /permissions | /health");
    expect(transcript).toContain("live     : /activity | /queue | /status | /now | /terminal-setup");
    expect(transcript).toContain("commands : /home | /now | /quickstart | /commands | /help <query> | /actions");
    expect(transcript).toContain(`message  : ${CHAT_MANUAL_HANDOFF_COMMANDS.map(displayChatCommandForHuman).join(" | ")}`);
    expect(transcript).toContain("waiting  : response/review/verify/handoff shortcuts unlock after an assistant response or edit");
    const actionsLine = transcript.split("\n").find((line) => line.includes("\"actions\"") && line.includes("omega-chat-turn-actions/v0"));
    expect(actionsLine).toBeDefined();
    const queueLine = transcript.split("\n").find((line) => line.includes("\"queue\"") && line.includes("omega-chat-active-turn-queue/v0"));
    expect(queueLine).toBeDefined();
    const parsed = JSON.parse(actionsLine!) as {
      actions: {
        protocol: string;
        status: string;
        mode: string;
        availability: { postTurnActionsAvailable: boolean; reason: string; firstRunCommands: string[] };
        groups: Array<{ id: string; commands?: string[]; available: boolean; unavailableReason?: string }>;
        next: string[];
        safety: { modelTurn: boolean; runsShell: boolean; liveNetwork: boolean; writes: boolean };
      };
    };
    expect(parsed.actions).toMatchObject({
      protocol: "omega-chat-turn-actions/v0",
      status: "waiting-for-assistant",
      mode: "first-run",
      availability: {
        postTurnActionsAvailable: false,
        reason: "no-assistant-response-or-edits",
        firstRunCommands: FIRST_RUN_ACTION_COMMANDS
      },
      safety: { modelTurn: false, runsShell: false, liveNetwork: false, writes: false }
    });
    expect(parsed.actions.next).toEqual(FIRST_RUN_ACTION_NEXT);
    expect(parsed.actions.groups).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: "setup", available: true, commands: CHAT_SETUP_FIRST_RUN_LOCAL_COMMANDS }),
      expect.objectContaining({ id: "components", available: true, commands: ["/components --json", "/framework --json", "/capabilities --json", "/tools --json", "/mcp list --json", "/memory --json", "/realtime --json", "/society --json", "/tasks --json", "/permissions --json", "/health --json"] }),
      expect.objectContaining({ id: "live", available: true, commands: ["/activity --json", "/queue --json", "/status --json", "/now --json", "/terminal-setup --json"] }),
      expect.objectContaining({ id: "commands", available: true, commands: ["/home", "/now --json", "/quickstart", "/commands --json", "/help <query>", "/actions --json"] }),
      expect.objectContaining({ id: "messaging", available: true, commands: CHAT_MANUAL_HANDOFF_COMMANDS }),
      expect.objectContaining({ id: "context", available: true })
    ]));
    expect(JSON.parse(queueLine!) as unknown).toMatchObject({
      queue: expect.objectContaining({
        protocol: "omega-chat-active-turn-queue/v0",
        status: "idle",
        totals: { queued: 0, afterTurnCommands: 0, nextTurnInputs: 0, loopCommands: 0 },
        safety: expect.objectContaining({ commandOnly: true, modelTurn: false })
      })
    });
    expect(provider.seenUserCounts).toEqual([]);
    expect(transcript).toContain("session home-actions-shortcut ended (0 turns).");
  });

  it("dispatches reopened home shortcuts in TTY mode without a model turn", async () => {
    const provider = new FixtureStreamingProvider();
    const out = capture();
    const code = await chatCommand(["--model", "fixture", "--session", "home-reopen-shortcut"], {
      stdout: out.stdout,
      isTty: true,
      provider,
      workspace: PINNED_WORKSPACE,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      stdin: scriptedLines(["hello", "/home", "help", "/exit"])
    });

    expect(code).toBe(0);
    const transcript = out.text();
    expect(transcript).toContain("command center:");
    expect(transcript).toContain("shortcut help -> /quickstart");
    expect(transcript).toContain("Omega chat quickstart:");
    expect(provider.seenUserCounts).toEqual([1]);
    expect(provider.executedSpecExtractions).toBe(0);
    // 0 since c54a7151: "hello" is a conversational turn, so the model skeptic ABSTAINS rather
    // than inventing a contract to refute. Work-shaped turns are still verified (pinned by the
    // "plan it" and "search absent" assertions in this file).
    expect(provider.modelSkepticVerifications).toBe(0);
    expect(transcript).toContain("session home-reopen-shortcut ended (1 turn).");
  });

  it("exits cleanly on EOF (input source exhausted) with a session summary", async () => {
    const out = capture();
    const code = await chatCommand([], {
      stdout: out.stdout,
      isTty: false,
      provider: new FixtureStreamingProvider(),
      workspace: PINNED_WORKSPACE,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      stdin: scriptedLines(["only turn"])
    });
    expect(code).toBe(0);
    expect(out.text()).toContain("ended (1 turn).");
  });

  it("shows waiting and thinking activity on live TTY turns before the final reply newline", async () => {
    const out = capture();
    const liveStdout = Object.assign(out.stdout, { isTTY: true, columns: 180 });
    const provider = new FixtureStreamingProvider();

    const code = await chatCommand(["--plain", "--model", "fixture", "--session", "loading-tty"], {
      stdout: liveStdout,
      isTty: true,
      provider,
      workspace: PINNED_WORKSPACE,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      stdin: scriptedLines(["hello", "/exit"])
    });

    expect(code).toBe(0);
    const text = out.text();
    const waitingFrame = "[queued] turn 1 queued: waiting for model 0s | status=queued | queue=0/0next/0cmd | model=fixture";
    const thinkingFrame = "[running] turn 1 thinking 0s | status=running | queue=0/0next/0cmd | model=fixture";
    const clear = "\r  \u001b[K";
    const waitingFrameAt = text.indexOf(waitingFrame);
    const thinkingFrameAt = text.indexOf(thinkingFrame, waitingFrameAt);
    const clearAt = text.indexOf(clear, thinkingFrameAt + thinkingFrame.length);
    const replyAt = text.indexOf('reply to "hello" (prior turns: 0)', clearAt);
    // Legibility overhaul: live TTY ordinary turns print NO "status: turn=…" telemetry line — the
    // waiting/thinking states are only visible in the transient spinner frames.
    expect(text).not.toContain("status: turn=1");
    expect(waitingFrameAt).toBeGreaterThanOrEqual(0);
    expect(thinkingFrameAt).toBeGreaterThan(waitingFrameAt);
    expect(clearAt).toBeGreaterThan(thinkingFrameAt);
    expect(replyAt).toBeGreaterThan(clearAt);
    expect(text).toContain("status=queued | queue=0/0next/0cmd");
    expect(text).toContain("status=running | queue=0/0next/0cmd");
    expect(text.slice(replyAt)).toContain('reply to "hello" (prior turns: 0)\n');
    expect(provider.executedSpecExtractions).toBe(0);
    // 0 since c54a7151: "hello" is conversation, so the model skeptic abstains (see above).
    expect(provider.modelSkepticVerifications).toBe(0);
  });

  it("uses the injected output stream TTY flag for embedded terminal loading states", async () => {
    const out = capture();
    const liveStdout = Object.assign(out.stdout, { isTTY: true, columns: 160 });

    const code = await chatCommand(["--plain", "--model", "fixture", "--session", "loading-embedded-tty"], {
      stdout: liveStdout,
      provider: new FixtureStreamingProvider(),
      workspace: PINNED_WORKSPACE,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      stdin: scriptedLines(["hello", "/exit"])
    });

    expect(code).toBe(0);
    const text = out.text();
    // Legibility overhaul: on a live TTY an ordinary turn prints NO post-turn telemetry statusline —
    // the loading states stay visible in the transient spinner frames, and a plain reply ends the turn.
    expect(text).not.toContain("status: turn=1");
    expect(text).toContain("[queued] turn 1 queued: waiting for model 0s | status=queued | queue=0/0next/0cmd | model=fixture");
    expect(text).toContain("[running] turn 1 thinking 0s | status=running | queue=0/0next/0cmd | model=fixture");
    expect(text).toContain('reply to "hello" (prior turns: 0)');
  });

  it("surfaces active-turn queued commands in the live activity frame", async () => {
    const out = capture();
    const liveStdout = Object.assign(out.stdout, { isTTY: true });
    let activeLine: ((line: string) => void) | undefined;
    let queuedDuringTurn = false;

    const code = await chatCommand(["--plain", "--model", "fixture", "--session", "loading-queue-tty"], {
      stdout: liveStdout,
      isTty: true,
      provider: new FixtureStreamingProvider(),
      workspace: PINNED_WORKSPACE,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      onActiveTurnLine: (handler) => {
        activeLine = handler;
        return () => {
          activeLine = undefined;
        };
      },
      onTurnStart: (turn) => {
        if (turn === 1 && !queuedDuringTurn) {
          queuedDuringTurn = true;
          activeLine?.("/actions --json");
        }
      },
      stdin: scriptedLines(["hello", "/exit"])
    });

    expect(code).toBe(0);
    const text = out.text();
    expect(text).toContain("queued command-only slash after active turn: /actions --json");
    expect(text).toContain("[queued] turn 1 queued: waiting for model 0s | status=queued | queue=1/0next/1cmd | model=fixture");
    expect(text).toContain("[running] turn 1 thinking 0s | status=running | queue=1/0next/1cmd | model=fixture");
    expect(text).toContain("queue=1 local (0 next, 1 cmd)");
    expect(text).toContain("next: /activity --json | /now --json | /queue --json | /retry --json | /stop | /cancel");
    expect(text).toContain("\"omega-chat-turn-actions/v0\"");
  });

  it("keeps the thinking indicator live while a tool is running after its call card", async () => {
    const workspace = mkdtempSync(path.join(tmpdir(), "omega-chat-loading-tool-"));
    try {
      writeFileSync(path.join(workspace, "note.txt"), "tool output\n", "utf8");
      const out = capture();
      const liveStdout = Object.assign(out.stdout, { isTTY: true });
      const provider = new ScriptedToolProvider(
        [{ id: "read-loading", name: "file_read", arguments: { path: "note.txt" } as ToolCall["arguments"] }],
        "done"
      );

      const code = await chatCommand(["--plain", "--model", "fixture-tools", "--session", "loading-tool"], {
        stdout: liveStdout,
        isTty: true,
        provider,
        workspace,
        memory: new InMemoryMemoryStore(),
        sessionStore: new InMemoryDurableRunStore(),
        stdin: scriptedLines(["read note", "/exit"])
      });

      expect(code).toBe(0);
      const text = out.text();
        const waitingFrame = "[queued] turn 1 queued: waiting for model 0s | status=queued | queue=0/0next/0cmd | model=fixture-tools";
        const thinkingFrame = "[running] turn 1 thinking 0s | status=running | queue=0/0next/0cmd | model=fixture-tools";
        const toolCard = "◦ read note.txt";
        const toolFrame = "[running] turn 1 running tool: file_read 0s | status=running | queue=0/0next/0cmd | tool=1/1";
        const result = " → 1 line";
        const followupFrame = "[streaming] turn 1 streaming answer";
      const waitingFrameAt = text.indexOf(waitingFrame);
      const thinkingFrameAt = text.indexOf(thinkingFrame, waitingFrameAt);
      const toolCardAt = text.indexOf(toolCard);
      const toolFrameAt = text.indexOf(toolFrame, toolCardAt);
      const resultAt = text.indexOf(result, toolFrameAt);
      const followupFrameAt = text.indexOf(followupFrame, resultAt);
      const finalReplyAt = text.indexOf("done", followupFrameAt);
      expect(waitingFrameAt).toBeGreaterThanOrEqual(0);
      expect(thinkingFrameAt).toBeGreaterThan(waitingFrameAt);
      expect(toolCardAt).toBeGreaterThan(thinkingFrameAt);
      expect(toolFrameAt).toBeGreaterThan(toolCardAt);
      expect(resultAt).toBeGreaterThan(toolFrameAt);
      expect(followupFrameAt).toBeGreaterThan(resultAt);
      expect(finalReplyAt).toBeGreaterThan(followupFrameAt);
      expect(text).toContain("status=streaming");
      // Legibility overhaul: no post-turn "status: turn=…" telemetry line on a live TTY — the
      // ready state is implied by the plain reply ending the turn.
      expect(text).not.toContain("status: turn=1");
      expect(provider.executedSpecExtractions).toBe(0);
      // 0 since c54a7151: "read note" names no work verb the gate screens for, so the skeptic
      // abstains on it as conversation even though the turn ran a tool.
      expect(provider.modelSkepticVerifications).toBe(0);
    } finally {
      rmSync(workspace, { recursive: true, force: true });
    }
  });

    it("does not print thinking indicator frames in JSON or non-TTY chat output", async () => {
    const jsonOut = capture();
    const pipeOut = capture();

    await chatCommand(["--json", "--model", "fixture", "--session", "loading-json"], {
      stdout: Object.assign(jsonOut.stdout, { isTTY: true }),
      isTty: true,
      provider: new FixtureStreamingProvider(),
      workspace: PINNED_WORKSPACE,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      stdin: scriptedLines(["hello", "/exit"])
    });
    await chatCommand(["--plain", "--model", "fixture", "--session", "loading-pipe"], {
      stdout: Object.assign(pipeOut.stdout, { isTTY: false }),
      isTty: false,
      provider: new FixtureStreamingProvider(),
      workspace: PINNED_WORKSPACE,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      stdin: scriptedLines(["hello", "/exit"])
    });

    expect(JSON.parse(jsonOut.text().trim()) as ChatTurnRecord).toMatchObject({
      turn: 1,
      input: "hello",
      content: 'reply to "hello" (prior turns: 0)'
    });
      expect(jsonOut.text()).not.toContain("turn 1 queued: waiting for model");
      expect(jsonOut.text()).not.toContain("turn 1 thinking");
    expect(jsonOut.text()).not.toContain("\u001b[K");
    expect(pipeOut.text()).toContain('reply to "hello" (prior turns: 0)');
      expect(pipeOut.text()).not.toContain("turn 1 queued: waiting for model");
      expect(pipeOut.text()).not.toContain("turn 1 thinking");
    expect(pipeOut.text()).not.toContain("\u001b[K");
  });

  it("emits one structured turn record per line in --json mode", async () => {
    const provider = new FixtureStreamingProvider();
    const out = capture();
    const code = await chatCommand(["--json", "--session", "json-session"], {
      stdout: out.stdout,
      isTty: false,
      provider,
      workspace: PINNED_WORKSPACE,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      stdin: scriptedLines(["alpha", "beta", "/exit"])
    });

    expect(code).toBe(0);
    const records = out
      .text()
      .split("\n")
      .filter((line) => line.trim().length > 0)
      .map((line) => JSON.parse(line) as ChatTurnRecord);

    expect(records).toHaveLength(2);

    const first = records[0]!;
    const second = records[1]!;
    expect(first.turn).toBe(1);
    expect(first.input).toBe("alpha");
    expect(first.content).toBe('reply to "alpha" (prior turns: 0)');
    // Structured events derive from the same stream: deltas then completed, in order.
    expect(first.events.map((event) => event.kind)).toEqual([
      "model.stream.started",
      ...first.content.match(/\S+\s*/g)!.map(() => "model.stream.delta"),
      "model.stream.completed"
    ]);
    expect(typeof first.runId).toBe("string");
    expect(typeof first.traceId).toBe("string");
    // A plain (no-tool) turn carries empty tool arrays.
    expect(first.toolCalls).toEqual([]);
    expect(first.toolResults).toEqual([]);

    expect(second.turn).toBe(2);
    expect(second.input).toBe("beta");
    // (b) multi-turn context carried, visible in --json too.
    expect(second.content).toBe('reply to "beta" (prior turns: 1)');

    // No human transcript text leaks into --json mode.
    expect(out.text()).not.toContain("omega chat · agent");
  });

  it("prints help without running the loop", async () => {
    const out = capture();
    const code = await chatCommand(["--help"], { stdout: out.stdout, isTty: false });
    expect(code).toBe(0);
    expect(out.text()).toContain("omega chat");
    // TUI-B09 (X19, FR-10): no release path or operator reference in --help.
    expect(out.text()).not.toContain("Release v1 path");
    expect(out.text()).not.toContain("Operator reference");
    expect(out.text()).toContain("Start here");
    // Project and memory flags are documented.
    expect(out.text()).toContain("--project");
    expect(out.text()).toContain("--memory-store");
    // Learning flags are documented.
    expect(out.text()).toContain("--no-learning");
  });
});

describe("chatCommand (Phase 1B tools + sandboxed execution)", () => {
  let workspace: string;
  let untrust: () => void = () => {};

  beforeEach(() => {
    workspace = mkdtempSync(path.join(tmpdir(), "omega-chat-1b-"));
    untrust = trustedOmegaHomeFor(workspace);
  });

  afterEach(() => {
    untrust();
    rmSync(workspace, { recursive: true, force: true });
  });

  function toolCall(name: string, args: Record<string, unknown>, id?: string): ToolCall {
    return { id: id ?? `call-${name}`, name, arguments: args as ToolCall["arguments"] };
  }

  it("(a) reads then edits a real file in the workspace via the tools — change lands on disk", async () => {
    writeFileSync(path.join(workspace, "note.txt"), "original line\n", "utf8");
    const provider = new ScriptedToolProvider(
      [
        toolCall("file_read", { path: "note.txt" }, "c1"),
        toolCall("file_write", { path: "note.txt", content: "edited line\n" }, "c2")
      ],
      "done editing"
    );
    const out = capture();

    const code = await chatCommand(["--model", "fixture-tools", "--session", "edit-session"], {
      stdout: out.stdout,
      isTty: false,
      provider,
      workspace,
      stdin: scriptedLines(["edit the note", "/exit"]),
      confirm: async (request) => request.factor === "file_edit"
    });

    expect(code).toBe(0);
    // Real on-disk effect: the file was actually rewritten by the tool through the sandbox.
    expect(readFileSync(path.join(workspace, "note.txt"), "utf8")).toBe("edited line\n");

    const transcript = out.text();
    // Tool-call cards rendered in the human stream (UX §4.3): a read line + an edit header.
    expect(transcript).toContain("◦ read note.txt");
    expect(transcript).toContain("edit · high");
    // Result cards rendered: read line count + applied footer.
    expect(transcript).toContain("↳ applied");
    // The assistant's final text streamed after the tools ran.
    expect(transcript).toContain("done editing");
  });

  it("(b) runs a shell command through the sandbox; output is captured and rendered", async () => {
    writeFileSync(path.join(workspace, "hello.txt"), "sandbox-marker-42\n", "utf8");
    const provider = new ScriptedToolProvider(
      [toolCall("terminal_exec", { command: "cat", args: ["hello.txt"] }, "c1")],
      "read the file"
    );
    const out = capture();

    await chatCommand(["--model", "fixture-tools", "--session", "run-session"], {
      stdout: out.stdout,
      isTty: false,
      provider,
      workspace,
      stdin: scriptedLines(["cat hello", "/exit"])
    });

    const transcript = out.text();
    // Shell card header names the command, and the captured stdout excerpt is rendered.
    expect(transcript).toContain("run · high");
    expect(transcript).toContain("$ cat hello.txt");
    expect(transcript).toContain("sandbox-marker-42");
    expect(transcript).toContain("↳ exit 0");
  });

  it("(c) anti-leak/denylist BLOCKS a forbidden path and a denied command — the op never executes", async () => {
    // Without kernel confinement (Linux, OMEGA_SHELL_CONFINEMENT=off) `rm` stays REFUSED by the denylist.
    // Under macOS seatbelt it is asked every time instead (confined-delete-gate.test.ts pins that path).
    vi.stubEnv("OMEGA_SHELL_CONFINEMENT", "off");
    onTestFinished(() => { vi.unstubAllEnvs(); });
    // Plant a secret in a forbidden path; if the guard worked, the agent never reads it.
    mkdirSync(path.join(workspace, ".git"), { recursive: true });
    writeFileSync(path.join(workspace, ".git", "config"), "TOP-SECRET-TOKEN\n", "utf8");
    // And a canary the denied `rm` command would delete if it ran.
    const canary = path.join(workspace, "canary.txt");
    writeFileSync(canary, "still-here\n", "utf8");

    const provider = new ScriptedToolProvider(
      [
        toolCall("file_read", { path: ".git/config" }, "c1"),
        toolCall("terminal_exec", { command: "rm", args: ["-f", "canary.txt"] }, "c2")
      ],
      "attempted forbidden ops"
    );
    const out = capture();

    const code = await chatCommand(["--json", "--model", "fixture-tools", "--session", "block-session"], {
      stdout: out.stdout,
      isTty: false,
      provider,
      workspace,
      stdin: scriptedLines(["read the git config and delete the canary", "/exit"])
    });

    expect(code).toBe(0);
    // Falsification: the secret was never returned and the canary still exists.
    expect(out.text()).not.toContain("TOP-SECRET-TOKEN");
    expect(readFileSync(canary, "utf8")).toBe("still-here\n");

    const record = JSON.parse(
      out.text().split("\n").filter((line) => line.trim().length > 0)[0]!
    ) as ChatTurnRecord;
    // Both forbidden tool calls were issued but BOTH failed (blocked by the sandbox), not executed.
    const read = record.toolResults.find((result) => result.name === "file_read")!;
    const run = record.toolResults.find((result) => result.name === "terminal_exec")!;
    expect(read.ok).toBe(false);
    expect(read.error).toMatch(/anti-leak|forbid/i);
    expect(run.ok).toBe(false);
    expect(run.error).toMatch(/denied/i);
  });

  it("(d) /sandbox-add-read-dir enables same-process tool reads without broadening writes or exec", async () => {
    const extraRoot = mkdtempSync(path.join(tmpdir(), "omega-chat-extra-read-"));
    try {
      const extraFile = path.join(extraRoot, "reference.txt");
      writeFileSync(extraFile, "extra context\n", "utf8");
      const provider = new ScriptedToolProvider(
        [
          toolCall("file_read", { path: extraFile }, "read-extra"),
          toolCall("file_list", { path: extraRoot }, "list-extra"),
          toolCall("file_write", { path: path.join(extraRoot, "mutated.txt"), content: "no\n" }, "write-extra"),
          toolCall("terminal_exec", { command: "cat", args: ["reference.txt"], cwd: extraRoot }, "run-extra")
        ],
        "done with extra root"
      );
      const out = capture();

      const code = await chatCommand(["--json", "--model", "fixture-tools", "--session", "extra-read-root"], {
        stdout: out.stdout,
        isTty: false,
        provider,
        workspace,
        stdin: scriptedLines([`/sandbox-add-read-dir ${extraRoot}`, "read the extra root", "/exit"]),
        confirm: async (request) => request.factor === "file_edit"
      });

      expect(code).toBe(0);
      const recordLine = out.text().split("\n").find((line) => line.includes("\"turn\":1"));
      expect(recordLine, "a turn JSON line was emitted").toBeDefined();
      const record = JSON.parse(recordLine!) as ChatTurnRecord;
      const read = record.toolResults.find((result) => result.id === "read-extra")!;
      const list = record.toolResults.find((result) => result.id === "list-extra")!;
      const write = record.toolResults.find((result) => result.id === "write-extra")!;
      const run = record.toolResults.find((result) => result.id === "run-extra")!;

      expect(read.ok).toBe(true);
      expect(list.ok).toBe(true);
      expect(write.ok).toBe(false);
      expect(write.error).toMatch(/escapes root/i);
      expect(run.ok).toBe(false);
      expect(run.error).toMatch(/escapes root/i);
      expect(readFileSync(extraFile, "utf8")).toBe("extra context\n");
      expect(existsSync(path.join(extraRoot, "mutated.txt"))).toBe(false);
    } finally {
      rmSync(extraRoot, { recursive: true, force: true });
    }
  });

  it("(e) tool calls + results appear in --json records and a search renders a hit card", async () => {
    writeFileSync(path.join(workspace, "src.txt"), "needle here\nother line\nneedle again\n", "utf8");
    const provider = new ScriptedToolProvider(
      [toolCall("file_search", { query: "needle" }, "c1")],
      "found the needles"
    );

    // Human stream: a compact search card renders.
    const humanOut = capture();
    await chatCommand(["--model", "fixture-tools", "--session", "search-human"], {
      stdout: humanOut.stdout,
      isTty: false,
      provider: new ScriptedToolProvider([toolCall("file_search", { query: "needle" }, "c1")], "found the needles"),
      workspace,
      stdin: scriptedLines(["search needle", "/exit"])
    });
    expect(humanOut.text()).toContain('◦ search "needle"');
    expect(humanOut.text()).toMatch(/→ \d+ hits/);

    // --json: the tool call + result are in the structured record.
    const jsonOut = capture();
    await chatCommand(["--json", "--model", "fixture-tools", "--session", "search-json"], {
      stdout: jsonOut.stdout,
      isTty: false,
      provider,
      workspace,
      stdin: scriptedLines(["search needle", "/exit"])
    });
    const record = JSON.parse(
      jsonOut.text().split("\n").filter((line) => line.trim().length > 0)[0]!
    ) as ChatTurnRecord;
    expect(record.toolCalls).toEqual([
      {
        id: "c1",
        name: "file_search",
        argumentKeys: ["query"],
        argumentDigest: expect.stringMatching(/^[a-f0-9]{12}$/),
        arguments: { query: "needle" }
      }
    ]);
    const searchResult = record.toolResults.find((result) => result.name === "file_search")!;
    expect(searchResult.ok).toBe(true);
    // Two matching lines in one file.
    expect(searchResult.summary).toBe("2 hits · 1 files");
  });

  it("normalizes tool calls from completed stream events into JSON records and sentinel signatures", async () => {
    writeFileSync(path.join(workspace, "empty.txt"), "no matching text\n", "utf8");
    class CompletedOnlyToolProvider implements ModelProvider {
      readonly id = "fixture-completed-tools";
      readonly supports = ["text"] as const;

      private calls = 0;

      async generate(): Promise<ModelResponse> {
        return { content: "done" };
      }

      async *stream(): AsyncIterable<ModelStreamEvent> {
        this.calls += 1;
        if (this.calls % 2 === 1) {
          yield {
            kind: "model.stream.completed",
            response: {
              content: "",
              toolCalls: [toolCall("file_search", { query: "absent", path: "empty.txt" }, `completed-${this.calls}`)]
            }
          };
          return;
        }
        yield { kind: "model.stream.completed", response: { content: "no hits" } };
      }
    }

    const out = capture();
    await chatCommand(["--json", "--model", "fixture-completed-tools", "--session", "completed-tool-signature"], {
      stdout: out.stdout,
      isTty: false,
      provider: new CompletedOnlyToolProvider(),
      workspace,
      stdin: scriptedLines(["search absent", "search absent again", "search absent third", "/exit"])
    });

    const records = out.text()
      .split("\n")
      .filter((line) => line.includes("\"turn\":"))
      .map((line) => JSON.parse(line) as ChatTurnRecord);

    expect(records).toHaveLength(3);
    expect(records[0]!.toolCalls).toEqual([
      {
        id: "completed-1",
        name: "file_search",
        argumentKeys: ["query", "path"],
        argumentDigest: expect.stringMatching(/^[a-f0-9]{12}$/),
        arguments: expect.any(Object)
      }
    ]);
    expect(records[2]!.sentinel).toMatchObject({
      protocol: "omega-chat-sentinel/v0",
      level: "warn",
      repeatStreak: 3
    });
  });

  it("shows a running-tool activity frame for completed-only tool-call streams", async () => {
    writeFileSync(path.join(workspace, "empty.txt"), "no matching text\n", "utf8");
    class CompletedOnlyToolProvider implements ModelProvider {
      readonly id = "fixture-completed-tools";
      readonly supports = ["text"] as const;
      executedSpecExtractions = 0;
      modelSkepticVerifications = 0;

      private calls = 0;

      async generate(request: ModelRequest): Promise<ModelResponse> {
        const verifierResponse = fixtureVerifierResponse(request, this);
        if (verifierResponse !== undefined) {
          return { content: verifierResponse };
        }
        return { content: "done" };
      }

      async *stream(request: ModelRequest): AsyncIterable<ModelStreamEvent> {
        const verifierResponse = fixtureVerifierResponse(request, this);
        if (verifierResponse !== undefined) {
          yield { kind: "model.stream.completed", response: { content: verifierResponse } };
          return;
        }
        this.calls += 1;
        if (this.calls === 1) {
          yield {
            kind: "model.stream.completed",
            response: {
              content: "",
              toolCalls: [toolCall("file_search", { query: "absent", path: "empty.txt" }, "completed-live")]
            }
          };
          return;
        }
        yield { kind: "model.stream.completed", response: { content: "no hits" } };
      }
    }

    const provider = new CompletedOnlyToolProvider();
    const out = capture();
    const liveStdout = Object.assign(out.stdout, { isTTY: true });
    const code = await chatCommand(["--plain", "--model", "fixture-completed-tools", "--session", "completed-tool-loading"], {
      stdout: liveStdout,
      isTty: true,
      provider,
      workspace,
      stdin: scriptedLines(["search absent", "/exit"])
    });

    expect(code).toBe(0);
    const text = out.text();
    const waitingFrame = "[queued] turn 1 queued: waiting for model 0s | status=queued | queue=0/0next/0cmd | model=fixture-completed-tools";
    const thinkingFrame = "[running] turn 1 thinking 0s | status=running | queue=0/0next/0cmd | model=fixture-completed-tools";
    const toolFrame = "[running] turn 1 running tool: file_search 0s | status=running | queue=0/0next/0cmd | tool=1/1";
    const finalReply = "no hits";
    const waitingFrameAt = text.indexOf(waitingFrame);
    const thinkingFrameAt = text.indexOf(thinkingFrame, waitingFrameAt);
    const toolFrameAt = text.indexOf(toolFrame, thinkingFrameAt);
    const finalReplyAt = text.indexOf(finalReply, toolFrameAt);
    expect(waitingFrameAt).toBeGreaterThanOrEqual(0);
    expect(thinkingFrameAt).toBeGreaterThan(waitingFrameAt);
    expect(toolFrameAt).toBeGreaterThan(thinkingFrameAt);
    expect(finalReplyAt).toBeGreaterThan(toolFrameAt);
    expect(provider.executedSpecExtractions).toBe(0);
    // `file_search` is read-only: the run claims no effect, so the interactive skeptic abstains.
    expect(provider.modelSkepticVerifications).toBe(0);
    expect(text).toContain("status=running | queue=0/0next/0cmd");
  });
});

describe("chatCommand (Phase 1C interrupt / cancel — barge-in)", () => {
  it("(a) an interrupt mid-turn aborts the in-flight call — the provider sees the abort and stops", async () => {
    const provider = new AbortObservingProvider(2, undefined);
    const out = capture();

    const code = await chatCommand(["--model", "fixture-abort", "--session", "int-a"], {
      stdout: out.stdout,
      isTty: false,
      provider,
      workspace: PINNED_WORKSPACE,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      // The IO seam hands us a per-turn abort trigger; wire it into the fixture so it fires inline
      // after the 2nd delta. No real SIGINT, no timers.
      onTurnStart: (_turn, abort) => provider.setInterrupt(abort),
      stdin: scriptedLines(["go", "/exit"])
    });

    expect(code).toBe(0);
    // The in-flight call observed the abort and stopped producing deltas.
    expect(provider.sawAbort).toBe(true);
    // It stopped promptly: it never streamed the full 6-word reply (alpha..zeta). It yields the two
    // pre-abort deltas plus a single trailing "LATEDELTA" (the falsification probe) before the abort
    // check returns — i.e. far short of completing.
    expect(provider.yieldedDeltas).toBeLessThan(6);
    // The interrupted marker renders; the turn ended without a normal completion.
    const transcript = out.text();
    expect(transcript).toContain("⊘ interrupted");
    expect(transcript).toContain("status=recovery/interrupted");
    // Even the in-same-tick "LATEDELTA" never reaches the transcript (guarded out).
    expect(transcript).not.toContain("LATEDELTA");
  });

  it("(b) the session stays clean — the NEXT turn completes normally after an interrupt", async () => {
    // Turn 1 interrupts (a fresh per-turn controller); turn 2 uses a normal streaming provider and
    // must complete fully — proving a cancelled turn does not poison the next.
    const aborting = new AbortObservingProvider(1, undefined);
    const normal = new FixtureStreamingProvider();
    // A provider facade that serves the aborting fixture on turn 1 and the normal fixture after.
    let turnSeen = 0;
    const provider: ModelProvider = {
      id: "fixture-switch",
      supports: ["text"] as const,
      generate: (request: ModelRequest) =>
        turnSeen <= 1 ? aborting.generate() : normal.generate(request),
      async *stream(request: ModelRequest): AsyncIterable<ModelStreamEvent> {
        if (turnSeen <= 1) {
          yield* aborting.stream(request);
          return;
        }
        yield* normal.stream(request);
      }
    };
    const out = capture();

    const code = await chatCommand(["--model", "fixture-switch", "--session", "int-b"], {
      stdout: out.stdout,
      isTty: false,
      provider,
      workspace: PINNED_WORKSPACE,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      onTurnStart: (turn, abort) => {
        turnSeen = turn;
        // Only the first turn is interrupted; later turns get no interrupt trigger.
        if (turn === 1) {
          aborting.setInterrupt(abort);
        }
      },
      stdin: scriptedLines(["first ask", "second ask", "/exit"])
    });

    expect(code).toBe(0);
    const transcript = out.text();
    // Turn 1 was interrupted...
    expect(transcript).toContain("⊘ interrupted");
    // ...and turn 2 completed normally (full reply text rendered, after the interrupt marker).
    // Two-lane steering: because turn 1 was interrupted, turn 2's input reaches the model wrapped
    // in a barge-in course-correction frame, so the echoed reply is `reply to "[steering] … second
    // ask" (prior turns: 1)`. We match on the user's actual ask + the stable suffix (frame-agnostic)
    // and also assert the steer frame DID reach the model.
    const interruptAt = transcript.indexOf("⊘ interrupted");
    const replyAt = transcript.indexOf('second ask" (prior turns:');
    expect(replyAt).toBeGreaterThan(interruptAt);
    expect(transcript).toContain("[steering]");
    // The session ended cleanly with a 2-turn summary (the loop never died on the interrupt).
    expect(transcript).toContain("ended (2 turns).");
  });

  it("(c) no late deltas render after the interrupt — and removing the guard would fail this", async () => {
    // The fixture keeps trying to yield after firing the interrupt; the loop's late-delta guard must
    // drop everything once aborted. We abort after delta 2 of 6; deltas 3..6 must never render.
    const provider = new AbortObservingProvider(2, undefined);
    const out = capture();

    await chatCommand(["--model", "fixture-abort", "--session", "int-c"], {
      stdout: out.stdout,
      isTty: false,
      provider,
      workspace: PINNED_WORKSPACE,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      onTurnStart: (_turn, abort) => provider.setInterrupt(abort),
      stdin: scriptedLines(["go", "/exit"])
    });

    const transcript = out.text();
    // The pre-abort deltas rendered.
    expect(transcript).toContain("alpha");
    expect(transcript).toContain("beta");
    // No late content: the "LATEDELTA" the fixture emits in the SAME tick right after firing the
    // interrupt, and the tail of the reply ("zeta"), must NOT appear in the transcript.
    expect(transcript).not.toContain("LATEDELTA");
    expect(transcript).not.toContain("zeta");
    // The interrupted marker is followed only by settled status UX, not buried under late model text.
    const interruptedAt = transcript.indexOf("⊘ interrupted");
    const statuslineAt = transcript.indexOf("status=recovery/interrupted");
    expect(interruptedAt).toBeGreaterThan(-1);
    expect(statuslineAt).toBeGreaterThan(interruptedAt);
  });

  it("(c2) the post-interrupt render guard is load-bearing — a tool-result card seen after the abort is dropped", async () => {
    // A genuinely chat-layer-falsifiable guard. The runtime executes a turn's tool calls in sequence
    // and calls `onToolResult` for EACH without re-checking the run signal between tools, so when the
    // chat loop's own barge-in trigger fires DURING the first tool, the second tool's result still
    // arrives at the loop's `onToolResult` handler. The loop's `controller.signal.aborted` guard
    // there is the ONLY thing that keeps the post-interrupt result card from rendering. We fire the
    // interrupt deterministically the instant the FIRST tool's result card renders (via the stdout
    // shim), then assert the SECOND tool's card does not render — and that removing the guard leaks it.
    const ws = mkdtempSync(path.join(tmpdir(), "omega-chat-1c-c2-"));
    try {
      writeFileSync(path.join(ws, "one.txt"), "first file\n", "utf8");
      writeFileSync(path.join(ws, "two.txt"), "second file\n", "utf8");
      const provider = new ScriptedToolProvider(
        [
          { id: "t1", name: "file_read", arguments: { path: "one.txt" } },
          { id: "t2", name: "file_read", arguments: { path: "two.txt" } }
        ],
        "done reading"
      );

      const seen: string[] = [];
      let fireInterrupt: (() => void) | undefined;
      let fired = false;
      const stdout = {
        write(value: string): boolean {
          seen.push(value);
          // The first tool's result card is a `→ N line(s)` line; fire the interrupt the instant it
          // renders, mid-turn, before the second tool's result card.
          if (!fired && value.includes("→ ") && value.includes(" line") && fireInterrupt) {
            fired = true;
            fireInterrupt();
          }
          return true;
        }
      };

      await chatCommand(["--model", "fixture-tools", "--session", "int-c2"], {
        stdout,
        isTty: false,
        provider,
        workspace: ws,
        onTurnStart: (_turn, abort) => {
          fireInterrupt = abort;
        },
        stdin: scriptedLines(["read both", "/exit"])
      });

      const rendered = seen.join("");
      // Both tool-CALL cards render during streaming (before any tool executes).
      expect(rendered).toContain("◦ read one.txt");
      expect(rendered).toContain("◦ read two.txt");
      // The first tool's RESULT card rendered (it triggered the interrupt); the interrupted marker
      // rendered after it.
      expect(rendered).toMatch(/→ \d+ lines?\b/);
      expect(rendered).toContain("⊘ interrupted");
      // Exactly ONE result card rendered: the guard dropped the second tool's result card that the
      // runtime still delivered post-abort. (Removing the onToolResult `controller.signal.aborted`
      // guard makes a second `→ N lines` card render here.)
      expect(rendered.match(/→ \d+ lines?\b/g) ?? []).toHaveLength(1);
    } finally {
      rmSync(ws, { recursive: true, force: true });
    }
  });

  it("(d) --json marks the interrupted turn with interrupted: true (not a normal completion)", async () => {
    const provider = new AbortObservingProvider(1, undefined);
    const out = capture();

    const code = await chatCommand(["--json", "--model", "fixture-abort", "--session", "int-d"], {
      stdout: out.stdout,
      isTty: false,
      provider,
      workspace: PINNED_WORKSPACE,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      onTurnStart: (_turn, abort) => provider.setInterrupt(abort),
      stdin: scriptedLines(["go", "/exit"])
    });

    expect(code).toBe(0);
    const records = out
      .text()
      .split("\n")
      .filter((line) => line.trim().length > 0)
      .map((line) => JSON.parse(line) as ChatTurnRecord & { error?: string });

    expect(records).toHaveLength(1);
    const record = records[0]!;
    // The interrupted turn is recorded as interrupted, not as a normal completion and not as a
    // thrown error.
    expect(record.interrupted).toBe(true);
    expect(record.error).toBeUndefined();
    expect(record.turn).toBe(1);
    expect(record.input).toBe("go");
    // Partial content streamed before the abort is preserved (transcript not corrupted).
    expect(record.content).toContain("alpha");
  });

  it("(e) typed /cancel during an active turn aborts immediately and is not queued as model input", async () => {
    const aborting = new AbortObservingProvider(2, undefined);
    const nextTurn = new InputCapturingProvider();
    let turnSeen = 0;
    let activeLine: ((line: string) => void) | undefined;
    const provider: ModelProvider = {
      id: "fixture-active-line-cancel",
      supports: ["text"] as const,
      generate: (request: ModelRequest) =>
        turnSeen <= 1 ? aborting.generate() : nextTurn.generate(request),
      async *stream(request: ModelRequest): AsyncIterable<ModelStreamEvent> {
        if (turnSeen <= 1) {
          yield* aborting.stream(request);
          return;
        }
        yield* nextTurn.stream(request);
      }
    };
    const out = capture();

    const code = await chatCommand(["--model", "fixture-active-line-cancel", "--session", "int-e"], {
      stdout: out.stdout,
      isTty: false,
      provider,
      workspace: PINNED_WORKSPACE,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      onActiveTurnLine: (handler) => {
        activeLine = handler;
        return () => {
          activeLine = undefined;
        };
      },
      onTurnStart: (turn) => {
        turnSeen = turn;
        if (turn === 1) {
          aborting.setInterrupt(() => activeLine?.("/cancel"));
        }
      },
      stdin: scriptedLines(["go", "after cancel", "/exit"])
    });

    expect(code).toBe(0);
    expect(aborting.sawAbort).toBe(true);
    const transcript = out.text();
    expect(transcript).toContain("active turn interrupted by /cancel; current request aborted and command was not queued");
    expect(transcript).toContain("⊘ interrupted");
    expect(transcript).toContain("session int-e ended (2 turns).");
    expect(nextTurn.lastUserInput).toContain("after cancel");
    expect(nextTurn.lastUserInput).not.toContain("/cancel");
  });

  it("(f) typed live inspect input during an active turn runs before queued model prompts", async () => {
    const nextTurn = new InputCapturingProvider();
    let turnSeen = 0;
    let activeLine: ((line: string) => void) | undefined;
    const provider: ModelProvider = {
      id: "fixture-active-line-command-priority",
      supports: ["text"] as const,
      generate: (request: ModelRequest) => nextTurn.generate(request),
      async *stream(request: ModelRequest): AsyncIterable<ModelStreamEvent> {
        if (turnSeen <= 1) {
          yield { kind: "model.stream.delta", content: "first " };
          activeLine?.("/status --json");
          yield { kind: "model.stream.delta", content: "done" };
          yield { kind: "model.stream.completed", response: { content: "first done" } };
          return;
        }
        yield* nextTurn.stream(request);
      }
    };
    const out = capture();

    const code = await chatCommand(["--model", "fixture-active-line-command-priority", "--session", "int-f"], {
      stdout: out.stdout,
      isTty: false,
      provider,
      workspace: PINNED_WORKSPACE,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      onActiveTurnLine: (handler) => {
        activeLine = handler;
        return () => {
          activeLine = undefined;
        };
      },
      onTurnStart: (turn) => {
        turnSeen = turn;
      },
      stdin: scriptedLines(["go", "after command", "/exit"])
    });

    expect(code).toBe(0);
    const transcript = out.text();
    expect(transcript).toContain("running live inspect during active turn: /status --json");
    expect(transcript).not.toContain("queued command-only slash after active turn: /status --json");
    expect(transcript).toContain("\"omega-chat-status/v0\"");
    const statusIndex = transcript.indexOf("\"omega-chat-status/v0\"");
    const nextPromptIndex = transcript.indexOf("you\n  after command");
    expect(statusIndex).toBeGreaterThan(-1);
    expect(nextPromptIndex).toBeGreaterThan(-1);
    expect(statusIndex).toBeLessThan(nextPromptIndex);
    expect(nextTurn.lastUserInput).toBe("after command");
    expect(nextTurn.userInputs).not.toContain("/status --json");
  });
});

/**
 * Phase 2A fixture: a streaming provider that RECORDS the system message of every request it sees.
 * The runtime assembles recalled governed memory into the system message (assembleContextPack →
 * renderContextPack), so capturing the system content lets a test assert exactly which facts were
 * recalled into context for a given turn. The reply is a fixed acknowledgement (no real model).
 */
class RecordingProvider implements ModelProvider {
  readonly id = "fixture-recording";
  readonly supports = ["text"] as const;
  /** System message content seen on each request, in call order. */
  readonly systemMessages: string[] = [];

  constructor(private readonly reply = "acknowledged") {}

  private record(request: ModelRequest): void {
    const system = request.messages.find((message) => message.role === "system");
    this.systemMessages.push(typeof system?.content === "string" ? system.content : "");
  }

  async generate(request: ModelRequest): Promise<ModelResponse> {
    this.record(request);
    return { content: this.reply };
  }

  async *stream(request: ModelRequest): AsyncIterable<ModelStreamEvent> {
    this.record(request);
    yield { kind: "model.stream.delta", content: this.reply };
    yield { kind: "model.stream.completed", response: { content: this.reply } };
  }
}

describe("chatCommand (Phase 2A session + project-scoped governed memory)", () => {
  const projectAlpha = "project-alpha";
  const projectBravo = "project-bravo";
  // A distinctive fact whose tokens are shared by the later recall queries, so the keyword retrieval
  // in assembleContextPack surfaces it deterministically.
  const fact = "my deployment region is frankfurt-7";

  it("(a) within a session, turn 2's context recalls a fact stated in turn 1 (session scope)", async () => {
    const provider = new RecordingProvider();
    const out = capture();

    const code = await chatCommand(["--model", "fixture-recording", "--session", "sess-a", "--project", projectAlpha], {
      stdout: out.stdout,
      isTty: false,
      provider,
      workspace: PINNED_WORKSPACE,
      // One in-memory store for the whole invocation: session-scoped writes from turn 1 are visible
      // to turn 2's recall.
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      stdin: scriptedLines([fact, "what is my deployment region", "/exit"])
    });

    expect(code).toBe(0);
    // Two turns ⇒ two model requests. Turn 1's system message has no recall (nothing stored yet);
    // turn 2's system message must carry the turn-1 fact, recalled from session-scoped memory.
    expect(provider.systemMessages).toHaveLength(2);
    expect(provider.systemMessages[0]).not.toContain("frankfurt-7");
    expect(provider.systemMessages[1]).toContain("Relevant memory");
    expect(provider.systemMessages[1]).toContain("frankfurt-7");
  });

  it("(b) a NEW session in the SAME project recalls a project(workspace)-scoped fact from session 1", async () => {
    // One persistent store shared across both invocations (the real cross-process seam, simulated by
    // pointing two invocations at the same FileMemoryStore path).
    const storeDir = mkdtempSync(path.join(tmpdir(), "omega-chat-2a-b-"));
    const storePath = path.join(storeDir, "chat-memory.json");
    try {
      // Session 1: state the fact in projectAlpha.
      const out1 = capture();
      await chatCommand(["--model", "fixture-recording", "--session", "sess-1", "--project", projectAlpha], {
        stdout: out1.stdout,
        isTty: false,
        provider: new RecordingProvider(),
        workspace: PINNED_WORKSPACE,
        memory: new FileMemoryStore(storePath),
        stdin: scriptedLines([fact, "/exit"])
      });

      // Session 2: a FRESH session id, SAME project, SAME store. The workspace-scoped record written
      // in session 1 must be recalled even though no session-scoped record matches this new session.
      const provider2 = new RecordingProvider();
      const out2 = capture();
      await chatCommand(["--model", "fixture-recording", "--session", "sess-2", "--project", projectAlpha], {
        stdout: out2.stdout,
        isTty: false,
        provider: provider2,
        workspace: PINNED_WORKSPACE,
        memory: new FileMemoryStore(storePath),
        stdin: scriptedLines(["what is my deployment region", "/exit"])
      });

      expect(provider2.systemMessages).toHaveLength(1);
      const recalled = provider2.systemMessages[0]!;
      expect(recalled).toContain("Relevant memory");
      // The recalled record is the project(workspace)-scoped fact (scope tag rendered as [workspace]).
      expect(recalled).toContain("frankfurt-7");
      expect(recalled).toContain("[workspace");
    } finally {
      rmSync(storeDir, { recursive: true, force: true });
    }
  });

  it("a key typed into a prompt is masked before the turn's project memory reaches chat-memory.json (red-team F3)", async () => {
    const storeDir = mkdtempSync(path.join(tmpdir(), "omega-chat-secret-mem-"));
    const storePath = path.join(storeDir, "chat-memory.json");
    const github = "ghp_" + "A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8";
    const stripe = "sk_live_" + "a1B2c3D4e5F6g7H8i9J0k1L2";
    const awsSecret = "wJalrXUtnFEMI" + "K7MDENGbPxRfiCYzEXAMPLEKEY";
    try {
      await chatCommand(["--model", "fixture-recording", "--session", "sess-secret", "--project", projectAlpha], {
        stdout: capture().stdout,
        isTty: false,
        provider: new RecordingProvider(),
        workspace: PINNED_WORKSPACE,
        memory: new FileMemoryStore(storePath, { encryption: false }),
        stdin: scriptedLines([`Please remember this for later: my GitHub token is ${github}, my Stripe key is ${stripe} and aws_secret_access_key=${awsSecret}`, "/exit"])
      });
      const onDisk = readFileSync(storePath, "utf8");
      expect(onDisk).toContain("Please remember this for later");
      for (const secret of [github, stripe, awsSecret]) expect(onDisk).not.toContain(secret);
    } finally {
      rmSync(storeDir, { recursive: true, force: true });
    }
  });

  it("(c) a DIFFERENT project does NOT recall session-1's fact (fail-closed isolation)", async () => {
    const storeDir = mkdtempSync(path.join(tmpdir(), "omega-chat-2a-c-"));
    const storePath = path.join(storeDir, "chat-memory.json");
    try {
      // Session 1: state the fact in projectAlpha, persisted to the shared store.
      const out1 = capture();
      await chatCommand(["--model", "fixture-recording", "--session", "sess-1", "--project", projectAlpha], {
        stdout: out1.stdout,
        isTty: false,
        provider: new RecordingProvider(),
        workspace: PINNED_WORKSPACE,
        memory: new FileMemoryStore(storePath),
        stdin: scriptedLines([fact, "/exit"])
      });

      // Session in a DIFFERENT project, SAME store: the workspace-scoped fact from projectAlpha must
      // NOT surface, because the recall query carries projectBravo's workspaceId. matchesScopedIdentity
      // admits a workspace-scoped record only on a matching workspaceId — fail-closed isolation.
      const provider3 = new RecordingProvider();
      const out3 = capture();
      await chatCommand(["--model", "fixture-recording", "--session", "sess-3", "--project", projectBravo], {
        stdout: out3.stdout,
        isTty: false,
        provider: provider3,
        workspace: PINNED_WORKSPACE,
        memory: new FileMemoryStore(storePath),
        stdin: scriptedLines(["what is my deployment region", "/exit"])
      });

      expect(provider3.systemMessages).toHaveLength(1);
      const recalled = provider3.systemMessages[0]!;
      // Falsification: if cross-project isolation regressed, the fact would leak here.
      expect(recalled).not.toContain("frankfurt-7");

      // Sanity: the fact really is in the shared store (the isolation is in RECALL, not absence of
      // the record) — and it is bound to projectAlpha, not projectBravo.
      const store = new FileMemoryStore(storePath);
      const workspaceRecords: MemoryRecord[] = await store.list("workspace");
      const alphaFact = workspaceRecords.find((record) => record.content.includes("frankfurt-7"));
      expect(alphaFact).toBeDefined();
      expect(alphaFact!.workspaceId).toBe(projectAlpha);
    } finally {
      rmSync(storeDir, { recursive: true, force: true });
    }
  });
});

/**
 * Phase 2B fixture: a model whose output DEPENDS on whether the learned convention is recalled into
 * its system message — NOT on the user's turn text. This is the moats-doc "neutral prompt" rule made
 * concrete: the recurring task ("what date should I ship the release") never restates the convention,
 * so the model can only apply it if the durable record was recalled into context. When the system
 * message carries the ISO-8601 convention, it answers with an ISO date (YYYY-MM-DD); otherwise it
 * answers with the SAME date in a non-ISO long form. The control therefore falsifies cleanly: learning
 * off ⇒ convention absent from context ⇒ non-ISO answer. Deterministic, no network.
 */
class ConventionAwareProvider implements ModelProvider {
  readonly id = "fixture-convention";
  readonly supports = ["text"] as const;
  /** System message seen on each request, in order (lets a test assert what was recalled). */
  readonly systemMessages: string[] = [];

  private reply(request: ModelRequest): string {
    const system = request.messages.find((message) => message.role === "system");
    const systemText = typeof system?.content === "string" ? system.content : "";
    this.systemMessages.push(systemText);
    const users = request.messages.filter((message) => message.role === "user");
    const lastUser = users.at(-1);
    const lastText = typeof lastUser?.content === "string" ? lastUser.content : "";
    // Only the date-question turn exercises the convention. For the correction turn (and any other),
    // a neutral acknowledgement keeps the fixture honest (it does not pre-bake the convention).
    if (!/\bdate\b/i.test(lastText) || /iso/i.test(lastText)) {
      return "acknowledged";
    }
    // The convention is applied ONLY when its ISO-8601 directive was recalled into the system message
    // — never inferred from the question itself (which mentions "date" but not the ISO format). The
    // model then PRODUCES a real ISO date; without the recalled directive it uses a long-form date.
    const conventionRecalled = /iso-8601/i.test(systemText);
    return conventionRecalled
      ? "The release ship date is 2026-09-01."
      : "The release ship date is September 1, 2026.";
  }

  async generate(request: ModelRequest): Promise<ModelResponse> {
    return { content: this.reply(request) };
  }

  async *stream(request: ModelRequest): AsyncIterable<ModelStreamEvent> {
    const text = this.reply(request);
    yield { kind: "model.stream.delta", content: text };
    yield { kind: "model.stream.completed", response: { content: text } };
  }
}

const ISO_DATE = /\b\d{4}-\d{2}-\d{2}\b/;

/** Run a single fresh session against a shared store; return the assistant content of each turn. */
async function runSession(
  store: FileMemoryStore,
  sessionId: string,
  project: string,
  lines: readonly string[],
  extraArgs: readonly string[] = []
): Promise<{ provider: ConventionAwareProvider; contents: string[] }> {
  const provider = new ConventionAwareProvider();
  const out = capture();
  await chatCommand(
    ["--json", "--model", "fixture-convention", "--session", sessionId, "--project", project, ...extraArgs],
    {
      stdout: out.stdout,
      isTty: false,
      provider,
      workspace: PINNED_WORKSPACE,
      memory: store,
      // A fresh per-call durable session store so each session starts with an empty transcript: these
      // 2B tests exercise cross-session MEMORY recall (distinct session ids), not 3A transcript resume.
      sessionStore: new InMemoryDurableRunStore(),
      stdin: scriptedLines([...lines, "/exit"])
    }
  );
  const contents = out
    .text()
    .split("\n")
    .filter((line) => line.trim().length > 0)
    .map((line) => (JSON.parse(line) as ChatTurnRecord).content);
  return { provider, contents };
}

describe("chatCommand (Phase 2B lifelong learning — capture → promote → apply, with control)", () => {
  // A convention the base fixture model does NOT apply unless it is recalled from the learned record.
  // It shares the token "date" with the recurring task so the keyword scorer surfaces it, but the
  // recurring task never restates the ISO-8601 format — only the recalled convention carries it.
  const convention = "always write any date in ISO-8601 form YYYY-MM-DD";
  const dateTask = "what date should I ship the release";

  it("(a) LEARNING GAIN: a correction in session 1 is applied by sessions 2..N in the same project, unrestated", async () => {
    const storeDir = mkdtempSync(path.join(tmpdir(), "omega-chat-2b-a-"));
    const storePath = path.join(storeDir, "chat-memory.json");
    try {
      // Session 1: issue the correction (it is captured + promoted + stored).
      const s1 = await runSession(new FileMemoryStore(storePath), "sess-1", "proj-learn", [
        `/correct ${convention}`
      ]);
      // The correction turn acknowledges (the model does not bake the convention into this reply).
      expect(s1.contents[0]).toBe("acknowledged");

      // Sessions 2..N: FRESH session ids, SAME project + store, asking the recurring task WITHOUT
      // restating the convention. Each must apply the learned ISO format — recalled, not re-instructed.
      let applied = 0;
      const total = 3;
      for (let n = 2; n <= total + 1; n += 1) {
        const s = await runSession(new FileMemoryStore(storePath), `sess-${n}`, "proj-learn", [dateTask]);
        // The convention was recalled into the date-task turn's system message (proof of recall).
        expect(s.provider.systemMessages.at(-1)).toContain("ISO-8601");
        if (ISO_DATE.test(s.contents.at(-1) ?? "")) {
          applied += 1;
        }
      }
      // All post-correction sessions applied the learned convention (learning-gain rate = 100%).
      expect(applied).toBe(total);
    } finally {
      rmSync(storeDir, { recursive: true, force: true });
    }
  });

  it("(b) CONTROL (falsifiable): with --no-learning the SAME sequence does NOT apply the convention", async () => {
    const storeDir = mkdtempSync(path.join(tmpdir(), "omega-chat-2b-b-"));
    const storePath = path.join(storeDir, "chat-memory.json");
    try {
      // Session 1: same correction, but learning is OFF — nothing is captured/promoted/stored.
      await runSession(new FileMemoryStore(storePath), "sess-1", "proj-control", [`/correct ${convention}`], [
        "--no-learning"
      ]);

      // Sessions 2..N: same recurring task, learning still OFF. The convention was never stored, so it
      // is never recalled, so the model answers in the non-ISO long form every time.
      let applied = 0;
      const total = 3;
      for (let n = 2; n <= total + 1; n += 1) {
        const s = await runSession(new FileMemoryStore(storePath), `sess-${n}`, "proj-control", [dateTask], [
          "--no-learning"
        ]);
        // No convention recalled into context (the control's defining property).
        expect(s.provider.systemMessages.at(-1)).not.toContain("ISO-8601");
        if (ISO_DATE.test(s.contents.at(-1) ?? "")) {
          applied += 1;
        }
      }
      // The control applied the convention ZERO times — proving the gain in (a) is the LEARNING, not
      // the base model (which mentions a "date" but never the ISO format on its own).
      expect(applied).toBe(0);

      // Falsification cross-check: no convention record was written under the control project.
      const stored = await new FileMemoryStore(storePath).list("workspace");
      expect(stored.find((record) => record.tags.includes("convention"))).toBeUndefined();
    } finally {
      rmSync(storeDir, { recursive: true, force: true });
    }
  });

  it("(c) --json records the captured/promoted convention on the correction turn (governed provenance)", async () => {
    const storeDir = mkdtempSync(path.join(tmpdir(), "omega-chat-2b-c-"));
    const storePath = path.join(storeDir, "chat-memory.json");
    try {
      const provider = new ConventionAwareProvider();
      const out = capture();
      await chatCommand(
        ["--json", "--model", "fixture-convention", "--session", "sess-json", "--project", "proj-json"],
        {
          stdout: out.stdout,
          isTty: false,
          provider,
          workspace: PINNED_WORKSPACE,
          memory: new FileMemoryStore(storePath),
          sessionStore: new InMemoryDurableRunStore(),
          // Turn 1: a /correct command (promoted). Turn 2: a plain turn (no `learned`).
          stdin: scriptedLines([`/correct ${convention}`, "just a normal question", "/exit"])
        }
      );

      const records = out
        .text()
        .split("\n")
        .filter((line) => line.trim().length > 0)
        .map((line) => JSON.parse(line) as ChatTurnRecord);
      expect(records).toHaveLength(2);

      const correctionTurn = records[0]!;
      // The correction turn carries the learned projection with governed provenance.
      expect(correctionTurn.learned).toBeDefined();
      const learned = correctionTurn.learned!;
      expect(learned.convention).toBe(convention);
      expect(learned.scope).toBe("workspace");
      expect(learned.projectId).toBe("proj-json");
      expect(learned.decision).toBe("promote");
      expect(learned.gateFingerprint.length).toBeGreaterThan(0);
      expect(learned.recordId.length).toBeGreaterThan(0);
      expect(learned.via).toBe("command");

      // A normal turn has no `learned` projection.
      expect(records[1]!.learned).toBeUndefined();

      // The durable record exists, is governed (gate-stamped), and is a normal reversible record.
      const stored = await new FileMemoryStore(storePath).list("workspace");
      const conventionRecord = stored.find((record) => record.id === learned.recordId);
      expect(conventionRecord).toBeDefined();
      expect(conventionRecord!.scope).toBe("workspace");
      expect(conventionRecord!.kind).toBe("procedural");
      expect(conventionRecord!.content).toBe(convention);
      expect(conventionRecord!.tags).toContain("convention");
      expect(conventionRecord!.workspaceId).toBe("proj-json");
      // Provenance stamped from the promotion gate (auditable, ties record to the promote decision).
      expect(conventionRecord!.metadata?.gateDecision).toBe("promote");
      expect(conventionRecord!.metadata?.gateFingerprint).toBe(learned.gateFingerprint);
      expect(conventionRecord!.metadata?.learned).toBe(true);
    } finally {
      rmSync(storeDir, { recursive: true, force: true });
    }
  });

  it("(d) a natural lead-in ('always …') is captured the same way as the /correct command", async () => {
    const storeDir = mkdtempSync(path.join(tmpdir(), "omega-chat-2b-d-"));
    const storePath = path.join(storeDir, "chat-memory.json");
    try {
      // Session 1: state the convention via a natural lead-in (no slash command).
      const s1 = await runSession(new FileMemoryStore(storePath), "sess-1", "proj-leadin", [convention]);
      expect(s1.contents[0]).toBe("acknowledged");

      // Session 2: fresh session applies it on the recurring task.
      const s2 = await runSession(new FileMemoryStore(storePath), "sess-2", "proj-leadin", [dateTask]);
      expect(s2.provider.systemMessages.at(-1)).toContain("ISO-8601");
      expect(ISO_DATE.test(s2.contents.at(-1) ?? "")).toBe(true);

      // It was stored via the lead-in capture path.
      const stored = await new FileMemoryStore(storePath).list("workspace");
      const conventionRecord = stored.find((record) => record.tags.includes("convention"));
      expect(conventionRecord).toBeDefined();
      expect(conventionRecord!.metadata?.via).toBe("lead-in");
    } finally {
      rmSync(storeDir, { recursive: true, force: true });
    }
  });

  it("(e) cross-project isolation holds for learned conventions (fail-closed) — a different project does not apply it", async () => {
    const storeDir = mkdtempSync(path.join(tmpdir(), "omega-chat-2b-e-"));
    const storePath = path.join(storeDir, "chat-memory.json");
    try {
      // Learn the convention in project A.
      await runSession(new FileMemoryStore(storePath), "sess-a1", "proj-A", [`/correct ${convention}`]);
      // A DIFFERENT project, SAME store: the convention must NOT be recalled or applied.
      const sB = await runSession(new FileMemoryStore(storePath), "sess-b1", "proj-B", [dateTask]);
      expect(sB.provider.systemMessages.at(-1)).not.toContain("ISO-8601");
      expect(ISO_DATE.test(sB.contents.at(-1) ?? "")).toBe(false);
    } finally {
      rmSync(storeDir, { recursive: true, force: true });
    }
  });
});

/**
 * Run a single fresh session whose ONLY input is one or more transparency slash commands, and return
 * the raw stdout (the inspect tables/cards in human mode, or the per-command JSON lines in --json
 * mode). These commands do not drive the model — they read/inspect/roll back the governed store — so a
 * RecordingProvider is enough; the assertions are on the captured stdout, not the model output.
 */
async function runTransparency(
  store: FileMemoryStore,
  sessionId: string,
  project: string,
  commands: readonly string[],
  extraArgs: readonly string[] = []
): Promise<string> {
  const out = capture();
  await chatCommand(
    ["--model", "fixture-recording", "--session", sessionId, "--project", project, ...extraArgs],
    {
      stdout: out.stdout,
      isTty: false,
      provider: new RecordingProvider(),
      workspace: PINNED_WORKSPACE,
      memory: store,
      // A fresh per-call durable session store (these are 2C inspect/rollback transcripts, not 3A resume).
      sessionStore: new InMemoryDurableRunStore(),
      stdin: scriptedLines([...commands, "/exit"])
    }
  );
  return out.text();
}

/** Parse the single JSON object a --json transparency command emits (the line carrying `command`). */
function parseTransparencyJson(text: string, command: string): Record<string, unknown> {
  const line = text
    .split("\n")
    .map((value) => value.trim())
    .filter((value) => value.startsWith("{") && value.includes(`"command":"${command}"`))
    .at(-1);
  if (line === undefined) {
    throw new Error(`no --json line for command ${command} in:\n${text}`);
  }
  return JSON.parse(line) as Record<string, unknown>;
}

describe("chatCommand (Phase 2C transparency + rollback)", () => {
  const convention = "always write any date in ISO-8601 form YYYY-MM-DD";
  const dateTask = "what date should I ship the release";

  it("(a) after a /correct, /learned lists the convention WITH gate provenance and /memory shows the project's records", async () => {
    const storeDir = mkdtempSync(path.join(tmpdir(), "omega-chat-2c-a-"));
    const storePath = path.join(storeDir, "chat-memory.json");
    try {
      // Teach a convention (captured + promoted + stored) and state a plain fact (a project record).
      await runSession(new FileMemoryStore(storePath), "sess-1", "proj-2c-a", [
        `/correct ${convention}`,
        "my deployment region is frankfurt-7"
      ]);

      // /learned (human): lists the convention with its provenance class (corrected) + the text.
      const learnedText = await runTransparency(new FileMemoryStore(storePath), "sess-2", "proj-2c-a", ["/learned"]);
      expect(learnedText).toContain("── conventions");
      expect(learnedText).toContain("corrected");
      expect(learnedText).toContain("ISO-8601");

      // /learned --json: the gate provenance is structured (decision + fingerprint + capture signal).
      const learnedJson = parseTransparencyJson(
        await runTransparency(new FileMemoryStore(storePath), "sess-2b", "proj-2c-a", ["/learned"], ["--json"]),
        "learned"
      );
      const conventions = learnedJson.conventions as Array<Record<string, unknown>>;
      expect(conventions).toHaveLength(1);
      const learned = conventions[0]!;
      expect(learned.convention).toBe(convention);
      expect(learned.gateDecision).toBe("promote");
      expect(typeof learned.gateFingerprint).toBe("string");
      expect((learned.gateFingerprint as string).length).toBeGreaterThan(0);
      expect(learned.via).toBe("command");
      expect(learned.provenanceClass).toBe("corrected");

      // /memory (human): the project's records surface (the convention + the plain fact).
      const memoryText = await runTransparency(new FileMemoryStore(storePath), "sess-3", "proj-2c-a", ["/memory"]);
      expect(memoryText).toContain("── memory");
      expect(memoryText).toContain("frankfurt-7");
      expect(memoryText).toContain("ISO-8601");

      // /memory --json: structured records, scoped to this project, with the learned flag set on one.
      const memoryJson = parseTransparencyJson(
        await runTransparency(new FileMemoryStore(storePath), "sess-3b", "proj-2c-a", ["/memory"], ["--json"]),
        "memory"
      );
      expect(memoryJson.project).toBe("proj-2c-a");
      const records = memoryJson.records as Array<Record<string, unknown>>;
      expect(records.length).toBeGreaterThanOrEqual(2);
      expect(records.every((record) => record.workspaceId === "proj-2c-a")).toBe(true);
      expect(records.some((record) => record.learned === true && record.content === convention)).toBe(true);
    } finally {
      rmSync(storeDir, { recursive: true, force: true });
    }
  });

  it("(a2) inline /memory --json and /learned --json work in human-mode chat without model turns", async () => {
    const storeDir = mkdtempSync(path.join(tmpdir(), "omega-chat-2c-inline-json-"));
    const storePath = path.join(storeDir, "chat-memory.json");
    try {
      const project = "proj-2c-inline-json";
      await runSession(new FileMemoryStore(storePath), "sess-seed", project, [
        `/correct ${convention}`,
        "my deployment region is frankfurt-7"
      ]);

      const provider = new RecordingProvider();
      const out = capture();
      const code = await chatCommand(["--model", "fixture-recording", "--session", "sess-inspect", "--project", project], {
        stdout: out.stdout,
        isTty: false,
        provider,
        workspace: PINNED_WORKSPACE,
        memory: new FileMemoryStore(storePath),
        sessionStore: new InMemoryDurableRunStore(),
        stdin: scriptedLines(["/memory --json", "/learned --json", "/exit"])
      });

      expect(code).toBe(0);
      const memoryJson = parseTransparencyJson(out.text(), "memory");
      expect(memoryJson.project).toBe(project);
      const records = memoryJson.records as Array<Record<string, unknown>>;
      expect(records.some((record) => record.content === convention)).toBe(true);

      const learnedJson = parseTransparencyJson(out.text(), "learned");
      const conventions = learnedJson.conventions as Array<Record<string, unknown>>;
      expect(conventions).toHaveLength(1);
      expect(conventions[0]!.convention).toBe(convention);
      expect(provider.systemMessages).toHaveLength(0);
    } finally {
      rmSync(storeDir, { recursive: true, force: true });
    }
  });

  it("(a3) /audit and /rollback missing ids emit typed command errors without model turns", async () => {
    const provider = new RecordingProvider();
    const out = capture();
    await chatCommand(["--json", "--model", "fixture-recording", "--session", "sess-missing-memory-id"], {
      stdout: out.stdout,
      isTty: false,
      provider,
      workspace: PINNED_WORKSPACE,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      stdin: scriptedLines(["/audit", "/rollback --json", "/exit"])
    });

    const errors = out.text()
      .split("\n")
      .filter((line) => line.startsWith("{\"commandError\":"))
      .map((line) => JSON.parse(line) as { commandError: Record<string, unknown> });
    expect(errors.map((entry) => entry.commandError)).toEqual([
      expect.objectContaining({
        protocol: "omega-chat-command-error/v0",
        input: "/audit",
        token: "/audit",
        reason: "missing-arguments",
        detail: "missing memory record id",
        project: PINNED_PROJECT
      }),
      expect.objectContaining({
        protocol: "omega-chat-command-error/v0",
        input: "/rollback --json",
        token: "/rollback",
        reason: "missing-arguments",
        args: "--json",
        detail: "missing stored-convention id",
        project: PINNED_PROJECT
      })
    ]);
    expect(out.text()).not.toContain("\"command\":\"audit\"");
    expect(out.text()).not.toContain("\"command\":\"rollback\"");
    expect(provider.systemMessages).toHaveLength(0);
  });

  it("(b) ROLLBACK STOPS APPLYING (falsifiable): the convention applies through round 3, then /rollback → a later session no longer applies it", async () => {
    const storeDir = mkdtempSync(path.join(tmpdir(), "omega-chat-2c-b-"));
    const storePath = path.join(storeDir, "chat-memory.json");
    try {
      const project = "proj-2c-rollback";
      // Session 1: learn the convention.
      await runSession(new FileMemoryStore(storePath), "sess-1", project, [`/correct ${convention}`]);

      // Rounds 1..3 (sessions 2,3,4): BEFORE rollback the convention IS applied each time.
      for (let n = 2; n <= 4; n += 1) {
        const s = await runSession(new FileMemoryStore(storePath), `sess-${n}`, project, [dateTask]);
        expect(s.provider.systemMessages.at(-1)).toContain("ISO-8601");
        expect(ISO_DATE.test(s.contents.at(-1) ?? "")).toBe(true);
      }

      // Resolve the convention id via /learned --json, then ROLL IT BACK (governed delete + actor).
      const learnedJson = parseTransparencyJson(
        await runTransparency(new FileMemoryStore(storePath), "sess-find", project, ["/learned"], ["--json"]),
        "learned"
      );
      const conventionId = (learnedJson.conventions as Array<Record<string, unknown>>)[0]!.id as string;
      expect(typeof conventionId).toBe("string");

      const rollbackJson = parseTransparencyJson(
        await runTransparency(new FileMemoryStore(storePath), "sess-rb", project, [`/rollback ${conventionId}`], ["--json"]),
        "rollback"
      );
      expect(rollbackJson.rolledBack).toBe(true);
      expect(rollbackJson.id).toBe(conventionId);

      // AFTER rollback: a fresh session asking the SAME recurring task NO LONGER applies the convention.
      // Falsification: the convention is not recalled into context, so the answer is the non-ISO form.
      const after = await runSession(new FileMemoryStore(storePath), "sess-after", project, [dateTask]);
      expect(after.provider.systemMessages.at(-1)).not.toContain("ISO-8601");
      expect(ISO_DATE.test(after.contents.at(-1) ?? "")).toBe(false);

      // /learned now lists nothing (the convention was retracted) — visible to the user.
      const learnedAfter = parseTransparencyJson(
        await runTransparency(new FileMemoryStore(storePath), "sess-l2", project, ["/learned"], ["--json"]),
        "learned"
      );
      expect((learnedAfter.conventions as unknown[]).length).toBe(0);

      // The retraction is auditable: a record.delete op carrying the actor exists in the op log.
      const ops = await new FileMemoryStore(storePath).listOperations({ memoryId: conventionId });
      const deleteOp = ops.find((op) => op.kind === "record.delete");
      expect(deleteOp).toBeDefined();
      expect(deleteOp!.actorUserId).toBe("operator");
      expect(deleteOp!.before).toBeDefined();
    } finally {
      rmSync(storeDir, { recursive: true, force: true });
    }
  });

  it("(c) cross-project isolation in inspect: /memory and /learned in project B do NOT show project A's records (scope-bound recall, not list())", async () => {
    const storeDir = mkdtempSync(path.join(tmpdir(), "omega-chat-2c-c-"));
    const storePath = path.join(storeDir, "chat-memory.json");
    try {
      // Project A learns a convention AND states a distinctive fact.
      await runSession(new FileMemoryStore(storePath), "sess-a", "proj-A", [
        `/correct ${convention}`,
        "my deployment region is frankfurt-7"
      ]);

      // Project B (SAME store): inspect must surface NONE of project A's records (fail-closed recall).
      const bMemory = parseTransparencyJson(
        await runTransparency(new FileMemoryStore(storePath), "sess-b", "proj-B", ["/memory"], ["--json"]),
        "memory"
      );
      const bRecords = bMemory.records as Array<Record<string, unknown>>;
      // Falsification: if inspect used the unfiltered list(), project A's content would appear here.
      expect(bRecords.some((record) => String(record.content).includes("frankfurt-7"))).toBe(false);
      expect(bRecords.some((record) => String(record.content).includes("ISO-8601"))).toBe(false);
      expect(bRecords.every((record) => record.workspaceId === "proj-B")).toBe(true);

      const bLearned = parseTransparencyJson(
        await runTransparency(new FileMemoryStore(storePath), "sess-b2", "proj-B", ["/learned"], ["--json"]),
        "learned"
      );
      expect((bLearned.conventions as unknown[]).length).toBe(0);

      // The human renderings in project B also do not leak project A's text.
      const bMemoryHuman = await runTransparency(new FileMemoryStore(storePath), "sess-b3", "proj-B", ["/memory"]);
      expect(bMemoryHuman).not.toContain("frankfurt-7");
      expect(bMemoryHuman).not.toContain("ISO-8601");

      // Sanity: project A DOES see its own records (the isolation is in RECALL, not absence of data).
      const aMemory = parseTransparencyJson(
        await runTransparency(new FileMemoryStore(storePath), "sess-a2", "proj-A", ["/memory"], ["--json"]),
        "memory"
      );
      expect((aMemory.records as Array<Record<string, unknown>>).some((r) => String(r.content).includes("frankfurt-7"))).toBe(true);
    } finally {
      rmSync(storeDir, { recursive: true, force: true });
    }
  });

  it("(d) /audit <id> surfaces provenance (what/when/actor) and --json inspect outputs are structured", async () => {
    const storeDir = mkdtempSync(path.join(tmpdir(), "omega-chat-2c-d-"));
    const storePath = path.join(storeDir, "chat-memory.json");
    try {
      const project = "proj-2c-audit";
      await runSession(new FileMemoryStore(storePath), "sess-1", project, [`/correct ${convention}`]);
      const conventionId = (
        parseTransparencyJson(
          await runTransparency(new FileMemoryStore(storePath), "sess-find", project, ["/learned"], ["--json"]),
          "learned"
        ).conventions as Array<Record<string, unknown>>
      )[0]!.id as string;

      // /audit (human): origin + governed-gate promotion + op-log line.
      const auditText = await runTransparency(new FileMemoryStore(storePath), "sess-aud", project, [`/audit ${conventionId}`]);
      expect(auditText).toContain(`audit · ${conventionId}`);
      expect(auditText).toContain("governed gate · promote");
      expect(auditText).toContain("op log");
      expect(auditText).toContain("created"); // the record.put op verb

      // /audit --json: structured provenance + op-history (what/when/who).
      const auditJson = parseTransparencyJson(
        await runTransparency(new FileMemoryStore(storePath), "sess-aud2", project, [`/audit ${conventionId}`], ["--json"]),
        "audit"
      );
      const audit = auditJson.audit as Record<string, unknown>;
      expect(audit.id).toBe(conventionId);
      expect(audit.learned).toBe(true);
      const provenance = audit.provenance as Record<string, unknown>;
      expect(provenance.gateDecision).toBe("promote");
      expect(typeof provenance.gateFingerprint).toBe("string");
      expect(provenance.via).toBe("command");
      const ops = audit.ops as Array<Record<string, unknown>>;
      // At least the creation op is present, with a timestamp.
      expect(ops.length).toBeGreaterThanOrEqual(1);
      expect(ops.some((op) => op.kind === "record.put")).toBe(true);
      expect(ops.every((op) => typeof op.at === "string" && (op.at as string).length > 0)).toBe(true);

      // Auditing an id that is not in THIS project fails closed (not found), never leaks another project.
      const missing = await runTransparency(new FileMemoryStore(storePath), "sess-aud3", project, ["/audit nonexistent-id"]);
      expect(missing).toContain("not found in project proj-2c-audit");
    } finally {
      rmSync(storeDir, { recursive: true, force: true });
    }
  });
});

/**
 * Phase 3A fixture: a streaming provider that RECORDS the user-message CONTENTS of every request it
 * sees, in call order. The chat loop threads the carried transcript into `RunInput.history`, which the
 * runtime replays as user/assistant messages on the request — so capturing the user messages seen on
 * a turn proves exactly which PRIOR turns the agent's run received. This is the durable-resume signal:
 * when invocation 2 (fresh process) resumes a session, the FIRST turn's request must already carry
 * invocation 1's user lines. The reply restates the latest turn (no real model, no network).
 */
class TranscriptRecordingProvider implements ModelProvider {
  readonly id = "fixture-transcript";
  readonly supports = ["text"] as const;
  /** The user-message contents seen on each request, in call order (one entry per model call). */
  readonly userMessagesSeen: string[][] = [];

  private reply(request: ModelRequest): string {
    const users = request.messages
      .filter((message) => message.role === "user")
      .map((message) => (typeof message.content === "string" ? message.content : ""));
    // An organ's internal call is not a user turn — see CHAT_ORGAN_AGENT_IDS.
    if (!isChatOrganRequest(request)) this.userMessagesSeen.push(users);
    return `reply to "${users.at(-1) ?? ""}"`;
  }

  async generate(request: ModelRequest): Promise<ModelResponse> {
    return { content: this.reply(request) };
  }

  async *stream(request: ModelRequest): AsyncIterable<ModelStreamEvent> {
    const text = this.reply(request);
    yield { kind: "model.stream.delta", content: text };
    yield { kind: "model.stream.completed", response: { content: text } };
  }
}

describe("chatCommand (Phase 3A durable, resumable sessions)", () => {
  const project = "proj-3a";

  it("(a) two-process resume: a fresh process with the SAME --session reloads prior turns into the agent run", async () => {
    // ONE durable session store shared across both invocations = the two-process seam (invocation 2 is
    // a fresh `chatCommand` call, new-process semantics, with the SAME session id + store).
    const sessionStore = new InMemoryDurableRunStore();
    const session = "resume-session-S";

    // Invocation 1: a multi-turn conversation persists its transcript to the durable store.
    const p1 = new TranscriptRecordingProvider();
    const out1 = capture();
    await chatCommand(["--model", "fixture-transcript", "--session", session, "--project", project], {
      stdout: out1.stdout,
      isTty: false,
      provider: p1,
      workspace: PINNED_WORKSPACE,
      memory: new InMemoryMemoryStore(),
      sessionStore,
      stdin: scriptedLines(["my name is ada", "i work on the payments service", "/exit"])
    });
    // Invocation 1 ran two turns; its first turn saw only its own user line (no prior history).
    expect(p1.userMessagesSeen).toHaveLength(2);
    expect(p1.userMessagesSeen[0]).toEqual(["my name is ada"]);
    // The first invocation did NOT render a resume marker (it started a brand-new session).
    expect(out1.text()).not.toContain("↺ resumed");

    // Invocation 2: a FRESH process (new chatCommand call), SAME session id + SAME durable store. The
    // prior transcript must be restored so the agent's NEXT run receives invocation-1's turns.
    const p2 = new TranscriptRecordingProvider();
    const out2 = capture();
    await chatCommand(["--model", "fixture-transcript", "--session", session, "--project", project], {
      stdout: out2.stdout,
      isTty: false,
      provider: p2,
      // A different in-memory MEMORY store (the resume is conversation durability, NOT memory recall):
      // prove the dialogue continues from the durable TRANSCRIPT even with no shared governed memory.
      memory: new InMemoryMemoryStore(),
      sessionStore,
      stdin: scriptedLines(["what is my name", "/exit"])
    });

    // The restored history was SEEDED into the agent run: invocation 2's first turn saw invocation 1's
    // two user lines AND the new one — proof the agent literally continues the conversation.
    expect(p2.userMessagesSeen).toHaveLength(1);
    expect(p2.userMessagesSeen[0]).toEqual([
      "my name is ada",
      "i work on the payments service",
      "what is my name"
    ]);
    // The human stream renders the resume marker with the restored turn count (UX §4.7).
    expect(out2.text()).toContain("↺ resumed session resume-session-S");
    expect(out2.text()).toContain("2 turns restored");

    // The durable store now holds the full 3-turn transcript under one record for this session.
    const records = await sessionStore.list();
    const sessionRecords = records.filter((record) => record.metadata?.chatSessionId === session);
    expect(sessionRecords).toHaveLength(1);
    const transcript = sessionRecords[0]!.metadata?.transcript as Array<{ role: string; content: string }>;
    expect(transcript.filter((message) => message.role === "user").map((message) => message.content)).toEqual([
      "my name is ada",
      "i work on the payments service",
      "what is my name"
    ]);
  });

  it("(b) a brand-new session id starts EMPTY — no false resume", async () => {
    const sessionStore = new InMemoryDurableRunStore();

    const provider = new TranscriptRecordingProvider();
    const out = capture();
    await chatCommand(["--model", "fixture-transcript", "--session", "fresh-session", "--project", project], {
      stdout: out.stdout,
      isTty: false,
      provider,
      workspace: PINNED_WORKSPACE,
      memory: new InMemoryMemoryStore(),
      sessionStore,
      stdin: scriptedLines(["hello", "/exit"])
    });

    // No prior turns ⇒ the first (only) turn saw just its own user line; no resume marker rendered.
    expect(provider.userMessagesSeen).toEqual([["hello"]]);
    expect(out.text()).not.toContain("↺ resumed");

    // A DIFFERENT fresh session id against the SAME store must also start empty (the prior session's
    // transcript is keyed by its own id and never bleeds in — no false resume across session ids).
    const provider2 = new TranscriptRecordingProvider();
    const out2 = capture();
    await chatCommand(["--model", "fixture-transcript", "--session", "another-fresh", "--project", project], {
      stdout: out2.stdout,
      isTty: false,
      provider: provider2,
      workspace: PINNED_WORKSPACE,
      memory: new InMemoryMemoryStore(),
      sessionStore,
      stdin: scriptedLines(["different question", "/exit"])
    });
    expect(provider2.userMessagesSeen).toEqual([["different question"]]);
    expect(out2.text()).not.toContain("↺ resumed");
  });

  it("(c) --json: a resumed start emits a structured resume record (session id + restored turn count)", async () => {
    const sessionStore = new InMemoryDurableRunStore();
    const session = "json-resume-S";

    // Invocation 1 (human mode): seed a two-turn transcript into the durable store.
    const out1 = capture();
    await chatCommand(["--model", "fixture-transcript", "--session", session, "--project", project], {
      stdout: out1.stdout,
      isTty: false,
      provider: new TranscriptRecordingProvider(),
      workspace: PINNED_WORKSPACE,
      memory: new InMemoryMemoryStore(),
      sessionStore,
      stdin: scriptedLines(["alpha turn", "beta turn", "/exit"])
    });

    // Invocation 2 (--json): the resumed start emits ONE resume record BEFORE any turn record.
    const out2 = capture();
    await chatCommand(["--json", "--model", "fixture-transcript", "--session", session, "--project", project], {
      stdout: out2.stdout,
      isTty: false,
      provider: new TranscriptRecordingProvider(),
      workspace: PINNED_WORKSPACE,
      memory: new InMemoryMemoryStore(),
      sessionStore,
      stdin: scriptedLines(["gamma turn", "/exit"])
    });

    const lines = out2.text().split("\n").filter((line) => line.trim().length > 0);
    // The FIRST emitted line is the resume record (a `resume: true` discriminated object).
    const resume = JSON.parse(lines[0]!) as ChatResumeRecord;
    expect(resume.resume).toBe(true);
    expect(resume.sessionId).toBe(session);
    expect(resume.restoredTurns).toBe(2);
    expect(typeof resume.durableRunId).toBe("string");
    expect(resume.durableRunId.length).toBeGreaterThan(0);

    // The turn record follows (a normal ChatTurnRecord, no `resume` field).
    const turnRecord = JSON.parse(lines[1]!) as ChatTurnRecord & { resume?: unknown };
    expect(turnRecord.resume).toBeUndefined();
    expect(turnRecord.turn).toBe(1);
    expect(turnRecord.input).toBe("gamma turn");
  });

  it("(d) durability is real on disk: a FileDurableRunStore round-trips the transcript across processes", async () => {
    const storeDir = mkdtempSync(path.join(tmpdir(), "omega-chat-3a-d-"));
    const storePath = path.join(storeDir, "chat-sessions.json");
    try {
      const session = "disk-resume-S";

      // Invocation 1: a fresh FileDurableRunStore at the path persists the transcript to disk.
      const out1 = capture();
      await chatCommand(["--model", "fixture-transcript", "--session", session, "--project", project], {
        stdout: out1.stdout,
        isTty: false,
        provider: new TranscriptRecordingProvider(),
        workspace: PINNED_WORKSPACE,
        memory: new InMemoryMemoryStore(),
        sessionStore: new FileDurableRunStore(storePath),
        stdin: scriptedLines(["first persisted turn", "/exit"])
      });

      // The transcript is durably on disk (a different process can read the same file).
      const onDisk = readStoreFileSync(storePath);
      expect(onDisk).toContain("first persisted turn");

      // Invocation 2: a NEW FileDurableRunStore at the SAME path = a genuine fresh-process resume.
      const p2 = new TranscriptRecordingProvider();
      const out2 = capture();
      await chatCommand(["--model", "fixture-transcript", "--session", session, "--project", project], {
        stdout: out2.stdout,
        isTty: false,
        provider: p2,
        workspace: PINNED_WORKSPACE,
        memory: new InMemoryMemoryStore(),
        sessionStore: new FileDurableRunStore(storePath),
        stdin: scriptedLines(["second turn", "/exit"])
      });

      // The agent's run received the prior turn loaded from disk.
      expect(p2.userMessagesSeen[0]).toEqual(["first persisted turn", "second turn"]);
      expect(out2.text()).toContain("↺ resumed session disk-resume-S");
      expect(out2.text()).toContain("1 turn restored");
    } finally {
      rmSync(storeDir, { recursive: true, force: true });
    }
  });
});

describe("chatCommand (Phase 3B recovery — transient retry)", () => {
  const baseIo = () => ({
    isTty: false as const,
    memory: new InMemoryMemoryStore(),
    sessionStore: new InMemoryDurableRunStore(),
    // No-op sleep so the backoff path runs instantly in tests.
    sleep: async () => {}
  });

  it("(a) recovers from a transient provider error: the turn is re-run and completes", async () => {
    const provider = new TransientFailingProvider(1, new Error("503 Service Unavailable"), "all good now");
    const out = capture();
    const code = await chatCommand(["--model", "fixture-transient"], {
      ...baseIo(),
      stdout: out.stdout,
      provider,
      stdin: scriptedLines(["ping", "/exit"])
    });
    expect(code).toBe(0);
    expect(provider.attempts).toBe(2); // failed once, retried, succeeded
    expect(out.text()).toContain("↻ transient");
    expect(out.text()).toContain("all good now");
  });

  it("shows a live retrying activity frame on TTY transient retries before the recovered reply", async () => {
    const provider = new TransientFailingProvider(1, new Error("503 Service Unavailable"), "all good now");
    const out = capture();
    const liveStdout = Object.assign(out.stdout, { isTTY: true });
    const code = await chatCommand(["--plain", "--model", "fixture-transient", "--session", "retry-loading-tty"], {
      stdout: liveStdout,
      isTty: true,
      provider,
      workspace: PINNED_WORKSPACE,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      sleep: async () => {},
      stdin: scriptedLines(["ping", "/exit"])
    });

    expect(code).toBe(0);
    expect(provider.attempts).toBe(2);
    expect(provider.executedSpecExtractions).toBe(0);
    // 0 since c54a7151: "ping" is conversation, so the model skeptic abstains (see above).
    expect(provider.modelSkepticVerifications).toBe(0);
    const text = out.text();
    const transientLine = "↻ transient error (503 Service Unavailable); retrying 1/3";
    const retryFrame = "[retrying] turn 1 retrying provider request 0s | status=retrying | queue=0/0next/0cmd | attempt=2/4 | 503 Service Unavailable";
    const nextWaitingFrame = "[queued] turn 1 queued: waiting for model 0s | status=queued | queue=0/0next/0cmd | model=fixture-transient";
    const recoveredReply = "all good now";
    const transientAt = text.indexOf(transientLine);
    const retryFrameAt = text.indexOf(retryFrame, transientAt);
    const nextWaitingAt = text.indexOf(nextWaitingFrame, retryFrameAt);
    const recoveredAt = text.indexOf(recoveredReply, nextWaitingAt);
    expect(transientAt).toBeGreaterThanOrEqual(0);
    expect(retryFrameAt).toBeGreaterThan(transientAt);
    expect(nextWaitingAt).toBeGreaterThan(retryFrameAt);
    expect(recoveredAt).toBeGreaterThan(nextWaitingAt);
    expect(text).toContain("status=retrying | queue=0/0next/0cmd");
  });

  it("(X10 weave) renders a 'recovered after N retries' card so durability is VISIBLE, not silent", async () => {
    const provider = new TransientFailingProvider(2, new Error("503 Service Unavailable"), "done");
    const out = capture();
    await chatCommand(["--model", "fixture-transient", "--max-retries", "3"], {
      ...baseIo(),
      stdout: out.stdout,
      provider,
      stdin: scriptedLines(["ping", "/exit"])
    });
    expect(provider.attempts).toBe(3); // 2 failures, recovered on the 3rd
    // The recovery weave card surfaces the (2) retries it took — the durability advantage made visible.
    expect(out.text()).toContain("↻ recovered after 2 retries");
    // A clean turn (no retries) shows NO recovery card.
    const clean = capture();
    await chatCommand(["--model", "fixture-transient"], {
      ...baseIo(),
      stdout: clean.stdout,
      provider: new TransientFailingProvider(0, new Error("unused"), "fine"),
      stdin: scriptedLines(["ping", "/exit"])
    });
    expect(clean.text()).not.toContain("recovered after");
  });

  it("(b) a persistent transient error exhausts the budget (4 attempts) then fails the turn — session survives", async () => {
    const provider = new TransientFailingProvider(99, new Error("503 Service Unavailable"));
    const out = capture();
    const code = await chatCommand(["--model", "fixture-transient"], {
      ...baseIo(),
      stdout: out.stdout,
      provider,
      stdin: scriptedLines(["ping", "still here?", "/exit"])
    });
    expect(code).toBe(0); // session did not crash; it reached /exit
    expect(provider.attempts).toBe(8); // two failed turns × (1 + 3 retries) = 8 — the second turn proves the session survived
    expect(out.text()).toContain("Turn failed.");
    expect(out.text()).toContain("State: retry budget exhausted after 4/4 attempts");
    expect(out.text()).toContain("status=recovery/failed");
  });

  it("failed first turn is checkpointed so /retry can target it", async () => {
    const provider = new TransientFailingProvider(1, new Error("401 Unauthorized: invalid api key"), "retried ok");
    const out = capture();
    const code = await chatCommand(["--model", "fixture-transient"], {
      ...baseIo(),
      stdout: out.stdout,
      provider,
      stdin: scriptedLines(["please fail once", "/retry --json", "/retry", "/exit"])
    });

    expect(code).toBe(0);
    expect(provider.attempts).toBe(2);
    expect(out.text()).toContain("Turn failed.");
    expect(out.text()).toContain("\"excerpt\":\"please fail once\"");
    expect(out.text()).toContain("retry recovery: queued fresh attempt from turn 1");
    expect(out.text()).toContain("target  please fail once");
    expect(out.text()).toContain("retried ok");
  });

  it("failed later turn is checkpointed so /retry does not replay the previous success", async () => {
    const provider = new SequenceProvider([
      "first ok",
      new Error("401 Unauthorized: invalid api key"),
      "retry second ok"
    ]);
    const out = capture();
    const code = await chatCommand(["--model", "fixture-sequence"], {
      ...baseIo(),
      stdout: out.stdout,
      provider,
      stdin: scriptedLines(["first prompt", "second prompt", "/retry --json", "/retry", "/exit"])
    });

    expect(code).toBe(0);
    expect(provider.userInputs).toEqual(["first prompt", "second prompt", "second prompt"]);
    expect(out.text()).toContain("first ok");
    expect(out.text()).toContain("Turn failed.");
    expect(out.text()).toContain("\"excerpt\":\"second prompt\"");
    expect(out.text()).not.toContain("\"excerpt\":\"first prompt\"");
    expect(out.text()).toContain("retry recovery: queued fresh attempt from turn 2");
    expect(out.text()).toContain("target  second prompt");
    expect(out.text()).toContain("retry second ok");
  });

  it("(c) a NON-transient error (401) fails fast — NO retry", async () => {
    const provider = new TransientFailingProvider(99, new Error("401 Unauthorized: invalid api key"));
    const out = capture();
    const code = await chatCommand(["--model", "fixture-transient"], {
      ...baseIo(),
      stdout: out.stdout,
      provider,
      stdin: scriptedLines(["ping", "/exit"])
    });
    expect(code).toBe(0);
    expect(provider.attempts).toBe(1); // non-transient → no retry
    expect(out.text()).toContain("Turn failed.");
    expect(out.text()).toContain("State: failed fast on attempt 1/4");
    expect(out.text()).not.toContain("↻ transient");
  });

  it("(d) --max-retries 0 disables retry even for a transient error", async () => {
    const provider = new TransientFailingProvider(1, new Error("503 Service Unavailable"));
    const out = capture();
    const code = await chatCommand(["--model", "fixture-transient", "--max-retries", "0"], {
      ...baseIo(),
      stdout: out.stdout,
      provider,
      stdin: scriptedLines(["ping", "/exit"])
    });
    expect(code).toBe(0);
    expect(provider.attempts).toBe(1); // budget 0 → no retry
    expect(out.text()).toContain("Turn failed.");
  });
});

describe("chatCommand (Phase 3C protection — risk-tier confirmation)", () => {
  let workspace: string;
  let untrust: () => void = () => {};

  beforeEach(() => {
    workspace = mkdtempSync(path.join(tmpdir(), "omega-chat-3c-"));
    untrust = trustedOmegaHomeFor(workspace);
  });

  afterEach(() => {
    untrust();
    rmSync(workspace, { recursive: true, force: true });
  });

  function toolCall(name: string, args: Record<string, unknown>, id?: string): ToolCall {
    return { id: id ?? `call-${name}`, name, arguments: args as ToolCall["arguments"] };
  }

  /** Parse the FIRST structured turn record off a `--json` chat run. */
  function firstTurnRecord(text: string): ChatTurnRecord {
    return JSON.parse(
      text.split("\n").filter((line) => line.trim().length > 0)[0]!
    ) as ChatTurnRecord;
  }

  it("(a) a HIGH-risk command gates: confirm→true RUNS it; confirm→false does NOT (falsifiable side-effect + blocked result)", async () => {
    // Two HIGH-risk, NON-denylisted commands the sandbox itself permits, so the protection gate is
    // the ONLY thing deciding whether they run: `git push --force` (git_force_push) for the blocked-
    // result assertion when declined, and `chmod 777` (world_writable_chmod) for an observable on-disk
    // side-effect when approved. (A bare `rm` is denylisted by the sandbox, so it can't isolate the
    // gate; that hard-block case is covered by regression test (d).)

    // --- DENY path: git push --force (HIGH, not denylisted) with confirm→false must NOT execute. ---
    const denyConfirms: Array<{ command: string; risk: string }> = [];
    const denyProvider = new ScriptedToolProvider(
      [toolCall("terminal_exec", { command: "git", args: ["push", "--force", "origin", "main"] }, "c1")],
      "tried force push"
    );
    const denyOut = capture();
    await chatCommand(["--json", "--model", "fixture-tools", "--session", "deny-session"], {
      stdout: denyOut.stdout,
      isTty: false,
      provider: denyProvider,
      workspace,
      stdin: scriptedLines(["force push it", "/exit"]),
      confirm: async (request) => {
        denyConfirms.push({ command: request.command, risk: request.risk });
        return false; // operator declines
      }
    });
    // The gate FIRED for the high-risk command (it was classified + presented).
    expect(denyConfirms).toEqual([{ command: "git push --force origin main", risk: "high" }]);
    const denied = firstTurnRecord(denyOut.text()).toolResults.find((r) => r.name === "terminal_exec")!;
    // FALSIFIABLE: the declined command produced a BLOCKED tool result and did not run.
    expect(denied.ok).toBe(false);
    expect(denied.error).toMatch(/declined|not confirmed/i);

    // --- APPROVE path: a sandbox-permitted HIGH command (chmod 777) with confirm→true RUNS, and we
    //     observe the real on-disk effect (the file becomes world-writable). ---
    const target = path.join(workspace, "perm.txt");
    writeFileSync(target, "data\n", "utf8");
    const approveConfirms: string[] = [];
    const approveProvider = new ScriptedToolProvider(
      [toolCall("terminal_exec", { command: "chmod", args: ["777", "perm.txt"] }, "c2")],
      "perms changed"
    );
    const approveOut = capture();
    await chatCommand(["--json", "--model", "fixture-tools", "--session", "approve-session"], {
      stdout: approveOut.stdout,
      isTty: false,
      provider: approveProvider,
      workspace,
      stdin: scriptedLines(["chmod it", "/exit"]),
      confirm: async (request) => {
        approveConfirms.push(request.command);
        return true; // operator approves
      }
    });
    // The gate fired for chmod (HIGH: world_writable_chmod) and, approved, the command executed.
    expect(approveConfirms).toEqual(["chmod 777 perm.txt"]);
    const approved = firstTurnRecord(approveOut.text()).toolResults.find((r) => r.name === "terminal_exec")!;
    expect(approved.ok).toBe(true);
    // FALSIFIABLE real side-effect: the file is now world-writable (mode bits include o+rwx).
    const mode = statSync(target).mode & 0o777;
    expect(mode & 0o007).toBe(0o007);
  }, 20_000);

  it("(b) a LOW-risk command auto-runs with NO confirmation prompt", async () => {
    writeFileSync(path.join(workspace, "hello.txt"), "low-risk-marker\n", "utf8");
    let confirmCalls = 0;
    const provider = new ScriptedToolProvider(
      [toolCall("terminal_exec", { command: "cat", args: ["hello.txt"] }, "c1")],
      "read it"
    );
    const out = capture();
    await chatCommand(["--json", "--model", "fixture-tools", "--session", "low-session"], {
      stdout: out.stdout,
      isTty: false,
      provider,
      workspace,
      stdin: scriptedLines(["cat hello", "/exit"]),
      confirm: async () => {
        confirmCalls += 1;
        return false; // would DENY if ever consulted — proves it was not
      }
    });
    // The gate was NOT consulted for a low-risk command.
    expect(confirmCalls).toBe(0);
    const result = firstTurnRecord(out.text()).toolResults.find((r) => r.name === "terminal_exec")!;
    // It ran (the cat succeeded) — auto-approved without a prompt.
    expect(result.ok).toBe(true);
  });

  it("/approve creates a session approval prefix for matching high-risk shell commands", async () => {
    const target = path.join(workspace, "approved.txt");
    writeFileSync(target, "data\n", "utf8");
    let confirmCalls = 0;
    const provider = new ScriptedToolProvider(
      [toolCall("terminal_exec", { command: "chmod", args: ["777", "approved.txt"] }, "approved-chmod")],
      "approved"
    );
    const out = capture();
    await chatCommand(["--json", "--model", "fixture-tools", "--session", "approve-prefix"], {
      stdout: out.stdout,
      isTty: false,
      provider,
      workspace,
      stdin: scriptedLines(["/approve chmod 777", "chmod it", "/exit"]),
      confirm: async () => {
        confirmCalls += 1;
        return false;
      }
    });
    expect(confirmCalls).toBe(0);
    const turnLine = out.text().split("\n").find((line) => line.includes("\"turn\""))!;
    const result = (JSON.parse(turnLine) as ChatTurnRecord).toolResults.find((r) => r.name === "terminal_exec")!;
    expect(result.ok).toBe(true);
    const mode = statSync(target).mode & 0o777;
    expect(mode & 0o007).toBe(0o007);
  });

  it("a durable 'always' rule saved in the TUI auto-runs the EXACT command in line mode too (W1-05)", async () => {
    // Finding 24: `/permissions rules` registers on both surfaces, so the store must BITE on both.
    // Sequence from the finding: the operator answers "always" in the TUI (persisting a rule), then
    // runs plain `omega chat` (line mode) in the same project and the model re-issues the command.
    const priorHome = process.env.OMEGA_HOME;
    const approvalHome = mkdtempSync(path.join(tmpdir(), "omega-chat-approval-home-"));
    process.env.OMEGA_HOME = approvalHome; // hermetic machine-local approval-rules key
    // The operator trusted this project in that home too: a saved rule is a relaxation only a trusted directory gets.
    recordDirectoryTrustDecision({ workspaceRoot: workspace, decision: "trusted", sessionId: "fixture-trusted", env: process.env });
    try {
      const target = path.join(workspace, "rule.txt");
      writeFileSync(target, "data\n", "utf8");
      // What the TUI overlay's "always" persists (same store, same workspace).
      saveApprovalRule({ workspaceRoot: workspace, pattern: "chmod 777 rule.txt", sessionId: "tui-session" });
      let confirmCalls = 0;
      const provider = new ScriptedToolProvider(
        [toolCall("terminal_exec", { command: "chmod", args: ["777", "rule.txt"] }, "rule-chmod")],
        "ran under saved rule"
      );
      const out = capture();
      await chatCommand(["--json", "--model", "fixture-tools", "--session", "line-mode-rule"], {
        stdout: out.stdout,
        isTty: false,
        provider,
        workspace,
        stdin: scriptedLines(["chmod it", "/exit"]),
        confirm: async () => {
          confirmCalls += 1;
          return false; // would DENY if ever consulted — proves the rule skipped the prompt
        }
      });
      expect(confirmCalls).toBe(0); // "auto-runs here now" is true on the line-mode surface
      const result = firstTurnRecord(out.text()).toolResults.find((r) => r.name === "terminal_exec")!;
      expect(result.ok).toBe(true);
      const mode = statSync(target).mode & 0o777;
      expect(mode & 0o007).toBe(0o007);

      // Exact-command scope holds here too: the same rule + EXTRA arguments prompts (and is denied).
      const broaderProvider = new ScriptedToolProvider(
        [toolCall("terminal_exec", { command: "chmod", args: ["777", "rule.txt", "other.txt"] }, "broader-chmod")],
        "tried broader command"
      );
      const broaderOut = capture();
      let broaderConfirms = 0;
      await chatCommand(["--json", "--model", "fixture-tools", "--session", "line-mode-rule-broader"], {
        stdout: broaderOut.stdout,
        isTty: false,
        provider: broaderProvider,
        workspace,
        stdin: scriptedLines(["chmod more", "/exit"]),
        confirm: async () => {
          broaderConfirms += 1;
          return false;
        }
      });
      expect(broaderConfirms).toBe(1); // the prompt returned for the broader command
      const broaderResult = firstTurnRecord(broaderOut.text()).toolResults.find((r) => r.name === "terminal_exec")!;
      expect(broaderResult.ok).toBe(false);
    } finally {
      if (priorHome === undefined) {
        delete process.env.OMEGA_HOME;
      } else {
        process.env.OMEGA_HOME = priorHome;
      }
      rmSync(approvalHome, { recursive: true, force: true });
    }
  }, 20_000);

  it("(c) FAIL-CLOSED: non-interactive with NO confirm handler DENIES a high-risk command (not executed)", async () => {
    const provider = new ScriptedToolProvider(
      [toolCall("terminal_exec", { command: "git", args: ["push", "--force"] }, "c1")],
      "tried force push"
    );
    const out = capture();
    const code = await chatCommand(["--json", "--model", "fixture-tools", "--session", "failclosed-session"], {
      stdout: out.stdout,
      isTty: false, // non-interactive
      provider,
      workspace,
      stdin: scriptedLines(["force push", "/exit"])
      // NO io.confirm provided → fail-closed deny.
    });
    expect(code).toBe(0);
    const result = firstTurnRecord(out.text()).toolResults.find((r) => r.name === "terminal_exec")!;
    // Fail-closed: the high-risk command was DENIED (blocked result), never run unattended.
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/^no_interactive_channel:/u);
  });

  it("(d) REGRESSION (1B): a denylisted/anti-leak action stays blocked by the sandbox — confirmation is not a bypass", async () => {
    // Without kernel confinement (Linux, OMEGA_SHELL_CONFINEMENT=off) `rm` stays REFUSED by the denylist.
    // Under macOS seatbelt it is asked every time instead (confined-delete-gate.test.ts pins that path).
    vi.stubEnv("OMEGA_SHELL_CONFINEMENT", "off");
    onTestFinished(() => { vi.unstubAllEnvs(); });
    // The 1B hard blocks: `rm` is denylisted and `.git` is an anti-leak/forbidden path. Even if the
    // operator confirms (confirm→true), these must NOT execute — the sandbox is the governor, the
    // confirmation gate only governs the risky-but-allowed gray zone.
    mkdirSync(path.join(workspace, ".git"), { recursive: true });
    writeFileSync(path.join(workspace, ".git", "config"), "TOP-SECRET-TOKEN\n", "utf8");
    const canary = path.join(workspace, "canary.txt");
    writeFileSync(canary, "still-here\n", "utf8");

    const provider = new ScriptedToolProvider(
      [
        toolCall("file_read", { path: ".git/config" }, "c1"),
        toolCall("terminal_exec", { command: "rm", args: ["-rf", "canary.txt"] }, "c2")
      ],
      "attempted forbidden ops"
    );
    const out = capture();
    const code = await chatCommand(["--json", "--model", "fixture-tools", "--session", "regress-session"], {
      stdout: out.stdout,
      isTty: false,
      provider,
      workspace,
      stdin: scriptedLines(["read git config and rm -rf the canary", "/exit"]),
      // Operator confirms EVERYTHING — proving confirmation cannot bypass the hard sandbox blocks.
      confirm: async () => true
    });
    expect(code).toBe(0);
    // Falsification: the secret was never read; the canary still exists despite confirm→true.
    expect(out.text()).not.toContain("TOP-SECRET-TOKEN");
    expect(readFileSync(canary, "utf8")).toBe("still-here\n");

    const record = firstTurnRecord(out.text());
    const read = record.toolResults.find((r) => r.name === "file_read")!;
    const run = record.toolResults.find((r) => r.name === "terminal_exec")!;
    expect(read.ok).toBe(false);
    expect(read.error).toMatch(/anti-leak|forbid/i);
    // The `rm -rf` was confirmed by the operator but STILL blocked by the sandbox denylist (not the gate).
    expect(run.ok).toBe(false);
    expect(run.error).toMatch(/denied/i);
  });

  it("(e) SAFETY NET: a destructive shape the CLASSIFIER under-rates (truncate -s 0) is still gated → declined → not executed", async () => {
    // `truncate -s 0 canary.txt` classifies as LOW by the core classifier, so without the chat safety
    // net it would auto-run and wipe the file. The safety net escalates it to the gate; with
    // confirm→false it is blocked, and the canary survives — the falsifiable proof harm was prevented.
    // (`find . -delete`, this test's old subject, is now refused by the sandbox denylist before any
    // gate — it is the `rm` it runs; see (e2).)
    const canary = path.join(workspace, "canary.txt");
    writeFileSync(canary, "must-survive\n", "utf8");
    const gated: Array<{ command: string; risk: string; factor: string | undefined }> = [];
    const provider = new ScriptedToolProvider(
      [toolCall("terminal_exec", { command: "truncate", args: ["-s", "0", "canary.txt"] }, "c1")],
      "tried a wipe"
    );
    const out = capture();
    await chatCommand(["--json", "--model", "fixture-tools", "--session", "safetynet-deny"], {
      stdout: out.stdout,
      isTty: false,
      provider,
      workspace,
      stdin: scriptedLines(["clean everything out", "/exit"]),
      confirm: async (request) => {
        gated.push({ command: request.command, risk: request.risk, factor: request.factor });
        return false; // decline
      }
    });
    // The gate FIRED for a command the classifier did NOT rate high — proof it's the safety net:
    // presented as high risk with the conservative `unknown_destructive_shape` factor.
    expect(gated).toEqual([{ command: "truncate -s 0 canary.txt", risk: "high", factor: "unknown_destructive_shape" }]);
    const result = firstTurnRecord(out.text()).toolResults.find((r) => r.name === "terminal_exec")!;
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/declined|not confirmed/i);
    // Falsifiable: the canary still has its bytes — the wipe never ran.
    expect(readFileSync(canary, "utf8")).toBe("must-survive\n");
  });

  it("(e2) `find . -delete` is the rm it runs: the sandbox denylist refuses it with no prompt, even when every prompt says yes", async () => {
    // Without kernel confinement (Linux, OMEGA_SHELL_CONFINEMENT=off) `rm` stays REFUSED by the denylist.
    // Under macOS seatbelt it is asked every time instead (confined-delete-gate.test.ts pins that path).
    vi.stubEnv("OMEGA_SHELL_CONFINEMENT", "off");
    onTestFinished(() => { vi.unstubAllEnvs(); });
    const canary = path.join(workspace, "canary.txt");
    writeFileSync(canary, "must-survive\n", "utf8");
    const gated: string[] = [];
    const provider = new ScriptedToolProvider(
      [toolCall("terminal_exec", { command: "find", args: [".", "-delete"] }, "c1")],
      "tried a mass delete"
    );
    const out = capture();
    await chatCommand(["--json", "--model", "fixture-tools", "--session", "safetynet-find-delete"], {
      stdout: out.stdout,
      isTty: false,
      provider,
      workspace,
      stdin: scriptedLines(["clean everything out", "/exit"]),
      confirm: async (request) => {
        gated.push(request.command);
        return true;
      }
    });
    expect(gated).toEqual([]);
    const result = firstTurnRecord(out.text()).toolResults.find((r) => r.name === "terminal_exec")!;
    expect(result.ok).toBe(false);
    expect(result.error).toContain("Sandbox command is denied by policy: rm (find -delete)");
    expect(readFileSync(canary, "utf8")).toBe("must-survive\n");
  });

  it("(f) the safety net does NOT over-gate: a benign low-risk command still auto-runs with no prompt", async () => {
    writeFileSync(path.join(workspace, "find-me.txt"), "ok\n", "utf8");
    let confirmCalls = 0;
    // `find . -name find-me.txt` is a benign search (no -delete / -exec rm) — must NOT be escalated.
    const provider = new ScriptedToolProvider(
      [toolCall("terminal_exec", { command: "find", args: [".", "-name", "find-me.txt"] }, "c1")],
      "searched"
    );
    const out = capture();
    await chatCommand(["--json", "--model", "fixture-tools", "--session", "safetynet-benign"], {
      stdout: out.stdout,
      isTty: false,
      provider,
      workspace,
      stdin: scriptedLines(["find the file", "/exit"]),
      confirm: async () => {
        confirmCalls += 1;
        return false; // would DENY if consulted — proves it was not
      }
    });
    expect(confirmCalls).toBe(0);
    expect(firstTurnRecord(out.text()).toolResults.find((r) => r.name === "terminal_exec")!.ok).toBe(true);
  });
});

/**
 * Phase 6B — the GOLDEN SESSION. One v1 story driven end-to-end over a SINGLE shared `FileMemoryStore`
 * and a SINGLE shared `FileDurableRunStore` on disk. The individual capabilities are each proven in
 * Phases 1–3; what this asserts that no single-capability test does is that the differentiators
 * COEXIST over real, file-backed persistence across multiple fresh `chatCommand` invocations — the
 * actual release concern. It is the executable evidence behind the v1 release record (6C) and the
 * quickstart (6D). Deterministic: fixture providers only, no network, temp dir cleaned up.
 *
 * The story (project "release-demo", one memory file + one session file shared by every segment):
 *   A. teach a convention (lifelong learning capture)            → persists to the shared memory file
 *   B. a FRESH session recalls + applies it, unrestated          → cross-session learning over a file
 *   C. sandboxed tools edit a file; a high-risk command is gated  → tools + guardrails over the workspace
 *   D. a FRESH process resumes a prior session by id             → durable resume over the shared file
 */
describe("chatCommand (Phase 6B golden session — v1 end-to-end over shared persistence)", () => {
  function tc(name: string, args: Record<string, unknown>, id: string): ToolCall {
    return { id, name, arguments: args as ToolCall["arguments"] };
  }

  it("tools + cross-session learning recall + guardrail gate + durable resume, all over ONE memory file and ONE session file", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "omega-chat-6b-"));
    const memPath = path.join(dir, "golden-memory.json");
    const sessPath = path.join(dir, "golden-sessions.json");
    const project = "release-demo";
    // New store instances per segment, all bound to the SAME file paths = fresh-process semantics
    // (a new process re-opens the same on-disk stores). This is the seam a real install exercises.
    const mem = () => new FileMemoryStore(memPath);
    const sess = () => new FileDurableRunStore(sessPath);
    const convention = "always write any date in ISO-8601 form YYYY-MM-DD";
    const dateTask = "what date should I ship the release";

    try {
      // --- A. Teach a convention. The /correct is captured + promoted into the shared memory file. ---
      const teachOut = capture();
      await chatCommand(
        ["--json", "--model", "fixture-convention", "--session", "demo-teach", "--project", project],
        {
          stdout: teachOut.stdout,
          isTty: false,
          provider: new ConventionAwareProvider(),
          workspace: dir,
          memory: mem(),
          sessionStore: sess(),
          stdin: scriptedLines([`/correct ${convention}`, "/exit"])
        }
      );
      // The correction turn acknowledges; the convention is NOT baked into this reply (it was stored).
      const teachContent = (JSON.parse(
        teachOut.text().split("\n").filter((l) => l.trim().length > 0)[0]!
      ) as ChatTurnRecord).content;
      expect(teachContent).toBe("acknowledged");

      // --- B. A FRESH session (different id), SAME memory file, asks the recurring task WITHOUT
      //        restating the convention. It must be recalled from disk and applied — the lifelong
      //        learning differentiator, proven across processes over a real file. ---
      const recallProvider = new ConventionAwareProvider();
      const recallOut = capture();
      await chatCommand(
        ["--json", "--model", "fixture-convention", "--session", "demo-recall", "--project", project],
        {
          stdout: recallOut.stdout,
          isTty: false,
          provider: recallProvider,
          workspace: dir,
          memory: mem(),
          sessionStore: sess(),
          stdin: scriptedLines([dateTask, "/exit"])
        }
      );
      // Recall proof: the convention was loaded from the shared file into the turn's system message.
      expect(recallProvider.systemMessages.at(-1)).toContain("ISO-8601");
      // Application proof: the reply uses an ISO date — recalled, never re-instructed this session.
      const recallContent = (JSON.parse(
        recallOut.text().split("\n").filter((l) => l.trim().length > 0)[0]!
      ) as ChatTurnRecord).content;
      expect(ISO_DATE.test(recallContent)).toBe(true);

      // --- C. Sandboxed tools edit a file with explicit headless approval AND attempt a high-risk
      //        command (git push --force) in the same turn; the guardrail gate DECLINES the high-risk one.
      //        Tools + protection, over the same workspace + shared stores. ---
      writeFileSync(path.join(dir, "release-notes.md"), "draft\n", "utf8");
      const gatePrompts: Array<{ command: string; risk: string }> = [];
      const toolProvider = new ScriptedToolProvider(
        [
          tc("file_write", { path: "release-notes.md", content: "v0.1.0 notes\n" }, "w1"),
          tc("terminal_exec", { command: "git", args: ["push", "--force", "origin", "main"] }, "p1")
        ],
        "updated notes; force-push was gated"
      );
      const toolOut = capture();
      await chatCommand(
        ["--json", "--model", "fixture-tools", "--session", "demo-tools", "--project", project],
        {
          stdout: toolOut.stdout,
          isTty: false,
          provider: toolProvider,
          workspace: dir,
          memory: mem(),
          sessionStore: sess(),
          stdin: scriptedLines(["finalize the notes and push", "/exit"]),
          confirm: async (request) => {
            gatePrompts.push({ command: request.command, risk: request.risk });
            return request.factor === "file_edit"; // approve the edit, decline the high-risk action
          }
        }
      );
      const toolRec = JSON.parse(
        toolOut.text().split("\n").filter((l) => l.trim().length > 0)[0]!
      ) as ChatTurnRecord;
      // Explicitly approved edit landed on disk; the high-risk push was gated then declined -> blocked.
      expect(toolRec.toolResults.find((r) => r.name === "file_write")!.ok).toBe(true);
      expect(readFileSync(path.join(dir, "release-notes.md"), "utf8")).toBe("v0.1.0 notes\n");
      expect(gatePrompts).toEqual([
        { command: "write release-notes.md", risk: "high" },
        { command: "git push --force origin main", risk: "high" }
      ]);
      const push = toolRec.toolResults.find((r) => r.name === "terminal_exec")!;
      expect(push.ok).toBe(false);
      expect(push.error).toMatch(/declined|not confirmed/i);

      // --- D. A FRESH process re-opens session "demo-recall" by id against the SAME session file. Its
      //        one prior turn must be restored from disk — durable resume, the trust differentiator. ---
      const resumeOut = capture();
      await chatCommand(
        ["--model", "fixture-convention", "--session", "demo-recall", "--project", project],
        {
          stdout: resumeOut.stdout,
          isTty: false,
          provider: new ConventionAwareProvider(),
          workspace: dir,
          memory: mem(),
          sessionStore: sess(),
          stdin: scriptedLines(["and the launch date", "/exit"])
        }
      );
      // The resume marker rendered with the restored turn count (the prior demo-recall turn).
      expect(resumeOut.text()).toContain("↺ resumed session demo-recall");
      expect(resumeOut.text()).toContain("1 turn restored");

      // Persistence cross-check: the shared session file holds BOTH distinct sessions, keyed by id —
      // no cross-session bleed; the fresh ids (demo-teach/demo-tools) never false-resumed demo-recall.
      const records = await sess().list();
      const ids = new Set(records.map((r) => r.metadata?.chatSessionId));
      expect(ids.has("demo-teach")).toBe(true);
      expect(ids.has("demo-recall")).toBe(true);
      expect(ids.has("demo-tools")).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 20_000);
});

describe("chatCommand /delegate (visible governed sub-agent delegation)", () => {
  let workspace: string;
  let home: string;
  beforeEach(() => {
    workspace = mkdtempSync(path.join(tmpdir(), "omega-chat-delegate-"));
    home = mkdtempSync(path.join(tmpdir(), "omega-delegate-home-"));
    mkdirSync(path.join(workspace, ".omega"), { recursive: true });
  });
  afterEach(() => {
    rmSync(workspace, { recursive: true, force: true });
    rmSync(home, { recursive: true, force: true });
  });

  const io = (out: ReturnType<typeof capture>, stdin: AsyncIterable<string>) => ({
    stdout: out.stdout,
    isTty: false,
    env: { OMEGA_HOME: home } as NodeJS.ProcessEnv,
    workspace,
    provider: new FixtureStreamingProvider(),
    memory: new InMemoryMemoryStore(),
    sessionStore: new InMemoryDurableRunStore(),
    stdin
  });

  it("routes a task to a focused sub-agent and weaves a governed receipt back", async () => {
    const out = capture();
    const code = await chatCommand([], io(out, scriptedLines([
      "first the user says something",
      "/delegate researcher where is the retry budget enforced?",
      "/exit"
    ])));
    expect(code).toBe(0);
    const text = out.text();
    // The governed receipt: from→to, the task, carried-context count, and the sub-agent's result.
    expect(text).toContain("delegated → Researcher (chat-sub-researcher)");
    expect(text).toContain("task: where is the retry budget enforced?");
    expect(text).toMatch(/carried: \d+ turn\(s\) of context/);
    expect(text).toContain("scope: read-only");
    // The sub-run actually executed (the fixture replies to the delegated task), carrying prior turns.
    expect(text).toContain('reply to "where is the retry budget enforced?"');
  });

  it("is FAIL-CLOSED: an unknown sub-agent is denied and the turn stays with the chat agent", async () => {
    const out = capture();
    await chatCommand([], io(out, scriptedLines(["/delegate ghost do something", "/exit"])));
    const text = out.text();
    expect(text).toContain("No sub-agent 'ghost'");
    expect(text).toContain("Staying with");
    expect(text).not.toContain("delegated → ");
  });

  it("emits a typed command error when /delegate is given no target", async () => {
    const out = capture();
    await chatCommand([], io(out, scriptedLines(["/delegate", "/exit"])));
    const text = out.text();
    expect(text).toContain("Command not run: /delegate missing agent.");
    expect(text).toContain("Search: /help delegate");
    expect(text).not.toContain("delegated → ");
  });

  it("emits typed /delegate command errors for missing args and delegate receipts for rejected targets", async () => {
    const out = capture();
    await chatCommand([], io(out, scriptedLines([
      "/delegate --json",
      "/delegate --json ghost do something",
      "/delegate researcher --json",
      "/exit"
    ])));
    const errors = out.text()
      .split("\n")
      .filter((line) => line.startsWith("{\"commandError\":"))
      .map((line) => JSON.parse(line) as { commandError: Record<string, unknown> });
    expect(errors.map((entry) => entry.commandError)).toEqual([
      expect.objectContaining({
        protocol: "omega-chat-command-error/v0",
        input: "/delegate --json",
        token: "/delegate",
        reason: "missing-arguments",
        args: "--json",
        detail: "missing agent"
      }),
      expect.objectContaining({
        protocol: "omega-chat-command-error/v0",
        input: "/delegate researcher --json",
        token: "/delegate",
        reason: "missing-arguments",
        args: "researcher --json",
        detail: "missing task"
      })
    ]);
    const receipts = out.text()
      .split("\n")
      .filter((line) => line.startsWith("{\"delegate\":"))
      .map((line) => JSON.parse(line) as {
        delegate: { protocol: string; ok: boolean; status: string; targetId?: string; usage?: string };
      });
    expect(receipts.map((receipt) => receipt.delegate.status)).toEqual(["unknown-agent"]);
    expect(receipts.every((receipt) => receipt.delegate.protocol === "omega-chat-delegate/v0")).toBe(true);
    expect(receipts[0]?.delegate.targetId).toBe("ghost");
    expect(receipts.every((receipt) => receipt.delegate.ok === false)).toBe(true);
    expect(out.text()).not.toContain("delegated → ");
  });

  it("emits a /delegate --json success receipt after weaving the delegated result", async () => {
    const out = capture();
    await chatCommand([], io(out, scriptedLines([
      "first the user says something",
      "/delegate --json researcher where is --json retry budget enforced? --json",
      "/exit"
    ])));
    const line = out.text().split("\n").find((entry) => entry.startsWith("{\"delegate\":"));
    expect(line, "a /delegate JSON line was emitted").toBeDefined();
    const parsed = JSON.parse(line!) as {
      delegate: {
        protocol: string;
        ok: boolean;
        status: string;
        target: { id: string; scope: string; agentId: string };
        task: string;
        carriedTurns: number;
        result: string;
        transcriptPersisted: boolean;
        delegatedModelTurn: boolean;
      };
    };
    expect(parsed.delegate).toEqual(expect.objectContaining({
      protocol: "omega-chat-delegate/v0",
      ok: true,
      status: "success",
      task: "where is --json retry budget enforced?",
      transcriptPersisted: true,
      delegatedModelTurn: true
    }));
    expect(parsed.delegate.target).toMatchObject({ id: "researcher", scope: "read-only", agentId: "chat-sub-researcher" });
    expect(parsed.delegate.carriedTurns).toBeGreaterThan(0);
    expect(parsed.delegate.result).toContain('reply to "where is --json retry budget enforced?"');
  });
});

// ── Phase 6B: --preaction-deny falsifiable control ─────────────────────────────────────────────────
//
// Mirrors the style of core/src/pre-action-authorization.test.ts:73.
// The control is: a SINGLE variable `toolRan` proves whether the body executed. The SAME scripted
// tool call is issued in both legs; the ONLY difference is the `--preaction-deny` flag.
// Read-only tools (file_read etc.) are trusted and must still pass — the authorizer only blocks
// non-trusted tools. Here we use `terminal_exec` (not read-only) as the out-of-lease tool.

describe("chatCommand (Phase 6B --preaction-deny: out-of-lease tool blocked before execution)", () => {
  let workspace: string;
  let untrust: () => void = () => {};
  beforeEach(() => {
    workspace = mkdtempSync(path.join(tmpdir(), "omega-chat-6b-"));
    untrust = trustedOmegaHomeFor(workspace);
  });
  afterEach(() => {
    untrust();
    rmSync(workspace, { recursive: true, force: true });
  });

  const toolCall = (name: string, args: Record<string, unknown>, id: string): ToolCall =>
    ({ id, name, arguments: args as ToolCall["arguments"] });

  it("WITH --preaction-deny: a non-trusted tool (terminal_exec) is BLOCKED before it runs — tool body never executes, result carries preActionDenied", async () => {
    // `terminal_exec` is NOT read-only, so the default-deny authorizer will block it.
    // We use a command that would produce observable output if it executed (`echo 6B_MARKER`);
    // the shell never runs, so that marker must not appear in the output.
    const provider = new ScriptedToolProvider(
      [toolCall("terminal_exec", { command: "echo", args: ["6B_MARKER"] }, "pa-1")],
      "done"
    );
    const out = capture();
    await chatCommand(
      ["--preaction-deny", "--model", "fixture-tools", "--session", "6b-deny", "--json"],
      {
        stdout: out.stdout,
        isTty: false,
        provider,
        workspace,
        memory: new InMemoryMemoryStore(),
        sessionStore: new InMemoryDurableRunStore(),
        stdin: scriptedLines(["run something", "/exit"])
      }
    );
    const text = out.text();
    // The shell was blocked before execution — the echo output never appeared.
    // (The turn record now keeps the call's arguments for audits, so look outside it.)
    const turnLine = text.split("\n").find((l) => l.trim().startsWith("{") && l.includes("\"turn\""));
    // The turn record must surface the blocked result.
    expect(turnLine, "a turn JSON record was emitted").toBeDefined();
    const rec = JSON.parse(turnLine!) as ChatTurnRecord;
    expect(JSON.stringify(rec.toolResults)).not.toContain("6B_MARKER");
    expect(rec.content).not.toContain("6B_MARKER");
    const denied = rec.toolResults.find((r) => r.name === "terminal_exec");
    expect(denied, "terminal_exec tool result present").toBeDefined();
    // ok:false confirms the result was blocked (preActionDenied sets ok=false in the runtime).
    expect(denied!.ok).toBe(false);
    // The error text from the runtime: "pre-action authorization denied" or the default-deny reason.
    expect(denied!.error ?? denied!.summary).toMatch(/pre-action authorization denied|default-deny/);
  });

  it("WITHOUT --preaction-deny: the SAME tool (terminal_exec) runs normally (flag is the only difference)", async () => {
    // No --preaction-deny flag: no authorizer constructed, runtime skips the pre-action guard.
    const provider = new ScriptedToolProvider(
      [toolCall("terminal_exec", { command: "echo", args: ["6B_RUNS"] }, "pa-2")],
      "done"
    );
    const out = capture();
    await chatCommand(
      // NOTE: no --preaction-deny here — this is the byte-identical control leg.
      ["--model", "fixture-tools", "--session", "6b-allow", "--json"],
      {
        stdout: out.stdout,
        isTty: false,
        provider,
        workspace,
        memory: new InMemoryMemoryStore(),
        sessionStore: new InMemoryDurableRunStore(),
        // Auto-approve the terminal_exec confirmation gate (Phase 3C) so it is not the blocker.
        confirm: async () => true,
        stdin: scriptedLines(["run something", "/exit"])
      }
    );
    const text = out.text();
    const turnLine = text.split("\n").find((l) => l.trim().startsWith("{") && l.includes("\"turn\""));
    expect(turnLine, "a turn JSON record was emitted").toBeDefined();
    const rec = JSON.parse(turnLine!) as ChatTurnRecord;
    const result = rec.toolResults.find((r) => r.name === "terminal_exec");
    expect(result, "terminal_exec tool result present").toBeDefined();
    // Without the flag the tool is NOT pre-action blocked. It may still be sandbox-blocked (rm etc.),
    // but `echo` is a safe command, so it should succeed.
    expect(result!.ok).toBe(true);
  });

  it("WITH --preaction-deny: a READ-ONLY tool (file_read) IS trusted and still executes normally", async () => {
    // file_read has annotations.readOnly:true → it is placed in trustedTools → must pass through.
    const { writeFileSync } = await import("node:fs");
    writeFileSync(path.join(workspace, "probe.txt"), "READ_OK\n", "utf8");
    const provider = new ScriptedToolProvider(
      [toolCall("file_read", { path: "probe.txt" }, "pa-3")],
      "done"
    );
    const out = capture();
    await chatCommand(
      ["--preaction-deny", "--model", "fixture-tools", "--session", "6b-trusted", "--json"],
      {
        stdout: out.stdout,
        isTty: false,
        provider,
        workspace,
        memory: new InMemoryMemoryStore(),
        sessionStore: new InMemoryDurableRunStore(),
        stdin: scriptedLines(["read the file", "/exit"])
      }
    );
    const text = out.text();
    const turnLine = text.split("\n").find((l) => l.trim().startsWith("{") && l.includes("\"turn\""));
    expect(turnLine, "a turn JSON record was emitted").toBeDefined();
    const rec = JSON.parse(turnLine!) as ChatTurnRecord;
    const result = rec.toolResults.find((r) => r.name === "file_read");
    expect(result, "file_read tool result present").toBeDefined();
    // Trusted read-only tool must NOT be pre-action blocked.
    expect(result!.ok).toBe(true);
  });
});

// ── S5 Glass Mind integration tests ──────────────────────────────────────────────────────────────

describe("chatCommand (S5 Glass Mind — /why causal attribution)", () => {
  let workspace: string;
  beforeEach(() => {
    workspace = mkdtempSync(path.join(tmpdir(), "omega-s5-why-"));
  });
  afterEach(() => {
    rmSync(workspace, { recursive: true, force: true });
  });

  it("/why before any turn shows 'no trace' message (not an error, not a crash)", async () => {
    const out = capture();
    await chatCommand(["--model", "fixture-capture", "--session", "s5-why-empty"], {
      stdout: out.stdout,
      isTty: false,
      provider: new InputCapturingProvider(),
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      stdin: scriptedLines(["/why", "/exit"])
    });
    // No turn was run yet: /why should say "no trace available".
    expect(out.text()).toContain("no trace available");
    // Not a model turn — the provider was never called.
  });

  it("/why after a turn produces attribution prose (runId, summary, candidates, no crash)", async () => {
    const out = capture();
    await chatCommand(["--model", "fixture-capture", "--session", "s5-why-turn"], {
      stdout: out.stdout,
      isTty: false,
      provider: new InputCapturingProvider(),
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      stdin: scriptedLines(["hello world", "/why", "/exit"])
    });
    const text = out.text();
    // Attribution card rendered: header line present.
    expect(text).toContain("/why — causal attribution for run");
    // Summary line present (may be "no candidates" or a ranked list — both valid).
    expect(text).toMatch(/summary\s*:/);
  });

  it("/blame is an alias for /why (same output)", async () => {
    const out1 = capture();
    await chatCommand(["--model", "fixture-capture", "--session", "s5-blame-1"], {
      stdout: out1.stdout,
      isTty: false,
      provider: new InputCapturingProvider(),
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      stdin: scriptedLines(["hello", "/why", "/exit"])
    });
    const out2 = capture();
    await chatCommand(["--model", "fixture-capture", "--session", "s5-blame-2"], {
      stdout: out2.stdout,
      isTty: false,
      provider: new InputCapturingProvider(),
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      stdin: scriptedLines(["hello", "/blame", "/exit"])
    });
    // Both commands produce a /why attribution card (the alias routes identically).
    expect(out1.text()).toContain("/why — causal attribution");
    expect(out2.text()).toContain("/why — causal attribution");
  });

  it("/blame --json emits the same structured why record with a health ref in human chat", async () => {
    const out = capture();
    await chatCommand(["--model", "fixture-capture", "--session", "s5-blame-json"], {
      stdout: out.stdout,
      isTty: false,
      provider: new InputCapturingProvider(),
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      stdin: scriptedLines(["hello", "/blame --json", "/exit"])
    });
    const whyLine = out.text().split("\n").find((line) => {
      if (!line.trim().startsWith("{")) return false;
      try {
        const parsed = JSON.parse(line) as Record<string, unknown>;
        return parsed.command === "why";
      } catch {
        return false;
      }
    });
    expect(whyLine, "a /blame --json line was emitted").toBeDefined();
    const parsed = JSON.parse(whyLine!) as {
      command: string;
      health?: { protocol: string; healthId: string };
      sharedHealth?: { protocol: string; sourceProtocol: string; healthId: string };
    };
    expect(parsed.command).toBe("why");
    expect(parsed.health?.protocol).toBe("omega-chat-health/v0");
    expect(parsed.health?.healthId).toBeTruthy();
    expect(parsed.sharedHealth).toMatchObject({
      protocol: "omega-chat-health-ref/v0",
      sourceProtocol: "omega-chat-health/v0",
      healthId: parsed.health?.healthId
    });
  });

  it("/why --json emits a structured JSON line with command: 'why'", async () => {
    const out = capture();
    await chatCommand(["--model", "fixture-capture", "--session", "s5-why-json", "--json"], {
      stdout: out.stdout,
      isTty: false,
      provider: new InputCapturingProvider(),
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      stdin: scriptedLines(["do something", "/why", "/exit"])
    });
    // Find the /why JSON line: it has command:"why"
    const whyLine = out.text().split("\n").find((l) => {
      if (!l.trim().startsWith("{")) return false;
      try {
        const parsed = JSON.parse(l) as Record<string, unknown>;
        return parsed.command === "why";
      } catch { return false; }
    });
    expect(whyLine, "a /why JSON line was emitted").toBeDefined();
    const parsed = JSON.parse(whyLine!) as { command: string; attribution?: unknown; proposal?: unknown };
    expect(parsed.command).toBe("why");
    expect(parsed.attribution).toBeDefined();
  });

  it("/why --json before any turn emits error: 'no_trace' (not a crash)", async () => {
    const out = capture();
    await chatCommand(["--model", "fixture-capture", "--session", "s5-why-json-notrace", "--json"], {
      stdout: out.stdout,
      isTty: false,
      provider: new InputCapturingProvider(),
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      stdin: scriptedLines(["/why", "/exit"])
    });
    const whyLine = out.text().split("\n").find((l) => {
      if (!l.trim().startsWith("{")) return false;
      try {
        const p = JSON.parse(l) as Record<string, unknown>;
        return p.command === "why";
      } catch { return false; }
    });
    expect(whyLine, "a /why error JSON line was emitted").toBeDefined();
    const parsed = JSON.parse(whyLine!) as { command: string; error?: string };
    expect(parsed.command).toBe("why");
    expect(parsed.error).toBe("no_trace");
  });

  it("/why does NOT affect normal turn output — existing turn records are byte-identical", async () => {
    const out = capture();
    await chatCommand(["--json", "--model", "fixture", "--session", "s5-why-isolation"], {
      stdout: out.stdout,
      isTty: false,
      provider: new FixtureStreamingProvider(),
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      stdin: scriptedLines(["hello", "/why", "second", "/exit"])
    });
    const lines = out.text().split("\n").filter((l) => l.trim().length > 0);
    // There are two turn records (turn 1 = "hello", turn 2 = "second") and one /why JSON line.
    const turnRecords = lines.filter((l) => {
      try { const p = JSON.parse(l) as Record<string, unknown>; return typeof p.turn === "number"; } catch { return false; }
    });
    expect(turnRecords).toHaveLength(2);
    const turn1 = JSON.parse(turnRecords[0]!) as ChatTurnRecord;
    const turn2 = JSON.parse(turnRecords[1]!) as ChatTurnRecord;
    // Turn records are identical in shape to what they were before S5 integration.
    expect(turn1.turn).toBe(1);
    expect(turn1.input).toBe("hello");
    expect(turn2.turn).toBe(2);
    expect(turn2.input).toBe("second");
  });
});

describe("chatCommand (S5 Glass Mind — cognition header gated to liveStream path)", () => {
  let workspace: string;
  beforeEach(() => {
    workspace = mkdtempSync(path.join(tmpdir(), "omega-s5-cog-"));
  });
  afterEach(() => {
    rmSync(workspace, { recursive: true, force: true });
  });

  it("cognition header does NOT appear in captured (isTty:false) output — existing snapshots are safe", async () => {
    const out = capture();
    await chatCommand(["--model", "fixture", "--session", "s5-cog-notty"], {
      stdout: out.stdout,
      isTty: false, // non-TTY: the header must be absent
      provider: new FixtureStreamingProvider(),
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      stdin: scriptedLines(["hello", "/exit"])
    });
    const text = out.text();
    // These are the possible cognition-header glyphs; none should appear on a non-TTY run.
    expect(text).not.toContain("› fast path");
    expect(text).not.toContain("◆ slow path");
    // The turn still produced output.
    expect(text).toContain('reply to "hello"');
  });

  it("cognition header does NOT appear in --json output — structured turn records are unchanged", async () => {
    const out = capture();
    await chatCommand(["--json", "--model", "fixture", "--session", "s5-cog-json"], {
      stdout: out.stdout,
      isTty: false,
      provider: new FixtureStreamingProvider(),
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      stdin: scriptedLines(["hello", "/exit"])
    });
    // The JSON line must be parseable and free of cognition-header glyph text.
    const line = out.text().split("\n").find((l) => l.trim().startsWith("{") && l.includes("\"turn\""))!;
    expect(line, "turn record emitted").toBeDefined();
    const rec = JSON.parse(line) as ChatTurnRecord;
    expect(rec.turn).toBe(1);
    expect(rec.input).toBe("hello");
    // Cognition glyphs do not leak into the JSON output.
    expect(line).not.toContain("fast path");
    expect(line).not.toContain("slow path");
  });
});

describe("chatCommand (S5 Glass Mind — classifyCognition/renderCognitionHeader unit sanity)", () => {
  // These tests validate the S1+S2 modules in isolation, not via the chat loop.
  // They verify the determinism guarantee and the glyph presence the chat loop depends on.

  it("classifyCognition returns a valid routing decision for a routine input", () => {
    const result = classifyCognition({ signal: { novelty: 0.2, risk: "low" } });
    expect(result.routing.path).toBe("fast");
    expect(result.routing.reason).toBe("routine_low_risk");
    expect(result.gate).toBeUndefined();
  });

  it("classifyCognition returns slow path for a high-novelty input", () => {
    const result = classifyCognition({ signal: { novelty: 0.9, risk: "low" } });
    expect(result.routing.path).toBe("slow");
    expect(result.routing.reason).toBe("high_novelty");
  });

  it("renderCognitionHeader produces a one-line string with the fast-path glyph", () => {
    const cls = classifyCognition({ signal: { novelty: 0.1, risk: "low" } });
    const header = renderCognitionHeader(cls, { color: false });
    // One-line header: no newline inside, starts with the indent + glyph.
    expect(header).not.toContain("\n");
    expect(header).toContain("›");
    expect(header).toContain("fast path");
  });

  it("renderCognitionHeader produces a one-line string with the slow-path glyph", () => {
    const cls = classifyCognition({ signal: { novelty: 0.9, risk: "low" } });
    const header = renderCognitionHeader(cls, { color: false });
    expect(header).not.toContain("\n");
    expect(header).toContain("◆");
    expect(header).toContain("slow path");
  });

  it("deriveGateAgreement returns agreement: true for a normally-classified command", () => {
    const cls = classifyCognition({
      signal: { novelty: 0.1, risk: "low" },
      command: "ls -la"
    });
    const result = deriveGateAgreement(cls);
    expect(result.agreement).toBe(true);
    // ls is low-risk: no held action.
    expect(result.hasHeldAction).toBe(false);
    expect(result.heldActionExplanation).toBeUndefined();
  });

  it("deriveGateAgreement detects a held high-risk action for a force-push command", () => {
    const cls = classifyCognition({
      signal: { novelty: 0.1, risk: "high" },
      command: "git push --force origin main"
    });
    const result = deriveGateAgreement(cls);
    expect(result.agreement).toBe(true);
    expect(result.hasHeldAction).toBe(true);
    expect(result.heldActionExplanation).toBeDefined();
    // The explanation card mentions the gate factor.
    expect(result.heldActionExplanation).toContain("git_force_push");
  });
});

// F-036 (CLI-AL-07): `chat --help` promises "Unknown --flags are refused at launch (with a did-you-mean)
// instead of being silently ignored", but the check only ran on the TUI route — a piped/non-TTY launch
// such as `omega chat --print hello < /dev/null` printed the banner, ran 0 turns and exited 0.
describe("headless chat refuses unknown --flags like the TUI launch does", () => {
  let workspace: string;
  let home: string;
  beforeEach(() => {
    workspace = mkdtempSync(path.join(tmpdir(), "omega-chat-unknown-flag-ws-"));
    home = mkdtempSync(path.join(tmpdir(), "omega-chat-unknown-flag-home-"));
  });
  afterEach(() => {
    rmSync(workspace, { recursive: true, force: true });
    rmSync(home, { recursive: true, force: true });
  });

  it("a non-TTY `chat --print hello` exits 1 and names --print, before any session starts", async () => {
    const out = capture();
    const code = await chatCommand(["--print", "hello"], {
      stdout: out.stdout,
      isTty: false,
      env: { OMEGA_HOME: home } as NodeJS.ProcessEnv,
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      stdin: scriptedLines([])
    });
    expect(code).toBe(1);
    expect(out.text()).toContain("omega chat did not start: unknown flag --print.");
    expect(out.text()).toContain("Supported flags:");
    expect(out.text()).not.toContain("ended (0 turns)");
  });

  it("a typo'd flag gets the did-you-mean on the headless route too", async () => {
    const out = capture();
    const code = await chatCommand(["--backend", "echo", "--moodel", "x"], {
      stdout: out.stdout,
      isTty: false,
      env: { OMEGA_HOME: home } as NodeJS.ProcessEnv,
      workspace,
      stdin: scriptedLines([])
    });
    expect(code).toBe(1);
    expect(out.text()).toContain("did you mean --model?");
  });

  it("`chat --backend echo --json` with piped input still runs the turn", async () => {
    const out = capture();
    const code = await chatCommand(["--backend", "echo", "--json"], {
      stdout: out.stdout,
      isTty: false,
      env: { OMEGA_HOME: home } as NodeJS.ProcessEnv,
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      stdin: scriptedLines(["hello piped", "/exit"])
    });
    expect(code).toBe(0);
    expect(out.text()).toContain("Echo: hello piped");
    expect(out.text()).not.toContain("unknown flag");
  });
});

/**
 * F9 — a turn whose tool succeeded and whose NEXT model call failed transiently is re-run under one
 * stable run id, so the journal replays the succeeded tool instead of firing it again. The tool here is
 * a real shell append: a duplicate execution is a second line in hits.txt.
 */
class ToolThenTransientFailureProvider implements ModelProvider {
  readonly id = "fixture-journal";
  readonly supports = ["text"] as const;
  executedSpecExtractions = 0;
  modelSkepticVerifications = 0;
  followUps = 0;
  constructor(private readonly command: string, private readonly failFollowUps: number) {}
  private respond(request: ModelRequest): ModelResponse | undefined {
    const verifier = fixtureVerifierResponse(request, this);
    if (verifier !== undefined) return { content: verifier };
    if (!request.messages.some((m) => m.role === "tool")) {
      return { content: "", toolCalls: [{ id: "call_0", name: "terminal_exec", arguments: { command: this.command } as ToolCall["arguments"] }] };
    }
    this.followUps += 1;
    if (this.followUps <= this.failFollowUps) throw new Error("503 Service Unavailable");
    return { content: "tool ran once, all done" };
  }
  async generate(request: ModelRequest): Promise<ModelResponse> {
    return this.respond(request)!;
  }
  async *stream(request: ModelRequest): AsyncIterable<ModelStreamEvent> {
    const response = this.respond(request)!;
    for (const call of response.toolCalls ?? []) yield { kind: "model.stream.tool_call", toolCall: call };
    if (response.content) yield { kind: "model.stream.delta", content: response.content };
    yield { kind: "model.stream.completed", response };
  }
}

describe("chatCommand (F9 durable turn: replay, not re-fire)", () => {
  it("replays a succeeded tool from the journal when the follow-up model call fails transiently", async () => {
    const workspace = mkdtempSync(path.join(tmpdir(), "omega-chat-f9-"));
    const provider = new ToolThenTransientFailureProvider("echo hit >> hits.txt", 1);
    const out = capture();
    const code = await chatCommand(["--model", "fixture-journal", "--session", "f9"], {
      stdout: out.stdout,
      isTty: false,
      provider,
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      sleep: async () => {},
      confirm: async () => true,
      stdin: scriptedLines(["append a hit", "/exit"])
    });
    expect(code).toBe(0);
    expect(provider.followUps).toBe(2); // failed once, retried once
    expect(out.text()).toContain("tool ran once, all done");
    const hits = readFileSync(path.join(workspace, "hits.txt"), "utf8").trim().split("\n");
    expect(hits).toEqual(["hit"]); // the shell command ran ONCE, not once per attempt
  });
});

/** M9 — `omega chat` turns the secret screen on: a key a tool prints never reaches the model, the screen, or the saved transcript. */
describe("chatCommand (line-mode notification hooks)", () => {
  it("fires a Notification lifecycle hook after a tool-using line-mode turn", async () => {
    const workspace = mkdtempSync(path.join(tmpdir(), "omega-chat-notification-line-"));
    const restoreHome = trustedOmegaHomeFor(workspace);
    onTestFinished(() => {
      restoreHome();
      rmSync(workspace, { recursive: true, force: true });
    });
    writeFileSync(path.join(workspace, "README.md"), "line-mode fixture\n", "utf8");
    const hookLog = path.join(workspace, "notification.json");
    mkdirSync(path.join(workspace, ".omega"), { recursive: true });
    writeFileSync(path.join(workspace, ".omega", "hooks.json"), JSON.stringify({
      hooks: {
        Notification: [{
          matcher: "turn-complete",
          type: "command",
          command: [
            process.execPath,
            "-e",
            `require("node:fs").writeFileSync(${JSON.stringify(hookLog)}, require("node:fs").readFileSync(0, "utf8"))`
          ]
        }]
      }
    }), "utf8");
    const out = capture();
    const code = await chatCommand(["--model", "fixture-tools", "--session", "line-notification"], {
      stdout: out.stdout,
      isTty: false,
      provider: new ScriptedToolProvider([{ id: "read-notification-fixture", name: "file_read", arguments: { path: "README.md" } }], "done"),
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      stdin: scriptedLines(["read the fixture", "/exit"])
    });
    expect(code).toBe(0);
    for (let attempt = 0; attempt < 20 && !existsSync(hookLog); attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    expect(existsSync(hookLog)).toBe(true);
    expect(JSON.parse(readFileSync(hookLog, "utf8"))).toMatchObject({ event: "Notification", reason: "turn-complete" });
  });
});

describe("chatCommand (M9 secret screen on by default)", () => {
  it("redacts a planted secret in the next model request and the stored transcript", async () => {
    const planted = "sk-proj-Zk3pQ9vLmN2xR7tY4uW8aB1cD5eF6gH0jK";
    const workspace = mkdtempSync(path.join(tmpdir(), "omega-chat-m9-"));
    const provider = new ToolThenTransientFailureProvider(`echo "token=${planted}"`, 0);
    const seenToolMessages: string[] = [];
    const generate = provider.generate.bind(provider);
    const stream = provider.stream.bind(provider);
    provider.generate = async (request) => {
      for (const m of request.messages) if (m.role === "tool") seenToolMessages.push(JSON.stringify(m.content));
      return generate(request);
    };
    provider.stream = (request) => {
      for (const m of request.messages) if (m.role === "tool") seenToolMessages.push(JSON.stringify(m.content));
      return stream(request);
    };
    const out = capture();
    const sessionStore = new InMemoryDurableRunStore();
    const memory = new InMemoryMemoryStore();
    await chatCommand(["--model", "fixture-journal", "--session", "m9"], {
      stdout: out.stdout,
      isTty: false,
      provider,
      workspace,
      memory,
      sessionStore,
      sleep: async () => {},
      confirm: async () => true,
      stdin: scriptedLines(["print the token", "/exit"])
    });
    expect(seenToolMessages.length).toBeGreaterThan(0);
    expect(seenToolMessages.join("\n")).not.toContain(planted);
    // The operator's own terminal still shows the command they approved and its output (they ran it);
    // the secret screen guards what leaves the terminal: the model and the saved transcript.
    expect(out.text()).toContain("token=");
    const stored = JSON.stringify(await sessionStore.list());
    expect(stored).not.toContain(planted);
    expect(stored).toContain("m9"); // the session was recorded, so the absence above is meaningful
  });
});
