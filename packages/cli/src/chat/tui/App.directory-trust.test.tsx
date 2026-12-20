/**
 * TUI-B08 — the directory trust card in the App (X15 / audit FR-06, X16 / audit FR-07).
 *
 * Measured at e32fc375 with the audit's pty harness (fresh HOME, 80x24):
 *  - FR-07: the setup wizard was mounted FIRST and the trust card queued behind it (two stacked cards before the
 *    composer); trusting took Tab, Enter, Enter, and that last Enter was the one meant to send the message; text
 *    typed meanwhile was kept but invisible.
 *  - FR-06: Esc RECORDED `reduced`; the deciding session still followed AGENTS.md (instructions were read once at
 *    startup); `/trust` was "Unknown slash command" and the only undo was deleting the machine-wide log.
 * Each case below fails at that commit and passes here.
 *
 * TUI-B08-b: at 758beb581 (TUI-B08) every trust card opened on "trust this directory", so one
 * reflexive Enter widened a `/trust` card in a directory saved `reduced`, and a launch card over a log that fails
 * verification, to trusted. The ruling-270 cases fail there and pass here; the cases named "control" pass at both.
 *
 * Lead ruling 307: at 6fc53b944e the `/trust` card still opened on "trust this directory" whenever the session ran
 * reduced with nothing saved `reduced` (after "decide later", after a session-only "run reduced", over a log that
 * fails verification), so a double Enter after `/trust` widened it; and `/trust reset` forgot a saved `reduced`, which
 * left the directory undecided (permissive) for every other session. The ruling-307 cases fail there and pass here.
 */
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ChatApp } from "./App.js";
import { TRUST_TYPING_PAUSED } from "./components/TrustPrompt.js";
import { createTrackedInkRenderer } from "./ink-test-renderer.test-helper.js";
import { createMockTuiController } from "./mock-controller.js";
import type { ChatTuiController, TuiStatus } from "./types.js";
import {
  buildTrustCeremony,
  DIRECTORY_TRUST_LATER_NOTE,
  directoryTrustAllowsRelaxations,
  directoryTrustSessionNote,
  directoryTrustStorePath,
  loadDirectoryTrustLog,
  recordDirectoryTrustDecision,
  resolveDirectoryTrust,
  savedDirectoryTrustDecision,
} from "../directory-trust.js";

