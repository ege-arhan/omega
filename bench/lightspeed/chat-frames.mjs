#!/usr/bin/env node
// Internal measurement tool: count fake-TTY bytes and write calls while a minimal Ink text surface receives
// a scripted stream of 2,000 one-character answer deltas. A layout effect counts React commits. No provider,
// model, network request or secret is used; the fake stdout is the terminal boundary.
// Run: node bench/lightspeed/chat-frames.mjs [--json] [--deltas 2000]
import { execFileSync } from "node:child_process";
import { EventEmitter } from "node:events";
import { performance } from "node:perf_hooks";
import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { DEFAULT_DELTAS, formatTable, parseCliArgs, summarizeFrames } from "./chat-frames-lib.mjs";

const ROOT = resolve(fileURLToPath(new URL("../..", import.meta.url)));
const INK_ENTRY = pathToFileURL(resolve(ROOT, "packages/cli/node_modules/ink/build/index.js")).href;
const REACT_ENTRY = pathToFileURL(resolve(ROOT, "packages/cli/node_modules/react/index.js")).href;

class FakeStdout extends EventEmitter {
  isTTY = true;
  columns = 100;
  rows = 30;
  writes = [];

  write = (chunk) => {
    const text = Buffer.isBuffer(chunk) ? chunk.toString("utf8") : String(chunk);
    this.writes.push(text);
    return true;
  };

  getColorDepth() {
    return 8;
  }

  hasColors() {
    return true;
  }
}

class FakeStdin extends EventEmitter {
  isTTY = true;

  setRawMode() {}
  setEncoding() {}
  read() {
    return null;
  }
  ref() {}
  unref() {}
  resume() {}
  pause() {}
}

function nextTurn() {
  return new Promise((resolveTurn) => setImmediate(resolveTurn));
}

/**
 * The setter is exposed only to this probe; the component still takes the same React update path as a
 * streamed answer. useLayoutEffect observes each committed answer value before Ink paints the next frame.
 */
function createProbe(React, Text, onCommit, exposeSetter) {
  function Probe() {
    const [answer, setAnswer] = React.useState("");
    exposeSetter(setAnswer);
    React.useLayoutEffect(() => onCommit(), [answer]);
    return React.createElement(Text, null, answer);
  }
  return React.createElement(Probe);
}

export async function runChild(deltas = DEFAULT_DELTAS) {
  const [{ render }, ReactModule, InkModule] = await Promise.all([
    import(INK_ENTRY),
    import(REACT_ENTRY),
    import(INK_ENTRY),
  ]);
  const React = ReactModule.default ?? ReactModule;
  const Text = InkModule.Text;
  const stdout = new FakeStdout();
  const stdin = new FakeStdin();
  let setAnswer;
  let reactCommits = 0;
  const started = performance.now();
  const instance = render(
    createProbe(React, Text, () => {
      reactCommits += 1;
    }, (setter) => {
      setAnswer = setter;
    }),
    {
      stdout,
      stdin,
      stderr: stdout,
      exitOnCtrlC: false,
      patchConsole: false,
    },
  );

  while (setAnswer === undefined) await nextTurn();
  for (let index = 0; index < deltas; index += 1) {
    setAnswer((answer) => `${answer}x`);
    // One event-loop turn per delta prevents React from batching the scripted stream into one commit.
    await nextTurn();
  }
  // Let the final Ink write and layout effect settle before observing stdout.
  await nextTurn();
  const wallMs = performance.now() - started;
  instance.unmount();
  instance.cleanup();
  const stdoutBytes = stdout.writes.reduce((total, chunk) => total + Buffer.byteLength(chunk, "utf8"), 0);
  return summarizeFrames({
    deltas,
    stdoutWrites: stdout.writes.length,
    stdoutBytes,
    reactCommits,
    wallMs,
    rssBytes: process.memoryUsage().rss,
  });
}

function runInChild(deltas) {
  const output = execFileSync(
    process.execPath,
    [fileURLToPath(import.meta.url), "--child", "--json", "--deltas", String(deltas)],
    { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 },
  );
  return JSON.parse(output.trim());
}

export function measure(options = {}) {
  const deltas = options.deltas ?? DEFAULT_DELTAS;
  return runInChild(deltas);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const options = parseCliArgs(process.argv.slice(2));
  const result = options.child ? await runChild(options.deltas) : measure(options);
  process.stdout.write(options.json ? `${JSON.stringify(result)}\n` : formatTable(result));
}
