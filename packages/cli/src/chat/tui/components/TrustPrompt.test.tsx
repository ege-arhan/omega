import { CONSENT_SHORTCUT_ARM_MS } from "../consent-gesture.js";
import { describe, expect, it, vi } from "vitest";
import { render } from "ink-testing-library";
import { TRUST_OPTIONS, TrustPrompt, trustCardOpensOn, trustCommandCard, trustDefaultIndex, trustPromptAction, trustRememberLine,
  trustSafeIndex, type TrustPromptChoice
} from "./TrustPrompt.js";
import { buildTrustCeremony } from "../../directory-trust.js";
import { defaultTuiTheme } from "../theme.js";

/** Raw terminal bytes: Esc, and the arrow sequences. */
const ESC = "\u001b";
const DOWN = `${ESC}[B`;
const UP = `${ESC}[A`;

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** Ink attaches its stdin listener on mount — a chunk written before that is dropped on the floor. */
const SETTLE = 50;

/** A clock the test moves: the card is "armed" for the remember toggle once it has been up CONSENT_SHORTCUT_ARM_MS. */
function testClock(): { now: () => number; advance: (ms: number) => void } {
  let t = 1_000_000;
  return { now: () => t, advance: (ms) => { t += ms; } };
}

/** Type a sentence one character at a time, the way a terminal delivers it. */
async function type(stdin: { write: (s: string) => void }, sentence: string): Promise<void> {
  for (const ch of sentence) {
    stdin.write(ch);
    await sleep(1);
  }
}

const flatten = (value: string): string => value.replace(/[│╭╮╰╯─]/gu, " ").replace(/\s+/gu, " ").trim();

const CEREMONY_ESCALATED = buildTrustCeremony({
  workspaceRoot: "/work/project-a/sub",
  gitRoot: "/work/project-a",
  homeDir: "/home/dev",
});

const CEREMONY_PLAIN = buildTrustCeremony({
  workspaceRoot: "/work/standalone",
  homeDir: "/home/dev",
});

const TRUSTED_SESSION: TrustPromptChoice = { kind: "decide", decision: "trusted", remember: false };
const REDUCED_SESSION: TrustPromptChoice = { kind: "decide", decision: "reduced", remember: false };

