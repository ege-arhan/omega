#!/usr/bin/env node
// Internal measurement tool: what `omega --version` and `omega --help` do at startup, counted with `strace -c`, plus
// wall time as info. The bin runs exactly as an operator runs it: `node packages/cli/bin/omega.mjs <args>` with no Node
// flags and no NODE_OPTIONS. Any of those is foreign code in the process and sends the bin off its fast path
// (packages/cli/src/index.ts answersVersionOnly / canUseFastStandalonePath), so nothing here adds one.
// Run: node bench/lightspeed/startup-syscalls.mjs [--json]
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";
import {
  buildMinimalEnv,
  crossCheckSummary,
  formatReport,
  parseStraceSummary,
  parseStraceVersion,
  prefixKeys,
  summarize,
  summariseFileTrace,
  summariseProcessTrace,
} from "./startup-lib.mjs";

export const NAME = "startup-syscalls";
export const DEFAULT_RUNS = 5;
export const DEFAULT_TIMEOUT_MS = 60_000;
export const DEFAULT_STRACE_TIMEOUT_MS = 180_000;
export const COMMANDS = Object.freeze([
  Object.freeze({ id: "version", args: Object.freeze(["--version"]) }),
  Object.freeze({ id: "help", args: Object.freeze(["--help"]) }),
]);
export const TRACE = Object.freeze({ file: "%file", process: "%process" });

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const BIN_RELATIVE = "packages/cli/bin/omega.mjs";
export const BIN = join(ROOT, BIN_RELATIVE);
const MAX_BUFFER = 16 * 1024 * 1024;

const round3 = (value) => Math.round(value * 1000) / 1000;

/** A fresh scratch folder per run: HOME, TMPDIR and the XDG dirs live in it, and the child's cwd is its HOME. */
function freshScratch() {
  const root = mkdtempSync(join(tmpdir(), "omega-startup-"));
  const home = join(root, "home");
  const tmp = join(root, "tmp");
  mkdirSync(home, { recursive: true });
  mkdirSync(tmp, { recursive: true });
  return { root, home, env: buildMinimalEnv({ path: process.env.PATH, home, tmp }) };
}

function spawnTimed(file, args, scratch, timeoutMs) {
  const started = performance.now();
  const result = spawnSync(file, args, {
    cwd: scratch.home,
    env: scratch.env,
    encoding: "utf8",
    timeout: timeoutMs,
    maxBuffer: MAX_BUFFER,
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });
  return { wallMs: performance.now() - started, result };
}

function failed(result) {
  return result.error !== undefined || result.status !== 0;
}

function firstLine(text) {
  const line =
    String(text ?? "")
      .split(/\r?\n/)
      .find((entry) => entry.trim() !== "") ?? "";
  return line.length > 200 ? `${line.slice(0, 200)}...` : line;
}

function describeFailure(result) {
  if (result.error !== undefined) return `${result.error.code ?? result.error.message}`;
  const signal = result.signal ? ` (signal ${result.signal})` : "";
  const stderr = firstLine(result.stderr);
  return `exit ${result.status}${signal}${stderr ? `: ${stderr}` : ""}`;
}

/** One plain run of the bin (no strace), in its own scratch folder. */
function runPlain(command, timeoutMs) {
  const scratch = freshScratch();
  try {
    return spawnTimed(process.execPath, [BIN, ...command.args], scratch, timeoutMs);
  } finally {
    rmSync(scratch.root, { recursive: true, force: true });
  }
}

/** One run under `strace -f -c -e trace=<cls>`; the summary goes to a file in the scratch folder, never to stdout. */
function runTraced(command, traceClass, timeoutMs) {
  const scratch = freshScratch();
  try {
    const summaryFile = join(scratch.root, "strace-summary.txt");
    const args = [
      "-f",
      "-c",
      "-o",
      summaryFile,
      "-e",
      `trace=${traceClass}`,
      process.execPath,
      BIN,
      ...command.args,
    ];
    const { result } = spawnTimed("strace", args, scratch, timeoutMs);
    if (failed(result)) return { ok: false, reason: describeFailure(result) };
    if (!existsSync(summaryFile)) return { ok: false, reason: "strace wrote no summary file" };
    const summary = parseStraceSummary(readFileSync(summaryFile, "utf8"));
    if (summary.tables === 0) return { ok: false, reason: "no summary table in the strace output" };
    return { ok: true, summary };
  } finally {
    rmSync(scratch.root, { recursive: true, force: true });
  }
}

