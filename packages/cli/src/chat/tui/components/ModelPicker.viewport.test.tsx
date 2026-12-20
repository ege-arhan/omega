import { afterEach, describe, expect, it, vi } from "vitest";
import { cloneElement } from "react";
import { ModelPicker } from "./ModelPicker.js";
import { defaultTuiTheme } from "../theme.js";
import { createTrackedInkRenderer } from "../ink-test-renderer.test-helper.js";
import { modelRowsForVendor } from "../model-catalog.js";
import type { TuiModelOption } from "../types.js";

const { render, cleanup } = createTrackedInkRenderer();
afterEach(cleanup);
const options: readonly TuiModelOption[] = Array.from({ length: 35 }, (_, i) => ({
  vendor: `vendor-${i + 1}`, label: `Provider ${i + 1}`, configured: true, via: "env",
  defaultModel: i === 0 ? "a-long-model-name-".repeat(8) : `model-${i + 1}`,
}));
const pointer = (frame: string) => frame.split("\n").filter((line) => line.includes("▸"));

/** Set the physical width too: a long model detail must not spend a second list row in a short card. */
function picker(rows: number, currentVendor = "vendor-1") {
  const onLogin = vi.fn();
  const tree = <ModelPicker theme={defaultTuiTheme} options={options} currentVendor={currentVendor}
    {...{ maxRows: rows - 6 }} onSelect={() => {}} onLogin={onLogin} />;
  const view = render(tree);
  // ink-testing-library exposes columns as a getter; shadow it on this test's own stdout.
  Object.defineProperties(view.stdout, { columns: { value: 80 }, rows: { value: rows } });
  view.rerender(cloneElement(tree));
  return { ...view, onLogin };
}

describe("ModelPicker viewport", () => {
  it.each([24, 20])("80x%i keeps heading, highlight, keys and login visible while scrolling both ways", async (rows) => {
    const view = picker(rows);
    const visible = (index: number) => {
      const frame = view.lastFrame() ?? "";
      expect(frame.split("\n")[0]!.length).toBe(80);
      expect(frame.split("\n").length).toBeLessThanOrEqual(rows - 6);
      expect(frame).toContain("select model");
      expect(frame).toContain("+ connect another provider");
      expect(frame).toContain("esc cancel");
      expect(pointer(frame)).toHaveLength(1);
      expect(pointer(frame)[0]).toContain(index === 35 ? "36. + connect" : `${index + 1}. Provider ${index + 1} `);
    };
    await vi.waitFor(() => visible(0));
    for (let i = 1; i <= 35; i += 1) {
      view.stdin.write("\u001b[B");
      await vi.waitFor(() => visible(i));
    }
    view.stdin.write("\r");
    await vi.waitFor(() => expect(view.onLogin).toHaveBeenCalledOnce());
    for (let i = 34; i >= 0; i -= 1) {
      view.stdin.write("\u001b[A");
      await vi.waitFor(() => visible(i));
    }
  }, 15_000);

  it.each([24, 20])("80x%i opens with an off-screen current vendor already in the window", async (rows) => {
    const view = picker(rows, "vendor-30");
    await vi.waitFor(() => {
      const frame = view.lastFrame() ?? "";
      expect(frame.split("\n")[0]!.length).toBe(80);
      expect(frame.split("\n").length).toBeLessThanOrEqual(rows - 6);
      expect(frame).toContain("select model");
      expect(pointer(frame)[0]).toContain("30. Provider 30 ");
    });
  });

  it("80x60 preserves every byte of the unwindowed card, including wrapped details", () => {
    const bounded = picker(60);
    const tree = <ModelPicker theme={defaultTuiTheme} options={options} onSelect={() => {}}
      onLogin={() => {}} {...{ maxRows: Number.POSITIVE_INFINITY }} />;
    const unbounded = render(tree);
    Object.defineProperties(unbounded.stdout, { columns: { value: 80 }, rows: { value: 60 } });
    unbounded.rerender(cloneElement(tree));
    expect((bounded.lastFrame() ?? "").split("\n")[0]!.length).toBe(80);
    expect(bounded.lastFrame()).toBe(unbounded.lastFrame());
    for (let i = 1; i <= 35; i += 1) expect(bounded.lastFrame()).toContain(`${i}. Provider ${i} `);
    expect(bounded.lastFrame()).toContain("36. + connect another provider");
  });

  it("the model sub-list windows around its current model and keeps absolute indices on down/up", async () => {
    const option: TuiModelOption = { vendor: "openai", label: "OpenAI", configured: true, defaultModel: "gpt-5.5" };
    const models = modelRowsForVendor(option.vendor, option.defaultModel);
    expect(models.length).toBeGreaterThan(4);
    const current = models.at(-2)!.id;
    const onKeep = vi.fn();
    const view = render(<ModelPicker theme={defaultTuiTheme} options={[option]} currentVendor="openai"
      currentModel={current} {...{ maxRows: 10 }} onSelect={() => {}} onSelectModel={() => {}} onKeep={onKeep} />);
    view.stdin.write("\r");
    await vi.waitFor(() => {
      expect(view.lastFrame()).toContain("OpenAI — pick a model");
      expect(pointer(view.lastFrame() ?? "")[0]).toContain(current);
      expect((view.lastFrame() ?? "").split("\n").length).toBeLessThanOrEqual(10);
    });
    for (let i = models.length - 1; i >= 0; i -= 1) {
      view.stdin.write(i === models.length - 1 ? "\u001b[B" : "\u001b[A");
      await vi.waitFor(() => {
        const frame = view.lastFrame() ?? "";
        expect(frame.split("\n").length).toBeLessThanOrEqual(10);
        expect(frame).toContain("OpenAI — pick a model");
        expect(pointer(frame)[0]).toContain(`${i + 1}. ${models[i]!.id}`);
      });
    }
    expect(onKeep).not.toHaveBeenCalled();
  });
});