describe("trustPromptAction (pure key map)", () => {
  // TUI-B08 (X15) — Esc used to RECORD `reduced`, so a reflex key dropped AGENTS.md from every later session.
  it("Esc is 'decide later': it decides nothing", () => {
    expect(trustPromptAction("", { escape: true }, trustDefaultIndex())).toEqual({ kind: "later" });
    expect(trustPromptAction("", { escape: true }, trustSafeIndex(), true)).toEqual({ kind: "later" });
  });

  // T4 — bare `t`/`r` used to BE the decision. This prompt owns the keyboard and replaces the composer, so the
  // user's next sentence answered it, one letter at a time.
  it("bare t / r / T / R never decide — they are kept as the user's text", () => {
    for (const ch of ["t", "r", "T", "R"]) {
      expect(trustPromptAction(ch, {}, trustDefaultIndex())).toEqual({ kind: "text", text: ch });
    }
  });

  it("p opens the read-only preview without adding a third choice row", () => {
    expect(trustPromptAction("p", {}, trustDefaultIndex())).toEqual({ kind: "preview" });
    expect(trustPromptAction("P", {}, trustDefaultIndex())).toEqual({ kind: "preview" });
    expect(trustPromptAction("p", {}, trustDefaultIndex(), true)).toEqual({ kind: "text", text: "p" });
  });

  it("no character of a typed sentence decides anything", () => {
    for (const sentence of ["ok do this instead", "stop, run the tests first", "actually never mind just say hello"]) {
      for (const ch of sentence) {
        expect(trustPromptAction(ch, {}, trustDefaultIndex(), false, false).kind).not.toBe("decide");
        expect(trustPromptAction(ch, {}, trustDefaultIndex(), true, true).kind).not.toBe("decide");
      }
    }
  });

  // T4 — the other half. "Type a sentence, press Enter" is how you send a message.
  it("Enter is REFUSED once the user has typed, and says why", () => {
    const action = trustPromptAction("", { return: true }, trustDefaultIndex(), true);
    expect(action.kind).toBe("refuse");
    expect(action.kind === "refuse" ? action.reason : "").toMatch(/typing/i);
  });

  // TUI-B08 (X16) — trusting took Tab, Enter, Enter (consent rule 8's second Enter) and the second Enter was the one
  // meant to send the message. One Enter decides now; saving is the separate remember toggle.
  it("ONE Enter decides the highlighted option — there is no second confirming Enter", () => {
    expect(trustPromptAction("", { return: true }, TRUST_OPTIONS.indexOf("trusted"))).toEqual({ kind: "decide", decision: "trusted" });
    expect(trustPromptAction("", { return: true }, TRUST_OPTIONS.indexOf("reduced"))).toEqual({ kind: "decide", decision: "reduced" });
  });

  it("the card opens on 'trust this directory'; typing falls back to the SAFE option", () => {
    expect(TRUST_OPTIONS[trustDefaultIndex()]).toBe("trusted");
    expect(TRUST_OPTIONS[trustSafeIndex()]).toBe("reduced");
    // every key from the opening index moves toward `reduced`, never toward a grant
    expect(trustPromptAction("", { upArrow: true }, trustDefaultIndex())).toEqual({ kind: "noop" });
    expect(trustPromptAction("", { leftArrow: true }, trustDefaultIndex())).toEqual({ kind: "noop" });
    for (const key of [{ tab: true }, { downArrow: true }, { rightArrow: true }]) {
      expect(trustPromptAction("", key, trustDefaultIndex())).toEqual({ kind: "move", delta: 1 });
    }
  });

  it("arrows and Tab move the highlight, and nothing wraps", () => {
    expect(trustPromptAction("", { downArrow: true }, 0)).toEqual({ kind: "move", delta: 1 });
    expect(trustPromptAction("", { tab: true }, 0)).toEqual({ kind: "move", delta: 1 });
    expect(trustPromptAction("", { upArrow: true }, 0)).toEqual({ kind: "noop" });
    expect(trustPromptAction("", { tab: true }, TRUST_OPTIONS.length - 1)).toEqual({ kind: "noop" });
    expect(trustPromptAction("", { upArrow: true }, TRUST_OPTIONS.length - 1)).toEqual({ kind: "move", delta: -1 });
  });

  // T4b — one keystroke both cleared the typing barrier and moved the highlight.
  it("every navigation key after typing DISARMS and moves nothing", () => {
    for (const key of [{ tab: true }, { upArrow: true }, { downArrow: true }, { leftArrow: true }, { rightArrow: true }]) {
      for (let sel = 0; sel < TRUST_OPTIONS.length; sel += 1) {
        expect(trustPromptAction("", key, sel, true)).toEqual({ kind: "disarm" });
      }
    }
  });

  it("Space flips 'remember' only while the card is ARMED and the user is not typing; otherwise it is text", () => {
    expect(trustPromptAction(" ", {}, trustDefaultIndex(), false, true)).toEqual({ kind: "toggleRemember" });
    expect(trustPromptAction(" ", {}, trustDefaultIndex(), false, false)).toEqual({ kind: "text", text: " " });
    expect(trustPromptAction(" ", {}, trustDefaultIndex(), true, true)).toEqual({ kind: "text", text: " " });
    expect(trustPromptAction(" ", { meta: true }, trustDefaultIndex(), false, true).kind).not.toBe("toggleRemember");
  });

  it("the remember row says exactly what saving means in each state", () => {
    expect(trustRememberLine({ remember: false, locked: false })).toBe("[ ] remember (space) — off: this session only; asked again next launch");
    expect(trustRememberLine({ remember: true, locked: false })).toBe("[x] remember (space) — saved with a receipt; /trust changes it later");
    expect(trustRememberLine({ remember: false, locked: true })).toBe("remember is off after typing here: this session only (/trust saves later)");
    // One row each inside the card at 80 columns (76 inner) and at 60 (56 inner).
    for (const state of [
      { remember: false, locked: false },
      { remember: true, locked: false },
      { remember: false, locked: true },
      { remember: false, locked: false, saved: "reduced" as const },
      { remember: false, locked: false, saved: "trusted" as const }
    ]) {
      expect(trustRememberLine(state).length).toBeLessThanOrEqual(76);
      expect(trustRememberLine(state, true).length).toBeLessThanOrEqual(56);
    }
  });

  // TUI-B08-b verify HIGH 2 — on the `/trust` card over a saved choice the next launch uses that choice; it does not ask.
  it("over a saved decision (the /trust card), the off row says the next launch uses it, not 'asked again'", () => {
    expect(trustRememberLine({ remember: false, locked: false, saved: "reduced" })).toBe(
      "[ ] remember (space) — off: this session only; next launch: saved reduced"
    );
    expect(trustRememberLine({ remember: false, locked: false, saved: "trusted" })).toBe(
      "[ ] remember (space) — off: this session only; next launch: saved trusted"
    );
    // nothing saved: the next launch does ask again
    expect(trustRememberLine({ remember: false, locked: false, saved: undefined })).toBe(
      "[ ] remember (space) — off: this session only; asked again next launch"
    );
    // the other rows make no next-launch claim, so `saved` does not change them
    for (const saved of ["reduced", "trusted"] as const) {
      expect(trustRememberLine({ remember: true, locked: false, saved })).toBe(trustRememberLine({ remember: true, locked: false }));
      expect(trustRememberLine({ remember: false, locked: true, saved })).toBe(trustRememberLine({ remember: false, locked: true }));
      expect(trustRememberLine({ remember: false, locked: false, saved }, true)).toBe("[ ] remember (space) · off: this session only");
    }
  });
});

