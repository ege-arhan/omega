#!/usr/bin/env node
// Internal measurement tool: compares two run-all.mjs documents (the merge base and HEAD) and prints
// one GitHub-flavoured markdown report. Counters are meant to be deterministic; each changed one is marked;
// info values are noisy and shown in a separate table. The report is informational: a changed value
// never fails the job, and no speed claim is made from it.
//
//   node bench/lightspeed/compare.mjs --base base.json --head head.json [--out compare.md]
//
// Exit 0 when the report was written (to stdout, and to --out when given); 2 when an input cannot be
// read or is not a run-all.mjs document.
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const MISSING = "n/a";
const USAGE = "Usage: --base base.json --head head.json [--out compare.md]";

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function recordOf(value) {
  return isRecord(value) ? value : {};
}

function listOf(value) {
  return Array.isArray(value) ? value : [];
}

/** A run's measurements by name; an entry without a string name is skipped. */
function resultsByName(run) {
  const byName = new Map();
  for (const result of listOf(run?.results)) {
    if (isRecord(result) && typeof result.name === "string") byName.set(result.name, result);
  }
  return byName;
}

/** The keys of `head` in their order, then the keys only `base` has. */
function unionKeys(base, head) {
  const keys = Object.keys(head);
  for (const key of Object.keys(base)) {
    if (!Object.hasOwn(head, key)) keys.push(key);
  }
  return keys;
}

/** head - base when both are finite numbers, otherwise null. Pure. */
export function deltaOf(base, head) {
  if (!Number.isFinite(base) || !Number.isFinite(head)) return null;
  return head - base;
}

/** One row per key of either side; a key one side lacks has the value undefined there. */
function compareValues(base, head) {
  return unionKeys(base, head).map((key) => {
    const before = Object.hasOwn(base, key) ? base[key] : undefined;
    const after = Object.hasOwn(head, key) ? head[key] : undefined;
    return {
      key,
      base: before,
      head: after,
      delta: deltaOf(before, after),
      changed: before !== after,
    };
  });
}

function presenceOf(base, head) {
  if (base && head) return "both";
  return head ? "head only" : "base only";
}

/**
 * HEAD's notes, then each base note HEAD does not have, prefixed "base: ". A script that fails softly on
 * the merge base only explains itself in a note, and HEAD always has notes of its own.
 */
function notesOf(old, now) {
  const head = listOf(now?.notes).map(String);
  const base = listOf(old?.notes).map(String);
  const baseOnly = base.filter((note) => !head.includes(note)).map((note) => `base: ${note}`);
  return [...head, ...baseOnly];
}

function describeRun(run) {
  return {
    commit: typeof run?.commit === "string" ? run.commit : "unknown",
    node: typeof run?.node === "string" ? run.node : "unknown",
    platform: typeof run?.platform === "string" ? run.platform : "unknown",
  };
}

/**
 * Pure. Pairs each measurement of `head` with the one of the same name in `base`, HEAD's order first,
 * then the measurements only the base has. Either document may be missing a measurement, a counter or
 * an info value (or be null); that side then reads as undefined and the row counts as changed.
 */
export function compareRuns(base, head) {
  const before = resultsByName(base);
  const after = resultsByName(head);
  const names = [...after.keys()];
  for (const name of before.keys()) {
    if (!after.has(name)) names.push(name);
  }
  const measurements = names.map((name) => {
    const old = before.get(name);
    const now = after.get(name);
    const counters = compareValues(recordOf(old?.counters), recordOf(now?.counters));
    const info = compareValues(recordOf(old?.info), recordOf(now?.info));
    return {
      name,
      presence: presenceOf(old, now),
      counters,
      info,
      notes: notesOf(old, now),
      changedCounters: counters.filter((row) => row.changed).length,
    };
  });
  let changedCounters = 0;
  for (const measurement of measurements) changedCounters += measurement.changedCounters;
  return {
    runs: { base: describeRun(base), head: describeRun(head) },
    measurements,
    changedCounters,
    failures: { base: listOf(base?.failures), head: listOf(head?.failures) },
  };
}

