/**
 * Before `gh pr merge`: does this pull request still build on the main it is about to land on?
 * (INV-3386)
 *
 * main requires `check` to pass but not that a branch is up to date with main, so two pull
 * requests that each passed can still break main together. This command merges the head into
 * the latest origin/main in a throwaway worktree under the system temp directory, runs the cheap
 * checks there (typecheck, lint, arch) and prints the two commits it verified:
 *
 *   npm run merge-check                 the current branch's HEAD
 *   npm run merge-check -- 1607         pull request 1607's head (refs/pull/1607/head on origin)
 *   npm run merge-check -- some-branch  a local branch, or origin's branch of that name
 *
 * It never touches the caller's checkout, index or branch: everything happens in the temporary
 * worktree, which is removed on success, on failure and on Ctrl-C. The full test suite is not
 * run here; CI ran it on the branch.
 */

import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

export const DEFAULT_CHECKS = [
  ["npm", "run", "typecheck"],
  ["npm", "run", "lint"],
  ["npm", "run", "arch"],
];

/** A throwaway merge commit: a fixed identity, no signing, so the caller's config cannot stop it. */
const MERGE_IDENTITY = ["-c", "user.name=merge-check", "-c", "user.email=merge-check@localhost", "-c", "commit.gpgsign=false"];

function git(cwd, args) {
  return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}

function tryGit(cwd, args) {
  try {
    return { ok: true, out: git(cwd, args) };
  } catch (error) {
    return { ok: false, out: `${error.stderr ?? ""}${error.stdout ?? ""}`.trim() || error.message };
  }
}

/** The commit to merge: HEAD by default, a pull request number, or a branch (local first, then origin's). */
function resolveHead(root, target) {
  if (!target) return { sha: git(root, ["rev-parse", "HEAD"]), label: "HEAD" };
  if (/^\d+$/.test(target)) {
    const fetched = tryGit(root, ["fetch", "--quiet", "origin", `refs/pull/${target}/head`]);
    if (!fetched.ok) throw new Error(`could not fetch pull request ${target} from origin: ${fetched.out}`);
    return { sha: git(root, ["rev-parse", "FETCH_HEAD"]), label: `pull request ${target}` };
  }
  const local = tryGit(root, ["rev-parse", "--verify", "--quiet", `refs/heads/${target}^{commit}`]);
  if (local.ok && local.out) return { sha: local.out, label: `branch ${target}` };
  const fetched = tryGit(root, ["fetch", "--quiet", "origin", `refs/heads/${target}`]);
  if (!fetched.ok) throw new Error(`no local branch ${target}, and origin has none either: ${fetched.out}`);
  return { sha: git(root, ["rev-parse", "FETCH_HEAD"]), label: `origin's branch ${target}` };
}

/**
 * Gives the merged tree dependencies: a link to an existing checkout's node_modules when that
 * checkout's lockfile is the merged one, otherwise `npm ci`. Returns a description for the log.
 */
export function prepareDependencies({ tree, candidates }) {
  const lock = existsSync(join(tree, "package-lock.json")) ? readFileSync(join(tree, "package-lock.json"), "utf8") : null;
  for (const checkout of candidates) {
    const modules = join(checkout, "node_modules");
    const theirLock = join(checkout, "package-lock.json");
    if (!existsSync(modules) || !existsSync(theirLock)) continue;
    if (lock !== null && readFileSync(theirLock, "utf8") !== lock) continue;
    symlinkSync(modules, join(tree, "node_modules"), "dir");
    return `linked ${modules}`;
  }
  const run = spawnSync("npm", ["ci", "--ignore-scripts", "--no-audit", "--no-fund"], { cwd: tree, stdio: ["ignore", 2, 2] });
  if (run.status !== 0) throw new Error("npm ci failed in the merged tree");
  return "installed with npm ci (no checkout had node_modules for this lockfile)";
}

/**
 * Runs the whole check. Returns { code, main, head, conflicts? }. `checks`, `prepare`, `scratchRoot`
 * and the two writers are injectable so the tests need neither a real typecheck nor a real install.
 */
