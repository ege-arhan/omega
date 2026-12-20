import { constants } from "node:fs";
import { lstat, open, readdir, realpath, stat } from "node:fs/promises";
import path from "node:path";
import { ownField, regExpTest } from "../own-fields.js";

/**
 * SKILL.md skill folders (the Agent Skills layout: `<root>/<name>/SKILL.md`) for `omega chat` and `omega run`.
 * One concern: find and parse them. `learned-skills-loader.ts` puts what loads into the `load_skill` index.
 *
 * The parse and the reads mirror `parseSkillFile`, `readSkillBytes` and `loadSkills` in
 * `packages/agent-harness/src/agents/skills.ts`, which that package's entry does not export: the same front-matter
 * rules, the same link-free, size-capped reads, the same name, description and body checks, the same caps and the same
 * guidance-only prefix. Where the harness throws on a cap, this module does not: a capped folder or skill is listed as
 * skipped with the cap as its reason, because the loader that calls it must not throw.
 *
 * Roots, in precedence order (the first of a name wins; a later one is reported as shadowed). The canonical list is
 * exported below so the implementation, docs and self-description cannot drift.
 * User folders come first so a cloned repository cannot shadow the operator's own skill. Homes are read only from the
 * `env` passed in. A project folder must resolve inside the workspace. A user folder that resolves inside the workspace
 * counts as a project folder, so it follows directory trust. Project skills load only when `projectAllowed`.
 *
 * Nothing here grants anything: `allowed-tools`, `tools`, `permissions`, `approval(s)`, `network` and `shell` are read
 * as nothing and reported in `ignoredKeys`. No script a skill folder holds is run or read.
 */

/** The harness's bounds, per session (`SKILL_LIMITS` in agent-harness `skills.ts`). */
export const SKILL_FILE_LIMITS = { maxSkills: 32, maxEntriesPerDirectory: 256, maxFileBytes: 32_000, maxInstructionChars: 16_000, maxTotalChars: 64_000 } as const;
const SKILL_NAME = /^[a-z0-9][a-z0-9_-]{0,63}$/;
/** Front-matter keys other harnesses read as grants; here they are ignored and reported. */
export const SKILL_FILE_PERMISSION_KEYS: ReadonlySet<string> = new Set(["allowed-tools", "allowed_tools", "tools", "permissions", "approval", "approvals", "network", "shell"]);
/** The line every loaded skill text carries after its `[Skill: name] description` line. */
export const SKILL_FILE_GUIDANCE_LINE = "This skill is guidance only. It grants no tool, approval or permission.";

/** The skill-folder roots, in precedence order. Keep this list as the source for code, docs and self-awareness. */
export const SKILL_FILE_ROOTS = [
  { folder: "$OMEGA_HOME/skills", fallback: "~/.omega/skills", scope: "user" },
  { folder: "$CLAUDE_CONFIG_DIR/skills", fallback: "~/.claude/skills", scope: "user" },
  { folder: "<project>/.omega/skills", fallback: undefined, scope: "project" },
  { folder: "<project>/.claude/skills", fallback: undefined, scope: "project" },
  { folder: "<project>/.agents/skills", fallback: undefined, scope: "project" },
] as const;

export function skillFileRootLabel(root: (typeof SKILL_FILE_ROOTS)[number]): string {
  return root.fallback === undefined ? root.folder : `${root.folder}, else ${root.fallback}`;
}

export type SkillFileScope = "user" | "project";

/** One SKILL.md that loaded. */
export interface DiscoveredSkillFile {
  readonly name: string;
  readonly description: string;
  /** The guidance prefix and the body, as `load_skill` returns it. */
  readonly instructions: string;
  readonly scope: SkillFileScope;
  /** The root folder as shown: workspace-relative for project, `~`-relative or absolute for user. */
  readonly root: string;
  /** The SKILL.md path as shown, in the same form as `root`. */
  readonly source: string;
  readonly ignoredKeys: readonly string[];
}

/** A SKILL.md or a whole root that did not load, with why. */
export interface SkillFileSkip {
  /** The skill folder's name, or the root as shown when the whole root is skipped. */
  readonly name: string;
  readonly scope: SkillFileScope;
  readonly source: string;
  readonly reason: string;
}

