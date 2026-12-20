import { existsSync, realpathSync } from "node:fs"; import { ownField } from "../own-fields.js";
import path from "node:path";
import {
  FileLearningArtifactReviewStore,
  FileLearningRunbookStore,
  FileLearningSkillStore,
  ToolRegistry,
  createAgentContract,
  evaluateAgentContractPolicy,
  type AgentContractPolicy,
  type AgentSpec,
  type JsonObject,
  type LearningArtifactReviewRecord,
  type ToolDefinition,
  withBuiltInToolIdentity
} from "@omega/core";
import { DEFAULT_LEARNING_REVIEW_STORE, DEFAULT_LEARNING_RUNBOOK_STORE, DEFAULT_LEARNING_SKILL_STORE } from "../skill-inventory.js";
import { directoryTrustAllowsRelaxations } from "./directory-trust.js";
import { SKILLS_STORE_RELATIVE_PATH, loadSkillPacks } from "./skills-registry.js";
import { discoverSkillFiles, listWithheldProjectSkillFiles, type SkillFileScope } from "./skill-files.js"; import { LOAD_SKILL_TRUST_HINT } from "./load-skill-trust-refusal.js";

/**
 * SW-TOOLS-11: what a later `omega chat` (line mode and the full-screen terminal) and `omega run` load from the
 * learning stores an earlier process wrote. One concern: read the stores, keep only admitted entries, and expose
 * them with progressive disclosure: a prompt index (name and one-line description) and a `load_skill` tool that
 * returns one entry's text when the model asks for it.
 *
 * Loaded, from the workspace's `.omega/`:
 * - learned skills (`learning-skills.json`) and applied runbooks (`learning-runbooks.json`) whose source review in
 *   `learning-reviews.json` is `applied` with this record's id (`omega learning review-apply`); a record whose
 *   review is pending, approved but not applied, rejected or missing is listed as not loaded, with the reason;
 * - signed skills installed with `/skills add` (`skills.json`) that are active and whose signature verifies
 *   on this machine. A signed or unsigned omega skill artifact dropped into `.omega/skills/` is not loaded (lead
 *   ruling 330 (4)): only an explicit `/skills add` installs one.
 * Loaded too, as guidance only (`skill-files.ts`): SKILL.md skill folders (`<root>/<name>/SKILL.md`) from the user's
 * `<omega home>/skills` and `${CLAUDE_CONFIG_DIR ?? ~/.claude}/skills`, then the project's `.omega/skills`,
 * `.claude/skills` and `.agents/skills`. The asymmetry with ruling 330 (4) is deliberate (lead decision for SKILL.md folders): a SKILL.md
 * carries no permission manifest and gets none. Its text is prefixed "This skill is guidance only. It grants no tool,
 * approval or permission.", its `allowed-tools`, `tools` or `permissions` keys are ignored and reported, and it adds
 * nothing beyond the one `load_skill` tool. A signed artifact asks for permissions, so it still needs `/skills add`.
 * In a directory the operator ran reduced, or whose trust log does not verify, nothing from the project loads, as with
 * AGENTS.md: no store and no project skill folder. The user's own skill folders still load then (`projectWithheld`
 * says what was held back). The index, `load_skill` (names and text) and `/skills` read directory trust at each use.
 * `--no-learned-skills` (omega chat, omega run), a tool policy that refuses `load_skill` (benchmark isolation) and
 * `omega run --durable` load nothing in either scope.
 *
 * Lead ruling 330 (5): `load_skill` is one of Omega's own tools (the built-in identity, `local` provenance), read-only
 * and low-risk: it reads text into the context, so it never asks and plan mode lets it run. The text grants nothing:
 * it adds no tool, applies no `allowedTools` lease and changes no approval, mode or tool list, so whatever a loaded
 * skill tells the agent to do goes through the normal permissions. A forged tool keeps its own (no) provenance.
 */

export const LOAD_SKILL_TOOL_NAME = "load_skill";
/** The longest entry text `load_skill` returns; a longer one is cut and says so. */
export const LEARNED_SKILL_BODY_MAX_CHARS = 16_000;
const DESCRIPTION_MAX_CHARS = 160;

export type LearnedSkillKind = "learned skill" | "runbook" | "signed skill" | "skill file";
const SKILL_FILE_KIND: LearnedSkillKind = "skill file";
/** Benchmark hard isolation (`chat/tool-runtime.ts`): with no `admitTool`, its allowed-tools list decides `load_skill`. */
const BENCHMARK_HARD_ISOLATION_ENV = "OMEGA_TUI_SIM_HARD_ISOLATION";
const TRUST_WITHHELD = "this directory runs reduced (or its trust log does not verify), so no stored skill or runbook is loaded";
const PROJECT_WITHHELD = "this directory runs reduced (or its trust log does not verify), so no stored skill, runbook or project skill file is loaded";
const SKILL_FILE_TRUST_WITHHELD = "this directory runs reduced (or its trust log does not verify), so its project skill folders are kept out of the index and load_skill";
const SKILL_FILE_MOVED_WITHHELD = "the workspace path resolves to another directory since it loaded, so its project skill folders are kept out of the index and load_skill";

/** One entry the session loaded: in the index, and returned by `load_skill`. */
export interface LearnedSkillEntry {
  readonly name: string;
  readonly kind: LearnedSkillKind;
  readonly description: string;
  readonly body: string;
  /** The store file and record, relative to the workspace. */
  readonly source: string;
  /** Why it was admitted: the applied review, the verified signature, or the skill folder it was read from. */
  readonly admission: string;
  /** A skill file's scope: a user folder, or a project folder that directory trust allows. */
  readonly scope?: SkillFileScope;
  /** A skill file's root folder, as shown. */
  readonly root?: string;
  /** A skill file's front-matter keys that other harnesses read as grants; here they grant nothing. */
  readonly ignoredKeys?: readonly string[];
}

