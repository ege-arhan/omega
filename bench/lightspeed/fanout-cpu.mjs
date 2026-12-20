#!/usr/bin/env node
// Internal measurement tool: workflow fan-out counters. For each size, one input -> N parallel agent
// nodes -> output run on a zero-latency stub model in a fresh child process; the child reports model
// calls, checkpoints and trace events (deterministic structure) and CPU, peak RSS and wall time (noisy).
// Every result is a deterministic fixture, not a live provider.
// Run: node bench/lightspeed/fanout-cpu.mjs [--json] [--sizes 100,512,1000]
import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { setImmediate as nextTurn } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import {
  AgentWorkflowRunner,
  InMemoryTraceSink,
  OmegaRuntime,
  ProviderRegistry,
  ToolRegistry,
} from "@omega/core";
import { buildWorkflow, createStubProvider } from "../fan-out-overhead/run.mjs";
import {
  DEFAULT_SIZES,
  assertSizes,
  formatTable,
  parseChildOutput,
  parseCliArgs,
  summarizeFanout,
  validateChildResult,
} from "./fanout-lib.mjs";

// buildWorkflow's agent nodes name agentId "worker"; run.mjs keeps its agent spec private, so it is restated here.
const AGENT = { id: "worker", name: "Worker", instructions: "Reply.", model: "stub" };

/** One run in this process: the child side of measure(). */
export async function runChild(size) {
  const { provider, probe } = createStubProvider();
  // An unbounded sink, so no event is evicted from the count; autoTracing false keeps every event local.
  const sink = new InMemoryTraceSink();
  const runtime = new OmegaRuntime({
    providers: new ProviderRegistry().register(provider),
    tools: new ToolRegistry(),
    trace: sink,
    autoTracing: false,
  });
  const runner = new AgentWorkflowRunner({ runtime, agents: [AGENT] });
  const workflow = buildWorkflow(size);
  const started = process.hrtime.bigint();
  const cpuBefore = process.cpuUsage();
  const result = await runner.run(workflow, { input: "go" });
  const cpu = process.cpuUsage(cpuBefore);
  const wallMs = Number(process.hrtime.bigint() - started) / 1e6;
  // One more turn, so any trace write the run left queued lands before the count.
  await nextTurn();
  const runTraceEvents = (await sink.list(result.traceId)).length;
  return {
    size,
    status: result.status,
    modelCalls: probe.calls,
    checkpoints: result.checkpoints.length,
    steps: result.steps.length,
    traceEvents: sink.events.length,
    runTraceEvents,
    cpuUserMicros: cpu.user,
    cpuSystemMicros: cpu.system,
    wallMs,
    maxRssBytes: process.resourceUsage().maxRSS * 1024,
    pid: process.pid,
  };
}

/** One run in a fresh child process (this file with --child), so no size inherits another's memory or warm-up. */
function runInChild(size) {
  const out = execFileSync(
    process.execPath,
    [fileURLToPath(import.meta.url), "--child", String(size)],
    { encoding: "utf8", maxBuffer: 1 << 20 },
  );
  const result = parseChildOutput(out);
  if (result.pid === process.pid)
    throw new Error(`size ${size}: the run was not measured in a child process.`);
  return validateChildResult(result, size);
}

/** Shared bench/lightspeed contract: `{ name, counters, info, notes }`. */
export async function measure(options = {}) {
  const sizes = options.sizes ?? DEFAULT_SIZES;
  assertSizes(sizes);
  const results = sizes.map((size) => runInChild(size));
  return summarizeFanout(results, { node: process.version });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const options = parseCliArgs(process.argv.slice(2));
  if (options.child) {
    const result = await runChild(options.size);
    validateChildResult(result, options.size);
    process.stdout.write(`${JSON.stringify(result)}\n`);
    process.exit(0);
  }
  const report = await measure({ sizes: options.sizes });
  if (options.json) process.stdout.write(`${JSON.stringify(report)}\n`);
  else console.log(formatTable(report));
}
