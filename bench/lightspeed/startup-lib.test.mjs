// Tests for the pure strace -c helpers. Run: node --test bench/lightspeed/*.test.mjs (no build needed).
// The strace samples below are hand-written in strace's -c layout (columns 6/11/11/9/9 wide, then the name; numbers
// right-aligned, a zero errors cell left blank), not captured from a real run. The parser cuts rows at the dashed
// separator's columns and falls back to whitespace tokens, so small spacing drift in real output still reads.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  CHILD_ENV_KEYS,
  SYSCALL_FAMILIES,
  buildMinimalEnv,
  crossCheckSummary,
  familyCount,
  formatReport,
  parseStraceSummary,
  parseStraceVersion,
  prefixKeys,
  sumRows,
  summarize,
  summariseFileTrace,
  summariseProcessTrace,
} from "./startup-lib.mjs";

const HEADER = "% time     seconds  usecs/call     calls    errors syscall";
const SEPARATOR = "------ ----------- ----------- --------- --------- ----------------";

// strace 6.x, -e trace=%file: errors column present, usecs/call filled on the total line.
const FILE_SUMMARY = [
  HEADER,
  SEPARATOR,
  " 38.52    0.001845           7       231        37 openat",
  " 24.11    0.001155           3       298       105 newfstatat",
  " 17.40    0.000833           5       150        12 statx",
  "  8.03    0.000385           9        41        41 readlink",
  "  6.10    0.000292         146         2           execve",
  "  4.21    0.000202           6        30         9 access",
  "  1.63    0.000078          78         1           readlinkat",
  SEPARATOR,
  "100.00    0.004790           6       753       204 total",
  "",
].join("\n");

// Older strace, -e trace=%process: the total line leaves usecs/call blank, so it has 5 tokens like FILE_NO_ERRORS's.
const PROCESS_SUMMARY_OLD_TOTAL = [
  HEADER,
  SEPARATOR,
  " 62.50    0.000250          21        12           clone",
  " 25.00    0.000100         100         1           execve",
  " 12.50    0.000050          50         1           exit_group",
  "  0.00    0.000000           0         2         1 wait4",
  SEPARATOR,
  "100.00    0.000400                    16         1 total",
  "",
].join("\n");

// No errors column (e.g. -U time-percent,total-time,avg-time,calls,name).
const FILE_NO_ERRORS = [
  "% time     seconds  usecs/call     calls syscall",
  "------ ----------- ----------- --------- ----------------",
  " 70.00    0.000700           3       210 openat",
  " 30.00    0.000300           2       120 statx",
  "------ ----------- ----------- --------- ----------------",
  "100.00    0.001000           3       330 total",
  "",
].join("\n");

// Two personalities, with notices around the tables, and a child program started (one failed PATH lookup).
const PROCESS_TWO_TABLES = [
  "strace: Process 4242 attached",
  HEADER,
  SEPARATOR,
  " 70.00    0.000700          77         9           clone3",
  " 30.00    0.000300         100         3         1 execve",
  SEPARATOR,
  "100.00    0.001000          83        12         1 total",
  "",
  "System call usage summary for 32 bit mode:",
  HEADER,
  SEPARATOR,
  "100.00    0.000020          20         1           execve",
  SEPARATOR,
  "100.00    0.000020          20         1           total",
  "",
].join("\n");

test("reads an strace 6.x %file summary: every row, blank errors as 0, and the printed total", () => {
  const summary = parseStraceSummary(FILE_SUMMARY);
  assert.equal(summary.tables, 1);
  assert.equal(summary.unparsedLines, 0);
  assert.deepEqual(summary.syscalls, {
    openat: { calls: 231, errors: 37 },
    newfstatat: { calls: 298, errors: 105 },
    statx: { calls: 150, errors: 12 },
    readlink: { calls: 41, errors: 41 },
    execve: { calls: 2, errors: 0 },
    access: { calls: 30, errors: 9 },
    readlinkat: { calls: 1, errors: 0 },
  });
  assert.deepEqual(summary.reportedTotal, { calls: 753, errors: 204 });
  assert.deepEqual(sumRows(summary.syscalls), { calls: 753, errors: 204 });
});

