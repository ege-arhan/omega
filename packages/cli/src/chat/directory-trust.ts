import { createHmac, randomBytes } from "node:crypto";
import { execFile, execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { connectHomeDir } from "../connect/store.js";
import { holdTrustDecisionInHand, trustDecisionInHand, type InHandTrustDecision } from "./directory-trust-in-hand.js";
import { FileLockTimeoutError, withFileLock } from "./directory-trust-lock.js";

/**
 * W3-05 directory trust ceremony. One concern: a per-directory, tamper-evident TRUST DECISION store +
 * the ceremony copy naming the threat model, so a brand-new directory is acknowledged before its
 * first turn instead of being silently trusted.
 *
 * Threat model: (1) prompt injection — a README/CLAUDE.md/source file you did not write can carry
 * instructions aimed at the model; (2) git-root escalation — trust follows the git repository, which
 * can reach ABOVE the directory you opened (or sit at your home dir), pulling far more into scope.
 *
 * The log lives under the Omega home (`<omega home>/directory-trust/decisions.json`, honoring
 * OMEGA_HOME/OMEGA_PROFILE), NEVER in the workspace — a cloned repo could ship a `.omega/…` file
 * claiming "trusted", so keeping the decision out-of-tree stops a repo pre-approving itself. Integrity
 * mirrors approval-rules: HMAC-SHA256 over each entry + the prior hash, keyed by a machine-local 0600
 * secret. FAIL-CLOSED means the MORE RESTRICTIVE answer whenever the product cannot PROVE what the
 * operator decided: a log that fails keyed verification (`chainOk: false`) withholds every relaxation
 * in every directory — `directoryTrustAllowsRelaxations` is false, the ceremony re-prompts, and the
 * next write quarantines the bad file to `decisions.json.corrupt-<ts>`. An EMPTY store is read as
 * "never decided" ONLY on a machine with no HMAC key; next to an existing key it is a DELETED or
 * EMPTIED log and is `chainOk: false` too (see `emptyStoreIsFreshInstall`). `resolveDirectoryTrust`
 * returns "full" ONLY when the LATEST verified entry is `trusted`; every other state is "reduced".
 *
 * ONE PREDICATE. `directoryTrustAllowsRelaxations` (`decision === "trusted" && chainOk`) is the only state that
 * allows a relaxation, and every gated site reads trust through it or through `directoryTrustAutoApprovalGate`,
 * which wraps it (directory-trust-census.test.ts fails on any other read). An UNDECIDED directory, one with no
 * verified decision, is reduced: no repo instruction text or project setup text in the prompt, no `.omega/agents`
 * subagents, no stored skills, no remembered approvals. The trust card asks before that content loads, and an
 * unanswered card, a run with no terminal, `--json` and headless runs leave the directory undecided. Headless, an
 * explicit `--trust-directory trusted` (or a decision recorded earlier) is the way to trust it.
 */

/** Store path relative to the Omega home (for receipts/UI copy). */
export const DIRECTORY_TRUST_STORE_RELATIVE_PATH = "directory-trust/decisions.json";
/** Versioned protocol id stamped into the store file and mixed into every entry hash. */
export const DIRECTORY_TRUST_PROTOCOL = "omega-directory-trust/v1";
/** The chain anchor: the first entry's `prevHash`. */
const GENESIS_HASH = "genesis";
/** Bumped whenever the gate-policy contract copy changes — stamped into every receipt so we know
 *  which contract the user acknowledged. */
export const TRUST_CONTRACT_VERSION = "v1";
const KEY_HEX_PATTERN = /^[0-9a-f]{64}$/i;

/** A directory is either `trusted` (full posture) or `reduced` (untrusted; recorded but not trusted). */
export type DirectoryTrustDecision = "trusted" | "reduced";
export type DirectoryTrustPosture = "full" | "reduced";

/** One append-only, hash-chained trust receipt. Every field is copied forward so each entry is complete. */
export interface DirectoryTrustEntry {
  readonly seq: number;
  /** The resolved, absolute directory this decision is scoped to. */
  readonly dir: string;
  /** The git repository root at decision time (empty string when the directory is not a git repo). */
  readonly gitRoot: string;
  readonly decision: DirectoryTrustDecision;
  /** The gate-policy contract version the user acknowledged. */
  readonly contractVersion: string;
  readonly at: string;
  readonly sessionId: string;
  readonly prevHash: string;
  readonly hash: string;
}

/** A store that failed verification and was moved aside by a write (never silently discarded). */
export interface DirectoryTrustQuarantine {
  /** Omega-home-relative path of the moved-aside file (delete it to clear the warning). */
  readonly file: string;
  readonly at: string;
}

export interface DirectoryTrustLog {
  readonly entries: readonly DirectoryTrustEntry[];
  /** True when every entry's keyed HMAC links to its predecessor and re-computes under THIS machine's
   *  key. `chainOk: false` (hand-edit, forgery, corruption) MUST be treated as "no trusted directories"
   *  (fail-closed) — the entries stay listable but nothing is honored. */
  readonly chainOk: boolean;
  readonly quarantined?: readonly DirectoryTrustQuarantine[];
}

/** The resolved trust state for one directory. */
export interface DirectoryTrustResolution {
  /** Latest verified decision, or `undefined` when never decided (or the log failed verification). */
  readonly decision?: DirectoryTrustDecision;
  /** "full" only when `decision === "trusted"`; every other state is "reduced". */
  readonly posture: DirectoryTrustPosture;
  /**
   * False when the trust log could not be verified under this machine's key — hand-edit, forgery,
   * a missing/garbage key, an unparseable file, or a store DELETED/EMPTIED after a decision was once
   * recorded. It is NOT "no decision yet": it is "the operator's decision is UNKNOWN", and every
   * caller MUST treat it as the most restrictive answer. `decision` is `undefined` in this state, so
   * reading `decision` alone (`decision !== "reduced"`) reads unknown as permitted — that is the
   * round-6 fail-open this field exists to prevent.
   *
   * An `inHand` answer is `chainOk: true` whatever the log says: it is proven by this process's own
   * operator input, not by the log (see `resolveDirectoryTrust`).
   */
  readonly chainOk: boolean;
  readonly decidedAt?: string;
  /**
   * Present when the answer is a decision THIS process holds in hand over what the store shows: a choice saved
   * nowhere (Esc, remember off, the posture `/trust reset` keeps), or one given on argv or the card whose write
   * failed or was lost. This process only: the next launch reads the store (the TUI asks without a verified decision).
   */
  readonly inHand?: true;
}

/** Absolute path of the trust decision store (honors OMEGA_HOME/OMEGA_PROFILE). */
export function directoryTrustStorePath(env: NodeJS.ProcessEnv = process.env): string {
  return path.join(connectHomeDir(env), "directory-trust", "decisions.json");
}

/**
 * Absolute path of the machine-local HMAC key (0600, under the Omega home). Deliberately OUTSIDE any
 * workspace: a cloned repo can ship a decisions file but never the key that makes one verify.
 */
export function directoryTrustKeyPath(env: NodeJS.ProcessEnv = process.env): string {
  return path.join(connectHomeDir(env), "directory-trust.key");
}

/**
 * The canonical, absolute key a directory's decisions are scoped to.
 *
 * GATE-CMP-019 round 4 — this used to be `path.resolve` alone, and a path is not a directory: two
 * spellings of ONE directory keyed two different decisions. Measured on the shipped pin, with a
 * `reduced` decision recorded for the real path and a symlink pointing at it:
 *   resolveDirectoryTrust(real)     -> {decision:"reduced"}   allowsRelaxations = false
 *   resolveDirectoryTrust(symlink)  -> {}  (no decision yet)  allowsRelaxations = TRUE
 * So `cd` through a symlinked path — `~/work -> /Volumes/…`, macOS's own `/tmp -> /private/tmp` —
 * silently re-opened every remembered auto-approval on all four assemblies, including the three round
 * 3 had just repaired. It is the same shape as a name list, one dimension over: an enumeration of ONE
 * spelling of the thing being identified.
 *
 * Resolving symlinks makes the key the DIRECTORY rather than the route taken to it. It fails back to
 * `path.resolve` when the path cannot be realpath'd (a directory that does not exist yet — the
 * ceremony can be modelled for one), so this never throws and never widens.
 */
export function resolveDirectoryKey(workspaceRoot: string): string {
  const resolved = path.resolve(workspaceRoot);
  try {
    return realpathSync(resolved);
  } catch {
    return resolved;
  }
}

/**
 * Every key a LOOKUP for this directory must consider: the canonical one above, plus the raw
 * `path.resolve` spelling that decisions recorded BEFORE the canonicalization above were stored
 * under. Reads match either, so an existing install's recorded answer keeps biting exactly where it
 * bit yesterday — this only ever adds matches, never removes one.
 */
export function directoryTrustLookupKeys(workspaceRoot: string): readonly string[] {
  const resolved = path.resolve(workspaceRoot);
  const canonical = resolveDirectoryKey(workspaceRoot);
  return canonical === resolved ? [canonical] : [canonical, resolved];
}

/** The key when present and well-formed; undefined otherwise (⇒ non-empty logs cannot verify). */
function readTrustKey(env: NodeJS.ProcessEnv): Buffer | undefined {
  let raw: string;
  try {
    raw = readFileSync(directoryTrustKeyPath(env), "utf8").trim();
  } catch {
    return undefined;
  }
  return regExpTest(KEY_HEX_PATTERN, raw) ? Buffer.from(raw, "hex") : undefined;
}

/** Read the key, generating a fresh 32-byte secret (0700 dir, 0600 file, atomic) on first use. */
function loadOrCreateTrustKey(env: NodeJS.ProcessEnv): Buffer {
  const existing = readTrustKey(env);
  if (existing !== undefined) {
    return existing;
  }
  const key = randomBytes(32);
  const file = directoryTrustKeyPath(env);
  mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  writeFileAtomic(file, `${key.toString("hex")}\n`);
  return key;
}

function entryHash(key: Buffer, entry: Omit<DirectoryTrustEntry, "hash">): string {
  return createHmac("sha256", key)
    .update([
      DIRECTORY_TRUST_PROTOCOL,
      String(entry.seq),
      entry.dir,
      entry.gitRoot,
      entry.decision,
      entry.contractVersion,
      entry.at,
      entry.sessionId,
      entry.prevHash
    ].join("\n"))
    .digest("hex");
}

/** True when `entries` forms an intact keyed-HMAC chain from the genesis anchor under this machine's
 *  key. An empty list is trivially intact; a non-empty list with no key on disk can never verify. */
export function verifyDirectoryTrustChain(
  entries: readonly DirectoryTrustEntry[],
  env: NodeJS.ProcessEnv = process.env
): boolean {
  if (entries.length === 0) {
    return true;
  }
  const key = readTrustKey(env);
  if (key === undefined) {
    return false;
  }
  let prev = GENESIS_HASH;
  for (const entry of entries) {
    if (entry.prevHash !== prev || entryHash(key, entry) !== entry.hash) {
      return false;
    }
    prev = entry.hash;
  }
  return true;
}

function isTrustEntryShape(value: unknown): value is DirectoryTrustEntry {
  const e = value as Partial<DirectoryTrustEntry> | null;
  return (
    e !== null &&
    typeof e === "object" &&
    typeof e.seq === "number" &&
    Number.isInteger(e.seq) &&
    typeof e.dir === "string" &&
    typeof e.gitRoot === "string" &&
    (e.decision === "trusted" || e.decision === "reduced") &&
    typeof e.contractVersion === "string" &&
    typeof e.at === "string" &&
    typeof e.sessionId === "string" &&
    typeof e.prevHash === "string" &&
    typeof e.hash === "string"
  );
}

/**
 * Whether an EMPTY trust store — an absent file, or one whose `entries` array is empty — may be read
 * as "this machine has never recorded a decision", the one empty state that is genuinely trustworthy.
 *
 * `recordDirectoryTrustDecision` writes the machine-local HMAC key immediately before the FIRST log
 * write and nothing else on this path ever creates it, so a key file on disk PROVES at least one
 * receipt once existed. An empty store next to an existing key is therefore a DELETED or EMPTIED log
 * — the cheapest tamper there is, and the one the hash chain cannot see, because a chain of zero
 * entries verifies trivially (`verifyDirectoryTrustChain([]) === true`). Closing only the hand-edit
 * would have left `rm ~/.omega/directory-trust/decisions.json` as a one-command way to hand every
 * REDUCED directory its relaxations back.
 *
 * `existsSync` on the key, NOT `readTrustKey`: `readTrustKey` also returns `undefined` for a
 * MALFORMED key, so keying this on a READABLE key would let "corrupt the key, then delete the store"
 * read as a fresh install — the same hole, one spelling over.
 */
function emptyStoreIsFreshInstall(env: NodeJS.ProcessEnv): boolean {
  return !existsSync(directoryTrustKeyPath(env));
}

/** Notices whose quarantined file still exists (deleting the file clears the warning). */
function readQuarantineNotices(value: unknown, env: NodeJS.ProcessEnv): DirectoryTrustQuarantine[] {
  if (!Array.isArray(value)) {
    return [];
  }
  const home = connectHomeDir(env);
  return value
    .filter((entry): entry is DirectoryTrustQuarantine => {
      const notice = entry as Partial<DirectoryTrustQuarantine> | null;
      return notice !== null && typeof notice === "object" && typeof notice.file === "string" && typeof notice.at === "string";
    })
    .filter((notice) => existsSync(path.join(home, notice.file)));
}

/** Load + verify the log. Missing file ⇒ empty, and trustworthy ONLY on a machine that has never
 *  recorded a decision (see `emptyStoreIsFreshInstall`). Unparseable JSON / invalid entries ⇒
 *  whatever survives parsing is returned for LISTING with `chainOk: false` (fail-closed). */
export function loadDirectoryTrustLog(env: NodeJS.ProcessEnv = process.env): DirectoryTrustLog {
  const file = directoryTrustStorePath(env);
  let raw: string;
  try {
    raw = readFileSync(file, "utf8");
  } catch {
    return { entries: [], chainOk: emptyStoreIsFreshInstall(env) };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { entries: [], chainOk: false };
  }
  const container = parsed as { readonly entries?: unknown; readonly quarantined?: unknown };
  const quarantined = readQuarantineNotices(container?.quarantined, env);
  const list = Array.isArray(container?.entries) ? container.entries : undefined;
  if (list === undefined) {
    return { entries: [], chainOk: false, ...(quarantined.length > 0 ? { quarantined } : {}) };
  }
  const entries = list.filter(isTrustEntryShape);
  const allValid = entries.length === list.length;
  return {
    entries,
    // `verifyDirectoryTrustChain([])` is trivially true, so the empty case is decided separately:
    // zero entries only verify on a machine that never recorded one.
    chainOk: allValid
      && verifyDirectoryTrustChain(entries, env)
      && (entries.length > 0 || emptyStoreIsFreshInstall(env)),
    ...(quarantined.length > 0 ? { quarantined } : {})
  };
}

/**
 * The resolved trust state for `workspaceRoot`: the LATEST verified entry whose `dir` matches wins
 * (a later "reduced" downgrades an earlier "trusted"). FAIL-CLOSED: an unverifiable log ⇒ undecided.
 *
 * F29 — a decision this process holds IN HAND (`adoptDirectoryTrustDecision`: argv or a saved card choice;
 * `holdDirectoryTrustForSession`: a choice saved nowhere) answers for this directory, in this order:
 *   1. a verified store entry for the directory wins, unless this process holds an UNSAVED decision newer
 *      than it (TUI-B08, below); a re-decision recorded by any process since stays live, as before;
 *   2. otherwise the in-hand decision answers, when the store verifies but does not mention the
 *      directory (the receipt failed to write, or a writer without the lock clobbered it);
 *   3. over an UNVERIFIABLE store, only an in-hand decision that was never written answers: the operator's
 *      answer to the card (or argv), held for this session or not saved yet (a save quarantines the damage
 *      and starts a fresh chain holding exactly this answer), and the posture `/trust reset` keeps, held
 *      unsaved. A decision that WAS written and is still in the log stays fail-closed when the log is damaged.
 * The in-hand set is filled only by operator input (argv, the card, or `/trust reset`, which can hold the saved
 * decision it forgets), so a damaged log answers permissively only for a session that answered or reset here.
 */
export function resolveDirectoryTrust(input: {
  readonly workspaceRoot: string;
  readonly env?: NodeJS.ProcessEnv;
}): DirectoryTrustResolution {
  const env = input.env ?? process.env;
  const log = loadDirectoryTrustLog(env);
  // Match EITHER spelling of this directory (see directoryTrustLookupKeys): the canonical realpath a
  // decision is recorded under today, and the raw path.resolve form older decisions were stored under.
  const lookupKeys = directoryTrustLookupKeys(input.workspaceRoot);
  const held = trustDecisionInHand(directoryTrustStorePath(env), lookupKeys);
  if (!log.chainOk) {
    return held !== undefined && !held.recorded ? inHandResolution(held) : { posture: "reduced", chainOk: false };
  }
  const keys = new Set(lookupKeys);
  let winner: DirectoryTrustEntry | undefined;
  for (const entry of log.entries) {
    if (keys.has(entry.dir)) {
      winner = entry; // entries are append-only in seq order; the last match is the current decision
    }
  }
  if (winner === undefined) {
    return held !== undefined ? inHandResolution(held) : { posture: "reduced", chainOk: true };
  }
  // TUI-B08 (X15) — a decision this process was given and did NOT save (a session-only choice on the trust
  // card or `/trust`, or an argv re-decision whose write failed) answers when it is NEWER than the store's
  // latest entry for the directory, so "trust it for this session" bites over an older recorded `reduced`. A
  // receipt any process records after it is newer, and wins again. Ties go to the store.
  if (held !== undefined && !held.recorded && held.at > winner.at) {
    return inHandResolution(held);
  }
  return {
    decision: winner.decision,
    posture: winner.decision === "trusted" ? "full" : "reduced",
    chainOk: true,
    decidedAt: winner.at
  };
}

function inHandResolution(held: InHandTrustDecision): DirectoryTrustResolution {
  return {
    decision: held.decision,
    posture: held.decision === "trusted" ? "full" : "reduced",
    chainOk: true,
    decidedAt: held.at,
    inHand: true
  };
}

/**
 * THE trust predicate: whether a directory's trust state permits the relaxations trust gates — remembered
 * terminal auto-approvals (saved rules, `/approve` prefixes), repo instruction files and the project config's
 * setup text in the prompt, `.omega/agents` subagents, stored skills, the relaxed approval posture of every
 * assembly, and no reduced-trust notice. `true` ONLY for a verified `trusted` decision (`decision === "trusted"
 * && chainOk`). A directory with no decision is reduced: the trust card is how a user opts in, and every gated
 * site reads this one function (directory-trust-census.test.ts).
 *
 * GATE-CMP-019 round 7 — THIS GATE FAILED OPEN, the one direction the suite never tested. It was
 * `resolveDirectoryTrust(input).decision !== "reduced"`, and `decision` is a TRI-STATE read here as a
 * boolean: `trusted`, `reduced`, and `undefined`. `undefined` means TWO different things — "never
 * decided" (allow: un-onboarded) and "the log did not verify, so what the operator decided is
 * UNKNOWN" — and `!== "reduced"` answered the second one PERMISSIVELY. Measured on the shipped pin in
 * a hermetic OMEGA_HOME, with `reduced` recorded for the directory (gate `false`):
 *   flip one character of `entries[0].hash`          -> {posture:"reduced", chainOk:false} -> gate TRUE
 *   `unlink ~/.omega/directory-trust.key`            -> {posture:"reduced", chainOk:false} -> gate TRUE
 *   `rm  ~/.omega/directory-trust/decisions.json`    -> chainOk TRUE, no entries            -> gate TRUE
 *   rewrite the store as `{"entries":[]}`            -> chainOk TRUE, no entries            -> gate TRUE
 * So anyone who could touch either file handed every REDUCED directory its relaxations back, on all
 * five assemblies at once — and the third and fourth needed no forgery at all.
 *
 * The rule is a rule, not an enumeration of tampers: **an answer the product cannot PROVE is not an
 * answer.** `chainOk` is the proof, so an unverifiable log withholds relaxations whatever shape the
 * damage took — including shapes nobody has listed, because every one of them lands in `chainOk:
 * false` rather than in a pattern this function has to recognize. The two empty-store rows above are
 * `chainOk:false` as of round 7 (see `emptyStoreIsFreshInstall`); a chain of zero entries used to
 * verify trivially.
 *
 * It is RECOVERABLE: `chainOk:false` also leaves `decision` undefined, so
 * `shouldRunDirectoryTrustCeremony` is true and the TUI asks again (a scripted launch answers with
 * `--trust-directory`); that write quarantines the bad file to a visible `decisions.json.corrupt-<ts>`
 * and starts a clean, verifying chain.
 *
 * ITS BLINDNESS, stated rather than implied: in LINE MODE nothing says the log failed verification. Line mode's
 * trust card (directory-trust-line-card.ts) asks again at a terminal without naming the cause, and a run with no
 * terminal is not asked; `chat-command.ts` prints the REDUCED session line, `--trust-directory` errors and notices,
 * and one line when instruction files are withheld (`directoryTrustWithheldLine`) — so `omega chat --no-tui` over
 * receipts that stopped verifying stops honoring saved rules and session prefixes; no line names the failed log as
 * the cause. Withholding is correct; not saying why is a separate, open defect (filed, not addressed here).
 */
export function directoryTrustAllowsRelaxations(input: {
  readonly workspaceRoot: string;
  readonly env?: NodeJS.ProcessEnv;
}): boolean {
  return trustResolutionAllowsRelaxations(resolveDirectoryTrust(input));
}

/**
 * The predicate itself, over a resolution already in hand (a card deciding where it opens reads it once): `true`
 * ONLY for a verified `trusted` decision. {@link directoryTrustAllowsRelaxations} is this over a fresh read.
 */
export function trustResolutionAllowsRelaxations(trust: Pick<DirectoryTrustResolution, "chainOk" | "decision">): boolean {
  return trust.chainOk && trust.decision === "trusted";
}

/** What `omega permissions trust-directory status` prints about a directory's trust (directory-trust-status.ts). */
export interface DirectoryTrustStatusReading {
  /** The decision that answers for the directory, when there is one. */
  readonly decision?: DirectoryTrustDecision;
  readonly decidedAt?: string;
  /** Whether the machine-wide trust log verifies under this machine's key. */
  readonly verifies: boolean;
  /** The predicate's answer: whether saved approvals and instruction files apply. */
  readonly allowsRelaxations: boolean;
}

/**
 * The status command's one read of a directory's trust: the decision, when it was recorded and whether the log
 * verifies, for its wording, and {@link trustResolutionAllowsRelaxations} over the same resolution for what applies,
 * so the two lines it prints cannot come from different reads. It decides nothing.
 */
export function directoryTrustStatusReading(input: {
  readonly workspaceRoot: string;
  readonly env?: NodeJS.ProcessEnv;
}): DirectoryTrustStatusReading {
  const resolution = resolveDirectoryTrust(input);
  return {
    ...(resolution.decision !== undefined ? { decision: resolution.decision } : {}),
    ...(resolution.decidedAt !== undefined ? { decidedAt: resolution.decidedAt } : {}),
    verifies: resolution.chainOk,
    allowsRelaxations: trustResolutionAllowsRelaxations(resolution)
  };
}

/**
 * The ONE construction of the trust signal `makeChatApproveTool` takes as `trustAllowsAutoApprovals`.
 *
 * GATE-CMP-019: the posture was wired by hand on ONE of the three assemblies that build that gate
 * (the TUI live controller) and passed `undefined` on the other two (line mode, background lanes),
 * where the parameter's `?? true` default read as "trusted". A shared constructor is the repair that
 * outlives this fix: a new assembly asks for the gate by name instead of remembering a positional
 * argument, and `directory-trust-assembly-parity.test.ts` fails the build if any call site omits it.
 *
 * `workspaceRoot` MUST be the directory the OPERATOR decided on — the chat session's workspace. Never
 * a derived sandbox: a background lane runs in a temporary git worktree that has no decision of its
 * own, so keying the gate to the lane's root would read the lane's (empty) record instead of the decision
 * the operator made for the session's directory.
 *
 * The decision is read FRESH on every call, so a trust decision recorded mid-session (the ceremony,
 * or a later re-decision) applies to the very next tool call rather than to the next process.
 */
export function directoryTrustAutoApprovalGate(input: {
  readonly workspaceRoot: string;
  readonly env?: NodeJS.ProcessEnv;
}): () => boolean {
  return () => directoryTrustAllowsRelaxations({
    workspaceRoot: input.workspaceRoot,
    env: input.env ?? process.env
  });
}

/** "full" only when the directory's latest verified decision is `trusted`; every other state is "reduced". */
export function directoryTrustPosture(input: {
  readonly workspaceRoot: string;
  readonly env?: NodeJS.ProcessEnv;
}): DirectoryTrustPosture {
  return directoryTrustAllowsRelaxations(input) ? "full" : "reduced";
}

/**
 * Whether the first-run ceremony should run: true iff the directory has NO verified decision yet
 * (undecided, or the log failed verification — fail-closed re-prompts). A directory already decided
 * `trusted` OR `reduced` never re-prompts — the decision STICKS, exactly like the W1-11 onboarding
 * dismissal, so the two first-run gates never double-prompt on later launches; it changes only by an
 * explicit re-decision (`/trust`, `--trust-directory`). TUI-B08 (X15): Esc on the card and a choice made
 * with "remember" off save nothing, so they answer this process only and the next launch asks again.
 */
export function shouldRunDirectoryTrustCeremony(input: {
  readonly workspaceRoot: string;
  readonly env?: NodeJS.ProcessEnv;
}): boolean {
  return resolveDirectoryTrust(input).decision === undefined;
}

export interface RecordDirectoryTrustInput {
  readonly workspaceRoot: string;
  readonly decision: DirectoryTrustDecision;
  readonly sessionId: string;
  /** The git root at decision time (empty/omitted ⇒ not a git repo). */
  readonly gitRoot?: string;
  readonly contractVersion?: string;
  readonly now?: () => Date;
  readonly env?: NodeJS.ProcessEnv;
}

export interface RecordDirectoryTrustResult {
  readonly entry: DirectoryTrustEntry;
  readonly posture: DirectoryTrustPosture;
  /** Omega-home-relative path the prior log was moved to when it failed verification. */
  readonly quarantinedTo?: string;
}

/**
 * Append a trust receipt for `workspaceRoot`, written atomically (tmp + rename, 0600). FAIL-CLOSED
 * on tamper: an unverifiable log is QUARANTINED to `decisions.json.corrupt-<ts>` (not laundered into
 * a fresh chain) and the new receipt starts a clean log carrying a visible quarantine notice.
 *
 * F29 — the whole read → append → write runs under an exclusive cross-process lock
 * (`decisions.json.lock`, see directory-trust-lock.ts). The store is machine-global: without the lock
 * two launches that read the same entries each renamed in their own one-entry-longer copy and the
 * last one won (measured: 10 of 61 receipts survived 20 concurrent writers), and on a fresh Omega
 * home each also minted its own HMAC key, so the log read as TAMPERED. Key creation and quarantine
 * are inside the lock for that reason. Throws `FileLockTimeoutError` when a live holder keeps the lock
 * past the wait budget; the caller that holds the decision in hand (`adoptDirectoryTrustDecision`)
 * still applies it.
 */
export function recordDirectoryTrustDecision(input: RecordDirectoryTrustInput): RecordDirectoryTrustResult {
  const env = input.env ?? process.env;
  const file = directoryTrustStorePath(env);
  ensureTrustStoreDir(path.dirname(file));
  return withFileLock(`${file}.lock`, () => appendTrustReceipt(input, env));
}

/** The store directory: created 0700. One an older build created wider (0755) loses its group/other
 *  bits; the owner's own bits are left alone, so an operator who made it read-only keeps it that way. */
function ensureTrustStoreDir(dir: string): void {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  try {
    const mode = statSync(dir).mode & 0o777;
    if ((mode & 0o077) !== 0) chmodSync(dir, mode & 0o700);
  } catch {
    // best-effort: not ours to change (a shared home); the files inside stay 0600 either way
  }
}

/** The read-modify-write itself. Caller holds the store lock. */
function appendTrustReceipt(input: RecordDirectoryTrustInput, env: NodeJS.ProcessEnv): RecordDirectoryTrustResult {
  const now = input.now ?? (() => new Date());
  const dir = resolveDirectoryKey(input.workspaceRoot);
  const log = loadDirectoryTrustLog(env);
  const base = log.chainOk ? [...log.entries] : [];
  const notices = [...(log.quarantined ?? [])];
  let quarantinedTo: string | undefined;
  if (!log.chainOk && existsSync(directoryTrustStorePath(env))) {
    quarantinedTo = quarantineTrustStore(env, now());
    notices.push({ file: quarantinedTo, at: now().toISOString() });
  }
  const key = loadOrCreateTrustKey(env);
  const seq = base.reduce((max, entry) => Math.max(max, entry.seq), 0) + 1;
  const unhashed: Omit<DirectoryTrustEntry, "hash"> = {
    seq,
    dir,
    gitRoot: input.gitRoot ?? "",
    decision: input.decision,
    contractVersion: input.contractVersion ?? TRUST_CONTRACT_VERSION,
    at: now().toISOString(),
    sessionId: input.sessionId,
    prevHash: base.length > 0 ? (base[base.length - 1] as DirectoryTrustEntry).hash : GENESIS_HASH
  };
  const entry: DirectoryTrustEntry = { ...unhashed, hash: entryHash(key, unhashed) };
  writeTrustLog(env, [...base, entry], notices);
  return {
    entry,
    posture: entry.decision === "trusted" ? "full" : "reduced",
    ...(quarantinedTo !== undefined ? { quarantinedTo } : {})
  };
}

/** Move the unverified store aside (never overwrite an earlier quarantine); home-relative result. */
function quarantineTrustStore(env: NodeJS.ProcessEnv, at: Date): string {
  const file = directoryTrustStorePath(env);
  const stamp = at.toISOString().replace(/[:.]/g, "-");
  let target = `${file}.corrupt-${stamp}`;
  let attempt = 1;
  while (existsSync(target)) {
    target = `${file}.corrupt-${stamp}-${attempt}`;
    attempt += 1;
  }
  renameSync(file, target);
  return path.relative(connectHomeDir(env), target);
}

function writeTrustLog(
  env: NodeJS.ProcessEnv,
  entries: readonly DirectoryTrustEntry[],
  quarantined: readonly DirectoryTrustQuarantine[]
): void {
  const file = directoryTrustStorePath(env);
  mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  writeFileAtomic(file, `${JSON.stringify({
    protocol: DIRECTORY_TRUST_PROTOCOL,
    ...(quarantined.length > 0 ? { quarantined } : {}),
    entries
  }, null, 2)}\n`);
}

export type AdoptDirectoryTrustResult =
  | { readonly decision: DirectoryTrustDecision; readonly recorded: true; readonly receipt: RecordDirectoryTrustResult }
  | { readonly decision: DirectoryTrustDecision; readonly recorded: false; readonly error: string };

/**
 * The operator just decided — on argv, or on the card with remember on. Hold the decision IN HAND for
 * this process first, then write its receipt. Never throws: a write that fails leaves the decision
 * applying to this process (see `resolveDirectoryTrust`) and returns why it was not saved, so the
 * caller can say so once. With `holdDirectoryTrustForSession` (a choice saved nowhere) it is one of the
 * two ways a decision becomes in-hand, and both are only called with operator input.
 */
export function adoptDirectoryTrustDecision(input: RecordDirectoryTrustInput): AdoptDirectoryTrustResult {
  const env = input.env ?? process.env;
  const storePath = directoryTrustStorePath(env);
  const directoryKey = resolveDirectoryKey(input.workspaceRoot);
  const at = (input.now ?? (() => new Date()))().toISOString();
  holdTrustDecisionInHand(storePath, directoryKey, { decision: input.decision, at, recorded: false });
  try {
    const receipt = recordDirectoryTrustDecision({ ...input, env });
    holdTrustDecisionInHand(storePath, directoryKey, { decision: input.decision, at: receipt.entry.at, recorded: true });
    return { decision: input.decision, recorded: true, receipt };
  } catch (error) {
    return { decision: input.decision, recorded: false, error: describeTrustPersistFailure(error) };
  }
}

/** One short, plain clause naming why a receipt was not written — no errno, no absolute path (the
 *  transcript is not a stack trace). */
export function describeTrustPersistFailure(error: unknown): string {
  if (error instanceof FileLockTimeoutError) {
    return "another Omega process kept the trust log locked";
  }
  switch ((error as NodeJS.ErrnoException | undefined)?.code) {
    case "EACCES":
    case "EPERM":
      return "no permission to write the trust log";
    case "EROFS":
      return "the trust log is on a read-only disk";
    case "ENOSPC":
    case "EDQUOT":
      return "the disk is full";
    case "EEXIST":
    case "ENOTDIR":
      return "the trust log's folder is not a directory";
    default:
      return "the trust log could not be written";
  }
}

/** Shown once when a decision applies to this session but its receipt could not be written. */
export function directoryTrustUnsavedNote(decision: DirectoryTrustDecision, reason: string): string {
  const applied = decision === "trusted" ? "Directory trusted for this session" : "Running untrusted for this session";
  return `${applied} — the decision could not be saved (${reason}), so the next launch here asks again.`;
}

/** TUI-B08 (X15) — Esc on the launch card: `reduced` is held for this session only, and nothing is saved. */
export const DIRECTORY_TRUST_LATER_NOTE =
  "Decide later: this session runs reduced (nothing saved). The next launch here asks again; /trust decides it.";

/**
 * TUI-B08 (X15) — a choice made with "remember" off: it applies now and is not saved. `saved` is the directory's saved
 * decision, if any ({@link savedDirectoryTrustDecision}): the next launch uses it instead of asking.
 */
export function directoryTrustSessionNote(decision: DirectoryTrustDecision, saved?: DirectoryTrustDecision): string {
  const now = decision === "trusted" ? "Directory trusted for this session (nothing saved)." : "Running reduced for this session (nothing saved).";
  return saved === undefined
    ? `${now} The next launch here asks again; /trust can save it.`
    : `${now} The next launch here uses the saved choice, ${saved}; /trust can change it.`;
}

/**
 * TUI-B08 (X15) — the one line a session shows while its directory's posture keeps instruction files out of the
 * prompt: `AGENTS.md not loaded (directory not trusted) · /trust`. `files` are the withheld files in discovery
 * order; `fix` is what changes it on this surface (`/trust` in the full-screen chat). Undefined when nothing
 * was withheld, so a reduced directory with no instruction files prints nothing here. Past five names it counts the rest.
 */
export function directoryTrustWithheldLine(files: readonly string[], fix: string): string | undefined {
  return files.length === 0 ? undefined : `${files.slice(0, 5).join(", ")}${files.length > 5 ? ` and ${files.length - 5} more` : ""} not loaded (directory not trusted) · ${fix}`;
}

/**
 * TUI-B08 — one line for the `/trust` card saying what applies now (pure; the caller resolved it). `saved` is the
 * directory's saved decision under a session-only one ({@link savedDirectoryTrustDecision}).
 */
export function describeDirectoryTrustNow(resolution: DirectoryTrustResolution, saved?: DirectoryTrustDecision): string {
  if (!resolution.chainOk) return "reduced — the trust log failed verification, so every directory runs reduced until you decide";
  if (resolution.decision === undefined) return "not decided — runs reduced: its instruction files, agents, skills and saved approvals wait for a decision";
  if (resolution.inHand === true) {
    return saved === undefined
      ? `${resolution.decision} for this session (not saved; the next launch asks again)`
      : `${resolution.decision} for this session (not saved; the next launch uses the saved choice, ${saved})`;
  }
  return `${resolution.decision} (saved ${resolution.decidedAt ?? "earlier"})`;
}

/**
 * TUI-B08 — the directory's SAVED decision: the latest verified receipt for it, ignoring anything this process holds
 * in hand. Undefined when nothing is saved or the log fails verification. It is what the next launch here will use.
 */
export function savedDirectoryTrustDecision(input: { readonly workspaceRoot: string; readonly env?: NodeJS.ProcessEnv }): DirectoryTrustDecision | undefined {
  const log = loadDirectoryTrustLog(input.env ?? process.env);
  if (!log.chainOk) return undefined;
  const keys = new Set(directoryTrustLookupKeys(input.workspaceRoot));
  let saved: DirectoryTrustDecision | undefined;
  for (const entry of log.entries) {
    if (keys.has(entry.dir)) saved = entry.decision;
  }
  return saved;
}

/**
 * The instruction files, and a repo setup note, a project-instruction status lists as withheld by directory trust (`project-instructions.ts`
 * records them, `included: false`, with the `omittedReason` "not trusted").
 */
export function directoryTrustWithheldFiles(status: {
  readonly sources: readonly { readonly kind: string; readonly title: string; readonly included: boolean; readonly omittedReason?: string }[];
}): readonly string[] {
  return status.sources
    .filter((source) => (source.kind === "file" || source.kind === "setup-config") && !source.included && source.omittedReason === "not trusted")
    .map((source) => source.title);
}

/**
 * TUI-B08 (X15) — apply a decision to THIS process only and write nothing: a choice made with "remember" off, and
 * the posture `/trust reset` keeps, and Esc on the launch card (`reduced`, unsaved). It is held in
 * hand as unsaved (`recorded: false`), so `resolveDirectoryTrust` answers with it now (over an older store entry
 * too), and the next launch, which holds nothing, finds the directory as the store left it and asks again when
 * that is undecided. Only operator input calls this: the card's gestures and `/trust`.
 */
export function holdDirectoryTrustForSession(input: {
  readonly workspaceRoot: string;
  readonly decision: DirectoryTrustDecision;
  readonly env?: NodeJS.ProcessEnv;
  readonly now?: () => Date;
}): DirectoryTrustDecision {
  const env = input.env ?? process.env;
  const at = (input.now ?? (() => new Date()))().toISOString();
  holdTrustDecisionInHand(directoryTrustStorePath(env), resolveDirectoryKey(input.workspaceRoot), { decision: input.decision, at, recorded: false });
  return input.decision;
}

export type ForgetDirectoryTrustResult =
  /**
   * The directory's saved receipts were removed. `decision` was the latest of them (`trusted`: a saved `reduced` is
   * refused); `session` is what this session keeps (its own session-only choice, else `decision`), held, unsaved.
   */
  | { readonly outcome: "forgotten"; readonly decision: DirectoryTrustDecision; readonly session: DirectoryTrustDecision; readonly removed: number }
  /** Nothing was saved for this directory; nothing was written. */
  | { readonly outcome: "nothing-saved" }
  /** Not changed: the log failed verification, the directory is saved `reduced`, or the write failed. */
  | { readonly outcome: "refused"; readonly reason: string };

/**
 * TUI-B08 (X15) — `/trust reset`: forget a saved `trusted` for this directory, so the next launch here asks again.
 *
 * The log is append-only for a reason (a later entry wins), and there is no "undecided" receipt: a third value
 * would read as damage to an older build sharing this Omega home and quarantine every directory's decision. So
 * this rewrites the chain without the directory's entries under every spelling realpath maps to it (a symlink route,
 * a folded letter case), under the same lock as a write, and re-signs the rest with this machine's key, keeping fields.
 * Refused, writing nothing: a log that does not verify (re-signing it would launder a tampered chain), and a saved
 * `reduced` under any such spelling: an older Omega build sharing this Omega home reads an undecided directory as
 * trusted, so forgetting a saved `reduced` would widen the directory for it. `/trust` changes the saved choice.
 * The session keeps its posture: what applied a moment ago (a session-only choice, else the forgotten decision) is
 * held in hand, unsaved ({@link holdDirectoryTrustForSession}), so a reset does not change a running session. Other
 * sessions in the directory read the store on their next tool call and find it undecided, which is reduced.
 */
export function forgetDirectoryTrustDecision(input: {
  readonly workspaceRoot: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly now?: () => Date;
}): ForgetDirectoryTrustResult {
  const env = input.env ?? process.env;
  const file = directoryTrustStorePath(env);
  try {
    ensureTrustStoreDir(path.dirname(file));
    return withFileLock(`${file}.lock`, (): ForgetDirectoryTrustResult => {
      const log = loadDirectoryTrustLog(env);
      if (!log.chainOk) {
        return { outcome: "refused", reason: brokenLogForgetRefusal(resolveDirectoryTrust({ workspaceRoot: input.workspaceRoot, env })) };
      }
      const { mine, savedReduced } = savedReceiptsForDirectory(log.entries, input.workspaceRoot);
      const last = mine[mine.length - 1];
      if (last === undefined) {
        return { outcome: "nothing-saved" };
      }
      if (savedReduced) return { outcome: "refused", reason: DIRECTORY_TRUST_FORGET_REDUCED_REFUSAL };
      const session = resolveDirectoryTrust({ workspaceRoot: input.workspaceRoot, env }).decision ?? last.decision;
      holdDirectoryTrustForSession({ workspaceRoot: input.workspaceRoot, decision: session, env, ...(input.now !== undefined ? { now: input.now } : {}) });
      const key = loadOrCreateTrustKey(env);
      const kept: DirectoryTrustEntry[] = [];
      for (const entry of log.entries) {
        if (mine.includes(entry)) continue;
        const { hash: _old, ...rest } = entry;
        const unhashed: Omit<DirectoryTrustEntry, "hash"> = { ...rest, prevHash: kept.length > 0 ? (kept[kept.length - 1] as DirectoryTrustEntry).hash : GENESIS_HASH };
        kept.push({ ...unhashed, hash: entryHash(key, unhashed) });
      }
      if (kept.length > 0) {
        writeTrustLog(env, kept, log.quarantined ?? []);
      } else {
        // An EMPTY store next to a key reads as a deleted log (`emptyStoreIsFreshInstall`), which would fail every
        // directory closed and quarantine the file on the next write. With no decision left anywhere, the honest
        // state is the one a machine that never decided is in: no store and no key.
        rmSync(file, { force: true });
        rmSync(directoryTrustKeyPath(env), { force: true });
      }
      return { outcome: "forgotten", decision: last.decision, session, removed: mine.length };
    });
  } catch (error) {
    return { outcome: "refused", reason: describeTrustPersistFailure(error) };
  }
}

/** 0600 tmp-file + rename so a crash mid-write can never leave a truncated store/key behind. */
function writeFileAtomic(file: string, content: string): void {
  const tmp = `${file}.tmp-${process.pid.toString(36)}`;
  writeFileSync(tmp, content, { mode: 0o600 });
  try {
    chmodSync(tmp, 0o600); // `mode` only applies on create; enforce on rewrite of a leftover tmp too
  } catch {
    // best-effort: the write itself succeeded; permissions stay whatever the platform allows
  }
  renameSync(tmp, file);
}

// ── The ceremony copy (pure data → thin Ink shell + unit-tested) ─────────────────────────────────

/** The threat model, named in the ceremony. Each line is what an untrusted directory can do TO you. */
export const DIRECTORY_TRUST_THREAT_MODEL: readonly string[] = [
  "Prompt injection: a README, CLAUDE.md, or source file here can carry instructions written to steer the model — not to help you.",
  "Git-root escalation: trust follows the git repository, which can reach above this folder (or sit at your home directory), pulling far more files into scope than you opened."
] as const;

/** The gate-policy contract — what stays in force regardless of your choice. Every line is a protection
 *  this build ENFORCES today (no promises): the approval gate always asks for risky shell + deletes
 *  (approval-gate.ts) and repo-committed approval rules can't self-validate (approval-rules.ts). */
export const DIRECTORY_TRUST_GATE_POLICY: readonly string[] = [
  "Risky shell commands and every file deletion always ask before running — in every posture.",
  "Approval rules committed to a repo cannot unlock actions on your machine: they are validated with a key stored outside the workspace in Omega home, so a shipped rules file is inert.",
  "Your decision is recorded per-directory in a tamper-evident receipt chain, out of tree — a cloned repo can never pre-approve itself."
] as const;

/** Shown after choosing "run reduced" (untrusted) — honest about what that means today. */
export const DIRECTORY_TRUST_REDUCED_NOTE =
  "Running untrusted — recorded. Omega treats this directory's files as untrusted input: commands and network tools ask before they run, and the approval gates above stay in force. To trust it later: omega permissions trust-directory trusted.";

/** Shown after choosing "trust" — honest: trust is RECORDED and queryable, not a blanket auto-approve. */
export const DIRECTORY_TRUST_TRUSTED_NOTE =
  "Directory trusted — recorded. The approval gates above still apply; the decision is now on record for tools that scope to trusted directories.";

/** The git-root escalation assessment for one directory (pure). */
export interface GitRootEscalation {
  readonly gitRoot?: string;
  /** True when the repo scope is broader/riskier than the opened directory. */
  readonly escalated: boolean;
  /** Present when `escalated`: why the scope is broad (shown in the ceremony). */
  readonly reason?: string;
  /** A one-line, always-safe description of the trust scope. */
  readonly scopeNote: string;
}

/** Assess whether a directory's git root escalates the trust scope. Pure: the caller passes the
 *  already-resolved `gitRoot` (via {@link resolveGitRoot}) and `homeDir`, so it is fully testable. */
export function assessGitRootEscalation(input: {
  readonly workspaceRoot: string;
  readonly gitRoot?: string;
  readonly homeDir: string;
}): GitRootEscalation {
  // All three go through the SAME canonicalization. `dir` is the trust key (realpath since round 4)
  // and the two below are compared against it — `gitRoot === home`, and `isAncestor(gitRoot, dir)`,
  // which is a string-prefix test. Resolving one side and not the others would make a symlinked cwd
  // misreport the escalation the ceremony prints, in exactly the case the canonical key just fixed.
  // (`git rev-parse --show-toplevel` already returns a realpath in practice; an INJECTED `runGit` —
  // the tests' seam — does not have to, which is why this normalizes rather than assumes.)
  const dir = resolveDirectoryKey(input.workspaceRoot);
  const gitRoot = input.gitRoot !== undefined && input.gitRoot.length > 0 ? resolveDirectoryKey(input.gitRoot) : undefined;
  if (gitRoot === undefined) {
    return { escalated: false, scopeNote: "Not a git repository — trust applies to this directory only." };
  }
  const home = resolveDirectoryKey(input.homeDir);
  const fsRoot = path.parse(dir).root;
  if (gitRoot === home || gitRoot === fsRoot) {
    return {
      gitRoot,
      escalated: true,
      reason: gitRoot === fsRoot
        ? `The git repository is rooted at the filesystem root (${gitRoot}) — an unusually broad trust scope.`
        : `The git repository is rooted at your home directory (${gitRoot}) — every file under it would be in scope.`,
      scopeNote: `Trust scope: the whole repository at ${gitRoot}.`
    };
  }
  if (gitRoot !== dir && isAncestor(gitRoot, dir)) {
    return {
      gitRoot,
      escalated: true,
      reason: `The git repository extends above this folder — its root is ${gitRoot}, so files anywhere in it are in scope.`,
      scopeNote: `Trust scope: the whole repository at ${gitRoot}.`
    };
  }
  return { gitRoot, escalated: false, scopeNote: `Trust scope: this repository (${gitRoot}).` };
}

/** True when `ancestor` is a strict parent directory of `child` (both already absolute). */
function isAncestor(ancestor: string, child: string): boolean {
  const rel = path.relative(ancestor, child);
  return rel.length > 0 && !rel.startsWith("..") && !path.isAbsolute(rel);
}

/** Git-root resolution dependency (injectable so tests never spawn git). */
export interface GitRootDeps {
  readonly runGit: (workspaceRoot: string) => string | undefined;
}

/** Async git-root resolution dependency (injectable so tests never spawn git). */
export interface AsyncGitRootDeps {
  readonly runGit: (workspaceRoot: string) => Promise<string | undefined>;
}

/** Resolve the git repository root for `workspaceRoot`, fail-soft (undefined outside a repo / on error). */
export function resolveGitRoot(workspaceRoot: string, deps?: GitRootDeps): string | undefined {
  const run = deps?.runGit ?? defaultRunGit;
  const out = run(workspaceRoot);
  return out !== undefined && out.length > 0 ? out : undefined;
}

/** Resolve the git repository root without blocking the TUI launch on a child-process wait. */
export async function resolveGitRootAsync(
  workspaceRoot: string,
  deps?: AsyncGitRootDeps,
): Promise<string | undefined> {
  const run = deps?.runGit ?? defaultRunGitAsync;
  try {
    const out = await run(workspaceRoot);
    const trimmed = out?.trim();
    return trimmed === undefined || trimmed.length === 0 ? undefined : trimmed;
  } catch {
    return undefined;
  }
}

function defaultRunGit(workspaceRoot: string): string | undefined {
  try {
    const out = execFileSync("git", ["rev-parse", "--show-toplevel"], {
      cwd: workspaceRoot,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 1_000
    }).trim();
    return out.length > 0 ? out : undefined;
  } catch {
    return undefined;
  }
}

function defaultRunGitAsync(workspaceRoot: string): Promise<string | undefined> {
  return new Promise((resolve) => {
    execFile(
      "git",
      ["rev-parse", "--show-toplevel"],
      {
        cwd: workspaceRoot,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
        timeout: 1_000,
      },
      (error, stdout) => resolve(error === null && typeof stdout === "string" ? stdout : undefined),
    );
  });
}

/** The fully-resolved ceremony the {@link TrustPrompt} renders (pure projection). */
export interface TrustCeremonyModel {
  /** The absolute directory being decided. */
  readonly directory: string;
  readonly escalation: GitRootEscalation;
  readonly threatModel: readonly string[];
  readonly gatePolicy: readonly string[];
  readonly contractVersion: string;
}

/** Fold the directory + git assessment + copy into the renderable ceremony model (pure). */
export function buildTrustCeremony(input: {
  readonly workspaceRoot: string;
  readonly gitRoot?: string;
  readonly homeDir?: string;
}): TrustCeremonyModel {
  const escalation = assessGitRootEscalation({
    workspaceRoot: input.workspaceRoot,
    ...(input.gitRoot !== undefined ? { gitRoot: input.gitRoot } : {}),
    homeDir: input.homeDir ?? homedir()
  });
  return {
    directory: resolveDirectoryKey(input.workspaceRoot),
    escalation,
    threatModel: DIRECTORY_TRUST_THREAT_MODEL,
    gatePolicy: DIRECTORY_TRUST_GATE_POLICY,
    contractVersion: TRUST_CONTRACT_VERSION
  };
}

/**
 * `/trust reset`'s view of one directory: every receipt for it under ANY spelling (the canonical
 * key, the raw `path.resolve` one, a legacy receipt keyed by a symlink route that resolves here, and a spelling the
 * file system folds to this directory, such as another letter case on a volume that ignores case), and whether a
 * launch through any of those spellings reads `reduced`: `resolveDirectoryTrust` there takes the latest entry keyed
 * by one of that spelling's `directoryTrustLookupKeys`.
 */
function savedReceiptsForDirectory(entries: readonly DirectoryTrustEntry[], workspaceRoot: string): {
  readonly mine: readonly DirectoryTrustEntry[];
  readonly savedReduced: boolean;
} {
  const canonical = resolveDirectoryKey(workspaceRoot);
  const onDisk = onDiskDirectoryIdentity(workspaceRoot);
  const keys = new Set(directoryTrustLookupKeys(workspaceRoot));
  const mine = entries.filter((entry) => keys.has(entry.dir) || resolveDirectoryKey(entry.dir) === canonical || onDiskDirectoryIdentity(entry.dir) === onDisk);
  const spellings = new Set([...keys, ...mine.map((entry) => entry.dir)]);
  const savedReduced = [...spellings].some((spelling) => {
    const launchKeys = new Set(directoryTrustLookupKeys(spelling));
    const route = entries.filter((entry) => launchKeys.has(entry.dir));
    return route[route.length - 1]?.decision === "reduced";
  });
  return { mine, savedReduced };
}

/**
 * The directory's spelling as the file system stores it: `realpathSync.native`, which also folds letter case where
 * the volume ignores it (macOS's default), unlike `realpathSync`, which keeps the case it was given. `path.resolve`
 * when it cannot be read. Used only to MATCH a directory's receipts for `/trust reset`, never as a store key.
 */
function onDiskDirectoryIdentity(dir: string): string {
  const resolved = path.resolve(dir);
  try {
    return realpathSync.native(resolved);
  } catch {
    return resolved;
  }
}

/**
 * Lead ruling 307 — why `/trust reset` keeps a saved `reduced`: this build reads an undecided directory as reduced,
 * but an older Omega build sharing this Omega home reads it as trusted, so forgetting a saved `reduced` would hand
 * that build the directory's saved approvals and instruction files.
 */
export const DIRECTORY_TRUST_FORGET_REDUCED_REFUSAL =
  "this directory is saved reduced, and forgetting that would make it undecided, which an older Omega build reads as trusted; /trust changes the saved choice";

/**
 * The `/trust reset` refusal over a log that fails verification. It names this session's posture when the session holds
 * a choice in hand (`resolveDirectoryTrust` answers with it over the damaged log), which it would otherwise misstate.
 * Other sessions are named by what decides theirs: one that holds no choice of its own runs reduced, in any directory;
 * one that does (another process that answered its card over the same log) keeps that choice.
 */
function brokenLogForgetRefusal(now: DirectoryTrustResolution): string {
  return now.inHand === true && now.decision !== undefined
    ? `the trust log failed verification, so nothing saved can be forgotten; this session stays ${now.decision} (this session only), and every session without a choice of its own runs reduced, in every directory; save a choice on /trust to start a new log`
    : "the trust log failed verification, so every directory already runs reduced; save a choice on /trust to start a new log";
}

/*
 * CORE/SEAM DELTA (for the lead) — the consumers that make "reduced" bite read `directoryTrustAllowsRelaxations`
 * (or `directoryTrustAutoApprovalGate`), not `resolveDirectoryTrust` or `directoryTrustPosture` directly:
 *   1. src/chat/approval-gate.ts `approveTerminalCommand` — outside a trusted directory, skip the
 *      durable-approval-rule + session-prefix auto-approvals (re-prompt instead).
 *   2. The project-instruction/context loader and the chat config load — outside a trusted directory, keep
 *      untrusted project instruction files (CLAUDE.md/AGENTS.md) and the project config's setup text out of
 *      the system prompt. A directory with no decision is reduced; trusting it is what relaxes them.
 */
// P-POLL B2 close-out (R57-1): the key check above calls the RegExp method own-fields.ts captured at load.
import { regExpTest } from "../own-fields.js";
