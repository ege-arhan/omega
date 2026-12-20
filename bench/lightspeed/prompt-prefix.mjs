#!/usr/bin/env node
// Internal measurement tool: prompt-prefix stability across a scripted multi-turn conversation.
// The real Anthropic Messages and OpenAI Responses adapters build each request; a recording fetch keeps the
// exact body and answers with a fixed text reply, so no request leaves the process and no model is paid for.
// Every result is a deterministic fixture, not a live provider.
import { performance } from "node:perf_hooks";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  AnthropicMessagesProvider,
  InMemoryMemoryStore,
  InMemoryTraceSink,
  OmegaRuntime,
  ProviderRegistry,
  StructuredResponsesProvider,
  ToolRegistry,
} from "@omega/core";
import {
  comparePairs,
  counterKey,
  scenarioKey,
  splitScenarioValues,
  summarizePairs,
  unmeasuredScenarios,
} from "./prefix-lib.mjs";

export const NAME = "prompt-prefix";
export const LABEL = "deterministic fixture, not a live provider";

/** The scripted user turns. They share words so session memory has something to recall. */
export const DEFAULT_TURNS = [
  "My project is called Lantern and it ships on Friday.",
  "What is my project called?",
  "Add a note: the Lantern demo needs a dark theme.",
  "When does Lantern ship?",
  "List the notes about Lantern so far.",
  "Summarise our conversation in one line.",
];

export const DEFAULT_PROVIDERS = ["anthropic", "openai"];
export const DEFAULT_MEMORY_MODES = [false, true];

/** The model names sent on the wire and the base URLs the adapters build defaults for (no request reaches them). */
export const ROUTES = {
  anthropic: {
    id: "bench-anthropic",
    model: "claude-sonnet-4-6",
    baseUrl: "https://api.anthropic.com",
    path: "/v1/messages",
  },
  openai: {
    id: "bench-openai",
    model: "gpt-5",
    baseUrl: "https://api.openai.com/v1",
    path: "/responses",
  },
};

const INSTRUCTIONS = [
  "You are a concise project assistant.",
  "Answer in one or two sentences.",
  "Keep track of the project facts the user gives you and repeat them accurately when asked.",
  "Do not invent dates, names or notes the user has not given.",
].join(" ");

const SESSION_ID = "lightspeed-prompt-prefix-session";
const USER_ID = "lightspeed-prompt-prefix-user";
// The context pack prints the answer date; a fixed day keeps the system text the same from one run to the next.
const CURRENT_DATE = "2026-01-15";
// A placeholder, not a credential: the recording fetch answers every request itself.
const PLACEHOLDER_KEY = "placeholder-not-a-key";
const MEMORY_POLICY = {
  enabled: true,
  scopes: ["session"],
  writeUserMessages: true,
  writeAssistantMessages: true,
};
// Switches the Anthropic default server tools off when set to off, 0 or false; cleared while measure() runs.
const SERVER_TOOLS_ENV = "OMEGA_ANTHROPIC_SERVER_TOOLS";

const usage = { input_tokens: 10, output_tokens: 5, total_tokens: 15 };

function anthropicAnswer(model, n) {
  const text = `Noted, reply ${n}.`;
  return {
    id: `msg_bench_${n}`,
    type: "message",
    role: "assistant",
    model,
    content: [{ type: "text", text }],
    stop_reason: "end_turn",
    usage,
  };
}

function openaiAnswer(model, n) {
  const text = `Noted, reply ${n}.`;
  return {
    id: `resp_bench_${n}`,
    object: "response",
    model,
    status: "completed",
    output_text: text,
    output: [
      {
        type: "message",
        id: `msg_bench_${n}`,
        role: "assistant",
        status: "completed",
        content: [{ type: "output_text", text, annotations: [] }],
      },
    ],
    usage,
  };
}

function pathOf(url) {
  try {
    return new URL(url).pathname.replace(/\/+$/, "");
  } catch {
    return String(url);
  }
}

/**
 * A fetch that records `{ url, body }` for each model call and answers it with a minimal JSON reply of the
 * provider's shape (one text block, no tool call). Token counting is answered and counted apart. Any other
 * URL gets a 404 and is recorded in `other`; nothing is ever sent over the network.
 */
