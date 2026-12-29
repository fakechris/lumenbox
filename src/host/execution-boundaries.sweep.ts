/**
 * Take an exact disk image synchronously at a writer, before its caller can do
 * anything else. Reopen each image with fresh ledgers and deliberately reverse
 * the scheduler order. This covers process death, not loss of the disk cache.
 * The separate SIGKILL sweeps check the actual process and tool boundaries.
 */
import assert from "node:assert/strict";
import { appendFileSync, readdirSync, cpSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import childProcess from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import { startPostgres } from "./org-managed-postgres.ts";
import { join } from "node:path";
import { test } from "node:test";
import { reviewStep, evidenceDigest, type Review } from "./review-evidence.ts";
import { observe, shadowPlan } from "../evals/ops-shadow.ts";
import { AgentRegistry } from "../agents/registry.ts";
import { routineDefault, routineDefaultPath, publishBinding } from "./routine-default.ts";
import { Inbox } from "../agents/inbox.ts";
import { PersonalLabs } from "./personal-labs.ts";
import { WorkAttention } from "../agents/work-attention.ts";
import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";
import { DeliveryRecovery } from "./delivery-recovery.ts";
import { Deliveries } from "./deliveries.ts";
import { ForkEvents } from "./fork-events.ts";
import { Outbox } from "./outbox.ts";
import { PendingWork } from "./pending-work.ts";
import { StepLedger, TurnLedger } from "./resume.ts";
import { RoutineRunners } from "./routine-binding.ts";
import { RunLedger } from "./routine-ledger.ts";
import { archiveEnded } from "./task-archive.ts";
import { checkpointTasks, retireClosed } from "./task-progress-storage.ts";
import { TaskStore } from "./tasks.ts";
import { fixture, machine, restart } from "./testing/execution-upgrade.ts";
import { exerciseOwners } from "./testing/more-execution-writes.ts";
import { captureWrites, executionWrites } from "./testing/execution-writes.ts";
import { GovernanceLedger } from "./work-governance.ts";

useTempDirCleanup();

function delivery(root: string, send: () => Promise<void>) {
  const deliveries = new Deliveries(join(root, "deliveries.jsonl"));
  const outbox = new Outbox(join(root, "outbox.jsonl"));
  const recovery = new DeliveryRecovery({
    deliveries, outbox, decisionsPath: join(root, "decisions.jsonl"), task: () => undefined,
    isWorking: () => false, reply: () => "old result", send,
  });
  return { deliveries, outbox, recovery };
}

// Exercise the maintenance paths without writing thousands of throwaway records.
// All rewrites still use the production writers and readers.
function compact(target: unknown) { (target as { compact(): void }).compact(); }
async function episode(root: string, progress: { attempted: boolean; dispatched: boolean }) {
  const now = new Date().toISOString();
  const agentId = JSON.parse(readFileSync(join(root, "schedules.jsonl"), "utf8")).agent;
  const residents = new AgentRegistry(join(root, "agents"));
  assert.equal(routineDefault(residents), agentId);
  publishBinding(routineDefaultPath(residents.root, residents.box.id), {
    box: residents.box.id, agent: agentId, name: residents.get(agentId).profile.name, source: "admin",
  }, true);
  // Who a routine runs as (INV-3421): one appended record, read back whole or not at all.
  new RoutineRunners(join(root, "routine-runners.jsonl")).set(residents.box.id, "daily", agentId, { kind: "agent", id: agentId }, "agent-write");
  const journal = join(root, "schedules.jsonl");
  const schedule = new RunLedger(journal, () => undefined, () => {});
  schedule.append("audit", "observed", now, {});
  const execution = { root: "run", boot: "old-host", id: "run" };
  schedule.append("audit", "started", now, { agent: agentId, run: "run", boot: "old-host", execution, scopes: [], scope: ["read_file"] });
  schedule.append("audit", "execution", now, { run: "run", boot: "old-host", execution, activity: { kind: "attempt", id: "call", tool: "bash" } });
  progress.attempted = true;
  const unavailable = join(root, "unavailable");
  mkdirSync(unavailable);
  new RunLedger(unavailable, () => undefined, () => {}).append("audit", "execution", now, {
    run: "run", boot: "old-host", execution, activity: { kind: "usage", tokens: 10 },
  });

  const attention = join(root, "work-attention.json");
  writeFileSync(attention, "{");
  const focus = new WorkAttention(attention);
  const stamp = focus.begin(agentId, "history", [{ id: "earlier", admissionKind: "person", fromId: "user", fromName: "user", principalId: "alice", text: "Earlier", priority: false, receivedAt: now }]);
  assert.ok(stamp);
  focus.settle(stamp, "answered");
  new GovernanceLedger(join(root, "work-governance.jsonl")).save({
    schema: "work-governance/v1", id: "old-op", by: "alice", at: now, digest: "receipt", selections: [], results: [],
  });
  const pending = new PendingWork(join(root, "pending-work.jsonl"));
  const id = pending.prepare({ kind: "fork", agentId, parent: "routine/watch", child: "fork/next", brief: "Compare data" });
  pending.noted(id, { background: true });
  pending.dropped(id, "restart");
  // Capture the main pending-work store before a separate plan writes its own.
  const checkOwners = await exerciseOwners(root);
  const steps = new StepLedger(join(root, "turn-steps.jsonl"));
  steps.beginTracking("parent-turn");
  steps.markSource("parent-turn", "outside");
  const taskPath = join(root, "tasks.jsonl");
  const store = new TaskStore(taskPath);
  const metadata = store.create({ title: "Metadata", requester: "alice", assigneeId: agentId })!;
  const retired = store.create({ title: "Retired", requester: "alice", assigneeId: agentId })!;
  for (const task of [metadata, retired]) store.update(task.id, { status: "dropped" }, "alice");
  assert.equal(archiveEnded(store, task => task.id === metadata.id ? "internal" : "person", new Date(now)).archived, 1);
  const closed = new Map([[retired.id, store.get(retired.id)!]]);
  assert.equal(retireClosed(taskPath, closed, Infinity, new Date(now)), 1);
  checkpointTasks(taskPath, Number(retired.id.slice(1)), store.list().filter(task => task.id !== retired.id));

  const { recovery, deliveries, outbox } = delivery(root, async () => assert.fail("unrequested transport"));
  deliveries.open({ id: "prior", agentId, conversation: "older", chatKey: "fixture:room", at: now, before: 0 });
  recovery.discard("prior", recovery.preview("prior")!.token, "alice");
  compact(deliveries);
  outbox.enqueue({ id: "unconfirmed", chatKey: "fixture:room", purpose: "notice: test", text: "news" });
  assert.ok(outbox.dispatch("unconfirmed"));
  progress.dispatched = true;
  Object.assign(outbox, { settled: Number.MAX_SAFE_INTEGER });
  (outbox as unknown as { settle(): void }).settle();

  await restart(root, true);

  const { host, intake } = machine(root);
  try {
    host.exceptions.compact();
    compact(intake);
    compact(new ForkEvents(join(root, "fork-events.jsonl")));
    const settled = new PendingWork(join(root, "pending-work.jsonl"));
    assert.equal(settled.open().length, 0);
    Object.assign(settled, { lines: Number.MAX_SAFE_INTEGER });
    (settled as unknown as { maybeCompact(): void }).maybeCompact();
    const inbox = new Inbox(join(root, "inbox.jsonl"));
    assert.equal(inbox.pending().length, 0);
    compact(inbox);
    compact(steps);
    const turns = new TurnLedger(join(root, "turns.jsonl"));
    assert.equal(turns.left({ includeForks: true }).length, 0);
    compact(turns);
  } finally { host.close(); }
  const dir = join(root, "shadow");
  mkdirSync(dir);
  writeFileSync(join(dir, "plan.json"), JSON.stringify({ baseline: "one", candidate: "two", limit: 1, until: 100 }));
  writeFileSync(join(dir, "1.input.json"), JSON.stringify({ id: "one", input: "check booking", at: 10 }));
  const plan = shadowPlan(dir, "local", "test");
  const saved = await observe(plan, plan.digest, async () => ({
    model: "test", tokens: 1, text: JSON.stringify({ choice: "investigate", reason: "check receipt" }),
  }), () => 20);
  assert.equal(saved.rows[0]?.status, "pending");
  const review = reviewFixture(root);
  mkdirSync(review.directory);
  assert.equal((await reviewStep(review)).status, "reviewed");
  const log = readdirSync(review.directory).find(name => name.endsWith(".jsonl"))!;
  appendFileSync(join(review.directory, log), '{"batch":');
  assert.equal((await reviewStep(review)).status, "idle");
  return checkOwners;
}

function reviewFixture(root: string): Review {
  const scope = { organization: "store", box: "office", agent: "clerk", principal: "owner", routine: "orders", grant: "one" };
  const evidence = [{ scope, id: "order", title: "Order", observed: 1, digest: evidenceDigest("saved"), read: () => "saved" }];
  return { directory: join(root, "review"), scope, cutoff: 2, method: "Check receipt", route: "local",
    allowed: () => true, evidence, ask: async () => ({ model: "test", text: '{"findings":[]}', tokens: 1 }) };
}

test("every persistent execution writer has a restart witness", async t => {
  const sites = executionWrites();
  const progress = { attempted: false, dispatched: false };
  const cuts = new Map<string, { image: string } & typeof progress>();
  const root = tempDir("execution-boundaries-");
  fixture(root, "0.5.4");
  const previous = process.env.AGENTBOX_HOME;
  t.after(() => { if (previous === undefined) delete process.env.AGENTBOX_HOME; else process.env.AGENTBOX_HOME = previous; });
  process.env.AGENTBOX_HOME = root;
  let checkOwners!: Awaited<ReturnType<typeof exerciseOwners>>;
  await captureWrites(sites, site => {
    if (cuts.has(site)) return;
    const image = tempDir("execution-image-");
    cpSync(root, image, { recursive: true });
    cuts.set(site, { image, ...progress });
  }, async () => {
    checkOwners = await episode(root, progress);
    new PersonalLabs(root).set("reader", true);
    const docker = t.mock.method(childProcess, "spawnSync", () => ({ status: 0 }));
    try {
      syncBuiltinESMExports();
      startPostgres(join(root, "setup.postgres"), 55432);
      assert.equal(docker.mock.callCount(), 2);
    } finally {
      docker.mock.restore();
      syncBuiltinESMExports();
    }
  });
  assert.deepEqual(sites.filter(s => !cuts.has(s.id)).map(s => s.id), [], "untested production writes need crash scenarios");

  assert.ok([...cuts.values()].some(c => c.dispatched && c.attempted));
  for (const [site, { image, dispatched, attempted }] of cuts) {
    process.env.AGENTBOX_HOME = image;
    if (site.startsWith("host/personal-labs.ts:")) {
      const restored = new PersonalLabs(image);
      assert.equal(!!restored.pin("reader"), site.endsWith("renameSync"), site);
      assert.equal(restored.pin("other"), undefined);
      restored.set("reader", false);
      assert.equal(new PersonalLabs(image).pin("reader"), undefined);
    }
    if (site.startsWith("host/org-managed-postgres.ts:")) {
      const directory = join(image, "setup.postgres");
      const saved = () => readdirSync(directory).sort().map(file => createHash("sha256").update(readFileSync(join(directory, file))).digest("hex"));
      const before = saved();
      assert.ok(readdirSync(directory).includes("compose.yaml"));
      assert.throws(() => startPostgres(directory, 55432), { code: "EEXIST" });
      assert.deepEqual(saved(), before, site);
    }
    if (site.startsWith("host/routine-default.ts:")) {
      const registry = new AgentRegistry(join(image, "agents"));
      const expected = JSON.parse(readFileSync(join(image, "schedules.jsonl"), "utf8")).agent;
      assert.equal(routineDefault(registry), expected);
    }
    if (site.startsWith("host/routine-binding.ts:")) {
      // Cut as a record was being written: what is read back is no record (the routine runs as the sandbox's default) or
      // a whole one naming a resident — never a half-read agent.
      const path = join(image, "routine-runners.jsonl"), residents = new AgentRegistry(join(image, "agents")), box = residents.box.id;
      const kept = new RoutineRunners(path).get(box, "daily");
      assert.ok(kept === undefined || (kept.runner !== undefined && residents.has(kept.runner)), site);
      // And a record cut mid-line costs that record only: the one before it is still read.
      const agent = JSON.parse(readFileSync(join(image, "schedules.jsonl"), "utf8")).agent;
      new RoutineRunners(path).set(box, "daily", agent, { kind: "agent", id: agent }, "agent-write");
      appendFileSync(path, '{"box":');
      assert.equal(new RoutineRunners(path).get(box, "daily")?.runner, agent, site);
    }
    const after = await restart(image, false);
    await checkOwners(site, image);
    if (site.startsWith("host/review-evidence.ts:")) {
      const review = reviewFixture(image);
      review.ask = async () => assert.fail("committed review must not run again");
      assert.equal((await reviewStep(review)).status, "idle", site);
      const files = readdirSync(review.directory);
      const log = files.find(name => name.endsWith(".jsonl"))!;
      const saved = JSON.parse(readFileSync(join(review.directory, log), "utf8"));
      assert.deepEqual(saved.step, { findings: [] }, site);
      if (site.endsWith("writeFileSync")) {
        const backup = files.find(name => name.includes(".partial-"))!;
        assert.equal(readFileSync(join(review.directory, backup), "utf8"), '{"batch":', site);
      }
    }
    if (site.startsWith("evals/ops-shadow.ts:")) {
      // The approved digest includes the absolute directory. Restore the crash
      // image to its original test path, keeping the finished pair separately.
      const dir = join(root, "shadow");
      renameSync(dir, join(root, "finished-shadow"));
      cpSync(join(image, "shadow"), dir, { recursive: true });
      const plan = shadowPlan(dir, "local", "test");
      let calls = 0;
      const recovered = await observe(plan, plan.digest, async () => { calls++; throw new Error("unexpected retry"); }, () => 30);
      assert.equal(calls, 0);
      assert.deepEqual(recovered.rows, [{ slot: 1, status: "incomplete", stage: "pair" }]);
    }
    assert.equal(after.legacy, "interrupted", site);
    for (const causes of after.begins) assert.deepEqual(causes, ["human-request"], site);
    assert.equal(after.jobs, 0, site);
    assert.equal(after.pending, 0, site);
    assert.equal(after.left, 0, site);
    assert.equal(after.recovery.forks.continued, 0, site);
    assert.deepEqual(after.events, ["failed"], site);
    assert.deepEqual(after.effects, ["attempt", "write:saved"], site);
    assert.equal(after.human, "Saved", site);
    if (attempted) {
      assert.equal(after.audit?.effect, "unknown", site);
      assert.deepEqual(after.audit?.pendingEffects?.map(p => p.id), ["call"], site);
    }
    const sent: string[] = [];
    const { recovery, outbox } = delivery(image, async () => { sent.push("sent"); });
    await recovery.sweep();
    assert.deepEqual(sent, [], site);
    if (dispatched) assert.equal(outbox.get("unconfirmed")?.uncertain, true, site);
    if (outbox.get("unconfirmed")?.uncertain) assert.equal(outbox.dispatch("unconfirmed"), false, site);
  }
  t.diagnostic("Execution write sites enumerated and restarted: " + cuts.size);
});
