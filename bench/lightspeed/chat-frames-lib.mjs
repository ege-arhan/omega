// Pure helpers for bench/lightspeed/chat-frames.mjs. The actual Ink probe is kept in its own script so
// this file and its tests can run before a workspace install.

export const NAME = "chat-frames";
export const LABEL = "deterministic fixture, not a live provider";
export const DEFAULT_DELTAS = 2_000;

export function assertDeltas(deltas) {
  if (!Number.isInteger(deltas) || deltas < 1) {
    throw new Error("deltas must be a positive integer.");
  }
}

export function parseCliArgs(argv) {
  const options = { child: false, json: false, deltas: DEFAULT_DELTAS };
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index];
    if (flag === "--child") {
      options.child = true;
    } else if (flag === "--json") {
      options.json = true;
    } else if (flag === "--deltas") {
      options.deltas = Number(argv[index + 1]);
      index += 1;
    } else {
      throw new Error(`Unknown argument ${flag}. Usage: [--json] [--deltas 2000]`);
    }
  }
  assertDeltas(options.deltas);
  return options;
}

export function roundTo(value, digits = 3) {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

/**
 * Turn the fake-TTY observation into the shared Lightspeed result shape. A frame is one stdout.write
 * call; this is intentionally an observable terminal boundary rather than an assumption about Ink's
 * internal reconciler.
 */
export function summarizeFrames({ deltas, stdoutWrites, stdoutBytes, reactCommits, wallMs, rssBytes }) {
  assertDeltas(deltas);
  if (!Number.isInteger(stdoutWrites) || stdoutWrites < 1) {
    throw new Error("stdoutWrites must be a positive integer.");
  }
  if (!Number.isInteger(stdoutBytes) || stdoutBytes < 0) {
    throw new Error("stdoutBytes must be a non-negative integer.");
  }
  if (!Number.isInteger(reactCommits) || reactCommits < 1) {
    throw new Error("reactCommits must be a positive integer.");
  }
  if (!Number.isFinite(wallMs) || wallMs < 0 || !Number.isFinite(rssBytes) || rssBytes < 0) {
    throw new Error("wallMs and rssBytes must be finite non-negative numbers.");
  }
  return {
    name: NAME,
    counters: {
      deltas,
      frames: stdoutWrites,
      stdoutBytes,
      stdoutWrites,
      reactCommits,
    },
    info: {
      label: LABEL,
      bytesPerFrame: roundTo(stdoutBytes / stdoutWrites),
      writesPerFrame: roundTo(stdoutWrites / stdoutWrites),
      commitsPerDelta: roundTo(reactCommits / deltas),
      wallMs: roundTo(wallMs),
      rssBytes,
    },
    notes: [
      LABEL,
      "A frame is one write() call observed by the fake TTY stdout. Bytes are UTF-8 bytes across those writes; stdout writes and React commits are counted separately.",
      "The probe renders a minimal Ink text surface and streams exactly 2,000 one-character deltas (or --deltas), so the measurement never contacts a provider or uses a model.",
      "wallMs and rssBytes are informational only; no speed claim is made from this result.",
    ],
  };
}

export function formatTable(result) {
  const { counters, info } = result;
  return [
    `Chat frames: ${LABEL}`,
    "deltas | frames | stdout bytes | stdout writes | React commits | bytes/frame | writes/frame",
    [
      counters.deltas,
      counters.frames,
      counters.stdoutBytes,
      counters.stdoutWrites,
      counters.reactCommits,
      info.bytesPerFrame,
      info.writesPerFrame,
    ].join(" | "),
    ...result.notes.slice(1).map((note) => `note: ${note}`),
    "",
  ].join("\n");
}
