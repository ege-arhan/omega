// Pure helpers for bench/lightspeed/fanout-cpu.mjs: argument parsing, reading a child's JSON line, the
// CPU-per-node ratio and the measure() summary. No workspace package is imported here, so
// `node --test bench/lightspeed/*.test.mjs` runs these without a build.

export const NAME = "workflow-fanout";
export const LABEL = "deterministic fixture, not a live provider";
export const DEFAULT_SIZES = [100, 512, 1000];

/** Notes every summary starts with; formatTable prints only the ones added after them. */
export const BASE_NOTES = Object.freeze([
  LABEL,
  "Each size is one run of input -> N parallel agent nodes -> output (bench/fan-out-overhead buildWorkflow) in a fresh child process, on a zero-latency stub model.",
  "Counters are structure counts: model calls, steps and checkpoints on the run result, and trace events recorded into an unbounded InMemoryTraceSink passed as the runtime's trace with autoTracing false. traceEvents counts every event in the sink; runTraceEvents counts those under the workflow run's traceId.",
  "info values (CPU, peak RSS, wall time) are noisy and reported only. CPU is process.cpuUsage() user + system around runner.run and includes in-memory trace recording. Peak RSS is the child's resourceUsage().maxRSS and includes its start-up memory.",
]);

/** Fields every child line carries; integer counts are checked as such. */
const CHILD_COUNT_FIELDS = [
  "size",
  "modelCalls",
  "checkpoints",
  "steps",
  "traceEvents",
  "runTraceEvents",
];
const CHILD_NUMBER_FIELDS = ["cpuUserMicros", "cpuSystemMicros", "wallMs", "maxRssBytes"];

/** `--child <size>` for one measured run; otherwise `--json` and `--sizes 100,512`. */
export function parseCliArgs(argv) {
  if (argv[0] === "--child") {
    const size = Number(argv[1]);
    if (!Number.isInteger(size) || size < 1)
      throw new Error(`--child needs a positive integer size, got ${String(argv[1])}.`);
    return { child: true, size };
  }
  const options = { child: false, json: false, sizes: DEFAULT_SIZES };
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index];
    if (flag === "--json") {
      options.json = true;
    } else if (flag === "--sizes") {
      options.sizes = String(argv[index + 1])
        .split(",")
        .map(Number);
      index += 1;
    } else {
      throw new Error(`Unknown argument ${flag}. Usage: [--json] [--sizes 100,512,1000]`);
    }
  }
  assertSizes(options.sizes);
  return options;
}

/** Throws unless `sizes` is a non-empty list of distinct positive integers. */
export function assertSizes(sizes) {
  if (!Array.isArray(sizes) || sizes.length === 0)
    throw new Error("sizes must be a non-empty list.");
  if (!sizes.every((size) => Number.isInteger(size) && size > 0))
    throw new Error("sizes must be positive integers.");
  if (new Set(sizes).size !== sizes.length) throw new Error("sizes must not repeat.");
}

/**
 * Reads the child's result from its stdout: the last non-empty line, which must be one JSON object.
 * Throws when there is none or it does not parse.
 */
export function parseChildOutput(stdout) {
  const lines = String(stdout)
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  const last = lines.at(-1);
  if (last === undefined) throw new Error("the child printed nothing on stdout.");
  let value;
  try {
    value = JSON.parse(last);
  } catch {
    throw new Error("the child's last stdout line is not JSON.");
  }
  if (value === null || typeof value !== "object" || Array.isArray(value))
    throw new Error("the child's last stdout line is not a JSON object.");
  return value;
}

/**
 * Throws unless `result` is a succeeded run of `size` nodes with one model call per node and every
 * field the summary reads. Returns the result.
 */
export function validateChildResult(result, size) {
  if (result.status !== "succeeded")
    throw new Error(`size ${size}: run ended ${String(result.status)}.`);
  if (result.size !== size)
    throw new Error(`size ${size}: the child reported size ${String(result.size)}.`);
  for (const field of CHILD_COUNT_FIELDS) {
    if (!Number.isInteger(result[field]) || result[field] < 0)
      throw new Error(`size ${size}: ${field} is not a whole number (${String(result[field])}).`);
  }
  for (const field of CHILD_NUMBER_FIELDS) {
    if (typeof result[field] !== "number" || !Number.isFinite(result[field]) || result[field] < 0)
      throw new Error(`size ${size}: ${field} is not a finite number (${String(result[field])}).`);
  }
  if (result.modelCalls !== size)
    throw new Error(`size ${size}: ${result.modelCalls} model calls.`);
  return result;
}

