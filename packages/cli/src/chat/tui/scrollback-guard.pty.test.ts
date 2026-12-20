import { EventEmitter } from "node:events";
import { createElement } from "react";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";

/**
 * X01 (ROB-04, FR-09, LOOP-01) — the terminal-level guard: no live frame may reach the terminal's height.
 *
 * Ink repaints its live region by erasing as many rows as it last painted, and once a frame is as tall as
 * the terminal it falls back to `ESC[2J ESC[3J ESC[H` plus the whole transcript: the screen AND the
 * scrollback are wiped, the user's earlier shell output is gone for good, and the next erase lands on a row
 * the transcript already committed. This file drives the real App through a TTY-shaped stdout into a
 * headless xterm of the same size (the bytes a real terminal would receive), with 60 lines of earlier shell
 * output above it, at 100x18 (a tmux or IDE split), 80x24 and 60x20, and opens what used to wipe it: the
 * slash menu, `/help`, the `/model` picker and a pick in it, a draft taller than the terminal, and edit,
 * write and `rm` approval cards. A frame still taller than the terminal keeps its bottom: the line being
 * typed, the composer's hints and the status bar.
 *
 * Ink paints no live region at all when it believes it runs in CI (`is-in-ci`, read once at import), which
 * would make this test vacuous on a CI runner. Pin it off for this file before Ink loads.
 */
const savedCiEnv = vi.hoisted(() => {
  const saved = { CI: process.env.CI, CONTINUOUS_INTEGRATION: process.env.CONTINUOUS_INTEGRATION };
  process.env.CI = "false";
  process.env.CONTINUOUS_INTEGRATION = "false";
  return saved;
});

vi.mock("../reusable-login.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../reusable-login.js")>()),
  detectReusableLogins: () => [],
}));

import { render as inkRender } from "ink";
import { Terminal } from "@xterm/headless";
import { ChatApp } from "./App.js";
import type { ChatTuiController, TuiApprovalRequest, TuiEventHandlers, TuiModelOption, TuiStatus } from "./types.js";

