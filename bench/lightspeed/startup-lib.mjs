// Pure helpers for bench/lightspeed/startup-syscalls.mjs: read `strace -c` summary tables, fold them into
// startup counters, and build the child's environment from scratch.
// Nothing here imports @omega/* or starts a process, so startup-lib.test.mjs runs without a build.
import { join } from "node:path";

/** Syscall names summed into each family counter. A name missing from a summary counts as 0. */
export const SYSCALL_FAMILIES = Object.freeze({
  open: Object.freeze(["open", "openat", "openat2"]),
  stat: Object.freeze([
    "stat",
    "lstat",
    "fstat",
    "newfstatat",
    "statx",
    "stat64",
    "lstat64",
    "fstat64",
    "fstatat64",
    "oldstat",
    "oldlstat",
    "oldfstat",
  ]),
  readlink: Object.freeze(["readlink", "readlinkat"]),
  access: Object.freeze(["access", "faccessat", "faccessat2"]),
  clone: Object.freeze(["clone", "clone3", "fork", "vfork"]),
  exec: Object.freeze(["execve", "execveat"]),
});

/** Every key buildMinimalEnv returns. Nothing else from the parent environment reaches the child. */
export const CHILD_ENV_KEYS = Object.freeze([
  "PATH",
  "HOME",
  "TMPDIR",
  "LANG",
  "CI",
  "XDG_CONFIG_HOME",
  "XDG_CACHE_HOME",
  "XDG_DATA_HOME",
  "XDG_STATE_HOME",
  "NO_COLOR",
  "OMEGA_TELEMETRY",
  "DO_NOT_TRACK",
  "OMEGA_OFFLINE",
  "OMEGA_NO_UPDATE_CHECK",
  "OMEGA_NO_AUTO_UPDATE",
  "OMEGA_MODELS_DEV_REFRESH",
  "OMEGA_TRAJECTDB_AUTODETECT",
]);

/**
 * The child's whole environment. Only PATH comes from the parent; HOME, TMPDIR and the XDG dirs point into the run's
 * scratch folder. The opt-outs turn off telemetry (OMEGA_TELEMETRY=0, DO_NOT_TRACK=1, CI=1), the update check and
 * auto-update (OMEGA_NO_UPDATE_CHECK=1, OMEGA_NO_AUTO_UPDATE=1), the model-list refresh (OMEGA_OFFLINE=1,
 * OMEGA_MODELS_DEV_REFRESH=0) and the TrajectDB probe (OMEGA_TRAJECTDB_AUTODETECT=0). NODE_OPTIONS and
 * OMEGA_ALLOW_INTRINSIC_MUTATION are never set: either one moves the bin off its fast path.
 */
export function buildMinimalEnv({ path, home, tmp }) {
  return {
    PATH: typeof path === "string" && path.length > 0 ? path : "/usr/bin:/bin",
    HOME: home,
    TMPDIR: tmp,
    LANG: "C.UTF-8",
    CI: "1",
    XDG_CONFIG_HOME: join(home, ".config"),
    XDG_CACHE_HOME: join(home, ".cache"),
    XDG_DATA_HOME: join(home, ".local", "share"),
    XDG_STATE_HOME: join(home, ".local", "state"),
    NO_COLOR: "1",
    OMEGA_TELEMETRY: "0",
    DO_NOT_TRACK: "1",
    OMEGA_OFFLINE: "1",
    OMEGA_NO_UPDATE_CHECK: "1",
    OMEGA_NO_AUTO_UPDATE: "1",
    OMEGA_MODELS_DEV_REFRESH: "0",
    OMEGA_TRAJECTDB_AUTODETECT: "0",
  };
}

const SEPARATOR = /^\s*-+(?: +-+)*\s*$/;
const SYSCALL_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

function toCount(text) {
  return typeof text === "string" && /^\d+$/.test(text) ? Number(text) : undefined;
}

function isSyscallName(text) {
  return typeof text === "string" && SYSCALL_NAME.test(text) && text !== "total";
}

/** Column extents from a dashed separator line; strace right-aligns numbers and headers inside them. */
function columnSpans(separatorLine) {
  const spans = [];
  for (const match of separatorLine.matchAll(/-+/g))
    spans.push({ start: match.index, end: match.index + match[0].length });
  return spans;
}

/** Cells of a line cut at the separator's columns; the last column (the syscall name) runs to the end of the line. */
function sliceCells(line, spans) {
  return spans.map((span, index) =>
    line.slice(span.start, index === spans.length - 1 ? undefined : span.end).trim(),
  );
}

