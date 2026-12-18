import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ResultChecks, checkGoal, type ResultCheckPolicy } from "./result-check-policy.ts";
import { runResultCheck } from "./result-check-runner.ts";
import { evidenceDigest, VerificationLedger } from "./review-dispatch.ts";
import { settleDelivered } from "./review-settle.ts";
import { taskStage } from "./task-stage.ts";
import { TaskStore } from "./tasks.ts";
import type { ProviderProfile } from "./provider.ts";
import { auditToolAllowed } from "./audit-context.ts";
import { resultCheckRoute } from "../web/result-check-routes.ts";

import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";

useTempDirCleanup();

export const MODEL_CHECK: ResultCheckPolicy = { mode: "model", reason: "Independently confirm the installed artifact", acceptance: "The approved skill is installed", paths: ["/work/skills/import/SKILL.md"], reviewers: 1, maxRounds: 2, maxDispatches: 2, maxCalls: 3, maxMs: 60_000, maxCost: 1 };
const profile = { model: "test", contextWindow: 1000, maxTokens: 100 } as ProviderProfile;
const rates = () => ({ test: { inputPerM: 1, outputPerM: 2 } });
function fixture() {
  const dir = tempDir("result-check-"), path = join(dir, "checks.jsonl"), tasks = new TaskStore(null);
  const created = tasks.create({ title: "Install the skill", requester: "person", assigneeId: "worker", reviewerId: "reviewer", contract: { acceptance: "The approved skill is installed" } })!;
  const task = tasks.deliveryCommand(created.id, "submit", "worker", { evidence: ["/work/skills/import/SKILL.md: installed"] })!.task;
  let now = Date.now(); const checks = new ResultChecks(path, () => now, rates);
  return { dir, path, tasks, task, checks, tick: (ms: number) => { now += ms; }, now: () => now, cleanup: () => rmSync(dir, { force: true, recursive: true }) };
}

test("checks require goal-specific authority and consume one plan for unchanged evidence across restart", () => {
  const f = fixture(); try {
    assert.equal(f.checks.begin(f.task, ["reviewer"]).plan, undefined);
    f.checks.grant(f.task, MODEL_CHECK, "operator");
    const first = f.checks.begin(f.task, ["reviewer"]).plan!;
    assert.ok(first);
    assert.equal(f.checks.begin(f.task, ["reviewer"]).plan, undefined);
    f.checks.stop(f.task, first.id, "No agreement; a person decides");
    const restarted = new ResultChecks(f.path, f.now, rates);
    assert.equal(restarted.begin(f.task, ["reviewer"]).plan, undefined);
    f.tasks.update(f.task.id, { status: "doing" }, "person");
    const newer = f.tasks.deliveryCommand(f.task.id, "submit", "worker", { evidence: ["New artifact hash"] })!.task;
    assert.ok(restarted.begin(newer, ["reviewer"]).plan);
    const changedGoal = { ...newer, description: "Now test the whole harness" };
    assert.equal(restarted.snapshot(changedGoal).policy.mode, "manual");
    assert.equal(restarted.begin(changedGoal, ["reviewer"]).plan, undefined);
  } finally { f.cleanup(); }
});

test("every provider attempt reserves durable cumulative calls and worst-case cost, including failed or interrupted attempts", () => {
  const f = fixture(); try {
    f.checks.grant(f.task, { ...MODEL_CHECK, maxCalls: 2 }, "operator");
    const plan = f.checks.begin(f.task, ["reviewer"]).plan!;
    assert.equal(f.checks.reserve(f.task, plan.id, "other", profile).allowed, false);
    assert.equal(f.checks.reserve(f.task, plan.id, "reviewer", profile).allowed, true);
    const restarted = new ResultChecks(f.path, f.now, rates);
    assert.equal(restarted.reserve(f.task, plan.id, "reviewer", profile).allowed, true);
    assert.equal(restarted.reserve(f.task, plan.id, "reviewer", profile).allowed, false);
    assert.equal(restarted.snapshot(f.task).calls, 2);
    assert.ok(restarted.snapshot(f.task).reservedCost > 0);
    assert.match(restarted.snapshot(f.task).plans[0]!.reason!, /allowance is exhausted/);
    restarted.grant(f.task, MODEL_CHECK, "operator");
    assert.equal(restarted.snapshot(f.task).calls, 2, "regranting cannot reset total consumption");
  } finally { f.cleanup(); }
});