// A code span opened and closed by one backtick each (the capture keeps it in split()'s output). GFM
// decodes no entity inside a code span and shows its text as is, so < and > are left alone there.
// Longer backtick runs are not treated as spans; their text is escaped like the rest.
const CODE_SPAN = /((?<!`)`[^`]+`(?!`))/;

function escapeMarkdown(text, inTable) {
  const parts = String(text).replace(/\r?\n/g, " ").split(CODE_SPAN);
  return parts
    .map((part, index) => {
      // A | ends a table cell even inside a code span; \| keeps it, and GFM shows it as | there.
      const piped = inTable ? part.replace(/\|/g, "\\|") : part;
      if (index % 2 === 1) return piped;
      return piped.replace(/</g, "&lt;").replace(/>/g, "&gt;");
    })
    .join("");
}

/** Text safe in a markdown table cell: one line, no column break, no HTML outside code spans. Pure. */
export function escapeCell(text) {
  return escapeMarkdown(text, true);
}

/** Text safe on a heading or list line: one line, no HTML outside code spans. Pure. */
export function escapeLine(text) {
  return escapeMarkdown(text, false);
}

/** A value for a table cell: numbers to at most 3 decimals, missing as n/a. Pure. */
export function formatValue(value) {
  if (value === undefined || value === null) return MISSING;
  if (typeof value === "number") {
    if (Number.isInteger(value)) return String(value);
    return String(Math.round(value * 1000) / 1000);
  }
  return escapeCell(value);
}

/** A delta with its sign, or empty when there is none to show. Pure. */
export function formatDelta(delta) {
  if (delta === null || delta === undefined) return "";
  const text = formatValue(delta);
  return delta > 0 ? `+${text}` : text;
}

function shortCommit(commit) {
  return /^[0-9a-f]{40}$/.test(commit) ? commit.slice(0, 12) : commit;
}

function runLine(label, run) {
  const commit = shortCommit(run.commit).replace(/`/g, "");
  return `${label}: \`${commit}\` (Node ${escapeLine(run.node)}, ${escapeLine(run.platform)})`;
}

function counterTable(rows) {
  const out = [];
  out.push("| counter | base | head | delta | changed |");
  out.push("| --- | ---: | ---: | ---: | --- |");
  for (const row of rows) {
    const cells = [
      escapeCell(row.key),
      formatValue(row.base),
      formatValue(row.head),
      formatDelta(row.delta),
      row.changed ? "**changed**" : "",
    ];
    out.push(`| ${cells.join(" | ")} |`);
  }
  return out;
}

function infoTable(rows) {
  const out = [];
  out.push("| value | base | head | delta |");
  out.push("| --- | ---: | ---: | ---: |");
  for (const row of rows) {
    const cells = [
      escapeCell(row.key),
      formatValue(row.base),
      formatValue(row.head),
      formatDelta(row.delta),
    ];
    out.push(`| ${cells.join(" | ")} |`);
  }
  return out;
}

function presenceLine(presence) {
  if (presence === "head only") return "_New in HEAD: the merge base has no result for it._";
  if (presence === "base only") return "_Only the merge base has a result for it._";
  return null;
}

function failureRows(label, failures) {
  return failures.map((failure) => {
    const script = escapeCell(failure?.script ?? "unknown");
    const reason = escapeCell(failure?.reason ?? "unknown");
    return `| ${label} | ${script} | ${reason} |`;
  });
}

/** The markdown report of a compareRuns() result. Pure. */
export function renderMarkdown(comparison) {
  const lines = ["## Lightspeed measurements", ""];
  lines.push(`${runLine("Base", comparison.runs.base)}  `);
  lines.push(runLine("HEAD", comparison.runs.head));
  lines.push("");
  lines.push(`Counters changed: ${comparison.changedCounters}.`);
  lines.push("Counters are counts, sizes and 0/1 flags meant to be deterministic.");
  lines.push("A changed counter is marked; info values are noisy and never gated.");
  lines.push("This report is informational and makes no speed claim.");
  if (comparison.measurements.length === 0) {
    lines.push("", "Neither run produced a measurement.");
  }
  for (const measurement of comparison.measurements) {
    lines.push("", `### ${escapeLine(measurement.name)}`, "");
    const presence = presenceLine(measurement.presence);
    if (presence) lines.push(presence, "");
    if (measurement.counters.length > 0) {
      lines.push(...counterTable(measurement.counters));
    } else {
      lines.push("No counters.");
    }
    if (measurement.info.length > 0) {
      lines.push("", "#### Informational (noisy)", "", ...infoTable(measurement.info));
    }
    if (measurement.notes.length > 0) {
      lines.push("", ...measurement.notes.map((note) => `- ${escapeLine(note)}`));
    }
  }
  const failed = [
    ...failureRows("base", comparison.failures.base),
    ...failureRows("head", comparison.failures.head),
  ];
  if (failed.length > 0) {
    lines.push("", "### Scripts without a result", "");
    lines.push("| run | script | reason |", "| --- | --- | --- |", ...failed);
  }
  return `${lines.join("\n")}\n`;
}

/** Problems with a run-all.mjs document's shape; empty when compareRuns can read it. Pure. */
export function checkRunDocument(run) {
  if (!isRecord(run)) return ["the document is not a JSON object"];
  const problems = [];
  if (!Array.isArray(run.results)) problems.push("results is not a list");
  if (run.failures !== undefined && !Array.isArray(run.failures)) {
    problems.push("failures is not a list");
  }
  return problems;
}

/** One run-all.mjs document from disk; throws, naming the file, when it cannot be used. */
export function readRun(file) {
  const run = JSON.parse(readFileSync(file, "utf8"));
  const problems = checkRunDocument(run);
  if (problems.length > 0) throw new Error(`${file}: ${problems.join("; ")}`);
  return run;
}

function parseArgs(argv) {
  const options = { base: undefined, head: undefined, out: undefined };
  for (let index = 0; index < argv.length; index += 2) {
    const flag = argv[index];
    const value = argv[index + 1];
    if (value === undefined) throw new Error(`${flag} needs a value. ${USAGE}`);
    if (flag === "--base") {
      options.base = value;
    } else if (flag === "--head") {
      options.head = value;
    } else if (flag === "--out") {
      options.out = value;
    } else {
      throw new Error(`Unknown argument ${flag}. ${USAGE}`);
    }
  }
  if (!options.base || !options.head) {
    throw new Error(`--base and --head are required. ${USAGE}`);
  }
  return options;
}

function messageOf(error) {
  return error instanceof Error ? error.message : String(error);
}

function main() {
  let options;
  let base;
  let head;
  try {
    options = parseArgs(process.argv.slice(2));
    base = readRun(resolve(options.base));
    head = readRun(resolve(options.head));
  } catch (error) {
    process.stderr.write(`lightspeed compare: ${messageOf(error)}\n`);
    process.exit(2);
  }
  const markdown = renderMarkdown(compareRuns(base, head));
  if (options.out) writeFileSync(resolve(options.out), markdown);
  process.stdout.write(markdown);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
