import { describe, expect, it, vi } from "vitest";
import { render } from "ink-testing-library";
import { OnboardingWizard, onboardingModelStepWindow, wizardAction, wizardBarrierLine, WIZARD_STEPS, WIZARD_STEP_COUNT, type WizardConnectorOption } from "./OnboardingWizard.js";
import { defaultTuiTheme } from "../theme.js";
import type { TuiModelOption } from "../types.js";

const options: readonly TuiModelOption[] = [
  { vendor: "anthropic", label: "Anthropic", defaultModel: "claude-opus-4-8", configured: true, via: "connect" },
  { vendor: "openai", label: "OpenAI", defaultModel: "gpt-5.5", configured: false, via: "none" }
];

const connectors: readonly WizardConnectorOption[] = [
  { id: "linear", label: "Linear", summary: "issues, projects & cycles", auth: "oauth", connected: false },
  { id: "line", label: "LINE", summary: "read & send LINE messages", auth: "api_key", connected: false },
  { id: "sms", label: "SMS (Twilio)", summary: "send & receive SMS/MMS", auth: "local-setup", connected: true }
];

const manyConnectors: readonly WizardConnectorOption[] = Array.from({ length: 120 }, (_, i) => ({
  id: `connector-${i + 1}`,
  label: `Connector ${String(i + 1).padStart(3, "0")}`,
  summary: `tools for connector ${i + 1}`,
  auth: "api_key",
  connected: false
}));

const start = { step: 0, modelSel: 0 } as const;
// Reference steps by name so the tests survive step insertions/reordering.
const MODEL = WIZARD_STEPS.indexOf("model");
const CONN = WIZARD_STEPS.indexOf("connectors");
const INDEX = WIZARD_STEPS.indexOf("index");
const LAST = WIZARD_STEP_COUNT - 1;

describe("the chooser does not eat what a new person types", () => {
  // REGRESSION GUARD for a first-run defect found by driving a real PTY, not by reading code.
  // A brand-new session opens on "how do you want to start?", which REPLACES the composer. Typing
  // "what files are in this folder?" and pressing Enter produced: the sentence appearing NOWHERE on
  // screen afterwards (0 occurrences in the raw capture), and the Enter being read as "choose option
  // 1" — which opened a browser to log in. The first thing a person said to the product was
  // destroyed, and something they never asked for happened instead.
  //
  // The trust ceremony already solved exactly this (TrustPrompt.onStrayInput, whose hint promises
  // "your typing is kept for your next message"). This is the same contract on the wizard.
  const chooser = { mode: "choose", modeSel: 0, step: 0, modelSel: 0, connectorSel: 0 } as const;

  it("hands printable text back instead of swallowing it", () => {
    const result = wizardAction("w", {}, { ...chooser }, 2);
    expect(result.effect).toEqual({ kind: "stray", text: "w" });
    // and it must NOT navigate: typing is not choosing
    expect(result.state.mode).toBe("choose");
    expect(result.state.modeSel).toBe(0);
  });

  it("still owns its own keys — 1, 2 and the arrows are navigation, not text", () => {
    expect(wizardAction("1", {}, { ...chooser, modeSel: 1 }, 2).state.modeSel).toBe(0);
    expect(wizardAction("1", {}, { ...chooser }, 2).effect).toBeUndefined();
    expect(wizardAction("2", {}, { ...chooser }, 2).state.mode).toBe("guided");
    const down = wizardAction("", { downArrow: true }, { ...chooser }, 2);
    expect(down.effect).toBeUndefined();
    expect(down.state.modeSel).toBe(1);
  });

  it("does not hand back control bytes as if they were typing", () => {
    // Ink delivers control keys with a non-printable payload; those are not a sentence.
    // Esc legitimately closes the chooser, so assert on the KIND rather than on absence.
    expect(wizardAction("\u001b", { escape: true }, { ...chooser }, 2).effect).toEqual({ kind: "skip" });
    expect(wizardAction("\u0003", {}, { ...chooser }, 2).effect).toBeUndefined();
  });
});

