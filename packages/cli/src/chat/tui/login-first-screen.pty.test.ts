import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Terminal } from "@xterm/headless";
import { afterAll, describe, expect, it } from "vitest";
import { SUBSCRIPTION_TERMS_NOTICE } from "../../auth-command.js";
import { oauthMethodToVendor } from "./auth-menu-offers.js";
import { OAUTH_PROVIDER_METHODS } from "./components/AuthOverlay.js";

/**
 * X03 (FR-01, audit run s11-tour-80): every login option on the first screen works inside the TUI.
 * Owner report (12-15): the login is easy to find and a browser login that waits can be seen and stopped.
 *
 * The real `omega chat`, from this source tree (tsx), in a real pseudo-terminal
 * (scripts/tui-e2e/screen_pty.py) on a brand-new machine: fresh HOME, OMEGA_HOME and OMEGA_BRAIN_DIR,
 * no key, no model. The browser is a LOCAL stub: `open` and `xdg-open` on the child's PATH only append
 * the address they were given to a file, so no browser starts and no provider is contacted. The output
 * is replayed in a headless terminal of the same size to read the screen.
 *
 * Before this fix, at 80x24: the first, highlighted row opened a browser (the Anthropic Console), and
 * "Log in with ChatGPT (Codex)" said it was opening the browser, then printed the terms notice
 * hard-wrapped at about 95 columns and "Refusing without acknowledgment. Re-run interactively, or use
 * `--api-key`." inside the interactive TUI, and the menu came back.
 */

const here = path.dirname(fileURLToPath(import.meta.url));
const CLI_ROOT = path.resolve(here, "../../..");
const ENTRY = path.join(CLI_ROOT, "src", "index.ts");
const DRIVER = path.join(CLI_ROOT, "scripts", "tui-e2e", "screen_pty.py");
const TSX_LOADER = createRequire(path.join(CLI_ROOT, "package.json")).resolve("tsx");
const CONSOLE_KEYS_URL = "https://platform.claude.com/settings/keys";
/** OpenRouter's quick-pick digit in the OAuth menu, read from the menu itself (its order changes as providers are added). */
const OPENROUTER_DIGIT = String(OAUTH_PROVIDER_METHODS.findIndex((entry) => oauthMethodToVendor(entry.method) === "openrouter") + 1);

