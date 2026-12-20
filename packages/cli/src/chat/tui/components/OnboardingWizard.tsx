import { Box, Text, useInput, useStdout } from "ink";
import { useRef, useState } from "react";
import type { TuiModelOption, WithTheme } from "../types.js";
import { ModelPickerRow } from "./ModelPicker.js";
import { recommendedModelVendor } from "../../onboarding-model-picker.js";
import { carriesPasteMarker, sanitizeStrayPromptText } from "../terminal-input.js";

/** The guided-path onboarding steps, in order. */
export const WIZARD_STEPS = ["welcome", "login", "model", "connectors", "index", "ready"] as const;
export type WizardStep = (typeof WIZARD_STEPS)[number];
export const WIZARD_STEP_COUNT = WIZARD_STEPS.length;

/** A connector row the wizard renders. Structurally a subset of `ConnectorStatus` from `connectors.ts`. */
export interface WizardConnectorOption {
  readonly id: string;
  readonly label: string;
  readonly summary: string;
  readonly auth: string;
  readonly connected: boolean;
}

/**
 * Onboarding has two real paths, chosen on the first screen:
 * - `quick`   — express: pick the best already-configured model and drop straight into chat.
 * - `guided`  — the full stepwise tour (welcome → login → model → connectors → index → ready), each step actionable.
 * `choose` is the entry screen that offers the two. `undefined` is treated as `guided` so the
 * pure step machine (and its existing tests) keep working unchanged when a mode isn't supplied.
 */
export type WizardMode = "choose" | "quick" | "guided";

/** The action a letter hotkey is waiting to confirm with Enter. */
export type WizardPending = "login" | "skip" | "init";

const STEP_TITLES: Record<WizardStep, string> = {
  welcome: "welcome",
  login: "log in / add a provider",
  model: "pick your model",
  connectors: "connect your tools",
  index: "index this project",
  ready: "you're set"
};

interface WizardKey {
  readonly leftArrow?: boolean;
  readonly rightArrow?: boolean;
  readonly upArrow?: boolean;
  readonly downArrow?: boolean;
  readonly return?: boolean;
  readonly escape?: boolean;
  readonly backspace?: boolean;
  readonly delete?: boolean;
  /** Ink reports Ctrl-C as `c` with `ctrl`; a chord is never text and never a step key. */
  readonly ctrl?: boolean;
  readonly meta?: boolean;
}

export interface WizardState {
  /** Current physical input line, distinct from earlier retained draft lines. */
  readonly strayLine?: string;
  /**
   * The user has TYPED at the chooser, so Enter no longer decides.
   *
   * Same barrier the trust ceremony keeps: "letters are the user talking, Enter is refused once the
   * user has typed, and only Esc or a navigation key decides." Without it, a first-run session that
   * opens on this screen turns the Enter ending someone's opening sentence into "yes, open a browser
   * and log in" — a decision they never made, from a keystroke that meant "send".
   */
  readonly typed?: boolean;
  /** Enter was just refused because of {@link WizardState.typed}; the screen says why. */
  readonly refusedEnter?: boolean;
  /**
   * A letter hotkey ASKED for its action; the next Enter performs it and any other key cancels it.
   * The letters are also the first letters of sentences — `L`et me…, `S`how me…, `i`s this… — and
   * this screen replaces the composer, so a single letter used to open a browser login, close setup
   * or start `/init` (measured: typing `list files` on the index step fired /init twice).
   */
  readonly pending?: WizardPending | undefined;
  /** Current path. `undefined` === `guided` for back-compat with the pure step tests. */
  readonly mode?: WizardMode;
  /** Highlighted row on the choose screen: 0 = quick, 1 = guided. */
  readonly modeSel?: number;
  /** Index into WIZARD_STEPS (guided path only). */
  readonly step: number;
  /** Highlighted row on the model step. */
  readonly modelSel: number;
  /** Highlighted row on the connectors step. */
  readonly connectorSel?: number;
}

export type WizardEffect =
  | { readonly kind: "pickModel"; readonly index: number }
  | { readonly kind: "addConnector"; readonly index: number }
  | { readonly kind: "init" }
  | { readonly kind: "finish" }
  | { readonly kind: "quickStart" }
  | { readonly kind: "login" }
  /**
   * Printable text the user typed at the chooser, which this overlay does not own.
   *
   * The wizard REPLACES the composer, so without this the first thing a new person types is
   * destroyed by the screen that greeted them. Measured before this existed: a brand-new run typed
   * "what files are in this folder?" and the sentence appeared NOWHERE afterwards — every character
   * fell through to `return { state }` — while the Enter that ended it was read as "choose option 1"
   * and opened a browser. The trust ceremony already solved exactly this (`TrustPrompt.onStrayInput`,
   * whose hint promises "your typing is kept for your next message"); this is the same contract.
   */
  | { readonly kind: "stray"; readonly text: string }
  | { readonly kind: "skip" };

export interface WizardResult {
  readonly state: WizardState;
  readonly effect?: WizardEffect;
}

