import { afterEach, describe, expect, it, vi } from "vitest";
import { ModelPicker, modelPickerAction, connectProviderRowLabel, modelRowNote } from "./ModelPicker.js";
import { modelsForVendor } from "../model-catalog.js";
import { resetProviderListedModels, setProviderListedModels } from "../../../connect/models-dev.js";
import { defaultTuiTheme } from "../theme.js";
import { createTrackedInkRenderer } from "../ink-test-renderer.test-helper.js";
import type { TuiModelOption } from "../types.js";
import type { ModelRateTable, UsageVolume } from "../../model-cost.js";

const { render, cleanup: cleanupInkRenders } = createTrackedInkRenderer();
afterEach(cleanupInkRenders);

const options: readonly TuiModelOption[] = [
  { vendor: "anthropic", label: "Anthropic", defaultModel: "claude-opus-4-8", configured: true, via: "connect" },
  { vendor: "openai", label: "OpenAI", defaultModel: "gpt-5.5", configured: true, via: "env" },
  { vendor: "google", label: "Google", defaultModel: "gemini-flash", configured: false, via: "none" }
];

describe("modelPickerAction (pure reducer)", () => {
  it("Esc cancels", () => {
    expect(modelPickerAction("", { escape: true }, 0, 3)).toEqual({ kind: "cancel" });
  });

  it("digit quick-picks the n-th row", () => {
    expect(modelPickerAction("1", {}, 0, 3)).toEqual({ kind: "select", index: 0 });
    expect(modelPickerAction("3", {}, 0, 3)).toEqual({ kind: "select", index: 2 });
    expect(modelPickerAction("4", {}, 0, 3)).toEqual({ kind: "noop" });
  });

  it("Enter selects highlighted row", () => {
    expect(modelPickerAction("", { return: true }, 1, 3)).toEqual({ kind: "select", index: 1 });
  });

  it("arrows move within bounds", () => {
    expect(modelPickerAction("", { downArrow: true }, 0, 3)).toEqual({ kind: "move", delta: 1 });
    expect(modelPickerAction("", { upArrow: true }, 0, 3)).toEqual({ kind: "noop" });
  });

  it("vim j/k move like the arrows, clamped to bounds (W4-03)", () => {
    expect(modelPickerAction("j", {}, 0, 3)).toEqual({ kind: "move", delta: 1 });
    expect(modelPickerAction("k", {}, 1, 3)).toEqual({ kind: "move", delta: -1 });
    expect(modelPickerAction("k", {}, 0, 3)).toEqual({ kind: "noop" }); // already at the top
    expect(modelPickerAction("j", {}, 2, 3)).toEqual({ kind: "noop" }); // already at the bottom
  });
});

describe("ModelPicker (mouse — W4-03)", () => {
  const WHEEL_DOWN = "\x1b[<65;1;1M";
  const LEFT_CLICK = "\x1b[<0;1;1M";

  it("the wheel moves the highlight and a left-click opens it (single-level)", async () => {
    const onSelect = vi.fn();
    const { stdin, lastFrame } = render(
      <ModelPicker theme={defaultTuiTheme} options={options} currentVendor="anthropic" onSelect={onSelect} />
    );
    stdin.write(WHEEL_DOWN); // anthropic → openai (real mouse events re-render between notches)
    await vi.waitFor(() => expect(lastFrame() ?? "").toMatch(/▸.*OpenAI/));
    stdin.write(LEFT_CLICK); // open the highlighted vendor
    await vi.waitFor(() => expect(onSelect).toHaveBeenCalledWith("openai"));
  });

  it("a left-click on the current highlight opens it immediately (two-level → drills into the vendor)", async () => {
    const onSelect = vi.fn();
    const onSelectModel = vi.fn();
    const { stdin, lastFrame } = render(
      <ModelPicker
        theme={defaultTuiTheme}
        options={options}
        currentVendor="anthropic"
        onSelect={onSelect}
        onSelectModel={onSelectModel}
      />
    );
    stdin.write(LEFT_CLICK); // drill into Anthropic's model list (does NOT pick a vendor via onSelect)
    await vi.waitFor(() => expect(lastFrame() ?? "").toContain("pick a model"));
    expect(onSelect).not.toHaveBeenCalled();
  });
});

