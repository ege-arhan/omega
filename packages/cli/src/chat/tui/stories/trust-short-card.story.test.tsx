/**
 * Story: first-run trust is a short Codex-like card, not a 26-line wall, and a
 * typed sentence cannot grant trust.
 *
 * Component unit tests cover the key map and a few frames. This story measures
 * the card's length, compact vs wide copy, and the App-level "type then Enter"
 * refusal that the serial App suite does not walk.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { render } from "ink-testing-library";
import { ChatApp } from "../App.js";
import { createTrackedInkRenderer } from "../ink-test-renderer.test-helper.js";
import { TrustPrompt } from "../components/TrustPrompt.js";
import { buildTrustCeremony, resolveDirectoryTrust } from "../../directory-trust.js";
import { defaultTuiTheme } from "../theme.js";
import { createMockTuiController } from "../mock-controller.js";
import { STORY_STATUS } from "./story-helpers.js";

const { render: renderApp, cleanup } = createTrackedInkRenderer();
afterEach(cleanup);

const CEREMONY_PLAIN = buildTrustCeremony({
  workspaceRoot: "/work/standalone",
  homeDir: "/home/dev"
});

const CEREMONY_ESCALATED = buildTrustCeremony({
  workspaceRoot: "/work/project-a/sub",
  gitRoot: "/work/project-a",
  homeDir: "/home/dev"
});

function visibleLines(frame: string): string[] {
  return frame.split("\n").map((line) => line.trimEnd()).filter((line) => line.length > 0);
}

describe("story: trust short-card", () => {
  it("the wide card is a short question+risk+choice card, not a threat-model wall (standard trust card)", () => {
    const { lastFrame } = render(
      <TrustPrompt theme={defaultTuiTheme} ceremony={CEREMONY_ESCALATED} columns={100} onDecide={() => {}} />
    );
    const frame = lastFrame() ?? "";
    const lines = visibleLines(frame);
    expect(lines.length).toBeLessThan(16);
    expect(frame).toMatch(/trust check/i);
    expect(frame).toMatch(/Only trust folders you know/);
    expect(frame).toContain("run reduced");
    expect(frame).toContain("trust this directory");
    expect(frame).not.toMatch(/\[t\]/);
    expect(frame).not.toMatch(/\[r\]/);
    expect(frame).not.toMatch(/threat model/i);
    expect(frame).not.toMatch(/gate-policy contract/i);
  });

  it("the 40-column card stays short and keeps both choices", () => {
    const { lastFrame } = render(
      <TrustPrompt theme={defaultTuiTheme} ceremony={CEREMONY_PLAIN} columns={40} onDecide={() => {}} />
    );
    const frame = lastFrame() ?? "";
    const lines = visibleLines(frame);
    // 40-col wrap can add a line vs the wide card; still far short of the old 26-line wall.
    expect(lines.length).toBeLessThanOrEqual(16);
    expect(lines.length).toBeLessThan(26);
    expect(frame).toContain("run reduced");
    expect(frame).toContain("trust this directory");
    expect(lines.every((line) => line.length <= 40)).toBe(true);
    expect(frame).toMatch(/Files here can steer the model/);
  });

  it("App gives the first-run trust card the 20x40 fullscreen viewport", async () => {
    const ws = mkdtempSync(path.join(tmpdir(), "omega-story-trust-narrow-"));
    try {
      const env = { OMEGA_HOME: path.join(ws, "omega-home") } as NodeJS.ProcessEnv;
      const ceremony = buildTrustCeremony({ workspaceRoot: ws, homeDir: "/home/dev" });
      const controller = createMockTuiController({ schedule: () => {} });
      const element = <ChatApp
        controller={controller}
        initialStatus={{
          ...STORY_STATUS,
          managed: {
            transport: "managed",
            runStatus: "active",
            currentTool: "society",
            browser: { label: "Browser", href: "https://example.test/browser/session" },
            artifacts: [{
              id: "artifact-1",
              label: "fixture-report.txt",
              href: "https://example.test/artifacts/fixture-report.txt",
              sha256: "a".repeat(64),
            }],
            pendingAttachments: [],
            attachmentManifest: [],
            sources: [],
            taskTree: { label: "Task tree", href: "https://example.test/tree" },
            evidence: { label: "Evidence", href: "https://example.test/evidence", verified: true },
          },
        }}
        columns={40}
        rows={20}
        fullscreen
        trustCeremony={ceremony}
        workspaceRoot={ws}
        env={env}
      />;
      const { lastFrame, stdin, stdout, rerender } = renderApp(element);
      Object.defineProperty(stdout, "columns", { value: 40, configurable: true });
      rerender(element);

      await vi.waitFor(() => expect(lastFrame() ?? "").toMatch(/trust check/i));
      const frame = lastFrame() ?? "";
      expect(frame).toContain("run reduced");
      expect(frame).toContain("trust this directory");
      expect(frame).toContain("esc decide later"); // TUI-B08: Esc saves nothing; it used to record "reduced"
      expect(frame).not.toContain("managed · active");
      expect(frame.split("\n")).toHaveLength(20);
      expect(frame.split("\n").every((line) => line.length <= 40)).toBe(true);

      stdin.write("\x1b");
      await vi.waitFor(() => expect(lastFrame() ?? "").not.toMatch(/trust check/i));
      const compactFrame = lastFrame() ?? "";
      expect(compactFrame).toContain("managed · active");
      expect(compactFrame).toContain("type a task, or /help");
      expect(compactFrame).not.toContain("plans · runs tools");
      expect(compactFrame).not.toContain("browser · Browser");
      expect(compactFrame).not.toContain("artifact · fixture-report.txt");
      expect(compactFrame.split("\n")).toHaveLength(20);
      expect(compactFrame.split("\n").every((line) => line.length <= 40)).toBe(true);
    } finally {
      rmSync(ws, { recursive: true, force: true });
    }
  });

  it("App: typing a sentence then Enter refuses and records nothing", async () => {
    const ws = mkdtempSync(path.join(tmpdir(), "omega-story-trust-"));
    try {
      const env = { OMEGA_HOME: path.join(ws, "omega-home") } as NodeJS.ProcessEnv;
      const ceremony = buildTrustCeremony({ workspaceRoot: ws, homeDir: "/home/dev" });
      const controller = createMockTuiController({ schedule: () => {} });
      const { lastFrame, stdin } = renderApp(
        <ChatApp
          controller={controller}
          initialStatus={STORY_STATUS}
          columns={100}
          trustCeremony={ceremony}
          workspaceRoot={ws}
          env={env}
        />
      );
      await vi.waitFor(() => expect(lastFrame() ?? "").toMatch(/trust check/i));
      stdin.write("stop, run the tests first");
      stdin.write("\r");
      await vi.waitFor(() => expect(lastFrame() ?? "").toMatch(/Answer the trust check first, then type your message\./));
      expect(lastFrame() ?? "").toMatch(/trust check/i);
      expect(resolveDirectoryTrust({ workspaceRoot: ws, env }).decision).not.toBe("trusted");
      expect(resolveDirectoryTrust({ workspaceRoot: ws, env }).decision).not.toBe("reduced");
    } finally {
      rmSync(ws, { recursive: true, force: true });
    }
  });
});