/** An entry a store holds that was not loaded, with the reason. */
export interface LearnedSkillSkip {
  readonly name: string;
  readonly kind: LearnedSkillKind;
  readonly source: string;
  readonly reason: string;
  /** A skill file's scope. */
  readonly scope?: SkillFileScope;
}

export interface LearnedSkillSet {
  readonly entries: readonly LearnedSkillEntry[];
  readonly skipped: readonly LearnedSkillSkip[];
  /** Set when the directory gate, `--no-learned-skills` or the session's tool policy withheld every entry. */
  readonly withheld?: string | undefined;
  /** Set when directory trust withholds the project's stores and skill folders (read at each use) while a user skill folder loads. */
  readonly projectWithheld?: string | undefined;
  /** The project skill files directory trust withholds, read at each use: listed in `/skills` by folder or name and path, without a description. */
  readonly withheldFiles?: readonly LearnedSkillSkip[] | undefined;
  /** Whether the workspace has a learning-skill, runbook or signed-skill store file (a withheld set is named only then). */
  readonly stored: boolean;
  /** `[load_skill]` when there is an entry, else empty. */
  readonly tools: readonly ToolDefinition[];
  /** Appends the index to an agent's instructions; returns them unchanged when nothing loaded. */
  composeInstructions(instructions: string): string;
}

export interface LoadLearnedSkillsOptions {
  readonly workspaceRoot: string;
  readonly env?: NodeJS.ProcessEnv;
  /** Receives one line naming what loaded and what did not, when a store holds anything. */
  readonly note?: (text: string) => void;
  /**
   * The session's tool policy (benchmark isolation): when it refuses `load_skill`, nothing loads. With none given and
   * benchmark hard isolation on, the isolation's allowed-tools list decides.
   */
  readonly admitTool?: (tool: ToolDefinition) => boolean;
  /** `--no-learned-skills`: read no store and load nothing. */
  readonly off?: boolean;
}