describe("ModelPicker (render + keystrokes)", () => {
  it("shows ● for configured and ○ for not, with model/needs detail", () => {
    const { lastFrame } = render(
      <ModelPicker theme={defaultTuiTheme} options={options} onSelect={() => {}} />
    );
    const frame = lastFrame() ?? "";
    expect(frame).toContain("●");
    expect(frame).toContain("○");
    expect(frame).toContain("Anthropic");
    expect(frame).toContain("claude-opus-4-8");
    expect(frame).toContain("via connect");
    expect(frame).toContain("needs GOOGLE key");
  });

  it("a service-account provider is asked for a key FILE, not a nonexistent '<VENDOR> key'", () => {
    // The house Vertex model has no API key to paste; "needs VERTEX key" sent a first-run user hunting
    // for a credential that does not exist.
    const { lastFrame } = render(
      <ModelPicker
        theme={defaultTuiTheme}
        options={[{
          vendor: "vertex",
          label: "Google Vertex AI (house model, service account)",
          defaultModel: "gemini-3.5-flash",
          configured: false,
          via: "none",
          credential: "service-account"
        }]}
        onSelect={() => {}}
      />
    );
    const frame = lastFrame() ?? "";
    expect(frame).toContain("needs a Google service-account key file");
    expect(frame).not.toContain("needs VERTEX key");
  });

  it('"1" then quick-picks the first vendor', async () => {
    const onSelect = vi.fn();
    const { stdin } = render(
      <ModelPicker theme={defaultTuiTheme} options={options} onSelect={onSelect} />
    );
    stdin.write("1");
    await vi.waitFor(() => expect(onSelect).toHaveBeenCalledWith("anthropic"));
  });

  it("Enter selects the highlighted vendor", async () => {
    const onSelect = vi.fn();
    const { stdin } = render(
      <ModelPicker theme={defaultTuiTheme} options={options} currentVendor="openai" onSelect={onSelect} />
    );
    stdin.write("\r");
    await vi.waitFor(() => expect(onSelect).toHaveBeenCalledWith("openai"));
  });

  it("shows a '+ connect another provider' row and selecting it calls onLogin (Phase AUTH c)", async () => {
    const onLogin = vi.fn();
    const onSelect = vi.fn();
    const { lastFrame, stdin } = render(
      <ModelPicker theme={defaultTuiTheme} options={options} onSelect={onSelect} onLogin={onLogin} />
    );
    expect(lastFrame() ?? "").toContain("4. + connect another provider");
    // 3 vendors → the login row is the 4th; quick-pick "4" selects it.
    stdin.write("4");
    await vi.waitFor(() => expect(onLogin).toHaveBeenCalled());
    expect(onSelect).not.toHaveBeenCalled(); // login is NOT a vendor select
  });

  it("does NOT show the login row when onLogin is absent", () => {
    const { lastFrame } = render(<ModelPicker theme={defaultTuiTheme} options={options} onSelect={() => {}} />);
    expect(lastFrame() ?? "").not.toContain("connect another provider");
    expect(lastFrame() ?? "").not.toContain("+");
  });

  it("with no provider connected yet the row reads 'connect a provider'", () => {
    const none = options.map((option) => ({ ...option, configured: false, via: "none" as const }));
    expect(connectProviderRowLabel(none)).toBe("connect a provider");
    expect(connectProviderRowLabel([...none, { vendor: "echo", label: "echo", defaultModel: "echo", configured: true, via: "local" }])).toBe("connect a provider");
    expect(connectProviderRowLabel(options)).toBe("connect another provider");
    const { lastFrame } = render(<ModelPicker theme={defaultTuiTheme} options={none} onSelect={() => {}} onLogin={() => {}} />);
    expect(lastFrame() ?? "").toContain("4. + connect a provider");
  });
});