export function mergeCheck({
  cwd = process.cwd(),
  target,
  checks = DEFAULT_CHECKS,
  prepare = prepareDependencies,
  scratchRoot = tmpdir(),
  out = line => console.log(line),
  err = line => console.error(line),
} = {}) {
  const root = git(cwd, ["rev-parse", "--show-toplevel"]);
  const fetched = tryGit(root, ["fetch", "--quiet", "origin", "main"]);
  if (!fetched.ok) {
    err(`[merge-check] could not fetch origin main: ${fetched.out}`);
    return { code: 2 };
  }
  const main = git(root, ["rev-parse", "refs/remotes/origin/main^{commit}"]);
  let head;
  try {
    head = resolveHead(root, target);
  } catch (error) {
    err(`[merge-check] ${error.message}`);
    return { code: 2 };
  }
  if (!target && git(root, ["status", "--porcelain", "--untracked-files=no"])) {
    err("[merge-check] note: uncommitted changes are not part of the check; it merges the committed HEAD");
  }
  err(`[merge-check] merging ${head.label} ${head.sha} into origin/main ${main}`);

  const scratch = mkdtempSync(join(scratchRoot, "merge-check-"));
  const tree = join(scratch, "tree");
  let cleaned = false;
  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    tryGit(root, ["worktree", "remove", "--force", tree]);
    rmSync(scratch, { recursive: true, force: true });
    tryGit(root, ["worktree", "prune"]);
  };
  const onSignal = signal => {
    cleanup();
    process.exit(signal === "SIGINT" ? 130 : 143);
  };
  process.once("SIGINT", onSignal);
  process.once("SIGTERM", onSignal);

  try {
    const added = tryGit(root, ["worktree", "add", "--quiet", "--detach", tree, main]);
    if (!added.ok) {
      err(`[merge-check] could not create the temporary worktree: ${added.out}`);
      return { code: 2, main, head: head.sha };
    }
    const merged = tryGit(tree, [...MERGE_IDENTITY, "merge", "--no-ff", "--no-edit", "--quiet", head.sha]);
    if (!merged.ok) {
      const conflicts = tryGit(tree, ["diff", "--name-only", "--diff-filter=U"]).out.split("\n").filter(Boolean);
      if (conflicts.length) {
        err(`[merge-check] ${head.label} conflicts with origin/main in ${conflicts.length} file(s):`);
        for (const file of conflicts) err(`  ${file}`);
      } else {
        err(`[merge-check] the merge failed: ${merged.out}`);
      }
      return { code: 1, main, head: head.sha, conflicts };
    }

    const candidates = [root, dirname(resolve(root, git(root, ["rev-parse", "--git-common-dir"])))];
    try {
      err(`[merge-check] dependencies: ${prepare({ tree, candidates: [...new Set(candidates)] })}`);
    } catch (error) {
      err(`[merge-check] ${error.message}`);
      return { code: 2, main, head: head.sha };
    }

    for (const [command, ...args] of checks) {
      err(`[merge-check] ${command} ${args.join(" ")}`);
      // Their output goes to stderr: stdout carries only the verdict line.
      const run = spawnSync(command, args, { cwd: tree, stdio: ["ignore", 2, 2] });
      if (run.status !== 0) {
        err(`[merge-check] failed on the merged tree: ${command} ${args.join(" ")} (exit ${run.status ?? run.signal})`);
        return { code: 1, main, head: head.sha };
      }
    }
    out(`verified main=${main} head=${head.sha}`);
    return { code: 0, main, head: head.sha };
  } finally {
    cleanup();
    process.removeListener("SIGINT", onSignal);
    process.removeListener("SIGTERM", onSignal);
  }
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  if (args.length > 1 || args[0]?.startsWith("-")) {
    console.error("usage: npm run merge-check [-- <pr-number|branch>]");
    process.exit(2);
  }
  process.exit(mergeCheck({ target: args[0] }).code);
}