/** Read the learning stores, the signed-skill store and the SKILL.md skill folders of `workspaceRoot` and the user; does not throw. */
export async function loadLearnedSkillSet(options: LoadLearnedSkillsOptions): Promise<LearnedSkillSet> {
  const env = options.env ?? process.env;
  const root = options.workspaceRoot;
  const entries: LearnedSkillEntry[] = [];
  const skipped: LearnedSkillSkip[] = [];
  const stored = [DEFAULT_LEARNING_SKILL_STORE, DEFAULT_LEARNING_RUNBOOK_STORE, SKILLS_STORE_RELATIVE_PATH].some((file) => existsSync(path.join(root, file)));
  const projectAllowed = options.off === true ? false : directoryTrustAllowsRelaxations({ workspaceRoot: root, env });
  // SKILL.md folders: the user folders, and the project folders only when directory trust allows (skill-files.ts).
  const files = options.off === true ? { entries: [], skipped: [] } : await discoverSkillFiles({ workspaceRoot: root, env, projectAllowed }); const withheldFiles = options.off === true || projectAllowed ? [] : (await listWithheldProjectSkillFiles({ workspaceRoot: root, env })).map((file): LearnedSkillSkip => ({ name: flatText(file.name, 300), kind: SKILL_FILE_KIND, source: flatText(file.source, 400), reason: SKILL_FILE_TRUST_WITHHELD, scope: "project" }));
  const anyFile = files.entries.length > 0 || files.skipped.length > 0;
  const withheld = options.off === true
    ? "--no-learned-skills is set, so no stored skill or runbook is loaded"
    : projectAllowed || anyFile ? undefined : TRUST_WITHHELD;
  if (withheld !== undefined) {
    // `load_skill` carries the trust line for the withheld project skill files only where the session's tool policy admits it.
    const offerWithheld = withheldFiles.length > 0 && await toolPolicyAdmits(createLoadSkillTool([]), options, env);
    const set = learnedSkillSet([], [], stored, withheld, { withheldFiles, offerWithheld, trust: { projectAllowed: () => options.off !== true && directoryTrustAllowsRelaxations({ workspaceRoot: root, env }) } });
    if (stored) options.note?.(`Stored skills: none loaded. ${withheld}.\n`); // LOW-R1: no line where there is no store
    return set;
  }
  const projectWithheld = projectAllowed ? undefined : PROJECT_WITHHELD;
  const rel = (file: string): string => path.relative(root, file) || file;
  const unreadable = (file: string, kind: LearnedSkillKind) => (): void => { skipped.push({ name: rel(file), kind, source: rel(file), reason: "the store file could not be read (it does not parse), so none of its records is loaded" }); };
  if (projectAllowed) {
    const reviewFile = path.join(root, DEFAULT_LEARNING_REVIEW_STORE);
    const reviews = new Map((await readList(() => new FileLearningArtifactReviewStore(reviewFile).list(), unreadable(reviewFile, "learned skill"))).map((record): [string, LearningArtifactReviewRecord] => [record.id, record]));
    const admit = (record: { readonly id: string; readonly sourceReviewId: string }): { ok: true; admission: string } | { ok: false; reason: string } => {
      const review = reviews.get(record.sourceReviewId);
      if (review === undefined) return { ok: false, reason: `its review ${record.sourceReviewId} is not in ${DEFAULT_LEARNING_REVIEW_STORE}` };
      if (review.status !== "applied") return { ok: false, reason: `its review ${review.id} is ${review.status}, not applied` };
      if (review.metadata?.["appliedRecordId"] !== record.id) return { ok: false, reason: `its review ${review.id} applied another record` };
      const by = typeof review.reviewerId === "string" ? ` by ${review.reviewerId}` : "";
      return { ok: true, admission: `applied (review ${review.id}${by})` };
    };

    const skillFile = path.join(root, DEFAULT_LEARNING_SKILL_STORE);
    for (const record of await readList(() => new FileLearningSkillStore(skillFile).list({}), unreadable(skillFile, "learned skill"))) {
      const source = `${rel(skillFile)} (${record.id})`;
      const verdict = admit(record);
      const name = oneLine(record.manifest.name, 80);
      if (!verdict.ok) { skipped.push({ name, kind: "learned skill", source, reason: verdict.reason }); continue; }
      const body = record.manifest.instructions ?? record.manifest.description;
      entries.push({ name, kind: "learned skill", description: oneLine(record.manifest.description, DESCRIPTION_MAX_CHARS), body, source, admission: verdict.admission });
    }
    const runbookFile = path.join(root, DEFAULT_LEARNING_RUNBOOK_STORE);
    for (const record of await readList(() => new FileLearningRunbookStore(runbookFile).list({}), unreadable(runbookFile, "runbook"))) {
      const source = `${rel(runbookFile)} (${record.id})`;
      const verdict = admit(record);
      const name = `runbook.${slug(record.heading)}`;
      if (!verdict.ok) { skipped.push({ name, kind: "runbook", source, reason: verdict.reason }); continue; }
      entries.push({ name, kind: "runbook", description: oneLine(record.heading, DESCRIPTION_MAX_CHARS), body: `${record.heading}\n\n${record.body}`, source, admission: verdict.admission });
    }
    const packs = loadSkillPacks(root, env);
    for (const pack of packs.packs) {
      const skill = pack.record.artifact.skill;
      const name = oneLine(String(skill?.name ?? ""), 80);
      const source = `.omega/skills.json (pack ${pack.record.id})`;
      if (!pack.live) {
        skipped.push({ name, kind: "signed skill", source, reason: pack.record.active ? `its signature does not verify here: ${pack.verification.blockedReason ?? "unverified"}` : "it is deactivated" });
        continue;
      }
      entries.push({ name, kind: "signed skill", description: oneLine(skill.description, DESCRIPTION_MAX_CHARS), body: skill.instructions ?? skill.description, source, admission: `signature verified (key ${ownField(pack.record.artifact, "provenance")?.keyFingerprint ?? "?"})` });
    }
  }
  // Folder text reaches the prompt and the rows on one line: C0, C1 and line-separator characters are folded away.
  for (const file of files.entries) {
    entries.push({
      name: file.name,
      kind: SKILL_FILE_KIND,
      description: flatText(file.description, DESCRIPTION_MAX_CHARS),
      body: file.instructions,
      source: flatText(file.source, 400),
      admission: file.scope === "user" ? "skill file (user)" : "skill file (project; directory trust allows)",
      scope: file.scope,
      root: flatText(file.root, 300),
      ignoredKeys: file.ignoredKeys
    });
  }
  for (const skip of files.skipped) skipped.push({ name: flatText(skip.name, 300), kind: SKILL_FILE_KIND, source: flatText(skip.source, 400), reason: flatText(skip.reason, 600), scope: skip.scope });

  const unique: LearnedSkillEntry[] = [];
  for (const entry of entries) {
    const scope = scopeOf(entry);
    const scoped = scope !== undefined ? { scope } : {};
    if (entry.name.length === 0 || entry.name === LOAD_SKILL_TOOL_NAME) { skipped.push({ name: entry.name, kind: entry.kind, source: entry.source, reason: "it has no usable name", ...scoped }); continue; }
    const holder = unique.find((other) => other.name === entry.name);
    if (holder !== undefined) { skipped.push({ name: entry.name, kind: entry.kind, source: entry.source, reason: `the name is already loaded from ${holder.source}`, ...scoped }); continue; }
    unique.push(entry);
  }
  // Read fresh at each use: a reduced decision made mid-session (the trust card, `/trust`) takes every project entry out of the index, load_skill and /skills.
  // The workspace as it resolved at load: a project skill file is refused once the path resolves to another directory.
  const loadedAt = resolvedPath(root);
  const trust: LoadSkillToolOptions = {
    projectAllowed: () => directoryTrustAllowsRelaxations({ workspaceRoot: root, env }),
    sameWorkspace: () => resolvedPath(root) === loadedAt
  };
  const loadSkill = unique.length > 0 ? createLoadSkillTool(unique, trust) : undefined;
  const refused = loadSkill !== undefined && !(await toolPolicyAdmits(loadSkill, options, env));
  if (refused) {
    return learnedSkillSet([], [], stored, `this session's tool policy does not allow ${LOAD_SKILL_TOOL_NAME}`);
  }
  const offerWithheld = withheldFiles.length > 0 && (loadSkill !== undefined || await toolPolicyAdmits(createLoadSkillTool([], trust), options, env));
  const set = learnedSkillSet(unique, skipped, stored, undefined, { projectWithheld, trust, withheldFiles, offerWithheld });
  if (unique.length > 0 || skipped.length > 0 || projectWithheld !== undefined) options.note?.(`${learnedSkillsNote(set)}\n`);
  return set;
}

/** Whether the session's tool policy lets `tool` load. Benchmark hard isolation is its own gate: a caller's admitTool adds to it and does not replace it. */
async function toolPolicyAdmits(tool: ToolDefinition, options: LoadLearnedSkillsOptions, env: NodeJS.ProcessEnv): Promise<boolean> {
  if (options.admitTool !== undefined && !options.admitTool(tool)) return false;
  const isolation = env[BENCHMARK_HARD_ISOLATION_ENV] === "1" ? await benchmarkIsolationAdmit(env) : undefined;
  return isolation === undefined || isolation(tool);
}

/**
 * The benchmark isolation policy a session with no `admitTool` of its own applies (line mode and `omega run` pass
 * none): `load_skill` loads only when the run's allowed-tools list names it. A list that does not parse refuses.
 */