describe("ModelPicker two-level (M1)", () => {
  it("Enter on a vendor opens its model list; Enter on a model fires onSelectModel(vendor, id)", async () => {
    const onSelectModel = vi.fn();
    const { stdin, lastFrame } = render(
      <ModelPicker theme={defaultTuiTheme} options={options} currentVendor="anthropic" currentModel="claude-opus-4-8" onSelect={() => {}} onSelectModel={onSelectModel} />
    );
    // level 1 → hint says it opens models, not switches
    expect(lastFrame() ?? "").toContain("▶ models");
    stdin.write("\r"); // Enter on anthropic → level 2
    await vi.waitFor(() => {
      const f = lastFrame() ?? "";
      expect(f).toContain("pick a model");
      expect(f).toContain("claude-opus-5-5"); // vendor default model is listed
      expect(f).toContain("current");         // current model marked
    });
    stdin.write("2"); // quick-pick the 2nd model (vendor default: claude-opus-5-5)
    await vi.waitFor(() => expect(onSelectModel).toHaveBeenCalledWith("anthropic", "claude-opus-5-5"));
  });

  it("Esc on the model list goes back to the vendor list", async () => {
    const { stdin, lastFrame } = render(
      <ModelPicker theme={defaultTuiTheme} options={options} currentVendor="anthropic" onSelect={() => {}} onSelectModel={() => {}} />
    );
    stdin.write("\r"); // → models
    await vi.waitFor(() => expect(lastFrame() ?? "").toContain("pick a model"));
    stdin.write(String.fromCharCode(27)); // Esc -> back to vendors
    await vi.waitFor(() => expect(lastFrame() ?? "").toContain("select model"));
  });
});

