import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  appendConfigHistory,
  buildDebugConfigReceipt,
  computeConfigForensics,
  configHistoryPath,
  formatConfigWhy,
  formatDebugConfig,
  loadConfigHistory,
  recordConfigWrite,
  verifyConfigHistoryChain,
  type DebugConfigMeta
} from "./config-forensics.js";
import type { ChatConfig } from "./config.js";

const workspaces: string[] = [];

function makeWorkspace(): string {
  const workspace = mkdtempSync(path.join(tmpdir(), "omega-config-forensics-"));
  workspaces.push(workspace);
  return workspace;
}

const NOW = (): Date => new Date("2026-07-05T12:00:00.000Z");

afterEach(() => {
  for (const workspace of workspaces.splice(0)) {
    rmSync(workspace, { recursive: true, force: true });
  }
});

describe("config history ledger (tamper-evident SHA-256 chain)", () => {
  it("appends linked, verifiable entries and lists them oldest-first", () => {
    const workspace = makeWorkspace();
    const first = appendConfigHistory(workspace, {
      actor: "migration",
      summary: "stamped schema version 1",
      keys: [],
      fromVersion: 0,
      toVersion: 1
    }, NOW);
    const second = appendConfigHistory(workspace, {
      actor: "config-write",
      summary: "set model, backend",
      keys: ["model", "backend"]
    }, NOW);

    expect(first?.id).toBe(1);
    expect(second?.id).toBe(2);
    expect(second?.prevHash).toBe(first?.hash);

    const snapshot = loadConfigHistory(workspace);
    expect(snapshot.entries).toHaveLength(2);
    expect(snapshot.chainOk).toBe(true);
    expect(verifyConfigHistoryChain(snapshot.entries)).toBe(true);
    expect(statSync(configHistoryPath(workspace)).mode & 0o777).toBe(0o600);
  });

  it("missing ledger loads as empty and intact", () => {
    const snapshot = loadConfigHistory(makeWorkspace());
    expect(snapshot.entries).toEqual([]);
    expect(snapshot.chainOk).toBe(true);
  });

  it("a hand edit breaks the chain but the entries stay listable", () => {
    const workspace = makeWorkspace();
    appendConfigHistory(workspace, { actor: "migration", summary: "one", keys: ["model"] }, NOW);
    appendConfigHistory(workspace, { actor: "config-write", summary: "two", keys: ["backend"] }, NOW);

    const file = configHistoryPath(workspace);
    const parsed = JSON.parse(readFileSync(file, "utf8")) as { entries: Array<{ summary: string }> };
    parsed.entries[0]!.summary = "TAMPERED";
    writeFileSync(file, JSON.stringify(parsed), "utf8");

    const snapshot = loadConfigHistory(workspace);
    expect(snapshot.entries).toHaveLength(2); // still listable
    expect(snapshot.chainOk).toBe(false); // but visibly broken
  });

  it("unparseable ledger loads as chainOk:false without throwing", () => {
    const workspace = makeWorkspace();
    const file = configHistoryPath(workspace);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, "{ not json", "utf8");
    const snapshot = loadConfigHistory(workspace);
    expect(snapshot.entries).toEqual([]);
    expect(snapshot.chainOk).toBe(false);
  });
});

