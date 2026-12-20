import { execFile, execFileSync } from "node:child_process";

/**
 * Resolve the current git branch for the workspace, for the live HUD/statusline.
 *
 * Every reference terminal coding agent (Claude Code, Codex, Hermes, claw-code) surfaces the working
 * branch in its persistent status surface — it is one of the facts a developer checks constantly. Omega's
 * statusline rendered model/session/tokens/cost but not the branch; this closes that gap.
 *
 * Contract: fail-soft and cheap. Outside a git repo, when git is absent, or on any error we return
 * `undefined` so the caller simply omits the chip (never throws, never blocks the turn). Results are
 * memoized per workspace with a short TTL so the four per-turn statusline renders spawn `git` at most
 * once, while a mid-session branch switch (`/branch`, an external `git checkout`) is reflected on the
 * next turn rather than being pinned for the whole session.
 */

const BRANCH_CACHE_TTL_MS = 2_000;

interface BranchCacheEntry {
  readonly value: string | undefined;
  readonly at: number;
}

const branchCache = new Map<string, BranchCacheEntry>();

/** Default monotonic-ish clock; injectable for deterministic tests. */
function defaultNow(): number {
  return Date.now();
}

function readBranch(workspaceRoot: string): string | undefined {
  try {
    const out = execFileSync("git", ["rev-parse", "--abbrev-ref", "HEAD"], {
      cwd: workspaceRoot,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 1_000
    }).trim();
    if (out.length === 0) {
      return undefined;
    }
    // `--abbrev-ref HEAD` reports the literal "HEAD" when detached; surface that as a readable label.
    if (out === "HEAD") {
      try {
        const sha = execFileSync("git", ["rev-parse", "--short", "HEAD"], {
          cwd: workspaceRoot,
          encoding: "utf8",
          stdio: ["ignore", "pipe", "ignore"],
          timeout: 1_000
        }).trim();
        return sha.length > 0 ? `detached@${sha}` : "detached";
      } catch {
        return "detached";
      }
    }
    return out;
  } catch {
    return undefined;
  }
}

function runGitAsync(workspaceRoot: string, args: readonly string[]): Promise<string | undefined> {
  return new Promise((resolve) => {
    execFile(
      "git",
      args,
      {
        cwd: workspaceRoot,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
        timeout: 1_000,
      },
      (error, stdout) => resolve(error === null && typeof stdout === "string" ? stdout.trim() : undefined),
    );
  });
}

async function readBranchAsync(workspaceRoot: string): Promise<string | undefined> {
  try {
    const out = await runGitAsync(workspaceRoot, ["rev-parse", "--abbrev-ref", "HEAD"]);
    if (out === undefined || out.length === 0) return undefined;
    // `--abbrev-ref HEAD` reports the literal "HEAD" when detached; surface that as a readable label.
    if (out === "HEAD") {
      const sha = await runGitAsync(workspaceRoot, ["rev-parse", "--short", "HEAD"]);
      return sha === undefined || sha.length === 0 ? "detached" : `detached@${sha}`;
    }
    return out;
  } catch {
    return undefined;
  }
}

/**
 * Current branch label for `workspaceRoot`, or `undefined` when not determinable. Memoized with a short
 * TTL. `now`/`read` are injectable so tests can drive the cache without spawning a real process.
 */
export function currentGitBranch(
  workspaceRoot: string,
  now: () => number = defaultNow,
  read: (root: string) => string | undefined = readBranch
): string | undefined {
  const at = now();
  const cached = branchCache.get(workspaceRoot);
  if (cached !== undefined && at - cached.at < BRANCH_CACHE_TTL_MS) {
    return cached.value;
  }
  const value = read(workspaceRoot);
  branchCache.set(workspaceRoot, { value, at });
  return value;
}

/** Resolve the branch without blocking the TUI launch on a synchronous child-process wait. */
export async function currentGitBranchAsync(
  workspaceRoot: string,
  read: (root: string) => Promise<string | undefined> = readBranchAsync,
): Promise<string | undefined> {
  try {
    return await read(workspaceRoot);
  } catch {
    return undefined;
  }
}

/** Clear the branch cache. Test-only seam. */
export function resetGitBranchCacheForTests(): void {
  branchCache.clear();
}