describe("ModelPicker cost-aware picking (W3-10)", () => {
  // A single-vendor list whose default is already a real id. Row 1 is that default; the vendor's own
  // default and catalog follow, so gemini-2.5-pro's quick-pick digit is read from the same list the
  // picker renders rather than assumed.
  const costOptions: readonly TuiModelOption[] = [
    { vendor: "google", label: "Google", defaultModel: "gemini-2.5-flash", configured: true, via: "connect" }
  ];
  const proRow = String(modelsForVendor("google", "gemini-2.5-flash").indexOf("gemini-2.5-pro") + 1);
  // Injected rates that price the ids the google catalog actually yields (gemini-2.5-flash/pro).
  // In production the lead injects the ratified @omega/billing table.
  const rates: ModelRateTable = {
    "gemini-2.5-flash": { inputPer1MUsd: 0.15, outputPer1MUsd: 0.6, provisional: true },
    "gemini-2.5-pro": { inputPer1MUsd: 1.25, outputPer1MUsd: 5.0, provisional: true }
  };
  // 100M tokens over the default 7-day window → flash ≈ $3.43/day, pro ≈ $28.57/day.
  const usageVolume: UsageVolume = { totalTokens: 100_000_000 };

  it("shows a ≈ $/day cost column and the provisional footnote when volume is supplied", async () => {
    const { stdin, lastFrame } = render(
      <ModelPicker
        theme={defaultTuiTheme}
        options={costOptions}
        currentVendor="google"
        onSelect={() => {}}
        onSelectModel={() => {}}
        usageVolume={usageVolume}
        modelRates={rates}
      />
    );
    stdin.write("\r"); // Enter on google → model list
    await vi.waitFor(() => {
      const f = lastFrame() ?? "";
      expect(f).toContain("gemini-2.5-flash");
      expect(f).toContain("≈ $3.43/day");
      expect(f).toContain("provisional rates");
    });
  });

  it("shows NO cost column without a usage volume", async () => {
    const { stdin, lastFrame } = render(
      <ModelPicker theme={defaultTuiTheme} options={costOptions} currentVendor="google" onSelect={() => {}} onSelectModel={() => {}} modelRates={rates} />
    );
    stdin.write("\r");
    await vi.waitFor(() => expect(lastFrame() ?? "").toContain("pick a model"));
    expect(lastFrame() ?? "").not.toContain("/day");
  });

  it("an expensive pick opens a confirm (not an immediate switch); enter/y then commits", async () => {
    const onSelectModel = vi.fn();
    const { stdin, lastFrame } = render(
      <ModelPicker
        theme={defaultTuiTheme}
        options={costOptions}
        currentVendor="google"
        onSelect={() => {}}
        onSelectModel={onSelectModel}
        usageVolume={usageVolume}
        modelRates={rates}
      />
    );
    stdin.write("\r"); // → google models
    await vi.waitFor(() => expect(lastFrame() ?? "").toContain("pick a model"));
    expect(Number(proRow)).toBeGreaterThan(1);
    stdin.write(proRow); // quick-pick gemini-2.5-pro (expensive)
    await vi.waitFor(() => {
      const f = lastFrame() ?? "";
      expect(f).toContain("confirm model switch");
      expect(f).toContain("≈ $28.57/day at your last-7-day volume");
    });
    expect(onSelectModel).not.toHaveBeenCalled(); // NOT switched yet
    stdin.write("y");
    await vi.waitFor(() => expect(onSelectModel).toHaveBeenCalledWith("google", "gemini-2.5-pro"));
  });

  it("'c' in the confirm switches to the did-you-mean cheaper model instead", async () => {
    const onSelectModel = vi.fn();
    const { stdin, lastFrame } = render(
      <ModelPicker
        theme={defaultTuiTheme}
        options={costOptions}
        currentVendor="google"
        onSelect={() => {}}
        onSelectModel={onSelectModel}
        usageVolume={usageVolume}
        modelRates={rates}
      />
    );
    stdin.write("\r");
    await vi.waitFor(() => expect(lastFrame() ?? "").toContain("pick a model"));
    stdin.write(proRow); // gemini-2.5-pro → confirm
    await vi.waitFor(() => expect(lastFrame() ?? "").toContain("cheaper: gemini-2.5-flash"));
    stdin.write("c"); // take the cheaper suggestion
    await vi.waitFor(() => expect(onSelectModel).toHaveBeenCalledWith("google", "gemini-2.5-flash"));
  });

  it("a cheap pick still switches immediately (no confirm)", async () => {
    const onSelectModel = vi.fn();
    const { stdin, lastFrame } = render(
      <ModelPicker
        theme={defaultTuiTheme}
        options={costOptions}
        currentVendor="google"
        onSelect={() => {}}
        onSelectModel={onSelectModel}
        usageVolume={usageVolume}
        modelRates={rates}
      />
    );
    stdin.write("\r");
    await vi.waitFor(() => expect(lastFrame() ?? "").toContain("pick a model"));
    stdin.write("1"); // gemini-2.5-flash (≈ $3.43/day, not expensive)
    await vi.waitFor(() => expect(onSelectModel).toHaveBeenCalledWith("google", "gemini-2.5-flash"));
    expect(lastFrame() ?? "").not.toContain("confirm model switch");
  });
});

/**
 * F31 (persona power-model-switch): `/model` → OpenAI → Enter opened the model list with the highlight on
 * ROW 1 (the vendor default, gpt-5.6-terra) while gpt-6-luna was the active model and marked current, so a
 * second Enter — meant as "keep it" — silently switched the model and saved it for the project. Every list
 * now opens on the current value, and Enter on the current model is a no-op keep (`onKeep`), never a switch.
 */
