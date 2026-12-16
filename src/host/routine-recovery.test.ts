import assert from "node:assert/strict";
import { mkdirSync, readFileSync, renameSync, rmdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { TestBus } from "../agents/testing/bus.ts";
import { Inbox } from "../agents/inbox.ts";
import type { InboundMessage } from "../agents/admitted-message.ts";
import { AgentRegistry } from "../agents/registry.ts";
import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";
import { Orchestrator } from "./orchestrator.ts";
import { StepLedger, TurnLedger } from "./resume.ts";
import { recoveryTurns } from "./resume-shape.ts";
import { Scheduler, parseSchedule } from "./schedule.ts";

useTempDirCleanup();

for (const first of ["scheduler", "turns"]) test(`restart with ${first} first has a single recovery owner (INV-3121)`, async () => {
  const dir = tempDir("restart-owner-"), prior = process.env.AGENTBOX_HOME;
  process.env.AGENTBOX_HOME = dir;
  try {
    const registry = new AgentRegistry(join(dir, "agents"));
    const agentId = registry.create({ name: "Ada" }).id;
    const parsed = parseSchedule("@every 30m");
    assert.ok("schedule" in parsed);
    let clock = new Date("2026-08-20T09:00:00Z");
    const path = join(dir, "schedules.jsonl");
    const scheduler = () => new Scheduler({
      due: async () => [{ slug: "watch", name: "Watch", path: "/p", schedule: parsed.schedule }],
      defaultAgent: () => agentId, now: () => clock, path, run: () => new Promise<void>(() => {}),
    });
    await scheduler().tick();
    const records = () => readFileSync(path, "utf8").trim().split("\n").map(line => JSON.parse(line));
    const { run: workId, conversation } = records().find(row => row.event === "started");
    assert.ok(workId && conversation);
    const turns = () => new TurnLedger(join(dir, "turns.jsonl"));
    const steps = () => new StepLedger(join(dir, "steps.jsonl"));
    const inbox = () => new Inbox<InboundMessage>(join(dir, "inbox.jsonl"));
    const old = turns();
    old.begin({ id: "old", workId, agentId, conversation, about: "old instructions" });
    steps().pending("old", "step", "write_file");
    if (first === "turns") old.markClean("old");
    // Another crash after the older host had durably queued a continuation.
    const base = { fromId: "user", fromName: "user", text: "old instructions", synthetic: true, priority: false, receivedAt: clock.toISOString(), conversation };
    const queue = inbox();
    queue.admit(agentId, { ...base, id: "queued", resumeOf: { id: "earlier", workId: "earlier-run", attempt: 1, continues: true } });
    queue.admit(agentId, { ...base, id: "trigger", routineRunId: "unstarted" });
    const host = new Orchestrator({ registry, useBox: false, inbox: inbox(), turns: turns(), steps: steps(), mcp: null, hooks: null, extensions: null });
    clock = new Date("2026-08-20T09:05:00Z");
    const successor = scheduler();
    if (first === "scheduler") await successor.tick();
    const replayed = host.bus.recover();
    const recovery = host.resumeInterrupted();
    if (first === "turns") await successor.tick();
    assert.deepEqual(records().filter(r => r.run === workId && r.event === "finished").map(r => r.code), ["interrupted"]);
    assert.equal(recovery.resumed, 0);
    assert.equal(replayed, 0);
    assert.equal(host.bus.pendingCount(agentId), 0);
    assert.deepEqual(inbox().pending(), []);
    assert.deepEqual(turns().interrupted(), []);
    assert.deepEqual(steps().stepsOf("old").open, []);
  } finally {
    if (prior === undefined) delete process.env.AGENTBOX_HOME;
    else process.env.AGENTBOX_HOME = prior;
  }
});

test("step cleanup can retry without ever resuming the routine or losing ordinary turns", () => {
  const dir = tempDir("routine-close-"), path = join(dir, "steps"), saved = join(dir, "saved");
  const turns = () => new TurnLedger(join(dir, "turns"));
  const old = turns();
  old.begin({ id: "routine/watch", conversation: "routine/watch", agentId: "ada", about: "identical request" });
  old.begin({ id: "main", conversation: "main", agentId: "ada", recoveryOwner: { kind: "person" }, about: "identical request" });
  old.begin({ id: "child", conversation: "other", agentId: "ada", recoveryOwner: { kind: "person" }, routineRunId: "old", about: "identical request" });
  new StepLedger(path).pending("routine/watch", "tool", "write_file");
  renameSync(path, saved);
  mkdirSync(path);
  const retry = () => recoveryTurns(turns(), new StepLedger(path)).map(t => t.id);
  assert.deepEqual(retry(), ["main"]);
  assert.equal(turns().left().length, 3);
  rmdirSync(path);
  renameSync(saved, path);
  assert.deepEqual(retry(), ["main"]);
  assert.deepEqual(turns().left().map(t => t.id), ["main"]);
  assert.deepEqual(new StepLedger(path).stepsOf("routine/watch").open, []);
});

test("only the owning boot can finish a routine, and an attempted effect survives takeover (INV-3122)", async () => {
  const path = join(tempDir("routine-exec-"), "schedule.jsonl");
  const parsed = parseSchedule("@every 30m");
  assert.ok("schedule" in parsed);
  let release!: () => void, starts = 0;
  const scheduler = () => new Scheduler({
    path, defaultAgent: () => "ada", now: () => new Date("2026-11-10T12:00:00Z"),
    definition: async () => "digest",
    due: async () => [{ slug: "watch", name: "Watch", path: "/p", schedule: parsed.schedule, allowedTools: ["read_file"] }],
    run: async () => { starts++; await new Promise<void>(resolve => { release = resolve; }); },
  });
  const first = scheduler();
  await first.tick();
  const run = first.liveRunIn("routine/watch")!;
  const start = first.executions.result(run.id)!;
  assert.equal(start.definition, "digest");
  assert.equal(start.execution?.root, run.id);
  assert.equal(start.boot, first.executions.boot);
  assert.deepEqual(start.scope, run.toolScope);
  assert.ok(start.scope?.includes("read_file") && !start.scope.includes("bash"));
  assert.equal((await first.runNow("watch")).ok, false);
  const { dispatchTool } = await import("./tools.ts");
  const context = { routineRunId: run.id, conversation: "routine/watch", routineRunOf: () => first.liveRunIn("routine/watch", run.id) } as unknown as Parameters<typeof dispatchTool>[2];
  assert.equal((await dispatchTool("write_file", {}, context)).outcome, "refused");
  assert.equal(first.executions.write("watch", "finished", { run: run.id, boot: "other" }, () => assert.fail()), false);
  run.activity!({ kind: "attempt", id: "request", tool: "opaque" });
  const second = scheduler();
  assert.equal(second.executions.decision(run.id), "interrupted");
  assert.equal((await second.runNow("watch")).ok, false);
  await second.tick();
  assert.equal(second.executions.result(run.id)?.effect, "unknown");
  const next = scheduler();
  const [unknown] = next.incidents.waiting("watch");
  assert.equal(unknown?.run, run.id);
  assert.deepEqual(await next.runNow("watch"), { ok: false, reason: "Previous action unconfirmed. Verify the result in Automations before retrying." });
  assert.ok(next.incidents.confirm("watch", run.id, unknown!.receipt.id, false, "owner", () => true));
  const verified = scheduler();
  assert.equal(verified.incidents.reviewRequired("watch"), false);
  const { runRecord } = await import("./routine-session.ts");
  assert.match(runRecord(verified.runs("watch")), /"request","not-delivered"/);
  assert.equal(first.liveRunIn("routine/watch"), undefined);
  assert.equal((await dispatchTool("read_file", {}, context)).outcome, "refused");
  assert.throws(() => run.activity!({ kind: "attempt", id: "late", tool: "opaque" }));
  release();
  await new Promise(resolve => setImmediate(resolve));
  await scheduler().tick();
  assert.equal(starts, 1);
  const rows = readFileSync(path, "utf8").trim().split("\n").map(line => JSON.parse(line));
  assert.deepEqual(rows.filter(row => row.event === "finished").map(row => [row.run, row.code, row.boot]), [[run.id, "interrupted", second.executions.boot]]);
});

test("ordinary delivery reserves the destination before transport and survives a changed body (INV-3127)", async () => {
  const path = join(tempDir("report-"), "schedule");
  const parsed = parseSchedule("@every 30m");
  assert.ok("schedule" in parsed);
  let attempts = 0, starts = 0, now = Date.now();
  const make = () => new Scheduler({
    path, now: () => new Date(now), defaultAgent: () => "ada",
    due: async () => [{ slug: "report", name: "Report", path: "/p", schedule: parsed.schedule }],
    run: async (...args) => {
      starts++;
      const current = args[9]!;
      await current.incident!.send("room", "report", "body " + current.id, async () => {
        attempts++;
        assert.match(readFileSync(path, "utf8"), /"status":"pending"/);
        if (attempts === 1) throw Error("lost reply");
        return { delivered: true };
      });
    }
  });
  await make().runNow("report");
  await new Promise(resolve => setImmediate(resolve));
  const next = make(), row = next.incidents.waiting("report")[0]!;
  // A manual replay is refused. A fresh scheduled window may do independent work.
  assert.equal((await next.runNow("report")).ok, false);
  now += 3600000;
  await next.tick();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(starts, 2);
  assert.equal(attempts, 1);
  assert.equal(next.incidents.confirm("report", row.run, row.receipt.id, true, "other", () => false), false);
  assert.ok(next.incidents.confirm("report", row.run, row.receipt.id, true, "owner", () => true));
  assert.ok((await make().runNow("report")).ok);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(attempts, 2);
  assert.deepEqual(make().incidents.waiting("report"), []);
});

test("a human request queued beside a retired routine admission survives restart (INV-3128)", () => {
  const dir = tempDir("routine-human-");
  const registry = new AgentRegistry(join(dir, "agents"));
  const agent = registry.create({ name: "Ada" }).id;
  const inbox = () => new Inbox<InboundMessage>(join(dir, "inbox"));
  const old = inbox();
  const base = { fromId: "user", fromName: "user", conversation: "routine/watch", priority: false, receivedAt: new Date().toISOString(), text: "same" };
  old.admit(agent, { ...base, id: "person", admissionKind: "person" });
  old.admit(agent, { ...base, id: "trigger", routineRunId: "old" });
  old.admit(agent, { ...base, id: "host", synthetic: true });
  const bus = new TestBus(registry, async () => assert.fail(), undefined, inbox());
  bus.holdUntil = new Promise(() => {});
  assert.equal(bus.recover(), 1);
  assert.deepEqual(inbox().pending().map(row => row.message.id), ["person"]);
});

for (const point of ["start", "finish"]) test("journal fault at " + point + " is visible and does not strand ownership", async () => {
  const dir = tempDir("journal-fault-"), path = join(dir, "runs"), saved = join(dir, "saved");
  const parsed = parseSchedule("@every 30m");
  assert.ok("schedule" in parsed);
  let calls = 0;
  const failures: string[] = [];
  const scheduler = new Scheduler({
    path, defaultAgent: () => "ada", now: () => new Date("2026-11-10T12:00:00Z"),
    due: async () => [{ slug: "watch", name: "Watch", path: "/p", schedule: parsed.schedule }],
    run: async () => {
      calls++;
      if (point === "finish" && calls === 1) { renameSync(path, saved); mkdirSync(path); }
      return { result: "done", tokens: 123 };
    },
  });
  scheduler.failExplain = failure => failures.push(failure.reason);
  if (point === "start") mkdirSync(path);
  await scheduler.tick();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls, point === "start" ? 0 : 1);
  assert.equal(scheduler.liveRunIn("routine/watch"), undefined);
  assert.match(failures[0]!, /journal unavailable/);
  rmdirSync(path);
  if (point === "finish") {
    renameSync(saved, path);
    const { RunLedger } = await import("./routine-ledger.ts");
    const loaded = new RunLedger(path, () => undefined, () => {}).read();
    assert.equal(loaded.find(row => row.event === "started")?.tokens, 123, "fresh reader recovers the usage checkpoint");
  }
  await scheduler.tick();
  assert.equal(scheduler.inFlight("watch"), false);
  if (point === "finish") assert.equal(scheduler.runs("watch")[0]?.tokens, 123);
  assert.equal((await scheduler.runNow("watch")).ok, true);
});