/**
 * Pure state transition for the onboarding wizard — exported so the full machine
 * (choose path → guided steps, advance, back, model selection, /init, finish,
 * quick-start, skip) is testable without Ink. The component owns the *only*
 * `useInput`, so there is never a second key handler fighting for a keystroke.
 *
 * - Esc → leave setup (the host prints a one-line recap of what remains AND persists the
 *   decline, so a closed wizard never auto-opens on the next launch — W1-11).
 * - `s` → skip the CURRENT STEP only (advance); on the chooser/last step it exits/finishes.
 * - On the **choose** screen: `↑/↓` move the selection; `1` quick-starts (or opens
 *   login when nothing is configured yet), `2` enters the guided path; `Enter`/`→`
 *   confirms the highlighted path.
 * - In the **guided** path: `← / →` move between steps (clamped); `←` on the
 *   welcome step returns to the chooser. On the model step, `↑/↓` move the
 *   selection and digits 1-9 jump the highlight. `Enter` advances; on the model step it
 *   also emits `pickModel`; on the last step it emits `finish`; on the index step `i`
 *   arms `/init` and the next `Enter` runs it.
 * - Everywhere: printable text is the user TALKING (handed back as `stray`) and disarms
 *   Enter and the step keys until an arrow is pressed — the trust ceremony's barrier. No
 *   single prose keystroke picks a model, connects a tool or starts `/init`.
 * - Ctrl-C leaves setup exactly like Esc; no other ctrl/meta chord is text.
 */