export function createRecordingFetch(provider, model) {
  const calls = [];
  const other = [];
  async function recordingFetch(input, init = {}) {
    const url =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.href
          : String(input?.url ?? input);
    const body =
      typeof init?.body === "string"
        ? init.body
        : init?.body === undefined || init?.body === null
          ? ""
          : String(init.body);
    const path = pathOf(url);
    if (provider === "anthropic" && path.endsWith("/v1/messages/count_tokens")) {
      other.push({ url, kind: "count_tokens" });
      return Response.json({ input_tokens: 1 });
    }
    if (provider === "anthropic" && path.endsWith("/v1/messages")) {
      calls.push({ url, body });
      return Response.json(anthropicAnswer(model, calls.length));
    }
    if (provider === "openai" && path.endsWith("/responses")) {
      calls.push({ url, body });
      return Response.json(openaiAnswer(model, calls.length));
    }
    other.push({ url, kind: "unknown" });
    return Response.json(
      { error: { type: "not_found_error", message: "bench fixture: no such endpoint" } },
      { status: 404 },
    );
  }
  return { fetch: recordingFetch, calls, other };
}

function buildProvider(provider, fetchImpl) {
  const route = ROUTES[provider];
  if (provider === "anthropic") {
    return new AnthropicMessagesProvider({
      id: route.id,
      model: route.model,
      authMode: "apiKey",
      token: () => PLACEHOLDER_KEY,
      fetch: fetchImpl,
    });
  }
  if (provider === "openai") {
    return new StructuredResponsesProvider({
      id: route.id,
      model: route.model,
      baseUrl: route.baseUrl,
      apiKey: PLACEHOLDER_KEY,
      fetch: fetchImpl,
    });
  }
  throw new TypeError(`Unknown provider ${JSON.stringify(provider)}: use "anthropic" or "openai".`);
}

/** One provider and memory mode: 6 user turns on one runtime and one session, each turn given the transcript so far. */
export async function runScenario({ provider, memory, turns = DEFAULT_TURNS }) {
  const route = ROUTES[provider];
  if (route === undefined)
    throw new TypeError(
      `Unknown provider ${JSON.stringify(provider)}: use "anthropic" or "openai".`,
    );
  const recorder = createRecordingFetch(provider, route.model);
  const runtime = new OmegaRuntime({
    providers: new ProviderRegistry().register(buildProvider(provider, recorder.fetch)),
    tools: new ToolRegistry(),
    memory: new InMemoryMemoryStore(),
    // autoTracing false keeps every trace event in this sink and reads no tracing settings from the environment.
    trace: new InMemoryTraceSink(),
    autoTracing: false,
    // generate() with a JSON reply; the runtime default ("auto") streams. See the notes.
    streaming: "off",
  });
  const agent = {
    id: "prefix-bench",
    name: "Prefix bench",
    instructions: INSTRUCTIONS,
    model: route.id,
    ...(memory ? { memory: MEMORY_POLICY } : {}),
  };
  const perTurn = [];
  let history = [];
  const started = performance.now();
  for (const input of turns) {
    const before = recorder.calls.length;
    const result = await runtime.run(agent, {
      input,
      history,
      sessionId: SESSION_ID,
      userId: USER_ID,
      currentDate: CURRENT_DATE,
    });
    perTurn.push(recorder.calls.length - before);
    // The documented way to carry a transcript into the next run: the run's messages without the system message.
    history = result.messages.filter((message) => message.role !== "system");
  }
  const wallMs = performance.now() - started;
  const silentTurn = perTurn.findIndex((calls) => calls === 0);
  if (silentTurn !== -1)
    throw new Error(
      `turn ${silentTurn + 1} sent no model request, so the scenario measured nothing.`,
    );
  const bodies = recorder.calls.map((call) => call.body);
  const pairs = comparePairs(provider, bodies);
  return {
    perTurn,
    pairs,
    summary: summarizePairs(pairs),
    otherRequests: recorder.other.length,
    otherKinds: recorder.other.map((entry) => entry.kind),
    wallMs,
    urls: [...new Set(recorder.calls.map((call) => call.url))],
  };
}