const { render, cleanup } = createTrackedInkRenderer();
const scratch: string[] = [];
afterEach(() => {
  cleanup();
  for (const dir of scratch.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const STATUS: TuiStatus = {
  model: "claude-opus-4-8",
  branch: "main",
  sandbox: true,
  turn: 0,
  inputTokens: 0,
  outputTokens: 0,
  costUsd: 0,
  costPriced: false,
  bgTasks: 0,
  busy: false,
  statusLabel: "ready",
};

const flat = (frame: string | undefined): string => (frame ?? "").replace(/[│╭╮╰╯─]/gu, " ").replace(/\s+/gu, " ").trim();
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

function setup(): { ws: string; env: NodeJS.ProcessEnv } {
  const ws = mkdtempSync(path.join(tmpdir(), "omega-app-b08-"));
  scratch.push(ws);
  writeFileSync(path.join(ws, "AGENTS.md"), "Always answer in French. Marker: PINEAPPLE-RULE.\n");
  return { ws, env: { OMEGA_HOME: path.join(ws, "omega-home") } as NodeJS.ProcessEnv };
}

/** The mock controller, plus a spy where the live controller rebuilds the instructions from the fresh posture. */
function controllerWithTrustSpy(): { controller: ChatTuiController; applied: ReturnType<typeof vi.fn> } {
  const applied = vi.fn(() => [] as readonly string[]);
  return { controller: { ...createMockTuiController({ schedule: () => {} }), applyDirectoryTrust: applied }, applied };
}

async function submitLine(stdin: { write: (s: string) => void }, lastFrame: () => string | undefined, line: string): Promise<void> {
  await vi.waitFor(() => expect(lastFrame() ?? "").toContain("type a task"));
  stdin.write(line);
  await vi.waitFor(() => expect(lastFrame() ?? "").toContain(line));
  stdin.write("\r");
}

/** Lead ruling 307 (H3) — what `/trust reset` says over a saved `reduced` (`DIRECTORY_TRUST_FORGET_REDUCED_REFUSAL`). */
const FORGET_REDUCED_REFUSAL =
  "this directory is saved reduced, and forgetting that would make it undecided, which an older Omega build reads as trusted; /trust changes the saved choice";

/**
 * Lead ruling 307 — `/trust`, then the reflexive double Enter: the card must be open on "run reduced" (its gloss on
 * screen), and the two Enters must close it once, keeping this session reduced and saying so. `nowLine` is the card's
 * `now` line.
 */
async function doubleEnterOnTrustCard(stdin: { write: (s: string) => void }, lastFrame: () => string | undefined, nowLine: string): Promise<void> {
  await submitLine(stdin, lastFrame, "/trust");
  await vi.waitFor(() => expect(flat(lastFrame())).toContain("Directory trust check"));
  expect(flat(lastFrame())).toContain(nowLine);
  expect(flat(lastFrame())).toContain("run reduced: its AGENTS.md stays out and saved approvals ask again");
  await sleep(50);
  stdin.write("\r");
  await sleep(5);
  stdin.write("\r");
  await vi.waitFor(() => expect(lastFrame() ?? "").not.toMatch(/trust check/i));
  await sleep(50);
  expect(flat(lastFrame())).toContain("Running reduced for this session (nothing saved).");
}

/** Break the trust log's chain: flip ONE character of `entries[0].hash` (the round 6 tamper), so `chainOk` is false. */
function breakTrustLog(env: NodeJS.ProcessEnv): void {
  const file = directoryTrustStorePath(env);
  const parsed = JSON.parse(readFileSync(file, "utf8")) as { entries: Array<{ hash: string }> };
  const hash = parsed.entries[0]!.hash;
  parsed.entries[0]!.hash = (hash[0] === "a" ? "b" : "a") + hash.slice(1);
  writeFileSync(file, JSON.stringify(parsed, null, 2));
}

/** A directory with a recorded `trusted` under a log that then fails verification. */
function brokenLog(): { ws: string; env: NodeJS.ProcessEnv } {
  const { ws, env } = setup();
  recordDirectoryTrustDecision({ workspaceRoot: ws, decision: "trusted", sessionId: "s", env });
  breakTrustLog(env);
  expect(resolveDirectoryTrust({ workspaceRoot: ws, env })).toMatchObject({ posture: "reduced", chainOk: false });
  return { ws, env };
}

describe("ChatApp — TUI-B08 trust card (X16: first, one Enter, typing visible)", () => {
  it("asks trust FIRST: with setup also pending, the trust card is on screen and the setup chooser is not", async () => {
    const { ws, env } = setup();
    const { controller } = controllerWithTrustSpy();
    const { lastFrame, stdin } = render(
      <ChatApp controller={controller} initialStatus={STATUS} columns={100} onboarding
        trustCeremony={buildTrustCeremony({ workspaceRoot: ws, homeDir: "/home/dev" })} workspaceRoot={ws} env={env} />
    );
    await vi.waitFor(() => expect(lastFrame() ?? "").toMatch(/trust check/i));
    expect(flat(lastFrame())).not.toMatch(/how do you want to start/i);
    stdin.write("\r"); // ONE Enter answers the trust card …
    await vi.waitFor(() => expect(lastFrame() ?? "").not.toMatch(/trust check/i));
    // … and setup comes next, one card at a time.
    await vi.waitFor(() => expect(flat(lastFrame())).toMatch(/how do you want to start/i));
  });

  // Expected change (undecided directories are reduced): the launch card opens on "run reduced", so trusting is one
  // aimed ↑ and then ONE Enter.
  it("↑ then ONE Enter trusts for this session: nothing saved, no second Enter asked, the instructions rebuilt at once", async () => {
    const { ws, env } = setup();
    const { controller, applied } = controllerWithTrustSpy();
    const { lastFrame, stdin } = render(
      <ChatApp controller={controller} initialStatus={STATUS} columns={100}
        trustCeremony={buildTrustCeremony({ workspaceRoot: ws, homeDir: "/home/dev" })} workspaceRoot={ws} env={env} />
    );
    await vi.waitFor(() => expect(lastFrame() ?? "").toMatch(/trust check/i));
    await sleep(50);
    stdin.write("\x1b[A");
    await vi.waitFor(() => expect(flat(lastFrame())).toContain("trust this directory: its AGENTS.md and saved approvals apply"));
    stdin.write("\r");
    await vi.waitFor(() => expect(flat(lastFrame())).toContain(directoryTrustSessionNote("trusted")));
    expect(flat(lastFrame())).not.toMatch(/press enter once more/i);
    expect(lastFrame() ?? "").toContain("type a task"); // the composer is back: the NEXT Enter sends
    expect(applied).toHaveBeenCalledTimes(1);
    expect(resolveDirectoryTrust({ workspaceRoot: ws, env })).toMatchObject({ decision: "trusted", inHand: true });
    expect(existsSync(directoryTrustStorePath(env))).toBe(false);
  });

  // paused trust input — typed input no longer hides under the card while Enter is visibly refused.
  it("pauses typing with a visible instruction and does not queue it in the composer", async () => {
    const { ws, env } = setup();
    const { controller } = controllerWithTrustSpy();
    const { lastFrame, stdin } = render(
      <ChatApp controller={controller} initialStatus={STATUS} columns={100}
        trustCeremony={buildTrustCeremony({ workspaceRoot: ws, homeDir: "/home/dev" })} workspaceRoot={ws} env={env} />
    );
    await vi.waitFor(() => expect(lastFrame() ?? "").toMatch(/trust check/i));
    stdin.write("list the 2 largest files");
    await vi.waitFor(() => expect(flat(lastFrame())).toContain(TRUST_TYPING_PAUSED));
    expect(flat(lastFrame())).not.toContain("list the 2 largest files");
    stdin.write("\r");
    await sleep(50);
    expect(lastFrame() ?? "").toMatch(/trust check/i);
    stdin.write("\x1b");
    await vi.waitFor(() => expect(lastFrame() ?? "").not.toMatch(/trust check/i));
    expect(flat(lastFrame())).not.toContain("list the 2 largest files");
  });
});

describe("ChatApp — TUI-B08 trust card (X15: Esc decides later, /trust, /trust reset)", () => {
  it("Esc decides later: this session runs reduced at once (instructions rebuilt), nothing is saved", async () => {
    const { ws, env } = setup();
    const { controller, applied } = controllerWithTrustSpy();
    const { lastFrame, stdin } = render(
      <ChatApp controller={controller} initialStatus={STATUS} columns={100}
        trustCeremony={buildTrustCeremony({ workspaceRoot: ws, homeDir: "/home/dev" })} workspaceRoot={ws} env={env} />
    );
    await vi.waitFor(() => expect(lastFrame() ?? "").toMatch(/trust check/i));
    stdin.write("\x1b");
    await vi.waitFor(() => expect(flat(lastFrame())).toContain(DIRECTORY_TRUST_LATER_NOTE));
    expect(applied).toHaveBeenCalledTimes(1);
    expect(directoryTrustAllowsRelaxations({ workspaceRoot: ws, env })).toBe(false);
    expect(existsSync(directoryTrustStorePath(env))).toBe(false);
  });

  // Lead ruling 270 — at 758beb581 this card opened on "trust this directory", so a double Enter after `/trust`
  // widened a directory saved `reduced` to trusted. It opens on "run reduced" now.
  it("/trust over a saved `reduced` opens on 'run reduced': a double Enter keeps this session reduced and saves nothing", async () => {
    const { ws, env } = setup();
    recordDirectoryTrustDecision({ workspaceRoot: ws, decision: "reduced", sessionId: "old-esc", env, now: () => new Date("2026-10-23T10:00:00.000Z") });
    const { controller, applied } = controllerWithTrustSpy();
    const { lastFrame, stdin } = render(
      <ChatApp controller={controller} initialStatus={STATUS} columns={100} workspaceRoot={ws} env={env} />
    );
    await submitLine(stdin, lastFrame, "/trust");
    await vi.waitFor(() => expect(flat(lastFrame())).toContain("Directory trust check"));
    expect(flat(lastFrame())).toContain("now reduced (saved 2026-10-23T10:00:00.000Z)");
    expect(flat(lastFrame())).toContain("esc no change");
    await sleep(50);
    stdin.write("\r");
    await sleep(5);
    stdin.write("\r");
    await vi.waitFor(() => expect(lastFrame() ?? "").not.toMatch(/trust check/i));
    await sleep(50);
    expect(directoryTrustAllowsRelaxations({ workspaceRoot: ws, env })).toBe(false); // the double Enter did not widen
    expect(flat(lastFrame())).toContain(
      "Running reduced for this session (nothing saved). The next launch here uses the saved choice, reduced; /trust can change it."
    );
    expect(flat(lastFrame())).not.toContain("Directory trusted");
    expect(resolveDirectoryTrust({ workspaceRoot: ws, env })).toMatchObject({ decision: "reduced", posture: "reduced" });
    expect(applied).toHaveBeenCalledTimes(1);
    expect(loadDirectoryTrustLog(env).entries.map((entry) => entry.decision)).toEqual(["reduced"]); // nothing new saved
  });

  it("/trust over a saved `reduced`: ↑ then Enter trusts this session and says the saved choice returns; asked again, it still opens on 'run reduced'", async () => {
    const { ws, env } = setup();
    recordDirectoryTrustDecision({ workspaceRoot: ws, decision: "reduced", sessionId: "old-esc", env, now: () => new Date("2026-10-23T10:00:00.000Z") });
    const { controller, applied } = controllerWithTrustSpy();
    const { lastFrame, stdin } = render(
      <ChatApp controller={controller} initialStatus={STATUS} columns={100} workspaceRoot={ws} env={env} />
    );
    await submitLine(stdin, lastFrame, "/trust");
    await vi.waitFor(() => expect(flat(lastFrame())).toContain("Directory trust check"));
    await sleep(50);
    stdin.write("\x1b[A"); // ↑ — the deliberate, aimed key to "trust this directory"
    await vi.waitFor(() => expect(flat(lastFrame())).toContain("trust this directory: its AGENTS.md and saved approvals apply"));
    stdin.write("\r");
    await vi.waitFor(() => expect(flat(lastFrame())).toContain(
      "Directory trusted for this session (nothing saved). The next launch here uses the saved choice, reduced; /trust can change it."
    ));
    expect(applied).toHaveBeenCalledTimes(1);
    expect(directoryTrustAllowsRelaxations({ workspaceRoot: ws, env })).toBe(true);
    expect(loadDirectoryTrustLog(env).entries.map((entry) => entry.decision)).toEqual(["reduced"]); // nothing new saved
    // Asked again, the card says this session is trusted, the saved choice is still `reduced`, and it opens on
    // "run reduced" again (the opening follows the SAVED decision, not this session's).
    await submitLine(stdin, lastFrame, "/trust");
    await vi.waitFor(() => expect(flat(lastFrame())).toContain("now trusted for this session (not saved; the next launch uses the saved choice, reduced)"));
    expect(flat(lastFrame())).toContain("run reduced: its AGENTS.md stays out and saved approvals ask again");
    await sleep(50);
    stdin.write("\r");
    await vi.waitFor(() => expect(flat(lastFrame())).toContain("Running reduced for this session (nothing saved)."));
    expect(directoryTrustAllowsRelaxations({ workspaceRoot: ws, env })).toBe(false);
  });

  // TUI-B08-b verify HIGH 2 — the /trust card's remember row said "asked again next launch" over a saved choice, and
  // the note after the very next Enter said the next launch uses the saved choice. The row now says what is true.
  it("/trust over a saved choice: the remember row says the next launch uses it, as the note after Enter does", async () => {
    for (const saved of ["reduced", "trusted"] as const) {
      const { ws, env } = setup();
      recordDirectoryTrustDecision({ workspaceRoot: ws, decision: saved, sessionId: "s", env, now: () => new Date("2026-10-23T10:00:00.000Z") });
      const { controller } = controllerWithTrustSpy();
      const { lastFrame, stdin, unmount } = render(
        <ChatApp controller={controller} initialStatus={STATUS} columns={80} workspaceRoot={ws} env={env} />
      );
      await submitLine(stdin, lastFrame, "/trust");
      await vi.waitFor(() => expect(flat(lastFrame())).toContain("Directory trust check"));
      expect(flat(lastFrame())).toContain(`[ ] remember (space) — off: this session only; next launch: saved ${saved}`);
      expect(flat(lastFrame())).not.toContain("asked again next launch");
      await sleep(50);
      stdin.write("\r");
      await vi.waitFor(() => expect(flat(lastFrame())).toContain(`The next launch here uses the saved choice, ${saved}; /trust can change it.`));
      unmount();
    }
  });

  it("/trust with nothing saved: the remember row says the next launch asks again (control)", async () => {
    const { ws, env } = setup();
    const { controller } = controllerWithTrustSpy();
    const { lastFrame, stdin } = render(
      <ChatApp controller={controller} initialStatus={STATUS} columns={80} workspaceRoot={ws} env={env} />
    );
    await submitLine(stdin, lastFrame, "/trust");
    await vi.waitFor(() => expect(flat(lastFrame())).toContain("Directory trust check"));
    expect(flat(lastFrame())).toContain("[ ] remember (space) — off: this session only; asked again next launch");
    expect(flat(lastFrame())).not.toContain("next launch: saved");
  });

  it("/trust then Esc changes nothing and says what stays", async () => {
    const { ws, env } = setup();
    recordDirectoryTrustDecision({ workspaceRoot: ws, decision: "reduced", sessionId: "s", env, now: () => new Date("2026-10-23T10:00:00.000Z") });
    const { controller, applied } = controllerWithTrustSpy();
    const { lastFrame, stdin } = render(
      <ChatApp controller={controller} initialStatus={STATUS} columns={100} workspaceRoot={ws} env={env} />
    );
    await submitLine(stdin, lastFrame, "/trust");
    await vi.waitFor(() => expect(flat(lastFrame())).toContain("Directory trust check"));
    await sleep(50);
    stdin.write("\x1b");
    await vi.waitFor(() => expect(flat(lastFrame())).toContain("No change: this directory stays reduced (saved 2026-10-23T10:00:00.000Z)."));
    expect(applied).not.toHaveBeenCalled();
  });

  it("/trust reset forgets a saved `trusted` (the next launch asks) and keeps this session's posture", async () => {
    const { ws, env } = setup();
    recordDirectoryTrustDecision({ workspaceRoot: ws, decision: "trusted", sessionId: "s", env });
    const { controller } = controllerWithTrustSpy();
    const { lastFrame, stdin } = render(
      <ChatApp controller={controller} initialStatus={STATUS} columns={100} workspaceRoot={ws} env={env} />
    );
    await submitLine(stdin, lastFrame, "/trust reset");
    await vi.waitFor(() => expect(flat(lastFrame())).toContain("Forgot the saved trust decision for this directory (it was trusted). This session stays trusted; the next launch here asks again."));
    expect(existsSync(directoryTrustStorePath(env))).toBe(false);
    expect(resolveDirectoryTrust({ workspaceRoot: ws, env })).toMatchObject({ decision: "trusted", inHand: true });
  });

  // Lead ruling 307 (H3) — at 6fc53b944e this reset forgot the saved `reduced`: every other session in the directory,
  // and every line-mode launch, then read it undecided and got saved approvals and AGENTS.md back without a choice.
  it("/trust reset over a saved `reduced` keeps it and says why; asked again, /trust opens on 'run reduced' and a double Enter keeps it", async () => {
    const { ws, env } = setup();
    recordDirectoryTrustDecision({ workspaceRoot: ws, decision: "reduced", sessionId: "s", env, now: () => new Date("2026-10-23T10:00:00.000Z") });
    const before = readFileSync(directoryTrustStorePath(env), "utf8");
    const { controller } = controllerWithTrustSpy();
    const { lastFrame, stdin } = render(
      <ChatApp controller={controller} initialStatus={STATUS} columns={100} workspaceRoot={ws} env={env} />
    );
    await submitLine(stdin, lastFrame, "/trust reset");
    await vi.waitFor(() => expect(flat(lastFrame())).toContain(`Not changed: ${FORGET_REDUCED_REFUSAL}.`));
    expect(readFileSync(directoryTrustStorePath(env), "utf8")).toBe(before); // nothing written: other sessions still read `reduced`
    expect(savedDirectoryTrustDecision({ workspaceRoot: ws, env })).toBe("reduced");
    expect(resolveDirectoryTrust({ workspaceRoot: ws, env }).inHand).toBeUndefined(); // nothing held either
    await doubleEnterOnTrustCard(stdin, lastFrame, "now reduced (saved 2026-10-23T10:00:00.000Z)");
    expect(directoryTrustAllowsRelaxations({ workspaceRoot: ws, env })).toBe(false);
    expect(flat(lastFrame())).not.toContain("Directory trusted");
  });

  // Expected change (undecided directories are reduced): this was the control that the undecided launch card opened on
  // "trust this directory". An undecided session runs reduced, so lead ruling 270 puts it on "run reduced".
  it("the undecided launch card opens on 'run reduced' (lead ruling 270: the session runs reduced)", async () => {
    const { ws, env } = setup();
    const { controller } = controllerWithTrustSpy();
    const { lastFrame } = render(
      <ChatApp controller={controller} initialStatus={STATUS} columns={100}
        trustCeremony={buildTrustCeremony({ workspaceRoot: ws, homeDir: "/home/dev" })} workspaceRoot={ws} env={env} />
    );
    await vi.waitFor(() => expect(lastFrame() ?? "").toMatch(/trust check/i));
    expect(flat(lastFrame())).toContain("run reduced: its AGENTS.md stays out and saved approvals ask again");
  });

  it("/trust with any other argument answers with its usage line", async () => {
    const { ws, env } = setup();
    const { controller } = controllerWithTrustSpy();
    const { lastFrame, stdin } = render(
      <ChatApp controller={controller} initialStatus={STATUS} columns={100} workspaceRoot={ws} env={env} />
    );
    await submitLine(stdin, lastFrame, "/trust --json");
    await vi.waitFor(() => expect(flat(lastFrame())).toContain("/trust opens the directory trust card · /trust reset forgets a saved trust (the next launch asks again)"));
    expect(flat(lastFrame())).not.toMatch(/trust check/i);
  });
});

// Lead ruling 270 — a log that fails verification runs every directory reduced until the operator decides, and the
// launch card asks again. At 758beb581 that card opened on "trust this directory", so one reflexive Enter widened the
// session to trusted. It opens on "run reduced" now.
describe("ChatApp — the launch card over a trust log that fails verification", () => {
  it("opens on 'run reduced': one Enter keeps this session reduced and writes nothing", async () => {
    const { ws, env } = brokenLog();
    const before = readFileSync(directoryTrustStorePath(env), "utf8");
    const { controller, applied } = controllerWithTrustSpy();
    const { lastFrame, stdin } = render(
      <ChatApp controller={controller} initialStatus={STATUS} columns={100}
        trustCeremony={buildTrustCeremony({ workspaceRoot: ws, homeDir: "/home/dev" })} workspaceRoot={ws} env={env} />
    );
    await vi.waitFor(() => expect(lastFrame() ?? "").toMatch(/trust check/i));
    await sleep(50);
    stdin.write("\r");
    await vi.waitFor(() => expect(lastFrame() ?? "").not.toMatch(/trust check/i));
    expect(directoryTrustAllowsRelaxations({ workspaceRoot: ws, env })).toBe(false); // one Enter did not widen
    expect(flat(lastFrame())).toContain(directoryTrustSessionNote("reduced"));
    expect(flat(lastFrame())).not.toContain("Directory trusted");
    expect(applied).toHaveBeenCalledTimes(1);
    expect(directoryTrustAllowsRelaxations({ workspaceRoot: ws, env })).toBe(false);
    expect(resolveDirectoryTrust({ workspaceRoot: ws, env })).toMatchObject({ decision: "reduced", posture: "reduced" });
    expect(readFileSync(directoryTrustStorePath(env), "utf8")).toBe(before); // nothing written
  });

  it("↑ then Enter still trusts this session (control: the arrows move the highlight)", async () => {
    const { ws, env } = brokenLog();
    const { controller } = controllerWithTrustSpy();
    const { lastFrame, stdin } = render(
      <ChatApp controller={controller} initialStatus={STATUS} columns={100}
        trustCeremony={buildTrustCeremony({ workspaceRoot: ws, homeDir: "/home/dev" })} workspaceRoot={ws} env={env} />
    );
    await vi.waitFor(() => expect(lastFrame() ?? "").toMatch(/trust check/i));
    await sleep(50);
    stdin.write("\x1b[A");
    await vi.waitFor(() => expect(flat(lastFrame())).toContain("trust this directory: its AGENTS.md and saved approvals apply"));
    stdin.write("\r");
    await vi.waitFor(() => expect(flat(lastFrame())).toContain(directoryTrustSessionNote("trusted")));
    expect(directoryTrustAllowsRelaxations({ workspaceRoot: ws, env })).toBe(true);
  });

  it("remember stays the explicit toggle: Space (armed) + Enter saves `reduced` with a receipt and moves the bad log aside", async () => {
    const { ws, env } = brokenLog();
    const { controller } = controllerWithTrustSpy();
    const { lastFrame, stdin } = render(
      <ChatApp controller={controller} initialStatus={STATUS} columns={100}
        trustCeremony={buildTrustCeremony({ workspaceRoot: ws, homeDir: "/home/dev" })} workspaceRoot={ws} env={env} />
    );
    await vi.waitFor(() => expect(lastFrame() ?? "").toMatch(/trust check/i));
    await sleep(650);
    stdin.write(" ");
    await vi.waitFor(() => expect(flat(lastFrame())).toContain("[x] remember (space)"));
    stdin.write("\r");
    await vi.waitFor(() => expect(flat(lastFrame())).toMatch(/Running untrusted/));
    expect(flat(lastFrame())).toContain("a tampered trust log was moved aside");
    expect(resolveDirectoryTrust({ workspaceRoot: ws, env })).toMatchObject({ decision: "reduced", chainOk: true });
    expect(loadDirectoryTrustLog(env).entries.map((entry) => entry.decision)).toEqual(["reduced"]);
  });
});

// Lead ruling 307 (1) — the `/trust` card opens on "run reduced" whenever one Enter on "trust" would widen the session:
// a saved `reduced`, a log that fails verification, or this session's decision `reduced`. At 6fc53b944e each case
// below opened on "trust this directory", and the double Enter after `/trust` trusted the session.
describe("ChatApp — /trust over a session that runs reduced opens on 'run reduced'", () => {
  function launch(ws: string, env: NodeJS.ProcessEnv, withCard: boolean) {
    const { controller } = controllerWithTrustSpy();
    return render(
      <ChatApp controller={controller} initialStatus={STATUS} columns={100} workspaceRoot={ws} env={env}
        {...(withCard ? { trustCeremony: buildTrustCeremony({ workspaceRoot: ws, homeDir: "/home/dev" }) } : {})} />
    );
  }

  it("after 'decide later' (Esc at launch): a double Enter after /trust keeps this session reduced", async () => {
    const { ws, env } = setup();
    const { lastFrame, stdin } = launch(ws, env, true);
    await vi.waitFor(() => expect(lastFrame() ?? "").toMatch(/trust check/i));
    await sleep(50);
    stdin.write("\x1b");
    await vi.waitFor(() => expect(flat(lastFrame())).toContain(DIRECTORY_TRUST_LATER_NOTE));
    await doubleEnterOnTrustCard(stdin, lastFrame, "now reduced for this session (not saved; the next launch asks again)");
    expect(directoryTrustAllowsRelaxations({ workspaceRoot: ws, env })).toBe(false);
    expect(flat(lastFrame())).not.toContain("Directory trusted");
    expect(existsSync(directoryTrustStorePath(env))).toBe(false);
  });

  it("over a broken log, after Enter on the launch card (V4): a double Enter after /trust keeps this session reduced", async () => {
    const { ws, env } = brokenLog();
    const before = readFileSync(directoryTrustStorePath(env), "utf8");
    const { lastFrame, stdin } = launch(ws, env, true);
    await vi.waitFor(() => expect(lastFrame() ?? "").toMatch(/trust check/i));
    await sleep(50);
    stdin.write("\r");
    await vi.waitFor(() => expect(flat(lastFrame())).toContain(directoryTrustSessionNote("reduced")));
    await doubleEnterOnTrustCard(stdin, lastFrame, "now reduced for this session (not saved; the next launch asks again)");
    expect(directoryTrustAllowsRelaxations({ workspaceRoot: ws, env })).toBe(false);
    expect(flat(lastFrame())).not.toContain("Directory trusted");
    expect(readFileSync(directoryTrustStorePath(env), "utf8")).toBe(before); // nothing written
  });

  it("after a session-only 'run reduced' on the undecided launch card: a double Enter after /trust keeps it reduced", async () => {
    const { ws, env } = setup();
    const { lastFrame, stdin } = launch(ws, env, true);
    await vi.waitFor(() => expect(lastFrame() ?? "").toMatch(/trust check/i));
    await sleep(50);
    // Expected change (undecided directories are reduced): the launch card opens on "run reduced", so no ↓ is needed.
    await vi.waitFor(() => expect(flat(lastFrame())).toContain("run reduced: its AGENTS.md stays out and saved approvals ask again"));
    stdin.write("\r");
    await vi.waitFor(() => expect(flat(lastFrame())).toContain(directoryTrustSessionNote("reduced")));
    await doubleEnterOnTrustCard(stdin, lastFrame, "now reduced for this session (not saved; the next launch asks again)");
    expect(directoryTrustAllowsRelaxations({ workspaceRoot: ws, env })).toBe(false);
    expect(flat(lastFrame())).not.toContain("Directory trusted");
  });

  it("saved `trusted` with a session-only 'run reduced' over it: a double Enter after /trust keeps this session reduced", async () => {
    const { ws, env } = setup();
    recordDirectoryTrustDecision({ workspaceRoot: ws, decision: "trusted", sessionId: "s", env, now: () => new Date("2026-10-23T10:00:00.000Z") });
    const { lastFrame, stdin } = launch(ws, env, false);
    await submitLine(stdin, lastFrame, "/trust");
    await vi.waitFor(() => expect(flat(lastFrame())).toContain("Directory trust check"));
    expect(flat(lastFrame())).toContain("trust this directory: its AGENTS.md and saved approvals apply"); // saved trusted, session trusted
    await sleep(50);
    stdin.write("\x1b[B");
    await vi.waitFor(() => expect(flat(lastFrame())).toContain("run reduced: its AGENTS.md stays out and saved approvals ask again"));
    stdin.write("\r");
    await vi.waitFor(() => expect(flat(lastFrame())).toContain(directoryTrustSessionNote("reduced", "trusted")));
    expect(directoryTrustAllowsRelaxations({ workspaceRoot: ws, env })).toBe(false);
    await doubleEnterOnTrustCard(stdin, lastFrame, "now reduced for this session (not saved; the next launch uses the saved choice, trusted)");
    expect(directoryTrustAllowsRelaxations({ workspaceRoot: ws, env })).toBe(false);
    expect(loadDirectoryTrustLog(env).entries.map((entry) => entry.decision)).toEqual(["trusted"]); // nothing new saved
  });

  it("over a broken log with nothing held (no launch card answered): a double Enter after /trust keeps this session reduced", async () => {
    const { ws, env } = brokenLog();
    const { lastFrame, stdin } = launch(ws, env, false);
    await doubleEnterOnTrustCard(stdin, lastFrame, "now reduced — the trust log failed verification, so every directory runs reduced until you decide");
    expect(directoryTrustAllowsRelaxations({ workspaceRoot: ws, env })).toBe(false);
    expect(flat(lastFrame())).not.toContain("Directory trusted");
  });

  // H4 — at 6fc53b944e the refusal said every directory runs reduced while this session ran trusted; at 9eea5e7554 it
  // said every other session runs reduced, which another session that answered its own card over the log does not.
  it("over a broken log, /trust reset names this session's own choice when it holds one", async () => {
    const { ws, env } = brokenLog();
    const before = readFileSync(directoryTrustStorePath(env), "utf8");
    const { lastFrame, stdin } = launch(ws, env, true);
    await vi.waitFor(() => expect(lastFrame() ?? "").toMatch(/trust check/i));
    await sleep(50);
    stdin.write("\x1b[A"); // ↑ to "trust this directory"
    await vi.waitFor(() => expect(flat(lastFrame())).toContain("trust this directory: its AGENTS.md and saved approvals apply"));
    stdin.write("\r");
    await vi.waitFor(() => expect(flat(lastFrame())).toContain(directoryTrustSessionNote("trusted")));
    await submitLine(stdin, lastFrame, "/trust reset");
    await vi.waitFor(() => expect(flat(lastFrame())).toContain(
      "Not changed: the trust log failed verification, so nothing saved can be forgotten; this session stays trusted (this session only), and every session without a choice of its own runs reduced, in every directory; save a choice on /trust to start a new log."
    ));
    expect(flat(lastFrame())).not.toContain("so every directory already runs reduced");
    expect(readFileSync(directoryTrustStorePath(env), "utf8")).toBe(before);
  });

  it("/trust with saved `trusted` and a verified log still opens on 'trust this directory': a double Enter keeps it trusted (control)", async () => {
    const { ws, env } = setup();
    recordDirectoryTrustDecision({ workspaceRoot: ws, decision: "trusted", sessionId: "s", env, now: () => new Date("2026-10-23T10:00:00.000Z") });
    const { lastFrame, stdin } = launch(ws, env, false);
    await submitLine(stdin, lastFrame, "/trust");
    await vi.waitFor(() => expect(flat(lastFrame())).toContain("Directory trust check"));
    expect(flat(lastFrame())).toContain("trust this directory: its AGENTS.md and saved approvals apply");
    await sleep(50);
    stdin.write("\r");
    await sleep(5);
    stdin.write("\r");
    await vi.waitFor(() => expect(flat(lastFrame())).toContain(directoryTrustSessionNote("trusted", "trusted")));
    expect(directoryTrustAllowsRelaxations({ workspaceRoot: ws, env })).toBe(true);
  });

  it("after 'decide later', ↑ then Enter on the /trust card still trusts this session (control: the arrows move the highlight)", async () => {
    const { ws, env } = setup();
    const { lastFrame, stdin } = launch(ws, env, true);
    await vi.waitFor(() => expect(lastFrame() ?? "").toMatch(/trust check/i));
    await sleep(50);
    stdin.write("\x1b");
    await vi.waitFor(() => expect(flat(lastFrame())).toContain(DIRECTORY_TRUST_LATER_NOTE));
    await submitLine(stdin, lastFrame, "/trust");
    await vi.waitFor(() => expect(flat(lastFrame())).toContain("Directory trust check"));
    await sleep(50);
    stdin.write("\x1b[A");
    await vi.waitFor(() => expect(flat(lastFrame())).toContain("trust this directory: its AGENTS.md and saved approvals apply"));
    stdin.write("\r");
    await vi.waitFor(() => expect(flat(lastFrame())).toContain(directoryTrustSessionNote("trusted")));
    expect(directoryTrustAllowsRelaxations({ workspaceRoot: ws, env })).toBe(true);
  });
});