export function wizardAction(ch: string, key: WizardKey, input: WizardState, modelCount: number, connectorCount = 0, providerConfigured = false): WizardResult {
  const last = WIZARD_STEP_COUNT - 1;
  const mode: WizardMode = input.mode ?? "guided";

  // BUG-006: Esc while a letter hotkey (L/S/i) is waiting for Enter cancels ONLY that pending
  // confirmation rather than closing & permanently suppressing the entire onboarding wizard.
  if (key.escape && input.pending !== undefined) {
    return { state: { ...input, pending: undefined } };
  }
  // Esc (when no pending confirmation is open) and Ctrl-C → exit setup (progress recap is the host's job).
  if (key.escape || (key.ctrl === true && ch === "c")) {
    return { state: input, effect: { kind: "skip" } };
  }
  if (key.ctrl === true || key.meta === true) {
    return { state: input };
  }
  // An arrow is an unambiguous act of navigating. The FIRST one after typing only lifts the barrier
  // and moves nothing (consent-gesture rule 6 — `→` on the chooser or the model step would otherwise
  // decide something); otherwise it cancels a pending letter and does its normal job below.
  const navigating = key.upArrow === true || key.downArrow === true || key.leftArrow === true || key.rightArrow === true;
  if (navigating && (input.typed === true || input.refusedEnter === true)) {
    return { state: { ...input, typed: false, refusedEnter: false, pending: undefined } };
  }
  const state: WizardState = navigating ? { ...input, pending: undefined } : input;
  const typed = state.typed === true;
  // Paste markers (Ink hands them over as `[200~`/`[201~`) and escape bytes are not the user talking.
  const spoken = sanitizeStrayPromptText(ch);
  const stray = (): WizardResult => spoken !== undefined
    ? { state: { ...state, typed: true, refusedEnter: false, pending: undefined }, effect: { kind: "stray", text: spoken } }
    : { state };
  const skipCurrent = (next: WizardState): WizardResult => mode === "choose"
    ? { state: next, effect: { kind: "skip" } }
    : next.step >= last
      ? { state: next, effect: { kind: "finish" } }
      : { state: { ...next, step: next.step + 1 } };

  // Enter confirms a pending letter; ANY other key has already cancelled it (see `stray`/arrows).
  if (key.return && state.pending !== undefined) {
    const next: WizardState = { ...state, pending: undefined };
    if (state.pending === "login") {
      return { state: next, effect: { kind: "login" } };
    }
    if (state.pending === "init") {
      return { state: { ...next, step: Math.min(last, next.step + 1) }, effect: { kind: "init" } };
    }
    return skipCurrent(next);
  }
  // The Enter that ended a sentence typed at this screen does not choose, advance, pick or finish.
  if (key.return && typed) {
    return { state: { ...state, refusedEnter: true } };
  }

  // `S` skips the CURRENT step (on the chooser it exits, on the last step it finishes); `L` opens the
  // login menu from anywhere. UPPERCASE ONLY, and each only ARMS: lowercase letters are text (a bare
  // `l` in "fi[l]es" used to open a browser), and a capital is the first letter of a sentence.
  if (!typed && (ch === "S" || ch === "L")) {
    return { state: { ...state, pending: ch === "S" ? "skip" : "login" } };
  }

  // Entry screen: choose quick vs guided. With NO configured provider the first option IS the
  // real action (connect a model → login) — never a "quick setup" that can't happen.
  if (mode === "choose") {
    const modeSel = state.modeSel ?? 0;
    const firstOption = (): WizardResult =>
      providerConfigured
        ? { state: { ...state, mode: "quick" }, effect: { kind: "quickStart" } }
        : { state, effect: { kind: "login" } };
    if (key.upArrow && modeSel > 0) {
      return { state: { ...state, modeSel: modeSel - 1 } };
    }
    if (key.downArrow && modeSel < 1) {
      return { state: { ...state, modeSel: modeSel + 1 } };
    }
    // `1` highlights the first row (its action — a login or a model switch — waits for Enter); `2`
    // only navigates, so it still enters the guided path at once.
    if (ch === "1" && !typed) {
      return { state: { ...state, modeSel: 0 } };
    }
    if (ch === "2" && !typed) {
      return { state: { ...state, mode: "guided", step: 0 } };
    }
    if (key.return || key.rightArrow) {
      return modeSel === 0
        ? firstOption()
        : { state: { ...state, mode: "guided", step: 0 } };
    }
    // Anything printable that the chooser does not own is the user TALKING, not navigating. Hand it
    // back rather than eating it: without this the opening sentence of a first session is destroyed.
    return stray();
  }

  const stepName = WIZARD_STEPS[state.step];

  // Left/back. On the welcome step, return to the chooser.
  if (key.leftArrow) {
    if (state.step === 0) {
      return { state: { ...state, mode: "choose", modeSel: state.modeSel ?? 0 } };
    }
    return { state: { ...state, step: Math.max(0, state.step - 1) } };
  }

  // Model-step selection movement + digit jump. A digit only MOVES the highlight: picking a model
  // persists it for the project, and "2 bugs to fix" must not do that. Enter confirms.
  if (stepName === "model") {
    if (key.upArrow && state.modelSel > 0) {
      return { state: { ...state, modelSel: state.modelSel - 1 } };
    }
    if (key.downArrow && state.modelSel < modelCount - 1) {
      return { state: { ...state, modelSel: state.modelSel + 1 } };
    }
    const digit = /^[1-9]$/.test(ch) ? Number(ch) : Number.NaN;
    if (!typed && digit >= 1 && digit <= Math.min(modelCount, 9)) {
      return { state: { ...state, modelSel: digit - 1 } };
    }
  }

  // Connectors-step selection movement + add. Space adds the highlighted connector (stay on the
  // step so multiple can be added); Enter/→ advances like every other step.
  if (stepName === "connectors") {
    const sel = state.connectorSel ?? 0;
    if (key.upArrow && sel > 0) {
      return { state: { ...state, connectorSel: sel - 1 } };
    }
    if (key.downArrow && sel < connectorCount - 1) {
      return { state: { ...state, connectorSel: sel + 1 } };
    }
    if (ch === " " && connectorCount > 0 && !typed) {
      return { state, effect: { kind: "addConnector", index: sel } };
    }
  }

  // Index step: `i` ARMS /init; the Enter right after it runs it and moves on.
  if (stepName === "index" && ch.toLowerCase() === "i" && !typed) {
    return { state: { ...state, pending: "init" } };
  }

  // Right/Enter → advance (with per-step side effects). The login step advances like any other; `L`
  // (handled above, from anywhere) opens the auth menu — so navigation stays consistent.
  if (key.rightArrow || key.return) {
    // FIX.1 — make the login step ACTIONABLE: if no provider is configured yet, Enter opens login (don't let the
    // user silently skip past the one step that matters). Once configured, Enter advances like any other step.
    if (stepName === "login" && !providerConfigured) {
      return { state, effect: { kind: "login" } };
    }
    if (stepName === "model") {
      return { state: { ...state, step: Math.min(last, state.step + 1) }, effect: { kind: "pickModel", index: state.modelSel } };
    }
    if (state.step >= last) {
      return { state, effect: { kind: "finish" } };
    }
    return { state: { ...state, step: Math.min(last, state.step + 1) } };
  }

  // The guided steps own exactly the keys handled above (arrows, Enter, S, L, model-step digits,
  // connectors space, index `i`). Any OTHER printable text is the user TALKING at a screen that
  // replaced the composer — hand the prose back exactly like the chooser does.
  return stray();
}

/**
 * The one line that explains the barrier, or undefined when there is nothing to explain. Pure. A
 * refused Enter or an armed letter must never be silent — the old chooser refused Enter with no
 * word on screen, which reads as "the app is stuck".
 */
export function wizardBarrierLine(state: WizardState): string | undefined {
  const mode: WizardMode = state.mode ?? "guided";
  if (state.refusedEnter === true) {
    return "you were typing, so Enter did nothing — your text is kept for your message · press an arrow key to use this screen";
  }
  if (state.pending === "login") {
    return "Enter opens the login menu · any other key cancels";
  }
  if (state.pending === "init") {
    return "Enter runs /init now (scans files, builds a map) · any other key cancels";
  }
  if (state.pending === "skip") {
    return mode === "choose"
      ? "Enter closes setup · any other key cancels"
      : state.step >= WIZARD_STEP_COUNT - 1
        ? "Enter finishes setup · any other key cancels"
        : "Enter skips this step · any other key cancels";
  }
  if (state.typed === true) {
    return "your typing is kept for your message · press an arrow key to use this screen";
  }
  return undefined;
}

