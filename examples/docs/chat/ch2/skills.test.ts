// The skills and forge section of the MCP page: `/skills` lists what .omega/skills/ holds and activates
// nothing (a SKILL.md row says it loads as guidance only); `/forge` reports the forge off by default; `--forge-tools` offers forge_tool and improve_tool,
// in a fresh directory and with directory trust alike.
// Repair is an approval-gated code change; its tool tests establish no broader performance benefit.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { ChatSession, makeWorkspace } from "./chat-driver.ts";
import { startScriptedModel } from "./scripted-model.ts";
import { describe, main } from "./skills.ts";

const REPO = join(import.meta.dirname, "../../../..");

test("/skills is an inventory: a signed artifact and a SKILL.md are listed, neither is activated", async () => {
  assert.deepEqual(describe(await main()), [
    "$ omega chat",
    "/skills .omega/skills/release-notes.json: signature and permission manifest present",
    "          activate from chat: false",
    "        .omega/skills/triage/SKILL.md: no omega-skill-artifact permission manifest, so it grants nothing; a SKILL.md loads as guidance only (load state in the Skill files list)",
    "          activate from chat: false",
    "/forge  enabled false; restart with: omega chat --forge-tools",
    "$ omega chat --forge-tools",
    "/forge  enabled true; tools forge_tool, improve_tool",
    "        test-gated: a forged tool is adopted only if its self-tests pass, then it is callable the same session"
  ]);
});

test("the docs list every canonical skill root and the supported Hub plugin install path", async () => {
  const { SKILL_FILE_ROOTS, skillFileRootLabel } = await import(new URL("../../../../packages/cli/dist/chat/skill-files.js", import.meta.url).href) as typeof import("../../../../packages/cli/src/chat/skill-files.ts");
  const skillsPage = readFileSync(join(REPO, "docs/public-docs/chat/mcp-plugins-and-skills.md"), "utf8");
  const folderSection = skillsPage.slice(skillsPage.indexOf("### Skill folders"), skillsPage.indexOf("| Rule | What Omega does |"));
  const rootRows = folderSection.split("\n").filter((line) => /^\| [1-9] \|/.test(line));
  assert.deepEqual(rootRows.map((line) => line.split("|")[2]?.trim()), SKILL_FILE_ROOTS.map(skillFileRootLabel));

  const pluginsPage = readFileSync(join(REPO, "docs/public-docs/integrations/plugins-and-packs.md"), "utf8");
  assert.match(pluginsPage, /Install a plugin from an approved Hub registry entry \| yes/);
  assert.match(pluginsPage, /`omega hub add <name> --install` copies and installs it switched off for review/);
  assert.match(pluginsPage, /Direct plugin installation accepts local directories only/);
});

test("the model is offered forge_tool and improve_tool only with --forge-tools, with or without directory trust", async () => {
  const offered: string[][] = [];
  for (const flags of [[], ["--forge-tools"], ["--forge-tools", "--trust-directory", "trusted"]]) {
    const ws = makeWorkspace();
    const model = await startScriptedModel([{ name: "answer", when: () => true, reply: () => ({ text: "ok" }) }]);
    const chat = ChatSession.start(ws, ["--backend", "gateway", ...flags], model.env);
    try {
      await chat.turn("hello");
      offered.push(model.exchanges[0]!.request.tools.filter((tool) => /forge|improve/.test(tool)).sort());
    } finally {
      await chat.close();
      await model.close();
      ws.cleanup();
    }
  }
  assert.deepEqual(offered, [[], ["forge_tool", "improve_tool"], ["forge_tool", "improve_tool"]]);
});
