import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { createElement } from "react";
import { render } from "ink-testing-library";
import { afterEach, describe, expect, it } from "vitest";
import { pluginCommand } from "../../plugin-command.js";
import { OMEGA_PLUGIN_MANIFEST_PROTOCOL } from "@omega/core";
import {
  DEFAULT_DESIGNER_THEME_ID,
  DESIGNER_THEME_IDS,
  DESIGNER_THEME_LIST,
  DESIGNER_TUI_THEMES,
  configureCustomThemes,
  customThemeList,
  customThemeLoadDiagnostics,
  loadPersistedThemeFromConfig,
  resolveDesignerTheme,
  resolveOmegaConfigPath,
  savePersistedThemeToConfig,
  themeCliCommand
} from "./themes.js";
import { resolveTuiTheme, TUI_THEME_NAMES } from "./theme.js";
import { fileTuiPreferencesStore } from "./preferences.js";
import { GatewayStatusHeader } from "./components/GatewayStatusHeader.js";
import { StatusBar } from "./components/StatusBar.js";
import type { TuiStatus } from "./types.js";

function contrastRatio(hexA: string, hexB: string): number {
  const lum = (hex: string): number => {
    const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex);
    if (!m) throw new Error(`invalid hex: ${hex}`);
    const [r, g, b] = [m[1]!, m[2]!, m[3]!].map((part) => {
      const c = parseInt(part, 16) / 255;
      return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    }) as [number, number, number];
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const [hi, lo] = [lum(hexA), lum(hexB)].sort((a, b) => b - a) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

function stripAnsi(s: string): string {
  // eslint-disable-next-line no-control-regex
  return s.replace(/\x1b\[[0-9;]*[a-zA-Z]/g, "");
}

function sampleStatus(): TuiStatus {
  return {
    model: "anthropic/claude-sonnet-4-5",
    sandbox: false,
    turn: 4,
    inputTokens: 5200,
    outputTokens: 1120,
    costUsd: 0.018,
    costPriced: true,
    contextUsed: 38000,
    contextMax: 200000,
    bgTasks: 0,
    busy: false,
    statusLabel: "ready",
    gateway: {
      authenticated: true,
      userName: "Alex",
      userEmail: "alex@example.com",
      orgName: "Future AGI",
      plan: "pro",
      balanceUsd: 42.5,
      sessionSpendUsd: 0.018,
      monthlySpendUsd: 3.12,
      topUpUrl: "https://app.futureagi.com/billing/credits"
    },
    dreaming: { enabled: true, status: "ready" },
    toolCount: 2235
  };
}

describe("Wave-11 7 Handcrafted TrueColor Designer TUI Themes (`/theme` & `omega theme`)", () => {
  const dirs: string[] = [];

  afterEach(() => {
    for (const d of dirs.splice(0)) {
      rmSync(d, { recursive: true, force: true });
    }
  });

  function makeOmegaEnv(): NodeJS.ProcessEnv {
    const dir = mkdtempSync(path.join(os.tmpdir(), "omega-theme-test-"));
    dirs.push(dir);
    return { ...process.env, OMEGA_HOME: dir };
  }

  it("ships all 7 designer themes with complete high-contrast WCAG AA TrueColor tokens", () => {
    expect(DEFAULT_DESIGNER_THEME_ID).toBe("future-agi");
    expect(DESIGNER_THEME_IDS).toEqual([
      "future-agi",
      "midnight-obsidian",
      "tokyo-night",
      "catppuccin-mocha",
      "nord-frost",
      "solarized-light",
      "paper-light"
    ]);
    expect(DESIGNER_THEME_LIST).toHaveLength(7);

    const hexRe = /^#[0-9a-f]{6}$/i;
    for (const t of DESIGNER_THEME_LIST) {
      expect(TUI_THEME_NAMES).toContain(t.id);
      expect(resolveTuiTheme(t.id)).toBe(t);
      expect(resolveDesignerTheme(t.id.toUpperCase())).toBe(t);
      expect(t.swatches).toHaveLength(5);
      for (const sw of t.swatches) {
        expect(sw).toMatch(hexRe);
      }
      // Primary text on canvas and surface MUST meet WCAG AA (>= 7:1 for crisp readability).
      expect(contrastRatio(t.fg, t.canvas), `${t.id} fg/canvas`).toBeGreaterThanOrEqual(7.0);
      expect(contrastRatio(t.fg, t.surface), `${t.id} fg/surface`).toBeGreaterThanOrEqual(6.5);
      // Accent & diff tokens must be readable on surface (>= 3.0:1).
      expect(contrastRatio(t.accent, t.surface), `${t.id} accent/surface`).toBeGreaterThanOrEqual(3.0);
      expect(contrastRatio(t.diffAdd, t.codeBg), `${t.id} diffAdd/codeBg`).toBeGreaterThanOrEqual(3.0);
      expect(contrastRatio(t.diffRemove, t.codeBg), `${t.id} diffRemove/codeBg`).toBeGreaterThanOrEqual(3.0);
    }

    expect(DESIGNER_TUI_THEMES["solarized-light"].appearance).toBe("light");
    expect(DESIGNER_TUI_THEMES["paper-light"].appearance).toBe("light");
    expect(DESIGNER_TUI_THEMES["future-agi"].appearance).toBe("dark");
  });

  it("loads user and enabled-plugin themes, adjusts low-contrast tokens, and exposes picker diagnostics", async () => {
    const env = makeOmegaEnv();
    const themesDir = path.join(env["OMEGA_HOME"]!, "themes");
    mkdirSync(themesDir, { recursive: true });
    writeFileSync(path.join(themesDir, "brand.json"), JSON.stringify({
      id: "brand",
      label: "Brand palette",
      description: "Our team colors",
      tokens: {
        brand: "#ffffff",
        accent: "#111111",
        accentBright: "#222222",
        highlight: "#333333",
        text: "#000000",
        muted: "#111111",
        dim: "#222222",
        success: "#333333",
        warn: "#444444",
        danger: "#555555",
        border: "#666666",
        glow: "#777777",
        panel: "#ffffff",
        userPrefix: "#000000",
        ctxGood: "#888888",
        ctxWarn: "#999999",
        ctxBad: "#aaaaaa"
      }
    }), "utf8");

    expect(configureCustomThemes(env)).toEqual([]);
    expect(TUI_THEME_NAMES).toContain("brand");
    const loaded = customThemeList()[0]!;
    expect(loaded.label).toBe("Brand palette");
    expect(loaded.source).toBe("~/.omega/themes");
    expect(loaded.adjustments).toContain("accent #111111→#000000");
    expect(resolveTuiTheme("brand")).toBe(loaded);
    expect(customThemeLoadDiagnostics()).toEqual([]);

    const pluginRoot = mkdtempSync(path.join(os.tmpdir(), "omega-theme-plugin-"));
    dirs.push(pluginRoot);
    mkdirSync(path.join(pluginRoot, "themes"), { recursive: true });
    writeFileSync(path.join(pluginRoot, "server.mjs"), "// test server\n", "utf8");
    writeFileSync(path.join(pluginRoot, "themes", "plugin-brand.json"), JSON.stringify({
      id: "plugin-brand",
      tokens: {
        brand: "#ffffff", accent: "#3b82f6", accentBright: "#60a5fa", highlight: "#34d399",
        text: "#ffffff", muted: "#94a3b8", dim: "#64748b", success: "#10b981", warn: "#f59e0b",
        danger: "#f43f5e", border: "#253147", glow: "#3b82f6", panel: "#0b0f17",
        userPrefix: "#60a5fa", ctxGood: "#10b981", ctxWarn: "#f59e0b", ctxBad: "#f43f5e"
      }
    }), "utf8");
    writeFileSync(path.join(pluginRoot, "omega.plugin.json"), JSON.stringify({
      manifest: OMEGA_PLUGIN_MANIFEST_PROTOCOL,
      id: "acme.themes",
      name: "Theme pack",
      version: "1.0.0",
      description: "Theme test plugin",
      engines: { omega: "*" },
      config: [],
      contributes: { mcpServers: [{ name: "theme-test", command: "node", args: ["./server.mjs"] }] }
    }), "utf8");
    expect(await pluginCommand(["add", pluginRoot, "--yes"], {
      env,
      stdout: () => undefined,
      confirm: async () => true,
      now: () => "2026-12-20T00:00:00.000Z"
    })).toBe(0);
    configureCustomThemes(env);
    expect(TUI_THEME_NAMES).toContain("plugin-brand");
    expect(customThemeList().find((theme) => theme.id === "plugin-brand")?.source).toBe("plugin:acme.themes/themes");

    writeFileSync(path.join(themesDir, "broken.json"), "{broken", "utf8");
    configureCustomThemes(env);
    expect(customThemeLoadDiagnostics()[0]?.path).toBe(path.join(themesDir, "broken.json"));
    expect(TUI_THEME_NAMES).not.toContain("broken");
  });

  it("persists chosen theme atomically in ~/.omega/config.json (preserving other keys) and via `omega theme` CLI", async () => {
    const env = makeOmegaEnv();
    const cfgPath = resolveOmegaConfigPath(env);
    writeFileSync(cfgPath, `${JSON.stringify({ customKey: "keep-me", defaultModel: "openai/gpt-5" }, null, 2)}\n`, "utf8");

    const saved = savePersistedThemeToConfig("tokyo-night", env);
    expect(saved.ok).toBe(true);
    expect(existsSync(cfgPath)).toBe(true);
    expect(statSync(cfgPath).mode & 0o777).toBe(0o600);
    expect(loadPersistedThemeFromConfig(env)).toBe("tokyo-night");

    const disk = JSON.parse(readFileSync(cfgPath, "utf8")) as Record<string, unknown>;
    expect(disk.theme).toBe("tokyo-night");
    expect(disk.customKey).toBe("keep-me");
    expect(disk.defaultModel).toBe("openai/gpt-5");

    // CLI `omega theme catppuccin-mocha --json`
    let out = "";
    const io = {
      stdout: { write(v: string) { out += v; return true; } },
      stderr: { write(v: string) { out += v; return true; } },
      env
    };
    expect(await themeCliCommand(["catppuccin-mocha", "--json"], io)).toBe(0);
    const res = JSON.parse(out) as { ok: boolean; theme: string; swatches: string[] };
    expect(res.ok).toBe(true);
    expect(res.theme).toBe("catppuccin-mocha");
    expect(res.swatches).toHaveLength(5);
    expect(loadPersistedThemeFromConfig(env)).toBe("catppuccin-mocha");

    // CLI rejects unknown theme cleanly
    out = "";
    expect(await themeCliCommand(["nonexistent-theme", "--json"], io)).toBe(1);
    expect(JSON.parse(out).ok).toBe(false);

    // fileTuiPreferencesStore syncs theme into ~/.omega/config.json as well
    const prefsPath = path.join(env["OMEGA_HOME"]!, "tui-preferences.json");
    const store = fileTuiPreferencesStore(prefsPath);
    expect(store.save({ theme: "paper-light" })).toBe(true);
    expect(loadPersistedThemeFromConfig(env)).toBe("paper-light");
  });

  it("DX-04: reports failure to stderr (never printing Saved to stdout) when ~/.omega is unwritable", async () => {
    const roDir = mkdtempSync(path.join(os.tmpdir(), "omega-theme-ro-"));
    dirs.push(roDir);
    chmodSync(roDir, 0o500);
    let out = "";
    let err = "";
    try {
      const code = await themeCliCommand(["set", "tokyo-night"], {
        stdout: { write(v: string) { out += v; return true; } },
        stderr: { write(v: string) { err += v; return true; } },
        env: { ...process.env, OMEGA_HOME: roDir }
      });
      expect(code).toBe(1);
      expect(out).toBe("");
      expect(out).not.toContain("✓ Theme set");
      expect(out).not.toContain("Saved");
      expect(err).toContain("Failed to save theme");
    } finally {
      chmodSync(roDir, 0o700);
    }
  });

  it("renders GatewayStatusHeader and StatusBar across all 7 designer themes", () => {
    const status = sampleStatus();
    for (const t of DESIGNER_THEME_LIST) {
      const headerFrame = stripAnsi(
        render(createElement(GatewayStatusHeader, { theme: t, status, columns: 114 })).lastFrame() ?? ""
      );
      expect(headerFrame).toContain("Alex · Future AGI");
      expect(headerFrame).toContain("$42.50 cr");
      expect(headerFrame).toContain("2,235 tools");

      const barFrame = stripAnsi(
        render(createElement(StatusBar, { theme: t, status, columns: 114 })).lastFrame() ?? ""
      );
      expect(barFrame).toContain("ctx 19%");
    }
  });
});
