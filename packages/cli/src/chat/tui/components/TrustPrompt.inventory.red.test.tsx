/**
 * RED (s3trust): the trust prompt shows what the folder brings, on the full-screen card (launch and `/trust`) and on
 * the line-mode question of `omega permissions trust-directory trusted`, grouped and counted and wrapped at the view
 * width, with no file contents and no env values.
 *
 * At 9ec32be4 the card and the question name the risks and the scope only, so every case here fails there.
 */
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { render } from "ink-testing-library";
import { TrustPrompt } from "./TrustPrompt.js";
import { ChatApp } from "../App.js";
import { createTrackedInkRenderer } from "../ink-test-renderer.test-helper.js";
import { createMockTuiController } from "../mock-controller.js";
import type { TuiStatus } from "../types.js";
import { buildTrustCeremony } from "../../directory-trust.js";
import { trustDirectoryCommand, type TrustDirectoryCommandIo } from "../../directory-trust-command.js";
import { OMEGA_TOOL_CALL_ENV, type ProcessEntry } from "../../tool-call-ancestry.js";
import { defaultTuiTheme } from "../theme.js";
import { INVENTORY_SECRET_MARKERS, inventoryFixture, type InventoryFixture } from "../../directory-trust-inventory.test-helper.js";

const { render: renderApp, cleanup } = createTrackedInkRenderer();
const fixtures: InventoryFixture[] = [];
afterEach(() => {
  cleanup();
  for (const fixture of fixtures.splice(0)) fixture.cleanup();
});
function made(): InventoryFixture {
  const fixture = inventoryFixture();
  fixtures.push(fixture);
  return fixture;
}

async function inventoryApi(): Promise<typeof import("../../directory-trust-inventory.js")> {
  const specifier = "../../directory-trust-inventory.js";
  return (await import(/* @vite-ignore */ specifier)) as typeof import("../../directory-trust-inventory.js");
}
async function statusApi(): Promise<typeof import("../../directory-trust-status.js")> {
  const specifier = "../../directory-trust-status.js";
  return (await import(/* @vite-ignore */ specifier)) as typeof import("../../directory-trust-status.js");
}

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

function expectNoSecrets(text: string): void {
  for (const marker of [...INVENTORY_SECRET_MARKERS, "OUTSIDE-FILE-MARKER"]) expect(text).not.toContain(marker);
  expect(text).not.toContain("\u001b[31m");
}

// The first imports read the loaders' module graph, which is slow on a loaded host.
beforeAll(async () => {
  // At the base these modules are missing: each case then fails on its own.
  await inventoryApi().catch(() => undefined);
  await statusApi().catch(() => undefined);
}, 120_000);

