import { describe, expect, it } from "vitest";
import {
  buildCompactPrompt,
  buildCompactReceipt,
  createCompactSlashCommand,
  formatCompactReceipt,
  formatCompactStaleHistoryError,
  landCompactionOnLiveHistory,
  parseCompactArgs,
  type ChatCompactArgs,
  type ChatCompactReceipt
} from "./compact-surface.js";
import { commandMatches } from "../chat-slash-registry.js";
import { ANTI_STALE_SUMMARY_FRAMING } from "./auto-compaction.js";
import type { ChatWorkflowTurnReceipt } from "./workflow-turn-receipt.js";
import type { ContextCompactionPlan, Message } from "@omega/core";

function capture(): { readonly stdout: { write(value: string): boolean }; readonly text: () => string } {
  const buffer: string[] = [];
  return {
    stdout: {
      write(value: string): boolean {
        buffer.push(value);
        return true;
      }
    },
    text: () => buffer.join("")
  };
}

function compactSurface(input: {
  readonly json?: boolean;
  readonly workflowReceipt?: ChatWorkflowTurnReceipt;
  readonly autoOptIn?: { readonly get: () => boolean; readonly set: (on: boolean) => boolean; readonly storePath: string; readonly unreadable?: () => boolean; readonly disabledForInvocation?: boolean };
} = {}) {
  const out = capture();
  const calls: ChatCompactArgs[] = [];
  const command = createCompactSlashCommand({
    io: { stdout: out.stdout },
    json: input.json ?? false,
    ...(input.workflowReceipt !== undefined ? { getLastWorkflowReceipt: () => input.workflowReceipt } : {}),
    ...(input.autoOptIn !== undefined ? { autoOptIn: input.autoOptIn } : {}),
    compact: async (args) => {
      calls.push(args);
      return fixtureReceipt(args);
    }
  });
  return { command, out, calls };
}

function fixtureReceipt(args: ChatCompactArgs): ChatCompactReceipt {
  return {
    protocol: "omega-chat-compact/v0",
    generatedAt: "2026-06-19T00:00:00.000Z",
    status: "planned",
    request: {
      dryRun: args.dryRun,
      keepRecent: args.keepRecent,
      ...(args.instructions.length > 0 ? { instructions: args.instructions } : {})
    },
    session: {
      id: "session-fixture",
      project: "project-fixture",
      workspace: "/tmp/omega-fixture"
    },
    runtime: {
      model: "model-fixture",
      provider: "provider-fixture"
    },
    plan: {
      totalMessages: 8,
      estimatedTokens: 1200,
      summarizeMessages: 4,
      keepMessages: args.keepRecent,
      overBudget: false
    },
    safety: {
      runsShell: false,
      readsSecrets: false,
      modelSummaryCall: false,
      normalTurn: false,
      writesTranscript: false
    },
    next: ["/compact", "/compact --keep-recent 6", "/context --json"]
  };
}

function parseJsonLine(text: string): unknown {
  const line = text.split("\n").find((candidate) => candidate.trim().length > 0);
  expect(line).toBeDefined();
  return JSON.parse(line!);
}

describe("instruction file compaction focus", () => {
  const sources = [
    { included: false, content: "# Compact instructions\nWithheld focus." },
    { included: true, content: "```md\n# Compact instructions\nExample focus.\n```\n## Compact instructions\nRetain Alder's open questions.\n### Detail\nKeep their dates.\n## Other work\nUnrelated focus." },
    { included: true, content: "# Compact Instructions #\r\nRetain Birch's decision." },
    { included: true, content: "Preamble from a different source." }
  ];

  it("uses only matching sections of included sources, in order and within file boundaries", () => {
    const prompt = buildCompactPrompt("", sources);
    expect(prompt).toContain("Retain Alder's open questions.\n### Detail\nKeep their dates.\n\nRetain Birch's decision.");
    expect(prompt).not.toMatch(/Withheld|Example focus|Unrelated|Preamble/);
  });

  it("prefers explicit focus and preserves the baseline prompt when no section applies", () => {
    expect(buildCompactPrompt("Track approvals", sources)).toBe(buildCompactPrompt("Track approvals"));
    expect(buildCompactPrompt("", [{ included: true, content: "# Compact instructions\n\n# Unrelated\nAlder" }])).toBe(buildCompactPrompt(""));
  });
});