describe("ModelPicker opens on the current model; Enter on it keeps it (F31)", () => {
  const LEFT_CLICK = "\x1b[<0;1;1M";
  /** The highlighted row's text (the one line carrying the ▸ pointer). */
  const highlighted = (frame: string): string => frame.split("\n").find((line) => line.includes("▸")) ?? "";

  it("the model list opens on the current model, not on the vendor default in row 1", async () => {
    const { stdin, lastFrame } = render(
      <ModelPicker theme={defaultTuiTheme} options={options} currentVendor="openai" currentModel="gpt-4.1" onSelect={() => {}} onSelectModel={() => {}} />
    );
    expect(highlighted(lastFrame() ?? "")).toContain("OpenAI"); // level 1 already opens on the current vendor
    stdin.write("\r");
    await vi.waitFor(() => expect(lastFrame() ?? "").toContain("OpenAI — pick a model"));
    const row = highlighted(lastFrame() ?? "");
    expect(row).toContain("gpt-4.1");
    expect(row).toContain("● current");
    expect(row).not.toContain("gpt-5.5");
  });

  it("Enter on the model list as it opened keeps the current model: onKeep, never onSelectModel", async () => {
    const onSelectModel = vi.fn();
    const onKeep = vi.fn();
    const { stdin, lastFrame } = render(
      <ModelPicker theme={defaultTuiTheme} options={options} currentVendor="openai" currentModel="gpt-4.1" onSelect={() => {}} onSelectModel={onSelectModel} onKeep={onKeep} />
    );
    stdin.write("\r"); // open OpenAI's models
    await vi.waitFor(() => expect(lastFrame() ?? "").toContain("OpenAI — pick a model"));
    stdin.write("\r"); // Enter on the highlight as it opened
    await vi.waitFor(() => expect(onKeep).toHaveBeenCalledWith("openai", "gpt-4.1"));
    expect(onSelectModel).not.toHaveBeenCalled();
  });

  it("a left-click drill-in opens on the current model too", async () => {
    const { stdin, lastFrame } = render(
      <ModelPicker theme={defaultTuiTheme} options={options} currentVendor="openai" currentModel="gpt-4.1" onSelect={() => {}} onSelectModel={() => {}} />
    );
    stdin.write(LEFT_CLICK);
    await vi.waitFor(() => expect(lastFrame() ?? "").toContain("OpenAI — pick a model"));
    expect(highlighted(lastFrame() ?? "")).toContain("gpt-4.1");
  });

  it("another vendor's list opens on its first row, and picking a model there still switches", async () => {
    const onSelectModel = vi.fn();
    const onKeep = vi.fn();
    const { stdin, lastFrame } = render(
      <ModelPicker theme={defaultTuiTheme} options={options} currentVendor="openai" currentModel="gpt-4.1" onSelect={() => {}} onSelectModel={onSelectModel} onKeep={onKeep} />
    );
    stdin.write("1"); // Anthropic → its model list
    await vi.waitFor(() => expect(lastFrame() ?? "").toContain("pick a model"));
    expect(highlighted(lastFrame() ?? "")).toContain("claude-opus-4-8");
    stdin.write("\r");
    await vi.waitFor(() => expect(onSelectModel).toHaveBeenCalledWith("anthropic", "claude-opus-4-8"));
    expect(onKeep).not.toHaveBeenCalled();
  });

  it("when the current model is not in the list, the list keeps today's first-row highlight", async () => {
    const onSelectModel = vi.fn();
    const { stdin, lastFrame } = render(
      <ModelPicker theme={defaultTuiTheme} options={options} currentVendor="openai" currentModel="my-private-finetune" onSelect={() => {}} onSelectModel={onSelectModel} />
    );
    stdin.write("\r");
    await vi.waitFor(() => expect(lastFrame() ?? "").toContain("OpenAI — pick a model"));
    expect(highlighted(lastFrame() ?? "")).toContain("gpt-5.5");
    stdin.write("\r");
    await vi.waitFor(() => expect(onSelectModel).toHaveBeenCalledWith("openai", "gpt-5.5"));
  });

  it("keeping an EXPENSIVE current model is not a switch: no cost confirm, no onSelectModel", async () => {
    const costOptions: readonly TuiModelOption[] = [
      { vendor: "google", label: "Google", defaultModel: "gemini-2.5-flash", configured: true, via: "connect" }
    ];
    const rates: ModelRateTable = {
      "gemini-2.5-flash": { inputPer1MUsd: 0.15, outputPer1MUsd: 0.6, provisional: true },
      "gemini-2.5-pro": { inputPer1MUsd: 1.25, outputPer1MUsd: 5.0, provisional: true }
    };
    const onSelectModel = vi.fn();
    const onKeep = vi.fn();
    const { stdin, lastFrame } = render(
      <ModelPicker
        theme={defaultTuiTheme}
        options={costOptions}
        currentVendor="google"
        currentModel="gemini-2.5-pro"
        onSelect={() => {}}
        onSelectModel={onSelectModel}
        onKeep={onKeep}
        usageVolume={{ totalTokens: 100_000_000 }}
        modelRates={rates}
      />
    );
    stdin.write("\r");
    await vi.waitFor(() => expect(lastFrame() ?? "").toContain("pick a model"));
    expect(highlighted(lastFrame() ?? "")).toContain("gemini-2.5-pro");
    stdin.write("\r");
    await vi.waitFor(() => expect(onKeep).toHaveBeenCalledWith("google", "gemini-2.5-pro"));
    expect(lastFrame() ?? "").not.toContain("confirm model switch");
    expect(onSelectModel).not.toHaveBeenCalled();
  });
});