async function benchmarkIsolationAdmit(env: NodeJS.ProcessEnv): Promise<(tool: ToolDefinition) => boolean> {
  const { filterBenchmarkIsolationTools } = await import("./tool-runtime.js");
  return (tool) => {
    try {
      return filterBenchmarkIsolationTools([tool], env).length > 0;
    } catch {
      return false;
    }
  };
}

/** The set with nothing in it: what a benchmark assembly or a strict tool cap uses. */
export function emptyLearnedSkillSet(): LearnedSkillSet {
  return learnedSkillSet([], [], false);
}

/**
 * A chat session's learned skills, read again when directory trust changes in the session (the start trust card,
 * `/trust`, or a decision another process records). A folder with no decision keeps its project skill folders and
 * stores out at load; trusting it mid-session reads them, so their names reach the index and `load_skill` takes them
 * before the next model turn, with no restart and the transcript kept.
 */
export interface LiveLearnedSkillSet extends LearnedSkillSet {
  /** What the session registers at start: `[load_skill]` when it is offered, or when trusting the folder could offer it. */
  readonly registeredTools: readonly ToolDefinition[];
  /** Whether directory trust allowed this directory's relaxations at the last read. */
  readonly projectAllowedAtLoad: boolean;
  /** Read the stores and skill folders again with this moment's directory trust. `load_skill` keeps its identity. */
  reload(): Promise<void>;
  /**
   * Whether directory trust allows this directory's relaxations where it did not at the last read (so a reload is due).
   * The other direction needs no reload: the set hides project entries while directory trust withholds them.
   */
  trustChanged(): boolean;
}

/** A set that does not reload (a strict tool cap, a benchmark assembly): its tools are the ones registered. */
export function fixedLiveLearnedSkillSet(set: LearnedSkillSet): LiveLearnedSkillSet {
  return Object.assign(Object.create(set) as LearnedSkillSet, {
    registeredTools: set.tools,
    projectAllowedAtLoad: false,
    reload: async (): Promise<void> => {},
    trustChanged: (): boolean => false
  });
}

/** The `load_skill` a set built, reached through the set (a hidden tool is not in `tools`). */
const setLoadSkillTools = new WeakMap<LearnedSkillSet, ToolDefinition>();

/** {@link loadLearnedSkillSet}, as a set that reloads in place. */
export async function loadLiveLearnedSkillSet(options: LoadLearnedSkillsOptions): Promise<LiveLearnedSkillSet> {
  const env = options.env ?? process.env;
  const trustNow = (): boolean => options.off !== true && directoryTrustAllowsRelaxations({ workspaceRoot: options.workspaceRoot, env });
  // Trust is read before the load, so a decision that lands while it runs (the start trust card) counts as a change.
  let allowedAtLoad = trustNow();
  let current = await loadLearnedSkillSet(options);
  const template = createLoadSkillTool([]);
  const inner = (): ToolDefinition | undefined => setLoadSkillTools.get(current);
  const inputSchema = { type: "object" } as JsonObject;
  Object.defineProperty(inputSchema, "properties", {
    enumerable: true,
    configurable: true,
    get: (): unknown => ownField(inner()?.inputSchema ?? template.inputSchema, "properties")
  });
  Object.assign(inputSchema, { required: ["name"], additionalProperties: false });
  const stable: ToolDefinition = {
    name: LOAD_SKILL_TOOL_NAME,
    description: template.description,
    inputSchema,
    ...(template.annotations !== undefined ? { annotations: template.annotations } : {}),
    describeInputError: (input, schemaError) => inner()?.describeInputError?.(input, schemaError),
    execute: (input, context) => {
      const tool = inner();
      if (tool === undefined) throw new Error("No skill is loaded in this session.");
      return tool.execute(input, context);
    }
  };
  Object.defineProperty(stable, "description", { enumerable: true, configurable: true, get: (): string => (inner() ?? template).description });
  // Registered at start when offered, or when the folder withholds its project skills or stores (trusting it may offer them).
  const withheldAtLoad = !allowedAtLoad && options.off !== true && (current.stored || current.withheldFiles !== undefined && current.withheldFiles.length > 0);
  const registered = current.tools.length > 0 || (withheldAtLoad && await toolPolicyAdmits(template, options, env));
  return {
    get entries() { return current.entries; },
    get skipped() { return current.skipped; },
    get stored() { return current.stored; },
    get withheld() { return current.withheld; },
    get projectWithheld() { return current.projectWithheld; },
    get withheldFiles() { return current.withheldFiles; },
    get tools() { return registered && current.tools.length > 0 ? [stable] : []; },
    registeredTools: registered ? [stable] : [],
    get projectAllowedAtLoad() { return allowedAtLoad; },
    composeInstructions: (instructions) => current.composeInstructions(instructions),
    trustChanged: () => !allowedAtLoad && trustNow(),
    reload: async () => {
      const allowed = trustNow();
      const { note: _note, ...quiet } = options;
      current = await loadLearnedSkillSet(quiet);
      allowedAtLoad = allowed;
    }
  };
}