/** strace is usable only on Linux and only when `strace -V` runs and exits 0. */
export function detectStrace(platform = process.platform) {
  if (platform !== "linux")
    return { available: false, reason: `strace counters run on Linux only (this is ${platform})` };
  const probe = spawnSync("strace", ["-V"], {
    encoding: "utf8",
    timeout: 10_000,
    env: { PATH: process.env.PATH ?? "/usr/bin:/bin" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  if (probe.error !== undefined)
    return {
      available: false,
      reason: `strace is not runnable (${probe.error.code ?? probe.error.message})`,
    };
  if (probe.status !== 0) return { available: false, reason: `strace -V exited ${probe.status}` };
  return { available: true, version: parseStraceVersion(probe.stdout) ?? "unknown" };
}

export async function measure(options = {}) {
  const runs = options.runs ?? DEFAULT_RUNS;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const straceTimeoutMs = options.straceTimeoutMs ?? DEFAULT_STRACE_TIMEOUT_MS;
  const platform = options.platform ?? process.platform;
  if (!Number.isInteger(runs) || runs < 1) throw new Error("runs must be a positive integer.");

  const counters = {};
  const info = {
    node: process.version,
    platform,
    bin: BIN_RELATIVE,
    runs,
    trace_file: `strace -f -c -e trace=${TRACE.file}`,
    trace_process: `strace -f -c -e trace=${TRACE.process}`,
  };
  const notes = [
    `Each command runs as \`node ${BIN_RELATIVE} <args>\` with no Node flags and no NODE_OPTIONS, so the bin keeps its fast path. Every run gets a fresh HOME, TMPDIR, XDG dirs and cwd, and an environment built from scratch: PATH from this process, LANG=C.UTF-8, CI=1, NO_COLOR=1, and the telemetry, update-check, model-list and TrajectDB opt-outs.`,
    "<cmd>.wall_ms_* and <cmd>.exit_status are info: each wall time is one spawnSync of the bin from this process, without strace, process creation included.",
    "<cmd>.file_syscalls sums every row of the %file summary (row sums; the printed total line is only a cross-check). fstat on a descriptor is not a %file call, so stat_family holds the stat-family calls strace lists under %file.",
    "<cmd>.clone_family counts clone/clone3/fork/vfork from the %process summary and includes Node's own thread starts, so it is not a child-process count. <cmd>.child_programs is successful execve/execveat calls minus the initial exec of node.",
    "<cmd>.stdout_bytes (info, not a counter: it moves with the version string) is the byte length of the command's stdout, the same on every plain run.",
  ];

  const usable = [];
  for (const command of COMMANDS) {
    const label = `omega ${command.args.join(" ")}`;
    const walls = [];
    const stdoutSizes = new Set();
    let failure;
    let lastStatus;
    for (let index = 0; index < runs; index += 1) {
      const { wallMs, result } = runPlain(command, timeoutMs);
      lastStatus = result.status;
      if (failed(result)) {
        failure = describeFailure(result);
        break;
      }
      walls.push(wallMs);
      stdoutSizes.add(Buffer.byteLength(result.stdout ?? "", "utf8"));
    }
    info[`${command.id}.exit_status`] =
      lastStatus === null || lastStatus === undefined ? "none" : lastStatus;
    if (failure !== undefined) {
      notes.push(`${label}: ${failure}; no counters and no wall time for it.`);
      continue;
    }
    const wall = summarize(walls);
    info[`${command.id}.wall_ms_median`] = round3(wall.median);
    info[`${command.id}.wall_ms_min`] = round3(wall.min);
    info[`${command.id}.wall_ms_max`] = round3(wall.max);
    if (stdoutSizes.size === 1) {
      info[`${command.id}.stdout_bytes`] = [...stdoutSizes][0];
    } else {
      notes.push(
        `${label}: stdout length differed between runs (${[...stdoutSizes].join(", ")} bytes); stdout_bytes omitted.`,
      );
    }
    usable.push(command);
  }

  const strace = detectStrace(platform);
  counters.strace_available = strace.available ? 1 : 0;
  if (!strace.available) {
    notes.push(`Syscall counters skipped: ${strace.reason}.`);
    return { name: NAME, counters, info, notes };
  }
  info.strace_version = strace.version;

  for (const command of usable) {
    const label = `omega ${command.args.join(" ")}`;
    const file = runTraced(command, TRACE.file, straceTimeoutMs);
    if (!file.ok) {
      notes.push(
        `${label} under strace (${TRACE.file}): ${file.reason}; no syscall counters for it.`,
      );
      continue;
    }
    const proc = runTraced(command, TRACE.process, straceTimeoutMs);
    if (!proc.ok) {
      notes.push(
        `${label} under strace (${TRACE.process}): ${proc.reason}; no syscall counters for it.`,
      );
      continue;
    }
    Object.assign(
      counters,
      prefixKeys(command.id, summariseFileTrace(file.summary)),
      prefixKeys(command.id, summariseProcessTrace(proc.summary)),
    );
    for (const [cls, run] of [
      [TRACE.file, file],
      [TRACE.process, proc],
    ]) {
      const note = crossCheckSummary(run.summary, `${label} ${cls}`);
      if (note !== undefined) notes.push(note);
    }
  }
  return { name: NAME, counters, info, notes };
}

function parseArgs(argv) {
  const options = { json: false };
  for (const flag of argv) {
    if (flag === "--json") options.json = true;
    else
      throw new Error(
        `Unknown argument ${flag}. Usage: node bench/lightspeed/startup-syscalls.mjs [--json]`,
      );
  }
  return options;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const options = parseArgs(process.argv.slice(2));
  const result = await measure();
  process.stdout.write(options.json ? `${JSON.stringify(result)}\n` : formatReport(result));
}