describe("recordConfigWrite", () => {
  const cfg = (over: Partial<ChatConfig>): ChatConfig => ({ ...over });

  it("appends a receipt naming only the keys that actually changed", () => {
    const workspace = makeWorkspace();
    const entry = recordConfigWrite(workspace, {
      before: cfg({ model: "a", backend: "x" }),
      after: cfg({ model: "b", backend: "x" }),
      actor: "config-write"
    }, NOW);
    expect(entry?.keys).toEqual(["model"]);
    expect(entry?.summary).toBe("set model");
    expect(entry?.actor).toBe("config-write");
  });

  it("returns undefined and writes nothing when no tracked key changed", () => {
    const workspace = makeWorkspace();
    const entry = recordConfigWrite(workspace, {
      before: cfg({ model: "a" }),
      after: cfg({ model: "a" })
    }, NOW);
    expect(entry).toBeUndefined();
    expect(existsSync(configHistoryPath(workspace))).toBe(false);
  });

  it("detects nested setup.completedAt and terminalPreferences changes", () => {
    const workspace = makeWorkspace();
    const entry = recordConfigWrite(workspace, {
      before: cfg({ setup: { completedAt: "2026-01-01T00:00:00.000Z" } }),
      after: cfg({
        setup: { completedAt: "2026-02-02T00:00:00.000Z" },
        terminalPreferences: { theme: "plain" }
      })
    }, NOW);
    expect(entry?.keys).toEqual(["setup.completedAt", "terminalPreferences"]);
  });
});

describe("computeConfigForensics (per-key winning layer)", () => {
  const base = {
    user: {} as ChatConfig,
    project: {} as ChatConfig,
    merged: {} as ChatConfig,
    floorKeys: new Set<string>(),
    effective: {} as Record<string, unknown>,
    history: [] as never[]
  };

  function modelEntry(input: Parameters<typeof computeConfigForensics>[0]) {
    return computeConfigForensics(input).find((entry) => entry.key === "model")!;
  }

  it("attributes an unset key to the built-in default", () => {
    const entry = modelEntry({ ...base, effective: { model: "gemini" } });
    expect(entry.winner).toBe("default");
    expect(entry.effective).toBe("gemini");
    expect(entry.layers).toContainEqual({ layer: "default", value: "gemini" });
  });

  it("attributes a user-only key to the user layer", () => {
    const entry = modelEntry({
      ...base,
      user: { model: "u" },
      merged: { model: "u" },
      effective: { model: "u" }
    });
    expect(entry.winner).toBe("user");
  });

  it("attributes a project override to the project layer and lists both", () => {
    const entry = modelEntry({
      ...base,
      user: { model: "u" },
      project: { model: "p" },
      merged: { model: "p" },
      effective: { model: "p" }
    });
    expect(entry.winner).toBe("project");
    expect(entry.layers).toContainEqual({ layer: "user", value: "u" });
    expect(entry.layers).toContainEqual({ layer: "project", value: "p" });
  });

  it("attributes a runtime override (launch flag/env) to the flags/env layer", () => {
    const entry = modelEntry({
      ...base,
      user: { model: "u" },
      merged: { model: "u" },
      effective: { model: "flag-model" }
    });
    expect(entry.winner).toBe("flags/env");
    expect(entry.layers).toContainEqual({ layer: "flags/env", value: "flag-model" });
  });

  it("attributes a clamped key to the safety-floor layer, showing the rejected project value", () => {
    const provenance = computeConfigForensics({
      ...base,
      user: { preactionDeny: true },
      project: { preactionDeny: false },
      merged: { preactionDeny: true },
      floorKeys: new Set(["preactionDeny"]),
      effective: { preactionDeny: true }
    });
    const entry = provenance.find((item) => item.key === "preactionDeny")!;
    expect(entry.winner).toBe("safety-floor");
    expect(entry.layers).toContainEqual({ layer: "project", value: "false" });
    expect(entry.layers).toContainEqual({ layer: "safety-floor", value: "true" });
  });

  it("joins the recorded history for the key it touched", () => {
    const history = [
      { id: 1, at: "t", actor: "config-write", summary: "set model", keys: ["model"], prevHash: "genesis", hash: "h1" }
    ];
    const provenance = computeConfigForensics({ ...base, effective: { model: "m", backend: "b" }, history });
    expect(provenance.find((entry) => entry.key === "model")!.history).toHaveLength(1);
    expect(provenance.find((entry) => entry.key === "backend")!.history).toHaveLength(0);
  });

  it("keeps flag over env over project over user precedence and names each source", () => {
    const provenance = computeConfigForensics({
      ...base,
      user: { model: "user-model" },
      project: { model: "project-model" },
      merged: { model: "project-model" },
      effective: { model: "flag-model" },
      effectiveSources: {
        model: [
          { layer: "flags/env", value: "env-model", source: "OMEGA_MODEL" },
          { layer: "flags/env", value: "flag-model", source: "--model" }
        ]
      },
      userSource: "~/.omega/config.json",
      projectSource: ".omega/chat.config.json",
      history: []
    });
    const model = provenance.find((entry) => entry.key === "model")!;
    expect(model.winner).toBe("flags/env");
    expect(model.effective).toBe("flag-model");
    expect(model.layers).toEqual([
      { layer: "user", value: "user-model", source: "~/.omega/config.json" },
      { layer: "project", value: "project-model", source: ".omega/chat.config.json" },
      { layer: "flags/env", value: "env-model", source: "OMEGA_MODEL" },
      { layer: "flags/env", value: "flag-model", source: "--model" }
    ]);
  });

  it("explains a key in one line and returns a structured receipt", () => {
    const provenance = computeConfigForensics({
      ...base,
      user: { model: "user-model" },
      merged: { model: "user-model" },
      effective: { model: "flag-model" },
      effectiveSources: { model: { layer: "flags/env", value: "flag-model", source: "--model" } },
      history: []
    });
    expect(formatConfigWhy(provenance, "model", false)).toContain("model = flag-model ← --model says flag-model; user says user-model");
    const receipt = JSON.parse(formatConfigWhy(provenance, "model", true)) as { configWhy: { winner: string; explanation: string } };
    expect(receipt.configWhy).toMatchObject({ winner: "flags/env", explanation: "--model says flag-model; user says user-model" });
  });
});