test("expiry, stale evidence, cancellation, unpriced models and insufficient cost bounds stop before spending", () => {
  for (const why of ["expired", "stale", "cancelled", "unpriced", "cache-unpriced", "cost"] as const) {
    const f = fixture(); try {
      f.checks.grant(f.task, why === "cost" ? { ...MODEL_CHECK, maxCost: 0.00001 } : MODEL_CHECK, "operator");
      const plan = f.checks.begin(f.task, ["reviewer"]).plan!;
      if (why === "expired") f.tick(60_001);
      const task = why === "stale" ? { ...f.task, description: "Another goal" } : why === "cancelled" ? { ...f.task, status: "dropped" as const } : f.task;
      const result = f.checks.reserve(task, plan.id, "reviewer", why === "unpriced" ? { ...profile, model: "unknown" } : why === "cache-unpriced" ? { ...profile, promptCaching: true } : profile);
      assert.equal(result.allowed, false, why); assert.equal(f.checks.snapshot(task).calls, 0);
    } finally { f.cleanup(); }
  }
});

test("deterministic installation file checks use approved bytes, no model, and never replace business acceptance", async () => {
  const f = fixture(); let modelCalls = 0, reads = 0;
  try {
    const content = Buffer.from([0x50, 0x4b, 0xff, 0x80, 0x00]), sha256 = createHash("sha256").update(content).digest("hex");
    const ledger = new VerificationLedger();
    const deps = { checks: f.checks, verifications: ledger, tasks: f.tasks, candidates: () => ["worker", "reviewer"], nameOf: (id: string) => id, isAgent: () => true, read: async () => { reads++; return Buffer.from(content); }, ask: async () => { modelCalls++; return ""; }, log: () => {} };
    await runResultCheck(f.task, deps); assert.equal(modelCalls, 0); assert.equal(reads, 0);
    f.checks.grant(f.tasks.get(f.task.id)!, { mode: "files", reason: "Verify the approved skill was copied completely", files: [{ path: "/work/skills/import/SKILL.md", sha256, acceptance: "Approved skill file matches" }] }, "operator");
    await runResultCheck(f.tasks.get(f.task.id)!, deps);
    assert.equal(reads, 1); assert.equal(modelCalls, 0); assert.equal(f.tasks.get(f.task.id)!.status, "review");
    await runResultCheck(f.tasks.get(f.task.id)!, deps); assert.equal(reads, 1);
    assert.equal(ledger.historyFor(f.task.id)[0]!.verdict, "pass");
  } finally { f.cleanup(); }
});

test("a check can only read its approved task, original conversation and exact evidence paths", () => {
  const scope = { taskId: "t1", digest: "evidence", reviewerId: "reviewer", planId: "plan", assigneeId: "worker", sourceConversation: "main", paths: ["/work/skills/import/SKILL.md"] };
  assert.equal(auditToolAllowed(scope, "Tasks", { action: "read", id: "t1" }), true);
  assert.equal(auditToolAllowed(scope, "ReadHistory", { agent: "worker", conversation: "main" }), true);
  assert.equal(auditToolAllowed(scope, "read_file", { path: scope.paths[0] }), true);
  for (const tool of ["bash", "Fork", "Delegate", "RunOnHost", "UseMcpTool", "SendToAgent", "write_file", "RememberFact", "Recall"]) assert.equal(auditToolAllowed(scope, tool, {}), false, tool);
  assert.equal(auditToolAllowed(scope, "Tasks", { action: "create", title: "Probe" }), false);
  assert.equal(auditToolAllowed(scope, "read_file", { path: "/work/other" }), false);
  assert.equal(auditToolAllowed(scope, "ReadHistory", { agent: "another", conversation: "main" }), false);
});