/** A row of step dots with a `step n/N` label. */
function StepIndicator({ theme, step }: WithTheme & { readonly step: number }) {
  return (
    <Box>
      {/* S28: the step PROGRESS uses bar segments `▰/▱`, distinct from the `●/○` that elsewhere means STATUS
          (model ready / connector connected) — so the same glyph doesn't carry three meanings in one wizard. */}
      {WIZARD_STEPS.map((name, i) => (
        <Text key={name} color={i === step ? theme.accentBright : i < step ? theme.accent : theme.dim}>
          {i <= step ? "▰ " : "▱ "}
        </Text>
      ))}
      <Text color={theme.muted}>{`  step ${step + 1}/${WIZARD_STEP_COUNT}`}</Text>
    </Box>
  );
}

export interface OnboardingWizardProps extends WithTheme {
  readonly options: readonly TuiModelOption[];
  readonly connectors?: readonly WizardConnectorOption[];
  /** When present, replace local setup with a truthful remote-management notice. */
  readonly remoteOrigin?: string;
  readonly onPickModel: (vendor: string) => void;
  readonly onAddConnector?: (id: string) => void;
  readonly onInit: () => void;
  readonly onFinish: () => void;
  readonly onQuickStart: () => void;
  readonly onSkip: () => void;
  /** Text typed at the chooser that this overlay does not own — handed to the composer draft. */
  readonly onStrayInput?: (text: string) => void;
  /** Backspace/Delete while the wizard is up: remove the last character of the kept draft. */
  readonly onStrayErase?: () => void;
  readonly onCommand?: (line: string) => void;
  readonly initialState?: WizardState;
  readonly onStateChange?: (state: WizardState) => void;
  /** Open the login / add-a-provider menu (Phase ONBOARD) — the key "do all setup" action. */
  readonly onLogin?: () => void;
  /**
   * A transient one-line note rendered above the current step (e.g. "No model connected yet — you can
   * /login later."). Owned by the host so it can outlive a re-render but NOT a step change: the host
   * clears it via {@link OnboardingWizardProps.onStepChange}. Never printed to the transcript.
   */
  readonly notice?: string;
  /** Fires whenever the visible step (or path) changes — the host uses it to clear a stale `notice`. */
  readonly onStepChange?: () => void;
  /** Terminal width; defaults to the live stdout columns. Drives the narrow-terminal stacked layout. */
  readonly columns?: number;
  /** Terminal height; defaults to the live stdout rows. Drives model and connector list windowing. */
  readonly rows?: number;
}

/**
 * Pure viewport windowing for the model and connector steps so the step header, active `▸` cursor, and
 * footer hints always remain visible at standard terminal heights (`110x34`, `80x24`, etc.).
 */
export function onboardingModelStepWindow(
  total: number,
  sel: number,
  rows: number | undefined
): { readonly start: number; readonly count: number; readonly windowed: boolean } {
  if (total <= 0) return { start: 0, count: 0, windowed: false };
  // StepIndicator + rounded box borders/padding + title + subtitle + hints + status bar + spare row.
  const FIXED_CHROME_ROWS = 17;
  if (rows !== undefined && Number.isFinite(rows) && rows > 0) {
    const maxRows = Math.max(4, Math.floor(rows) - FIXED_CHROME_ROWS);
    if (total <= maxRows) return { start: 0, count: total, windowed: false };
    const count = Math.max(3, maxRows - 2);
    const start = Math.min(Math.max(0, sel - Math.floor(count / 2)), Math.max(0, total - count));
    return { start, count, windowed: true };
  }
  if (total <= 12) return { start: 0, count: total, windowed: false };
  const count = 10;
  const start = Math.min(Math.max(0, sel - Math.floor(count / 2)), Math.max(0, total - count));
  return { start, count, windowed: true };
}

/**
 * The first-run onboarding wizard. It opens on a path chooser — **quick start**
 * (express: best configured model, straight into chat) or **guided setup** (the
 * full welcome → model → project index → ready tour). A single `useInput` drives
 * every screen; the model step reuses `ModelPickerRow` purely for display so no
 * second handler competes for keys.
 */
