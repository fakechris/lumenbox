/**
 * INV-3583: a fork's result separates the child's self-reported execution, the host's independent
 * verification of the candidate branch, and delivery. Receipts bind the tree digest and run generation.
 */

import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import type { InboundMessage } from "../agents/bus.ts";
import { AgentRegistry } from "../agents/registry.ts";
import { TestBus } from "../agents/testing/bus.ts";
import type { BoxClient } from "../box/client.ts";
import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";
import { readOutcomeInput } from "./work-outcomes-cli.ts";
import { ForkEvents } from "./fork-events.ts";
import {
  advanceForkGeneration,
  FORK_BASELINE_CAP,
  forgetForkBaseline,
  forkBaselineCount,
  forkTreeDigest,
  recordForkBaseline,
  setForkVerifier,
  verifyForkCandidate,
  type ForkVerifier,
} from "./fork-verification.ts";
import { PendingWork } from "./pending-work.ts";
import { dispatchTool } from "./tools.ts";
import { provisionForkWorktree } from "./worktree-isolation.ts";

useTempDirCleanup();

const execFileAsync = promisify(execFile);

function localBox(workRoot: string): BoxClient {
  return {
    async exec(command: string) {
      try {
        const { stdout, stderr } = await execFileAsync("/bin/sh", ["-lc", command], { cwd: workRoot });
        return { exit_code: 0, stdout, stderr, timed_out: false };
      } catch (error) {
        const err = error as { code?: number; stdout?: string; stderr?: string };
        return { exit_code: typeof err.code === "number" ? err.code : 1, stdout: err.stdout ?? "", stderr: err.stderr ?? String(error), timed_out: false };
      }
    },
  } as unknown as BoxClient;
}

async function initRepo(root: string): Promise<string> {
  const repo = join(root, "repo");
  const res = await localBox(root).exec(
    `mkdir -p "${repo}" && cd "${repo}" && git init -q -b main && git config user.email t@example.com && git config user.name T && ` +
      `printf "base\\n" > app.txt && git add app.txt && git commit -q -m init`
  );
  assert.equal(res.exit_code, 0, res.stderr);
  return repo;
}

async function provision(root: string, repo: string, forkId: string) {
  const outcome = await provisionForkWorktree(localBox(root), { cwd: repo, forkId, boxWorkDir: root, mode: "execute" });
  assert.ok(outcome.worktree, outcome.error);
  return outcome.worktree!;
}

const passAll: ForkVerifier = async () => ({ passed: true });

test.afterEach(() => setForkVerifier(undefined));

test("INV-3583: a candidate with no changes is not verified, even when the verifier would pass", async () => {
  const root = tempDir("inv3583-nochange-");
  const repo = await initRepo(root);
  const wt = await provision(root, repo, "nochange");
  setForkVerifier(passAll);
  const receipt = await verifyForkCandidate(localBox(root), "pw-nochange", wt);
  assert.equal(receipt.passed, false);
  assert.match(receipt.reason ?? "", /no changes/);
});

test("INV-3583: a changed candidate the installed verifier passes is verified; the receipt binds tree digest and generation", async () => {
  const root = tempDir("inv3583-pass-");
  const repo = await initRepo(root);
  const wt = await provision(root, repo, "pass");
  const box = localBox(root);
  writeFileSync(join(wt.path, "app.txt"), "child edit\n");
  setForkVerifier(passAll);
  const receipt = await verifyForkCandidate(box, "pw-pass", wt);
  assert.equal(receipt.passed, true, receipt.reason);
  assert.equal(receipt.status, "verified");
  assert.equal(receipt.treeDigest, await forkTreeDigest(box, wt.path));
  assert.equal(receipt.generation, 1);

  // A new run (steer) advances the generation before anything after it reads it: the next receipt is generation 2.
  advanceForkGeneration(box, wt);
  const rerun = await verifyForkCandidate(box, "pw-pass", wt);
  assert.equal(rerun.generation, 2);
  assert.equal(rerun.treeDigest, receipt.treeDigest);
});

test("INV-3583: with no verifier installed, a changed candidate is 'changed, not independently verified', never verified", async () => {
  const root = tempDir("inv3583-default-");
  const repo = await initRepo(root);
  const wt = await provision(root, repo, "default");
  const box = localBox(root);
  setForkVerifier(undefined);
  writeFileSync(join(wt.path, "app.txt"), "child edit\n");
  const receipt = await verifyForkCandidate(box, "pw-default", wt);
  assert.equal(receipt.passed, false);
  assert.equal(receipt.status, "changed_not_independently_verified");

  const unchanged = await provision(root, repo, "default-same");
  const same = await verifyForkCandidate(box, "pw-default-same", unchanged);
  assert.equal(same.status, "not_verified");
  assert.match(same.reason ?? "", /no changes/);
});