describe("compact chat surface", () => {
  it("claims /compress as a line-mode alias of /compact (was Unknown before)", () => {
    const { command } = compactSurface();
    expect(commandMatches(command, "/compress")).toBe(true);
    expect(commandMatches(command, "/compress preserve parser details")).toBe(true);
    expect(commandMatches(command, "/compact")).toBe(true);
    expect(commandMatches(command, "/compactother")).toBe(false);
  });

  it("preserves parsing for valid /compact forms", () => {
    expect(parseCompactArgs("/compact")).toEqual({
      json: false,
      dryRun: false,
      keepRecent: 4,
      instructions: ""
    });
    expect(parseCompactArgs("/compact --json")).toEqual({
      json: true,
      dryRun: false,
      keepRecent: 4,
      instructions: ""
    });
    expect(parseCompactArgs("/compact --dry-run")).toEqual({
      json: false,
      dryRun: true,
      keepRecent: 4,
      instructions: ""
    });
    expect(parseCompactArgs("/compact --preview")).toEqual({
      json: false,
      dryRun: true,
      keepRecent: 4,
      instructions: ""
    });
    expect(parseCompactArgs("/compact --plan")).toEqual({
      json: false,
      dryRun: true,
      keepRecent: 4,
      instructions: ""
    });
    // brief: "interpret `--keep-recent <n>` as n TURNS"; the parse marks a flag-given count with keepRecentUnit: "turns".
    expect(parseCompactArgs("/compact --keep-recent 0")).toEqual({
      json: false,
      dryRun: false,
      keepRecent: 0,
      keepRecentUnit: "turns",
      instructions: ""
    });
    expect(parseCompactArgs("/compact --keep 6")).toEqual({
      json: false,
      dryRun: false,
      keepRecent: 6,
      keepRecentUnit: "turns",
      instructions: ""
    });
    expect(parseCompactArgs("/compact preserve parser bridge details")).toEqual({
      json: false,
      dryRun: false,
      keepRecent: 4,
      instructions: "preserve parser bridge details"
    });
    expect(parseCompactArgs("/compact --json preserve --json parser bridge details --json")).toEqual({
      json: true,
      dryRun: false,
      keepRecent: 4,
      instructions: "preserve --json parser bridge details"
    });
  });

  it("rejects malformed keep flags before invoking compaction and emits typed JSON errors", async () => {
    for (const { line, args, flag } of [
      { line: "/compact --keep-recent --json", args: "--keep-recent --json", flag: "--keep-recent" },
      { line: "/compact --keep nope --json", args: "--keep nope --json", flag: "--keep" },
      { line: "/compact --keep-recent -1 --json", args: "--keep-recent -1 --json", flag: "--keep-recent" },
      { line: "/compact --keep 1.5 --json", args: "--keep 1.5 --json", flag: "--keep" }
    ] as const) {
      const { command, out, calls } = compactSurface();

      await command.run(line, undefined as never);

      expect(calls).toEqual([]);
      expect(parseJsonLine(out.text())).toEqual({
        commandError: expect.objectContaining({
          protocol: "omega-chat-command-error/v0",
          input: line,
          token: "/compact",
          reason: "invalid-arguments",
          args,
          flag,
          // brief: "make sure every place that documents --keep-recent says turns".
          valid: expect.arrayContaining([
            "/compact --keep-recent <turns>",
            "/compact --keep <turns>",
            "/compact <instructions>"
          ]),
          examples: expect.arrayContaining([
            "/compact --keep-recent 4",
            "/compact --dry-run --keep 2"
          ]),
          next: {
            help: "/help compact",
            commandsJson: "/commands compact --json"
          }
        })
      });
    }
  });

  it("uses global JSON mode for compact argument errors", async () => {
    const { command, out, calls } = compactSurface({ json: true });

    await command.run("/compact --keep-recent nope", undefined as never);

    expect(calls).toEqual([]);
    expect(parseJsonLine(out.text())).toEqual({
      commandError: expect.objectContaining({
        protocol: "omega-chat-command-error/v0",
        input: "/compact --keep-recent nope",
        token: "/compact",
        reason: "invalid-arguments",
        args: "--keep-recent nope"
      })
    });
  });

  it("prints a clear human error for malformed keep flags outside JSON mode", async () => {
    const { command, out, calls } = compactSurface();

    await command.run("/compact --keep -2", undefined as never);

    expect(calls).toEqual([]);
    expect(out.text()).toContain("Command not run: /compact has invalid arguments.");
    expect(out.text()).toContain("Reason: --keep value must be non-negative.");
    expect(out.text()).toContain("Arguments: --keep -2");
    expect(out.text()).toContain("Valid: /compact");
    expect(out.text()).toContain("Try: /compact --keep-recent 4");
    expect(out.text()).toContain("Search: /help compact");
  });

  it("still invokes compaction for valid keep aliases and free-form instructions", async () => {
    const { command, calls } = compactSurface();

    await command.run("/compact --json --dry-run --keep 2 preserve --json setup thread --json", undefined as never);

    // brief: "interpret `--keep-recent <n>` as n TURNS" (the `--keep` alias too).
    expect(calls).toEqual([{
      json: true,
      dryRun: true,
      keepRecent: 2,
      keepRecentUnit: "turns",
      instructions: "preserve --json setup thread"
    }]);
  });

  it("threads latest workflow cockpit evidence through compact receipts and argument errors", async () => {
    const receipt = compactWorkflowReceipt();
    const expectedWorkflow = {
      summary: "needs setup: next action Inspect /compact --dry-run --json before claiming compacted context readiness.",
      blocker: "needs setup: next action Inspect /compact --dry-run --json before claiming compacted context readiness.",
      last: expect.objectContaining({ available: true })
    };
    const json = compactSurface({ workflowReceipt: receipt });

    await json.command.run("/compact --json --dry-run preserve setup", undefined as never);

    expect(parseJsonLine(json.out.text())).toEqual({
      compact: expect.objectContaining({
        protocol: "omega-chat-compact/v0",
        status: "planned",
        workflow: expect.objectContaining(expectedWorkflow),
        safety: expect.objectContaining({ normalTurn: false })
      })
    });

    const human = compactSurface({ workflowReceipt: receipt });

    await human.command.run("/compact --dry-run", undefined as never);

    expect(human.out.text()).toContain("last turn   : needs setup: next action Inspect /compact --dry-run --json before claiming compacted context readiness.");

    const invalid = compactSurface({ workflowReceipt: receipt });

    await invalid.command.run("/compact --keep nope --json", undefined as never);

    expect(parseJsonLine(invalid.out.text())).toEqual({
      commandError: expect.objectContaining({
        token: "/compact",
        reason: "invalid-arguments",
        workflow: expect.objectContaining(expectedWorkflow)
      })
    });
  });
});