function learnedSkillSet(
  entries: readonly LearnedSkillEntry[],
  skipped: readonly LearnedSkillSkip[],
  stored: boolean,
  withheld?: string,
  extra: { readonly projectWithheld?: string | undefined; readonly trust?: LoadSkillToolOptions; readonly withheldFiles?: readonly LearnedSkillSkip[]; readonly offerWithheld?: boolean } = {}
): LearnedSkillSet {
  // `offerWithheld`: the session's tool policy admits `load_skill`, so it may carry the trust line for withheld project skill files.
  const loadSkill = entries.length > 0 || (extra.offerWithheld === true && (extra.withheldFiles ?? []).length > 0) ? createLoadSkillTool(entries, { ...extra.trust, withheldFiles: () => extra.withheldFiles ?? [] }) : undefined;
  // The entries, the index, `projectWithheld` and `withheldFiles` read directory trust at each use, so a set built
  // before a reduced decision (the full-screen chat loads while its start trust card is open) does not outlive it.
  const shown = (): readonly LearnedSkillEntry[] => visibleLearnedEntries(entries, extra.trust);
  // A project skill file's skip row (an invalid or shadowed SKILL.md) leaves `/skills` with the rest of the project.
  const projectAllowedNow = (): boolean => extra.trust?.projectAllowed === undefined || extra.trust.projectAllowed();
  // Directory trust held back a project skill file at load (the session's tool policy admits load_skill) and holds it back at this moment.
  const skillFilesTrustWithheld = (): boolean => extra.offerWithheld === true && (extra.withheldFiles ?? []).length > 0 && !projectAllowedNow();
  const set: LearnedSkillSet = {
    get entries() { return shown(); },
    get skipped() { return projectAllowedNow() ? skipped : skipped.filter((skip) => skip.kind !== SKILL_FILE_KIND || ownField(skip, "scope") === "user"); },
    stored,
    ...(withheld !== undefined ? { withheld } : {}),
    get projectWithheld() {
      if (extra.projectWithheld !== undefined) return extra.projectWithheld;
      return entries.some(needsProjectTrust) && !projectAllowedNow() ? PROJECT_WITHHELD : undefined;
    },
    get withheldFiles() {
      const visible = new Set(shown());
      const hidden = entries.filter((entry) => entry.kind === SKILL_FILE_KIND && !visible.has(entry)).map((entry): LearnedSkillSkip => ({
        name: entry.name,
        kind: SKILL_FILE_KIND,
        source: entry.source,
        reason: projectAllowedNow() ? SKILL_FILE_MOVED_WITHHELD : SKILL_FILE_TRUST_WITHHELD,
        scope: "project"
      }));
      return [...(extra.withheldFiles ?? []), ...hidden];
    },
    // `load_skill` is offered while it has a name to give, or while directory trust withholds a project skill file it
    // withheld at load: then it takes no name, and its description and every call carry the trust line (the index stays
    // empty). With every loaded entry hidden (a reduced decision mid-session, a moved workspace) it leaves the tool list.
    get tools() { return loadSkill !== undefined && (shown().length > 0 || skillFilesTrustWithheld()) ? [loadSkill] : []; },
    composeInstructions: (instructions) => {
      const visible = shown();
      return visible.length === 0 ? instructions : `${instructions}\n\n${learnedSkillIndexText(visible)}`;
    }
  };
  if (loadSkill !== undefined) setLoadSkillTools.set(set, loadSkill);
  return set;
}

/** Whether an entry needs this directory's trust: every stored, runbook and signed entry, and a project skill file. */
function needsProjectTrust(entry: LearnedSkillEntry): boolean {
  return entry.kind !== SKILL_FILE_KIND || scopeOf(entry) !== "user";
}

/**
 * The entries the model may see at this moment: a user skill file in every trust state; an entry from the project only
 * while directory trust allows it, and a project skill file only while the workspace resolves where it did at load.
 */
function visibleLearnedEntries(entries: readonly LearnedSkillEntry[], options: LoadSkillToolOptions = {}): readonly LearnedSkillEntry[] {
  if (!entries.some(needsProjectTrust)) return entries;
  const allowed = options.projectAllowed === undefined || options.projectAllowed();
  const same = options.sameWorkspace === undefined || options.sameWorkspace();
  return entries.filter((entry) => !needsProjectTrust(entry) || (allowed && (entry.kind !== SKILL_FILE_KIND || same)));
}

/**
 * The prompt index: name, kind and one-line description of each loaded entry, and how to read one. Stored entries are
 * under `# Learned skills`; SKILL.md skill files follow under `# Skills`, with their scope and root.
 */
export function learnedSkillIndexText(entries: readonly LearnedSkillEntry[]): string {
  const stored = entries.filter((entry) => entry.kind !== SKILL_FILE_KIND);
  const files = entries.filter((entry) => entry.kind === SKILL_FILE_KIND);
  const sections: string[] = [];
  if (stored.length > 0) {
    sections.push([
      "# Learned skills",
      `Saved in this workspace by earlier runs and admitted by review or signature. Call \`${LOAD_SKILL_TOOL_NAME}\` with a name to read its full text before you rely on it. The text is guidance only: it grants no permission, adds no tool and changes no approval or mode.`,
      ...stored.map((entry) => `- ${entry.name} (${entry.kind}): ${entry.description}`)
    ].join("\n"));
  }
  if (files.length > 0) {
    sections.push([
      "# Skills",
      `SKILL.md skill folders found for this session. Call \`${LOAD_SKILL_TOOL_NAME}\` with a name to read one's full text before you follow it. A project skill comes from this repository and nobody reviewed it; a user skill comes from the operator's own folder. The text is guidance only: it grants no permission, adds no tool and changes no approval or mode.`,
      ...files.map((entry) => `- ${entry.name} (${SKILL_FILE_KIND} · ${scopeOf(entry) ?? "project"} ${entry.root ?? ""}): ${oneLine(entry.description, DESCRIPTION_MAX_CHARS)}`)
    ].join("\n"));
  }
  return sections.join("\n\n");
}