function readLayout(header, separator) {
  const spans = columnSpans(separator);
  if (spans.length < 2) return undefined;
  const labels = sliceCells(header, spans);
  const callsColumn = labels.indexOf("calls");
  const nameColumn = labels.indexOf("syscall");
  if (callsColumn < 0 || nameColumn !== labels.length - 1) return undefined;
  return { spans, labels, callsColumn, errorsColumn: labels.indexOf("errors"), nameColumn };
}

function readErrors(cell) {
  return cell === "" ? 0 : toCount(cell);
}

/**
 * One syscall row. Cut by column first; if a value overflowed its column, fall back to whitespace tokens, where the
 * only cell strace leaves blank in a syscall row is `errors` (blank means 0), which sits just before the name.
 */
function readRow(line, layout) {
  const cells = sliceCells(line, layout.spans);
  const name = cells[layout.nameColumn];
  const calls = toCount(cells[layout.callsColumn]);
  const errors = layout.errorsColumn < 0 ? 0 : readErrors(cells[layout.errorsColumn]);
  if (isSyscallName(name) && calls !== undefined && errors !== undefined)
    return { name, calls, errors };
  const tokens = line.trim().split(/\s+/);
  const width = layout.labels.length;
  const blankErrors =
    layout.errorsColumn >= 0 &&
    layout.errorsColumn === layout.nameColumn - 1 &&
    tokens.length === width - 1;
  if (tokens.length !== width && !blankErrors) return undefined;
  const tokenName = tokens.at(-1);
  const tokenCalls = toCount(tokens[layout.callsColumn]);
  const tokenErrors =
    layout.errorsColumn < 0 || blankErrors ? 0 : toCount(tokens[layout.errorsColumn]);
  if (!isSyscallName(tokenName) || tokenCalls === undefined || tokenErrors === undefined)
    return undefined;
  return { name: tokenName, calls: tokenCalls, errors: tokenErrors };
}

/**
 * The printed total line, cut by column only. Older strace leaves usecs/call blank on it and newer strace fills it, so
 * its whitespace tokens are ambiguous (a 5-token line can be usecs+calls or calls+errors); the columns are not.
 */
function readTotal(line, layout) {
  const cells = sliceCells(line, layout.spans);
  if (cells[layout.nameColumn] !== "total") return undefined;
  const calls = toCount(cells[layout.callsColumn]);
  const errors = layout.errorsColumn < 0 ? 0 : readErrors(cells[layout.errorsColumn]);
  if (calls === undefined || errors === undefined) return undefined;
  return { calls, errors };
}

/**
 * Parse the text `strace -c -o <file>` writes. Returns
 *   syscalls: { [name]: { calls, errors } }, summed across tables (strace prints one table per personality,
 *             e.g. a second "System call usage summary for 32 bit mode:" table),
 *   tables: number of tables found,
 *   reportedTotal: { calls, errors } summed from the printed total lines, or undefined when any table's total line
 *             is missing or unreadable (a cross-check only; counters use row sums),
 *   unparsedLines: lines inside a table that could not be read.
 * Lines outside a table (attach notices, personality headings) are ignored.
 */
export function parseStraceSummary(text) {
  const lines = String(text ?? "").split(/\r?\n/);
  const syscalls = {};
  let tables = 0;
  let totalsRead = 0;
  let totalCalls = 0;
  let totalErrors = 0;
  let unparsedLines = 0;
  let layout;
  let state = "outside";
  let previous = "";
  for (const line of lines) {
    if (state === "outside") {
      if (SEPARATOR.test(line)) {
        const candidate = readLayout(previous, line);
        if (candidate !== undefined) {
          layout = candidate;
          state = "rows";
          tables += 1;
        }
      }
      previous = line;
      continue;
    }
    if (state === "rows") {
      if (SEPARATOR.test(line)) {
        state = "total";
        continue;
      }
      if (line.trim() === "") {
        state = "outside";
        previous = line;
        continue;
      }
      const row = readRow(line, layout);
      if (row === undefined) {
        unparsedLines += 1;
        continue;
      }
      const seen = Object.hasOwn(syscalls, row.name) ? syscalls[row.name] : { calls: 0, errors: 0 };
      syscalls[row.name] = { calls: seen.calls + row.calls, errors: seen.errors + row.errors };
      continue;
    }
    const total = readTotal(line, layout);
    if (total === undefined) {
      unparsedLines += 1;
    } else {
      totalsRead += 1;
      totalCalls += total.calls;
      totalErrors += total.errors;
    }
    state = "outside";
    previous = line;
  }
  const reportedTotal =
    tables > 0 && totalsRead === tables ? { calls: totalCalls, errors: totalErrors } : undefined;
  return { syscalls, tables, reportedTotal, unparsedLines };
}