test("INV-3583: the starting tree is kept in host memory, not in a file beside the worktree, and is forgotten when cleaned", async () => {
  const root = tempDir("inv3583-baseline-");
  const repo = await initRepo(root);
  const wt = await provision(root, repo, "baseline");
  const siblings = readdirSync(join(wt.path, ".."));
  assert.equal(siblings.some(name => name.endsWith(".fork-baseline")), false, siblings.join(","));
  assert.equal(existsSync(`${wt.path}.fork-baseline`), false);

  // A file the fork writes next to its worktree cannot change what the host compares against.
  writeFileSync(`${wt.path}.fork-baseline`, JSON.stringify({ treeDigest: "forged", generation: 99 }));
  writeFileSync(join(wt.path, "app.txt"), "child edit\n");
  setForkVerifier(passAll);
  const receipt = await verifyForkCandidate(localBox(root), "pw-baseline", wt);
  assert.equal(receipt.status, "verified", receipt.reason);
  assert.equal(receipt.generation, 1);

  const before = forkBaselineCount();
  assert.ok(before >= 1);
  forgetForkBaseline(wt);
  assert.equal(forkBaselineCount(), before - 1);
  const after = await verifyForkCandidate(localBox(root), "pw-baseline", wt);
  assert.equal(after.status, "not_verified");
  assert.match(after.reason ?? "", /starting tree of this fork is unknown/);
});

test("INV-3583: remembered fork baselines are capped", async () => {
  // A computer that answers with a tree for every path: the cap is about what the host remembers, and a real git
  // run per path (over a thousand shells) took this file past its time limit on a loaded runner. Paths that do not
  // exist, as before, would record nothing and leave the cap untested.
  const box = { exec: async () => ({ exit_code: 0, stdout: `__TREE__${"a".repeat(40)}\n`, stderr: "", timed_out: false }) } as unknown as BoxClient;
  for (let i = 0; i < FORK_BASELINE_CAP + 5; i++) await recordForkBaseline(box, { path: `/work/cap-${i}` });
  assert.equal(forkBaselineCount(), FORK_BASELINE_CAP, "every one was recorded, and the oldest were let go");
  for (let i = 0; i < FORK_BASELINE_CAP + 5; i++) forgetForkBaseline({ path: `/work/cap-${i}` }); // the memory is the module's: leave it as the next test expects it
  assert.equal(forkBaselineCount(), 0);
});

test("INV-3583: verifier failure, timeout, unparsable or missing verifier never passes", async () => {
  const root = tempDir("inv3583-fail-");
  const repo = await initRepo(root);
  const box = localBox(root);
  const cases: { name: string; verifier?: ForkVerifier; reason: RegExp; timeout?: number }[] = [
    { name: "rejects", verifier: async () => ({ passed: false, reason: "tests fail" }), reason: /tests fail/ },
    { name: "throws", verifier: async () => { throw new Error("verifier crashed"); }, reason: /verifier error: verifier crashed/ },
    { name: "unparsable", verifier: async () => "looks good to me", reason: /no parsable verdict/ },
    { name: "empty", verifier: async () => ({}), reason: /no parsable verdict/ },
    { name: "undefined", verifier: async () => undefined, reason: /no parsable verdict/ },
    { name: "timeout", verifier: () => new Promise(() => {}), reason: /timed out/, timeout: 50 },
    {
      name: "tree changed while checking",
      verifier: async candidate => { writeFileSync(join(candidate.path, "late.txt"), "late\n"); return { passed: true }; },
      reason: /changed during verification/,
    },
  ];
  for (const [index, c] of cases.entries()) {
    const wt = await provision(root, repo, `fail-${index}`);
    writeFileSync(join(wt.path, "app.txt"), `edit ${index}\n`);
    setForkVerifier(c.verifier);
    const receipt = await verifyForkCandidate(box, `pw-fail-${index}`, wt, c.timeout !== undefined ? { verifierTimeoutMs: c.timeout } : {});
    assert.equal(receipt.passed, false, c.name);
    assert.match(receipt.reason ?? "", c.reason, c.name);
  }
});

function harness(root: string, box: BoxClient, childEdit: boolean) {
  const registry = new AgentRegistry(join(root, "agents"));
  const agent = registry.create({ name: "Ada", title: "Product Engineer" });
  const pendingWork = new PendingWork(join(root, "pending-work.jsonl"));
  pendingWork.forks = new ForkEvents(join(root, "fork-events.jsonl"));
  const bus = new TestBus(registry, async (record, _inbound: readonly InboundMessage[], _signal, conversation) => {
    if (conversation === "main") return;
    if (childEdit) {
      const dir = join(root, ".worktrees");
      if (existsSync(dir)) for (const name of readdirSync(dir)) if (!name.includes(".")) writeFileSync(join(dir, name, "child.txt"), "done by child\n");
    }
    registry.appendTranscript(record.id, { role: "assistant", text: 'All done.\nHANDOFF: {"status":"done"}', at: new Date().toISOString() }, conversation);
  });
  const context = { agent, registry, bus, box, boxWorkDir: root, pendingWork, conversation: "main" } as unknown as Parameters<typeof dispatchTool>[2];
  return { context };
}