const STATIC_NOTES = [
  `${LABEL}: the real provider adapters build each request; a recording fetch answers with a fixed text reply, and no request leaves the process.`,
  'The runtime runs with streaming "off" (generate() and a JSON reply). Its default "auto" streams; a streamed body differs by "stream":true as its last key, and on Anthropic by eager_input_streaming on each function tool (a memory-on run with a session scope is offered the working-memory update tool by default).',
  "commonPrefixBytes is the longest common prefix, in UTF-8 bytes, of two consecutive HTTP request body strings; prefixRatio divides it by the later body's length. Pairs follow send order across all model calls of a scenario.",
  "The byte prefix is over the body as serialized, not over the provider's cache order. The Anthropic body puts messages before system (models.ts body()), so a system change does not cut the prefix before the messages, and the moving lastMessage cache marker does.",
  "Anthropic marks no prompt-cache breakpoint on a conversation's first request unless it offers tools (anthropicPromptCaching), so pair 1 can differ in system only by the cache marker: systemIdentical compares the whole field, systemTextIdentical its text only.",
  "Anthropic, a conversation's first request without cache markers: its plain-text messages can go out as strings, while a marked request sends every plain-text message as a text block (withAnthropicReachBreakpoint), so that pair can diverge at the first message and pin the minimum prefixRatio near 0 on its own. With prompt caching on, the Anthropic byte ratio mostly tracks the messages, which come first; systemIdentical and systemTextIdentical are the values that show a system change there.",
  "OpenAI systemIdentical compares the instructions string, or the first system/developer input item when there are no instructions.",
  "The providers are built on their public base URLs, so the adapters apply the defaults they apply there (Anthropic server tools, context management and 1h cache lifetime; OpenAI service tier and prompt cache retention). OMEGA_ANTHROPIC_SERVER_TOOLS is cleared while the scenarios run, so the Anthropic default server tools do not depend on the shell; info.anthropicServerToolsEnv records the value it had.",
  "Memory-on runs use an InMemoryMemoryStore with session scope and automatic user and assistant writes; recalled records can carry ids and dates, so their prefix ratios, prefix bytes and system checks may vary from run to run. They are reported in info, not counters; memory-on counters are structural only (requests, model calls per turn, pairs).",
];

/**
 * Runs every provider in both memory modes. counters are deterministic (counts, bytes, ratios, 0/1): every value of a
 * memory-off scenario and the structural values of a memory-on scenario. info holds the memory-on prefix ratios,
 * prefix bytes and system checks, wall time, RSS, CPU time and descriptive strings. A scenario that fails reports
 * `<scenario>Measured: 0` and a note; run standalone, the script then exits 1.
 */
export async function measure(options = {}) {
  const turns = options.turns ?? DEFAULT_TURNS;
  const providers = options.providers ?? DEFAULT_PROVIDERS;
  const memoryModes = options.memoryModes ?? DEFAULT_MEMORY_MODES;
  const counters = { turns: turns.length };
  const info = {
    label: LABEL,
    node: process.version,
    streaming: "off",
    anthropicModel: ROUTES.anthropic.model,
    anthropicBaseUrl: ROUTES.anthropic.baseUrl,
    openaiModel: ROUTES.openai.model,
    openaiBaseUrl: ROUTES.openai.baseUrl,
  };
  const notes = [...STATIC_NOTES];
  // The Anthropic adapter reads this at construction and per request; clear it for the run and restore it after.
  const serverToolsEnv = process.env[SERVER_TOOLS_ENV];
  info.anthropicServerToolsEnv =
    serverToolsEnv === undefined
      ? "unset"
      : `cleared for the run (was ${JSON.stringify(serverToolsEnv)})`;
  if (serverToolsEnv !== undefined)
    notes.push(
      `${SERVER_TOOLS_ENV} was set in the environment and was cleared while the scenarios ran.`,
    );
  delete process.env[SERVER_TOOLS_ENV];
  const cpuStart = process.cpuUsage();
  const started = performance.now();
  try {
    await measureScenarios({ providers, memoryModes, turns, counters, info, notes });
  } finally {
    if (serverToolsEnv !== undefined) process.env[SERVER_TOOLS_ENV] = serverToolsEnv;
  }
  const cpu = process.cpuUsage(cpuStart);
  info.wallMs = Math.round((performance.now() - started) * 1000) / 1000;
  info.cpuUserMs = Math.round(cpu.user / 1000);
  info.cpuSystemMs = Math.round(cpu.system / 1000);
  info.rssBytes = process.memoryUsage().rss;
  return { name: NAME, counters, info, notes };
}

