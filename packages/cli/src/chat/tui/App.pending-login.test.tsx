import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ChatApp } from "./App.js";
import { oauthMethodToVendor } from "./auth-menu-offers.js";
import { OAUTH_PROVIDER_METHODS } from "./components/AuthOverlay.js";
import { buildTrustCeremony } from "../directory-trust.js";
import { FIRST_RUN_LOGIN_MENU_LINE } from "./first-run-login.js";
import { createTrackedInkRenderer } from "./ink-test-renderer.test-helper.js";
import {
  NO_PENDING_LOGIN_LINE,
  formatLoginCancelledLine,
  formatLoginTimedOutLine,
  type PendingLoginInfo,
} from "./pending-login.js";
import type {
  ChatTuiController,
  TuiEventHandlers,
  TuiModelOption,
  TuiOAuthLoginResult,
  TuiOAuthLoginWaitHooks,
  TuiStatus,
} from "./types.js";

/**
 * The owner's report, in the App (rendered by the real Ink):
 *   (a) a browser login that waits shows ONE status line with its elapsed time and the way out; Esc on an empty
 *       prompt or `/login cancel` stops it, and the TUI says so; a timeout says what happened and how to retry;
 *   (b) adding a provider is findable: the prompt hint names /login while no model is connected, and on a first
 *       run with nothing to talk to the login menu opens by itself (after the trust card, never over it).
 * A scripted controller stands in for the live one (`live-controller-oauth-cancel.test.ts` drives the real
 * flow): its `loginOAuth` reports the waiting step through `onWaiting` and settles when cancelled.
 */

