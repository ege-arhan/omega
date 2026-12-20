/**
 * Compaction settings from the model registry overlay (overall and per model): the auto-compact threshold, the
 * forecast, the strategy (summarize, keep the last N turns, keep the tool results' gist) and manual /compact with a
 * focus. An empty overlay keeps every default byte for byte.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Message } from "@omega/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  autoCompactionThresholdsFor,
  compactionKeepRecentTurnsFor,
  createAutoCompactionMonitor,
  formatAutoCompactConsentPrompt,
} from "./auto-compaction.js";
import {
  buildCompactPrompt,
  canFoldDefaultHistory,
  compactArgsForModel,
  createCompactSlashCommand,
  parseCompactArgs,
  type ChatCompactArgs,
  type ChatCompactReceipt,
} from "./compact-surface.js";
import {
  effectiveCompactionSettings,
  resetModelRegistryCache,
  setModelRegistryProjectRoot,
} from "../connect/model-registry-overlay.js";

let root: string;
let home: string;

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), "omega-compaction-settings-"));
  home = path.join(root, "home");
  mkdirSync(home, { recursive: true });
  mkdirSync(path.join(root, "project"), { recursive: true });
  vi.stubEnv("OMEGA_HOME", home);
  setModelRegistryProjectRoot(path.join(root, "project"));
  resetModelRegistryCache();
});

afterEach(() => {
  vi.unstubAllEnvs();
  setModelRegistryProjectRoot(undefined);
  resetModelRegistryCache();
  rmSync(root, { recursive: true, force: true });
});

const writeGlobal = (doc: unknown) => {
  writeFileSync(path.join(home, "models.json"), JSON.stringify(doc));
  resetModelRegistryCache();
};

describe("auto-compaction threshold", () => {
  it("keeps 70/90 when nothing is configured", () => {
    expect(autoCompactionThresholdsFor("claude-opus-4-8")).toEqual({
      forecastPct: 70,
      consentPct: 90,
    });
    const monitor = createAutoCompactionMonitor(() => true);
    expect(monitor.evaluate({ used: 89, max: 100 }, () => true)).toEqual({
      kind: "forecast",
      pct: 89,
    });
    expect(monitor.evaluate({ used: 90, max: 100 }, () => true)).toEqual({
      kind: "auto-run",
      pct: 90,
    });
  });

  it("triggers at the configured percent: overall, then per model", () => {
    writeGlobal({
      compaction: { autoCompactPercent: 80, forecastPercent: 60 },
      models: [
        {
          id: "big-model",
          provider: "openai",
          compaction: { autoCompactPercent: 95, forecastPercent: 85 },
        },
      ],
    });
    let model = "gpt-4o";
    const monitor = createAutoCompactionMonitor(
      () => true,
      () => autoCompactionThresholdsFor(model),
    );
    expect(monitor.evaluate({ used: 59, max: 100 }, () => false)).toBeUndefined();
    expect(monitor.evaluate({ used: 60, max: 100 }, () => false)).toEqual({
      kind: "forecast",
      pct: 60,
    });
    expect(monitor.evaluate({ used: 79, max: 100 }, () => false)).toBeUndefined();
    expect(monitor.evaluate({ used: 80, max: 100 }, () => false)).toEqual({
      kind: "consent",
      pct: 80,
    });
    // A /model switch to a model with its own settings re-reads the thresholds at the next evaluation.
    model = "big-model";
    const perModel = createAutoCompactionMonitor(
      () => true,
      () => autoCompactionThresholdsFor(model),
    );
    expect(perModel.evaluate({ used: 90, max: 100 }, () => true)).toEqual({
      kind: "forecast",
      pct: 90,
    });
    expect(perModel.evaluate({ used: 95, max: 100 }, () => true)).toEqual({
      kind: "auto-run",
      pct: 95,
    });
  });

  it("names the configured threshold in the consent prompt, and the default copy is unchanged", () => {
    expect(formatAutoCompactConsentPrompt(91)).toContain(
      "/compact --auto on folds automatically at 90% from now on",
    );
    expect(formatAutoCompactConsentPrompt(81, { foldPct: 80 })).toContain(
      "/compact --auto on folds automatically at 80% from now on",
    );
  });

  it("resolves the optional fast summary model from the overlay", () => {
    writeGlobal({
      compaction: { fastModel: "gpt-4o-mini" },
      models: [{ id: "gpt-4o", provider: "openai", compaction: { fastModel: "gpt-4.1-mini" } }]
    });
    expect(effectiveCompactionSettings("gpt-4o", "openai").fastModel).toBe("gpt-4.1-mini");
    expect(effectiveCompactionSettings("other-model", "openai").fastModel).toBe("gpt-4o-mini");
  });

  it("names the configured threshold in /compact --auto status", async () => {
    let text = "";
    const command = createCompactSlashCommand<undefined>({
      io: {
        stdout: {
          write: (chunk: string) => {
            text += chunk;
            return true;
          },
        },
      },
      json: false,
      autoOptIn: {
        get: () => true,
        set: () => true,
        storePath: "/tmp/prefs.json",
        foldPct: () => 80,
      },
      compact: async () => {
        throw new Error("not folding");
      },
    });
    await command.run("/compact --auto status", undefined);
    expect(text).toContain("auto-compact: on — 80% context pressure folds automatically");
  });
});

describe("compaction strategy", () => {
  const turn = (n: number): Message[] => [
    { role: "user", content: `question ${n} ${"x".repeat(400)}` },
    { role: "assistant", content: `answer ${n} ${"y".repeat(400)}` },
  ];
  const history: Message[] = [1, 2, 3, 4, 5, 6].flatMap(turn);

  it("keep-recent keeps the last N turns for bare /compact; an explicit --keep-recent wins", () => {
    writeGlobal({ compaction: { strategy: "keep-recent", keepRecentTurns: 3 } });
    expect(compactionKeepRecentTurnsFor("gpt-4o")).toBe(3);
    const bare = parseCompactArgs("/compact");
    expect(compactArgsForModel(bare, "gpt-4o")).toMatchObject({
      keepRecent: 3,
      keepRecentUnit: "turns",
    });
    const explicit = parseCompactArgs("/compact --keep-recent 1");
    expect(compactArgsForModel(explicit, "gpt-4o")).toBe(explicit);
    // The automatic fold checks the same split: 6 turns with 3 kept can fold; 3 turns cannot.
    expect(canFoldDefaultHistory(history, 3)).toBe(true);
    expect(canFoldDefaultHistory(history.slice(0, 6), 3)).toBe(false);
  });

  it("summarize keeps today's split (the last 4 messages)", () => {
    expect(compactionKeepRecentTurnsFor("gpt-4o")).toBeUndefined();
    const bare = parseCompactArgs("/compact");
    expect(compactArgsForModel(bare, "gpt-4o")).toBe(bare);
    expect(canFoldDefaultHistory(history)).toBe(true);
  });

  it("tool-gist asks the summarizer for a one-line gist of each tool result; the default prompt is unchanged", () => {
    expect(buildCompactPrompt("", [], 5000)).toBe(buildCompactPrompt("", [], 5000, ""));
    const gist = buildCompactPrompt(
      "",
      [],
      5000,
      "For every tool call in the folded turns, keep a one-line gist.",
    );
    expect(gist).toContain("For every tool call in the folded turns, keep a one-line gist.");
  });

  it("manual /compact takes a focus", async () => {
    const calls: ChatCompactArgs[] = [];
    let text = "";
    const command = createCompactSlashCommand<undefined>({
      io: {
        stdout: {
          write: (chunk: string) => {
            text += chunk;
            return true;
          },
        },
      },
      json: false,
      compact: async (args): Promise<ChatCompactReceipt> => {
        calls.push(args);
        return {
          protocol: "omega-chat-compact/v0",
          generatedAt: "2026-12-15T00:00:00.000Z",
          status: "planned",
          request: { dryRun: true, keepRecent: args.keepRecent, instructions: args.instructions },
          session: { id: "s", project: "p", workspace: "/w" },
          runtime: { model: "m", provider: "p" },
          plan: {
            totalMessages: 12,
            estimatedTokens: 1200,
            summarizeMessages: 8,
            keepMessages: 4,
            overBudget: false,
          },
          safety: {
            runsShell: false,
            readsSecrets: false,
            modelSummaryCall: false,
            normalTurn: false,
            writesTranscript: false,
          },
          next: [],
        };
      },
    });
    await command.run("/compact keep the API design", undefined);
    expect(calls[0]?.instructions).toBe("keep the API design");
    expect(text).toContain("Focus: keep the API design");
    expect(buildCompactPrompt("keep the API design")).toContain(
      "Additional operator instructions: keep the API design",
    );
  });
});
