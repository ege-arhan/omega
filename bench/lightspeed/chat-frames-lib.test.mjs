// Pure tests for the chat-frame result contract. Run: node --test bench/lightspeed/*.test.mjs
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  DEFAULT_DELTAS,
  LABEL,
  NAME,
  assertDeltas,
  formatTable,
  parseCliArgs,
  roundTo,
  summarizeFrames,
} from "./chat-frames-lib.mjs";

function sample(overrides = {}) {
  return {
    deltas: 2_000,
    stdoutWrites: 2_001,
    stdoutBytes: 80_040,
    reactCommits: 2_001,
    wallMs: 12.3456,
    rssBytes: 50 * 1024 * 1024,
    ...overrides,
  };
}

test("the chat-frame probe defaults to 2,000 streamed deltas", () => {
  assert.equal(DEFAULT_DELTAS, 2_000);
  assert.deepEqual(parseCliArgs([]), { child: false, json: false, deltas: 2_000 });
  assert.deepEqual(parseCliArgs(["--json", "--deltas", "12", "--child"]), {
    child: true,
    json: true,
    deltas: 12,
  });
  assert.throws(() => parseCliArgs(["--deltas", "0"]), /positive integer/);
  assert.throws(() => parseCliArgs(["--deltas", "nope"]), /positive integer/);
  assert.throws(() => parseCliArgs(["--unknown"]), /Unknown argument/);
  assert.doesNotThrow(() => assertDeltas(1));
});

test("summarizeFrames keeps deterministic frame counters separate from noisy info", () => {
  const report = summarizeFrames(sample());
  assert.equal(report.name, NAME);
  assert.deepEqual(report.counters, {
    deltas: 2_000,
    frames: 2_001,
    stdoutBytes: 80_040,
    stdoutWrites: 2_001,
    reactCommits: 2_001,
  });
  assert.equal(report.info.label, LABEL);
  assert.equal(report.info.bytesPerFrame, 40);
  assert.equal(report.info.writesPerFrame, 1);
  assert.equal(report.info.commitsPerDelta, 1.001);
  assert.equal(report.info.wallMs, 12.346);
  assert.equal(report.info.rssBytes, 50 * 1024 * 1024);
  assert.ok(report.notes.some((note) => note.includes("fake TTY stdout")));
});

test("summarizeFrames rejects an empty terminal observation", () => {
  assert.throws(() => summarizeFrames(sample({ stdoutWrites: 0 })), /stdoutWrites/);
  assert.throws(() => summarizeFrames(sample({ stdoutBytes: -1 })), /stdoutBytes/);
  assert.throws(() => summarizeFrames(sample({ reactCommits: 0 })), /reactCommits/);
  assert.throws(() => summarizeFrames(sample({ wallMs: Number.NaN })), /wallMs/);
});

test("rounding keeps the table finite and formatTable exposes the observed counters", () => {
  assert.equal(roundTo(1.23456), 1.235);
  const text = formatTable(summarizeFrames(sample()));
  assert.match(text, /^Chat frames: /);
  assert.match(text, /2,000|2000/);
  assert.ok(text.includes("80,040") || text.includes("80040"));
  assert.ok(text.includes("note: A frame is one write() call"));
});