test("check-policy API requires operator access and a current goal version; corrupted budget state fails closed", async () => {
  const f = fixture(); try {
    const route = "POST /api/tasks/checks", url = new URL("http://localhost/api/tasks/checks");
    const deps = { checks: f.checks, tasks: f.tasks, refused: () => true, mayRead: () => true, readJson: async () => ({ id: f.task.id, action: "grant", policy: MODEL_CHECK, expectedGoal: checkGoal(f.task), expectedEvidence: evidenceDigest(f.task) }), by: "operator" };
    assert.equal((await resultCheckRoute(route, url, deps))!.status, 0);
    assert.equal((await resultCheckRoute(route, url, { ...deps, refused: () => false, readJson: async () => ({ ...await deps.readJson(), expectedGoal: "stale" }) }))!.status, 409);
    assert.equal((await resultCheckRoute(route, url, { ...deps, refused: () => false }))!.status, 200);
    assert.equal((await resultCheckRoute(route, url, { ...deps, refused: () => false, readJson: async () => ({ ...await deps.readJson(), action: "stop", planId: "missing" }) }))!.status, 409, "unknown activity cannot be reported as stopped");
    // A torn line is an append that was cut short: skipped and warned about, so it cannot stop the host starting (INV-2848).
    // A line that parses and is not a valid account is damaged budget state, and still refuses.
    const warned: string[] = [];
    writeFileSync(f.path, "{torn budget authority");
    assert.doesNotThrow(() => new ResultChecks(f.path, undefined, undefined, message => warned.push(message)));
    assert.equal(warned.length, 1);
    writeFileSync(f.path, `${JSON.stringify({ schema: "result-check/v1", account: { key: "k", plans: [], policy: MODEL_CHECK, rounds: -1, dispatches: 0, calls: 0, reservedCost: 0 } })}\n`);
    assert.throws(() => new ResultChecks(f.path), /Invalid cumulative check budget/);
  } finally { f.cleanup(); }
});

test("with no check authorized, a person is told the result awaits them only where one is asked; an agent's own task ends on delivery (INV-2941)", async () => {
  const f = fixture(), agents = new Set(["worker", "reviewer"]), isAgent = (id: string) => agents.has(id);
  try {
    const deps = { checks: f.checks, verifications: new VerificationLedger(), tasks: f.tasks, candidates: () => [...agents], nameOf: (id: string) => id, isAgent, read: async () => Buffer.from(""), ask: async () => "", log: () => {} };
    const world = { board: f.tasks, isAgent, checking: () => false, checks: f.checks };
    const notes = (id: string) => f.tasks.get(id)!.history.map(change => change.note ?? "").join("\n");
    /** One delivery as the host handles it: the check listener speaks, then the settle rule. */
    const deliver = async (input: { requester: string; signOff?: true }) => {
      const made = f.tasks.create({ title: "Sweep the alert rules", assigneeId: "worker", ...input })!;
      f.tasks.update(made.id, { status: "doing" }, "worker");
      const task = f.tasks.deliveryCommand(made.id, "submit", "worker", { evidence: ["42 rules read"] })!.task;
      await runResultCheck(task, deps);
      settleDelivered(f.tasks, task.id, world);
      return f.tasks.get(task.id)!;
    };
    // The task of the report: an agent made it for itself, set nothing up, and no check was authorized for it.
    const own = await deliver({ requester: "worker" });
    assert.equal(own.status, "done");
    assert.equal(own.history.at(-1)!.closed, "delivery", "ended, not accepted");
    assert.doesNotMatch(notes(own.id), /awaits your inspection/, "nobody is told to inspect what nobody is asked to accept");
    assert.equal(taskStage(own, { undelivered: false, questionPending: false, active: false }), "ended", "nothing for a person to confirm");
    // A person's plain request ends the same way, without the sentence.
    const plain = await deliver({ requester: "person" });
    assert.equal(plain.status, "done");
    assert.doesNotMatch(notes(plain.id), /awaits your inspection/);
    // Set up to be accepted: it waits, and says so.
    const asked = await deliver({ requester: "worker", signOff: true });
    assert.equal(asked.status, "review");
    assert.match(notes(asked.id), /No automatic check was authorized for this goal; the result awaits your inspection\./);
    assert.equal(taskStage(asked, { undelivered: false, questionPending: false, active: false }), "person/review");
    // A check the person authorized for an agent's task: its record settles it, as before.
    const made = f.tasks.create({ title: "Install the skill", requester: "worker", assigneeId: "worker" })!;
    f.checks.grant(made, MODEL_CHECK, "person");
    f.tasks.agents = { has: isAgent }; f.tasks.resultChecks = f.checks; // as the host wires the board: the submission reads the grant
    const checked = f.tasks.deliveryCommand(made.id, "submit", "worker", { evidence: ["installed"] })!.task;
    assert.equal(f.checks.authorized(checked), true);
    settleDelivered(f.tasks, checked.id, world);
    assert.equal(f.tasks.get(checked.id)!.status, "review");
  } finally { f.cleanup(); }
});
