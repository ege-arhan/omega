import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { createRequire } from "node:module";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Terminal } from "@xterm/headless";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

/**
 * TUI-B06 "the model you pick binds" (plan X09, X10, X11, X14; audit FR-03, PWR-19, FR-02, FR-04, FR-05), in a
 * real terminal: the real `omega chat` and `omega setup`, from this source tree (tsx), in a pseudo-terminal
 * (scripts/tui-e2e/pty_bridge.py), read through a headless terminal of the same size, on a brand-new machine
 * (fresh HOME, OMEGA_HOME and OMEGA_BRAIN_DIR).
 *
 * The only server is an Ollama stand-in this file starts on 127.0.0.1: `GET /api/tags` lists one model and
 * `POST /v1/chat/completions` answers. HTTP and HTTPS go through a proxy address nothing listens on, so any
 * other request fails instead of leaving the machine; no provider is contacted and no key is real.
 *
 * Before this fix, at 80x24:
 *   - s42: /model → 14. Together AI → its first model answered "Model switch couldn't complete.
 *     [TUI-PROVIDER-001] Together AI is not configured; log in before switching to it." The key typed next
 *     went to the model as a chat message.
 *   - p21: `/model openai gpt-4o` answered the same refusal for OpenAI.
 *   - s13/s14: /model → 18. Ollama (local) → llama3.3 answered "Ollama (local) is not configured; log in before
 *     switching to it.", and the stand-in never saw a request.
 *   - s31: `omega setup` → ollama → Enter printed "Nothing stored", and the next `omega chat` had no model.
 *   - s47: with OPENAI_API_KEY set, Esc on setup said "OpenAI is ready.", then the first reply said "No AI
 *     model is connected yet".
 */

const here = path.dirname(fileURLToPath(import.meta.url));
const CLI_ROOT = path.resolve(here, "../../..");
const ENTRY = path.join(CLI_ROOT, "src", "index.ts");
const BRIDGE = path.join(CLI_ROOT, "scripts", "tui-e2e", "pty_bridge.py");
const TSX_LOADER = createRequire(path.join(CLI_ROOT, "package.json")).resolve("tsx");

const ENTER = "\r";
const ESC = "\u001b";
const DOWN = "\u001b[B";
const LOCAL_MODEL = "stub-model:latest";
const LOCAL_REPLY = "Hello from the local stand-in.";

const seen: string[] = [];
let server: Server;
let ollamaHost = "";
let root = "";
let sharedTmp = "";

