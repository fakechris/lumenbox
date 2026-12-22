/**
 * merge-check (INV-3386) on throwaway repositories: an origin with a main and a pull request ref,
 * and a caller's clone. The checks are small node commands, so no typecheck or install runs.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mergeCheck } from "./merge-check.mjs";

const IDENTITY = ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false"];
const git = (cwd, ...args) => execFileSync("git", [...IDENTITY, ...args], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

/** origin (bare) with main = base; a caller clone on branch `feature`; a writer clone to move main. */
function setup() {
  const dir = mkdtempSync(join(tmpdir(), "merge-check-test-"));
  const origin = join(dir, "origin.git");
  const writer = join(dir, "writer");
  const caller = join(dir, "caller");
  git(dir, "init", "-q", "--bare", "-b", "main", origin);
  git(dir, "clone", "-q", origin, writer);
  git(writer, "checkout", "-q", "-b", "main");
  writeFileSync(join(writer, "shared.txt"), "base\n");
  git(writer, "add", ".");
  git(writer, "commit", "-qm", "base");
  git(writer, "push", "-q", "origin", "main");
  git(dir, "clone", "-q", origin, caller);
  git(caller, "checkout", "-q", "-b", "feature");
  return { dir, origin, writer, caller };
}

function commit(repo, file, text) {
  writeFileSync(join(repo, file), text);
  git(repo, "add", ".");
  git(repo, "commit", "-qm", `write ${file}`);
  return git(repo, "rev-parse", "HEAD");
}

function moveMain(writer, file, text) {
  const sha = commit(writer, file, text);
  git(writer, "push", "-q", "origin", "main");
  return sha;
}

/** What must be the same before and after: the caller's branch, HEAD, index, worktrees, and no run refs left. */
function callerState(caller) {
  return {
    branch: git(caller, "symbolic-ref", "HEAD"),
    head: git(caller, "rev-parse", "HEAD"),
    status: git(caller, "status", "--porcelain"),
    worktrees: git(caller, "worktree", "list", "--porcelain"),
    runRefs: git(caller, "for-each-ref", "refs/merge-check/"),
  };
}

/** Runs merge-check with captured output and records each scratch directory it used. */
function run(caller, options = {}) {
  const out = [];
  const err = [];
  const trees = [];
  const scratchRoot = join(caller, "..", "scratch");
  mkdirSync(scratchRoot, { recursive: true });
  const result = mergeCheck({
    cwd: caller,
    scratchRoot,
    prepare: ({ tree }) => {
      trees.push(tree);
      return "none needed";
    },
    checks: () => [[process.execPath, "-e", "0"]],
    out: line => out.push(line),
    err: line => err.push(line),
    ...options,
  });
  return { ...result, out, err: err.join("\n"), trees, scratchLeft: readdirSync(scratchRoot) };
}