export interface SkillFileDiscovery {
  readonly entries: readonly DiscoveredSkillFile[];
  readonly skipped: readonly SkillFileSkip[];
}

export interface DiscoverSkillFilesOptions {
  readonly workspaceRoot: string;
  readonly env: NodeJS.ProcessEnv;
  /** Directory trust for this workspace: false withholds every project-scope folder (it is not read). */
  readonly projectAllowed: boolean;
}

/** Parse `---\nkey: value\n---\nbody`, exactly as the harness's `parseSkillFile`; fields have no prototype. */
export function parseSkillFileMirror(text: string): { readonly fields: Readonly<Record<string, string>>; readonly body: string } {
  const normalized = text.replace(/^﻿/, "").replace(/\r\n/g, "\n");
  const match = /^---\n([\s\S]*?)\n---\n?([\s\S]*)$/.exec(normalized);
  if (!match) throw new Error("SKILL.md must start with a --- front matter block");
  const fields = Object.create(null) as Record<string, string>;
  for (const line of match[1]!.split("\n")) {
    if (!line.trim() || line.trimStart().startsWith("#")) continue;
    const pair = /^([A-Za-z][A-Za-z0-9_-]{0,63}):\s*(.*)$/.exec(line);
    // A continuation or list line belongs to the key above it; keep the raw text so the key is still reported.
    if (!pair) {
      const last = Object.keys(fields).at(-1);
      if (last === undefined) throw new Error(`unreadable front matter line: ${line.slice(0, 80)}`);
      fields[last] += `\n${line}`;
      continue;
    }
    fields[pair[1]!.toLowerCase()] = pair[2]!.replace(/^(["'])(.*)\1$/, "$2").trim();
  }
  return { fields, body: match[2]!.trim() };
}

/** Read one regular, link-free file without following a link swapped in after the check (the harness's flags). */
export async function readSkillFileBytes(file: string): Promise<string> {
  const info = await lstat(file);
  if (!info.isFile() || info.isSymbolicLink() || info.nlink > 1) throw new Error("not a regular, singly-linked file");
  if (info.size > SKILL_FILE_LIMITS.maxFileBytes) throw new Error(`larger than ${SKILL_FILE_LIMITS.maxFileBytes} bytes`);
  const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const opened = await handle.stat();
    if (opened.ino !== info.ino || opened.dev !== info.dev) throw new Error("changed while it was read");
    const buffer = Buffer.alloc(SKILL_FILE_LIMITS.maxFileBytes + 1);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    if (bytesRead > SKILL_FILE_LIMITS.maxFileBytes) throw new Error(`larger than ${SKILL_FILE_LIMITS.maxFileBytes} bytes`);
    try {
      return new TextDecoder("utf-8", { fatal: true }).decode(buffer.subarray(0, bytesRead));
    } catch {
      throw new Error("not valid UTF-8 text");
    }
  } finally {
    await handle.close();
  }
}

/** Validate one parsed SKILL.md in the harness's order; returns the error text, or the accepted fields. */
export function checkSkillFile(parsed: { readonly fields: Readonly<Record<string, string>>; readonly body: string }):
  | { readonly ok: true; readonly name: string; readonly description: string; readonly body: string; readonly ignoredKeys: readonly string[] }
  | { readonly ok: false; readonly reason: string } {
  const field = (key: string): string | undefined => {
    const value = ownField(parsed.fields, key);
    return typeof value === "string" ? value : undefined;
  };
  const name = field("name") ?? "";
  if (!regExpTest(SKILL_NAME, name)) return { ok: false, reason: "name must be 1-64 of a-z, 0-9, '_' or '-'" };
  const description = (field("description") ?? "").replace(/\s+/g, " ").trim();
  if (!description || description.length > 500) return { ok: false, reason: "description must be 1-500 characters" };
  if (!parsed.body) return { ok: false, reason: "instructions are empty" };
  if (parsed.body.length > SKILL_FILE_LIMITS.maxInstructionChars) return { ok: false, reason: `instructions exceed ${SKILL_FILE_LIMITS.maxInstructionChars} characters` };
  const ignoredKeys = Object.keys(parsed.fields).filter((key) => SKILL_FILE_PERMISSION_KEYS.has(key)).sort();
  return { ok: true, name, description, body: parsed.body, ignoredKeys };
}

/** The text `load_skill` returns for a skill file: the harness's guidance prefix, then the body. */
export function skillFileInstructions(name: string, description: string, body: string): string {
  return `[Skill: ${name}] ${description}\n${SKILL_FILE_GUIDANCE_LINE}\n${body}`;
}

interface RootCandidate {
  readonly scope: SkillFileScope;
  readonly dir: string;
}

function inside(parent: string, child: string): boolean {
  const rel = path.relative(parent, child);
  // `..config` is a child; only a `..` path component leaves the parent.
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
}

function absoluteHome(env: NodeJS.ProcessEnv): string | undefined {
  const home = env["HOME"]?.trim();
  return home && path.isAbsolute(home) ? home : undefined;
}

/** The roots from `env` alone (not `os.homedir()`), and a skip for a relative CLAUDE_CONFIG_DIR. */
function rootCandidates(workspaceRoot: string, env: NodeJS.ProcessEnv): { readonly roots: readonly RootCandidate[]; readonly skipped: readonly SkillFileSkip[] } {
  const roots: RootCandidate[] = [];
  const skipped: SkillFileSkip[] = [];
  const home = absoluteHome(env);
  const skillFolder = SKILL_FILE_ROOTS[0].folder.split("/").at(-1)!;
  const omegaHome = env["OMEGA_HOME"]?.trim();
  const isolatedOmegaHome = Boolean(omegaHome)
    && (home === undefined || path.resolve(omegaHome!) !== path.resolve(home, ".omega"));
  if (omegaHome) roots.push({ scope: SKILL_FILE_ROOTS[0].scope, dir: path.join(path.resolve(omegaHome), skillFolder) });
  else if (home !== undefined) roots.push({ scope: SKILL_FILE_ROOTS[0].scope, dir: path.join(home, ".omega", skillFolder) });
  const claudeConfig = env["CLAUDE_CONFIG_DIR"]?.trim();
  if (claudeConfig) {
    if (path.isAbsolute(claudeConfig)) roots.push({ scope: SKILL_FILE_ROOTS[1].scope, dir: path.join(claudeConfig, skillFolder) });
    else skipped.push({ name: "CLAUDE_CONFIG_DIR", scope: "user", source: `CLAUDE_CONFIG_DIR=${claudeConfig.replace(/[\u0000-\u001f\u007f]+/g, " ").slice(0, 120)}`, reason: "CLAUDE_CONFIG_DIR is not an absolute path, so its skills folder is not read" });
  } else if (home !== undefined && !isolatedOmegaHome) {
    // M10K-008 / SC-015 — when OMEGA_HOME is explicitly pointed at an isolated directory (outside
    // $HOME/.omega), do not leak the host user's ambient ~/.claude/skills into the session unless
    // CLAUDE_CONFIG_DIR was explicitly provided.
    roots.push({ scope: SKILL_FILE_ROOTS[1].scope, dir: path.join(home, ".claude", skillFolder) });
  }
  for (const root of SKILL_FILE_ROOTS.slice(2)) {
    roots.push({ scope: root.scope, dir: path.join(workspaceRoot, root.folder.replace("<project>/", "")) });
  }
  return { roots, skipped };
}

function errorCode(error: unknown): string | undefined {
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  return typeof code === "string" ? code : undefined;
}

/**
 * Find and parse the SKILL.md folders of the configured roots. It does not throw: an unreadable root, entry or file, and every
 * cap, is a skip with its reason. A dot-folder, a plain file in a root and a folder with no SKILL.md are passed over
 * without a line, as the harness does.
 */
export async function discoverSkillFiles(options: DiscoverSkillFilesOptions): Promise<SkillFileDiscovery> {
  const entries: DiscoveredSkillFile[] = [];
  const skipped: SkillFileSkip[] = [];
  try {
    await discoverInto(options, entries, skipped);
  } catch (error) {
    skipped.push({ name: "skill folders", scope: "user", source: "skill folders", reason: `the skill folders could not be read (${errorCode(error) ?? "unexpected error"})` });
  }
  return { entries, skipped };
}

async function discoverInto(options: DiscoverSkillFilesOptions, entries: DiscoveredSkillFile[], skipped: SkillFileSkip[]): Promise<void> {
  const workspace = path.resolve(options.workspaceRoot);
  const workspaceReal = await realpath(workspace).catch(() => workspace);
  const home = absoluteHome(options.env);
  const shown = (scope: SkillFileScope, dir: string): string => {
    if (scope === "project") {
      if (inside(workspace, dir)) return path.relative(workspace, dir) || ".";
      if (inside(workspaceReal, dir)) return path.relative(workspaceReal, dir) || ".";
      return dir;
    }
    return home !== undefined && inside(home, dir) && dir !== home ? `~/${path.relative(home, dir).split(path.sep).join("/")}` : dir;
  };
  const candidates = rootCandidates(workspace, options.env);
  skipped.push(...candidates.skipped);
  const owner = new Map<string, string>();
  const seenRoots = new Set<string>();
  let totalChars = 0;
  let capReason: string | undefined;

  for (const candidate of candidates.roots) {
    // A project folder is not looked at while directory trust withholds the project.
    if (candidate.scope === "project" && !options.projectAllowed) continue;
    const early = shown(candidate.scope, candidate.dir);
    let info;
    try {
      info = await lstat(candidate.dir);
    } catch (error) {
      const code = errorCode(error);
      if (code === "ENOENT" || code === "ENOTDIR") continue;
      skipped.push({ name: early, scope: candidate.scope, source: early, reason: `the folder could not be read (${code ?? "unexpected error"})` });
      continue;
    }
    // The checks that refuse a root come before the same-folder check, so a refused root hides no later one.
    if (info.isSymbolicLink()) { skipped.push({ name: early, scope: candidate.scope, source: early, reason: "the folder is a link; links are not followed" }); continue; }
    if (!info.isDirectory()) { skipped.push({ name: early, scope: candidate.scope, source: early, reason: "not a folder" }); continue; }
    let real: string;
    try {
      real = await realpath(candidate.dir);
    } catch (error) {
      skipped.push({ name: early, scope: candidate.scope, source: early, reason: `the folder could not be read (${errorCode(error) ?? "unexpected error"})` });
      continue;
    }
    // A user folder inside the workspace is the repository's: it follows directory trust like a project folder.
    const scope: SkillFileScope = candidate.scope === "user" && inside(workspaceReal, real) ? "project" : candidate.scope;
    if (scope === "project" && !options.projectAllowed) continue;
    const label = shown(scope, candidate.dir);
    const skipRoot = (reason: string): void => { skipped.push({ name: label, scope, source: label, reason }); };
    if (candidate.scope === "project" && !inside(workspaceReal, real)) { skipRoot("the folder resolves outside this workspace (through a link), so it is not read"); continue; }
    if (seenRoots.has(real)) continue;
    seenRoots.add(real);
    let children;
    try {
      children = (await readdir(real, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name));
    } catch (error) {
      skipRoot(`the folder could not be read (${errorCode(error) ?? "unexpected error"})`);
      continue;
    }
    if (children.length > SKILL_FILE_LIMITS.maxEntriesPerDirectory) { skipRoot(`the folder has more than ${SKILL_FILE_LIMITS.maxEntriesPerDirectory} entries, so none of its skills is read`); continue; }

    for (const child of children) {
      if (child.name.startsWith(".")) continue;
      const folder = path.join(real, child.name);
      const source = `${label}/${child.name}/SKILL.md`;
      const skip = (reason: string): void => { skipped.push({ name: child.name, scope, source, reason }); };
      if (child.isSymbolicLink()) {
        // The harness passes over a linked entry; a linked skill folder is named here so `/skills` says why it is out.
        const target = await stat(folder).catch(() => undefined);
        if (target?.isDirectory() === true) skip("the skill folder is a link; links are not followed");
        continue;
      }
      if (!child.isDirectory()) continue;
      let text: string;
      try {
        text = await readSkillFileBytes(path.join(folder, "SKILL.md"));
      } catch (error) {
        const code = errorCode(error);
        if (code === "ENOENT") continue;
        skip(code !== undefined ? `the file could not be read (${code})` : error instanceof Error ? error.message : String(error));
        continue;
      }
      let parsed: ReturnType<typeof parseSkillFileMirror>;
      try {
        parsed = parseSkillFileMirror(text);
      } catch (error) {
        skip(error instanceof Error ? error.message : String(error));
        continue;
      }
      const checked = checkSkillFile(parsed);
      if (!checked.ok) { skip(checked.reason); continue; }
      const first = owner.get(checked.name);
      if (first !== undefined) { skip(`shadowed by ${first}`); continue; }
      if (capReason === undefined && entries.length >= SKILL_FILE_LIMITS.maxSkills) capReason = `more than ${SKILL_FILE_LIMITS.maxSkills} skills`;
      if (capReason === undefined && totalChars + checked.body.length > SKILL_FILE_LIMITS.maxTotalChars) capReason = `skills exceed ${SKILL_FILE_LIMITS.maxTotalChars} instruction characters in total`;
      if (capReason !== undefined) { skip(capReason); continue; }
      totalChars += checked.body.length;
      owner.set(checked.name, source);
      entries.push({
        name: checked.name,
        description: checked.description,
        instructions: skillFileInstructions(checked.name, checked.description, checked.body),
        scope,
        root: label,
        source,
        ignoredKeys: checked.ignoredKeys
      });
    }
  }
}

/** A project SKILL.md that directory trust withholds: named by its folder and path; the file is not opened. */
export interface WithheldSkillFile {
  readonly name: string;
  readonly scope: "project";
  readonly source: string;
}

/**
 * The project skill folders directory trust withholds, for `/skills`: each `<root>/<folder>/SKILL.md` that is a regular
 * file, named by its folder and shown path. No SKILL.md is opened, so no name or description from one is shown and none
 * reaches the model. A root that is a link, resolves outside the workspace or holds more than the entry cap is passed
 * over, as are dot-folders and linked folders. A user root inside the workspace counts as a project root, as in
 * `discoverSkillFiles`. It does not throw.
 */
export async function listWithheldProjectSkillFiles(options: { readonly workspaceRoot: string; readonly env: NodeJS.ProcessEnv }): Promise<readonly WithheldSkillFile[]> {
  const listed: WithheldSkillFile[] = [];
  try {
    const workspace = path.resolve(options.workspaceRoot);
    const workspaceReal = await realpath(workspace).catch(() => workspace);
    const seen = new Set<string>();
    for (const candidate of rootCandidates(workspace, options.env).roots) {
      const info = await lstat(candidate.dir).catch(() => undefined);
      if (info === undefined || info.isSymbolicLink() || !info.isDirectory()) continue;
      const real = await realpath(candidate.dir).catch(() => undefined);
      // A user root outside the workspace loads in every trust state, so it is not withheld.
      if (real === undefined || !inside(workspaceReal, real) || seen.has(real)) continue;
      seen.add(real);
      const label = inside(workspace, candidate.dir) ? path.relative(workspace, candidate.dir) || "." : path.relative(workspaceReal, real) || ".";
      const children = await readdir(real, { withFileTypes: true }).catch(() => undefined);
      if (children === undefined || children.length > SKILL_FILE_LIMITS.maxEntriesPerDirectory) continue;
      for (const child of children.sort((a, b) => a.name.localeCompare(b.name))) {
        if (child.name.startsWith(".") || child.isSymbolicLink() || !child.isDirectory()) continue;
        const file = await lstat(path.join(real, child.name, "SKILL.md")).catch(() => undefined);
        if (file === undefined || !file.isFile()) continue;
        listed.push({ name: child.name, scope: "project", source: `${label}/${child.name}/SKILL.md` });
      }
    }
  } catch {
    // Listing what is withheld is best effort; the skills stay withheld either way.
  }
  return listed;
}