describe("W2-01 /compact --auto (persisted auto-compaction opt-in)", () => {
  function fakeOptIn(initial: boolean, setResult = true) {
    let on = initial;
    const sets: boolean[] = [];
    return {
      sets,
      state: () => on,
      optIn: {
        get: () => on,
        set: (next: boolean) => {
          sets.push(next);
          if (setResult) { on = next; }
          return setResult;
        },
        storePath: "/home/user/.omega/tui-preferences.json"
      }
    };
  }

  it("parses --auto forms without disturbing the classic args", () => {
    expect(parseCompactArgs("/compact --auto")).toEqual({
      json: false, dryRun: false, keepRecent: 4, instructions: "", auto: "status"
    });
    expect(parseCompactArgs("/compact --auto on")).toEqual({
      json: false, dryRun: false, keepRecent: 4, instructions: "", auto: "on"
    });
    expect(parseCompactArgs("/compact --auto off")).toEqual({
      json: false, dryRun: false, keepRecent: 4, instructions: "", auto: "off"
    });
    expect(parseCompactArgs("/compact --auto status --json")).toEqual({
      json: true, dryRun: false, keepRecent: 4, instructions: "", auto: "status"
    });
  });

  it("rejects an unknown --auto value with a typed argument error", async () => {
    const { command, out, calls } = compactSurface();
    await command.run("/compact --auto maybe --json", undefined as never);
    expect(calls).toEqual([]);
    expect(parseJsonLine(out.text())).toEqual({
      commandError: expect.objectContaining({
        token: "/compact",
        reason: "invalid-arguments",
        flag: "--auto",
        detail: '--auto takes on, off, or status (got "maybe").'
      })
    });
  });

  it("saves the opt-in with a receipt keyed on the REAL write outcome, never folding", async () => {
    const store = fakeOptIn(false);
    const on = compactSurface({ autoOptIn: store.optIn });
    await on.command.run("/compact --auto on", undefined as never);
    expect(on.calls).toEqual([]); // --auto never invokes compaction
    expect(store.sets).toEqual([true]);
    expect(on.out.text()).toContain("✓ auto-compact opt-in saved");
    expect(on.out.text()).toContain("/compact --auto off");

    const failing = fakeOptIn(false, false);
    const failed = compactSurface({ autoOptIn: failing.optIn });
    await failed.command.run("/compact --auto on", undefined as never);
    expect(failed.out.text()).toContain("couldn't save the auto-compact opt-in");
    expect(failed.out.text()).not.toContain("✓");
  });

  it("removes the opt-in and reports status truthfully", async () => {
    const store = fakeOptIn(true);
    const off = compactSurface({ autoOptIn: store.optIn });
    await off.command.run("/compact --auto off", undefined as never);
    expect(store.sets).toEqual([false]);
    expect(off.out.text()).toContain("✓ auto-compact opt-in removed");
    expect(off.out.text()).toContain('asks "compact now?" at 90% again (answer with /compact)');

    const status = compactSurface({ autoOptIn: fakeOptIn(true).optIn });
    await status.command.run("/compact --auto status", undefined as never);
    expect(status.out.text()).toContain("auto-compact: on");

    const statusOff = compactSurface({ autoOptIn: fakeOptIn(false).optIn });
    await statusOff.command.run("/compact --auto", undefined as never);
    expect(statusOff.out.text()).toContain("auto-compact: off");
  });

  it("keeps the K receipt wording that scopes the 90% prompt to the TUI (CTX-2)", async () => {
    const off = compactSurface({ autoOptIn: fakeOptIn(true).optIn });
    await off.command.run("/compact --auto off", undefined as never);
    expect(off.out.text()).toContain(
      '✓ auto-compact opt-in removed — the TUI asks "compact now?" at 90% again (answer with /compact).'
    );
    const statusOff = compactSurface({ autoOptIn: fakeOptIn(false).optIn });
    await statusOff.command.run("/compact --auto", undefined as never);
    expect(statusOff.out.text()).toContain(
      'auto-compact: off — 90% context pressure asks "compact now?" in the TUI (answer with /compact) · /compact --auto on saves the auto-yes opt-in'
    );
  });

  it("reports an unreadable preferences file that keeps automatic folds off (CTX-2)", async () => {
    const unreadable = { ...fakeOptIn(false).optIn, unreadable: () => true };
    const status = compactSurface({ autoOptIn: unreadable });
    await status.command.run("/compact --auto status", undefined as never);
    expect(status.out.text()).toContain("auto-compact: off");
    expect(status.out.text()).toContain("could not be read");
    const json = compactSurface({ autoOptIn: unreadable, json: true });
    await json.command.run("/compact --auto status", undefined as never);
    expect((parseJsonLine(json.out.text()) as { autoCompact: unknown }).autoCompact).toMatchObject({ optedIn: false, unreadable: true });
    const readable = compactSurface({ autoOptIn: { ...fakeOptIn(false).optIn, unreadable: () => false }, json: true });
    await readable.command.run("/compact --auto status", undefined as never);
    expect((parseJsonLine(readable.out.text()) as { autoCompact: unknown }).autoCompact).not.toHaveProperty("unreadable");
  });

  it("emits a typed JSON opt-in receipt", async () => {
    const { command, out } = compactSurface({ autoOptIn: fakeOptIn(true).optIn, json: true });
    await command.run("/compact --auto status", undefined as never);
    expect(parseJsonLine(out.text())).toEqual({
      autoCompact: {
        protocol: "omega-chat-auto-compact/v1",
        action: "status",
        available: true,
        optedIn: true,
        effective: true,
        storePath: "/home/user/.omega/tui-preferences.json"
      }
    });
  });

  it("says so honestly on a surface without the durable store", async () => {
    const { command, out, calls } = compactSurface();
    await command.run("/compact --auto on", undefined as never);
    expect(calls).toEqual([]);
    expect(out.text()).toContain("isn't wired on this surface — nothing changed");
  });

  it("says auto-compact is off for this session under --no-auto-compact, even with a saved opt-in (A4)", async () => {
    const store = "/home/user/.omega/tui-preferences.json";
    const k = (line: string) => `\n  ${line}\n`;
    const optOut = (initial: boolean, setResult = true, unreadable = false) =>
      ({ ...fakeOptIn(initial, setResult).optIn, disabledForInvocation: true, unreadable: () => unreadable });
    const cases: [string, ReturnType<typeof optOut>, string][] = [
      ["/compact --auto status", optOut(true), `auto-compact: off for this session (--no-auto-compact overrides the saved opt-in) — 90% context pressure asks "compact now?" (answer with /compact) · saved preference: on (${store})`],
      ["/compact --auto status", optOut(false), `auto-compact: off for this session (--no-auto-compact overrides the saved opt-in) — 90% context pressure asks "compact now?" (answer with /compact) · saved preference: off (${store})`],
      ["/compact --auto status", optOut(false, true, true), `auto-compact: off for this session (--no-auto-compact overrides the saved opt-in) — 90% context pressure asks "compact now?" (answer with /compact) · saved preference: unreadable (${store})`],
      ["/compact --auto on", optOut(false), `✓ auto-compact opt-in saved — chats without --no-auto-compact fold automatically at 90%; this session keeps asking (--no-auto-compact) · /compact --auto off reverts (${store})`],
      ["/compact --auto on", optOut(false, false), `couldn't save the auto-compact opt-in (write to ${store} failed) — the TUI keeps asking at 90%.`]
    ];
    for (const [input, autoOptIn, line] of cases) {
      const surface = compactSurface({ autoOptIn });
      await surface.command.run(input, undefined as never);
      expect(surface.out.text()).toBe(k(line));
      expect(surface.out.text()).not.toContain("folds automatically in the TUI");
    }
    const json = compactSurface({ autoOptIn: optOut(true), json: true });
    await json.command.run("/compact --auto status", undefined as never);
    expect(parseJsonLine(json.out.text())).toEqual({
      autoCompact: {
        protocol: "omega-chat-auto-compact/v1",
        action: "status",
        available: true,
        optedIn: true,
        effective: false,
        disabledForInvocation: true,
        storePath: store
      }
    });
  });
});