afterAll(() => {
  for (const [key, value] of Object.entries(savedCiEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

const ESC = String.fromCharCode(27);
/** Ink's clear-terminal sequence erases the scrollback with this one. */
const CLEAR_SCROLLBACK = `${ESC}[3J`;
const PRE_LINE = "PRE-EXISTING SHELL LINE";
const PRE_LINES = 60;
const MARKER = "earlier transcript line — must survive every overlay";

/** A TTY-shaped stdout that feeds every byte Ink writes into a headless terminal of the same size. */
class TerminalStdout extends EventEmitter {
  readonly isTTY = true;
  written = "";
  constructor(readonly columns: number, readonly rows: number, private readonly terminal: Terminal) {
    super();
  }
  write = (chunk: string): boolean => {
    this.written += chunk;
    this.terminal.write(chunk);
    return true;
  };
}

/** A TTY-shaped stdin the test types into: Ink pulls each chunk with `read()` after a `readable` event. */
class KeyStdin extends EventEmitter {
  readonly isTTY = true;
  private pending: string | null = null;
  setRawMode(): void {}
  setEncoding(): void {}
  ref(): void {}
  unref(): void {}
  resume(): void {}
  pause(): void {}
  read(): string | null {
    const chunk = this.pending;
    this.pending = null;
    return chunk;
  }
  type(chunk: string): void {
    this.pending = chunk;
    this.emit("readable");
  }
}

const STATUS: TuiStatus = {
  model: "sim-model", branch: "main", sandbox: true, turn: 0, inputTokens: 0, outputTokens: 0,
  costUsd: 0, costPriced: false, bgTasks: 0, busy: false, statusLabel: "ready"
};

/** 35 providers, as many as the real `/model` list: the picker is taller than every size here. */
const MODEL_OPTIONS: readonly TuiModelOption[] = Array.from({ length: 35 }, (_, i) => ({
  vendor: `vendor-${i + 1}`,
  label: `Provider ${i + 1}`,
  defaultModel: `model-${i + 1}`,
  configured: i < 3,
  via: i < 3 ? "env" : "none"
}));

/** The audit's `#edit` card: a one-line change inside a 5-line file (a file edit, workspace-contained). */
const EDIT_CARD: TuiApprovalRequest = {
  id: "edit-1", command: "edit notes.md", risk: "high", factor: "file_edit", kind: "file_edit",
  detail: ["@@ -1,5 +1,5 @@", " # Notes", " ", " project: demo", "-status: draft", "+status: ready for review", " owner: team"].join("\n"),
  allowedDecisions: ["deny", "once"], workspaceContained: true, fromLocalGate: true
};
/** The audit's `#bigwrite`: a 5-line file rewritten as 60 lines. */
const WRITE_CARD: TuiApprovalRequest = {
  id: "write-1", command: "write src/app.py", risk: "high", factor: "file_edit", kind: "file_edit",
  detail: ["@@ -1,5 +1,60 @@", ...Array.from({ length: 5 }, (_, i) => `-old line ${i + 1}`), ...Array.from({ length: 60 }, (_, i) => `+def step_${i + 1}(x): return x + ${i + 1}`)].join("\n"),
  allowedDecisions: ["deny", "once"], workspaceContained: true, fromLocalGate: true
};
const RM_CARD: TuiApprovalRequest = {
  id: "rm-1", command: "rm -rf build", risk: "high", factor: "destructive shell command",
  detail: "removes the build directory and everything in it"
};

const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

function bufferText(terminal: Terminal): string {
  const buffer = terminal.buffer.active;
  return Array.from({ length: buffer.length }, (_, i) => buffer.getLine(i)?.translateToString(true) ?? "").join("\n");
}

function viewport(terminal: Terminal): string {
  const buffer = terminal.buffer.active;
  return Array.from({ length: terminal.rows }, (_, i) => buffer.getLine(buffer.baseY + i)?.translateToString(true) ?? "").join("\n");
}

const count = (text: string, needle: string): number => text.split(needle).length - 1;

/** The last non-blank row on screen: the status bar, when nothing has cut the bottom of the frame. */
const lastRow = (screen: string): string => screen.split("\n").filter((line) => line.trim().length > 0).at(-1) ?? "";

interface Harness {
  readonly terminal: Terminal;
  readonly stdout: TerminalStdout;
  readonly stdin: KeyStdin;
  readonly handlers: () => TuiEventHandlers;
}

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

/** Mount the App under 60 lines of earlier shell output, with a system line already in the transcript. */
async function mountApp(columns: number, rows: number): Promise<Harness> {
  const terminal = new Terminal({ cols: columns, rows, scrollback: 5000, allowProposedApi: true, convertEol: true });
  await new Promise<void>((resolve) => {
    terminal.write(Array.from({ length: PRE_LINES }, (_, i) => `${PRE_LINE} ${i + 1}\n`).join(""), resolve);
  });
  const stdout = new TerminalStdout(columns, rows, terminal);
  const stdin = new KeyStdin();
  let handlers: TuiEventHandlers | undefined;
  const controller: ChatTuiController = {
    start(h) {
      handlers = h;
      h.onModelOptions(MODEL_OPTIONS);
      h.onStatus({ statusLabel: "ready", busy: false });
    },
    stop() { handlers = undefined; },
    submit() {},
    interrupt() {},
    resolveApproval(id) { handlers?.onApprovalResolved?.(id); },
    selectModel() {},
  };
  const instance = inkRender(
    createElement(ChatApp, {
      controller,
      initialStatus: STATUS,
      columns,
      rows,
      keymapStore: { load: () => ({}), save: () => {} },
      detectReusableLogins: () => [],
    }),
    { stdout: stdout as unknown as NodeJS.WriteStream, stdin: stdin as unknown as NodeJS.ReadStream, stderr: stdout as unknown as NodeJS.WriteStream, exitOnCtrlC: false, patchConsole: false }
  );
  cleanups.push(() => { instance.unmount(); instance.cleanup(); terminal.dispose(); });
  await vi.waitFor(() => expect(bufferText(terminal)).toContain("type a task"), { timeout: 10_000 });
  handlers!.onMessage({ id: "marker", role: "system", text: MARKER });
  await vi.waitFor(() => expect(bufferText(terminal)).toContain(MARKER), { timeout: 10_000 });
  await pause(80);
  return { terminal, stdout, stdin, handlers: () => handlers! };
}

/** Type `keys` one chunk at a time, the way a person does. */
async function press(harness: Harness, ...keys: string[]): Promise<void> {
  for (const key of keys) {
    harness.stdin.type(key);
    await pause(70);
  }
}

/** Nothing has wiped the scrollback, and every earlier line is still in the terminal, once each. */
async function expectIntact(harness: Harness, step: string): Promise<void> {
  await new Promise<void>((resolve) => harness.terminal.write("", resolve));
  const text = bufferText(harness.terminal);
  expect.soft(count(harness.stdout.written, CLEAR_SCROLLBACK), `${step}: Ink cleared the scrollback\n${viewport(harness.terminal)}`).toBe(0);
  expect.soft(count(text, PRE_LINE), `${step}: earlier shell output lost`).toBe(PRE_LINES);
  expect.soft(text, `${step}: the previous transcript line was erased`).toContain(MARKER);
}

const SIZES: readonly (readonly [number, number])[] = [[100, 18], [80, 24], [60, 20]];

describe("no live frame reaches the terminal height (X01: ROB-04, FR-09, LOOP-01)", () => {
  for (const [columns, rows] of SIZES) {
    it(`the slash menu, a typed command and /help keep the scrollback at ${columns}x${rows}`, async () => {
      const harness = await mountApp(columns, rows);
      await press(harness, "/");
      await vi.waitFor(() => expect(viewport(harness.terminal), "the slash menu is open").toMatch(/↓ \d+ more/), { timeout: 5_000 });
      await pause(150);
      const menu = viewport(harness.terminal);
      // The whole menu is on screen: its top border, the group tabs right under it (a bare "/" opens on
      // Essentials), the first row, its footer, the composer.
      expect(menu, "the menu's top was cut").toMatch(/╭─+╮\n│ \[Essentials \d+\][^\n]*\n│ ▸ \/help/u);
      // Its footer: with the group keys named, 60 columns fit only the short form (`Esc`, not `Esc close`).
      expect(menu, "the menu's footer was cut").toMatch(/│ +↑↓ .*· Esc( close)? · \/help all +│/u);
      expect(menu).toMatch(/│ › \//u);
      expect(lastRow(menu), "the status bar was cut").toContain(STATUS.model);
      await expectIntact(harness, "slash menu");
      await press(harness, "h", "e");
      await pause(150);
      await expectIntact(harness, "typing /he");
      await press(harness, "l", "p", "\r");
      await pause(300);
      await expectIntact(harness, "/help");
    }, 30_000);

    it(`opening /model, picking a provider and leaving keep the scrollback and the transcript at ${columns}x${rows}`, async () => {
      const harness = await mountApp(columns, rows);
      await press(harness, "/", "m", "o", "d", "e", "l");
      await press(harness, "\r");
      // 35 providers are taller than every size here: the frame keeps its BOTTOM, so the picker's last row,
      // its key line and the status bar are on screen (its first rows are what is not painted).
      await vi.waitFor(() => expect(viewport(harness.terminal), "the picker is open").toContain("+ connect another provider"), { timeout: 5_000 });
      await pause(150);
      const picker = viewport(harness.terminal);
      expect(picker, "the picker's key line was cut").toContain("esc cancel");
      expect(lastRow(picker), "the status bar was cut").toContain(STATUS.model);
      await expectIntact(harness, "/model open");
      await press(harness, ...Array.from({ length: 17 }, () => `${ESC}[B`));
      await press(harness, "\r");
      await pause(250);
      await press(harness, "\r");
      await pause(250);
      await press(harness, ESC);
      await pause(200);
      await press(harness, ESC);
      await pause(300);
      await expectIntact(harness, "/model pick");
    }, 30_000);

    it(`a draft taller than the terminal keeps the line being typed, the composer's hints and the status bar at ${columns}x${rows}`, async () => {
      const harness = await mountApp(columns, rows);
      // `\` then Enter continues the draft on a new line: rows + 7 lines, then the line being typed.
      for (let line = 1; line <= rows + 7; line += 1) {
        await press(harness, `draft line ${line} \\`, "\r");
      }
      await press(harness, "LASTLINE");
      await vi.waitFor(() => expect(bufferText(harness.terminal), "the draft was typed").toContain("LASTLINE"), { timeout: 5_000 });
      await pause(150);
      const screen = viewport(harness.terminal);
      expect(screen, "the line being typed was cut").toContain("LASTLINE");
      expect(screen, "the composer's key hints were cut").toContain("⏎ send");
      expect(lastRow(screen), "the status bar was cut").toContain(STATUS.model);
      // What gives way is the top of the draft, not its end.
      expect(screen).toContain(`draft line ${rows + 7} `);
      expect(screen).not.toContain("draft line 1 ");
      await expectIntact(harness, "tall draft");
    }, 30_000);

    it(`edit, write and rm approval cards keep the scrollback at ${columns}x${rows}`, async () => {
      const harness = await mountApp(columns, rows);
      for (const card of [EDIT_CARD, WRITE_CARD, RM_CARD]) {
        harness.handlers().onApproval(card);
        await vi.waitFor(() => expect(viewport(harness.terminal), `${card.id} is up`).toContain(card.command), { timeout: 5_000 });
        // The wait line appears after a second and the card repaints every second after it.
        await vi.waitFor(() => expect(viewport(harness.terminal), `${card.id}: the wait line`).toMatch(/waiting \d+s/u), { timeout: 5_000 });
        await pause(300);
        const screen = viewport(harness.terminal);
        // The whole card is on screen: its headline, what it changes, and its answers.
        expect(screen, `${card.id}: the headline was cut`).toMatch(/Omega wants to|Approval required/u);
        expect(screen, `${card.id}: the answers were cut`).toContain("esc deny");
        expect(lastRow(screen), `${card.id}: the status bar was cut`).toContain(STATUS.model);
        if (card === EDIT_CARD) expect(screen).toContain("+status: ready for review");
        if (card === WRITE_CARD) expect(screen).toMatch(/changed lines hidden/u);
        await expectIntact(harness, `${card.id} card`);
        await press(harness, ESC);
        await pause(250);
      }
      await expectIntact(harness, "after the cards");
    }, 30_000);
  }
});
