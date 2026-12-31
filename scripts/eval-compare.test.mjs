import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { main } from "./eval-report.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const collect = async argv => {
  const lines = [];
  const code = await main(argv, line => lines.push(line));
  return { code, text: lines.join("\n") };
};

test("--compare freezes two commits, finds the one whose prompt points at a file that is not there red, and asks nothing twice (INV-1862)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "inv1862-cli-"));
  // The frozen trees go under a temporary directory of this test's own, so what is left of them can be counted.
  const scratch = join(dir, "tmp");
  mkdirSync(scratch);
  const realTmp = process.env.TMPDIR;
  process.env.TMPDIR = scratch;
  try {
    // A throwaway repository of this product with one more commit: the candidate's prompt lists every
    // skill at a path no skill is at. Nothing is written to the repository the suite runs in.
    const repo = join(dir, "repo");
    const git = (...args) => execFileSync("git", ["-c", "user.name=eval", "-c", "user.email=eval@example.invalid", "-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", ...args], { cwd: repo, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    // Borrow the local object store without packing a copy. Check out only the two files this test edits in the working tree: a frozen tree is read from
    // the objects (`git archive`), so checking out the other three thousand files only cost time (INV-3487).
    execFileSync("git", ["clone", "--quiet", "--shared", "--no-checkout", root, repo], { stdio: ["ignore", "pipe", "pipe"] });
    git("sparse-checkout", "set", "--no-cone", "/src/host/skills.ts", "/package-lock.json");
    git("checkout", "--quiet");
    const skills = join(repo, "src/host/skills.ts");
    const source = readFileSync(skills, "utf8");
    const named = 'export const SKILL_FILENAME = "SKILL.md";';
    assert.ok(source.includes(named), "the fixture edits the one line that names a skill's file");
    writeFileSync(skills, source.replace(named, 'export const SKILL_FILENAME = "SKILL.txt";'));
    // The candidate's lock file also differs from this checkout's in the root package's own version and nothing else: a
    // release does that, and such a commit is still run. The comparison below exports and loads it, so the rule is covered
    // where it matters and costs no export of its own (INV-3487).
    const candidateLock = JSON.parse(readFileSync(join(repo, "package-lock.json"), "utf8"));
    candidateLock.version = candidateLock.packages[""].version = `${candidateLock.version}-root-version-only-test`;
    writeFileSync(join(repo, "package-lock.json"), `${JSON.stringify(candidateLock, null, 2)}\n`);
    git("commit", "--quiet", "-am", "the prompt names a file no skill has");

    const plan = await collect(["plan", "--compare", "HEAD~1", "HEAD", "--only", "skill.", "--k", "2"]);
    const [, twice, once] = /at most (\d+) model calls, twice the (\d+) of a plain run/.exec(plan.text);
    assert.equal(Number(twice), Number(once) * 2, "the cost of both versions is said before anything is spent");
    assert.match(plan.text, /No judge is asked/);

    const common = ["--compare", "HEAD~1", "HEAD", "--repo", repo, "--fake", "--wrong", "0", "--only", "skill.", "--k", "2", "--cache", join(dir, "cache")];
    const first = await collect([...common, "--out", join(dir, "a.json"), "--report", join(dir, "a.md")]);
    assert.equal(first.code, 0, first.text);
    const a = JSON.parse(readFileSync(join(dir, "a.json"), "utf8"));
    assert.notEqual(a.base.sha, a.candidate.sha);
    assert.notEqual(a.base.surface.digest, a.candidate.surface.digest, "the two sides were built from two trees: their prompts differ");
    assert.equal(a.base.run.split, "dev+test");
    assert.match(first.text, /gate: RED — the pass rate fell by .* \(stand-in; not a measurement\)/);
    const page = readFileSync(join(dir, "a.md"), "utf8");
    assert.match(page, /^<!-- eval-report: COMPARE-\d{4}-\d{2}-\d{2}-[0-9a-f]{7}-[0-9a-f]{7}\n {5}measured: no /);
    const mustOpen = a.base.run.tasks.filter(task => task.failureType === "skill-not-opened");
    assert.ok(mustOpen.length > 10 && mustOpen.every(task => page.includes(`| ${task.id} **(outright)** |`)), "every skill the candidate can no longer open is listed as broken");
    assert.match(page, /## Tasks that got better\n\nNone\./);

    // A commit against itself sends the same requests: the second side costs nothing and nothing moves.
    const same = await collect(["--compare", "HEAD", "HEAD", "--repo", repo, "--fake", "--wrong", "0.3", "--only", "steward.", "--k", "2", "--cache", join(dir, "cache"), "--out", join(dir, "c.json")]);
    const c = JSON.parse(readFileSync(join(dir, "c.json"), "utf8"));
    assert.ok(c.base.run.calls.made > 0 && c.candidate.run.calls.made === 0, JSON.stringify([c.base.run.calls, c.candidate.run.calls]));
    assert.match(same.text, /gate: NOT RED \(stand-in; not a measurement\)/);
    assert.match(same.text, /The two versions send the same prompt and the same tools/);

    await assert.rejects(collect([...common, "--report", join(root, "docs/evals/COMPARE-2099-01-01-aaaaaaa-bbbbbbb.md")]), /may not be written into docs\/evals/);
    await assert.rejects(collect(["--compare", "HEAD", "no-such-ref", "--repo", repo, "--fake"]), /no-such-ref names no commit/);
    await assert.rejects(collect(["--compare", "HEAD", "--fake"]), /--compare needs two refs/);

    const lockPath = join(repo, "package-lock.json");
    const lock = JSON.parse(readFileSync(lockPath, "utf8"));
    const dependency = Object.keys(lock.packages).find(name => name !== "" && lock.packages[name].version !== undefined);
    assert.ok(dependency, "the lock file has a dependency pin to protect");
    lock.packages[dependency].version = "0.0.0-test";
    writeFileSync(lockPath, `${JSON.stringify(lock, null, 2)}\n`);
    git("add", "package-lock.json");
    git("commit", "--quiet", "-m", "change a dependency pin");
    const untouched = statSync(scratch).mtimeMs;
    await assert.rejects(
      collect(["--compare", "HEAD~1", "HEAD", "--repo", repo, "--fake", "--only", "skill.", "--k", "2"]),
      /pins other packages than this checkout/
    );
    assert.equal(statSync(scratch).mtimeMs, untouched, "and it is refused before either tree is exported: nothing was created under the scratch directory (INV-3487)");

    assert.deepEqual(readdirSync(scratch), [], "every frozen tree and scratch home was removed");
    assert.ok(existsSync(join(root, "node_modules/@anthropic-ai/sdk")), "and removing one left this checkout's packages where they are");
  } finally {
    if (realTmp === undefined) delete process.env.TMPDIR;
    else process.env.TMPDIR = realTmp;
    rmSync(dir, { recursive: true, force: true });
  }
});
