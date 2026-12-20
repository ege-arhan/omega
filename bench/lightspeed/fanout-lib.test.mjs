// Tests for the pure fan-out helpers. Run: node --test "bench/lightspeed/*.test.mjs" (no build needed).
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  BASE_NOTES,
  DEFAULT_SIZES,
  LABEL,
  NAME,
  assertSizes,
  cpuMicros,
  cpuPerNode,
  cpuPerNodeRatio,
  formatTable,
  parseChildOutput,
  parseCliArgs,
  roundTo,
  summarizeFanout,
  validateChildResult,
} from "./fanout-lib.mjs";

function child(size, overrides = {}) {
  return {
    size,
    status: "succeeded",
    modelCalls: size,
    checkpoints: 4,
    steps: size + 2,
    traceEvents: size * 3 + 7,
    runTraceEvents: size * 2 + 5,
    cpuUserMicros: size * 90,
    cpuSystemMicros: size * 10,
    wallMs: size / 10,
    maxRssBytes: 50 * 1048576 + size * 1024,
    pid: 1000 + size,
    ...overrides,
  };
}

test("default sizes are 100, 512 and 1000", () => {
  assert.deepEqual(DEFAULT_SIZES, [100, 512, 1000]);
});

test("parseCliArgs reads the child form, --json and --sizes", () => {
  assert.deepEqual(parseCliArgs(["--child", "512"]), { child: true, size: 512 });
  assert.deepEqual(parseCliArgs([]), { child: false, json: false, sizes: DEFAULT_SIZES });
  assert.deepEqual(parseCliArgs(["--json"]), { child: false, json: true, sizes: DEFAULT_SIZES });
  assert.deepEqual(parseCliArgs(["--sizes", "4,8", "--json"]), {
    child: false,
    json: true,
    sizes: [4, 8],
  });
  assert.throws(() => parseCliArgs(["--child", "0"]), /positive integer/);
  assert.throws(() => parseCliArgs(["--child", "abc"]), /positive integer/);
  assert.throws(() => parseCliArgs(["--sizes", "4,x"]), /positive integers/);
  assert.throws(() => parseCliArgs(["--runs", "3"]), /Unknown argument --runs/);
});

test("assertSizes refuses empty, non-integer and repeated sizes", () => {
  assert.doesNotThrow(() => assertSizes([100, 512, 1000]));
  assert.throws(() => assertSizes([]), /non-empty/);
  assert.throws(() => assertSizes("100"), /non-empty/);
  assert.throws(() => assertSizes([1.5]), /positive integers/);
  assert.throws(() => assertSizes([-1]), /positive integers/);
  assert.throws(() => assertSizes([8, 8]), /must not repeat/);
});

test("parseChildOutput reads the last non-empty line as one JSON object", () => {
  assert.deepEqual(parseChildOutput('{"a":1}\n'), { a: 1 });
  assert.deepEqual(parseChildOutput('noise line\n{"a":2}\n\n'), { a: 2 });
  assert.throws(() => parseChildOutput(""), /printed nothing/);
  assert.throws(() => parseChildOutput("\n  \n"), /printed nothing/);
  assert.throws(() => parseChildOutput("not json\n"), /not JSON/);
  assert.throws(() => parseChildOutput("[1,2]\n"), /not a JSON object/);
  assert.throws(() => parseChildOutput("null\n"), /not a JSON object/);
});

test("validateChildResult accepts a succeeded run and refuses anything else", () => {
  const good = child(100);
  assert.equal(validateChildResult(good, 100), good);
  assert.throws(
    () => validateChildResult(child(100, { status: "failed" }), 100),
    /run ended failed/,
  );
  assert.throws(() => validateChildResult(child(100), 512), /reported size 100/);
  assert.throws(() => validateChildResult(child(100, { modelCalls: 99 }), 100), /99 model calls/);
  assert.throws(
    () => validateChildResult(child(100, { checkpoints: 1.5 }), 100),
    /checkpoints is not a whole number/,
  );
  assert.throws(
    () => validateChildResult(child(100, { traceEvents: undefined }), 100),
    /traceEvents is not a whole number/,
  );
  assert.throws(
    () => validateChildResult(child(100, { cpuUserMicros: Number.NaN }), 100),
    /cpuUserMicros is not a finite number/,
  );
  assert.throws(
    () => validateChildResult(child(100, { maxRssBytes: "1" }), 100),
    /maxRssBytes is not a finite number/,
  );
});

test("roundTo, cpuMicros and cpuPerNode", () => {
  assert.equal(roundTo(1.234), 1.23);
  assert.equal(roundTo(1.236), 1.24);
  assert.equal(roundTo(2, 2), 2);
  assert.equal(roundTo(1.23456, 3), 1.235);
  assert.equal(cpuMicros({ cpuUserMicros: 700, cpuSystemMicros: 300 }), 1000);
  assert.equal(cpuPerNode(1000, 100), 10);
  assert.equal(cpuPerNode(0, 100), 0);
  assert.equal(cpuPerNode(1000, 0), undefined);
  assert.equal(cpuPerNode(Number.NaN, 100), undefined);
  assert.equal(cpuPerNode(-1, 100), undefined);
});