describe("guided steps do not eat typed prose either (same contract as the chooser)", () => {
  // Audit follow-up: the chooser handed stray text back, but once the user picked the guided path the
  // step machine's fallthrough was `return { state }` — every letter of a typed question vanished.
  it("hands printable text back on every guided step instead of swallowing it", () => {
    for (let step = 0; step < WIZARD_STEP_COUNT; step += 1) {
      const state = { mode: "guided", step, modelSel: 0, connectorSel: 0 } as const;
      const result = wizardAction("w", {}, state, 2, 3);
      expect(result.effect, `step ${WIZARD_STEPS[step]}`).toEqual({ kind: "stray", text: "w" });
      expect(result.state.step, `step ${WIZARD_STEPS[step]} must not advance on text`).toBe(step);
    }
  });

  it("still owns its per-step keys — model-step digits, connectors space, index i are not text", () => {
    const digit = wizardAction("2", {}, { mode: "guided", step: MODEL, modelSel: 0, connectorSel: 0 }, 2, 3);
    expect(digit.effect).toBeUndefined();
    expect(digit.state.modelSel).toBe(1);
    expect(wizardAction(" ", {}, { mode: "guided", step: CONN, modelSel: 0, connectorSel: 0 }, 2, 3).effect)
      .toEqual({ kind: "addConnector", index: 0 });
    const index = wizardAction("i", {}, { mode: "guided", step: INDEX, modelSel: 0, connectorSel: 0 }, 2, 3);
    expect(index.effect).toBeUndefined();
    expect(index.state.pending).toBe("init");
    // …but the same digit on a step that does not own it IS text.
    expect(wizardAction("1", {}, { mode: "guided", step: 0, modelSel: 0, connectorSel: 0 }, 2, 3).effect)
      .toEqual({ kind: "stray", text: "1" });
  });

  it("does not hand back control bytes as if they were typing", () => {
    expect(wizardAction("", {}, { mode: "guided", step: 0, modelSel: 0, connectorSel: 0 }, 2, 3).effect).toBeUndefined();
  });
});

/** Feed a string one key at a time, the way a person types it, and collect every effect. */
function typeInto(text: string, state: Parameters<typeof wizardAction>[2], models = 2, conns = 3) {
  const effects: unknown[] = [];
  let current = state;
  for (const ch of text) {
    const key = ch === "\r" ? { return: true } : {};
    const result = wizardAction(ch === "\r" ? "" : ch, key, current, models, conns, true);
    current = result.state;
    if (result.effect !== undefined) { effects.push(result.effect); }
  }
  return { effects, state: current };
}

describe("prose typed at a wizard step never acts (typing barrier)", () => {
  const guided = (step: number) => ({ mode: "guided", step, modelSel: 0, connectorSel: 0 }) as const;
  const actions = (effects: readonly unknown[]) => effects.filter((e) => (e as { kind: string }).kind !== "stray");

  it("`list files⏎` on the index step does not run /init (it fired twice before)", () => {
    expect(actions(typeInto("list files\r", guided(INDEX)).effects)).toEqual([]);
  });

  it("`is this safe?⏎` — a sentence STARTING with i — does not run /init either", () => {
    const { effects, state } = typeInto("is this safe?\r", guided(INDEX));
    expect(actions(effects)).toEqual([]);
    expect(state.refusedEnter).toBe(true);
  });

  it("`fix 2 bugs⏎` on the model step picks no model", () => {
    expect(actions(typeInto("fix 2 bugs\r", guided(MODEL)).effects)).toEqual([]);
  });

  it("`2 bugs⏎` (a digit FIRST) picks no model: the digit only moved the highlight", () => {
    expect(actions(typeInto("2 bugs\r", guided(MODEL)).effects)).toEqual([]);
  });

  it("`Let me see⏎` / `Show me⏎` on the chooser neither logs in nor closes setup", () => {
    const chooser = { mode: "choose", modeSel: 0, step: 0, modelSel: 0, connectorSel: 0 } as const;
    expect(actions(typeInto("Let me see\r", chooser).effects)).toEqual([]);
    expect(actions(typeInto("Show me\r", chooser).effects)).toEqual([]);
  });

  it("a space inside a sentence on the connectors step connects nothing", () => {
    expect(actions(typeInto("add gmail\r", guided(CONN)).effects)).toEqual([]);
  });

  it("the first arrow after typing only lifts the barrier; the next one moves", () => {
    const typed = typeInto("hi", guided(MODEL)).state;
    const lifted = wizardAction("", { downArrow: true }, typed, 2, 3, true);
    expect(lifted.state.typed).toBe(false);
    expect(lifted.state.modelSel).toBe(0);
    expect(wizardAction("", { downArrow: true }, lifted.state, 2, 3, true).state.modelSel).toBe(1);
  });

  it("Ctrl-C (Ink: `c` + ctrl) leaves setup like Esc and is never typed", () => {
    expect(wizardAction("c", { ctrl: true }, guided(MODEL), 2, 3).effect).toEqual({ kind: "skip" });
    expect(wizardAction("c", { ctrl: true }, { mode: "choose", modeSel: 0, step: 0, modelSel: 0 }, 2).effect).toEqual({ kind: "skip" });
    expect(wizardAction("a", { ctrl: true }, guided(MODEL), 2, 3).effect).toBeUndefined();
  });

  it("paste markers are not the user talking", () => {
    expect(wizardAction("[200~", {}, guided(0), 2, 3).effect).toBeUndefined();
  });

  it("a refused Enter and an armed letter are always explained on screen", () => {
    expect(wizardBarrierLine(typeInto("hi\r", guided(MODEL)).state)).toMatch(/Enter did nothing/);
    expect(wizardBarrierLine(typeInto("i", guided(INDEX)).state)).toMatch(/Enter runs \/init/);
    expect(wizardBarrierLine(guided(MODEL))).toBeUndefined();
  });
});