/** Calls and errors over every row of a parsed summary. */
export function sumRows(syscalls) {
  let calls = 0;
  let errors = 0;
  for (const row of Object.values(syscalls)) {
    calls += row.calls;
    errors += row.errors;
  }
  return { calls, errors };
}

/** Calls (or errors) of the named syscalls that are present; absent names add 0. */
export function familyCount(syscalls, names, field = "calls") {
  let count = 0;
  for (const name of names) if (Object.hasOwn(syscalls, name)) count += syscalls[name][field];
  return count;
}

function callsOf(syscalls, name) {
  return Object.hasOwn(syscalls, name) ? syscalls[name].calls : 0;
}

/** Counters from a `-e trace=%file` summary. Every key is always present (0 when the syscall did not appear). */
export function summariseFileTrace(summary) {
  const { syscalls } = summary;
  const all = sumRows(syscalls);
  return {
    file_syscalls: all.calls,
    file_syscall_errors: all.errors,
    openat: callsOf(syscalls, "openat"),
    open_family: familyCount(syscalls, SYSCALL_FAMILIES.open),
    stat_family: familyCount(syscalls, SYSCALL_FAMILIES.stat),
    readlink_family: familyCount(syscalls, SYSCALL_FAMILIES.readlink),
    access_family: familyCount(syscalls, SYSCALL_FAMILIES.access),
  };
}

/**
 * Counters from a `-e trace=%process` summary. clone_family includes thread starts (Node starts its own threads with
 * clone/clone3, and `strace -c` cannot tell them apart from processes). child_programs is the successful
 * execve/execveat calls minus the traced program's own initial exec, never below 0.
 */
export function summariseProcessTrace(summary) {
  const { syscalls } = summary;
  const all = sumRows(syscalls);
  const execCalls = familyCount(syscalls, SYSCALL_FAMILIES.exec);
  const execErrors = familyCount(syscalls, SYSCALL_FAMILIES.exec, "errors");
  return {
    process_syscalls: all.calls,
    clone_family: familyCount(syscalls, SYSCALL_FAMILIES.clone),
    execve: execCalls,
    execve_errors: execErrors,
    child_programs: Math.max(0, execCalls - execErrors - 1),
  };
}

/** A note when the printed total disagrees with the row sums or a table line could not be read; else undefined. */
export function crossCheckSummary(summary, label) {
  const problems = [];
  if (summary.unparsedLines > 0) problems.push(`${summary.unparsedLines} table line(s) unreadable`);
  if (summary.reportedTotal !== undefined) {
    const rows = sumRows(summary.syscalls);
    if (
      rows.calls !== summary.reportedTotal.calls ||
      rows.errors !== summary.reportedTotal.errors
    ) {
      problems.push(
        `row sums ${rows.calls} calls/${rows.errors} errors, printed total ${summary.reportedTotal.calls}/${summary.reportedTotal.errors}`,
      );
    }
  }
  return problems.length === 0 ? undefined : `${label}: ${problems.join("; ")}`;
}

/** "strace -- version 6.8" -> "6.8"; undefined when no version is found. */
export function parseStraceVersion(text) {
  const match = /version\s+(\d+(?:\.\d+)*)/.exec(String(text ?? ""));
  return match ? match[1] : undefined;
}

/** `{ a: 1 }` with prefix "help" -> `{ "help.a": 1 }`. */
export function prefixKeys(prefix, record) {
  return Object.fromEntries(
    Object.entries(record).map(([key, value]) => [`${prefix}.${key}`, value]),
  );
}

export function summarize(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const median = sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  return { median, min: sorted[0], max: sorted.at(-1) };
}

/** The short human table printed without --json. */
export function formatReport(result) {
  const lines = [result.name, "counter | value"];
  for (const [key, value] of Object.entries(result.counters)) lines.push(`${key} | ${value}`);
  lines.push("info | value");
  for (const [key, value] of Object.entries(result.info)) lines.push(`${key} | ${value}`);
  if (result.notes.length > 0) {
    lines.push("notes:");
    for (const note of result.notes) lines.push(`- ${note}`);
  }
  return `${lines.join("\n")}\n`;
}