describe("TrustPrompt render", () => {
  it("uses the standard confirm pattern and keeps the trust facts reachable", () => {
    const { lastFrame } = render(
      <TrustPrompt theme={defaultTuiTheme} ceremony={CEREMONY_ESCALATED} columns={100} onDecide={() => {}} />
    );
    const frame = lastFrame() ?? "";
    expect(frame).toMatch(/Trust check: do you trust this folder\?/);
    expect(frame).toContain("/work/project-a/sub");
    expect(frame).toMatch(/Omega can read, edit and run files here/i);
    expect(frame).toMatch(/repository extends above/i);
    expect(frame).toContain("❯ trust this directory");
    expect(frame).toContain("run reduced");
    expect(frame).toContain("space remember");
    const flat = flatten(frame);
    expect(flat).toContain("Enter: trust this directory · ↓ then Enter: run reduced · p preview");
    expect(flat).not.toContain("Always:");
    expect(flat).not.toContain("gate-policy contract");
    expect(flat).not.toContain("~/.omega/directory-trust");
  });

  it("no longer advertises a bare-letter bind", () => {
    for (const columns of [40, 100]) {
      const { lastFrame } = render(
        <TrustPrompt theme={defaultTuiTheme} ceremony={CEREMONY_PLAIN} columns={columns} onDecide={() => {}} />
      );
      const frame = lastFrame() ?? "";
      expect(frame).not.toMatch(/\[t\]/);
      expect(frame).not.toMatch(/\[r\]/);
    }
  });

  it("opens the preview from its key without putting preview in the choice list", async () => {
    const { lastFrame, stdin } = render(
      <TrustPrompt theme={defaultTuiTheme} ceremony={CEREMONY_PLAIN} columns={100} onDecide={() => {}} />
    );
    await sleep(SETTLE);
    expect(lastFrame() ?? "").not.toContain("preview what would load");
    stdin.write("p");
    await sleep(SETTLE);
    const frame = flatten(lastFrame() ?? "");
    expect(frame).toContain("would load if trusted (names only; nothing runs)");
    expect(frame).not.toMatch(/❯ preview|\n\s+preview/);
  });

  it("shows only non-empty inventory groups and a one-line notice for an empty folder", () => {
    const groups = [
      { kind: "instructions" as const, label: "instruction files", items: ["AGENTS.md"] },
      { kind: "skills" as const, label: "skills", items: [] },
      { kind: "mcpServers" as const, label: "MCP servers", items: [] },
      { kind: "hooks" as const, label: "hooks", items: [] },
      { kind: "approvalSettings" as const, label: "approval settings", items: [] },
      { kind: "tools" as const, label: "tools", items: [] }
    ];
    const inventory = { directory: "/work/standalone", groups, total: 1 };
    const { lastFrame } = render(
      <TrustPrompt theme={defaultTuiTheme} ceremony={CEREMONY_PLAIN} columns={100} onDecide={() => {}} inventory={inventory} />
    );
    const frame = flatten(lastFrame() ?? "");
    expect(frame).toContain("instruction files (1): AGENTS.md");
    expect(frame).not.toContain("skills (0)");
    expect(frame).not.toContain("hooks (0)");

    const empty = { ...inventory, total: 0, groups: groups.map((group) => ({ ...group, items: [] })) };
    const { lastFrame: emptyFrame } = render(
      <TrustPrompt theme={defaultTuiTheme} ceremony={CEREMONY_PLAIN} columns={100} onDecide={() => {}} inventory={empty} />
    );
    expect(flatten(emptyFrame() ?? "")).toContain("Loads from this folder: nothing");
  });

  it("a non-escalated directory shows no ▲ escalation warning", () => {
    const { lastFrame } = render(
      <TrustPrompt theme={defaultTuiTheme} ceremony={CEREMONY_PLAIN} columns={100} onDecide={() => {}} />
    );
    const frame = lastFrame() ?? "";
    expect(frame).not.toContain("▲");
    expect(frame).toMatch(/files here can steer the model/i);
  });

  it("keeps both decisions legible within a 40-column terminal", () => {
    const { lastFrame } = render(
      <TrustPrompt theme={defaultTuiTheme} ceremony={CEREMONY_PLAIN} columns={40} onDecide={() => {}} />
    );
    const frame = lastFrame() ?? "";
    expect(frame).toContain("trust this directory");
    expect(frame).toContain("run reduced");
    expect(frame).toMatch(/p preview|esc decide later/i);
    expect(frame.split("\n").every((line) => line.length <= 40)).toBe(true);
  });

  it("on /trust it says what applies now, and Esc is 'no change'", () => {
    const { lastFrame } = render(
      <TrustPrompt theme={defaultTuiTheme} ceremony={CEREMONY_PLAIN} columns={100} onDecide={() => {}} current="reduced (saved 2026-10-24T00:00:00.000Z)" />
    );
    const flat = flatten(lastFrame() ?? "");
    expect(flat).toContain("Directory trust check");
    expect(flat).not.toContain("New directory");
    expect(flat).toContain("now reduced (saved 2026-10-24T00:00:00.000Z)");
    expect(flat).toContain("esc no change");
  });

  it("Esc decides nothing ('decide later')", async () => {
    const onDecide = vi.fn();
    const { stdin } = render(
      <TrustPrompt theme={defaultTuiTheme} ceremony={CEREMONY_PLAIN} columns={100} onDecide={onDecide} />
    );
    await sleep(SETTLE);
    stdin.write(ESC);
    await sleep(SETTLE);
    expect(onDecide).toHaveBeenCalledTimes(1);
    expect(onDecide).toHaveBeenCalledWith({ kind: "later" });
  });

  // TUI-B08 (X16) — the audit's repro: one Enter, and the card is answered.
  it("ONE Enter trusts the directory for this session — nothing saved", async () => {
    const onDecide = vi.fn();
    const { stdin } = render(
      <TrustPrompt theme={defaultTuiTheme} ceremony={CEREMONY_PLAIN} columns={100} onDecide={onDecide} />
    );
    await sleep(SETTLE);
    stdin.write("\r");
    await sleep(SETTLE);
    expect(onDecide).toHaveBeenCalledTimes(1);
    expect(onDecide).toHaveBeenCalledWith(TRUSTED_SESSION);
  });

  it("↓ then Enter runs reduced for this session", async () => {
    const onDecide = vi.fn();
    const { stdin } = render(
      <TrustPrompt theme={defaultTuiTheme} ceremony={CEREMONY_PLAIN} columns={100} onDecide={onDecide} />
    );
    await sleep(SETTLE);
    stdin.write(DOWN);
    await sleep(SETTLE);
    stdin.write("\r");
    await sleep(SETTLE);
    expect(onDecide).toHaveBeenCalledWith(REDUCED_SESSION);
  });

  it("remember (Space, once armed) + ONE Enter saves the choice; the row shows it before Enter", async () => {
    const clock = testClock();
    const onDecide = vi.fn();
    const { stdin, lastFrame } = render(
      <TrustPrompt theme={defaultTuiTheme} ceremony={CEREMONY_PLAIN} columns={100} onDecide={onDecide} now={clock.now} />
    );
    await sleep(SETTLE);
    clock.advance(CONSENT_SHORTCUT_ARM_MS);
    stdin.write(" ");
    await sleep(SETTLE);
    expect(flatten(lastFrame() ?? "")).toContain("[x] remember (space) — saved with a receipt; /trust changes it later");
    expect(onDecide).not.toHaveBeenCalled();
    stdin.write("\r");
    await sleep(SETTLE);
    expect(onDecide).toHaveBeenCalledTimes(1);
    expect(onDecide).toHaveBeenCalledWith({ kind: "decide", decision: "trusted", remember: true });
  });

  it("Space pressed before the card is armed is text: it saves nothing and the barrier stands", async () => {
    const clock = testClock();
    const onDecide = vi.fn();
    const onStrayInput = vi.fn();
    const { stdin, lastFrame } = render(
      <TrustPrompt theme={defaultTuiTheme} ceremony={CEREMONY_PLAIN} columns={100} onDecide={onDecide} onStrayInput={onStrayInput} now={clock.now} />
    );
    await sleep(SETTLE);
    clock.advance(CONSENT_SHORTCUT_ARM_MS - 1);
    stdin.write(" ");
    await sleep(SETTLE);
    expect(onStrayInput).toHaveBeenCalledWith(" ");
    expect(flatten(lastFrame() ?? "")).toContain("remember is off after typing here: this session only (/trust saves later)");
    stdin.write("\r");
    await sleep(SETTLE);
    expect(onDecide).not.toHaveBeenCalled();
  });

  it("Ctrl-C stays on the trust card with an exit warning instead of deciding later (BUG-007)", async () => {
    const onDecide = vi.fn();
    const onStrayInput = vi.fn();
    const { stdin, lastFrame } = render(
      <TrustPrompt theme={defaultTuiTheme} ceremony={CEREMONY_PLAIN} columns={100} onDecide={onDecide} onStrayInput={onStrayInput} />
    );
    await sleep(SETTLE);
    stdin.write("\u0003");
    await sleep(SETTLE);
    expect(onDecide).not.toHaveBeenCalled();
    expect(onStrayInput).not.toHaveBeenCalled();
    expect(flatten(lastFrame() ?? "")).toContain("press Ctrl-C again to exit");
  });
});