describe("W2-01 folded turn range in the compact receipt", () => {
  function foldingPlan(): ContextCompactionPlan {
    return {
      overBudget: true,
      estimatedTokens: 900,
      toSummarize: [
        { role: "user", content: "turn one" },
        { role: "assistant", content: "reply one" },
        { role: "user", content: "turn two" },
        { role: "assistant", content: "reply two" }
      ],
      keep: [
        { role: "user", content: "turn three" },
        { role: "assistant", content: "reply three" }
      ]
    };
  }

  function receiptFor(status: "planned" | "compacted"): ChatCompactReceipt {
    return buildCompactReceipt({
      args: { json: false, dryRun: status === "planned", keepRecent: 2, instructions: "" },
      plan: foldingPlan(),
      status,
      sessionId: "s1",
      projectId: "p1",
      workspaceRoot: "/w",
      model: "m",
      providerId: "prov",
      totalMessages: 6,
      ...(status === "compacted" ? { summary: "the summary" } : {})
    });
  }

  it("records the folded span (messages + user-turn range) on the receipt", () => {
    expect(receiptFor("compacted").folded).toEqual({ messages: 4, fromTurn: 1, toTurn: 2 });
    expect(receiptFor("planned").folded).toEqual({ messages: 4, fromTurn: 1, toTurn: 2 });
  });

  it("omits the folded span when the plan folds nothing", () => {
    const receipt = buildCompactReceipt({
      args: { json: false, dryRun: false, keepRecent: 4, instructions: "" },
      plan: { overBudget: false, estimatedTokens: 10, toSummarize: [], keep: [{ role: "user", content: "hi" }] },
      status: "noop",
      sessionId: "s1",
      projectId: "p1",
      workspaceRoot: "/w",
      model: "m",
      providerId: "prov",
      totalMessages: 1
    });
    expect(receipt.folded).toBeUndefined();
  });

  it("shows the summary model and priced helper cost on a real fold", () => {
    const base = receiptFor("compacted");
    const receipt: ChatCompactReceipt = {
      ...base,
      summaryUsage: { inputTokens: 10, outputTokens: 5, costUsd: 0.0012 },
      runtime: { ...base.runtime, summaryModel: "gpt-4o-mini" }
    };
    expect(formatCompactReceipt(receipt, false)).toContain("Summary model: gpt-4o-mini · $0.0012");
  });

  it("renders the range: forecast wording on a dry-run, anti-stale framing on a real fold", () => {
    const planned = formatCompactReceipt(receiptFor("planned"), false);
    expect(planned).toContain("would fold");
    // S5 brief: "/compact, its receipt line and the resume line count TURNS ... not messages, in human output".
    // brief: "rewrite each in user terms or drop it: what was folded (N earlier turns), what stays (last K turns),
    // the size before and after in one plain clause ... No internal names ... field names (summaryUsage, input=)".
    expect(planned).toContain("would fold 2 earlier turns into a summary");
    expect(planned).toContain("Nothing was folded");

    const compacted = formatCompactReceipt(receiptFor("compacted"), false);
    expect(compacted).toContain("folded");
    expect(compacted).toContain("folded 2 earlier turns into a summary");
    expect(compacted).not.toContain("4 messages");
    expect(compacted).toContain(ANTI_STALE_SUMMARY_FRAMING);

    const json = JSON.parse(formatCompactReceipt(receiptFor("compacted"), true)) as {
      compact: { folded?: { messages: number; fromTurn?: number; toTurn?: number } };
    };
    expect(json.compact.folded).toEqual({ messages: 4, fromTurn: 1, toTurn: 2 });
  });
});

