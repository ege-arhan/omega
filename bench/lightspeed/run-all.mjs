#!/usr/bin/env node
// Internal measurement tool: runs each lightspeed measurement script of this directory in its own
// child process with --json, one after another, and writes one document to --out:
// { commit, node, platform, results, failures }. A script that exits non-zero, times out, or prints
// anything but one measurement is listed under failures with its exit code and the tail of its
// stderr; the other scripts still run. compare.mjs reads two of these documents.
//
//   node bench/lightspeed/run-all.mjs --out head.json [--timeout-ms 600000]
//   node bench/lightspeed/run-all.mjs --verify head.json
//
// --out exits 0 once the document is written, whatever the scripts did; --verify exits 1 when the
// document it reads lists a failure, or when a result shows a script that ran but did not measure
// (resultProblems below). Both exit 2 on a usage error or an unreadable document.
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const SCRIPTS = ["startup-syscalls.mjs", "fanout-cpu.mjs", "chat-frames.mjs", "prompt-prefix.mjs"];
export const DEFAULT_TIMEOUT_MS = 10 * 60 * 1000;
export const STDERR_TAIL_CHARS = 4000;
// startup-syscalls.mjs: its result name, its commands, and the syscall counters each command must
// have on Linux.
export const STARTUP_NAME = "startup-syscalls";
export const STARTUP_COMMANDS = ["version", "help"];
export const STARTUP_SYSCALL_COUNTERS = ["file_syscalls", "process_syscalls"];
const MAX_BUFFER = 64 * 1024 * 1024;
const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "../..");
const USAGE = "Usage: --out file.json [--timeout-ms 600000] | --verify file.json";

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/**
 * The measurement a script printed with --json: stdout must hold exactly one JSON value (surrounding
 * whitespace aside). Returns { value } or { error }. Pure.
 */
export function parseMeasurementOutput(stdout) {
  const text = String(stdout ?? "").trim();
  if (text === "") return { error: "printed nothing on stdout" };
  try {
    return { value: JSON.parse(text) };
  } catch {
    return { error: "stdout is not exactly one JSON value" };
  }
}

/**
 * Problems with one measure() result against the shared contract, empty when it holds: a name, numeric
 * counters (counts, bytes, 0/1 flags), info values that are numbers or strings, and string notes. Pure.
 */
export function checkMeasurement(value) {
  if (!isRecord(value)) return ["the result is not a JSON object"];
  const problems = [];
  if (typeof value.name !== "string" || value.name === "") {
    problems.push("name is not a string");
  }
  if (isRecord(value.counters)) {
    for (const [key, item] of Object.entries(value.counters)) {
      if (!Number.isFinite(item)) problems.push(`counter ${key} is not a finite number`);
    }
  } else {
    problems.push("counters is not an object");
  }
  if (isRecord(value.info)) {
    for (const [key, item] of Object.entries(value.info)) {
      if (!Number.isFinite(item) && typeof item !== "string") {
        problems.push(`info ${key} is not a number or a string`);
      }
    }
  } else {
    problems.push("info is not an object");
  }
  if (!Array.isArray(value.notes) || value.notes.some((note) => typeof note !== "string")) {
    problems.push("notes is not a list of strings");
  }
  return problems;
}

/** The last STDERR_TAIL_CHARS characters of a child's stderr. Pure. */
export function stderrTail(stderr) {
  const text = String(stderr ?? "");
  return text.length > STDERR_TAIL_CHARS ? text.slice(-STDERR_TAIL_CHARS) : text;
}

function failureOf(script, reason, child) {
  return {
    script,
    reason,
    exitCode: child.status ?? null,
    signal: child.signal ?? null,
    stderr: stderrTail(child.stderr),
  };
}

/**
 * What one finished child (a spawnSync result: { error, status, signal, stdout, stderr }) produced:
 * { result } when it printed a measurement that meets the contract, otherwise { failure }. Pure.
 */
export function classifyChild(script, child) {
  if (child.error) {
    const timedOut = child.error.code === "ETIMEDOUT";
    const reason = timedOut ? "timed out" : `could not run: ${child.error.message}`;
    return { failure: failureOf(script, reason, child) };
  }
  if (child.signal) return { failure: failureOf(script, `killed by ${child.signal}`, child) };
  const parsed = parseMeasurementOutput(child.stdout);
  // A script may exit non-zero after printing a valid result (prompt-prefix.mjs does when a scenario is
  // unmeasured); keep that result so its counters and notes still reach the comparison.
  if (child.status !== 0 && parsed.error)
    return { failure: failureOf(script, `exit code ${child.status}`, child) };
  if (parsed.error) return { failure: failureOf(script, parsed.error, child) };
  const problems = checkMeasurement(parsed.value);
  if (problems.length > 0) return { failure: failureOf(script, problems.join("; "), child) };
  return { result: parsed.value };
}

function describeStatus(value) {
  return value === undefined ? "missing" : JSON.stringify(value);
}

/**
 * Problems with one result that met the contract but did not measure what it should; empty when it
 * did. The scripts catch their own errors and still exit 0, so this tells a soft failure apart:
 * - any result: a counter whose key ends in `Measured` and is 0 (prompt-prefix.mjs reports a
 *   scenario that threw this way);
 * - startup-syscalls: `<cmd>.exit_status` (info) is not 0 for a command; and when info.platform is
 *   "linux", strace_available is not 1 or a `<cmd>.file_syscalls` / `<cmd>.process_syscalls`
 *   counter is missing. Off Linux the script has no strace counters by design, so none is required.
 * Pure.
 */