beforeAll(async () => {
  root = mkdtempSync(path.join(tmpdir(), "omega-model-binds-pty-"));
  // One TMPDIR for every run in this file, so tsx compiles the CLI once, not once per launch.
  sharedTmp = path.join(root, "tmp");
  mkdirSync(sharedTmp, { recursive: true });
  server = createServer((request, response) => {
    seen.push(`${request.method} ${request.url}`);
    if (request.method === "GET" && request.url === "/api/tags") {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ models: [{ name: LOCAL_MODEL, model: LOCAL_MODEL }] }));
      return;
    }
    if (request.method === "POST" && request.url === "/v1/chat/completions") {
      let body = "";
      request.on("data", (chunk: Buffer) => { body += chunk.toString("utf8"); });
      request.on("end", () => {
        const parsed = JSON.parse(body) as { readonly stream?: boolean; readonly model?: string };
        seen.push(`model=${parsed.model ?? ""}`);
        if (parsed.stream === true) {
          const event = { id: "chatcmpl-pty", model: parsed.model, choices: [{ index: 0, delta: { role: "assistant", content: LOCAL_REPLY }, finish_reason: "stop" }] };
          response.writeHead(200, { "content-type": "text/event-stream" });
          response.end(`data: ${JSON.stringify(event)}\n\ndata: [DONE]\n\n`);
          return;
        }
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify({ id: "chatcmpl-pty", model: parsed.model, choices: [{ index: 0, message: { role: "assistant", content: LOCAL_REPLY }, finish_reason: "stop" }] }));
      });
      return;
    }
    response.writeHead(404, { "content-type": "application/json" });
    response.end("{}");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  ollamaHost = `127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  rmSync(root, { recursive: true, force: true });
});

interface Machine {
  readonly env: Record<string, string>;
  readonly work: string;
  readonly omegaHome: string;
}

function freshMachine(extra: Record<string, string> = {}): Machine {
  const base = mkdtempSync(path.join(root, "machine-"));
  const home = path.join(base, "home");
  const work = path.join(base, "work");
  const brain = path.join(base, "brain");
  for (const dir of [home, work, brain]) mkdirSync(dir, { recursive: true });
  const env: Record<string, string> = {
    PATH: [path.dirname(process.execPath), "/usr/bin", "/bin"].join(path.delimiter),
    HOME: home,
    OMEGA_HOME: path.join(home, ".omega"),
    OMEGA_BRAIN_DIR: brain,
    TMPDIR: `${sharedTmp}/`,
    TERM: "xterm-256color",
    LANG: "en_US.UTF-8",
    TSX_TSCONFIG_PATH: path.join(CLI_ROOT, "tsconfig.json"),
    OLLAMA_HOST: ollamaHost,
    // Loopback only: no catalog refresh, no update check, no license server; any other request goes to a
    // proxy address nothing listens on (127.0.0.1:9), so it fails on this machine.
    OMEGA_MODELS_DEV_REFRESH: "0",
    OMEGA_NO_UPDATE_CHECK: "1",
    FUTURE_AGI_LICENSE_URL: "http://127.0.0.1:9",
    NODE_USE_ENV_PROXY: "1",
    HTTP_PROXY: "http://127.0.0.1:9",
    HTTPS_PROXY: "http://127.0.0.1:9",
    NO_PROXY: "127.0.0.1",
    ...extra,
  };
  return { env, work, omegaHome: env.OMEGA_HOME! };
}

/** Text with box borders removed and every run of whitespace (wrapping included) made one space. */
function flat(text: string): string {
  return text.replace(/[│╭╮╰╯─]/g, " ").replace(/\s+/g, " ");
}

/** One program in a real terminal: keys in, the screen read back through a headless terminal. */
class TerminalSession {
  private readonly child: ChildProcessWithoutNullStreams;
  private readonly terminal: Terminal;
  private pending = Promise.resolve();
  private readonly exited: Promise<number | null>;

  constructor(machine: Machine, args: readonly string[], readonly cols: number, readonly rows: number) {
    this.terminal = new Terminal({ cols, rows, scrollback: 5000, allowProposedApi: true });
    const argv = [process.execPath, "--no-warnings", "--import", pathToFileURL(TSX_LOADER).href, ENTRY, ...args];
    this.child = spawn("python3", ["-I", BRIDGE, String(cols), String(rows), "--", ...argv], { cwd: machine.work, env: machine.env });
    this.child.stdout.on("data", (chunk: Buffer) => {
      this.pending = this.pending.then(() => new Promise<void>((resolve) => this.terminal.write(new Uint8Array(chunk), resolve)));
    });
    this.child.stderr.resume();
    this.exited = new Promise((resolve) => this.child.on("exit", (code) => resolve(code)));
  }

  /** Every row the terminal holds (scrollback first), flattened. */
  async text(): Promise<string> {
    await this.pending;
    const buffer = this.terminal.buffer.active;
    return flat(Array.from({ length: buffer.length }, (_, i) => buffer.getLine(i)?.translateToString(true) ?? "").join("\n"));
  }

  /** Every row the terminal holds, scrollback first, as the terminal shows them (not flattened). */
  async rowsWithHistory(): Promise<readonly string[]> {
    await this.pending;
    const buffer = this.terminal.buffer.active;
    return Array.from({ length: buffer.length }, (_, i) => buffer.getLine(i)?.translateToString(true) ?? "");
  }

  /** The rows on screen now, as the terminal shows them. */
  async viewport(): Promise<string> {
    await this.pending;
    const buffer = this.terminal.buffer.active;
    return Array.from({ length: this.rows }, (_, i) => buffer.getLine(buffer.baseY + i)?.translateToString(true) ?? "").join("\n");
  }

  async until(needle: string | RegExp, timeoutMs = 30_000): Promise<string> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const text = await this.text();
      if (typeof needle === "string" ? text.includes(needle) : needle.test(text)) return text;
      if (Date.now() > deadline) {
        throw new Error(`timed out after ${timeoutMs} ms waiting for ${String(needle)}; the screen:\n${await this.viewport()}`);
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }

  /** Reads the rows on screen until `ready` holds for them, and returns them; at the deadline it fails, naming `what`, with that screen. */
  async untilScreen(ready: (screen: string) => boolean, what: string, timeoutMs = 30_000): Promise<string> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const screen = await this.viewport();
      if (ready(screen)) return screen;
      if (Date.now() > deadline) throw new Error(`timed out after ${timeoutMs} ms waiting for ${what}; the screen:\n${screen}`);
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }

  async send(keys: string, settleMs = 400): Promise<void> {
    this.child.stdin.write(keys);
    await new Promise((resolve) => setTimeout(resolve, settleMs));
  }

  async type(text: string): Promise<void> {
    for (const ch of text) this.child.stdin.write(ch);
    await new Promise((resolve) => setTimeout(resolve, 600));
  }

  /** Waits for the program to exit by itself (`omega setup`), or ends it. */
  async close(waitForExit = false): Promise<number | null> {
    if (!waitForExit) this.child.stdin.end();
    const code = await Promise.race([this.exited, new Promise<null>((resolve) => setTimeout(() => resolve(null), 20_000))]);
    this.terminal.dispose();
    return code;
  }
}

/** Opens `omega chat` with no setup chooser and the trust question answered; returns at the composer. */
async function chatAtComposer(machine: Machine, cols = 80, rows = 24): Promise<TerminalSession> {
  const session = new TerminalSession(machine, ["chat", "--no-onboarding", "--trust-directory", "reduced"], cols, rows);
  await session.until("type a task", 240_000);
  await new Promise((resolve) => setTimeout(resolve, 1500));
  return session;
}

/** Types a slash line and submits it: Esc closes the slash dropdown (the line stays), then Enter. */
async function submitSlash(session: TerminalSession, line: string): Promise<void> {
  await session.type(line);
  await session.send(ESC, 700);
  await session.send(ENTER);
}

/** The picker's highlighted row: `▸`, the row's status dot when it has one, and its number. */
const HIGHLIGHTED = /▸ +(?:[●○] +)?(\d+)\. /u;

/** The highlighted row's number when the picker is drawn whole on `screen` (header, login row, key line, one `▸`). */
function highlightedRow(screen: string): number | undefined {
  const pointers = screen.split("\n").filter((line) => HIGHLIGHTED.test(line));
  const whole = ["select model", "+ connect", "esc cancel"].every((part) => screen.includes(part));
  return whole && pointers.length === 1 ? Number(HIGHLIGHTED.exec(pointers[0]!)![1]) : undefined;
}

/**
 * Sends `key` to the open picker and waits until the key is drawn: the picker whole on screen with its highlight off
 * row `from` (compared by number, since a probe can rewrite a row's text). Returns that screen.
 */
async function movePicker(session: TerminalSession, key: string, from: number | undefined): Promise<string> {
  await session.send(key, 0);
  return session.untilScreen((screen) => { const row = highlightedRow(screen); return row !== undefined && row !== from; },
    `the picker drawn whole with its highlight off row ${String(from)}`);
}

/**
 * `/model` → the picker, then ↓ until the highlighted row (the one with `▸`) is `label`'s. It waits for each key to
 * be drawn, so it does not depend on the order the picker lists providers in, nor on how fast the terminal answers.
 * The last highlighted row drawn is the current one.
 */
async function openPickerOn(session: TerminalSession, label: string): Promise<string> {
  await submitSlash(session, "/model");
  await session.untilScreen((screen) => highlightedRow(screen) !== undefined, "the picker drawn whole");
  for (let step = 0; step <= 60; step += 1) {
    const row = [...(await session.rowsWithHistory())].reverse().find((line) => HIGHLIGHTED.test(line));
    if (row?.includes(label)) return row;
    await movePicker(session, DOWN, row === undefined ? undefined : Number(HIGHLIGHTED.exec(row)![1]));
  }
  throw new Error(`the picker never highlighted ${label}; the screen:\n${await session.viewport()}`);
}

describe.skipIf(process.platform === "win32")("the model you pick binds, in a real terminal (TUI-B06)", () => {
  it("s42 + p21: a provider with no key opens its key field; the key is stored, hidden, and the switch completes", async () => {
    const machine = freshMachine();
    const session = await chatAtComposer(machine);
    try {
      await openPickerOn(session, "Together AI");
      await session.send(ENTER);
      await session.until("Together AI — pick a model");
      await session.send(ENTER);
      const asked = await session.until("Together AI needs an API key");
      const model = /paste it to switch to (\S+)/.exec(asked)?.[1];
      expect(model).toBeDefined();
      expect(asked).not.toContain("not configured");
      expect(asked).not.toContain("TUI-PROVIDER-001");

      // Not secret-shaped: a test value, built from parts.
      const key = ["tg", "pty", "0000", "test"].join("");
      await session.type(key);
      await session.send(ENTER);
      const switched = await session.until(`✓ model → ${model!}`, 60_000);
      expect(switched).toContain(`✓ together API key saved. Switching to ${model!}…`);
      expect(switched).not.toContain(key);
      expect(switched).not.toContain("Echo:");
      const stored = JSON.parse(readFileSync(path.join(machine.omegaHome, "connect.json"), "utf8")) as Record<string, unknown>;
      expect(JSON.stringify(stored)).toContain("\"together\"");

      // p21: the typed form for another provider with no key asks for that provider's key; Esc changes nothing.
      await submitSlash(session, "/model openai gpt-4o");
      const openai = await session.until("OpenAI needs an API key");
      expect(openai).toContain("paste it to switch to gpt-4o");
      await session.send(ESC);
      await session.until("no key saved — the model is unchanged.");
    } finally {
      await session.close();
    }
  }, 600_000);

  it("s13 + s14: a running Ollama shows as running with its installed model, binds with no key, and answers the next turn", async () => {
    seen.length = 0;
    const machine = freshMachine();
    const session = await chatAtComposer(machine);
    try {
      await openPickerOn(session, "Ollama (local)");
      // The row says what the server answered once the probe the picker started has come back.
      await session.until(`Ollama (local) ${LOCAL_MODEL} · running · 1 model`);
      const row = (await session.viewport()).split("\n").find((line) => line.includes("Ollama (local)")) ?? "";
      expect(row).toMatch(/▸ ● \d+\. Ollama \(local\)/);
      expect(seen).toContain("GET /api/tags");
      await session.send(ENTER);
      await session.until("Ollama (local) — pick a model");
      expect(await session.viewport()).toContain(`1. ${LOCAL_MODEL}`);
      await session.send(ENTER);
      const bound = await session.until(`✓ model → ${LOCAL_MODEL}`, 60_000);
      expect(bound).not.toContain("is not configured");

      await session.type("hello there");
      await session.send(ENTER);
      const answered = await session.until(LOCAL_REPLY, 120_000);
      expect(answered).not.toContain("Offline echo only");
      expect(seen).toContain(`model=${LOCAL_MODEL}`);
    } finally {
      await session.close();
    }
  }, 600_000);

  it("s31: `omega setup` → ollama → Enter saves backend and model; the next `omega chat` runs on it", async () => {
    seen.length = 0;
    const machine = freshMachine();
    const setup = new TerminalSession(machine, ["setup"], 100, 30);
    try {
      await setup.until("Configure which?", 240_000);
      await setup.type("ollama");
      await setup.send(ENTER);
      await setup.until("needs no key");
      await setup.send(ENTER);
      const saved = await setup.until(`Saved: \`omega chat\` now uses ollama/${LOCAL_MODEL}`, 60_000);
      expect(saved).toContain(`ollama is running at http://${ollamaHost} (1 model installed).`);
      expect(saved).not.toContain("Nothing stored");
    } finally {
      expect(await setup.close(true)).toBe(0);
    }
    expect(JSON.parse(readFileSync(path.join(machine.omegaHome, "config.json"), "utf8"))).toEqual({ backend: "ollama", model: LOCAL_MODEL });
    expect(existsSync(path.join(machine.omegaHome, "connect.json"))).toBe(false);

    // The next plain `omega chat` (the first-run chooser still opens): the status line already names the model,
    // and closing the chooser says it is ready.
    const tagsBeforeChat = seen.filter((entry) => entry === "GET /api/tags").length;
    const chat = new TerminalSession(machine, ["chat", "--trust-directory", "reduced"], 100, 30);
    try {
      await chat.until("how do you want to start?", 240_000);
      // The status line (the last row on screen) names the model before anything is typed.
      const deadline = Date.now() + 30_000;
      let statusLine = "";
      while (Date.now() < deadline) {
        statusLine = (await chat.viewport()).split("\n").filter((row) => row.trim().length > 0).at(-1) ?? "";
        if (statusLine.includes(LOCAL_MODEL)) break;
        await new Promise((resolve) => setTimeout(resolve, 200));
      }
      expect(statusLine).toContain(LOCAL_MODEL);
      expect(statusLine).not.toContain("no model");
      // Lead ruling 366 (port fold, test-only): the chooser probes the local server (GET /api/tags) as it opens, and
      // an Esc that lands before that probe has answered races the recap ("no AI model connected yet"; owed-cloud
      // runner B: 3/3 fail on Linux, 3/3 pass with the probe settled). Wait for this chat's own probe, then let it settle.
      const probeDeadline = Date.now() + 30_000;
      while (seen.filter((entry) => entry === "GET /api/tags").length <= tagsBeforeChat && Date.now() < probeDeadline) {
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      expect(seen.filter((entry) => entry === "GET /api/tags").length).toBeGreaterThan(tagsBeforeChat);
      await new Promise((resolve) => setTimeout(resolve, 1000));
      await chat.send(ESC, 1000);
      await chat.until("Ollama (local) is ready.");
      await chat.until("type a task");
      await chat.type("hello there");
      await chat.send(ENTER);
      await chat.until(LOCAL_REPLY, 120_000);
      expect(seen).toContain(`model=${LOCAL_MODEL}`);
    } finally {
      await chat.close();
    }
  }, 600_000);

  it.each([[60, 20], [120, 40]])("%ix%i: `/model ollama` binds the running server; `/model together` opens the whole key field on screen", async (cols, rows) => {
    seen.length = 0;
    const machine = freshMachine();
    const session = await chatAtComposer(machine, cols, rows);
    try {
      await submitSlash(session, "/model ollama");
      await session.until(`✓ model → ${LOCAL_MODEL}`, 60_000);
      expect(seen).toContain("GET /api/tags");
      await submitSlash(session, "/model together");
      await session.until("Together AI needs an API key");
      // The screen once the field is drawn whole (its key line is its last row), not after a fixed pause.
      const field = await session.untilScreen((screen) => screen.includes("Together AI needs an API key") && flat(screen).includes("esc or ctrl-c cancel"), "the whole key field on screen");
      expect(field).toContain("Together AI needs an API key");
      expect(flat(field)).toContain("esc or ctrl-c cancel");
      await session.send(ESC);
      await session.until("no key saved — the model is unchanged.");
    } finally {
      await session.close();
    }
  }, 600_000);

  it("s47: with OPENAI_API_KEY set and no model bound, closing setup says the key is found and not in use, and the reply names it", async () => {
    // Not secret-shaped: a test value, built from parts.
    const value = ["sk", "dummy", "not", "a", "real", "key", "0000"].join("-");
    const machine = freshMachine({ OPENAI_API_KEY: value });
    const session = new TerminalSession(machine, ["chat", "--trust-directory", "reduced"], 80, 24);
    try {
      await session.until("how do you want to start?", 240_000);
      await new Promise((resolve) => setTimeout(resolve, 1500));
      await session.send(ESC, 1000);
      const recap = await session.until("not in use — /model openai to use it.");
      expect(recap).toContain("OpenAI key found (OPENAI_API_KEY), not in use — /model openai to use it.");
      expect(recap).not.toContain("OpenAI is ready.");
      await session.type("hi");
      await session.send(ENTER);
      const reply = await session.until("Found OPENAI_API_KEY in the environment", 60_000);
      expect(reply).toContain("omega chat --backend openai");
      expect(reply).not.toContain(value);
    } finally {
      await session.close();
    }
  }, 600_000);
});