test("unverified prior processes block takeover and an isolation check cannot settle delivery", async () => {
  const path = join(tempDir("cut-scope-"), "ledger");
  const parsed = parseSchedule("@every 30m");
  assert.ok("schedule" in parsed);
  let starts = 0, connected = false;
  const newHost = () => new Scheduler({
    path, defaultAgent: () => "ada", now: () => new Date("2026-11-10T12:00:00Z"),
    due: async () => [{ slug: "watch", name: "Watch", path: "/p", schedule: parsed.schedule }],
    scopeBox: () => ({ executionScope: async (action, id) => ({ confirmed: connected && action === "close" && id === "box/id" }) }),
    run: async (...args) => {
      starts++;
      const run = args[9]!;
      run.activity!({ kind: "attempt", tool: "bash", id: "attempt" });
      run.activity!({ kind: "scope", scope: { agent: "ada", id: "box/id" } });
      run.activity!({ kind: "usage", tokens: 91 });
      await new Promise(() => {});
    },
  });
  const old = newHost();
  await old.tick();
  const id = old.liveRunIn("routine/watch")!.id;
  const next = newHost();
  await next.tick();
  assert.equal((await next.runNow("watch")).ok, false);
  assert.equal(next.isolationPending("watch")?.run, id);
  assert.equal(next.attestIsolation("watch", "wrong", "operator"), false);
  const { routineRunsRoute } = await import("../web/routine-runs-routes.ts");
  const verify = (admin: boolean) => routineRunsRoute("POST /api/schedules/receipt", new URL("http://localhost/"), next, {
    readJson: async () => ({ slug: "watch", run: id, verifiedStopped: true }),
    refused: () => false, by: () => "owner", owner: () => "owner", operator: () => admin, mayReadBox: () => true, mayReadAgent: () => true,
    agentOf: id => ({ id, name: id }), conversationOf: () => "main",
  });
  assert.equal((await verify(false))?.status, 403);
  assert.equal((await verify(true))?.status, 200);
  assert.equal(next.isolationPending("watch"), undefined);
  assert.equal(next.executions.result(id)?.tokens, 91);
  connected = true;
  const restored = newHost();
  await restored.tick();
  assert.equal((await restored.runNow("watch")).ok, false);
  assert.equal(restored.incidents.waiting("watch")[0]?.run, id);
  assert.equal(starts, 1);
});

