// Tests for the lightspeed glue: compare.mjs and the pure helpers of run-all.mjs. Neither file imports
// a workspace package, so these run without an install or a build.
// Run: node --test bench/lightspeed/*.test.mjs
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  compareRuns,
  deltaOf,
  escapeCell,
  escapeLine,
  formatDelta,
  formatValue,
  renderMarkdown,
} from "./compare.mjs";
import {
  checkMeasurement,
  classifyChild,
  parseMeasurementOutput,
  resultProblems,
  STDERR_TAIL_CHARS,
  stderrTail,
  verifyLines,
} from "./run-all.mjs";

const COMPARE = fileURLToPath(new URL("./compare.mjs", import.meta.url));
const RUN_ALL = fileURLToPath(new URL("./run-all.mjs", import.meta.url));
const SHA_A = "a".repeat(40);
const SHA_B = "b".repeat(40);

function measurement(name, counters, info = {}, notes = []) {
  return { name, counters, info, notes };
}

function run(commit, results, failures = []) {
  return { commit, node: "v22.15.0", platform: "linux-x64", results, failures };
}

function runNode(args) {
  return spawnSync(process.execPath, args, { encoding: "utf8" });
}

/** Calls `body` with a fresh temporary directory and removes it afterwards. */
function withDir(body) {
  const dir = mkdtempSync(join(tmpdir(), "lightspeed-compare-"));
  try {
    return body(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("compareRuns pairs measurements by name and marks each changed counter", () => {
  const base = run(SHA_A, [measurement("startup", { syscalls: 120, files: 30 })]);
  const head = run(SHA_B, [measurement("startup", { syscalls: 110, files: 30 })]);
  const comparison = compareRuns(base, head);
  assert.equal(comparison.measurements.length, 1);
  const [startup] = comparison.measurements;
  assert.equal(startup.presence, "both");
  assert.deepEqual(startup.counters, [
    { key: "syscalls", base: 120, head: 110, delta: -10, changed: true },
    { key: "files", base: 30, head: 30, delta: 0, changed: false },
  ]);
  assert.equal(startup.changedCounters, 1);
  assert.equal(comparison.changedCounters, 1);
});

test("a measurement or a value on one side only is listed, not thrown", () => {
  const shared = measurement("shared", { kept: 1, gone: 2 }, { wallMs: 5 });
  const base = run(SHA_A, [measurement("base-only", { a: 1 }), shared]);
  const sharedNow = measurement("shared", { kept: 1, added: 3 }, { label: "x" });
  const head = run(SHA_B, [measurement("head-only", { b: 2 }), sharedNow]);
  const comparison = compareRuns(base, head);
  const presences = comparison.measurements.map((item) => `${item.name}:${item.presence}`);
  assert.deepEqual(presences, ["head-only:head only", "shared:both", "base-only:base only"]);
  const rows = comparison.measurements[1].counters;
  assert.deepEqual(
    rows.map((row) => row.key),
    ["kept", "added", "gone"],
  );
  const gone = rows.find((row) => row.key === "gone");
  assert.deepEqual(gone, {
    key: "gone",
    base: 2,
    head: undefined,
    delta: null,
    changed: true,
  });
  const info = comparison.measurements[1].info;
  assert.deepEqual(
    info.map((row) => row.key),
    ["label", "wallMs"],
  );
  assert.ok(info.every((row) => row.changed && row.delta === null));
  const baseOnly = comparison.measurements[2];
  assert.equal(baseOnly.counters.length, 1);
  assert.equal(baseOnly.counters[0].head, undefined);
  assert.equal(baseOnly.counters[0].changed, true);
  assert.equal(comparison.changedCounters, 4);
});

test("deltas need two numbers; cells round to 3 decimals and escape table syntax", () => {
  assert.equal(deltaOf(3, 5), 2);
  assert.equal(deltaOf(undefined, 5), null);
  assert.equal(deltaOf("3", 5), null);
  assert.equal(formatValue(undefined), "n/a");
  assert.equal(formatValue(1234567), "1234567");
  assert.equal(formatValue(0.123456), "0.123");
  assert.equal(formatValue("text"), "text");
  assert.equal(formatDelta(2), "+2");
  assert.equal(formatDelta(-0.5), "-0.5");
  assert.equal(formatDelta(0), "0");
  assert.equal(formatDelta(null), "");
  assert.equal(escapeCell("a|b\n<c>"), "a\\|b &lt;c&gt;");
});

test("escaping keeps code spans as written and HTML out of everything else", () => {
  const note = "runs `node bin/omega.mjs <args>` for each <cmd>";
  assert.equal(escapeLine(note), "runs `node bin/omega.mjs <args>` for each &lt;cmd&gt;");
  assert.equal(escapeCell(note), "runs `node bin/omega.mjs <args>` for each &lt;cmd&gt;");
  assert.equal(escapeCell("`a|b` | <c>"), "`a\\|b` \\| &lt;c&gt;");
  assert.equal(escapeLine("`a|b` | <c>"), "`a|b` | &lt;c&gt;");
  assert.equal(escapeLine("``<x>` y"), "``&lt;x&gt;` y");
  assert.equal(escapeLine("one `<a>` two `<b>`\nthree"), "one `<a>` two `<b>` three");
  assert.equal(escapeLine("an unclosed `<a> here"), "an unclosed `&lt;a&gt; here");
});

test("the report has a counter table, a separate noisy table, marks and failures", () => {
  const base = run(SHA_A, [measurement("fanout", { calls: 8 }, { wallMs: 10.5 })]);
  const now = measurement("fanout", { calls: 9 }, { wallMs: 9.25 }, ["stub model"]);
  const failure = { script: "prompt-prefix.mjs", reason: "exit code 1" };
  const head = run(SHA_B, [now], [failure]);
  const markdown = renderMarkdown(compareRuns(base, head));
  assert.match(markdown, /^## Lightspeed measurements$/m);
  assert.ok(markdown.includes("Base: `aaaaaaaaaaaa` (Node v22.15.0, linux-x64)"));
  assert.ok(markdown.includes("| counter | base | head | delta | changed |"));
  assert.ok(markdown.includes("| calls | 8 | 9 | +1 | **changed** |"));
  assert.ok(markdown.includes("#### Informational (noisy)"));
  assert.ok(markdown.includes("| wallMs | 10.5 | 9.25 | -1.25 |"));
  assert.ok(markdown.indexOf("| calls |") < markdown.indexOf("Informational (noisy)"));
  assert.ok(markdown.includes("- stub model"));
  assert.ok(markdown.includes("| head | prompt-prefix.mjs | exit code 1 |"));
  assert.match(markdown, /makes no speed claim/);
});

test("notes list HEAD's, then the base's HEAD lacks, marked base:", () => {
  const shared = "stub model";
  const baseNotes = [shared, "openaiMemoryOn: not measured: TypeError: x"];
  const base = run(SHA_A, [
    measurement("prompt-prefix", { n: 1 }, {}, baseNotes),
    measurement("gone", { n: 1 }, {}, ["only here"]),
  ]);
  const head = run(SHA_B, [measurement("prompt-prefix", { n: 1 }, {}, [shared, "head only"])]);
  const comparison = compareRuns(base, head);
  assert.deepEqual(comparison.measurements[0].notes, [
    "stub model",
    "head only",
    "base: openaiMemoryOn: not measured: TypeError: x",
  ]);
  assert.deepEqual(comparison.measurements[1].notes, ["base: only here"]);
  const markdown = renderMarkdown(comparison);
  assert.ok(markdown.includes("- base: openaiMemoryOn: not measured: TypeError: x"));
  const noNotes = compareRuns(run(SHA_A, [{ name: "m", counters: {}, notes: "x" }]), null);
  assert.deepEqual(noNotes.measurements[0].notes, []);
});

test("compareRuns reads a missing or malformed base as no measurements", () => {
  const head = run(SHA_B, [measurement("startup", { syscalls: 1 }), { counters: {} }]);
  const comparison = compareRuns(null, head);
  assert.equal(comparison.runs.base.commit, "unknown");
  const presences = comparison.measurements.map((item) => item.presence);
  assert.deepEqual(presences, ["head only"]);
  assert.ok(renderMarkdown(comparison).includes("_New in HEAD"));
});

test("the command prints the report and writes --out; an unreadable input exits 2", () => {
  withDir((dir) => {
    const basePath = join(dir, "base.json");
    const headPath = join(dir, "head.json");
    const out = join(dir, "compare.md");
    writeFileSync(basePath, JSON.stringify(run(SHA_A, [measurement("m", { n: 1 })])));
    writeFileSync(headPath, JSON.stringify(run(SHA_B, [measurement("m", { n: 2 })])));
    const ok = runNode([COMPARE, "--base", basePath, "--head", headPath, "--out", out]);
    assert.equal(ok.status, 0, ok.stderr);
    assert.ok(ok.stdout.includes("| n | 1 | 2 | +1 | **changed** |"));
    assert.equal(readFileSync(out, "utf8"), ok.stdout);
    const missing = runNode([COMPARE, "--base", join(dir, "none.json"), "--head", headPath]);
    assert.equal(missing.status, 2);
    assert.match(missing.stderr, /none\.json/);
    writeFileSync(basePath, JSON.stringify({ results: "none" }));
    const shape = runNode([COMPARE, "--base", basePath, "--head", headPath]);
    assert.equal(shape.status, 2);
    assert.match(shape.stderr, /results is not a list/);
    assert.equal(runNode([COMPARE, "--base", basePath]).status, 2);
  });
});

test("run-all accepts exactly one measurement that meets the contract", () => {
  const good = measurement("startup", { calls: 3 }, { wallMs: 2.5, tool: "strace" });
  assert.deepEqual(checkMeasurement(good), []);
  assert.deepEqual(parseMeasurementOutput(`${JSON.stringify(good)}\n`), { value: good });
  assert.deepEqual(parseMeasurementOutput(""), { error: "printed nothing on stdout" });
  assert.ok(parseMeasurementOutput('{"a":1}\n{"b":2}').error);
  assert.deepEqual(checkMeasurement([]), ["the result is not a JSON object"]);
  const bad = { name: "", counters: { flag: true }, info: { at: null }, notes: "x" };
  assert.deepEqual(checkMeasurement(bad), [
    "name is not a string",
    "counter flag is not a finite number",
    "info at is not a number or a string",
    "notes is not a list of strings",
  ]);
});

test("run-all lists a failed, killed or malformed child as a failure", () => {
  const good = measurement("m", { n: 1 });
  const stdout = JSON.stringify(good);
  const parsed = classifyChild("m.mjs", { status: 0, stdout, stderr: "" });
  assert.deepEqual(parsed, { result: good });
  const exited = classifyChild("m.mjs", {
    status: 1,
    signal: null,
    stdout: "",
    stderr: "boom",
  });
  assert.deepEqual(exited.failure, {
    script: "m.mjs",
    reason: "exit code 1",
    exitCode: 1,
    signal: null,
    stderr: "boom",
  });
  const exitedWithResult = classifyChild("m.mjs", { status: 1, signal: null, stdout, stderr: "" });
  assert.deepEqual(exitedWithResult, { result: good });
  const timeout = Object.assign(new Error("ETIMEDOUT"), { code: "ETIMEDOUT" });
  const timed = classifyChild("m.mjs", { error: timeout, status: null });
  assert.equal(timed.failure.reason, "timed out");
  const killed = classifyChild("m.mjs", { status: null, signal: "SIGKILL" });
  assert.equal(killed.failure.reason, "killed by SIGKILL");
  const noisyOut = `log line\n${stdout}`;
  const noisy = classifyChild("m.mjs", { status: 0, stdout: noisyOut });
  assert.equal(noisy.failure.reason, "stdout is not exactly one JSON value");
  const invalid = classifyChild("m.mjs", { status: 0, stdout: '{"name":"m"}' });
  assert.match(invalid.failure.reason, /counters is not an object/);
  assert.equal(stderrTail("x".repeat(STDERR_TAIL_CHARS + 10)).length, STDERR_TAIL_CHARS);
});

test("run-all --verify exits 1 on a listed failure, 0 on none, 2 on a bad file", () => {
  withDir((dir) => {
    const file = join(dir, "head.json");
    writeFileSync(file, JSON.stringify(run(SHA_B, [measurement("m", { n: 1 })])));
    assert.equal(runNode([RUN_ALL, "--verify", file]).status, 0);
    const failure = { script: "fanout-cpu.mjs", reason: "exit code 1" };
    writeFileSync(file, JSON.stringify(run(SHA_B, [], [failure])));
    const failed = runNode([RUN_ALL, "--verify", file]);
    assert.equal(failed.status, 1);
    assert.match(failed.stderr, /FAILED fanout-cpu\.mjs: exit code 1/);
    assert.equal(runNode([RUN_ALL, "--verify", join(dir, "none.json")]).status, 2);
    assert.equal(runNode([RUN_ALL]).status, 2);
  });
  const lines = verifyLines({ results: [] });
  assert.equal(lines.length, 1);
  assert.match(lines[0], /not a run-all\.mjs result/);
});

const STARTUP_INFO = { platform: "linux", "version.exit_status": 0, "help.exit_status": 0 };
const STARTUP_COUNTERS = {
  strace_available: 1,
  "version.file_syscalls": 900,
  "version.process_syscalls": 20,
  "help.file_syscalls": 950,
  "help.process_syscalls": 22,
};

function startup(counters = STARTUP_COUNTERS, info = STARTUP_INFO) {
  return measurement("startup-syscalls", counters, info);
}

test("run-all --verify fails a scenario that reports Measured 0", () => {
  const counters = { turns: 6, anthropicMemoryOffMeasured: 1, openaiMemoryOnMeasured: 0 };
  const prefix = measurement("prompt-prefix", counters);
  const expected = ["prompt-prefix: counter openaiMemoryOnMeasured is 0, so it was not measured"];
  assert.deepEqual(resultProblems(prefix), expected);
  assert.deepEqual(verifyLines(run(SHA_B, [prefix])), expected);
  const measured = { turns: 6, anthropicMemoryOffMeasured: 1 };
  assert.deepEqual(resultProblems(measurement("prompt-prefix", measured)), []);
  withDir((dir) => {
    const file = join(dir, "head.json");
    writeFileSync(file, JSON.stringify(run(SHA_B, [prefix])));
    const failed = runNode([RUN_ALL, "--verify", file]);
    assert.equal(failed.status, 1);
    assert.match(failed.stderr, /FAILED prompt-prefix: counter openaiMemoryOnMeasured is 0/);
  });
});

test("run-all --verify fails startup-syscalls without strace on linux", () => {
  assert.deepEqual(resultProblems(startup()), []);
  const noStrace = startup({ strace_available: 0 });
  assert.deepEqual(resultProblems(noStrace), [
    "startup-syscalls: strace_available is 0 on linux, so no syscall was counted",
  ]);
  const darwin = startup({ strace_available: 0 }, { ...STARTUP_INFO, platform: "darwin" });
  assert.deepEqual(resultProblems(darwin), []);
  assert.deepEqual(verifyLines(run(SHA_B, [noStrace])), resultProblems(noStrace));
});

test("run-all --verify fails startup-syscalls when a syscall counter is missing", () => {
  const entries = Object.entries(STARTUP_COUNTERS);
  const partial = Object.fromEntries(entries.filter(([key]) => key !== "help.process_syscalls"));
  assert.deepEqual(resultProblems(startup(partial)), [
    "startup-syscalls: counter help.process_syscalls is missing",
  ]);
  const strace = { strace_available: 1 };
  assert.deepEqual(resultProblems(startup(strace)), [
    "startup-syscalls: counter version.file_syscalls is missing",
    "startup-syscalls: counter version.process_syscalls is missing",
    "startup-syscalls: counter help.file_syscalls is missing",
    "startup-syscalls: counter help.process_syscalls is missing",
  ]);
});

test("run-all --verify fails startup-syscalls when a command did not exit 0", () => {
  const failedHelp = startup(STARTUP_COUNTERS, { ...STARTUP_INFO, "help.exit_status": 1 });
  assert.deepEqual(resultProblems(failedHelp), [
    "startup-syscalls: info help.exit_status is 1, not 0",
  ]);
  const killed = startup(STARTUP_COUNTERS, { ...STARTUP_INFO, "version.exit_status": "none" });
  assert.deepEqual(resultProblems(killed), [
    'startup-syscalls: info version.exit_status is "none", not 0',
  ]);
  const missing = startup(STARTUP_COUNTERS, { platform: "linux", "version.exit_status": 0 });
  assert.deepEqual(resultProblems(missing), [
    "startup-syscalls: info help.exit_status is missing, not 0",
  ]);
  const other = measurement("fanout-cpu", { calls: 1 }, { "help.exit_status": 1 });
  assert.deepEqual(resultProblems(other), []);
});
