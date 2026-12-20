// Pure helpers for the prompt-prefix stability counters (bench/lightspeed/prompt-prefix.mjs).
// No workspace imports: `node --test bench/lightspeed/*.test.mjs` runs these without a build.
import { Buffer } from "node:buffer";

/** The UTF-8 byte length of `text`. */
export function utf8Length(text) {
  return Buffer.byteLength(String(text), "utf8");
}

/** The length in UTF-8 bytes of the longest common prefix of two strings, compared byte by byte. */
export function commonPrefixBytes(a, b) {
  const left = Buffer.from(String(a), "utf8");
  const right = Buffer.from(String(b), "utf8");
  const limit = Math.min(left.length, right.length);
  let index = 0;
  while (index < limit && left[index] === right[index]) index += 1;
  return index;
}

/** `value` rounded to 3 decimals; 0 for anything that is not a finite number. */
export function round3(value) {
  return Number.isFinite(value) ? Math.round(value * 1000) / 1000 : 0;
}

/** commonBytes / laterBytes to 3 decimals; 0 when the later body is empty. */
export function prefixRatio(commonBytes, laterBytes) {
  return laterBytes > 0 ? round3(commonBytes / laterBytes) : 0;
}

const isRecord = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const own = (value, key) => (isRecord(value) && Object.hasOwn(value, key) ? value[key] : undefined);

/**
 * The provider-specific system field of a parsed request body, or undefined when the body has none.
 * - "anthropic": the top-level `system` field (a string or an array of blocks, cache markers included).
 * - "openai": the top-level `instructions` string when present, else the first `input` item whose role is
 *   `system` or `developer`.
 */
export function systemFieldOf(provider, body) {
  if (!isRecord(body)) return undefined;
  if (provider === "anthropic") return own(body, "system");
  if (provider === "openai") {
    const instructions = own(body, "instructions");
    if (typeof instructions === "string") return instructions;
    const input = own(body, "input");
    if (!Array.isArray(input)) return undefined;
    return input.find(
      (item) => own(item, "role") === "system" || own(item, "role") === "developer",
    );
  }
  throw new TypeError(`Unknown provider ${JSON.stringify(provider)}: use "anthropic" or "openai".`);
}

/** The text of content given as a string, or as an array of parts with a string `text`; markers and other fields are dropped. */
function contentText(content) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return undefined;
  return content
    .filter((part) => typeof own(part, "text") === "string")
    .map((part) => own(part, "text"))
    .join("\n");
}

/**
 * The text of the system field only (no `cache_control` or other block fields), or undefined when the body has none.
 * It tells a change of system text apart from a change of cache markers.
 */
export function systemTextOf(provider, body) {
  const field = systemFieldOf(provider, body);
  if (field === undefined) return undefined;
  if (typeof field === "string" || Array.isArray(field)) return contentText(field);
  return contentText(own(field, "content"));
}

