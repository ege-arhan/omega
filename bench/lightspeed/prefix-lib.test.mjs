// Small tests for the prompt-prefix helpers. Run: node --test "bench/lightspeed/*.test.mjs"
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  commonPrefixBytes,
  comparePairs,
  counterKey,
  flattenTurnCalls,
  prefixRatio,
  CONTENT_FIELDS,
  scenarioCounters,
  scenarioKey,
  splitScenarioValues,
  summarizePairs,
  systemFieldOf,
  systemTextOf,
  unmeasuredScenarios,
  utf8Length,
} from "./prefix-lib.mjs";

test("commonPrefixBytes counts the shared leading bytes", () => {
  assert.equal(commonPrefixBytes("abcdef", "abcxyz"), 3);
  assert.equal(commonPrefixBytes("abc", "abc"), 3);
  assert.equal(commonPrefixBytes("abc", "abcdef"), 3);
  assert.equal(commonPrefixBytes("", "abc"), 0);
  assert.equal(commonPrefixBytes("xbc", "abc"), 0);
});

test("commonPrefixBytes and utf8Length count UTF-8 bytes, not UTF-16 units", () => {
  // U+00E9 is 2 bytes and U+20AC is 3 bytes in UTF-8.
  assert.equal(utf8Length("\u00e9"), 2);
  assert.equal(utf8Length("a\u20ac"), 4);
  assert.equal(commonPrefixBytes("caf\u00e9!", "caf\u00e9?"), 5);
  // U+00E9 (C3 A9) and U+00E8 (C3 A8) share their first byte.
  assert.equal(commonPrefixBytes("\u00e9", "\u00e8"), 1);
});

test("prefixRatio has 3 decimals and is 0 for an empty later body", () => {
  assert.equal(prefixRatio(1, 3), 0.333);
  assert.equal(prefixRatio(2, 3), 0.667);
  assert.equal(prefixRatio(5, 5), 1);
  assert.equal(prefixRatio(0, 0), 0);
});

test("systemFieldOf reads Anthropic system and OpenAI instructions or the first system/developer item", () => {
  const anthropic = {
    model: "m",
    messages: [],
    system: [{ type: "text", text: "Be brief.", cache_control: { type: "ephemeral" } }],
  };
  assert.deepEqual(systemFieldOf("anthropic", anthropic), anthropic.system);
  assert.equal(systemFieldOf("anthropic", { model: "m", messages: [] }), undefined);
  assert.equal(
    systemFieldOf("openai", { model: "m", instructions: "Be brief.", input: [] }),
    "Be brief.",
  );
  const developer = { role: "developer", content: "Be brief." };
  assert.deepEqual(
    systemFieldOf("openai", { model: "m", input: [{ role: "user", content: "hi" }, developer] }),
    developer,
  );
  assert.equal(
    systemFieldOf("openai", { model: "m", input: [{ role: "user", content: "hi" }] }),
    undefined,
  );
  assert.throws(() => systemFieldOf("other", {}), TypeError);
});

test("systemTextOf drops cache markers so only the text is compared", () => {
  const marked = {
    system: [{ type: "text", text: "Be brief.", cache_control: { type: "ephemeral", ttl: "1h" } }],
  };
  const plain = { system: [{ type: "text", text: "Be brief." }] };
  assert.equal(systemTextOf("anthropic", marked), "Be brief.");
  assert.equal(systemTextOf("anthropic", plain), "Be brief.");
  assert.equal(systemTextOf("openai", { instructions: "Be brief.", input: [] }), "Be brief.");
  assert.equal(
    systemTextOf("openai", {
      input: [{ role: "system", content: [{ type: "input_text", text: "Be brief." }] }],
    }),
    "Be brief.",
  );
});

test("comparePairs compares each body with the one before it", () => {
  const first = JSON.stringify({
    model: "m",
    messages: [{ role: "user", content: "hi" }],
    system: [{ type: "text", text: "S" }],
  });
  const second = JSON.stringify({
    model: "m",
    messages: [
      { role: "user", content: "hi" },
      { role: "assistant", content: "ok" },
      { role: "user", content: "next" },
    ],
    system: [{ type: "text", text: "S", cache_control: { type: "ephemeral" } }],
  });
  const third = JSON.stringify({
    model: "m",
    messages: [
      { role: "user", content: "hi" },
      { role: "assistant", content: "ok" },
      { role: "user", content: "next" },
    ],
    system: [{ type: "text", text: "S2", cache_control: { type: "ephemeral" } }],
  });
  const pairs = comparePairs("anthropic", [first, second, third]);
  assert.equal(pairs.length, 2);
  assert.equal(pairs[0].pair, 1);
  assert.equal(pairs[0].commonPrefixBytes, commonPrefixBytes(first, second));
  assert.equal(pairs[0].laterBytes, utf8Length(second));
  assert.equal(pairs[0].prefixRatio, prefixRatio(pairs[0].commonPrefixBytes, pairs[0].laterBytes));
  assert.equal(pairs[0].systemIdentical, 0, "a cache marker changes the system field");
  assert.equal(pairs[0].systemTextIdentical, 1, "but not its text");
  assert.equal(pairs[1].systemIdentical, 0);
  assert.equal(pairs[1].systemTextIdentical, 0);
  assert.equal(pairs[1].parsed, 1);
});

test("comparePairs marks a body that is not JSON as unparsed", () => {
  const pairs = comparePairs("openai", ['{"instructions":"a"}', "not json"]);
  assert.equal(pairs[0].parsed, 0);
  assert.equal(pairs[0].systemIdentical, 0);
  assert.equal(pairs[0].commonPrefixBytes, 0);
});