describe("wizardAction (pure step machine)", () => {
  it("Enter advances from welcome", () => {
    expect(wizardAction("", { return: true }, start, 2).state.step).toBe(1);
  });

  it("right arrow advances", () => {
    expect(wizardAction("", { rightArrow: true }, start, 2).state.step).toBe(1);
  });

  it("left arrow goes back, clamped at 0", () => {
    expect(wizardAction("", { leftArrow: true }, { step: 2, modelSel: 0 }, 2).state.step).toBe(1);
    expect(wizardAction("", { leftArrow: true }, start, 2).state.step).toBe(0);
  });

  it("Enter on the model step picks the selection and advances", () => {
    const r = wizardAction("", { return: true }, { step: MODEL, modelSel: 1 }, 2);
    expect(r.state.step).toBe(MODEL + 1);
    expect(r.effect).toEqual({ kind: "pickModel", index: 1 });
  });

  it("a digit on the model step only moves the highlight — Enter picks", () => {
    const r = wizardAction("2", {}, { step: MODEL, modelSel: 0 }, 2);
    expect(r.state.step).toBe(MODEL);
    expect(r.state.modelSel).toBe(1);
    expect(r.effect).toBeUndefined();
    const picked = wizardAction("", { return: true }, r.state, 2);
    expect(picked.effect).toEqual({ kind: "pickModel", index: 1 });
    expect(picked.state.step).toBe(MODEL + 1);
  });

  it("model-step arrows move the selection within bounds", () => {
    expect(wizardAction("", { downArrow: true }, { step: MODEL, modelSel: 0 }, 2).state.modelSel).toBe(1);
    expect(wizardAction("", { downArrow: true }, { step: MODEL, modelSel: 1 }, 2).state.modelSel).toBe(1);
  });

  it("'i' on the index step arms /init; Enter runs it and moves on", () => {
    const armed = wizardAction("i", {}, { step: INDEX, modelSel: 0 }, 2);
    expect(armed.state.step).toBe(INDEX);
    expect(armed.effect).toBeUndefined();
    const run = wizardAction("", { return: true }, armed.state, 2);
    expect(run.effect).toEqual({ kind: "init" });
    expect(run.state.step).toBe(INDEX + 1);
  });

  it("Enter on the last step finishes", () => {
    expect(wizardAction("", { return: true }, { step: LAST, modelSel: 0 }, 2).effect).toEqual({ kind: "finish" });
  });

  it("Esc exits setup from anywhere", () => {
    expect(wizardAction("", { escape: true }, start, 2).effect).toEqual({ kind: "skip" });
    expect(wizardAction("", { escape: true }, { step: MODEL, modelSel: 0 }, 2).effect).toEqual({ kind: "skip" });
  });

  it("'S' skips the CURRENT STEP only — it advances, never aborts the wizard", () => {
    // welcome → login
    // UPPERCASE. This screen replaces the composer, so a lowercase hotkey collides with ordinary
    // prose — measured: typing "what fi[l]es are in this fo[l]der?" on a real first run opened a
    // browser, because the `l` in "files" was the login key. The rendered hint has always said a
    // capital ("L log in"), so this asserts the contract the screen already printed.
    // `S` only ARMS; Enter confirms (a capital is the first letter of a sentence).
    const skip = (state: Parameters<typeof wizardAction>[2]) =>
      wizardAction("", { return: true }, wizardAction("S", {}, state, 2).state, 2);
    const fromWelcome = skip(start);
    expect(fromWelcome.effect).toBeUndefined();
    expect(fromWelcome.state.step).toBe(1);
    // login → model (the keyless user can still see every later step)
    const fromLogin = skip({ step: 1, modelSel: 0 });
    expect(fromLogin.effect).toBeUndefined();
    expect(fromLogin.state.step).toBe(2);
    // last step: skipping means finishing
    expect(skip({ step: LAST, modelSel: 0 }).effect).toEqual({ kind: "finish" });
  });
});