function compactWorkflowReceipt(): ChatWorkflowTurnReceipt {
  return {
    protocol: "omega-chat-workflow-turn-receipt/v0",
    routeMode: "organism",
    source: "classifier",
    classifier: {
      route: "organism",
      reason: "compact context integration work",
      signalCount: 3,
      signals: ["compact", "context", "workflow"],
      suggestedTool: "run_task_tree"
    },
    routeControl: true,
    execution: {
      modelTurn: true,
      suggestedTool: "run_task_tree",
      organismStatus: {
        toolCalled: true,
        toolName: "organism_status",
        resultId: "organism-status-compact",
        ok: false,
        fullCapabilityVisible: false,
        taskTreeCoreReady: true,
        statusOrgansReady: true,
        threeLaneToolsReady: true,
        nextActions: ["Inspect /compact --dry-run --json before claiming compacted context readiness."]
      },
      taskTree: {
        expected: true,
        toolCalled: true,
        toolName: "run_task_tree",
        phase: "drive",
        stopReason: "preflight-blocked",
        organCoverage: {
          externalResearchNodeCount: 1,
          runtimeOrganNodeCount: 1,
          capabilityMapNodeCount: 1,
          coveredNodeCount: 3,
          coveredOrgans: ["external research", "runtime organs", "capability map"],
          fullStackOrganCoverage: true
        }
      }
    }
  };
}