describe("formatDebugConfig", () => {
  const meta: DebugConfigMeta = {
    workspaceRoot: "/ws",
    userConfigPath: "/home/config.json",
    projectConfigPath: "/ws/.omega/chat.config.json",
    configVersion: 1,
    currentVersion: 1,
    historyChainOk: true,
    envLayer: { NO_COLOR: "1" }
  };
  const provenance = computeConfigForensics({
    user: {},
    project: { model: "p" },
    merged: { model: "p" },
    floorKeys: new Set<string>(),
    effective: { model: "p", backend: "vertex" },
    history: []
  });

  it("emits a structured receipt in JSON mode", () => {
    const line = formatDebugConfig(provenance, [], meta, true);
    const parsed = JSON.parse(line) as { debugConfig: Record<string, any> };
    expect(parsed.debugConfig.protocol).toBe("omega-chat-debug-config/v1");
    expect(parsed.debugConfig.schema).toMatchObject({ version: 1, current: 1, upToDate: true });
    expect(parsed.debugConfig.safety).toMatchObject({ readOnly: true, modelTurn: false, writes: false });
    const modelKey = parsed.debugConfig.keys.find((entry: any) => entry.key === "model");
    expect(modelKey.winner).toBe("project");
  });

  it("renders a human provenance view with the winner and chain status", () => {
    const line = formatDebugConfig(provenance, [], meta, false);
    expect(line).toContain("debug-config (provenance)");
    expect(line).toContain("schema v1 (current)");
    expect(line).toContain("model");
    expect(line).toContain("[project]");
    expect(line).toContain("chain ✓");
    expect(line).toContain("NO_COLOR=1");
  });

  it("flags a below-current schema as pending migration", () => {
    const line = formatDebugConfig(provenance, [], { ...meta, configVersion: 0 }, false);
    expect(line).toContain("migrates to v1 on next load");
    const receipt = buildDebugConfigReceipt(provenance, [], { ...meta, configVersion: 0 });
    expect((receipt.schema as { upToDate: boolean }).upToDate).toBe(false);
  });
});