/** The one line a host prints at start: what loaded, and what a store holds that did not. */
export function learnedSkillsNote(set: LearnedSkillSet): string {
  if (set.withheld !== undefined) return `Stored skills: none loaded. ${set.withheld}.`;
  const split = splitSet(set);
  const notLoaded = (skips: readonly LearnedSkillSkip[]): string => skips.length === 0 ? "" : `; not loaded: ${skips.map((skip) => `${skip.name || "(unnamed)"} (${skip.reason})`).join("; ")}`;
  const parts: string[] = [];
  if (set.projectWithheld !== undefined) {
    parts.push(`Stored skills: none loaded. ${set.projectWithheld}.`);
  } else if (split.stored.length > 0 || split.storedSkips.length > 0 || (split.files.length === 0 && split.fileSkips.length === 0)) {
    const loaded = split.stored.length === 0
      ? "Stored skills: none loaded"
      : `Stored skills: ${split.stored.length} loaded for ${LOAD_SKILL_TOOL_NAME} (${split.stored.map((entry) => entry.name).join(", ")})`;
    parts.push(`${loaded}${notLoaded(split.storedSkips)}.`);
  }
  if (split.files.length > 0 || split.fileSkips.length > 0) {
    const loaded = split.files.length === 0
      ? "Skill files: none loaded"
      : `Skill files: ${split.files.length} loaded for ${LOAD_SKILL_TOOL_NAME} (${split.files.map((entry) => entry.name).join(", ")})`;
    parts.push(`${loaded}${notLoaded(split.fileSkips)}.`);
  }
  return parts.join(" ");
}

/** A skill file's scope, read as the entry holds it (an own field, not one from a prototype). */
function scopeOf(entry: LearnedSkillEntry): SkillFileScope | undefined {
  const scope = ownField(entry, "scope");
  return scope === "user" || scope === "project" ? scope : undefined;
}

function splitSet(set: LearnedSkillSet) {
  return {
    stored: set.entries.filter((entry) => entry.kind !== SKILL_FILE_KIND),
    storedSkips: set.skipped.filter((skip) => skip.kind !== SKILL_FILE_KIND),
    files: set.entries.filter((entry) => entry.kind === SKILL_FILE_KIND),
    fileSkips: set.skipped.filter((skip) => skip.kind === SKILL_FILE_KIND)
  };
}

/** The `/skills` rows of the full-screen terminal: each entry marked learned, with its source and admission. */
export function learnedSkillRows(set: LearnedSkillSet | undefined): readonly string[] {
  if (set === undefined) return [];
  if (set.withheld !== undefined) return [`◇ Stored skills: none loaded; ${set.withheld}.`, ...withheldFileRows(set)];
  const split = splitSet(set);
  const rows: string[] = [];
  if (set.projectWithheld !== undefined) {
    rows.push(`◇ Stored skills: none loaded; ${set.projectWithheld}.`);
  } else if (split.stored.length > 0 || split.storedSkips.length > 0) {
    rows.push(
      `◇ Stored skills loaded this session (${split.stored.length}; the model reads one with ${LOAD_SKILL_TOOL_NAME}; none grants a permission):`,
      ...split.stored.map((entry) => `  • ${entry.name} — ${entry.description}  [source category: ${entry.kind} · ${entry.admission} · ${entry.source}]`),
      ...split.storedSkips.map((skip) => `  ✗ ${skip.name || "(unnamed)"} — not loaded: ${skip.reason}  [${skip.kind} · ${skip.source}]`)
    );
  }
  if (split.files.length > 0 || split.fileSkips.length > 0) {
    rows.push(
      `📄 Skill files loaded this session (${split.files.length}; SKILL.md folders, guidance only; the model reads one with ${LOAD_SKILL_TOOL_NAME}; none grants a permission):`,
      ...split.files.map((entry) => {
        const ignored = entry.ignoredKeys !== undefined && entry.ignoredKeys.length > 0 ? ` · ignored keys: ${entry.ignoredKeys.join(", ")}` : "";
        return `  • ${entry.name} — ${entry.description}  [${scopeOf(entry) ?? "project"} skill file · ${entry.source}${ignored}]`;
      }),
      ...split.fileSkips.map((skip) => `  ✗ ${skip.name || "(unnamed)"} — not loaded: ${skip.reason}  [skill file · ${skip.source}]`)
    );
  }
  rows.push(...withheldFileRows(set));
  return rows;
}

/** The `/skills` rows for project skill files directory trust withholds: folder or name, path and reason; never a description. */
function withheldFileRows(set: LearnedSkillSet): readonly string[] {
  const files = set.withheldFiles ?? [];
  if (files.length === 0) return [];
  return [
    `📄 Skill files withheld this session (${files.length}; project SKILL.md folders in a directory that is not trusted; the model does not see them):`,
    ...files.map((file) => `  ✗ ${file.name || "(unnamed)"} — withheld, not loaded: ${file.reason}  [project skill file · ${file.source}]`)
  ];
}

/**
 * `load_skill`: returns one loaded entry's text, its source and its admission. One of Omega's own tools (built-in
 * identity, `local` provenance), read-only and low-risk, with no approval policy: no gate asks, plan mode lets it run.
 */
export interface LoadSkillToolOptions {
  /** Directory trust, read at call time: when false, a project-scope skill file is withheld. */
  readonly projectAllowed?: () => boolean;
  /** Whether the workspace path resolves to the directory it resolved to at load: when false, a project skill file is withheld. */
  readonly sameWorkspace?: () => boolean;
  /** The project skill files directory trust withheld at load (they are not among the entries): a call naming one is told why. */
  readonly withheldFiles?: () => readonly LearnedSkillSkip[];
}

/**
 * The line `load_skill` adds to its error while directory trust withholds project skills (`load-skill-trust-refusal.ts`),
 * and the refusal envelope the full-screen and line-mode cards show in place of a failure card.
 */
export { LOAD_SKILL_TRUST_HINT, LOAD_SKILL_TRUST_WITHHELD_CODE, loadSkillTrustRefusal, type LoadSkillTrustRefusal } from "./load-skill-trust-refusal.js";

/** The longest error `describeInputError` may give (core's ToolRegistry keeps its own message past it). */
const LOAD_SKILL_INPUT_ERROR_MAX_CHARS = 2000;