test("cpuPerNodeRatio divides per-node CPU and rounds to 2 decimals", () => {
  // 100 us/node at 100 nodes, 150 us/node at 1000 nodes.
  assert.equal(
    cpuPerNodeRatio({ micros: 10_000, size: 100 }, { micros: 150_000, size: 1000 }),
    1.5,
  );
  // 30 us/node vs 100 us/node.
  assert.equal(cpuPerNodeRatio({ micros: 10_000, size: 100 }, { micros: 30_000, size: 1000 }), 0.3);
  // 1/3 rounds to 0.33.
  assert.equal(cpuPerNodeRatio({ micros: 300, size: 1 }, { micros: 100, size: 1 }), 0.33);
  assert.equal(cpuPerNodeRatio({ micros: 0, size: 100 }, { micros: 100, size: 1000 }), undefined);
  assert.equal(cpuPerNodeRatio(undefined, { micros: 100, size: 1000 }), undefined);
  assert.equal(cpuPerNodeRatio({ micros: 100, size: 100 }, undefined), undefined);
});

test("summarizeFanout puts structure in counters and CPU, RSS and wall time in info", () => {
  const report = summarizeFanout([child(1000), child(100), child(512)], { node: "v22.15.0" });
  assert.equal(report.name, NAME);
  assert.deepEqual(Object.keys(report).sort(), ["counters", "info", "name", "notes"]);
  assert.deepEqual(report.counters, {
    modelCalls_100: 100,
    checkpoints_100: 4,
    steps_100: 102,
    traceEvents_100: 307,
    runTraceEvents_100: 205,
    modelCalls_512: 512,
    checkpoints_512: 4,
    steps_512: 514,
    traceEvents_512: 1543,
    runTraceEvents_512: 1029,
    modelCalls_1000: 1000,
    checkpoints_1000: 4,
    steps_1000: 1002,
    traceEvents_1000: 3007,
    runTraceEvents_1000: 2005,
  });
  for (const key of Object.keys(report.counters))
    assert.doesNotMatch(key, /cpu|rss|wall/i, `${key} must not be a counter`);
  assert.equal(report.info.node, "v22.15.0");
  assert.equal(report.info.cpuMicros_100, 10_000);
  assert.equal(report.info.cpuMicrosPerNode_100, 100);
  assert.equal(report.info.cpuMicros_1000, 100_000);
  assert.equal(report.info.maxRssBytes_512, 50 * 1048576 + 512 * 1024);
  assert.equal(report.info.wallMs_1000, 100);
  assert.equal(report.info.cpuPerNodeRatio, 1);
  assert.equal(report.info.cpuPerNodeRatioSizes, "1000/100");
  assert.deepEqual(report.notes, [...BASE_NOTES]);
  assert.equal(report.notes[0], LABEL);
  for (const value of Object.values(report.counters)) assert.ok(Number.isInteger(value));
  for (const value of Object.values(report.info))
    assert.ok(typeof value === "string" || Number.isFinite(value));
});

test("the summary is plain JSON: no NaN, Infinity or nested values", () => {
  const report = summarizeFanout([
    child(100, { cpuUserMicros: 0, cpuSystemMicros: 0 }),
    child(1000),
  ]);
  const round = JSON.parse(JSON.stringify(report));
  assert.deepEqual(round, report);
  assert.equal(report.info.cpuPerNodeRatio, undefined);
  assert.equal(report.info.cpuPerNodeRatioSizes, undefined);
  assert.ok(report.notes.some((note) => /cpuPerNodeRatio is omitted/.test(note)));
  assert.equal(report.info.node, undefined);
});

test("one size gives no ratio and says why", () => {
  const report = summarizeFanout([child(100)]);
  assert.equal(report.info.cpuPerNodeRatio, undefined);
  assert.ok(report.notes.some((note) => /needs at least two sizes/.test(note)));
  assert.throws(() => summarizeFanout([]), /no child results/);
});

test("the ratio uses the smallest and largest sizes given", () => {
  // 100 us/node at 4, 200 us/node at 8.
  const report = summarizeFanout([
    child(8, { cpuUserMicros: 1600, cpuSystemMicros: 0 }),
    child(4, { cpuUserMicros: 400, cpuSystemMicros: 0 }),
  ]);
  assert.equal(report.info.cpuPerNodeRatio, 2);
  assert.equal(report.info.cpuPerNodeRatioSizes, "8/4");
});

test("formatTable prints the label, one row per size and the ratio", () => {
  const report = summarizeFanout([child(100), child(512), child(1000)]);
  const text = formatTable(report);
  const lines = text.split("\n");
  assert.ok(lines[0].includes(LABEL));
  assert.match(lines[1], /^size \| model calls \| checkpoints/);
  assert.equal(lines[2], "100 | 100 | 4 | 102 | 307 | 10.0 | 100.00 | 50 | 10.0");
  assert.ok(lines[3].startsWith("512 | 512 | 4 | 514 | 1543 |"));
  assert.ok(lines[4].startsWith("1000 | 1000 | 4 | 1002 | 3007 |"));
  assert.equal(lines[5], "cpu per node ratio (1000/100): 1.00");
  assert.equal(lines.length, 6, "base notes are not repeated in the table");
});

test("formatTable shows added notes and a dash for a missing value", () => {
  const report = summarizeFanout([child(100)]);
  delete report.info.cpuMicrosPerNode_100;
  const text = formatTable(report);
  assert.ok(text.includes("needs at least two sizes"));
  assert.match(text, /\n100 \| 100 \| 4 \| 102 \| 307 \| 10\.0 \| - \|/);
});