test("INV-3583: a fork that reports done with no change in its worktree is reported as not verified", async () => {
  const root = tempDir("inv3583-fork-nochange-");
  const repo = await initRepo(root);
  setForkVerifier(passAll);
  const { context } = harness(root, localBox(root), false);
  const result = await dispatchTool("Fork", { briefs: [{ title: "Edit", scope: "Change app.txt", mode: "execute", cwd: repo }] }, context);
  assert.match(result.text, /\[fork states: execution=done; verification=not verified \(candidate branch has no changes/);
  assert.doesNotMatch(result.text, /verification=verified/);
});

test("INV-3583: a fork that reports done with changes and no verifier installed is reported as changed, not independently verified", async () => {
  const root = tempDir("inv3583-fork-default-");
  const repo = await initRepo(root);
  setForkVerifier(undefined);
  const { context } = harness(root, localBox(root), true);
  const result = await dispatchTool("Fork", { briefs: [{ title: "Edit", scope: "Add child.txt", mode: "execute", cwd: repo }] }, context);
  assert.match(result.text, /verification=changed, not independently verified; tree [0-9a-f]{16}, generation 1/);
  assert.doesNotMatch(result.text, /verification=verified/);
});

test("INV-3583: a fork that reports done with a verified change is reported as verified, bound to its tree", async () => {
  const root = tempDir("inv3583-fork-pass-");
  const repo = await initRepo(root);
  setForkVerifier(passAll);
  const { context } = harness(root, localBox(root), true);
  const work = { id: "w1", owner: context.agent.id, conversation: "main", taskId: "t1", generation: 1, epoch: 0 };
  const task = { id: work.taskId, title: "Edit", history: [], workRoot: { state: work } };
  Object.assign(context, { work, workId: work.id, tasks: { get: () => task } });
  const result = await dispatchTool("Fork", { briefs: [{ title: "Edit", scope: "Add child.txt", mode: "execute", cwd: repo }] }, context);
  assert.match(result.text, /\[fork states: execution=done; verification=verified; tree [0-9a-f]{16}, generation 1; delivery=delivered to parent\]/);
  const checks = readOutcomeInput(root).forkChecks!;
  assert.equal(checks.length, 1);
  assert.equal(checks[0]?.passed, true);
  assert.equal(checks[0]?.root?.workId, work.id);
  assert.ok(result.text.includes(checks[0]!.treeDigest));
});

test("INV-3583: a fork that reports done but whose verifier fails is not verified", async () => {
  const root = tempDir("inv3583-fork-reject-");
  const repo = await initRepo(root);
  setForkVerifier(async () => ({ passed: false, reason: "done_when not met" }));
  const { context } = harness(root, localBox(root), true);
  const result = await dispatchTool("Fork", { briefs: [{ title: "Edit", scope: "Add child.txt", mode: "execute", cwd: repo }] }, context);
  assert.match(result.text, /verification=not verified \(done_when not met\)/);
  const check = new ForkEvents(join(root, "fork-events.jsonl")).children(context.agent.id)[0]?.steps.find(step => step.event === "fork.reported")?.check;
  assert.equal(check?.passed, false);
  assert.ok(!JSON.stringify(check).includes("done_when"));
  assert.deepEqual(readOutcomeInput(root).forkChecks, [], "an orphan verdict cannot verify a request");
});

test("INV-3583: forks without a worktree keep their handoff and are marked not independently verified", async () => {
  for (const variant of ["explore", "shared"] as const) {
    const root = tempDir(`inv3583-${variant}-`);
    const repo = await initRepo(root);
    setForkVerifier(passAll);
    const { context } = harness(root, localBox(root), false);
    const brief = variant === "explore"
      ? { title: "Look", scope: "Read app.txt", mode: "explore", cwd: repo }
      : { title: "Shared", scope: "Change app.txt", mode: "execute", isolation: "shared", cwd: repo };
    const result = await dispatchTool("Fork", { briefs: [brief] }, context);
    assert.match(result.text, /--- fork 1 ---/, variant);
    assert.match(result.text, /\[fork states: execution=done; verification=not independently verified \(no worktree\); delivery=delivered to parent\]/, variant);
  }
});

test("INV-3583: settling a cleaned fork worktree forgets its baseline; the default line never says verified", async () => {
  const root = tempDir("inv3583-settle-");
  const repo = await initRepo(root);
  setForkVerifier(undefined);
  const before = forkBaselineCount();
  const { context } = harness(root, localBox(root), false);
  const result = await dispatchTool("Fork", { briefs: [{ title: "Edit", scope: "Change app.txt", mode: "execute", cwd: repo }] }, context);
  assert.match(result.text, /verification=not verified \(candidate branch has no changes/);
  assert.match(result.text, /cleaned/, result.text);
  assert.equal(forkBaselineCount(), before);
});