describe("trust card: the folder's inventory", () => {
  it("lists each group with its count inside an 80-column card", async () => {
    const { buildDirectoryTrustInventory } = await inventoryApi();
    const { workspace, env } = made();
    const inventory = await buildDirectoryTrustInventory({ workspaceRoot: workspace, env });
    const { lastFrame } = render(
      <TrustPrompt theme={defaultTuiTheme} ceremony={buildTrustCeremony({ workspaceRoot: workspace, homeDir: "/home/dev" })}
        columns={80} onDecide={() => {}} {...{ inventory }} />
    );
    const frame = lastFrame() ?? "";
    const text = flat(frame);
    expect(text).toContain("Loads from this folder (11 items):");
    expect(text).toContain("instruction files (3): AGENTS.md, CLAUDE.md, .github/copilot-instructions.md");
    expect(text).toContain("skills (4):");
    expect(text).toContain("deploy-check");
    expect(text).toContain("MCP servers (2): repo-db, docs-search");
    expect(text).not.toContain("hooks (0): none");
    expect(text).toContain("approval settings (2): .omega/approval-rules.json (1 rule)");
    expect(frame.split("\n").every((line) => line.length <= 80)).toBe(true);
    expectNoSecrets(frame);
    // The choices are still on the card.
    expect(text).toContain("trust this directory");
    expect(text).toContain("run reduced");
  });

  it("wraps at a 40-column card and drops the empty groups there", async () => {
    const { buildDirectoryTrustInventory } = await inventoryApi();
    const { workspace, env } = made();
    const inventory = await buildDirectoryTrustInventory({ workspaceRoot: workspace, env });
    const { lastFrame } = render(
      <TrustPrompt theme={defaultTuiTheme} ceremony={buildTrustCeremony({ workspaceRoot: workspace, homeDir: "/home/dev" })}
        columns={40} onDecide={() => {}} {...{ inventory }} />
    );
    const frame = lastFrame() ?? "";
    expect(frame.split("\n").every((line) => line.length <= 40)).toBe(true);
    const text = flat(frame);
    expect(text).toContain("Loads from this folder (11 items):");
    expect(text).toContain("repo-db");
    expect(text).not.toContain("hooks (0)");
  });

  it("keeps the list to its row budget, and the last row names the rows left out and the status command", async () => {
    const { buildDirectoryTrustInventory } = await inventoryApi();
    const { workspace, env } = made();
    const inventory = await buildDirectoryTrustInventory({ workspaceRoot: workspace, env });
    const { lastFrame } = render(
      <TrustPrompt theme={defaultTuiTheme} ceremony={buildTrustCeremony({ workspaceRoot: workspace, homeDir: "/home/dev" })}
        columns={80} onDecide={() => {}} {...{ inventory, maxInventoryRows: 3 }} />
    );
    const frame = lastFrame() ?? "";
    const text = flat(frame);
    expect(text).toContain("Loads from this folder (11 items):");
    expect(text).toMatch(/\+\d+ more rows · omega permissions trust-directory status/);
    expect(text).not.toContain("hooks (0)");
    expect(text).toContain("run reduced");
  });

  it("the App's launch card and its /trust card read the inventory of the workspace", async () => {
    const { workspace, env } = made();
    const controller = { ...createMockTuiController({ schedule: () => {} }), applyDirectoryTrust: vi.fn(() => [] as readonly string[]) };
    const { lastFrame, stdin } = renderApp(
      <ChatApp controller={controller} initialStatus={STATUS} columns={80}
        trustCeremony={buildTrustCeremony({ workspaceRoot: workspace, homeDir: "/home/dev" })} workspaceRoot={workspace} env={env} />
    );
    await vi.waitFor(() => expect(flat(lastFrame())).toContain("Loads from this folder (11 items):"));
    expect(flat(lastFrame())).toContain("MCP servers (2): repo-db, docs-search");
    expectNoSecrets(lastFrame() ?? "");
    await sleep(50);
    stdin.write("\u001b"); // decide later
    await vi.waitFor(() => expect(lastFrame() ?? "").not.toMatch(/trust check/i));
    await vi.waitFor(() => expect(lastFrame() ?? "").toContain("type a task"));
    stdin.write("/trust");
    await vi.waitFor(() => expect(lastFrame() ?? "").toContain("/trust"));
    stdin.write("\r");
    await vi.waitFor(() => expect(flat(lastFrame())).toContain("Directory trust check"));
    await vi.waitFor(() => expect(flat(lastFrame())).toContain("Loads from this folder (11 items):"));
  });
});

/** A person's terminal: a login shell, nothing of Omega's above it. */
const USER_TERMINAL: readonly ProcessEntry[] = [
  { pid: 4100, ppid: 4000, command: "-zsh" },
  { pid: 4000, ppid: 1, command: "/usr/bin/gnome-terminal" }
];

describe("line-mode trust question: the folder's inventory", () => {
  it("omega permissions trust-directory trusted prints the inventory, wrapped at 80 columns, before it asks", async () => {
    const { withDirectoryTrustInventory } = await statusApi();
    const { workspace, env: base } = made();
    const env: NodeJS.ProcessEnv = { ...base };
    delete env[OMEGA_TOOL_CALL_ENV];
    const out: string[] = [];
    const asked: string[] = [];
    const io: TrustDirectoryCommandIo = {
      cwd: workspace,
      env,
      isTty: true,
      stdout: { write: (text: string) => out.push(text) },
      stderr: { write: () => undefined },
      ask: async (question: string) => {
        asked.push(`${out.join("")}${question}`);
        return "n";
      },
      ancestry: () => USER_TERMINAL
    };
    expect(await trustDirectoryCommand(["trusted"], withDirectoryTrustInventory(io, 80))).toBe(1);
    expect(asked).toHaveLength(1);
    const shown = asked[0]!;
    const lines = shown.split("\n");
    const heading = lines.indexOf("Loads from this folder (11 items):");
    expect(heading).toBeGreaterThan(0);
    expect(lines.findIndex((line) => line.startsWith("  - Prompt injection"))).toBeLessThan(heading);
    expect(lines.findIndex((line) => line.startsWith("Trust this directory? [y/N]"))).toBeGreaterThan(heading);
    expect(shown).toContain("  instruction files (3): AGENTS.md, CLAUDE.md, .github/copilot-instructions.md");
    expect(shown).not.toContain("  hooks (0): none · no workspace hooks configured in .omega/hooks.json");
    const inventoryLines = lines.slice(heading, lines.findIndex((line) => line.startsWith("Trust this directory?")));
    expect(inventoryLines.every((line) => line.length <= 80)).toBe(true);
    expectNoSecrets(shown);
  });
});