test("webhook callers see a rejected journal admission in both modes", async () => {
  const path = join(tempDir("hook-fault-"), "ledger");
  const hook = { slug: "watch", name: "Watch", path: "/p", webhook: true };
  let calls = 0;
  const scheduler = new Scheduler({ path, defaultAgent: () => "ada", due: async () => [], hooked: async () => [hook],
    run: async () => { calls++; }, runAndSay: async () => { calls++; return ""; } });
  mkdirSync(path);
  for (const options of [{}, { wait: true as const }]) {
    const reply = await scheduler.fireWebhook(hook, "event", undefined, options);
    assert.ok(!reply.ok && reply.reason.includes("journal unavailable"));
    assert.equal(scheduler.inFlight("watch"), false);
  }
  assert.equal(calls, 0);
});

test("two live runs with a shared conversation require a matching execution identity", async () => {
  const parsed = parseSchedule("@every 30m");
  assert.ok("schedule" in parsed);
  const started: string[] = [];
  let release!: () => void;
  const hold = new Promise<void>(resolve => { release = resolve; });
  const scheduler = new Scheduler({
    path: null, defaultAgent: box => box, homeBox: () => "home",
    due: async () => ["one", "two"].map(boxId => ({ boxId, slug: "watch", name: "Watch", path: "/p", schedule: parsed.schedule })),
    run: async (...args) => { started.push(args[9]!.id); await hold; },
  });
  try {
    for (const box of ["one", "two"]) assert.ok((await scheduler.runNow("watch", box)).ok);
    assert.equal(started.length, 2);
    assert.equal(scheduler.liveRunIn("routine/watch"), undefined);
    assert.equal(scheduler.liveRunIn("routine/watch", "wrong"), undefined);
    for (const id of started) assert.equal(scheduler.liveRunIn("routine/watch", id)?.id, id);
  } finally { release(); }
});
test("an unconfirmed operation blocks new windows and other alert ids until each attempt is verified", async () => {
  const { routineAction } = await import("./routine-retry-policy.ts");
  const path = join(tempDir("uncertain-"), "ledger");
  const hook = { slug: "collect", name: "Collect", path: "/p", webhook: true };
  const parsed = parseSchedule("@every 1m");
  assert.ok("schedule" in parsed);
  let starts = 0, now = Date.now();
  const make = () => new Scheduler({
    path, defaultAgent: () => "ada", now: () => new Date(now),
    due: async () => [{ ...hook, schedule: parsed.schedule }],
    hooked: async () => [hook], run: async () => { starts++; },
    runAndSay: async (_agent, _prompt, _tools, _slug, run) => {
      starts++;
      if (starts === 1) {
        await routineAction(run, "Tell", {}, async () => ({ text: "done", outcome: "ok" }));
        await routineAction(run, "edit_file", {}, async () => ({ text: "no acknowledgement", outcome: "unknown" }));
        await routineAction(run, "bash", {}, async () => { throw Error("timeout"); });
      }
      return { result: "done", said: "ok" };
    },
  });
  const fire = (s: Scheduler, alertId: string) => s.fireWebhook(hook, JSON.stringify({ alertId }), undefined, { wait: true });
  await fire(make(), "A1");
  const second = make();
  assert.equal((await fire(second, "A2")).ok, false);
  const held = second.incidents.waiting("collect");
  assert.deepEqual(held.map(row => row.receipt.action), ["edit_file", "bash"]);
  assert.notEqual(held[0]!.receipt.id, held[1]!.receipt.id);
  const confirm = (s: Scheduler, row: typeof held[number]) => s.incidents.confirm("collect", row.run, row.receipt.id, true, "owner", () => true);
  assert.ok(confirm(second, held[1]!));
  assert.equal(confirm(second, held[1]!), false);
  now += 120_000;
  const third = make();
  await third.tick();
  assert.equal(starts, 1);
  assert.equal(third.incidents.done("collect", "A1"), false);
  assert.deepEqual(third.incidents.waiting("collect"), held.slice(0, 1));
  assert.ok(confirm(third, held[0]!));
  assert.equal((await fire(make(), "A2")).ok, true);
  assert.equal(starts, 2);
});