test("comparePairs gives no pair for fewer than two bodies", () => {
  assert.deepEqual(comparePairs("anthropic", []), []);
  assert.deepEqual(comparePairs("anthropic", ["{}"]), []);
});

test("summarizePairs gives min, mean and counts, and zeros without NaN for no pair", () => {
  const summary = summarizePairs([
    {
      pair: 1,
      commonPrefixBytes: 10,
      laterBytes: 20,
      prefixRatio: 0.5,
      parsed: 1,
      systemIdentical: 1,
      systemTextIdentical: 1,
    },
    {
      pair: 2,
      commonPrefixBytes: 30,
      laterBytes: 40,
      prefixRatio: 0.75,
      parsed: 1,
      systemIdentical: 0,
      systemTextIdentical: 1,
    },
    {
      pair: 3,
      commonPrefixBytes: 1,
      laterBytes: 3,
      prefixRatio: 0.333,
      parsed: 0,
      systemIdentical: 0,
      systemTextIdentical: 0,
    },
  ]);
  assert.deepEqual(summary, {
    pairs: 3,
    minPrefixRatio: 0.333,
    meanPrefixRatio: 0.528,
    minCommonPrefixBytes: 1,
    systemIdentical: 1,
    systemTextIdentical: 2,
    unparsedPairs: 1,
  });
  const empty = summarizePairs([]);
  assert.equal(empty.pairs, 0);
  for (const value of Object.values(empty)) assert.ok(Number.isFinite(value));
});

test("counter keys flatten per scenario and per turn", () => {
  assert.equal(scenarioKey("anthropic", false), "anthropicMemoryOff");
  assert.equal(scenarioKey("openai", true), "openaiMemoryOn");
  assert.equal(
    counterKey("anthropicMemoryOff", "turn1ModelCalls"),
    "anthropicMemoryOffTurn1ModelCalls",
  );
  assert.deepEqual(flattenTurnCalls([1, 2, 1]), {
    turn1ModelCalls: 1,
    turn2ModelCalls: 2,
    turn3ModelCalls: 1,
  });
  const counters = scenarioCounters("openaiMemoryOn", {
    perTurn: [1, 2],
    otherRequests: 0,
    summary: summarizePairs(
      comparePairs("openai", [
        '{"instructions":"a","input":[]}',
        '{"instructions":"a","input":[1]}',
        '{"instructions":"a","input":[1,2]}',
      ]),
    ),
  });
  assert.equal(counters.openaiMemoryOnMeasured, 1);
  assert.equal(counters.openaiMemoryOnRequests, 3);
  assert.equal(counters.openaiMemoryOnTurn1ModelCalls, 1);
  assert.equal(counters.openaiMemoryOnTurn2ModelCalls, 2);
  assert.equal(counters.openaiMemoryOnPairs, 2);
  assert.equal(counters.openaiMemoryOnSystemIdentical, 2);
  for (const value of Object.values(counters)) assert.equal(typeof value, "number");
});

test("splitScenarioValues keeps every value a counter when stable, and moves content values to info when not", () => {
  const result = {
    perTurn: [1, 1, 1],
    otherRequests: 0,
    summary: summarizePairs(
      comparePairs("openai", [
        '{"instructions":"a","input":[]}',
        '{"instructions":"a","input":[1]}',
        '{"instructions":"b","input":[1,2]}',
      ]),
    ),
  };
  const all = scenarioCounters("openaiMemoryOn", result);
  const stable = splitScenarioValues("openaiMemoryOn", result, { stable: true });
  assert.deepEqual(stable.counters, all);
  assert.deepEqual(stable.info, {});
  const moving = splitScenarioValues("openaiMemoryOn", result, { stable: false });
  assert.deepEqual(Object.keys(moving.counters).sort(), [
    "openaiMemoryOnMeasured",
    "openaiMemoryOnOtherRequests",
    "openaiMemoryOnPairs",
    "openaiMemoryOnRequests",
    "openaiMemoryOnTurn1ModelCalls",
    "openaiMemoryOnTurn2ModelCalls",
    "openaiMemoryOnTurn3ModelCalls",
    "openaiMemoryOnUnparsedPairs",
  ]);
  assert.deepEqual(
    Object.keys(moving.info).sort(),
    CONTENT_FIELDS.map((name) => counterKey("openaiMemoryOn", name)).sort(),
  );
  for (const [key, value] of Object.entries(moving.info)) assert.equal(value, all[key]);
  assert.equal(moving.info.openaiMemoryOnSystemIdentical, 1);
  assert.equal(
    Object.keys(moving.counters).length + Object.keys(moving.info).length,
    Object.keys(all).length,
  );
});

test("unmeasuredScenarios lists each scenario whose Measured counter is not 1", () => {
  assert.deepEqual(
    unmeasuredScenarios({
      turns: 6,
      anthropicMemoryOffMeasured: 1,
      anthropicMemoryOffPairs: 5,
      openaiMemoryOnMeasured: 1,
    }),
    [],
  );
  assert.deepEqual(
    unmeasuredScenarios({
      turns: 6,
      anthropicMemoryOffMeasured: 0,
      anthropicMemoryOnMeasured: 1,
      openaiMemoryOffMeasured: 1,
      openaiMemoryOnMeasured: 0,
    }),
    ["anthropicMemoryOff", "openaiMemoryOn"],
  );
  assert.deepEqual(unmeasuredScenarios({ Measured: 0 }), [], "a bare suffix names no scenario");
  assert.deepEqual(unmeasuredScenarios({}), []);
  assert.deepEqual(unmeasuredScenarios(undefined), []);
});
