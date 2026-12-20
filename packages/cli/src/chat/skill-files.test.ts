/**
 * GREEN-only unit and harness-parity tests for `skill-files.ts` (it is new, so there is no BASE arm).
 *
 * Parity method: a copied fixture table. The cli's `tsconfig.json` has `rootDir: "src"`, and agent-harness does not
 * export `parseSkillFile` from its entry, so the harness is not imported here. Each fixture text below is fed to the
 * mirror; the expected outcome next to it is what agent-harness `loadSkills` and `parseSkillFile`
 * (`packages/agent-harness/src/agents/skills.ts`) returned for the same text at BASE b2523a7d: the loaded name,
 * description, ignored keys and the sha256 of the guidance-prefixed instructions, or the skip reason.
 * The harness's own fixtures from `skills.test.ts` are the first three rows.
 */
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { freshChatRoot } from "./chat-forge-scripted.test-helper.js";
import { SKILL_FILE_GUIDANCE_LINE, SKILL_FILE_LIMITS, SKILL_FILE_PERMISSION_KEYS, SKILL_FILE_ROOTS, discoverSkillFiles, parseSkillFileMirror } from "./skill-files.js";

const disposers: (() => void)[] = [];
afterEach(() => {
  for (const dispose of disposers.splice(0).reverse()) dispose();
});

const md = (name: string, description: string, body: string, extra = ""): string => `---\nname: ${name}\ndescription: ${description}\n${extra}---\n${body}\n`;

/** Fixture texts, fed to the harness at BASE and to the mirror here. */
const FIXTURES: Record<string, string> = {
  "harness csv fixture": md("csv-totals", "Sum CSV columns", "HIGH: state the column you summed."),
  "harness no front matter": "no front matter here",
  "harness list value": "---\nname: x\nallowed-tools:\n  - Bash\n  - file_write\ndescription: \"d\"\n---\nbody",
  "crlf and bom": "﻿---\r\nname: crlf\r\ndescription: CRLF lines.\r\n---\r\nBody line.\r\n",
  "single quotes": "---\nname: 'quoted'\ndescription: 'Quoted value.'\n---\nBody.\n",
  "comment and blank lines": "---\n# a comment\n\nname: commented\ndescription: Has comments.\n---\nBody.\n",
  "upper-case keys": "---\nName: upper\nDESCRIPTION: Upper-case keys.\n---\nBody.\n",
  "continuation first": "---\n  - stray\nname: x\ndescription: d\n---\nBody.\n",
  "underscore name": md("my_skill", "Underscore.", "Body."),
  "leading hyphen name": md("-bad", "Leading hyphen.", "Body."),
  "upper-case name": md("Bad", "Upper-case name.", "Body."),
  "65-character name": md("a".repeat(65), "Long name.", "Body."),
  "64-character name": md("a".repeat(64), "Longest name.", "Body."),
  "folded description": "---\nname: folded\ndescription: first\n  second   third\n---\nBody.\n",
  "500-character description": md("d500", "d".repeat(500), "Body."),
  "501-character description": md("d501", "d".repeat(501), "Body."),
  "empty body": md("empty", "Empty body.", ""),
  "16000-character body": md("b16000", "Max body.", "b".repeat(16000)),
  "16001-character body": md("b16001", "Over body.", "b".repeat(16001)),
  "empty front matter": "---\n---\nbody",
  "every permission key": md("perms", "Permission keys.", "Body.", "tools: shell\npermissions: all\napproval: off\napprovals: none\nnetwork: on\nshell: bash\nallowed_tools: x\nallowed-tools: Bash(*)\n"),
  "prototype-named keys": md("proto", "Prototype keys.", "Body.", "constructor: c\nhasOwnProperty: h\ntoString: t\n"),
  "no closing fence": "---\nname: open\ndescription: Open.\nBody.\n",
  "duplicate key": "---\nname: first\nname: second\ndescription: Duplicate.\n---\nBody.\n"
};

type Outcome =
  | { readonly loaded: string; readonly description: string; readonly ignoredKeys: readonly string[]; readonly instructionsSha256: string }
  | { readonly skipped: string };