test("a text conflict fails, names the file, and leaves the caller as it was", () => {
  const { dir, writer, caller } = setup();
  try {
    moveMain(writer, "shared.txt", "main's line\n");
    commit(caller, "shared.txt", "feature's line\n");
    const before = callerState(caller);
    const result = run(caller);
    assert.equal(result.code, 1);
    assert.deepEqual(result.conflicts, ["shared.txt"]);
    assert.match(result.err, /conflicts with main [0-9a-f]{40} in 1 file\(s\):\n {2}shared\.txt/);
    assert.deepEqual(result.out, [], "no verdict line on a conflict");
    assert.deepEqual(callerState(caller), before);
    assert.deepEqual(result.scratchLeft, [], "the temporary worktree is removed after a conflict");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a merge that is clean but breaks a check fails: the two sides only break together", () => {
  const { dir, writer, caller } = setup();
  try {
    // Each side passes alone; the check fails only when both files are present, the way two
    // pull requests can each pass CI and still break main together.
    moveMain(writer, "one.txt", "1\n");
    commit(caller, "two.txt", "2\n");
    const bothPresent = 'const fs=require("fs");process.exit(fs.existsSync("one.txt")&&fs.existsSync("two.txt")?1:0)';
    const before = callerState(caller);
    let tree;
    const result = run(caller, {
      checks: () => [[process.execPath, "-e", "0"], [process.execPath, "-e", bothPresent]],
      prepare: ({ tree: t }) => {
        tree = t;
        assert.ok(existsSync(join(t, "one.txt")) && existsSync(join(t, "two.txt")), "the checks run on the merged tree");
        return "none needed";
      },
    });
    assert.equal(result.code, 1);
    assert.match(result.err, /failed on the merged tree/);
    assert.deepEqual(result.out, []);
    assert.equal(existsSync(tree), false, "the temporary worktree is removed after a failed check");
    assert.deepEqual(result.scratchLeft, []);
    assert.deepEqual(callerState(caller), before);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a clean merge whose checks pass prints the full main and head commits it verified", () => {
  const { dir, writer, caller } = setup();
  try {
    const main = moveMain(writer, "one.txt", "1\n");
    const head = commit(caller, "two.txt", "2\n");
    writeFileSync(join(caller, "uncommitted.txt"), "not part of it\n");
    git(caller, "add", "uncommitted.txt");
    const before = callerState(caller);
    const result = run(caller);
    assert.equal(result.code, 0, result.err);
    assert.deepEqual(result.out, [`verified main=${main} head=${head}`]);
    assert.match(result.err, /uncommitted changes are not part of the check/);
    assert.equal(existsSync(result.trees[0]), false, "the temporary worktree is removed after success");
    assert.deepEqual(result.scratchLeft, []);
    assert.deepEqual(callerState(caller), before, "branch, HEAD, staged change and worktree list untouched");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a pull request number merges origin's refs/pull/<n>/head, and a branch name works too", () => {
  const { dir, origin, writer, caller } = setup();
  try {
    const main = moveMain(writer, "one.txt", "1\n");
    git(writer, "checkout", "-q", "-b", "pr-branch", "HEAD~1");
    const prHead = commit(writer, "pr.txt", "pr\n");
    git(writer, "push", "-q", "origin", "pr-branch");
    git(origin, "update-ref", "refs/pull/42/head", prHead);
    const before = callerState(caller);

    const byNumber = run(caller, { target: "42" });
    assert.equal(byNumber.code, 0, byNumber.err);
    assert.deepEqual(byNumber.out, [`verified main=${main} head=${prHead}`]);

    const byBranch = run(caller, { target: "pr-branch" });
    assert.equal(byBranch.code, 0, byBranch.err);
    assert.deepEqual(byBranch.out, [`verified main=${main} head=${prHead}`]);

    const missing = run(caller, { target: "999" });
    assert.equal(missing.code, 2);
    assert.match(missing.err, /could not fetch origin main and pull request 999/);
    assert.deepEqual(callerState(caller), before);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("main is origin's main now, even when the remote's fetch refspec never covers main", () => {
  const { dir, writer, caller } = setup();
  try {
    // A narrowed clone: fetching updates only another branch, so origin/main stays where it was
    // and a plain `git fetch origin main` would leave it stale.
    git(caller, "config", "remote.origin.fetch", "+refs/heads/other:refs/remotes/origin/other");
    const staleMain = git(caller, "rev-parse", "refs/remotes/origin/main");
    const newMain = moveMain(writer, "shared.txt", "main's line\n");
    commit(caller, "shared.txt", "feature's line\n");
    const result = run(caller);
    assert.equal(result.code, 1, "the merge into the real main conflicts");
    assert.equal(result.main, newMain);
    assert.notEqual(result.main, staleMain);
    assert.deepEqual(result.conflicts, ["shared.txt"]);
    assert.match(result.err, new RegExp(`into origin's main ${newMain}`));
    assert.equal(git(caller, "rev-parse", "refs/remotes/origin/main"), staleMain, "the caller's tracking ref is not touched either");
    assert.equal(git(caller, "for-each-ref", "refs/merge-check/"), "", "the run's own refs are deleted");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("another worktree whose path is missing stays registered: no global prune", () => {
  const { dir, writer, caller } = setup();
  try {
    const main = moveMain(writer, "one.txt", "1\n");
    const head = commit(caller, "two.txt", "2\n");
    const elsewhere = join(realpathSync(dir), "elsewhere"); // git lists the resolved path
    git(caller, "worktree", "add", "-q", "--detach", elsewhere, "HEAD");
    rmSync(elsewhere, { recursive: true, force: true }); // an unmounted disk, a moved directory
    const result = run(caller);
    assert.equal(result.code, 0, result.err);
    assert.deepEqual(result.out, [`verified main=${main} head=${head}`]);
    assert.ok(git(caller, "worktree", "list", "--porcelain").includes(`worktree ${elsewhere}`), "the other worktree is still registered");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