/** Ruling 717: assert the CURRENT screen, never a highlighted row left in scrollback. */
describe.skipIf(process.platform === "win32")("/model refresh in a real terminal", () => {
  it("answers in the transcript and opens no picker; with the refresh switched off it sends no request", async () => {
    // freshMachine sets OMEGA_MODELS_DEV_REFRESH=0, the same switch as OMEGA_OFFLINE=1 for the model list.
    const session = await chatAtComposer(freshMachine(), 120, 40);
    try {
      await submitSlash(session, "/model refresh");
      const screen = await session.until("model list not refreshed: offline mode", 60_000);
      expect(screen).not.toContain("select model");
      expect(screen).not.toContain("Unknown model");
    } finally {
      await session.close();
    }
  }, 600_000);
});

describe.skipIf(process.platform === "win32")("ModelPicker fits the terminal", () => {
  it.each([24, 20, 60])("80x%i: the header and highlight stay visible from first vendor to login and back", async (rows) => {
    const session = await chatAtComposer(freshMachine(), 80, rows);
    try {
      await submitSlash(session, "/model");
      await session.until("select model");
      // Each screen read here is one the terminal has drawn whole after the last key (movePicker), never one read
      // after a fixed pause: under load a pause can end before the key is drawn.
      const selected = (screen: string): number => {
        expect(screen).toContain("select model");
        expect(screen).toMatch(/\+ connect (?:a|another) provider/u);
        expect(screen).toContain("esc cancel");
        const pointers = screen.split("\n").filter((line) => HIGHLIGHTED.test(line));
        expect(pointers, screen).toHaveLength(1);
        return Number(HIGHLIGHTED.exec(pointers[0]!)![1]);
      };
      const initial = await session.untilScreen((screen) => highlightedRow(screen) !== undefined, "the picker drawn whole");
      const login = Number(/(\d+)\. \+ connect/.exec(initial)![1]);
      expect(login).toBeGreaterThan(30);
      expect(selected(initial)).toBe(1);
      if (rows === 60) {
        // The original tall rendering carries every row; no window markers or omissions at this size.
        expect(initial).not.toMatch(/select model · \d+/u);
        // Every vendor row, then the "↻ refresh model list" row, then the login row.
        for (let i = 1; i < login - 1; i += 1) expect(initial).toMatch(new RegExp(`[●○] ${i}\\. `, "u"));
        expect(initial).toContain(`${login - 1}. ↻ refresh model list`);
      }
      for (let i = 2; i <= login; i += 1) {
        const screen = await movePicker(session, DOWN, i - 1);
        expect(selected(screen)).toBe(i);
      }
      for (let i = login - 1; i >= 1; i -= 1) {
        const screen = await movePicker(session, "\u001b[A", i + 1);
        expect(selected(screen)).toBe(i);
      }
      await session.send(ESC);
    } finally {
      await session.close();
    }
  }, 600_000);
});