const { render, cleanup } = createTrackedInkRenderer();
const scratch: string[] = [];
afterEach(() => {
  cleanup();
  for (const dir of scratch.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const ESC = "\u001B";
const KEYLESS: TuiStatus = {
  model: "echo",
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
  keylessFallback: true,
};
// As the live controller lists them: the offline echo is always "configured", and is not a model to talk to.
const NOTHING_CONFIGURED: readonly TuiModelOption[] = [
  { vendor: "openai", label: "OpenAI", defaultModel: "gpt-5.5", configured: false, via: "none" },
  {
    vendor: "anthropic",
    label: "Anthropic",
    defaultModel: "claude-opus-4-8",
    configured: false,
    via: "none",
  },
  { vendor: "echo", label: "echo", defaultModel: "echo", configured: true, via: "local" },
];
const CHATGPT: PendingLoginInfo = { vendor: "openai", label: "ChatGPT (OpenAI)", flow: "browser" };

const flat = (frame: string | undefined): string =>
  (frame ?? "")
    .replace(/[│╭╮╰╯─]/gu, " ")
    .replace(/\s+/gu, " ")
    .trim();
const settle = (ms = 60): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

interface Scripted {
  readonly controller: ChatTuiController;
  readonly calls: string[];
  /** End the waiting login as the flow does when the browser never calls back. */
  timeOut(): void;
}

function scriptedController(options: readonly TuiModelOption[] = NOTHING_CONFIGURED): Scripted {
  const calls: string[] = [];
  let settleLogin: ((result: TuiOAuthLoginResult) => void) | undefined;
  const controller: ChatTuiController = {
    start(h: TuiEventHandlers) {
      h.onModelOptions(options);
      h.onStatus({ statusLabel: "ready", busy: false });
    },
    stop() {},
    submit(text: string) {
      calls.push(`submit:${text}`);
    },
    interrupt() {},
    resolveApproval() {},
    async loginOAuth(vendor: string, hooks?: TuiOAuthLoginWaitHooks) {
      calls.push(`login:${vendor}`);
      hooks?.onProceed?.();
      hooks?.onWaiting?.(CHATGPT);
      return await new Promise<TuiOAuthLoginResult>((resolve) => {
        settleLogin = resolve;
      });
    },
    cancelOAuthLogin() {
      calls.push("cancel");
      const pending = settleLogin;
      if (pending === undefined) return { cancelled: false };
      settleLogin = undefined;
      // The real flow settles once its listener has closed: a moment later, not inside the key handler.
      setImmediate(() =>
        pending({ ok: false, cancelled: true, reason: formatLoginCancelledLine(CHATGPT) }),
      );
      return { cancelled: true, vendor: "openai" };
    },
  };
  return {
    controller,
    calls,
    timeOut() {
      const pending = settleLogin;
      settleLogin = undefined;
      pending?.({ ok: false, timedOut: true, reason: formatLoginTimedOutLine(CHATGPT, 300_000) });
    },
  };
}

/** Type a slash line and submit it: Esc closes the slash panel the line opened (only when one is up), then Enter. */
async function submitSlashLine(
  stdin: { write: (s: string) => void },
  lastFrame: () => string | undefined,
  line: string,
): Promise<void> {
  stdin.write(line);
  await vi.waitFor(() => expect(lastFrame() ?? "").toContain(line));
  await settle();
  if (/· esc(?: dismiss)?\s*$/mu.test(lastFrame() ?? "")) {
    stdin.write(ESC);
    await vi.waitFor(() => expect(lastFrame() ?? "").not.toMatch(/run command|run typed/i));
    await settle();
  }
  stdin.write("\r");
}

/** The OAuth menu's quick-pick digit for `vendor`, read from the menu itself (its order changes as providers are added). */
function oauthProviderDigit(vendor: string): string {
  const index = OAUTH_PROVIDER_METHODS.findIndex(
    (entry) => oauthMethodToVendor(entry.method) === vendor,
  );
  expect(index, `${vendor} is in the OAuth menu`).toBeGreaterThanOrEqual(0);
  return String(index + 1);
}

/** `/login` → "Sign in with a subscription / OAuth" → ChatGPT: the scripted browser login starts waiting. */
async function startChatGptLogin(
  stdin: { write: (s: string) => void },
  lastFrame: () => string | undefined,
): Promise<void> {
  await vi.waitFor(() => expect(lastFrame() ?? "").toContain("type a task"));
  await submitSlashLine(stdin, lastFrame, "/login");
  await vi.waitFor(() => expect(lastFrame() ?? "").toContain("log in / add a provider"));
  await settle();
  stdin.write("2");
  await vi.waitFor(() =>
    expect(lastFrame() ?? "").toContain("sign in with a subscription / OAuth"),
  );
  await settle();
  stdin.write(oauthProviderDigit("openai"));
}

describe("a waiting browser login: visible status, Esc and /login cancel, honest timeout", () => {
  it("shows one status line while it waits; Esc on an empty prompt cancels it and the TUI says so", async () => {
    const { controller, calls } = scriptedController();
    const { lastFrame, stdin } = render(
      <ChatApp controller={controller} initialStatus={KEYLESS} columns={100} />,
    );
    await startChatGptLogin(stdin, lastFrame);
    await vi.waitFor(() => expect(calls).toContain("login:openai"));
    await vi.waitFor(() =>
      expect(flat(lastFrame())).toMatch(
        /◌ waiting for ChatGPT \(OpenAI\) browser login · 0:0\d · esc cancel/u,
      ),
    );
    await settle();
    stdin.write(ESC);
    await vi.waitFor(() => expect(calls).toContain("cancel"));
    await vi.waitFor(() =>
      expect(flat(lastFrame())).toContain(
        "ChatGPT (OpenAI) browser login cancelled — closed the sign-in listener; nothing was stored. /login to start again.",
      ),
    );
    expect(flat(lastFrame())).not.toContain("◌ waiting for");
    // Nothing else happened with that Esc: no message was sent and no draft was rewound.
    expect(calls.filter((call) => call.startsWith("submit:"))).toEqual([]);
  });

  it("`/login cancel` stops it the same way", async () => {
    const { controller, calls } = scriptedController();
    const { lastFrame, stdin } = render(
      <ChatApp controller={controller} initialStatus={KEYLESS} columns={100} />,
    );
    await startChatGptLogin(stdin, lastFrame);
    await vi.waitFor(() =>
      expect(flat(lastFrame())).toContain("◌ waiting for ChatGPT (OpenAI) browser login"),
    );
    await settle();
    await submitSlashLine(stdin, lastFrame, "/login cancel");
    await vi.waitFor(() => expect(calls).toContain("cancel"));
    await vi.waitFor(() =>
      expect(flat(lastFrame())).toContain("ChatGPT (OpenAI) browser login cancelled"),
    );
    expect(flat(lastFrame())).not.toContain("◌ waiting for");
    expect(flat(lastFrame())).not.toContain("log in / add a provider");
  });

  it("`/login cancel` with nothing waiting says so and opens no menu", async () => {
    const { controller, calls } = scriptedController();
    const { lastFrame, stdin } = render(
      <ChatApp controller={controller} initialStatus={KEYLESS} columns={100} />,
    );
    await vi.waitFor(() => expect(lastFrame() ?? "").toContain("type a task"));
    await submitSlashLine(stdin, lastFrame, "/login cancel");
    await vi.waitFor(() => expect(flat(lastFrame())).toContain(NO_PENDING_LOGIN_LINE));
    expect(calls).toEqual(["cancel"]);
    expect(flat(lastFrame())).not.toContain("log in / add a provider");
  });

  it("a login that runs out of time says what happened and how to try again, and the status line goes", async () => {
    const scripted = scriptedController();
    const { lastFrame, stdin } = render(
      <ChatApp controller={scripted.controller} initialStatus={KEYLESS} columns={120} />,
    );
    await startChatGptLogin(stdin, lastFrame);
    await vi.waitFor(() =>
      expect(flat(lastFrame())).toContain("◌ waiting for ChatGPT (OpenAI) browser login"),
    );
    scripted.timeOut();
    await vi.waitFor(() =>
      expect(flat(lastFrame())).toContain(
        "ChatGPT (OpenAI) browser login timed out after 5:00 — the browser never called back; nothing was stored. Type /login to try again (it starts a fresh sign-in), or use an API key.",
      ),
    );
    expect(flat(lastFrame())).not.toContain("◌ waiting for");
  });
});

describe("a waiting browser login during first-run setup", () => {
  it("the setup guide stands aside while it waits, so Esc stops the login (not setup); the guide comes back after", async () => {
    const { controller, calls } = scriptedController();
    const { lastFrame, stdin } = render(
      <ChatApp
        controller={controller}
        initialStatus={KEYLESS}
        columns={100}
        onboarding
        autoOpenLoginMenu
      />,
    );
    await vi.waitFor(() => expect(lastFrame() ?? "").toContain("log in / add a provider"));
    await settle();
    stdin.write("2");
    await vi.waitFor(() =>
      expect(lastFrame() ?? "").toContain("sign in with a subscription / OAuth"),
    );
    await settle();
    stdin.write(oauthProviderDigit("openai"));
    await vi.waitFor(() =>
      expect(flat(lastFrame())).toContain("◌ waiting for ChatGPT (OpenAI) browser login"),
    );
    expect(flat(lastFrame())).not.toMatch(/how do you want to start/i);
    await settle();
    stdin.write(ESC);
    await vi.waitFor(() => expect(calls).toContain("cancel"));
    await vi.waitFor(() =>
      expect(flat(lastFrame())).toContain("ChatGPT (OpenAI) browser login cancelled"),
    );
    await vi.waitFor(() => expect(flat(lastFrame())).toMatch(/how do you want to start/i));
    // Setup was not closed by that Esc: nothing says it will not open again.
    expect(flat(lastFrame())).not.toContain("won't auto-open again");
  });

  it("a login started from a later setup step comes back to that step, not the start (progress is kept)", async () => {
    const { controller, calls } = scriptedController();
    const { lastFrame, stdin } = render(
      <ChatApp
        controller={controller}
        initialStatus={KEYLESS}
        columns={100}
        onboarding
        autoOpenLoginMenu
      />,
    );
    await vi.waitFor(() => expect(lastFrame() ?? "").toContain("log in / add a provider"));
    await settle();
    stdin.write(ESC); // back to the guide
    await vi.waitFor(() => expect(flat(lastFrame())).toMatch(/how do you want to start/i));
    await settle();
    stdin.write("2"); // "look around first": the guided tour, welcome step
    await vi.waitFor(() => expect(flat(lastFrame())).toContain("your terminal agent"));
    await settle();
    stdin.write("\r"); // → the login step
    await vi.waitFor(() =>
      expect(flat(lastFrame())).toContain("press Enter (or L) to connect a model"),
    );
    await settle();
    stdin.write("\r"); // the login step's Enter opens the login menu
    await vi.waitFor(() => expect(lastFrame() ?? "").toContain("log in / add a provider"));
    await settle();
    stdin.write("2");
    await vi.waitFor(() =>
      expect(lastFrame() ?? "").toContain("sign in with a subscription / OAuth"),
    );
    await settle();
    stdin.write(oauthProviderDigit("openai"));
    await vi.waitFor(() =>
      expect(flat(lastFrame())).toContain("◌ waiting for ChatGPT (OpenAI) browser login"),
    );
    await settle();
    stdin.write(ESC);
    await vi.waitFor(() => expect(calls).toContain("cancel"));
    await vi.waitFor(() =>
      expect(flat(lastFrame())).toContain("press Enter (or L) to connect a model"),
    );
    expect(flat(lastFrame())).not.toMatch(/how do you want to start/i);
  });
});

describe("finding where to connect a model", () => {
  it("with no model connected, the prompt hint and the status bar both name /login", async () => {
    const { controller } = scriptedController();
    const { lastFrame } = render(
      <ChatApp controller={controller} initialStatus={KEYLESS} columns={100} />,
    );
    await vi.waitFor(() =>
      expect(flat(lastFrame())).toContain("type a task, or /login to connect a model"),
    );
    expect(flat(lastFrame())).toContain("offline echo — /login to connect a model");
  });

  it("with a model connected, the prompt hint stays the plain one", async () => {
    const { controller } = scriptedController();
    const { lastFrame } = render(
      <ChatApp
        controller={controller}
        initialStatus={{ ...KEYLESS, model: "gpt-5.5", keylessFallback: false }}
        columns={100}
      />,
    );
    await vi.waitFor(() => expect(flat(lastFrame())).toContain("type a task, or /help"));
    expect(flat(lastFrame())).not.toContain("/login to connect a model");
  });

  it("the /model picker's last row connects another provider and opens the login menu", async () => {
    const { controller } = scriptedController([
      { vendor: "openai", label: "OpenAI", defaultModel: "gpt-5.5", configured: true, via: "env" },
      {
        vendor: "anthropic",
        label: "Anthropic",
        defaultModel: "claude-opus-4-8",
        configured: false,
        via: "none",
      },
    ]);
    const { lastFrame, stdin } = render(
      <ChatApp
        controller={controller}
        initialStatus={{ ...KEYLESS, model: "gpt-5.5", keylessFallback: false, vendor: "openai" }}
        columns={100}
      />,
    );
    await vi.waitFor(() => expect(lastFrame() ?? "").toContain("type a task"));
    await submitSlashLine(stdin, lastFrame, "/model");
    await vi.waitFor(() => expect(lastFrame() ?? "").toContain("3. + connect another provider"));
    await settle();
    stdin.write("3");
    await vi.waitFor(() => expect(lastFrame() ?? "").toContain("log in / add a provider"));
  });

  it("first run with nothing to talk to: the login menu opens by itself, with one line; Esc shows the setup guide", async () => {
    const { controller } = scriptedController();
    const { lastFrame, stdin } = render(
      <ChatApp
        controller={controller}
        initialStatus={KEYLESS}
        columns={100}
        onboarding
        autoOpenLoginMenu
      />,
    );
    await vi.waitFor(() => expect(lastFrame() ?? "").toContain("log in / add a provider"));
    expect(flat(lastFrame())).toContain(FIRST_RUN_LOGIN_MENU_LINE);
    expect(flat(lastFrame())).not.toMatch(/how do you want to start/i);
    await settle();
    stdin.write(ESC);
    await vi.waitFor(() => expect(flat(lastFrame())).toMatch(/how do you want to start/i));
    expect(lastFrame() ?? "").not.toContain("log in / add a provider");
  });

  it("without the first-run decision (setup dismissed before, or a login exists) setup opens as before", async () => {
    const { controller } = scriptedController();
    const { lastFrame } = render(
      <ChatApp controller={controller} initialStatus={KEYLESS} columns={100} onboarding />,
    );
    await vi.waitFor(() => expect(flat(lastFrame())).toMatch(/how do you want to start/i));
    await settle(150);
    expect(lastFrame() ?? "").not.toContain("log in / add a provider");
    expect(flat(lastFrame())).not.toContain(FIRST_RUN_LOGIN_MENU_LINE);
  });

  it("the directory-trust card is asked first; the login menu opens only once it is answered", async () => {
    const ws = mkdtempSync(path.join(tmpdir(), "omega-app-first-login-"));
    scratch.push(ws);
    const env = { OMEGA_HOME: path.join(ws, "omega-home") } as NodeJS.ProcessEnv;
    const { controller } = scriptedController();
    const { lastFrame, stdin } = render(
      <ChatApp
        controller={controller}
        initialStatus={KEYLESS}
        columns={100}
        onboarding
        autoOpenLoginMenu
        trustCeremony={buildTrustCeremony({ workspaceRoot: ws, homeDir: "/home/dev" })}
        workspaceRoot={ws}
        env={env}
      />,
    );
    await vi.waitFor(() => expect(lastFrame() ?? "").toMatch(/trust check/i));
    await settle(150);
    expect(lastFrame() ?? "").not.toContain("log in / add a provider");
    stdin.write("\r");
    await vi.waitFor(() => expect(lastFrame() ?? "").not.toMatch(/trust check/i));
    await vi.waitFor(() => expect(lastFrame() ?? "").toContain("log in / add a provider"));
  });
});