/**
 * TUI-B06 (audit FR-02): the Ollama row said "llama3.3 · no key needed · needs the server running" whatever the
 * server was doing. Once the TUI has asked the server, the row says what it found.
 */
describe("ModelPicker — a local server row after the TUI asked it (FR-02)", () => {
  const ollama: TuiModelOption = { vendor: "ollama", label: "Ollama (local)", defaultModel: "llama3.3", configured: false, via: "local" };

  it("before the server is asked: the profile default and 'needs the server running'", () => {
    const { lastFrame } = render(<ModelPicker theme={defaultTuiTheme} options={[ollama]} onSelect={() => {}} />);
    expect(lastFrame() ?? "").toContain("○ 1. Ollama (local)  llama3.3 · no key needed · needs the server running");
  });

  it("running: ● with the installed model and how many models it has", () => {
    const running: TuiModelOption = { ...ollama, configured: true, defaultModel: "stub-model:latest", serverStatus: "running · 1 model" };
    const { lastFrame } = render(<ModelPicker theme={defaultTuiTheme} options={[running]} onSelect={() => {}} />);
    expect(lastFrame() ?? "").toContain("● 1. Ollama (local)  stub-model:latest · running · 1 model");
  });

  it("not running: ○ with the command that starts it", () => {
    const down: TuiModelOption = { ...ollama, serverStatus: "not running: start it with `ollama serve`" };
    const { lastFrame } = render(<ModelPicker theme={defaultTuiTheme} options={[down]} onSelect={() => {}} />);
    expect(lastFrame() ?? "").toContain("○ 1. Ollama (local)  not running: start it with `ollama serve`");
    expect(lastFrame() ?? "").not.toContain("no key needed");
  });

  it("shows the active model in the level-1 header when currentModel is set", () => {
    const { lastFrame } = render(
      <ModelPicker theme={defaultTuiTheme} options={[ollama]} currentModel="gateway/model-fast-v1" onSelect={() => {}} />
    );
    expect(lastFrame() ?? "").toContain("select model · active: gateway/model-fast-v1");
  });

  it("supports opt-in auto model toggle via hotkey 'a' without shifting 1-9 vendor slots", async () => {
    const onSelectAuto = vi.fn();
    const { stdin, lastFrame } = render(
      <ModelPicker theme={defaultTuiTheme} options={options} autoModel={false} onSelect={() => {}} onSelectAuto={onSelectAuto} />
    );
    expect(lastFrame() ?? "").toContain("[a] auto model mode: off");
    stdin.write("a");
    await vi.waitFor(() => expect(onSelectAuto).toHaveBeenCalledTimes(1));
  });
});