export function resultProblems(result) {
  if (!isRecord(result)) return ["a result is not a JSON object"];
  const name = typeof result.name === "string" && result.name !== "" ? result.name : "unknown";
  const counters = isRecord(result.counters) ? result.counters : {};
  const info = isRecord(result.info) ? result.info : {};
  const problems = [];
  for (const [key, value] of Object.entries(counters)) {
    if (key.endsWith("Measured") && value === 0) {
      problems.push(`${name}: counter ${key} is 0, so it was not measured`);
    }
  }
  if (name !== STARTUP_NAME) return problems;
  for (const command of STARTUP_COMMANDS) {
    const status = info[`${command}.exit_status`];
    if (status !== 0) {
      problems.push(`${name}: info ${command}.exit_status is ${describeStatus(status)}, not 0`);
    }
  }
  if (info.platform !== "linux") return problems;
  if (counters.strace_available !== 1) {
    const value = describeStatus(counters.strace_available);
    problems.push(`${name}: strace_available is ${value} on linux, so no syscall was counted`);
    return problems;
  }
  for (const command of STARTUP_COMMANDS) {
    for (const counter of STARTUP_SYSCALL_COUNTERS) {
      const key = `${command}.${counter}`;
      if (!Number.isFinite(counters[key])) problems.push(`${name}: counter ${key} is missing`);
    }
  }
  return problems;
}

/**
 * One line per failure a run-all.mjs document lists, then one per problem resultProblems finds in its
 * results, or why the document is unusable. Pure.
 */
export function verifyLines(run) {
  if (!isRecord(run) || !Array.isArray(run.results) || !Array.isArray(run.failures)) {
    return ["the document is not a run-all.mjs result ({ results, failures })"];
  }
  const lines = run.failures.map((failure) => {
    const script = failure?.script ?? "unknown";
    return `${script}: ${failure?.reason ?? "unknown"}`;
  });
  for (const result of run.results) lines.push(...resultProblems(result));
  return lines;
}

function gitCommit(root) {
  try {
    return execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim();
  } catch {
    return "unknown";
  }
}

/** Runs each script with --json in a fresh child process, in order, and returns the document. */
export function runAll({ scripts = SCRIPTS, timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
  const results = [];
  const failures = [];
  const options = {
    cwd: ROOT,
    encoding: "utf8",
    maxBuffer: MAX_BUFFER,
    timeout: timeoutMs,
  };
  for (const script of scripts) {
    process.stderr.write(`lightspeed run-all: ${script}\n`);
    const child = spawnSync(process.execPath, [join(HERE, script), "--json"], options);
    if (child.stderr) process.stderr.write(child.stderr);
    const outcome = classifyChild(script, child);
    const name = outcome.result?.name;
    if (outcome.failure) {
      failures.push(outcome.failure);
    } else if (results.some((result) => result.name === name)) {
      failures.push(failureOf(script, `another script already reported ${name}`, child));
    } else {
      results.push(outcome.result);
    }
  }
  return {
    commit: gitCommit(ROOT),
    node: process.version,
    platform: `${process.platform}-${process.arch}`,
    results,
    failures,
  };
}

function parseArgs(argv) {
  const options = { out: undefined, verify: undefined, timeoutMs: DEFAULT_TIMEOUT_MS };
  for (let index = 0; index < argv.length; index += 2) {
    const flag = argv[index];
    const value = argv[index + 1];
    if (value === undefined) throw new Error(`${flag} needs a value. ${USAGE}`);
    if (flag === "--out") {
      options.out = value;
    } else if (flag === "--verify") {
      options.verify = value;
    } else if (flag === "--timeout-ms") {
      options.timeoutMs = Number(value);
    } else {
      throw new Error(`Unknown argument ${flag}. ${USAGE}`);
    }
  }
  if (!Number.isInteger(options.timeoutMs) || options.timeoutMs < 1) {
    throw new Error("--timeout-ms must be a positive integer.");
  }
  const modes = [options.out, options.verify].filter((mode) => mode !== undefined);
  if (modes.length !== 1) {
    throw new Error(`Give exactly one of --out or --verify. ${USAGE}`);
  }
  return options;
}

function messageOf(error) {
  return error instanceof Error ? error.message : String(error);
}

function printSummary(run, file) {
  const lines = [`lightspeed run-all: ${run.commit} on Node ${run.node} (${run.platform})`];
  for (const result of run.results) {
    const counters = Object.keys(result.counters).length;
    const info = Object.keys(result.info).length;
    lines.push(`  ${result.name}: ${counters} counter(s), ${info} info value(s)`);
  }
  for (const failure of run.failures) {
    lines.push(`  FAILED ${failure.script}: ${failure.reason}`);
  }
  lines.push(`wrote ${file}`);
  process.stdout.write(`${lines.join("\n")}\n`);
}

function verify(file) {
  let run;
  try {
    run = JSON.parse(readFileSync(file, "utf8"));
  } catch (error) {
    process.stderr.write(`lightspeed run-all: cannot read ${file}: ${messageOf(error)}\n`);
    process.exit(2);
  }
  const lines = verifyLines(run);
  for (const line of lines) process.stderr.write(`lightspeed run-all: FAILED ${line}\n`);
  if (lines.length > 0) process.exit(1);
  process.stdout.write(`lightspeed run-all: every script in ${file} produced a full result\n`);
}

function main() {
  let options;
  try {
    options = parseArgs(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(`lightspeed run-all: ${messageOf(error)}\n`);
    process.exit(2);
  }
  if (options.verify) {
    verify(resolve(options.verify));
    return;
  }
  const run = runAll({ timeoutMs: options.timeoutMs });
  const file = resolve(options.out);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify(run, null, 2)}\n`);
  printSummary(run, file);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
