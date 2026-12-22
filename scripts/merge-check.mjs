/**
 * Before `gh pr merge`: does this pull request still build on the main it is about to land on?
 * (INV-3386)
 *
 * main requires `check` to pass but not that a branch is up to date with main, so two pull
 * requests that each passed can still break main together. This command merges the head into
 * origin's current main in a throwaway worktree under the system temp directory, installs the
 * dependencies there, runs the cheap checks (typecheck, lint, arch) and prints the two commits it
 * verified:
 *
 *   npm run merge-check                 the current branch's HEAD
 *   npm run merge-check -- 1607         pull request 1607's head (refs/pull/1607/head on origin)
 *   npm run merge-check -- some-branch  a local branch, or origin's branch of that name
 *
 * Main and the head are fetched in one fetch into refs of this run only (refs/merge-check/<id>/),
 * so neither the remote's configured refspec nor a concurrent fetch can hand it a stale commit;
 * from then on everything is by SHA. It never touches the caller's checkout, index or branch, or
 * any other worktree: the temporary worktree and the run's refs are removed on success, on failure
 * and on Ctrl-C. The full test suite is not run here; CI ran it on the branch.
 */

import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

/** The checks on the merged tree. arch compares baselines with main itself, not the caller's origin/main. */
export const defaultChecks = main => [
  ["npm", "run", "typecheck"],
  ["npm", "run", "lint"],
  ["npm", "run", "arch", "--", "--base", main],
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

/**
 * What to merge: HEAD by default, a pull request number, or a branch (local first, then origin's).
 * Returns the commit when it is already local, or the source ref to fetch alongside main.
 */
function headSource(root, target) {
  if (!target) return { sha: git(root, ["rev-parse", "HEAD"]), label: "HEAD" };
  if (/^\d+$/.test(target)) return { fetch: `refs/pull/${target}/head`, label: `pull request ${target}` };
  const local = tryGit(root, ["rev-parse", "--verify", "--quiet", `refs/heads/${target}^{commit}`]);
  if (local.ok && local.out) return { sha: local.out, label: `branch ${target}` };
  return { fetch: `refs/heads/${target}`, label: `origin's branch ${target}` };
}

/** The dependencies of the merged tree, from its own lockfile: a shared node_modules may not match it. */
export function installDependencies({ tree }) {
  const run = spawnSync("npm", ["ci", "--ignore-scripts", "--no-audit", "--no-fund"], { cwd: tree, stdio: ["ignore", 2, 2] });
  if (run.status !== 0) throw new Error(`npm ci failed in the merged tree (exit ${run.status ?? run.signal})`);
  return "npm ci --ignore-scripts";
}

/**
 * Runs the whole check. Returns { code, main, head, conflicts? }. `checks` (a function of main's
 * SHA), `prepare`, `scratchRoot` and the two writers are injectable so the tests need neither a
 * real typecheck nor a real install.
 */
export function mergeCheck({
  cwd = process.cwd(),
  target,
  checks = defaultChecks,
  prepare = installDependencies,
  scratchRoot = tmpdir(),
  out = line => console.log(line),
  err = line => console.error(line),
} = {}) {
  const root = git(cwd, ["rev-parse", "--show-toplevel"]);
  const id = `${process.pid}-${Date.now().toString(36)}`;
  const refs = { main: `refs/merge-check/${id}/main`, head: `refs/merge-check/${id}/head` };
  const source = headSource(root, target);

  const scratch = mkdtempSync(join(scratchRoot, "merge-check-"));
  const tree = join(scratch, "tree");
  let adminDir;
  let cleaned = false;
  // Only what this run made: its worktree, its directory, its refs. Never `git worktree prune`,
  // which drops every other worktree whose path is unreachable at that moment.
  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    const removed = tryGit(root, ["worktree", "remove", "--force", tree]);
    rmSync(scratch, { recursive: true, force: true });
    if (!removed.ok && adminDir) rmSync(adminDir, { recursive: true, force: true });
    for (const ref of Object.values(refs)) tryGit(root, ["update-ref", "-d", ref]);
  };
  const onSignal = signal => {
    cleanup();
    process.exit(signal === "SIGINT" ? 130 : 143);
  };
  process.once("SIGINT", onSignal);
  process.once("SIGTERM", onSignal);

  try {
    // One fetch, explicit destinations, no refmap: the configured refspec and FETCH_HEAD play no part.
    const refspecs = [`+refs/heads/main:${refs.main}`, ...(source.fetch ? [`+${source.fetch}:${refs.head}`] : [])];
    const fetched = tryGit(root, ["fetch", "--quiet", "--no-tags", "--no-write-fetch-head", "--refmap=", "origin", ...refspecs]);
    if (!fetched.ok) {
      err(`[merge-check] could not fetch origin main${source.fetch ? ` and ${source.label}` : ""}: ${fetched.out}`);
      return { code: 2 };
    }
    const main = git(root, ["rev-parse", `${refs.main}^{commit}`]);
    const head = source.sha ?? git(root, ["rev-parse", `${refs.head}^{commit}`]);
    if (!target && git(root, ["status", "--porcelain", "--untracked-files=no"])) {
      err("[merge-check] note: uncommitted changes are not part of the check; it merges the committed HEAD");
    }
    err(`[merge-check] merging ${source.label} ${head} into origin's main ${main}`);

    const added = tryGit(root, ["worktree", "add", "--quiet", "--detach", tree, main]);
    if (!added.ok) {
      err(`[merge-check] could not create the temporary worktree: ${added.out}`);
      return { code: 2, main, head };
    }
    adminDir = resolve(tree, git(tree, ["rev-parse", "--git-dir"]));
    const merged = tryGit(tree, [...MERGE_IDENTITY, "merge", "--no-ff", "--no-edit", "--quiet", head]);
    if (!merged.ok) {
      const conflicts = tryGit(tree, ["diff", "--name-only", "--diff-filter=U"]).out.split("\n").filter(Boolean);
      if (conflicts.length) {
        err(`[merge-check] ${source.label} conflicts with main ${main} in ${conflicts.length} file(s):`);
        for (const file of conflicts) err(`  ${file}`);
      } else {
        err(`[merge-check] the merge failed: ${merged.out}`);
      }
      return { code: 1, main, head, conflicts };
    }

    try {
      err(`[merge-check] dependencies: ${prepare({ tree })}`);
    } catch (error) {
      err(`[merge-check] ${error.message}`);
      return { code: 2, main, head };
    }

    for (const [command, ...args] of checks(main)) {
      err(`[merge-check] ${command} ${args.join(" ")}`);
      // Their output goes to stderr: stdout carries only the verdict line.
      const run = spawnSync(command, args, { cwd: tree, stdio: ["ignore", 2, 2] });
      if (run.status !== 0) {
        err(`[merge-check] failed on the merged tree: ${command} ${args.join(" ")} (exit ${run.status ?? run.signal})`);
        return { code: 1, main, head };
      }
    }
    out(`verified main=${main} head=${head}`);
    return { code: 0, main, head };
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