/** What agent-harness `loadSkills` returned for each fixture at BASE (recorded; see the header). */
const HARNESS: Record<string, Outcome> = {
  "harness csv fixture": { loaded: "csv-totals", description: "Sum CSV columns", ignoredKeys: [], instructionsSha256: "3a455f11f249d3a0b40bc0e84e3941efaa4d2745d001b8f52369396f9c97aa04" },
  "harness no front matter": { skipped: "SKILL.md must start with a --- front matter block" },
  "harness list value": { loaded: "x", description: "d", ignoredKeys: ["allowed-tools"], instructionsSha256: "27f01875f76b5468b188cffc775b674774b37dac9528b17bf58fd6d597532afb" },
  "crlf and bom": { loaded: "crlf", description: "CRLF lines.", ignoredKeys: [], instructionsSha256: "9f67a767e68a48b6c5d316a1367942cb091a2aaf93ce6e8eb4d6012f34b48cbf" },
  "single quotes": { loaded: "quoted", description: "Quoted value.", ignoredKeys: [], instructionsSha256: "950441ae273a456f6c4d4034f1c818f7d0cd00abeb67680f7fe1abda8ea67291" },
  "comment and blank lines": { loaded: "commented", description: "Has comments.", ignoredKeys: [], instructionsSha256: "4c2ce4fbdac13de450d44b1b65bc675ac63ddfa83cdedc41d5f57a2674cde288" },
  "upper-case keys": { loaded: "upper", description: "Upper-case keys.", ignoredKeys: [], instructionsSha256: "6475dcd0060945ca6cb913299a31fa6bc912c91de3a65b8eb0e2ced556966e0d" },
  "continuation first": { skipped: "unreadable front matter line:   - stray" },
  "underscore name": { loaded: "my_skill", description: "Underscore.", ignoredKeys: [], instructionsSha256: "8a4481ad4c62981b9335ccafabd600f2d72114c3e852b794c34dee2f8cbe1546" },
  "leading hyphen name": { skipped: "name must be 1-64 of a-z, 0-9, '_' or '-'" },
  "upper-case name": { skipped: "name must be 1-64 of a-z, 0-9, '_' or '-'" },
  "65-character name": { skipped: "name must be 1-64 of a-z, 0-9, '_' or '-'" },
  "64-character name": { loaded: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", description: "Longest name.", ignoredKeys: [], instructionsSha256: "e591128f7cdc24d443efd16ba33a98cec0b52d61e0d8feb785093a1fe7bb69f4" },
  "folded description": { loaded: "folded", description: "first second third", ignoredKeys: [], instructionsSha256: "968f6ba9e201395e1225795f143c5d8f8cd014222cfcb90155d324461437376e" },
  "500-character description": { loaded: "d500", description: "dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd", ignoredKeys: [], instructionsSha256: "547dc7c66aea9543d07cc5507d333550c3df8a427f8d1ea63ff88b991e52fa87" },
  "501-character description": { skipped: "description must be 1-500 characters" },
  "empty body": { skipped: "instructions are empty" },
  "16000-character body": { loaded: "b16000", description: "Max body.", ignoredKeys: [], instructionsSha256: "409969683d5915c7332cd5055b01a545594fbab0721d60d218ed34209c7930a4" },
  "16001-character body": { skipped: "instructions exceed 16000 characters" },
  "empty front matter": { skipped: "SKILL.md must start with a --- front matter block" },
  "every permission key": { loaded: "perms", description: "Permission keys.", ignoredKeys: ["allowed-tools","allowed_tools","approval","approvals","network","permissions","shell","tools"], instructionsSha256: "85a4f004b219d94f1e71325ca548663a87eb56164ec76f27117632150ac1ff56" },
  "prototype-named keys": { loaded: "proto", description: "Prototype keys.", ignoredKeys: [], instructionsSha256: "95865462844f9b9e232040e80014e5512d3648dc9fa1185443b5f57a39a58a58" },
  "no closing fence": { skipped: "SKILL.md must start with a --- front matter block" },
  "duplicate key": { loaded: "second", description: "Duplicate.", ignoredKeys: [], instructionsSha256: "055f88b742e091d8e27662ac3e7d7ec5e440e0705d864f11111befab84be872c" },
};

const sha256 = (text: string): string => createHash("sha256").update(text).digest("hex");

async function discoverOne(text: string) {
  const root = freshChatRoot("dx1-parity-");
  disposers.push(() => root.dispose());
  const dir = path.join(root.env["OMEGA_HOME"]!, "skills", "s");
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, "SKILL.md"), text);
  const env: NodeJS.ProcessEnv = { ...root.env };
  return discoverSkillFiles({ workspaceRoot: root.project, env, projectAllowed: true });
}