export function createLoadSkillTool(entries: readonly LearnedSkillEntry[], options: LoadSkillToolOptions = {}): ToolDefinition {
  const byName = new Map(entries.map((entry) => [entry.name, entry]));
  const what = entries.some((entry) => entry.kind === SKILL_FILE_KIND) || (options.withheldFiles?.() ?? []).length > 0 ? "a stored skill, runbook or skill file" : "a stored skill or runbook";
  // The names the tool takes are read at each use (the request, the input check): a project entry leaves them when
  // directory trust withholds the project mid-session. `properties` is built on each read as plain data, so with no
  // name to offer the `enum` key is absent: never empty and never undefined.
  const shownNames = (): string[] => visibleLearnedEntries(entries, options).map((entry) => entry.name);
  const inputSchema = { type: "object" } as JsonObject;
  Object.defineProperty(inputSchema, "properties", {
    enumerable: true,
    configurable: true,
    get: (): JsonObject => {
      const names = shownNames();
      return { name: { type: "string", description: "The name as the stored-skill list gives it.", ...(names.length > 0 ? { enum: names } : {}) } };
    }
  });
  Object.assign(inputSchema, { required: ["name"], additionalProperties: false });
  const projectWithheld = (): boolean => options.projectAllowed !== undefined && !options.projectAllowed();
  // The trust line goes only where directory trust holds back a project skill: one withheld at load, or an entry it hides.
  const skillsWithheld = (): boolean => projectWithheld() && ((options.withheldFiles?.() ?? []).length > 0 || [...byName.values()].some(needsProjectTrust));
  const withTrustHint = (text: string): string => skillsWithheld() ? `${text} ${LOAD_SKILL_TRUST_HINT}` : text;
  // Why the model may not read `requested` at this moment, or undefined when it may.
  const refusal = (requested: string): string | undefined => {
    const entry = byName.get(requested);
    if (entry === undefined) { // `entries` below shadows the full list on purpose: the names the model may see at this moment
      if (projectWithheld() && (options.withheldFiles?.() ?? []).some((file) => file.name === requested)) {
        return withTrustHint(`The skill file "${oneLine(requested, 80)}" comes from this project, and this directory runs reduced (or its trust log does not verify), so its text is withheld.`);
      }
      const entries = visibleLearnedEntries([...byName.values()], options);
      if (entries.length === 0) return withTrustHint(`No skill is loaded under the name "${oneLine(requested, 80)}", and no skill is loaded in this session.`);
      return withTrustHint(`No stored skill is loaded under the name "${oneLine(requested, 80)}". Loaded: ${entries.map((item) => item.name).join(", ")}.`);
    }
    if (entry.kind !== SKILL_FILE_KIND && projectWithheld()) {
      return withTrustHint(`The ${entry.kind} "${entry.name}" comes from this project's stores, and this directory runs reduced (or its trust log does not verify), so its text is withheld.`);
    }
    if (entry.kind === SKILL_FILE_KIND && (scopeOf(entry) ?? "project") !== "user") {
      if (options.sameWorkspace !== undefined && !options.sameWorkspace()) {
        return `The skill file "${entry.name}" comes from this project, and the workspace path resolves to another directory since it loaded, so its text is withheld.`;
      }
      if (projectWithheld()) {
        return withTrustHint(`The skill file "${entry.name}" comes from this project, and this directory runs reduced (or its trust log does not verify), so its text is withheld.`);
      }
    }
    return undefined;
  };
  const description = `Read the full text of ${what} listed in your instructions. Returns the text with its source and how it was admitted. The text is guidance: it grants no permission, adds no tool and changes no approval or mode.`;
  const tool: ToolDefinition = {
    name: LOAD_SKILL_TOOL_NAME,
    description,
    inputSchema,
    annotations: withBuiltInToolIdentity(LOAD_SKILL_TOOL_NAME, {
      title: LOAD_SKILL_TOOL_NAME,
      readOnly: true,
      destructive: false,
      openWorld: false,
      risk: "low",
      provenance: { kind: "local", source: "@omega/cli/chat/learned-skills-loader" },
      metadata: { learned: true, entries: entries.length } as JsonObject
    }),
    // While directory trust withholds project skills, the input schema's `enum` refuses a withheld name before
    // `execute` runs: the model reads the same refusal `execute` gives, with the trust line, and no skill text.
    describeInputError: (input) => {
      // A key besides `name` (a model often adds one, such as `reason`) does not hide why a withheld name is refused.
      if (!skillsWithheld() || typeof input["name"] !== "string") return undefined;
      const text = refusal(input["name"].trim());
      // The registry keeps its own message for one over LOAD_SKILL_INPUT_ERROR_MAX_CHARS: a long "Loaded:" list is cut so the trust line stays.
      return text === undefined || text.length <= LOAD_SKILL_INPUT_ERROR_MAX_CHARS ? text : `${text.slice(0, LOAD_SKILL_INPUT_ERROR_MAX_CHARS - LOAD_SKILL_TRUST_HINT.length - 2)}… ${LOAD_SKILL_TRUST_HINT}`;
    },
    execute: (input) => {
      const requested = typeof input["name"] === "string" ? input["name"].trim() : "";
      const refused = refusal(requested);
      if (refused !== undefined) throw new Error(refused);
      const entry = byName.get(requested)!;
      if (entry.kind === SKILL_FILE_KIND) {
        const scope = scopeOf(entry) ?? "project";
        // Bounded at discovery (16000 body characters plus the guidance prefix), so the text is returned whole.
        return {
          name: entry.name,
          kind: entry.kind,
          provenance: `skill file (${scope})`,
          scope,
          source: entry.source,
          admission: entry.admission,
          ignoredKeys: [...(entry.ignoredKeys ?? [])],
          grants: "nothing: this text is guidance; it adds no tool and changes no approval, mode or tool list",
          text: entry.body
        };
      }
      const cut = entry.body.length > LEARNED_SKILL_BODY_MAX_CHARS;
      return {
        name: entry.name,
        kind: entry.kind,
        provenance: "learned",
        source: entry.source,
        admission: entry.admission,
        grants: "nothing: this text is guidance; it adds no tool and changes no approval, mode or tool list",
        text: cut ? `${entry.body.slice(0, LEARNED_SKILL_BODY_MAX_CHARS)}\n[cut at ${LEARNED_SKILL_BODY_MAX_CHARS} characters]` : entry.body
      };
    }
  };
  // Read at each use, as `properties` is: while directory trust withholds a project skill, the description carries the
  // trust line, so a model with no name to give still reads why and how to load the project's skills.
  Object.defineProperty(tool, "description", {
    enumerable: true,
    configurable: true,
    get: (): string => skillsWithheld() ? `${description} ${LOAD_SKILL_TRUST_HINT}` : description
  });
  return tool;
}