// ── T4 · PROSE MUST NEVER MAKE A SECURITY DECISION ────────────────────────────────────────────────
describe("TrustPrompt · a typed sentence never decides (T4)", () => {
  const SENTENCES = ["ok do this instead", "stop, run the tests first", "actually never mind just say hello"];

  for (const sentence of SENTENCES) {
    it(`"${sentence}" decides nothing and is preserved in full`, async () => {
      const onDecide = vi.fn();
      const onStrayInput = vi.fn();
      const { stdin } = render(
        <TrustPrompt theme={defaultTuiTheme} ceremony={CEREMONY_PLAIN} columns={100} onDecide={onDecide} onStrayInput={onStrayInput} />
      );
      await sleep(SETTLE);
      await type(stdin, sentence);
      await sleep(SETTLE);
      expect(onDecide).not.toHaveBeenCalled();
      expect(onStrayInput.mock.calls.map((c) => c[0] as string).join("")).toBe(sentence);
    });

    it(`"${sentence}" + Enter still decides nothing, and the refusal is visible`, async () => {
      const onDecide = vi.fn();
      const { stdin, lastFrame } = render(
        <TrustPrompt theme={defaultTuiTheme} ceremony={CEREMONY_PLAIN} columns={100} onDecide={onDecide} onStrayInput={() => {}} />
      );
      await sleep(SETTLE);
      await type(stdin, sentence);
      stdin.write("\r");
      await sleep(SETTLE);
      expect(onDecide).not.toHaveBeenCalled();
      expect(lastFrame() ?? "").toMatch(/typing/i);
    });
  }

  it("hammering Enter after typing never breaks through", async () => {
    const onDecide = vi.fn();
    const { stdin } = render(
      <TrustPrompt theme={defaultTuiTheme} ceremony={CEREMONY_PLAIN} columns={100} onDecide={onDecide} onStrayInput={() => {}} />
    );
    await sleep(SETTLE);
    await type(stdin, "trust it");
    for (let i = 0; i < 5; i += 1) {
      stdin.write("\r");
      await sleep(5);
    }
    expect(onDecide).not.toHaveBeenCalled();
  });

  // The barrier must be liftable, or the prompt would be unanswerable after a stray keystroke.
  it("a navigation gesture lifts the barrier, and the highlight is then on the SAFE option", async () => {
    const onDecide = vi.fn();
    const { stdin } = render(
      <TrustPrompt theme={defaultTuiTheme} ceremony={CEREMONY_PLAIN} columns={100} onDecide={onDecide} onStrayInput={() => {}} />
    );
    await sleep(SETTLE);
    await type(stdin, "hmm");
    stdin.write("\r");
    await sleep(SETTLE);
    expect(onDecide).not.toHaveBeenCalled();
    stdin.write(DOWN); // disarms, moves nothing
    await sleep(SETTLE);
    stdin.write("\r");
    await sleep(SETTLE);
    expect(onDecide).toHaveBeenCalledWith(REDUCED_SESSION);
  });

  it("the deliberate path after typing: disarm, ↑ to trust, Enter → trusted for this session (never saved)", async () => {
    const onDecide = vi.fn();
    const { stdin } = render(
      <TrustPrompt theme={defaultTuiTheme} ceremony={CEREMONY_PLAIN} columns={100} onDecide={onDecide} onStrayInput={() => {}} />
    );
    await sleep(SETTLE);
    await type(stdin, "hmm");
    stdin.write(UP); // disarms
    await sleep(SETTLE);
    stdin.write(UP); // reduced → trusted
    await sleep(SETTLE);
    stdin.write("\r");
    await sleep(SETTLE);
    expect(onDecide).toHaveBeenCalledWith(TRUSTED_SESSION);
  });

  // A character followed IMMEDIATELY by Enter, with no render between: if `typed` were React state this would decide.
  it("a character and Enter inside one commit window still cannot decide", async () => {
    const onDecide = vi.fn();
    const { stdin } = render(
      <TrustPrompt theme={defaultTuiTheme} ceremony={CEREMONY_PLAIN} columns={100} onDecide={onDecide} onStrayInput={() => {}} />
    );
    await sleep(SETTLE);
    stdin.write("t");
    stdin.write("\r"); // no await — same commit window
    await sleep(SETTLE);
    expect(onDecide).not.toHaveBeenCalled();
  });
});