const roots: string[] = [];
afterAll(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

interface Machine {
  readonly env: Record<string, string>;
  readonly work: string;
  readonly omegaHome: string;
  readonly browserLog: string;
}

function freshMachine(extraEnv: Record<string, string> = {}): Machine {
  const root = mkdtempSync(path.join(tmpdir(), "omega-login-pty-"));
  roots.push(root);
  const home = path.join(root, "home");
  const work = path.join(root, "work");
  const brain = path.join(root, "brain");
  const bin = path.join(root, "bin");
  const tmp = path.join(root, "tmp");
  for (const dir of [home, work, brain, bin, tmp]) mkdirSync(dir, { recursive: true });
  const browserLog = path.join(root, "browser.log");
  const stub = "#!/bin/sh\n# Browser stand-in: record the address, open nothing, contact nothing.\nprintf '%s\\n' \"$*\" >> \"$STUB_BROWSER_LOG\"\n";
  for (const name of ["open", "xdg-open"]) {
    writeFileSync(path.join(bin, name), stub);
    chmodSync(path.join(bin, name), 0o755);
  }
  const PATH = [bin, path.dirname(process.execPath), "/usr/bin", "/bin"].join(path.delimiter);
  const env: Record<string, string> = {
    PATH,
    HOME: home,
    OMEGA_HOME: path.join(home, ".omega"),
    OMEGA_BRAIN_DIR: brain,
    TMPDIR: `${tmp}/`,
    TERM: "xterm-256color",
    LANG: "en_US.UTF-8",
    STUB_BROWSER_LOG: browserLog,
    TSX_TSCONFIG_PATH: path.join(CLI_ROOT, "tsconfig.json"),
    // Loopback only: no catalog refresh, no update check, no local model server, no license server.
    OMEGA_MODELS_DEV_REFRESH: "0",
    OMEGA_NO_UPDATE_CHECK: "1",
    OLLAMA_HOST: "127.0.0.1:9",
    FUTURE_AGI_LICENSE_URL: "http://127.0.0.1:9",
    ...extraEnv,
  };
  // The stand-in is what the CLI's opener finds: never a real browser.
  const opener = process.platform === "darwin" ? "open" : "xdg-open";
  const found = spawnSync("/bin/sh", ["-c", `command -v ${opener}`], { encoding: "utf8", env: { PATH } }).stdout.trim();
  expect(found).toBe(path.join(bin, opener));
  return { env, work, omegaHome: env.OMEGA_HOME!, browserLog };
}

type Step = readonly [string, ...(string | number)[]];

interface Run {
  readonly ok: boolean;
  readonly failedWait: string | null;
  readonly marks: readonly number[];
  readonly raw: Buffer;
}

/** The directory-trust card every fresh directory asks first. Drive the real safe dismissal (Esc). */
const ANSWER_TRUST: readonly Step[] = [
  // The integrated launch asks directory trust before setup. Drive the real safe dismissal;
  // do not pre-populate a trust receipt or pass a flag that skips the first-run ceremony.
  ["wait", "Trust check: do you trust this folder?", 150], ["quiet", 0.8, 15], ["send", "\u001b"],
];

/** Fresh first screen: once trust is answered, the login menu opens by itself (no model, nothing saved). */
const OPEN_LOGIN_MENU: readonly Step[] = [
  ...ANSWER_TRUST,
  ["wait", "log in / add a provider", 60], ["quiet", 0.8, 15], ["sleep", 1],
];

function drive(machine: Machine, cols: number, rows: number, steps: readonly Step[], prefix: readonly Step[] = OPEN_LOGIN_MENU): Run {
  const spec = {
    argv: [process.execPath, "--import", pathToFileURL(TSX_LOADER).href, ENTRY, "chat"],
    cwd: machine.work,
    env: machine.env,
    cols,
    rows,
    steps: [...prefix, ...steps],
  };
  const result = spawnSync("python3", ["-I", DRIVER, JSON.stringify(spec)], { encoding: "utf8", timeout: 280_000, maxBuffer: 64 * 1024 * 1024 });
  const parsed = JSON.parse(result.stdout) as { ok: boolean; failedWait: string | null; marks: number[]; raw: string };
  return { ok: parsed.ok, failedWait: parsed.failedWait, marks: parsed.marks, raw: Buffer.from(parsed.raw, "base64") };
}

interface Screen {
  /** Every row the terminal holds, scrollback first. */
  readonly history: readonly string[];
  /** The rows on screen. */
  readonly viewport: readonly string[];
}

async function screenAt(raw: Buffer, cols: number, rows: number, upTo = raw.length): Promise<Screen> {
  const terminal = new Terminal({ cols, rows, scrollback: 5000, allowProposedApi: true });
  try {
    await new Promise<void>((resolve) => terminal.write(new Uint8Array(raw.subarray(0, upTo)), resolve));
    const buffer = terminal.buffer.active;
    const line = (i: number): string => buffer.getLine(i)?.translateToString(true) ?? "";
    return {
      history: Array.from({ length: buffer.length }, (_, i) => line(i)),
      viewport: Array.from({ length: rows }, (_, i) => line(buffer.baseY + i)),
    };
  } finally {
    terminal.dispose();
  }
}

/** Text with escape sequences removed and every run of whitespace (wrapping included) made one space. */
function plain(raw: Buffer): string {
  return raw.toString("utf8").replace(/\u001b\[[0-?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)|\u001b[()][0-9A-Za-z]|\u001b[=>78DEHMNOZc]/g, "");
}
function flat(text: string): string {
  return text.replace(/[│╭╮╰╯─]/g, " ").replace(/\s+/g, " ");
}

function browserCalls(machine: Machine): string[] {
  return existsSync(machine.browserLog) ? readFileSync(machine.browserLog, "utf8").split("\n").filter((l) => l.length > 0) : [];
}

function storedTermsAcknowledgment(machine: Machine): boolean {
  const file = path.join(machine.omegaHome, "connect.json");
  return existsSync(file) && (JSON.parse(readFileSync(file, "utf8")) as { tosAcknowledged?: boolean }).tosAcknowledged === true;
}

/** The vendors with a stored credential (none, on a machine where every login was stopped). */
function storedCredentialVendors(machine: Machine): string[] {
  const file = path.join(machine.omegaHome, "connect.json");
  if (!existsSync(file)) return [];
  const credentials = (JSON.parse(readFileSync(file, "utf8")) as { credentials?: Record<string, unknown> }).credentials ?? {};
  return Object.keys(credentials);
}

/**
 * The card's notice rows, borders removed. Checks the wrap is the terminal's: the words are the notice
 * in order, and no row breaks early (the next row's first word would not have fit on it).
 */
function expectNoticeWrappedToWidth(viewport: readonly string[], cols: number): void {
  const start = viewport.findIndex((row) => row.includes("⚠ ChatGPT-subscription login"));
  expect(start, viewport.join("\n")).toBeGreaterThanOrEqual(0);
  const rows: string[] = [];
  for (let i = start; i < viewport.length; i += 1) {
    const inner = viewport[i]!.replace(/^│ /, "").replace(/\s*│\s*$/, "");
    if (inner.trim().length === 0) break;
    rows.push(inner.trimEnd());
  }
  for (const row of viewport) expect(row.length).toBeLessThanOrEqual(cols);
  expect(rows.join(" ")).toBe(`⚠ ${SUBSCRIPTION_TERMS_NOTICE}`);
  const innerWidth = cols - 4; // the card's border and one cell of padding on each side
  for (let i = 0; i + 1 < rows.length; i += 1) {
    const nextWord = rows[i + 1]!.split(" ")[0]!;
    expect(rows[i]!.length + 1 + nextWord.length, `row ${i} breaks early at ${cols} columns:\n${rows.join("\n")}`).toBeGreaterThan(innerWidth);
  }
  expect(rows.length).toBeGreaterThan(1);
}

describe.skipIf(process.platform === "win32")("the first screen's login menu in a real terminal (X03, s11-tour-80)", () => {
  it("80x24: with no model the menu opens by itself after trust; 'Use an API key' is row 1 and highlighted; Enter opens the key entry and no browser", async () => {
    const machine = freshMachine();
    const run = drive(machine, 80, 24, [["mark"], ["send", "\r"], ["wait", "enter an API key", 30], ["quiet", 0.8, 15]]);
    expect(run.failedWait, plain(run.raw)).toBeNull();
    const menu = (await screenAt(run.raw, 80, 24, run.marks[2])).viewport.join("\n");
    expect(menu).toMatch(/▸ {2}1\. Use an API key\s/);
    const rows = ["1. Use an API key", "2. Sign in with a subscription / OAuth", "3. Sign in to the Anthropic Console", "4. Future AGI AI Gateway"];
    const at = rows.map((label) => menu.indexOf(label));
    expect(at.every((i) => i >= 0), menu).toBe(true);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
    expect(menu).not.toContain("Reuse existing login");
    expect(menu).toContain("paste a key from any supported model provider");
    expect(flat((await screenAt(run.raw, 80, 24, run.marks[2])).history.join("\n"))).toContain(
      "no AI model is connected yet — pick a way to connect one below (esc shows the setup guide instead).",
    );
    expect(browserCalls(machine)).toEqual([]);
  }, 300_000);

  it("80x24: Esc on that menu shows the setup guide; closing setup sticks, so the next launch opens neither and names /login", async () => {
    const machine = freshMachine();
    const first = drive(machine, 80, 24, [
      ["send", "\u001b"], ["wait", "how do you want to start", 30], ["quiet", 1, 15], ["sleep", 1],
      ["send", "\u001b"], ["wait", "won't auto-open again", 30], ["wait", "type a task, or /login to connect a model", 30], ["quiet", 0.8, 15],
    ]);
    expect(first.failedWait, plain(first.raw)).toBeNull();
    // The status bar is the bottom row with content (the row under it holds the cursor).
    const closed = (await screenAt(first.raw, 80, 24)).viewport.filter((row) => row.trim().length > 0);
    expect(closed.at(-1)).toContain("offline echo — /login to connect a model");

    const second = drive(machine, 80, 24, [["wait", "type a task, or /login to connect a model", 60], ["quiet", 1, 15], ["sleep", 1.5]], ANSWER_TRUST);
    expect(second.failedWait, plain(second.raw)).toBeNull();
    const relaunched = flat((await screenAt(second.raw, 80, 24)).history.join("\n"));
    expect(relaunched).not.toContain("log in / add a provider");
    expect(relaunched).not.toContain("how do you want to start");
    expect(browserCalls(machine)).toEqual([]);
  }, 600_000);

  it("80x24: a digit past the menu is typing, not a hidden sign-in", async () => {
    const machine = freshMachine();
    const run = drive(machine, 80, 24, [
      ["send", "7"], ["wait", "your typing is kept", 30], ["quiet", 0.8, 15],
      ["send", "\r"], ["wait", "Enter did not choose", 30], ["quiet", 0.8, 15]
    ]);
    expect(run.failedWait, plain(run.raw)).toBeNull();
    const history = flat((await screenAt(run.raw, 80, 24)).history.join("\n"));
    expect(history).not.toContain("subscription login terms");
    expect(history).not.toMatch(/opening your browser/i);
    expect(browserCalls(machine)).toEqual([]);
    expect(storedTermsAcknowledgment(machine)).toBe(false);
  }, 300_000);

  it("60x24: the four rows fit, reuse is not offered, and the digit past them opens nothing", async () => {
    const machine = freshMachine();
    const run = drive(machine, 60, 24, [
      ["send", "5"], ["wait", "your typing is kept", 30], ["quiet", 0.8, 15]
    ]);
    expect(run.failedWait, plain(run.raw)).toBeNull();
    const viewport = (await screenAt(run.raw, 60, 24)).viewport;
    for (const row of viewport) expect(row.length).toBeLessThanOrEqual(60);
    const all = flat(viewport.join("\n"));
    expect(all).toContain("1. Use an API key");
    expect(all).toContain("2. Sign in with a subscription / OAuth");
    expect(all).toContain("3. Sign in to the Anthropic Console");
    expect(all).toContain("4. Future AGI AI Gateway");
    expect(all).not.toMatch(/Reuse existing login|subscription login terms/);
    expect(browserCalls(machine)).toEqual([]);
    expect(storedTermsAcknowledgment(machine)).toBe(false);
  }, 300_000);

  it("80x24: the Anthropic Console row (the Claude route since D1) opens the Console page (stubbed) and then the key entry", async () => {
    const machine = freshMachine();
    const run = drive(machine, 80, 24, [["send", "3"], ["wait", "enter an API key", 30], ["quiet", 0.8, 15]]);
    expect(run.failedWait, plain(run.raw)).toBeNull();
    const history = flat((await screenAt(run.raw, 80, 24)).history.join("\n"));
    expect(history).toContain(`opening ${CONSOLE_KEYS_URL} in your browser — sign in there, create an API key (metered), then paste it below.`);
    expect(browserCalls(machine)).toEqual([CONSOLE_KEYS_URL]);
    expect(plain(run.raw)).not.toContain("Re-run interactively");
  }, 300_000);

  it("80x24: a browser login shows that it is waiting; Esc stops it, /login cancel stops the next, and nothing is stored", async () => {
    expect(Number(OPENROUTER_DIGIT)).toBeGreaterThan(0);
    // A desktop session on Linux too (DISPLAY set), so the browser flow runs rather than the headless one. OpenRouter's
    // callback port is the OS's choice, so this never contends for a pinned port; no callback ever arrives, so no
    // request leaves the machine.
    const machine = freshMachine({ DISPLAY: ":99" });
    const run = drive(machine, 80, 24, [
      // From the menu that opened by itself: Subscription / OAuth → OpenRouter → acknowledge the terms. The provider
      // list is taller than 24 rows can show with the transcript above it, so the waits read its footer, not its title.
      ["send", "2"], ["wait", "enter choose · esc back", 30], ["quiet", 0.8, 15],
      ["send", OPENROUTER_DIGIT], ["wait", "subscription login terms", 30], ["quiet", 0.8, 15],
      ["send", "y"], ["wait", "waiting for OpenRouter browser login", 60], ["wait", "esc cancel", 10], ["sleep", 2.5], ["mark"],
      // Esc stops it; the setup guide, which stood aside while it waited, comes back.
      // (The wait reads the stream, so it names only the part of the line that fits before the terminal wraps it.)
      ["send", "\u001b"], ["wait", "OpenRouter browser login cancelled — closed the sign-in listener", 30],
      ["wait", "how do you want to start", 30], ["sleep", 1.5], ["mark"],
      // Close setup, then /login again: the slot is free (no "already waiting"), and /login cancel stops it.
      ["send", "\u001b"], ["wait", "won't auto-open again", 30], ["wait", "type a task, or /login to connect a model", 30], ["quiet", 0.8, 15],
      ["send", "/login"], ["sleep", 1], ["send", "\r"], ["wait", "log in / add a provider", 30], ["quiet", 0.8, 15],
      ["send", "2"], ["wait", "enter choose · esc back", 30], ["quiet", 0.8, 15],
      ["send", OPENROUTER_DIGIT], ["wait", "waiting for OpenRouter browser login", 60], ["sleep", 1.5],
      ["send", "/login cancel"], ["sleep", 1], ["send", "\r"], ["wait", "OpenRouter browser login cancelled", 30], ["sleep", 1.5], ["mark"],
    ]);
    expect(run.failedWait, plain(run.raw)).toBeNull();
    // marks: one per wait and per mark step, in order (2 for the prefix); the three marks are entries 6, 9 and 16.
    expect(run.marks).toHaveLength(17);
    const [waitingAt, setupBackAt, finalAt] = [run.marks[6], run.marks[9], run.marks[16]];
    const waiting = (await screenAt(run.raw, 80, 24, waitingAt)).viewport.join("\n");
    expect(waiting).toMatch(/◌ waiting for OpenRouter browser login · 0:0[1-9] · esc cancel/u);
    expect(waiting).not.toContain("how do you want to start");
    const setupBack = (await screenAt(run.raw, 80, 24, setupBackAt)).viewport.join("\n");
    expect(setupBack).not.toContain("◌ waiting for");
    const final = await screenAt(run.raw, 80, 24, finalAt);
    expect(final.viewport.join("\n")).not.toContain("◌ waiting for");
    const history = flat(final.history.join("\n"));
    expect(history.split("OpenRouter browser login cancelled").length - 1).toBe(2);
    expect(history).toContain(
      "OpenRouter browser login cancelled — closed the sign-in listener; nothing was stored. /login to start again.",
    );
    expect(history).not.toMatch(/already waiting|OAuth login failed/);
    // Two sign-ins, each to OpenRouter with a loopback callback: the first slot was freed by the cancel.
    const calls = browserCalls(machine);
    expect(calls).toHaveLength(2);
    for (const url of calls) {
      expect(new URL(url).origin).toBe("https://openrouter.ai");
      expect(new URL(new URL(url).searchParams.get("callback_url")!).hostname).toBe("127.0.0.1");
    }
    expect(storedTermsAcknowledgment(machine)).toBe(true);
    expect(storedCredentialVendors(machine)).toEqual([]);
  }, 300_000);
});