describe("settle lane — a fold lands on the live history, over exactly what it read", () => {
  const msg = (role: "user" | "assistant", content: string): Message => ({ role, content });

  it("keeps every message appended while the summary ran (a turn's reply, a steer)", () => {
    const history = [msg("user", "a"), msg("assistant", "A"), msg("user", "b"), msg("assistant", "B")];
    const snapshot = [...history];
    const keep = snapshot.slice(2);
    history.push(msg("user", "typed mid-summary"), msg("assistant", "its reply"));
    const summary = msg("user", "SUMMARY");

    expect(landCompactionOnLiveHistory(history, snapshot, summary, keep)).toEqual({ estTokensBefore: expect.any(Number), estTokensAfter: expect.any(Number) });

    expect(history.map((m) => m.content)).toEqual(["SUMMARY", "b", "B", "typed mid-summary", "its reply"]);
  });

  it("adopts an equal-cost manual candidate and reports the estimate it did not reduce", () => {
    const snapshot = [msg("user", "same length"), msg("assistant", "kept")];
    const history = [...snapshot, msg("user", "arrived later")];
    const adoption = landCompactionOnLiveHistory(history, snapshot, msg("user", "same tokens"), snapshot.slice(1));
    expect(adoption).not.toBe("no-savings");
    const { estTokensBefore, estTokensAfter } = adoption as { estTokensBefore: number; estTokensAfter: number };
    expect(estTokensAfter).toBeGreaterThanOrEqual(estTokensBefore);
    expect(history.map((m) => m.content)).toEqual(["same tokens", "kept", "arrived later"]);
  });

  it("refuses an equal-cost automatic candidate without rewriting the prefix or appended tail", () => {
    const snapshot = [msg("user", "same length"), msg("assistant", "kept")];
    const history = [...snapshot, msg("user", "arrived later")];
    const original = [...history];
    expect(landCompactionOnLiveHistory(history, snapshot, msg("user", "same tokens"), snapshot.slice(1), true)).toBe("no-savings");
    expect(history).toEqual(original);
  });

  it("applies nothing when the history it read was replaced meanwhile (/clear, a resume, another fold)", () => {
    const history = [msg("user", "a"), msg("assistant", "A"), msg("user", "b")];
    const snapshot = [...history];
    history.length = 0;
    history.push(msg("user", "fresh session"));

    expect(landCompactionOnLiveHistory(history, snapshot, msg("user", "SUMMARY"), snapshot.slice(1))).toBe("stale");

    expect(history.map((m) => m.content)).toEqual(["fresh session"]);
    expect(formatCompactStaleHistoryError()).toContain("nothing was folded");
  });

  it("detects a rewrite by identity, even when the replacement text matches", () => {
    const history = [msg("user", "a"), msg("assistant", "A")];
    const snapshot = [...history];
    history[0] = msg("user", "a");

    expect(landCompactionOnLiveHistory(history, snapshot, msg("user", "SUMMARY"), [])).toBe("stale");
  });
});

describe("S5 floor for a summary call", () => {
  it("is the summary request's own overhead: 197 estimated tokens", async () => {
    const { compactSummaryFloorTokens, compactSpanTooShort } = await import("./compact-surface.js");
    expect(compactSummaryFloorTokens()).toBe(197);
    expect(compactSpanTooShort(196)).toBe(true);
    expect(compactSpanTooShort(197)).toBe(false);
  });
});