test("restart folds only unmatched attempts, including two calls of the same tool", async () => {
  const { RoutineExecutions } = await import("./routine-execution.ts");
  const ledger = new RoutineExecutions();
  const base = { slug: "watch", run: "r", agent: "ada", boot: "old", at: new Date().toISOString() };
  ledger.note({ ...base, event: "started", execution: { boot: "old", id: "r", root: "r" } });
  for (const id of ["a", "b"]) ledger.note({ ...base, event: "execution", activity: { kind: "attempt", id, tool: "bash" } });
  ledger.note({ ...base, event: "execution", activity: { kind: "result", id: "a", outcome: "ok" } });
  ledger.note({ ...base, boot: "wrong", event: "execution", activity: { kind: "result", id: "b", outcome: "ok" } });
  assert.ok(ledger.write("watch", "finished", { ...base, code: "interrupted" }, row => {
    assert.equal(row.effect, "unknown");
    assert.deepEqual(row.pendingEffects, [{ id: "b", tool: "bash" }]);
  }));
});

test("only verified delivery discharges a desktop attempt when the business postcondition is unknown", async () => {
  const { RoutineExecutions } = await import("./routine-execution.ts");
  const ledger = new RoutineExecutions();
  const base = { slug: "watch", run: "r", boot: "old", at: new Date().toISOString() };
  ledger.note({ ...base, event: "started", execution: { boot: "old", id: "r", root: "r" } });
  for (const delivery of ["unknown", "delivery_uncertain", "delivered_unverified", "delivered_verified"] as const) {
    ledger.note({ ...base, event: "execution", activity: { kind: "attempt", id: delivery, tool: "computer" } });
    ledger.note({ ...base, event: "execution", activity: { kind: "result", id: delivery, outcome: "unknown", delivery } });
  }
  assert.deepEqual(ledger.open.get("watch")?.pendingEffects?.map(e => e.id), ["unknown", "delivery_uncertain", "delivered_unverified"]);
});