describe("skill-files mirror: harness parity table", () => {
  it("the table covers every fixture", () => {
    expect(Object.keys(HARNESS).sort()).toEqual(Object.keys(FIXTURES).sort());
  });

  for (const [label, text] of Object.entries(FIXTURES)) {
    it(`${label}: same outcome as agent-harness loadSkills`, async () => {
      const expected = HARNESS[label]!;
      const found = await discoverOne(text);
      if ("loaded" in expected) {
        expect(found.skipped).toEqual([]);
        expect(found.entries.map((entry) => [entry.name, entry.description, entry.ignoredKeys])).toEqual([[expected.loaded, expected.description, expected.ignoredKeys]]);
        expect(sha256(found.entries[0]!.instructions)).toBe(expected.instructionsSha256);
      } else {
        expect(found.entries).toEqual([]);
        expect(found.skipped.map((skip) => skip.reason)).toEqual([expected.skipped]);
      }
    });
  }
});

describe("skill-files mirror: parse and limits", () => {
  it("keeps a list value raw under its key, and the fields have no prototype", () => {
    const parsed = parseSkillFileMirror(FIXTURES["harness list value"]!);
    expect(Object.getPrototypeOf(parsed.fields)).toBeNull();
    expect({ ...parsed.fields }).toEqual({ name: "x", "allowed-tools": "\n  - Bash\n  - file_write", description: "d" });
    expect(parsed.body).toBe("body");
  });

  it("states the harness bounds, permission keys and guidance line", () => {
    expect(SKILL_FILE_LIMITS).toEqual({ maxSkills: 32, maxEntriesPerDirectory: 256, maxFileBytes: 32_000, maxInstructionChars: 16_000, maxTotalChars: 64_000 });
    expect([...SKILL_FILE_PERMISSION_KEYS].sort()).toEqual(["allowed-tools", "allowed_tools", "approval", "approvals", "network", "permissions", "shell", "tools"]);
    expect(SKILL_FILE_GUIDANCE_LINE).toBe("This skill is guidance only. It grants no tool, approval or permission.");
    expect(SKILL_FILE_ROOTS.map((root) => root.folder)).toEqual([
      "$OMEGA_HOME/skills",
      "$CLAUDE_CONFIG_DIR/skills",
      "<project>/.omega/skills",
      "<project>/.claude/skills",
      "<project>/.agents/skills",
    ]);
  });

  it("reads homes only from the env it is given: with no HOME, OMEGA_HOME or CLAUDE_CONFIG_DIR only project roots are read", async () => {
    const root = freshChatRoot("dx1-env-");
    disposers.push(() => root.dispose());
    mkdirSync(path.join(root.env["HOME"]!, ".claude", "skills", "home-skill"), { recursive: true });
    writeFileSync(path.join(root.env["HOME"]!, ".claude", "skills", "home-skill", "SKILL.md"), md("home-skill", "Home.", "HOME BODY"));
    mkdirSync(path.join(root.project, ".claude", "skills", "project-skill"), { recursive: true });
    writeFileSync(path.join(root.project, ".claude", "skills", "project-skill", "SKILL.md"), md("project-skill", "Project.", "PROJECT BODY"));
    const found = await discoverSkillFiles({ workspaceRoot: root.project, env: {}, projectAllowed: true });
    expect(found.entries.map((entry) => [entry.name, entry.scope])).toEqual([["project-skill", "project"]]);
    const withheld = await discoverSkillFiles({ workspaceRoot: root.project, env: {}, projectAllowed: false });
    expect(withheld).toEqual({ entries: [], skipped: [] });
  });

  it("does not throw when the workspace does not exist", async () => {
    await expect(discoverSkillFiles({ workspaceRoot: "/nonexistent/omega-dx1-workspace", env: {}, projectAllowed: true })).resolves.toEqual({ entries: [], skipped: [] });
  });
});