// ── T4b · ONE REFLEX KEYSTROKE MUST NOT GRANT OR SAVE ANYTHING ─────────────────────────────────────
describe("TrustPrompt · one reflex keystroke after typing takes the safe outcome (T4b)", () => {
  const REFLEX_KEYS: readonly (readonly [string, string])[] = [
    ["Tab", "\t"],
    ["Up", UP],
    ["Down", DOWN],
    ["Left", `${ESC}[D`],
    ["Right", `${ESC}[C`],
    ["Enter", "\r"],
    ["Space", " "]
  ];

  for (const [name, bytes] of REFLEX_KEYS) {
    it(`sentence + ${name} + Enter never trusts the directory and never saves`, async () => {
      const clock = testClock();
      const onDecide = vi.fn();
      const { stdin } = render(
        <TrustPrompt theme={defaultTuiTheme} ceremony={CEREMONY_PLAIN} columns={100} onDecide={onDecide} onStrayInput={() => {}} now={clock.now} />
      );
      await sleep(SETTLE);
      clock.advance(CONSENT_SHORTCUT_ARM_MS * 10);
      await type(stdin, "ok do this instead");
      stdin.write(bytes);
      await sleep(SETTLE);
      stdin.write("\r");
      await sleep(SETTLE);
      for (const call of onDecide.mock.calls) {
        expect(call[0], `${name} must take the safe outcome`).toEqual(REDUCED_SESSION);
      }
    });
  }

  it("sentence + Esc decides nothing", async () => {
    const onDecide = vi.fn();
    const { stdin } = render(
      <TrustPrompt theme={defaultTuiTheme} ceremony={CEREMONY_PLAIN} columns={100} onDecide={onDecide} onStrayInput={() => {}} />
    );
    await sleep(SETTLE);
    await type(stdin, "ok do this instead");
    stdin.write(ESC);
    await sleep(SETTLE);
    expect(onDecide).toHaveBeenCalledWith({ kind: "later" });
  });

  it("two distracted keystrokes + Space + Enter never SAVE: prose locks the remember toggle for the card's lifetime", async () => {
    for (const pair of [["\t", "\t"], [DOWN, DOWN], ["\t", DOWN], [UP, UP]]) {
      const clock = testClock();
      const onDecide = vi.fn();
      const { stdin, unmount } = render(
        <TrustPrompt theme={defaultTuiTheme} ceremony={CEREMONY_PLAIN} columns={100} onDecide={onDecide} onStrayInput={() => {}} now={clock.now} />
      );
      await sleep(SETTLE);
      clock.advance(CONSENT_SHORTCUT_ARM_MS * 10);
      await type(stdin, "wait a second");
      for (const bytes of pair) {
        stdin.write(bytes);
        await sleep(SETTLE);
      }
      stdin.write(" ");
      await sleep(SETTLE);
      stdin.write(DOWN);
      await sleep(SETTLE);
      stdin.write("\r");
      await sleep(SETTLE);
      for (const call of onDecide.mock.calls) {
        expect((call[0] as TrustPromptChoice & { remember?: boolean }).remember).not.toBe(true);
      }
      unmount();
    }
  });

  it("a paste locks the remember toggle too (a pasted space is never a keypress)", async () => {
    const clock = testClock();
    const onDecide = vi.fn();
    const { stdin } = render(
      <TrustPrompt theme={defaultTuiTheme} ceremony={CEREMONY_PLAIN} columns={100} onDecide={onDecide} onStrayInput={() => {}} now={clock.now} />
    );
    await sleep(SETTLE);
    clock.advance(CONSENT_SHORTCUT_ARM_MS * 10);
    stdin.write("[200~");
    await sleep(5);
    stdin.write(" ");
    await sleep(5);
    stdin.write("[201~");
    await sleep(SETTLE);
    stdin.write(UP); // disarm
    await sleep(SETTLE);
    stdin.write(" ");
    await sleep(SETTLE);
    stdin.write(UP);
    await sleep(SETTLE);
    stdin.write(UP);
    await sleep(SETTLE);
    stdin.write("\r");
    await sleep(SETTLE);
    for (const call of onDecide.mock.calls) {
      expect((call[0] as TrustPromptChoice & { remember?: boolean }).remember).not.toBe(true);
    }
  });

  // The promise the prompt makes in its own hint row: "your typing is kept for your next message".
  it("keeps the user's typing for the composer — the hint promises it, so it must be true", async () => {
    const onStrayInput = vi.fn();
    const { stdin, lastFrame } = render(
      <TrustPrompt theme={defaultTuiTheme} ceremony={CEREMONY_PLAIN} columns={100} onDecide={() => {}} onStrayInput={onStrayInput} />
    );
    await sleep(SETTLE);
    await type(stdin, "let me check that first");
    await sleep(SETTLE);
    expect(onStrayInput.mock.calls.map((c) => c[0] as string).join("")).toBe("let me check that first");
    expect(flatten(lastFrame() ?? "")).toMatch(/your typing is kept for your next message/i);
  });
});