/** Rounds to `digits` decimals. */
export function roundTo(value, digits = 2) {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

/** CPU microseconds (user + system) of one child run. */
export function cpuMicros(result) {
  return result.cpuUserMicros + result.cpuSystemMicros;
}

/** CPU microseconds per workflow node, or undefined when it cannot be computed. */
export function cpuPerNode(micros, size) {
  if (!Number.isFinite(micros) || micros < 0 || !Number.isInteger(size) || size < 1)
    return undefined;
  return micros / size;
}

/**
 * (CPU per node of the large run) / (CPU per node of the small run), rounded to `digits` decimals.
 * Undefined when either side is missing or the small side is zero, so no NaN or Infinity reaches JSON.
 */
export function cpuPerNodeRatio(small, large, digits = 2) {
  const smallPerNode = cpuPerNode(small?.micros, small?.size);
  const largePerNode = cpuPerNode(large?.micros, large?.size);
  if (smallPerNode === undefined || largePerNode === undefined || smallPerNode === 0)
    return undefined;
  const ratio = largePerNode / smallPerNode;
  return Number.isFinite(ratio) ? roundTo(ratio, digits) : undefined;
}

/**
 * The measure() result from validated child results, one per size. Counters hold only structure
 * counts (model calls, checkpoints, steps, trace events); CPU, RSS and wall time go to info.
 */
export function summarizeFanout(results, { node = "" } = {}) {
  if (!Array.isArray(results) || results.length === 0)
    throw new Error("no child results to summarise.");
  const sorted = [...results].sort((a, b) => a.size - b.size);
  const counters = {};
  const info = {};
  const notes = [...BASE_NOTES];
  if (node) info.node = node;
  for (const result of sorted) {
    const size = result.size;
    counters[`modelCalls_${size}`] = result.modelCalls;
    counters[`checkpoints_${size}`] = result.checkpoints;
    counters[`steps_${size}`] = result.steps;
    counters[`traceEvents_${size}`] = result.traceEvents;
    counters[`runTraceEvents_${size}`] = result.runTraceEvents;
    const micros = cpuMicros(result);
    info[`cpuMicros_${size}`] = micros;
    const perNode = cpuPerNode(micros, size);
    if (perNode !== undefined) info[`cpuMicrosPerNode_${size}`] = roundTo(perNode, 2);
    info[`maxRssBytes_${size}`] = result.maxRssBytes;
    info[`wallMs_${size}`] = roundTo(result.wallMs, 3);
  }
  if (sorted.length >= 2) {
    const small = sorted[0];
    const large = sorted.at(-1);
    const ratio = cpuPerNodeRatio(
      { micros: cpuMicros(small), size: small.size },
      { micros: cpuMicros(large), size: large.size },
    );
    if (ratio === undefined) {
      notes.push(
        `cpuPerNodeRatio is omitted: CPU per node at size ${small.size} was zero or not measurable.`,
      );
    } else {
      info.cpuPerNodeRatio = ratio;
      info.cpuPerNodeRatioSizes = `${large.size}/${small.size}`;
    }
  } else {
    notes.push("cpuPerNodeRatio is omitted: it needs at least two sizes.");
  }
  return { name: NAME, counters, info, notes };
}

/** A short human table of a measure() result, one row per size found in its counters. */
export function formatTable(report) {
  const sizes = Object.keys(report.counters)
    .filter((key) => key.startsWith("modelCalls_"))
    .map((key) => Number(key.slice("modelCalls_".length)))
    .sort((a, b) => a - b);
  const cell = (value, digits) =>
    typeof value === "number"
      ? digits === undefined
        ? String(value)
        : value.toFixed(digits)
      : "-";
  const lines = [
    `Workflow fan-out: ${LABEL}`,
    "size | model calls | checkpoints | steps | trace events | cpu ms | cpu us/node | max RSS MB (child) | wall ms",
  ];
  for (const size of sizes) {
    const { counters, info } = report;
    const cpuMs =
      typeof info[`cpuMicros_${size}`] === "number" ? info[`cpuMicros_${size}`] / 1000 : undefined;
    const rssMb =
      typeof info[`maxRssBytes_${size}`] === "number"
        ? info[`maxRssBytes_${size}`] / 1048576
        : undefined;
    lines.push(
      [
        size,
        cell(counters[`modelCalls_${size}`]),
        cell(counters[`checkpoints_${size}`]),
        cell(counters[`steps_${size}`]),
        cell(counters[`traceEvents_${size}`]),
        cell(cpuMs, 1),
        cell(info[`cpuMicrosPerNode_${size}`], 2),
        cell(rssMb, 0),
        cell(info[`wallMs_${size}`], 1),
      ].join(" | "),
    );
  }
  if (typeof report.info.cpuPerNodeRatio === "number") {
    lines.push(
      `cpu per node ratio (${report.info.cpuPerNodeRatioSizes}): ${report.info.cpuPerNodeRatio.toFixed(2)}`,
    );
  }
  for (const note of report.notes.slice(BASE_NOTES.length)) lines.push(note);
  return lines.join("\n");
}