describe("wizardAction (choose path: quick vs guided)", () => {
  const choose = { mode: "choose", modeSel: 0, step: 0, modelSel: 0 } as const;

  it("Enter on the quick row (sel 0) emits quickStart when a provider is configured", () => {
    const r = wizardAction("", { return: true }, choose, 2, 0, true);
    expect(r.effect).toEqual({ kind: "quickStart" });
    expect(r.state.mode).toBe("quick");
  });

  it("with NO configured provider, the first option opens login instead of a doomed quick start", () => {
    const enter = wizardAction("", { return: true }, choose, 2, 0, false);
    expect(enter.effect).toEqual({ kind: "login" });
    expect(enter.state.mode).toBe("choose"); // stays on the chooser — progress is kept
    const one = wizardAction("1", {}, choose, 2, 0, false);
    expect(one.effect).toBeUndefined();
    expect(wizardAction("", { return: true }, one.state, 2, 0, false).effect).toEqual({ kind: "login" });
  });

  it("digit 1 selects the quick row (Enter starts it); digit 2 enters the guided path at welcome", () => {
    const one = wizardAction("1", {}, { ...choose, modeSel: 1 }, 2, 0, true);
    expect(one.effect).toBeUndefined();
    expect(wizardAction("", { return: true }, one.state, 2, 0, true).effect).toEqual({ kind: "quickStart" });
    const guided = wizardAction("2", {}, choose, 2);
    expect(guided.effect).toBeUndefined();
    expect(guided.state.mode).toBe("guided");
    expect(guided.state.step).toBe(0);
  });

  it("↓ then Enter selects the guided path (sel 1) with no effect", () => {
    const moved = wizardAction("", { downArrow: true }, choose, 2);
    expect(moved.state.modeSel).toBe(1);
    const r = wizardAction("", { return: true }, moved.state, 2);
    expect(r.effect).toBeUndefined();
    expect(r.state.mode).toBe("guided");
  });

  it("'S' skips from the chooser too — and lowercase 's' is TEXT, not a command", () => {
    // UPPERCASE. This screen replaces the composer, so a lowercase hotkey collides with ordinary
    // prose — measured: typing "what fi[l]es are in this fo[l]der?" on a real first run opened a
    // browser, because the `l` in "files" was the login key. The rendered hint has always said a
    // capital ("L log in"), so this asserts the contract the screen already printed.
    const armed = wizardAction("S", {}, choose, 2);
    expect(armed.effect).toBeUndefined();
    expect(wizardAction("", { return: true }, armed.state, 2).effect).toEqual({ kind: "skip" });
    expect(wizardAction("s", {}, choose, 2).effect).toEqual({ kind: "stray", text: "s" });
  });

  it("← on the welcome step returns to the chooser", () => {
    const r = wizardAction("", { leftArrow: true }, { mode: "guided", step: 0, modelSel: 0 }, 2);
    expect(r.state.mode).toBe("choose");
  });
});

describe("wizardAction (connectors step)", () => {
  const at = { mode: "guided", step: CONN, modelSel: 0, connectorSel: 0 } as const;

  it("↑/↓ move the connector selection within bounds", () => {
    expect(wizardAction("", { downArrow: true }, at, 2, 3).state.connectorSel).toBe(1);
    expect(wizardAction("", { downArrow: true }, { ...at, connectorSel: 2 }, 2, 3).state.connectorSel).toBe(2);
    expect(wizardAction("", { upArrow: true }, { ...at, connectorSel: 0 }, 2, 3).state.connectorSel).toBe(0);
  });

  it("space emits addConnector for the highlighted row and stays on the step", () => {
    const r = wizardAction(" ", {}, { ...at, connectorSel: 1 }, 2, 3);
    expect(r.effect).toEqual({ kind: "addConnector", index: 1 });
    expect(r.state.step).toBe(CONN);
  });

  it("Enter advances past connectors (no add effect)", () => {
    const r = wizardAction("", { return: true }, at, 2, 3);
    expect(r.effect).toBeUndefined();
    expect(r.state.step).toBe(CONN + 1);
  });
});