async function measureScenarios({ providers, memoryModes, turns, counters, info, notes }) {
  for (const provider of providers) {
    for (const memory of memoryModes) {
      const scenario = scenarioKey(provider, memory);
      try {
        const result = await runScenario({ provider, memory, turns });
        // Memory-on content values are not yet known to repeat between runs, so only memory-off ones are counters.
        const split = splitScenarioValues(scenario, result, { stable: !memory });
        Object.assign(counters, split.counters);
        Object.assign(info, split.info);
        info[counterKey(scenario, "wallMs")] = Math.round(result.wallMs * 1000) / 1000;
        info[counterKey(scenario, "prefixRatios")] = result.pairs
          .map((pair) => pair.prefixRatio)
          .join(",");
        info[counterKey(scenario, "systemIdenticalByPair")] = result.pairs
          .map((pair) => pair.systemIdentical)
          .join(",");
        info[counterKey(scenario, "requestUrls")] = result.urls.join(",");
        if (result.otherRequests > 0)
          info[counterKey(scenario, "otherRequestKinds")] = result.otherKinds.join(",");
        if (result.summary.pairs === 0)
          notes.push(
            `${scenario}: fewer than two model calls were recorded, so no pair was compared; its ratios are 0.`,
          );
        if (result.summary.unparsedPairs > 0)
          notes.push(
            `${scenario}: ${result.summary.unparsedPairs} pair(s) had a body that is not JSON; their system checks count as 0.`,
          );
      } catch (error) {
        counters[counterKey(scenario, "measured")] = 0;
        notes.push(
          `${scenario}: not measured: ${error instanceof Error ? `${error.name}: ${error.message}` : String(error)}`,
        );
      }
    }
  }
}

function parseArgs(argv) {
  const options = { json: false };
  for (const flag of argv) {
    if (flag === "--json") options.json = true;
    else
      throw new Error(
        `Unknown argument ${flag}. Usage: node bench/lightspeed/prompt-prefix.mjs [--json]`,
      );
  }
  return options;
}

/** The short human table: one row per scenario, then the notes. */
export function formatTable(result) {
  const lines = [
    `Prompt prefix: ${LABEL}`,
    "scenario | measured | model calls per turn | min prefixRatio | mean prefixRatio | systemIdentical | systemTextIdentical | pairs",
  ];
  for (const provider of DEFAULT_PROVIDERS) {
    for (const memory of DEFAULT_MEMORY_MODES) {
      const scenario = scenarioKey(provider, memory);
      // Memory-on content values sit in info, not counters.
      const get = (name) =>
        result.counters[counterKey(scenario, name)] ?? result.info?.[counterKey(scenario, name)];
      if (get("measured") === undefined) continue;
      const perTurn = [];
      for (let turn = 1; get(`turn${turn}ModelCalls`) !== undefined; turn += 1)
        perTurn.push(get(`turn${turn}ModelCalls`));
      lines.push(
        `${scenario} | ${get("measured")} | ${perTurn.join(",") || "-"} | ${get("minPrefixRatio") ?? "-"} | ${get("meanPrefixRatio") ?? "-"} | ${get("systemIdentical") ?? "-"} | ${get("systemTextIdentical") ?? "-"} | ${get("pairs") ?? "-"}`,
      );
    }
  }
  for (const note of result.notes) lines.push(`note: ${note}`);
  return `${lines.join("\n")}\n`;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const options = parseArgs(process.argv.slice(2));
  const result = await measure();
  const text = options.json ? `${JSON.stringify(result)}\n` : formatTable(result);
  // A scenario that was not measured fails the run: the result is still printed, the reason goes to stderr.
  const unmeasured = unmeasuredScenarios(result.counters);
  for (const scenario of unmeasured) {
    const reason =
      result.notes.find((note) => note.startsWith(`${scenario}: not measured:`)) ??
      `${scenario}: not measured.`;
    process.stderr.write(`prompt-prefix: ${reason}\n`);
  }
  const exitCode = unmeasured.length > 0 ? 1 : 0;
  // Exit once the output is flushed: a handle the runtime leaves open must not keep a CI job waiting.
  process.stdout.write(text, () => process.exit(exitCode));
}