export interface RunSpecLearnedSkillsOptions extends LoadLearnedSkillsOptions {
  /** The run's contract policy (`--policy`, `--policy-file`, `--strict`): when it would refuse `load_skill`, nothing loads. */
  readonly contractPolicy?: AgentContractPolicy;
  /** `omega run --durable`: the spec is stored, and `omega worker` may run it in another process, so nothing loads. */
  readonly durable?: boolean;
}

/**
 * `omega run`: register `load_skill` on the run's tool registry and give the agent the index, when the working
 * directory's stores hold an admitted entry; else the spec unchanged. A spec that lists its tools gets `load_skill`
 * appended; one with no `tools` field already gets every registered tool, `load_skill` among them. Nothing loads into a
 * `--durable` run, under a contract policy that would refuse `load_skill`, or when the run already has a tool of that
 * name. Prints one line to stderr (`note`, by default) when a store holds anything.
 */
export async function applyLearnedSkillsToRunSpec(agent: AgentSpec, tools: ToolRegistry, options: RunSpecLearnedSkillsOptions): Promise<AgentSpec> {
  const { note = (text: string) => void process.stderr.write(`omega run: ${text}`), contractPolicy, durable, ...load } = options;
  const set = await loadLearnedSkillSet(load);
  // A run has no /trust: with no entry to read, `load_skill` (which would carry only the trust line) is not registered.
  const tool = set.entries.length > 0 ? set.tools[0] : undefined;
  if (tool === undefined) {
    if ((set.withheld !== undefined && set.stored) || set.skipped.length > 0 || set.projectWithheld !== undefined) note(`${learnedSkillsNote(set)}\n`);
    return agent;
  }
  const refusal = durable === true
    ? "a --durable run is stored, and omega worker, which runs a queued, paused or recovered run in another process, does not load them"
    : tools.get(tool.name) !== undefined
      ? `this run already has a tool named ${LOAD_SKILL_TOOL_NAME}`
      : contractPolicy !== undefined ? contractPolicyRefusal(contractPolicy, tool, agent) : undefined;
  if (refusal !== undefined) {
    note(`Stored skills: none loaded (${set.entries.length} admitted). ${refusal}.\n`);
    return agent;
  }
  tools.register(tool);
  note(`${learnedSkillsNote(set)}\n`);
  const listed = agent.tools === undefined ? {} : { tools: agent.tools.includes(tool.name) ? agent.tools : [...agent.tools, tool.name] };
  return { ...agent, ...listed, instructions: set.composeInstructions(agent.instructions) };
}

/**
 * Why `policy` would refuse a spec that names `tool`, or undefined: the policy's errors with the tool that it does not
 * have without it (core's own evaluator, so waivers and every rule count). Read for any spec, one with no `tools` field too.
 */
export function contractPolicyRefusal(policy: AgentContractPolicy, tool: ToolDefinition, agent: AgentSpec): string | undefined {
  const registry = new ToolRegistry().register(tool);
  const errors = (spec: AgentSpec): string[] =>
    evaluateAgentContractPolicy(createAgentContract(spec, { tools: registry }), policy).effectiveIssues
      .filter((issue) => issue.severity === "error")
      .map((issue) => `${issue.code}: ${issue.message.replace(/\.$/u, "")}`);
  const without = new Set(errors({ ...agent, tools: [] }));
  const added = errors({ ...agent, tools: [tool.name] }).filter((issue) => !without.has(issue));
  return added.length === 0 ? undefined : `the contract policy '${policy.id ?? "custom"}' refuses ${tool.name} (${added.join("; ")})`;
}

/** An absent store contributes nothing; one that does not parse contributes nothing and is named (`onUnreadable`). */
async function readList<T>(read: () => Promise<T[]>, onUnreadable: () => void): Promise<T[]> {
  try {
    return await read();
  } catch {
    onUnreadable();
    return [];
  }
}

function oneLine(text: string, max: number): string {
  const flat = String(text ?? "").replace(/[\u0000-\u001f\u007f\s]+/g, " ").trim();
  if (flat.length <= max) return flat;
  const cut = flat.slice(0, max - 1);
  const last = cut.charCodeAt(cut.length - 1);
  // Do not end on half of a surrogate pair.
  return `${last >= 0xd800 && last <= 0xdbff ? cut.slice(0, -1) : cut}…`;
}

/** `oneLine`, with C1 controls and the Unicode line and paragraph separators folded too (skill-folder text). */
function flatText(text: string, max: number): string {
  return oneLine(String(text ?? "").replace(/[\u0080-\u009f\u2028\u2029]+/g, " "), max);
}

function resolvedPath(file: string): string {
  try {
    return realpathSync(file);
  } catch {
    return path.resolve(file);
  }
}

function slug(text: string): string {
  return String(text).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60) || "entry";
}