/** The JSON of a parsed body string, or undefined when it does not parse. */
export function parseBody(text) {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** 1 when two values serialize to the same JSON (both absent counts as the same), else 0. */
export function sameJson(a, b) {
  return JSON.stringify(a ?? null) === JSON.stringify(b ?? null) ? 1 : 0;
}

/**
 * One entry per consecutive pair of request bodies (strings, in send order): the common prefix in bytes, the later
 * body's length in bytes, their ratio to 3 decimals, and whether the system field (systemIdentical) and its text alone
 * (systemTextIdentical) are the same in both. `parsed` is 0 when either body is not JSON; its system checks are then 0.
 */
export function comparePairs(provider, bodies) {
  const pairs = [];
  for (let index = 1; index < bodies.length; index += 1) {
    const earlier = String(bodies[index - 1]);
    const later = String(bodies[index]);
    const common = commonPrefixBytes(earlier, later);
    const laterBytes = utf8Length(later);
    const before = parseBody(earlier);
    const after = parseBody(later);
    const parsed = before !== undefined && after !== undefined;
    pairs.push({
      pair: index,
      commonPrefixBytes: common,
      laterBytes,
      prefixRatio: prefixRatio(common, laterBytes),
      parsed: parsed ? 1 : 0,
      systemIdentical: parsed
        ? sameJson(systemFieldOf(provider, before), systemFieldOf(provider, after))
        : 0,
      systemTextIdentical: parsed
        ? sameJson(systemTextOf(provider, before), systemTextOf(provider, after))
        : 0,
    });
  }
  return pairs;
}

/** Minimum and mean prefixRatio (3 decimals) and the system counts over the pairs; all 0 when there is no pair. */
export function summarizePairs(pairs) {
  if (pairs.length === 0) {
    return {
      pairs: 0,
      minPrefixRatio: 0,
      meanPrefixRatio: 0,
      minCommonPrefixBytes: 0,
      systemIdentical: 0,
      systemTextIdentical: 0,
      unparsedPairs: 0,
    };
  }
  const ratios = pairs.map((pair) => pair.prefixRatio);
  return {
    pairs: pairs.length,
    minPrefixRatio: round3(Math.min(...ratios)),
    meanPrefixRatio: round3(ratios.reduce((sum, value) => sum + value, 0) / ratios.length),
    minCommonPrefixBytes: Math.min(...pairs.map((pair) => pair.commonPrefixBytes)),
    systemIdentical: pairs.reduce((sum, pair) => sum + pair.systemIdentical, 0),
    systemTextIdentical: pairs.reduce((sum, pair) => sum + pair.systemTextIdentical, 0),
    unparsedPairs: pairs.filter((pair) => pair.parsed === 0).length,
  };
}

/** A counter key: `scenario` followed by `name` with its first letter upper-cased (`anthropicMemoryOff` + `turn1ModelCalls`). */
export function counterKey(scenario, name) {
  return `${scenario}${name.charAt(0).toUpperCase()}${name.slice(1)}`;
}

/** The scenario key for a provider and memory mode: `anthropicMemoryOff`, `openaiMemoryOn`. */
export function scenarioKey(provider, memory) {
  return `${provider}${memory ? "MemoryOn" : "MemoryOff"}`;
}

/** Model calls per user turn as flat counters: `[1, 2]` gives `{ turn1ModelCalls: 1, turn2ModelCalls: 2 }`. */
export function flattenTurnCalls(perTurn) {
  return Object.fromEntries(perTurn.map((calls, index) => [`turn${index + 1}ModelCalls`, calls]));
}

/** The counters of one measured scenario, keyed by `counterKey(scenario, ...)`. */
export function scenarioCounters(scenario, { perTurn, summary, otherRequests = 0 }) {
  const fields = {
    measured: 1,
    requests: perTurn.reduce((sum, calls) => sum + calls, 0),
    otherRequests,
    ...flattenTurnCalls(perTurn),
    pairs: summary.pairs,
    minPrefixRatio: summary.minPrefixRatio,
    meanPrefixRatio: summary.meanPrefixRatio,
    minCommonPrefixBytes: summary.minCommonPrefixBytes,
    systemIdentical: summary.systemIdentical,
    systemTextIdentical: summary.systemTextIdentical,
    unparsedPairs: summary.unparsedPairs,
  };
  return Object.fromEntries(
    Object.entries(fields).map(([name, value]) => [counterKey(scenario, name), value]),
  );
}

/** The content-dependent values of a scenario: prefix ratios, prefix bytes and the system checks. */
export const CONTENT_FIELDS = [
  "minPrefixRatio",
  "meanPrefixRatio",
  "minCommonPrefixBytes",
  "systemIdentical",
  "systemTextIdentical",
];

/**
 * The values of one measured scenario split into `{ counters, info }`. With `stable` true every value is a counter.
 * With `stable` false only the structural values (measured, requests, otherRequests, turn model calls, pairs,
 * unparsedPairs) are counters, and the CONTENT_FIELDS go to `info` under the same keys, so a comparison does not gate on them.
 */
export function splitScenarioValues(scenario, result, { stable }) {
  const all = scenarioCounters(scenario, result);
  if (stable) return { counters: all, info: {} };
  const contentKeys = new Set(CONTENT_FIELDS.map((name) => counterKey(scenario, name)));
  const counters = {};
  const info = {};
  for (const [key, value] of Object.entries(all)) {
    if (contentKeys.has(key)) info[key] = value;
    else counters[key] = value;
  }
  return { counters, info };
}

/** The scenario keys whose `<scenario>Measured` counter is present and not 1, in counter order. */
export function unmeasuredScenarios(counters) {
  const suffix = "Measured";
  return Object.entries(counters ?? {})
    .filter(([key, value]) => key.endsWith(suffix) && key.length > suffix.length && value !== 1)
    .map(([key]) => key.slice(0, -suffix.length));
}