// ── LEAD RULINGS 270 AND 307 · WHERE THE CARD OPENS ───────────────────────────────────────────────
// At 758beb581 every card opened on "trust this directory". On the `/trust` card in a directory saved `reduced`, and
// on the launch card over a log that fails verification, one reflexive Enter (a double Enter after `/trust`) widened
// the session to trusted. At 6fc53b944e the `/trust` card still opened on "trust" when the session ran
// reduced with nothing saved `reduced`: after "decide later", after a session-only "run reduced", or over a log that
// fails verification. Every one of those opens on "run reduced" now; the other cards still open on "trust".
describe("TrustPrompt · where the card opens (lead rulings 270 and 307)", () => {
  const verified = (decision?: "trusted" | "reduced") => ({ chainOk: true, ...(decision !== undefined ? { decision } : {}) });

  it("trustCardOpensOn: 'run reduced' for /trust over a saved `reduced` and for every launch card", () => {
    expect(trustCardOpensOn({ card: "command", saved: "reduced", now: verified("reduced") })).toBe("reduced");
    // ruling 270 keys /trust on the saved `reduced` even while this session is trusted over it
    expect(trustCardOpensOn({ card: "command", saved: "reduced", now: verified("trusted") })).toBe("reduced");
    // the launch card opens only on a directory with no verified decision, which is reduced
    expect(trustCardOpensOn({ card: "launch" })).toBe("reduced");
  });

  it("trustCardOpensOn: 'run reduced' for /trust whenever this session runs reduced, with nothing saved `reduced`", () => {
    // after "decide later", or a session-only "run reduced": this session's decision is `reduced`, nothing saved
    expect(trustCardOpensOn({ card: "command", saved: undefined, now: verified("reduced") })).toBe("reduced");
    // a session-only "run reduced" over a saved `trusted`
    expect(trustCardOpensOn({ card: "command", saved: "trusted", now: verified("reduced") })).toBe("reduced");
    // a log that fails verification, with nothing held for this session (or the log broke mid-session)
    expect(trustCardOpensOn({ card: "command", saved: undefined, now: { chainOk: false } })).toBe("reduced");
    // Expected change (undecided directories are reduced): an undecided session runs reduced, so /trust opens there too
    expect(trustCardOpensOn({ card: "command", saved: undefined, now: verified() })).toBe("reduced");
  });

  it("trustCardOpensOn: 'trust this directory' only for /trust in a trusted session with nothing saved `reduced`", () => {
    expect(trustCardOpensOn({ card: "command", saved: "trusted", now: verified("trusted") })).toBe("trusted");
    expect(trustCardOpensOn({ card: "command", saved: undefined, now: verified("trusted") })).toBe("trusted");
    // a `trusted` the log cannot verify is not trusted
    expect(trustCardOpensOn({ card: "command", saved: undefined, now: { chainOk: false, decision: "trusted" } })).toBe("reduced");
    expect(TRUST_OPTIONS[trustDefaultIndex()]).toBe("trusted");
    expect(TRUST_OPTIONS[trustDefaultIndex("reduced")]).toBe("reduced");
  });

  it("trustCommandCard: the /trust card's `now` line and its opening, from the SAVED decision and this session's", () => {
    const savedReduced = { decision: "reduced", posture: "reduced", chainOk: true, decidedAt: "2026-10-24T00:00:00.000Z" } as const;
    expect(trustCommandCard(savedReduced, "reduced")).toStrictEqual({
      current: "reduced (saved 2026-10-24T00:00:00.000Z)",
      opensOn: "reduced",
      saved: "reduced"
    });
    // this session trusted over a saved `reduced`: the card says so, and still opens on "run reduced"
    const sessionTrusted = { decision: "trusted", posture: "full", chainOk: true, decidedAt: "2026-10-24T01:00:00.000Z", inHand: true } as const;
    expect(trustCommandCard(sessionTrusted, "reduced")).toStrictEqual({
      current: "trusted for this session (not saved; the next launch uses the saved choice, reduced)",
      opensOn: "reduced",
      saved: "reduced"
    });
    // nothing saved, this session reduced after Esc: it opens on "run reduced" too
    const sessionReduced = { decision: "reduced", posture: "reduced", chainOk: true, decidedAt: "2026-10-24T01:00:00.000Z", inHand: true } as const;
    expect(trustCommandCard(sessionReduced, undefined)).toStrictEqual({
      current: "reduced for this session (not saved; the next launch asks again)",
      opensOn: "reduced",
      saved: undefined
    });
    // a log that fails verification
    expect(trustCommandCard({ posture: "reduced", chainOk: false }, undefined).opensOn).toBe("reduced");
    // Expected change (undecided directories are reduced): an undecided session opens on "run reduced" as well
    expect(trustCommandCard({ posture: "reduced", chainOk: true }, undefined).opensOn).toBe("reduced");
    const savedTrusted = { decision: "trusted", posture: "full", chainOk: true, decidedAt: "2026-10-24T00:00:00.000Z" } as const;
    expect(trustCommandCard(savedTrusted, "trusted")).toMatchObject({ opensOn: "trusted", saved: "trusted" });
  });

  // TUI-B08-b verify HIGH 2 — the card said "asked again next launch" over a saved choice, then the note after Enter
  // said the next launch uses it. The row now names the saved choice, at 80 columns as at 100.
  it("the /trust card over a saved choice: the remember row names it for the next launch, at 80 and 100 columns", async () => {
    for (const columns of [80, 100]) {
      for (const saved of ["reduced", "trusted"] as const) {
        const { lastFrame, unmount } = render(
          <TrustPrompt theme={defaultTuiTheme} ceremony={CEREMONY_PLAIN} columns={columns} onDecide={() => {}}
            current={`${saved} (saved 2026-10-24T00:00:00.000Z)`} opensOn={trustCardOpensOn({ card: "command", saved, now: verified(saved) })} saved={saved} />
        );
        await sleep(SETTLE);
        const row = `[ ] remember (space) — off: this session only; next launch: saved ${saved}`;
        expect(flatten(lastFrame() ?? "")).not.toContain("asked again next launch");
        // one terminal row, unwrapped, inside the card's border
        expect((lastFrame() ?? "").split("\n").some((line) => line.includes(row))).toBe(true);
        unmount();
      }
      // control: nothing saved (the launch card, or /trust with nothing saved) — the next launch does ask again
      const { lastFrame, unmount } = render(
        <TrustPrompt theme={defaultTuiTheme} ceremony={CEREMONY_PLAIN} columns={columns} onDecide={() => {}} />
      );
      await sleep(SETTLE);
      expect(flatten(lastFrame() ?? "")).toContain("space remember");
      unmount();
    }
  });

  it("opened on 'run reduced', the highlight and its gloss are on that option, and ONE Enter keeps reduced for this session", async () => {
    const onDecide = vi.fn();
    const { stdin, lastFrame } = render(
      <TrustPrompt theme={defaultTuiTheme} ceremony={CEREMONY_PLAIN} columns={100} onDecide={onDecide} opensOn="reduced"
        current="reduced (saved 2026-10-24T00:00:00.000Z)" />
    );
    await sleep(SETTLE);
    expect(flatten(lastFrame() ?? "")).toContain("run reduced: its AGENTS.md stays out and saved approvals ask again");
    stdin.write("\r");
    await sleep(SETTLE);
    expect(onDecide).toHaveBeenCalledTimes(1);
    expect(onDecide).toHaveBeenCalledWith(REDUCED_SESSION);
  });

  it("a reflexive double Enter on a card opened on 'run reduced' decides reduced, once", async () => {
    const onDecide = vi.fn();
    const { stdin } = render(
      <TrustPrompt theme={defaultTuiTheme} ceremony={CEREMONY_PLAIN} columns={100} onDecide={onDecide} opensOn="reduced" />
    );
    await sleep(SETTLE);
    stdin.write("\r");
    await sleep(5);
    stdin.write("\r");
    await sleep(SETTLE);
    expect(onDecide.mock.calls).toEqual([[REDUCED_SESSION]]);
  });

  it("the default card still opens on 'trust this directory' (control)", async () => {
    const onDecide = vi.fn();
    const { stdin, lastFrame } = render(
      <TrustPrompt theme={defaultTuiTheme} ceremony={CEREMONY_PLAIN} columns={100} onDecide={onDecide} opensOn="trusted" />
    );
    await sleep(SETTLE);
    expect(flatten(lastFrame() ?? "")).toContain("trust this directory: its AGENTS.md and saved approvals apply");
    stdin.write("\r");
    await sleep(SETTLE);
    expect(onDecide).toHaveBeenCalledWith(TRUSTED_SESSION);
  });

  it("arrow keys still move the highlight: ↑ then Enter trusts for this session; ↑ then ↓ then Enter runs reduced (control)", async () => {
    for (const [keys, expected] of [[[UP], TRUSTED_SESSION], [[UP, DOWN], REDUCED_SESSION]] as const) {
      const onDecide = vi.fn();
      const { stdin, unmount } = render(
        <TrustPrompt theme={defaultTuiTheme} ceremony={CEREMONY_PLAIN} columns={100} onDecide={onDecide} opensOn="reduced" />
      );
      await sleep(SETTLE);
      for (const bytes of keys) {
        stdin.write(bytes);
        await sleep(SETTLE);
      }
      stdin.write("\r");
      await sleep(SETTLE);
      expect(onDecide.mock.calls).toEqual([[expected]]);
      unmount();
    }
  });

  it("remember stays an explicit toggle: Space (armed) + Enter saves `reduced`; ↑, Space, Enter saves `trusted`", async () => {
    for (const [keys, decision] of [[[" "], "reduced"], [[UP, " "], "trusted"]] as const) {
      const clock = testClock();
      const onDecide = vi.fn();
      const { stdin, lastFrame, unmount } = render(
        <TrustPrompt theme={defaultTuiTheme} ceremony={CEREMONY_PLAIN} columns={100} onDecide={onDecide} opensOn="reduced" now={clock.now} />
      );
      await sleep(SETTLE);
      clock.advance(CONSENT_SHORTCUT_ARM_MS);
      for (const bytes of keys) {
        stdin.write(bytes);
        await sleep(SETTLE);
      }
      expect(flatten(lastFrame() ?? "")).toContain("[x] remember (space)");
      expect(onDecide).not.toHaveBeenCalled();
      stdin.write("\r");
      await sleep(SETTLE);
      expect(onDecide.mock.calls).toEqual([[{ kind: "decide", decision, remember: true }]]);
      unmount();
    }
  });

  it("T4b holds on a card opened on 'run reduced': a sentence + one reflex key + Enter never trusts and never saves", async () => {
    for (const bytes of ["\t", UP, DOWN, "\r", " "]) {
      const clock = testClock();
      const onDecide = vi.fn();
      const { stdin, unmount } = render(
        <TrustPrompt theme={defaultTuiTheme} ceremony={CEREMONY_PLAIN} columns={100} onDecide={onDecide} onStrayInput={() => {}}
          opensOn="reduced" now={clock.now} />
      );
      await sleep(SETTLE);
      clock.advance(CONSENT_SHORTCUT_ARM_MS * 10);
      await type(stdin, "ok do this instead");
      stdin.write(bytes);
      await sleep(SETTLE);
      stdin.write("\r");
      await sleep(SETTLE);
      for (const call of onDecide.mock.calls) {
        expect(call[0], `${JSON.stringify(bytes)} must take the safe outcome`).toEqual(REDUCED_SESSION);
      }
      // TUI-B08-b verify INFO 1 — the loop above passes when the card never decides; say which outcome each key gets.
      // Tab, ↑ and ↓ hand the keys back without moving the highlight, so Enter decides reduced, once; Enter and Space
      // after typing leave Enter refused, so nothing is decided.
      const decides = bytes === "\t" || bytes === UP || bytes === DOWN;
      expect(onDecide.mock.calls, JSON.stringify(bytes)).toEqual(decides ? [[REDUCED_SESSION]] : []);
      unmount();
    }
  });
});

describe("TrustPrompt short card (polish #4)", () => {
  it("stays a short card, not a 26-line threat-model wall", () => {
    const { lastFrame } = render(
      <TrustPrompt theme={defaultTuiTheme} ceremony={CEREMONY_PLAIN} columns={100} onDecide={() => {}} />
    );
    const frame = lastFrame() ?? "";
    expect(frame).not.toMatch(/Why this matters/i);
    expect(frame).not.toMatch(/These stay in force either way/i);
    // TUI-B08 — no taller than the card it replaced (15 rows at 100 columns, borders included).
    const lines = frame.split("\n").filter((line) => line.trim().length > 0);
    expect(lines.length).toBeLessThanOrEqual(15);
  });
});