test("durable owners distinguish human prompts, child scopes and retired routines under the same name", async () => {
  const dir = tempDir("routine-owners-"), path = join(dir, "turns");
  const old = new TurnLedger(path);
  const base = { agentId: "ada", conversation: "routine/watch", about: "same" };
  old.begin({ ...base, id: "legacy" });
  old.begin({ ...base, id: "person", recoveryOwner: { kind: "person" } });
  const scope = { tools: ["read_file"], principalId: "chris", lineage: { id: "root", participants: [{ agent: "ada", conversation: "routine/watch", box: "b" }] } };
  old.begin({ ...base, id: "child", recoveryOwner: { kind: "child", scope } });
  old.begin({ ...base, id: "retired", routineRunId: "gone", recoveryOwner: { kind: "person" } });
  const { resumeMarkerOf } = await import("./resume-shape.ts");
  const { schedulerAdmission } = await import("../agents/routine-identity.ts");
  const { routinePeerScope } = await import("./child-scope.ts");
  const { resolveTurnWorkId } = await import("./routine-outcome.ts");
  const live = recoveryTurns(new TurnLedger(path));
  assert.deepEqual(live.map(t => t.id), ["person", "child"]);
  assert.deepEqual(resumeMarkerOf(live[1]!).recoveryOwner, { kind: "child", scope });
  for (const turn of live) assert.equal(schedulerAdmission({ ...base, synthetic: true, resumeOf: resumeMarkerOf(turn) } as unknown as InboundMessage), false);
  assert.equal(routinePeerScope(base as unknown as Parameters<typeof routinePeerScope>[0]), undefined);
  assert.equal(resolveTurnWorkId({}, [{}], undefined, undefined, undefined, () => "new"), "new");
  assert.throws(() => resolveTurnWorkId({}, [{ routineRunId: "one" }, { routineRunId: "two" }], undefined, undefined, undefined, () => "new"));
});
test("a legacy interrupted run without a scope journal differs from a journal proving no lease", async () => {
  const { retireProcesses } = await import("./routine-resources.ts");
  const start = { event: "started" as const, slug: "watch", at: new Date().toISOString(), agent: "ada", run: "legacy" };
  assert.equal(await retireProcesses(start), false);
  assert.equal(await retireProcesses({ ...start, scopes: [] }), true);
});

test("recovery requires consistent custody and keeps host notices tool-free", async () => {
  const { recoveredMessage } = await import("../agents/recovery-identity.ts");
  const base: InboundMessage = { id: "one", fromId: "user", fromName: "user", priority: false, receivedAt: new Date().toISOString(), text: "same" };
  const human = { ...base, admissionKind: "person", execution: { kind: "root", source: "person", subject: "local-owner" } } as const;
  assert.equal(recoveredMessage("a", human), human);
  assert.equal(recoveredMessage("a", { ...human, admissionKind: "host" }), undefined);
  for (const source of ["peer", "child", "steer"] as const)
    assert.equal(recoveredMessage("a", { ...base, execution: { kind: "derived", source, id: "one" } }), undefined);
  const notice = recoveredMessage("a", { ...base, execution: { kind: "host", source: "notice" } });
  assert.deepEqual(notice?.toolScope, []);
  assert.equal(notice?.steerable, false);
});