export function OnboardingWizard({ theme, options, connectors = [], remoteOrigin, onPickModel, onAddConnector, onInit, onFinish, onQuickStart, onSkip, onLogin, notice, onStepChange, columns, rows, onStrayInput, onStrayErase, onCommand, initialState, onStateChange}: OnboardingWizardProps) {
  const [state, setRenderedState] = useState<WizardState>(initialState ?? { mode: "choose", modeSel: 0, step: 0, modelSel: 0, connectorSel: 0 });
  // The key handler reads the LIVE state from a ref. `useInput` re-subscribes in a passive effect, so a
  // key arriving before that effect flushes (fast typing, a loaded machine) ran against the previous
  // screen's state — measured: `2` then `S` landed on the chooser and armed "close setup".
  const stateRef = useRef(state);
  const pastingRef = useRef(false);
  const setState = (next: WizardState): void => {
    stateRef.current = next;
    setRenderedState(next);
    onStateChange?.(next);
  };
  const { stdout } = useStdout();
  const cols = columns ?? stdout?.columns ?? 80;
  const effectiveRows = rows ?? stdout?.rows;
  // BUG-011: Prevent an async background local-server probe (e.g. Ollama completing ~1s after mount)
  // from silently mutating Option 1 from "connect a model" to "quick setup — use Ollama" under the
  // user's cursor. Non-local credentials (stored/env) always update immediately; local servers only
  // drive Option 1 if they were already detected before the chooser mounted.
  const initialLocalConfiguredRef = useRef(options.some((o) => o.configured && o.via === "local"));
  const nonLocalConfigured = options.filter((o) => o.configured && o.vendor !== "echo" && o.via !== "local");
  const chooseConfiguredOption = nonLocalConfigured.length > 0
    ? recommendedModelVendor(nonLocalConfigured)
    : initialLocalConfiguredRef.current
      ? recommendedModelVendor(options.filter((o) => o.configured && o.vendor !== "echo"))
      : undefined;
  const asyncLocalDetected = nonLocalConfigured.length === 0 && !initialLocalConfiguredRef.current
    ? options.find((o) => o.configured && o.via === "local")
    : undefined;

  useInput((ch, key) => {
    const marker = carriesPasteMarker(ch);
    const pastePayload = pastingRef.current || marker;
    if (marker && /\[200~/.test(ch)) { pastingRef.current = true; }
    if (marker && /\[201~/.test(ch)) { pastingRef.current = false; }
    if (remoteOrigin !== undefined) {
      if (key.escape || key.return || ch.toLowerCase() === "s" || ch.toLowerCase() === "q") {
        onSkip();
      }
      return;
    }
    const current = stateRef.current;
    // Ink reports terminal Backspace as `backspace` (and Delete as `delete`). These keys edit the
    // draft the wizard has been keeping for the composer; they are never wizard actions. Preserve
    // the typing barrier so erasing cannot turn a sentence into an accidental setup decision.
    if ((key.backspace === true || key.delete === true) && key.meta !== true) {
      onStrayErase?.();
      return;
    }
    const currentMode: WizardMode = current.mode ?? "guided";
    const providerConfigured = currentMode === "choose"
      ? chooseConfiguredOption !== undefined
      : options.some((o) => o.configured && o.vendor !== "echo");
    const pastedText = sanitizeStrayPromptText(ch);
    const result = pastePayload
      ? { state: { ...current, typed: pastedText !== undefined || current.typed === true, refusedEnter: false, pending: undefined }, ...(pastedText !== undefined ? { effect: { kind: "stray" as const, text: pastedText } } : {}) }
      : wizardAction(ch, key, current, options.length, connectors.length, providerConfigured);
    const typedEnter = key.return && current.typed === true && current.pending === undefined;
    const command = typedEnter && current.strayLine?.trimStart().startsWith("/") === true && onCommand !== undefined;
    const next = result.effect?.kind === "stray"
      ? { ...result.state, strayLine: (current.strayLine ?? "") + result.effect.text }
      : typedEnter
        ? { ...result.state, strayLine: "", ...(command ? { refusedEnter: false } : {}) }
        : result.state;
    setState(next);
    if (typedEnter) {
      // Enter still never consents to setup. Keep prose boundaries, and dispatch only an
      // explicitly typed slash line through the host's normal command path.
      if (command) onCommand?.(current.strayLine!);
      else onStrayInput?.("\n");
      return;
    }
    if (result.state.step !== current.step || result.state.mode !== current.mode) {
      onStepChange?.(); // a step-scoped notice must not linger onto the next screen
    }
    const effect = result.effect;
    if (!effect) {
      return;
    }
    if (effect.kind === "pickModel") {
      const picked = options[effect.index];
      if (picked) {
        onPickModel(picked.vendor);
      }
    } else if (effect.kind === "addConnector") {
      const picked = connectors[effect.index];
      if (picked) {
        onAddConnector?.(picked.id);
      }
    } else if (effect.kind === "init") {
      onInit();
    } else if (effect.kind === "finish") {
      onFinish();
    } else if (effect.kind === "quickStart") {
      onQuickStart();
    } else if (effect.kind === "login") {
      onLogin?.();
    } else if (effect.kind === "skip") {
      onSkip();
    } else if (effect.kind === "stray") {
      onStrayInput?.(effect.text);
    }
  });

  const mode: WizardMode = state.mode ?? "guided";

  if (remoteOrigin !== undefined) {
    return <RemoteManagedOnboardingNotice theme={theme} origin={remoteOrigin} />;
  }

  const barrier = wizardBarrierLine(state);
  if (mode === "choose") {
    return (
      <ChooseModeScreen
        theme={theme}
        sel={state.modeSel ?? 0}
        configured={chooseConfiguredOption}
        {...(asyncLocalDetected !== undefined ? { asyncLocalDetected } : {})}
        columns={cols}
        {...(barrier !== undefined ? { barrier } : {})}
      />
    );
  }

  const stepName = WIZARD_STEPS[state.step] ?? "welcome";
  const anyConfigured = options.some((o) => o.configured && o.vendor !== "echo");
  // Honest wrap-up title: "you're set" only when a model is actually connected.
  const stepTitle = stepName === "ready" && !anyConfigured ? "almost there" : STEP_TITLES[stepName];

  return (
    <Box flexDirection="column">
      {notice !== undefined && notice.length > 0 ? (
        <Box marginBottom={1}>
          <Text color={theme.muted}>{notice}</Text>
        </Box>
      ) : null}
      <Box marginBottom={1}>
        <StepIndicator theme={theme} step={state.step} />
      </Box>

      <Box borderStyle="round" borderColor={theme.glow} backgroundColor={theme.panel} flexDirection="column" paddingX={2} paddingY={1}>
        <Text bold color={theme.accent}>{stepTitle}</Text>
        <Box marginTop={1} flexDirection="column">
          {stepName === "welcome" ? <WelcomeStep theme={theme} /> : null}
          {stepName === "login" ? <LoginStep theme={theme} options={options} /> : null}
          {stepName === "model" ? <ModelStep theme={theme} options={options} sel={state.modelSel} rows={effectiveRows} /> : null}
          {stepName === "connectors" ? <ConnectorsStep theme={theme} connectors={connectors} sel={state.connectorSel ?? 0} rows={effectiveRows} /> : null}
          {stepName === "index" ? <IndexStep theme={theme} /> : null}
          {stepName === "ready" ? <ReadyStep theme={theme} options={options} /> : null}
        </Box>
      </Box>

      {barrier !== undefined ? (
        <Box marginTop={1}>
          <Text color={state.refusedEnter === true ? theme.warn : theme.muted}>{barrier}</Text>
        </Box>
      ) : null}
      <Box marginTop={1}>
        <Text color={theme.dim}>
          {state.step >= WIZARD_STEP_COUNT - 1 ? "enter finish" : "enter next"}
          {" · ← back"}
          {" · L log in"}
          {state.step >= WIZARD_STEP_COUNT - 1 ? "" : " · S skip step"}
          {/* W1-11 — honest exit copy: closing persists the decline, so setup won't auto-open again. */}
          {" · esc close — won't auto-open"}
        </Text>
      </Box>
    </Box>
  );
}

function RemoteManagedOnboardingNotice({ theme, origin }: WithTheme & { readonly origin: string }) {
  return (
    <Box flexDirection="column">
      <Text bold color={theme.brand}>{"remote workspace"}</Text>
      <Box marginTop={1} borderStyle="round" borderColor={theme.glow} backgroundColor={theme.panel} flexDirection="column" paddingX={2} paddingY={1}>
        <Text color={theme.text}>{`origin: ${origin}`}</Text>
        <Box marginTop={1} flexDirection="column">
          <Text color={theme.muted}>{"Provider, model, connector, and MCP setup are managed by this remote. Local setup is disabled."}</Text>
          <Text color={theme.muted}>{"Read-only inventory: /connectors | /connectors show <id> | /connectors tools <id> | /webhooks"}</Text>
        </Box>
      </Box>
      <Box marginTop={1}>
        <Text color={theme.dim}>{"enter or esc close"}</Text>
      </Box>
    </Box>
  );
}

/**
 * The entry screen: pick the quick (express) or guided (full tour) path. The quick option only
 * promises "use <model>" when a configured model actually exists; otherwise the first option is
 * the one real action — connect a model (opens login).
 */
function ChooseModeScreen({ theme, sel, configured, asyncLocalDetected, columns = 80, barrier }: WithTheme & { readonly sel: number; readonly configured: TuiModelOption | undefined; readonly asyncLocalDetected?: TuiModelOption; readonly columns?: number; readonly barrier?: string }) {
  // QA #19 / BUG-019 — Option 2 ("▸ 2. complete setup  — full tour: ... index your project") is 92
  // chars wide inside a 6-col padded border (98 cols total); below 98 cols (including 80x24), stack
  // the description cleanly on its own indented line so columns never wrap and collide.
  const narrow = columns < 98;
  const paths: ReadonlyArray<{ readonly key: string; readonly title: string; readonly desc: string }> = configured !== undefined
    ? [
        { key: "quick", title: "quick setup", desc: `use ${configured.label} and jump straight into chat` },
        { key: "guided", title: "complete setup", desc: "full tour: log in · pick a model · connect tools · index your project" }
      ]
    : [
        { key: "quick", title: "connect a model", desc: "log in or paste an API key — about a minute (recommended)" },
        { key: "guided", title: "look around first", desc: "take the setup tour — you can connect a model on the way" }
      ];
  return (
    <Box flexDirection="column">
      <Box>
        <Text bold color={theme.brand}>{"▌ omega"}</Text>
        <Text color={theme.muted}>{"   how do you want to start?"}</Text>
      </Box>
      <Box marginTop={1} borderStyle="round" borderColor={theme.glow} backgroundColor={theme.panel} flexDirection="column" paddingX={columns < 56 ? 1 : 2} paddingY={1} {...(narrow ? { width: columns } : {})}>
        {paths.map((p, i) => (
          <Box key={p.key} marginTop={i === 0 ? 0 : 1} flexDirection={narrow ? "column" : "row"}>
            <Box>
              <Text color={i === sel ? theme.accentBright : theme.dim}>{i === sel ? "▸ " : "  "}</Text>
              <Text bold color={i === sel ? theme.accent : theme.text}>{`${i + 1}. ${p.title}`}</Text>
            </Box>
            {narrow
              ? <Box marginLeft={columns < 56 ? 2 : 5}><Text color={theme.muted} wrap="wrap">{p.desc}</Text></Box>
              : <Text color={theme.muted}>{`  — ${p.desc}`}</Text>}
          </Box>
        ))}
        {asyncLocalDetected !== undefined ? (
          <Box marginTop={1}>
            <Text color={theme.dim}>{`ℹ ${asyncLocalDetected.label} (${asyncLocalDetected.defaultModel}) detected locally — pick it in option 2 or /model ${asyncLocalDetected.vendor}`}</Text>
          </Box>
        ) : null}
      </Box>
      {barrier !== undefined ? (
        <Box marginTop={1}>
          <Text color={theme.muted}>{barrier}</Text>
        </Box>
      ) : null}
      <Box marginTop={1}>
        <Text color={theme.dim}>{narrow
          ? "↑/↓ · 1-2 pick · enter choose · L log in · esc"
          : "↑/↓ select · 1-2 quick-pick · enter choose · L log in · esc close"}</Text>
      </Box>
    </Box>
  );
}

function LoginStep({ theme, options }: WithTheme & { readonly options: readonly TuiModelOption[] }) {
  const configured = options.find((o) => o.configured && o.vendor !== "echo");
  return (
    <Box flexDirection="column">
      <Text color={theme.text}>
        {configured ? `✓ signed in — ${configured.label} is ready.` : "no model connected yet — log in to use a real one."}
      </Text>
      <Box marginTop={1} flexDirection="column">
        <Text color={theme.muted}>{configured
          ? "press L to add another provider, or Enter to continue."
          : "press Enter (or L) to connect a model — reuse a saved login, browser OAuth, or paste an API key."}</Text>
        <Text color={theme.muted}>{configured
          ? ""
          : "this is not org sign-in. that's `omega account login` (email code or --password). S skips; /login anytime."}</Text>
      </Box>
    </Box>
  );
}

function WelcomeStep({ theme }: WithTheme) {
  return (
    <Box flexDirection="column">
      <Box>
        <Text bold color={theme.brand}>{"▌ omega"}</Text>
      </Box>
      <Box marginTop={1}>
        <Text color={theme.text}>{"your terminal agent — work on tasks, run tools, and inspect project memory."}</Text>
      </Box>
      <Box marginTop={1} flexDirection="column">
        <Text color={theme.muted}>{"this setup signs you in, picks a model, connects tools, and offers a project scan — about a minute."}</Text>
        <Text color={theme.muted}>{"you can change anything later — nothing is locked in."}</Text>
      </Box>
    </Box>
  );
}

/**
 * The "what Omega can do" step — PLAIN-LANGUAGE benefits, not command jargon (O5). A non-technical user
 * shouldn't need to know `/forge` etc. to feel the value; capability/command discovery happens later, after
 * the first success. Benefit-framed, second person.
 */

function ModelStep({ theme, options, sel, rows }: WithTheme & { readonly options: readonly TuiModelOption[]; readonly sel: number; readonly rows?: number }) {
  const recommendedVendor = recommendedModelVendor(options)?.vendor;
  const win = onboardingModelStepWindow(options.length, sel, rows);
  const shown = options.slice(win.start, win.start + win.count);
  const below = options.length - win.start - shown.length;
  return (
    <Box flexDirection="column">
      <Text color={theme.muted}>{"choose where your agent thinks from. ● ready · ○ needs a key."}</Text>
      <Box marginTop={1} flexDirection="column">
        {options.length === 0 ? (
          <Text color={theme.muted}>{"no models available"}</Text>
        ) : (
          <>
            {win.start > 0 ? <Text color={theme.dim}>{`  ↑ ${win.start} more`}</Text> : null}
            {shown.map((option, offset) => {
              const i = win.start + offset;
              return (
                <ModelPickerRow
                  key={option.vendor}
                  theme={theme}
                  option={option}
                  index={i}
                  active={sel === i}
                  recommended={option.vendor === recommendedVendor}
                  singleLine={win.windowed}
                />
              );
            })}
            {below > 0 ? <Text color={theme.dim}>{`  ↓ ${below} more`}</Text> : null}
          </>
        )}
      </Box>
      <Box marginTop={1}>
        <Text color={theme.dim}>{"↑/↓ or 1-9 select · enter use this model"}</Text>
      </Box>
    </Box>
  );
}

/** Widest connector name the column reserves. `Browser (Playwright)` is 20 and must fit whole. */
const CONNECTOR_NAME_WIDTH = 20;

/**
 * Fit a connector name to its column: clamp when too long, pad when too short, and ALWAYS leave a
 * trailing space so the summary beside it can never touch the name.
 */
function fitConnectorName(label: string): string {
  return label.length > CONNECTOR_NAME_WIDTH
    ? `${label.slice(0, CONNECTOR_NAME_WIDTH - 1)}…`
    : label;
}

/** Connect tools (MCP servers): the connector catalog's recipes (`listConnectors`), during onboarding. */
function ConnectorsStep({ theme, connectors, sel, rows }: WithTheme & { readonly connectors: readonly WizardConnectorOption[]; readonly sel: number; readonly rows?: number }) {
  const authHint = (auth: string): string =>
    auth === "none" ? "ready" : auth === "oauth" ? "needs an OAuth app" : auth === "local-setup" ? "needs local setup" : "needs a key";
  const win = onboardingModelStepWindow(connectors.length, sel, rows);
  const shown = connectors.slice(win.start, win.start + win.count);
  const below = connectors.length - win.start - shown.length;
  return (
    <Box flexDirection="column">
      <Text color={theme.muted}>{"connect your tools — they become agent capabilities via MCP."}</Text>
      <Box marginTop={1} flexDirection="column">
        {connectors.length === 0 ? (
          <Text color={theme.muted}>{"No connectors yet — you can add app integrations later with /mcp. Press Enter to continue."}</Text>
        ) : (
          <>
            {win.start > 0 ? <Text color={theme.dim}>{`  ↑ ${win.start} more`}</Text> : null}
            {shown.map((c, offset) => {
              const i = win.start + offset;
              return (
                <Box key={c.id}>
                  <Box flexShrink={0}>
                    <Text color={i === sel ? theme.accentBright : theme.dim}>{i === sel ? "▸ " : "  "}</Text>
                    <Text color={c.connected ? theme.success : theme.dim}>{c.connected ? "● " : "○ "}</Text>
                  </Box>
                  <Box width={CONNECTOR_NAME_WIDTH + 2} flexShrink={0}>
                    <Text bold color={i === sel ? theme.accent : theme.text}>{fitConnectorName(c.label)}</Text>
                  </Box>
                  <Box flexGrow={1} flexShrink={1}>
                    <Text color={theme.muted} wrap="truncate-end">{c.summary}</Text>
                  </Box>
                  <Box flexShrink={0}>
                    <Text color={theme.dim}>{c.connected ? "  · connected" : `  · ${authHint(c.auth)}`}</Text>
                  </Box>
                </Box>
              );
            })}
            {below > 0 ? <Text color={theme.dim}>{`  ↓ ${below} more`}</Text> : null}
            {win.windowed ? <Text color={theme.dim}>{`${win.start + 1}-${win.start + shown.length} of ${connectors.length}`}</Text> : null}
          </>
        )}
      </Box>
      <Box marginTop={1}>
        <Text color={theme.dim}>{"↑/↓ select · space connect · enter continue · ● connected ○ available"}</Text>
      </Box>
    </Box>
  );
}

function IndexStep({ theme }: WithTheme) {
  return (
    <Box flexDirection="column">
      <Text color={theme.text}>{"index this project so the agent can reason over your code."}</Text>
      <Box marginTop={1} flexDirection="column">
        <Text color={theme.muted}>{"press "}
          <Text color={theme.accentBright} bold>{"i"}</Text>
          <Text color={theme.muted}>{" then enter to run "}</Text>
          <Text color={theme.accent}>{"/init"}</Text>
          <Text color={theme.muted}>{" now (scans files, builds a map),"}</Text>
        </Text>
        <Text color={theme.muted}>{"or press enter to skip and index later."}</Text>
      </Box>
    </Box>
  );
}

function ReadyStep({ theme, options }: WithTheme & { readonly options: readonly TuiModelOption[] }) {
  // S14: the step TITLE already carries the state — don't repeat it in the body. Lead with the action.
  const configured = options.some((o) => o.configured && o.vendor !== "echo");
  if (!configured) {
    // Onboarding never lies: without a model, the wrap-up says what remains, not "you're set".
    return (
      <Box flexDirection="column">
        <Text color={theme.text}>{"one thing left: no AI model is connected yet."}</Text>
        <Text color={theme.muted}>{"press "}
          <Text color={theme.accentBright} bold>{"L"}</Text>
          <Text color={theme.muted}>{" to log in now — or finish and type "}</Text>
          <Text color={theme.accent}>{"/login"}</Text>
          <Text color={theme.muted}>{" later."}</Text>
        </Text>
      </Box>
    );
  }
  return (
    <Box flexDirection="column">
      <Box flexDirection="column">
        <Text color={theme.text}>{"ask for anything — a fix, a feature, an investigation."}</Text>
        <Text color={theme.muted}>{"type "}
          <Text color={theme.accent}>{"/help"}</Text>
          <Text color={theme.muted}>{" anytime to see commands."}</Text>
        </Text>
      </Box>
    </Box>
  );
}