test("a total line with a blank usecs/call is read by column, not by token count", () => {
  const summary = parseStraceSummary(PROCESS_SUMMARY_OLD_TOTAL);
  assert.equal(summary.unparsedLines, 0);
  assert.deepEqual(summary.reportedTotal, { calls: 16, errors: 1 });
  assert.deepEqual(summary.syscalls.wait4, { calls: 2, errors: 1 });
  assert.deepEqual(summary.syscalls.exit_group, { calls: 1, errors: 0 });
});

test("reads a summary without an errors column: errors are 0 and the 5-token total means calls 330", () => {
  const summary = parseStraceSummary(FILE_NO_ERRORS);
  assert.equal(summary.tables, 1);
  assert.equal(summary.unparsedLines, 0);
  assert.deepEqual(summary.syscalls, {
    openat: { calls: 210, errors: 0 },
    statx: { calls: 120, errors: 0 },
  });
  assert.deepEqual(summary.reportedTotal, { calls: 330, errors: 0 });
});

test("sums rows across personality tables and ignores lines outside tables", () => {
  const summary = parseStraceSummary(PROCESS_TWO_TABLES);
  assert.equal(summary.tables, 2);
  assert.equal(summary.unparsedLines, 0);
  assert.deepEqual(summary.syscalls, {
    clone3: { calls: 9, errors: 0 },
    execve: { calls: 4, errors: 1 },
  });
  assert.deepEqual(summary.reportedTotal, { calls: 13, errors: 1 });
});

test("falls back to whitespace tokens when a row does not sit in its columns", () => {
  const text = [
    HEADER,
    SEPARATOR,
    "10.00 0.000100 1 100 5 openat",
    "10.00 0.000100 1 7 statx",
    "garbage row",
    SEPARATOR,
    "100.00 0.000200 1 107 5 total",
  ].join("\n");
  const summary = parseStraceSummary(text);
  assert.deepEqual(summary.syscalls, {
    openat: { calls: 100, errors: 5 },
    statx: { calls: 7, errors: 0 },
  });
  assert.equal(
    summary.unparsedLines,
    2,
    "the garbage row and the unaligned total are counted as unreadable",
  );
  assert.equal(summary.reportedTotal, undefined);
});

test("text without a table yields no tables and no total", () => {
  for (const text of [
    "",
    "strace: PTRACE_TRACEME: Operation not permitted\n",
    "-----\n------ ------\n",
    undefined,
  ]) {
    const summary = parseStraceSummary(text);
    assert.equal(summary.tables, 0);
    assert.deepEqual(summary.syscalls, {});
    assert.equal(summary.reportedTotal, undefined);
  }
});

test("file counters: totals, openat, and the open/stat/readlink/access families", () => {
  assert.deepEqual(summariseFileTrace(parseStraceSummary(FILE_SUMMARY)), {
    file_syscalls: 753,
    file_syscall_errors: 204,
    openat: 231,
    open_family: 231,
    stat_family: 448,
    readlink_family: 42,
    access_family: 30,
  });
});

test("file counters keep every key at 0 for an empty summary", () => {
  const counters = summariseFileTrace(parseStraceSummary(""));
  assert.deepEqual(Object.values(counters), [0, 0, 0, 0, 0, 0, 0]);
});

test("process counters: clone family includes threads; child programs exclude the initial exec and failed execs", () => {
  assert.deepEqual(summariseProcessTrace(parseStraceSummary(PROCESS_SUMMARY_OLD_TOTAL)), {
    process_syscalls: 16,
    clone_family: 12,
    execve: 1,
    execve_errors: 0,
    child_programs: 0,
  });
  assert.deepEqual(summariseProcessTrace(parseStraceSummary(PROCESS_TWO_TABLES)), {
    process_syscalls: 13,
    clone_family: 9,
    execve: 4,
    execve_errors: 1,
    child_programs: 2,
  });
  assert.equal(summariseProcessTrace(parseStraceSummary("")).child_programs, 0);
});