describe("OnboardingWizard (render + keystrokes)", () => {
  const noop = {
    onPickModel: () => {},
    onInit: () => {},
    onFinish: () => {},
    onQuickStart: () => {},
    onSkip: () => {}
  };

  it("opens on the path chooser offering quick + complete setup and a login option", () => {
    const { lastFrame } = render(<OnboardingWizard theme={defaultTuiTheme} options={options} {...noop} />);
    const frame = lastFrame() ?? "";
    expect(frame).toContain("▌ omega");
    expect(frame).toContain("how do you want to start?");
    expect(frame).toContain("quick setup");
    expect(frame).toContain("complete setup");
    expect(frame).toContain("log in"); // the "do all setup" login affordance
  });

  // QA #19 — at 60 cols the one-line "▸ title — description" rows crowded the selection arrow.
  const ESC = String.fromCharCode(27);
  const stripAnsi = (text: string): string => text.split(new RegExp(`${ESC}\\[[0-9;]*m`, "g")).join("");

  it("QA #19 — at 60 cols the choose screen stacks each description under its title", () => {
    const { lastFrame } = render(<OnboardingWizard theme={defaultTuiTheme} options={options} {...noop} columns={60} />);
    const lines = stripAnsi(lastFrame() ?? "").split("\n");
    for (const line of lines) {
      expect(line.length, `line overflows 60 cols: ${JSON.stringify(line)}`).toBeLessThanOrEqual(60);
    }
    // The title row carries only the arrow + numbered title; the description gets its own indented line.
    const titleLine = lines.find((line) => line.includes("1. quick setup"));
    expect(titleLine).toBeDefined();
    expect(titleLine).not.toContain("jump straight into chat");
    expect(lines.some((line) => line.includes("use Anthropic and jump straight into chat"))).toBe(true);
    // The footer swaps to its compact variant (still surfacing the login affordance).
    expect(lines.some((line) => line.includes("L log in"))).toBe(true);
  });

  it("QA #19 — at 100 cols the choose screen keeps its one-line rows", () => {
    const { lastFrame } = render(<OnboardingWizard theme={defaultTuiTheme} options={options} {...noop} columns={100} />);
    const lines = stripAnsi(lastFrame() ?? "").split("\n");
    const titleLine = lines.find((line) => line.includes("1. quick setup"));
    expect(titleLine).toBeDefined();
    expect(titleLine).toContain("jump straight into chat");
  });

  it("pressing 'L' on the chooser emits a login effect; lowercase 'l' is TEXT (Phase ONBOARD)", () => {
    // UPPERCASE. This screen replaces the composer, so a lowercase hotkey collides with ordinary
    // prose — measured: typing "what fi[l]es are in this fo[l]der?" on a real first run opened a
    // browser, because the `l` in "files" was the login key. The rendered hint has always said a
    // capital ("L log in"), so this asserts the contract the screen already printed.
    const r = wizardAction("L", {}, { mode: "choose", modeSel: 0, step: 0, modelSel: 0, connectorSel: 0 }, 3, 0);
    expect(r.effect).toBeUndefined(); // armed…
    expect(wizardAction("", { return: true }, r.state, 3, 0).effect).toEqual({ kind: "login" }); // …Enter confirms
    // The regression this exists for: a lowercase l must never launch an OAuth flow.
    const typed = wizardAction("l", {}, { mode: "choose", modeSel: 0, step: 0, modelSel: 0, connectorSel: 0 }, 3, 0);
    expect(typed.effect).toEqual({ kind: "stray", text: "l" });
  });

  it("with NO configured model the chooser never promises 'quick setup' — it offers 'connect a model'", () => {
    const keyless: readonly TuiModelOption[] = [
      { vendor: "anthropic", label: "Anthropic", defaultModel: "claude-opus-4-8", configured: false, via: "none" }
    ];
    const { lastFrame } = render(<OnboardingWizard theme={defaultTuiTheme} options={keyless} {...noop} />);
    const frame = lastFrame() ?? "";
    expect(frame).toContain("connect a model");
    expect(frame).toContain("look around first");
    expect(frame).not.toContain("quick setup");
    expect(frame).not.toContain("a configured model"); // the old placeholder lie
  });

  it("the quick row names the configured model and fires onQuickStart on Enter", async () => {
    const onQuickStart = vi.fn();
    const { stdin, lastFrame } = render(
      <OnboardingWizard theme={defaultTuiTheme} options={options} {...noop} onQuickStart={onQuickStart} />
    );
    expect(lastFrame() ?? "").toContain("Anthropic"); // the configured model is surfaced on the quick row
    stdin.write("\r"); // choose quick (sel 0)
    await vi.waitFor(() => expect(onQuickStart).toHaveBeenCalled());
  });

  it("a bracketed-pasted digit is text and cannot choose an onboarding path", async () => {
    const onLogin = vi.fn();
    const onStrayInput = vi.fn();
    const { stdin } = render(<OnboardingWizard theme={defaultTuiTheme} options={options} {...noop} onLogin={onLogin} onStrayInput={onStrayInput} />);
    stdin.write("[200~"); stdin.write("2"); stdin.write("[201~");
    await vi.waitFor(() => expect(onStrayInput).toHaveBeenCalledWith("2"));
    expect(onLogin).not.toHaveBeenCalled();
  });

  it("keeps a coalesced pasted digit inert when the closing marker shares its chunk", async () => {
    const onLogin = vi.fn();
    const onStrayInput = vi.fn();
    const { stdin } = render(<OnboardingWizard theme={defaultTuiTheme} options={options} {...noop} onLogin={onLogin} onStrayInput={onStrayInput} />);
    stdin.write("[200~"); stdin.write("2[201~");
    await vi.waitFor(() => expect(onStrayInput).toHaveBeenCalledWith("2"));
    expect(onLogin).not.toHaveBeenCalled();
  });

  it("Backspace and Delete edit the kept draft without choosing setup", async () => {
    const onQuickStart = vi.fn();
    const onStrayInput = vi.fn();
    const onStrayErase = vi.fn();
    const { stdin } = render(
      <OnboardingWizard
        theme={defaultTuiTheme}
        options={options}
        {...noop}
        onQuickStart={onQuickStart}
        onStrayInput={onStrayInput}
        onStrayErase={onStrayErase}
      />
    );
    stdin.write("abc");
    stdin.write("\u007f");
    stdin.write("\u001b[3~");
    await vi.waitFor(() => expect(onStrayErase).toHaveBeenCalledTimes(2));
    stdin.write("\r");
    await vi.waitFor(() => expect(onStrayInput).toHaveBeenCalledWith("abc"));
    expect(onQuickStart).not.toHaveBeenCalled();
  });

  it("guided path (press 2) reaches the welcome step with the indicator", async () => {
    const { stdin, lastFrame } = render(<OnboardingWizard theme={defaultTuiTheme} options={options} {...noop} />);
    stdin.write("2"); // choose guided
    await vi.waitFor(() => {
      const frame = lastFrame() ?? "";
      expect(frame).toContain("welcome");
      expect(frame).toContain(`step 1/${WIZARD_STEP_COUNT}`);
      expect(frame).toContain("▰"); // S28: step progress uses bar segments (▰/▱), distinct from the ●/○ status dots
    });
  });

  it("FIX.1 — the gimmicky 'why' slideshow step is gone; login flows straight to model", async () => {
    const { stdin, lastFrame } = render(<OnboardingWizard theme={defaultTuiTheme} options={options} {...noop} />);
    stdin.write("2"); // choose guided → welcome
    await vi.waitFor(() => { expect(lastFrame() ?? "").toContain("welcome"); });
    stdin.write("\r"); // welcome → login
    await vi.waitFor(() => {
      const f = lastFrame() ?? "";
      expect(f).toContain("log in / add a provider");
      expect(f).not.toContain("what omega can do for you"); // the slideshow step was removed
    });
    stdin.write("\r"); // login → model DIRECTLY (configured option → Enter advances; no 'why' hop)
    await vi.waitFor(() => { expect(lastFrame() ?? "").toContain("pick your model"); });
  });

  it("guided path advances to the model step", async () => {
    const { stdin, lastFrame } = render(<OnboardingWizard theme={defaultTuiTheme} options={options} {...noop} />);
    stdin.write("2"); // choose guided → welcome
    await vi.waitFor(() => { expect(lastFrame() ?? "").toContain("welcome"); });
    stdin.write("\r"); // welcome → login
    await vi.waitFor(() => { expect(lastFrame() ?? "").toContain("log in / add a provider"); });
    stdin.write("\r"); // login → model (configured provider → Enter advances)
    await vi.waitFor(() => {
      const frame = lastFrame() ?? "";
      expect(frame).toContain(`step ${MODEL + 1}/${WIZARD_STEP_COUNT}`);
      expect(frame).toContain("pick your model");
      expect(frame).toContain("Anthropic");
    });
  });

  it("FIX.1 — login step is ACTIONABLE: Enter logs in when no provider is configured (doesn't silently skip)", () => {
    const unconfigured: readonly TuiModelOption[] = [
      { vendor: "anthropic", label: "Anthropic", defaultModel: "claude-opus-4-8", configured: false, via: "none" }
    ];
    // welcome(0) → login(1). On the login step with NO provider configured, Enter emits a login effect (not advance).
    const atLogin = { mode: "guided" as const, step: 1, modelSel: 0 };
    const r = wizardAction("", { return: true }, atLogin, unconfigured.length, 0, unconfigured.some((o) => o.configured));
    expect(r.effect).toEqual({ kind: "login" });
    expect(r.state.step).toBe(1); // stayed on login (didn't skip past)
  });

  it("login step names model-vendor login vs org/account login (email-code / password)", async () => {
    const keyless: readonly TuiModelOption[] = [
      { vendor: "anthropic", label: "Anthropic", defaultModel: "claude-opus-4-8", configured: false, via: "none" }
    ];
    const { stdin, lastFrame } = render(<OnboardingWizard theme={defaultTuiTheme} options={keyless} {...noop} />);
    stdin.write("2");
    await vi.waitFor(() => { expect(lastFrame() ?? "").toContain("welcome"); });
    stdin.write("\r");
    await vi.waitFor(() => {
      const frame = lastFrame() ?? "";
      expect(frame).toContain("log in / add a provider");
      expect(frame).toMatch(/connect a model/i);
      expect(frame).toContain("omega account login");
      expect(frame).toMatch(/email code/i);
    });
  });

  it("S then Enter closes setup from the chooser; S alone only asks", async () => {
    const onSkip = vi.fn();
    const { stdin, lastFrame } = render(<OnboardingWizard theme={defaultTuiTheme} options={options} {...noop} onSkip={onSkip} />);
    stdin.write("S");
    await vi.waitFor(() => expect(lastFrame() ?? "").toContain("Enter closes setup"));
    expect(onSkip).not.toHaveBeenCalled();
    stdin.write("\r");
    await vi.waitFor(() => expect(onSkip).toHaveBeenCalled());
  });

  it("W1-11 — the guided footer names the honest esc behavior: close, and it won't auto-open again", async () => {
    const { stdin, lastFrame } = render(<OnboardingWizard theme={defaultTuiTheme} options={options} {...noop} />);
    stdin.write("2"); // choose guided → welcome (the footer renders on every guided step)
    await vi.waitFor(() => {
      const frame = stripAnsi(lastFrame() ?? "");
      expect(frame).toContain("esc close — won't auto-open");
      expect(frame).not.toContain("esc exit setup"); // the old copy hid that the close now sticks
    });
  });

  it("renders the host's transient notice above the step, and fires onStepChange when the step moves", async () => {
    const onStepChange = vi.fn();
    const { stdin, lastFrame } = render(
      <OnboardingWizard
        theme={defaultTuiTheme}
        options={options}
        {...noop}
        notice="No model connected yet — you can /login later."
        onStepChange={onStepChange}
      />
    );
    stdin.write("2"); // choose guided → welcome (a mode change counts as a step change)
    await vi.waitFor(() => {
      expect(lastFrame() ?? "").toContain("No model connected yet — you can /login later.");
      expect(onStepChange).toHaveBeenCalled();
    });
    onStepChange.mockClear();
    stdin.write("\r"); // welcome → login: the host gets another chance to clear the note
    await vi.waitFor(() => expect(onStepChange).toHaveBeenCalled());
  });

  it("guided path reaches a connectors step listing Linear/LINE/SMS with honest auth hints, and space connects one", async () => {
    const onAddConnector = vi.fn();
    const { stdin, lastFrame } = render(
      <OnboardingWizard theme={defaultTuiTheme} options={options} connectors={connectors} {...noop} onAddConnector={onAddConnector} />
    );
    stdin.write("2"); // choose guided → welcome
    await vi.waitFor(() => { expect(lastFrame() ?? "").toContain("welcome"); });
    stdin.write("\r"); // welcome → login
    await vi.waitFor(() => { expect(lastFrame() ?? "").toContain("log in / add a provider"); });
    stdin.write("\r"); // login → model (configured provider → Enter advances; no 'why' hop)
    await vi.waitFor(() => { expect(lastFrame() ?? "").toContain("pick your model"); });
    stdin.write("\r"); // model → connectors
    await vi.waitFor(() => {
      const frame = lastFrame() ?? "";
      expect(frame).toContain("connect your tools");
      expect(frame).toContain("Linear");
      expect(frame).toContain("LINE");
      expect(frame).toContain("SMS (Twilio)");
      // An oauth recipe needs an OAuth app the user registers (its setup note says so): never "logs in on use".
      expect(frame).toContain("needs an OAuth app");
      expect(frame).not.toContain("logs in on use");
      expect(frame).toContain("needs a key");
    });
    stdin.write(" "); // connect the highlighted (first) connector
    await vi.waitFor(() => expect(onAddConnector).toHaveBeenCalledWith("linear"));
  });

  it("BUG-006: Esc while 'L' login confirmation is pending cancels pending login ONLY instead of skipping wizard", () => {
    const base = { mode: "choose", modeSel: 0, step: 0, modelSel: 0, connectorSel: 0 } as const;
    const armed = wizardAction("L", {}, base, 3, 0);
    expect(armed.state.pending).toBe("login");
    const cancelled = wizardAction("", { escape: true }, armed.state, 3, 0);
    expect(cancelled.effect).toBeUndefined();
    expect(cancelled.state.pending).toBeUndefined();
    expect(cancelled.state.mode).toBe("choose");
  });

  it.each([24, 34])("connectors step keeps its chrome visible at %i terminal rows", (rows) => {
    const { lastFrame } = render(
      <OnboardingWizard
        theme={defaultTuiTheme}
        options={options}
        connectors={manyConnectors}
        {...noop}
        rows={rows}
        initialState={{ mode: "guided", step: CONN, modelSel: 0, connectorSel: 0 }}
      />
    );
    const frame = stripAnsi(lastFrame() ?? "").trimEnd();
    expect(frame).toContain(`step ${CONN + 1}/${WIZARD_STEP_COUNT}`);
    expect(frame).toContain("connect your tools");
    expect(frame).toMatch(/▸ .*Connector 001/);
    expect(frame).toContain("1-");
    expect(frame).toContain("of 120");
    expect(frame.split("\n").length).toBeLessThanOrEqual(rows);
  });

  it("moving to the last connector keeps it visible and windows out the first", async () => {
    const view = render(
      <OnboardingWizard
        theme={defaultTuiTheme}
        options={options}
        connectors={manyConnectors}
        {...noop}
        rows={24}
        initialState={{ mode: "guided", step: CONN, modelSel: 0, connectorSel: 0 }}
      />
    );
    for (let i = 1; i < manyConnectors.length; i += 1) {
      view.stdin.write("\u001b[B");
    }
    await vi.waitFor(() => {
      const frame = stripAnsi(view.lastFrame() ?? "").trimEnd();
      expect(frame).toContain(`step ${CONN + 1}/${WIZARD_STEP_COUNT}`);
      expect(frame).toContain("connect your tools");
      expect(frame).toMatch(/▸ .*Connector 120/);
      expect(frame).not.toContain("Connector 001");
      expect(frame).toContain("of 120");
      expect(frame.split("\n").length).toBeLessThanOrEqual(24);
    });
  });

  it("BUG-004: onboardingModelStepWindow keeps active cursor visible inside viewport height", () => {
    const winTop = onboardingModelStepWindow(30, 0, 30);
    expect(winTop.windowed).toBe(true);
    expect(winTop.start).toBe(0);
    expect(winTop.count).toBeGreaterThan(0);
    expect(winTop.count).toBeLessThan(30);
    const winMid = onboardingModelStepWindow(30, 18, 30);
    expect(winMid.start).toBeLessThanOrEqual(18);
    expect(winMid.start + winMid.count).toBeGreaterThan(18);
  });

  it("BUG-011: async Ollama probe arriving after mount does not hijack option 1 under cursor", async () => {
    const cold: readonly TuiModelOption[] = [
      { vendor: "anthropic", label: "Anthropic", defaultModel: "claude-opus-4-8", configured: false, via: "none" }
    ];
    const withOllama: readonly TuiModelOption[] = [
      ...cold,
      { vendor: "ollama", label: "Ollama (local)", defaultModel: "qwen3:8b", configured: true, via: "local" }
    ];
    const { lastFrame, rerender } = render(<OnboardingWizard theme={defaultTuiTheme} options={cold} {...noop} columns={100} />);
    expect(stripAnsi(lastFrame() ?? "")).toContain("1. connect a model");
    rerender(<OnboardingWizard theme={defaultTuiTheme} options={withOllama} {...noop} columns={100} />);
    await vi.waitFor(() => expect(stripAnsi(lastFrame() ?? "")).toContain("Ollama (local) (qwen3:8b) detected locally"));
    expect(stripAnsi(lastFrame() ?? "")).toContain("1. connect a model");
    expect(stripAnsi(lastFrame() ?? "")).not.toContain("1. quick setup");
  });

  it("BUG-019: at 80 cols the choose screen stacks descriptions cleanly without mid-word wrapping", () => {
    const { lastFrame } = render(<OnboardingWizard theme={defaultTuiTheme} options={options} {...noop} columns={80} />);
    const lines = stripAnsi(lastFrame() ?? "").split("\n");
    const titleLine = lines.find((line) => line.includes("1. quick setup"));
    expect(titleLine).toBeDefined();
    expect(titleLine).not.toContain("jump straight into chat");
    expect(lines.some((line) => line.includes("use Anthropic and jump straight into chat"))).toBe(true);
  });
});