describe("ModelPicker — refresh model list row and new-model marks", () => {
  afterEach(() => {
    resetProviderListedModels();
  });

  it("shows '↻ refresh model list' before the login row; selecting it refreshes and shows the outcome", async () => {
    let finish: (text: string) => void = () => {};
    const onRefresh = vi.fn(() => new Promise<string>((resolve) => { finish = resolve; }));
    const onLogin = vi.fn();
    const onSelect = vi.fn();
    const { lastFrame, stdin } = render(
      <ModelPicker theme={defaultTuiTheme} options={options} onSelect={onSelect} onLogin={onLogin} onRefresh={onRefresh} />
    );
    const frame = lastFrame() ?? "";
    expect(frame).toContain("4. ↻ refresh model list");
    expect(frame).toContain("5. + connect another provider");
    stdin.write("4"); // 3 vendors → the refresh row is the 4th
    await vi.waitFor(() => expect(onRefresh).toHaveBeenCalledTimes(1));
    await vi.waitFor(() => expect(lastFrame() ?? "").toContain("refreshing the model list…"));
    stdin.write("4"); // a second press while one runs starts nothing
    finish("model list updated: +2 new (gpt-live-b, gpt-live-c)\n  models.dev ok · openai ok");
    await vi.waitFor(() => expect(lastFrame() ?? "").toContain("model list updated: +2 new (gpt-live-b, gpt-live-c)"));
    expect(onRefresh).toHaveBeenCalledTimes(1);
    expect(lastFrame() ?? "").not.toContain("models.dev ok"); // only the summary line fits under the list
    expect(onSelect).not.toHaveBeenCalled();
    expect(onLogin).not.toHaveBeenCalled();
  });

  it("does NOT show the refresh row when onRefresh is absent", () => {
    const { lastFrame } = render(<ModelPicker theme={defaultTuiTheme} options={options} onSelect={() => {}} onLogin={() => {}} />);
    expect(lastFrame() ?? "").not.toContain("refresh model list");
    expect(lastFrame() ?? "").toContain("4. + connect another provider");
  });

  it("marks a model a refresh added as new, and says 'price unknown' when no rate is known", async () => {
    setProviderListedModels({ openai: ["gpt-live-unpriced"] }, { openai: { "gpt-live-unpriced": Date.now() } });
    const { stdin, lastFrame } = render(
      <ModelPicker theme={defaultTuiTheme} options={options} currentVendor="openai" onSelect={() => {}} onSelectModel={() => {}} />
    );
    stdin.write("\r"); // Enter on openai → its model list
    await vi.waitFor(() => expect(lastFrame() ?? "").toContain("pick a model"));
    stdin.write("/");
    await vi.waitFor(() => expect(lastFrame() ?? "").toContain("filter: ▏"));
    stdin.write("gpt-live-unpriced");
    await vi.waitFor(() => expect(lastFrame() ?? "").toMatch(/gpt-live-unpriced {2}new {2}price unknown/u));
  });

  it("modelRowNote: 'new' for a new row, 'price unknown' only where a price would be shown", () => {
    expect(modelRowNote({ isNew: true, priceUnknown: true }, false)).toBe("  new  price unknown");
    expect(modelRowNote({ priceUnknown: true }, false)).toBe("");
    expect(modelRowNote({ priceUnknown: true }, true)).toBe("  price unknown");
    expect(modelRowNote({ isNew: true }, false)).toBe("  new");
  });
});