test("familyCount adds only the names present", () => {
  const { syscalls } = parseStraceSummary(FILE_SUMMARY);
  assert.equal(familyCount(syscalls, SYSCALL_FAMILIES.stat), 448);
  assert.equal(familyCount(syscalls, SYSCALL_FAMILIES.stat, "errors"), 117);
  assert.equal(familyCount(syscalls, SYSCALL_FAMILIES.clone), 0);
});

test("crossCheckSummary notes a printed total that disagrees with the rows, and stays quiet when they agree", () => {
  assert.equal(crossCheckSummary(parseStraceSummary(FILE_SUMMARY), "help %file"), undefined);
  const note = crossCheckSummary(
    {
      syscalls: { openat: { calls: 2, errors: 0 } },
      reportedTotal: { calls: 3, errors: 0 },
      unparsedLines: 1,
    },
    "help %file",
  );
  assert.match(note, /^help %file: /);
  assert.match(note, /1 table line\(s\) unreadable/);
  assert.match(note, /row sums 2 calls\/0 errors, printed total 3\/0/);
});

test("parseStraceVersion reads the version from strace -V", () => {
  assert.equal(
    parseStraceVersion(
      "strace -- version 6.8\nCopyright (c) 1991-2024 The strace developers <https://strace.io>.\n",
    ),
    "6.8",
  );
  assert.equal(parseStraceVersion("strace -- version 4.26\n"), "4.26");
  assert.equal(parseStraceVersion("no version here"), undefined);
  assert.equal(parseStraceVersion(undefined), undefined);
});

test("the child env is built from scratch: only PATH comes from the parent, and no Node flag variable is set", () => {
  const env = buildMinimalEnv({
    path: "/usr/local/bin:/usr/bin",
    home: "/scratch/home",
    tmp: "/scratch/tmp",
  });
  assert.deepEqual(Object.keys(env).sort(), [...CHILD_ENV_KEYS].sort());
  assert.equal(env.PATH, "/usr/local/bin:/usr/bin");
  assert.equal(env.HOME, "/scratch/home");
  assert.equal(env.TMPDIR, "/scratch/tmp");
  assert.equal(env.XDG_CONFIG_HOME, "/scratch/home/.config");
  assert.equal(env.XDG_CACHE_HOME, "/scratch/home/.cache");
  assert.equal(env.XDG_DATA_HOME, "/scratch/home/.local/share");
  assert.equal(env.XDG_STATE_HOME, "/scratch/home/.local/state");
  assert.equal(env.OMEGA_TELEMETRY, "0");
  assert.equal(env.DO_NOT_TRACK, "1");
  assert.equal(env.OMEGA_NO_UPDATE_CHECK, "1");
  assert.equal(env.OMEGA_OFFLINE, "1");
  assert.equal(env.OMEGA_MODELS_DEV_REFRESH, "0");
  for (const key of ["NODE_OPTIONS", "OMEGA_ALLOW_INTRINSIC_MUTATION", "OMEGA_HOME"])
    assert.equal(Object.hasOwn(env, key), false, key);
  assert.equal(buildMinimalEnv({ path: undefined, home: "/h", tmp: "/t" }).PATH, "/usr/bin:/bin");
});

test("summarize gives median, min and max", () => {
  assert.deepEqual(summarize([5, 1, 3]), { median: 3, min: 1, max: 5 });
  assert.deepEqual(summarize([4, 1, 3, 2]), { median: 2.5, min: 1, max: 4 });
});

test("prefixKeys and formatReport", () => {
  assert.deepEqual(prefixKeys("help", { openat: 3, execve: 1 }), {
    "help.openat": 3,
    "help.execve": 1,
  });
  const text = formatReport({
    name: "startup-syscalls",
    counters: { "help.openat": 3 },
    info: { node: "v22.18.0" },
    notes: ["a note"],
  });
  assert.equal(
    text,
    "startup-syscalls\ncounter | value\nhelp.openat | 3\ninfo | value\nnode | v22.18.0\nnotes:\n- a note\n",
  );
});
