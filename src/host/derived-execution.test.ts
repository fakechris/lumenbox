import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { AgentRegistry } from "../agents/registry.ts";
import { WorkAttention } from "../agents/work-attention.ts";
import { TestBus } from "../agents/testing/bus.ts";
import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";
import { TaskStore } from "./tasks.ts";
import { newPursuit } from "./goal-mode.ts";
import { bindExecution, currentExecution, followScope, mayAct, parentCurrent, resultScope, scheduleScope } from "./derived-execution.ts";
import { workBox } from "./work-executor.ts";
import { PendingWork } from "./pending-work.ts";
import { Effects } from "./effects.ts";

useTempDirCleanup();

function fixture() {
  const home = tempDir("derived-execution-");
  const registry = new AgentRegistry(home);
  const owner = registry.create({ name: "Mia" }), peer = registry.create({name:"Ana"});
  const attention = new WorkAttention(join(home, "attention.json"));
  const bus = new TestBus(registry, async () => {}, () => {}, undefined, false, undefined, attention);
  const request = { id:"request", fromId:"user", admissionKind:"person" as const, fromName:"Chris", text:"Build", priority:false, receivedAt:"" };
  const work = attention.begin(owner.id, "main", [request])!;
  const host = { registry, bus, tasks: new TaskStore(join(home, "tasks.jsonl")) };
  const root = bindExecution(host, owner.id, "main", [request], work.id, work);
  const context = { agent: owner, conversation:"main", executionCheck:root, childTools:["read_file", "write_file"] };
  return { home, host, owner, peer, attention, work, request, context };
}

test("a peer inherits a ceiling and must still own the same request at the resource call", async () => {
  const {host, owner, peer, attention, work, request, context} = fixture();
  attention.link(work, owner.id, peer.id);
  const scope = structuredClone(followScope(context)!);
  const peerCheck = bindExecution(host, peer.id, "side", [{...request, fromId:owner.id, childScope:scope, work}], "child", work);
  assert.equal(currentExecution(peerCheck, "bash"), false);
  let writes = 0;
  const box = workBox({writeFile:async () => { writes++; }} as never, work, peer.id, "side", host.bus, undefined, peerCheck, "write_file")!;
  await box.writeFile("file", "before");
  host.registry.update(owner.id, {tools:["read_file"]});
  await assert.rejects(box.writeFile("file", "late"), /superseded/);
  assert.equal(currentExecution(peerCheck, "read_file"), true);
  attention.settle(work, "answered");
  assert.equal(currentExecution(peerCheck, "read_file"), false);
  assert.equal(writes, 1);
});

test("only an independently scheduled owner reminder can outlive the answer, and cancellation revokes it", () => {
  for (const end of ["answered", "cancelled"]) {
    const {host, owner, attention, work, context} = fixture();
    const due = structuredClone(scheduleScope(context)!);
    const callback = followScope(context)!;
    assert.ok(parentCurrent(host, owner.id, due));
    assert.ok(parentCurrent(host, owner.id, callback));
    if (end === "answered") attention.settle(work, "answered");
    else attention.cancel(work, "owner", "stop");
    assert.equal(parentCurrent(host, owner.id, due), end === "answered");
    assert.equal(parentCurrent(host, owner.id, callback), false);
  }
});

test("a callback losing custody during its await cannot deliver or register further work", async () => {
  const {home, host, attention, work, owner, context} = fixture();
  const pendingWork = new PendingWork(join(home, "pending.jsonl"));
  const scope = followScope(context)!;
  pendingWork.prepare({kind:"pause", agentId:owner.id, workId:work.id, parent:"main", child:"callback", brief:"check", data:{scope, approvalId:"card"}});
  let called = 0, deliveries = 0;
  const effects = new Effects({
    pendingWork, policy: {} as never, current:(agent, inherited) => parentCurrent(host, agent, inherited),
    mcp: () => ({ callFromHost: async () => {
      called++;
      attention.cancel(work, "owner", "stop");
      return {text:"late", effects:[{type:"remind", text:"later", after:"30m"}]};
    } }) as never,
    deliver:() => { deliveries++; return true; },
  });
  await effects.settleApproval("card", {how:"allowed"} as never);
  assert.equal(called, 1);
  assert.equal(deliveries, 0);
  assert.deepEqual(pendingWork.open(), []);
});

test("goal and task continuations recheck the board when the card is let go", () => {
  const {host, owner, peer, request} = fixture();
  const task = host.tasks.create({title:"quarterly", requester:"principal-user", assigneeId:owner.id, conversation:"main",
    pursuit:newPursuit({objective:"quarterly", workId:"quarterly"})})!;
  const goal = {taskId:task.id, workId:"quarterly", seq:1, personSeq:0};
  const checks = [{goal}, {taskBinding:{taskId:task.id, role:"executor" as const}}].map(fields =>
    bindExecution(host, owner.id, "main", [{...request, ...fields}], "quarterly"));
  assert.ok(checks.every(check => check.current()));
  host.tasks.update(task.id, {status:"dropped"}, "principal-user");
  assert.ok(checks.every(check => !check.current()));
});

test("a routine result restores only the owner, never the child worker profile", () => {
  const {context, owner, peer} = fixture();
  const scope = { ...followScope(context), runtime:"worker", routineParent:{runId:"r", agentId:owner.id, conversation:"room"} };
  const returned = resultScope(scope, owner.id, "room");
  assert.equal(returned.routineRunId, "r");
  assert.equal(returned.childScope?.runtime, undefined);
  assert.deepEqual(returned.childScope?.tools, context.childTools);
  for (const [agent, conversation] of [[peer.id, "room"], [owner.id, "side"]] as const) {
    const downstream = resultScope(scope, agent, conversation);
    assert.equal(downstream.routineRunId, undefined);
    assert.equal(downstream.childScope?.routineParent?.runId, "r");
  }
});

test("owner reminders on automatic cards survive answers and drain with separate tool ceilings", () => {
  const {host, owner, request} = fixture();
  const attention = new WorkAttention(undefined, () => 0, host.tasks.workRoots);
  const bus = new TestBus(host.registry, async () => {}, () => {}, undefined, false, undefined, attention);
  bus.holdUntil = new Promise(() => {});
  const world = {...host, bus};
  const admitted = host.tasks.workRoots.admission(attention).prepare(owner.id, request);
  assert.ok("message" in admitted);
  const work = attention.begin(owner.id, "main", [admitted.message])!;
  const executionCheck = bindExecution(world, owner.id, "main", [admitted.message], work.id, work);
  const scopes = ["read_file", "write_file"].map(tool => scheduleScope({agent:owner, conversation:"main", executionCheck, childTools:[tool]})!);
  attention.settle(work, "answered");
  for (const childScope of scopes) {
    assert.ok(parentCurrent(world, owner.id, childScope));
    bus.deliverSystem(owner.id, "due", "main", undefined, undefined, undefined, undefined, {childScope});
  }
  for (const scope of scopes) assert.deepEqual(bus.drain(owner.id, "main").map(m => m.childScope?.tools), [scope.tools]);
});

test("a task counted done does not end the execution already let in under it, and lets nothing new in (INV-3282)", () => {
  const { host, owner, peer, request, context } = fixture();
  const card = () => host.tasks.create({ title: "report", requester: "principal-user", assigneeId: owner.id, conversation: "main" })!;
  const bind = (taskId: string) => bindExecution(host, owner.id, "main", [{ ...request, taskBinding: { taskId, role: "executor" as const } }], "report");
  // Let in while the task was live; a person then counts it done.
  const done = card(); host.tasks.update(done.id, { status: "doing" }, owner.id);
  const running = bind(done.id);
  assert.equal(running.current(), true);
  host.tasks.update(done.id, { status: "done" }, "principal-user");
  assert.equal(host.tasks.get(done.id)!.status, "done");
  assert.equal(running.current(), true, "the turn that is finishing it goes on to its own end");
  // Nothing new starts on it: a fresh execution, as a restart or a late callback would build, is read strictly.
  assert.equal(bind(done.id).current(), false, "an ended task admits no new execution");
  // Nor does work derived from the first execution's line: whoever follows it is asked the strict question.
  const follow = followScope({ ...context, executionCheck: running })!;
  assert.equal(parentCurrent(host, peer.id, follow), false, "a done task is no parent for derived work");
  // Letting the task go still ends what runs under it.
  const dropped = card(); host.tasks.update(dropped.id, { status: "doing" }, owner.id);
  const let_go = bind(dropped.id); assert.equal(let_go.current(), true);
  host.tasks.update(dropped.id, { status: "dropped" }, "principal-user");
  assert.equal(let_go.current(), false, "a dropped task ends its execution");
  // Work under way is not handed to someone else (INV-3290): the change is refused, and the execution goes on.
  const moved = card(); host.tasks.update(moved.id, { status: "doing" }, owner.id);
  const kept = bind(moved.id); assert.equal(kept.current(), true);
  assert.match(host.tasks.update(moved.id, { assigneeId: peer.id }, "principal-user")!.coerced!, /stays theirs/);
  assert.deepEqual([host.tasks.get(moved.id)!.assigneeId, kept.current()], [owner.id, true]);
  // An execution that was never let in is not let in by the task ending as done afterwards.
  const never = card(); host.tasks.update(never.id, { status: "done" }, "principal-user");
  const late = bind(never.id);
  assert.equal(late.current(), false); assert.equal(late.current(), false, "asking twice does not admit it");
});

test("a request set aside: only a fork it started, found by its own open record, may go on under it (INV-3529)", () => {
  const { home, host, owner, attention, work, request } = fixture();
  const pendingWork = new PendingWork(join(home, "pending-work.jsonl")), world = { ...host, pendingWork };
  const east = pendingWork.prepare({ kind: "fork", agentId: owner.id, workId: work.id, parent: "main", child: "fork/east", brief: "east" });
  const stray = pendingWork.prepare({ kind: "fork", agentId: owner.id, workId: "another-request", parent: "main", child: "fork/stray", brief: "stray" });
  attention.settle(work, "waiting", "waiting for related work", "dependency");
  attention.begin(owner.id, "main", [{ ...request, id: "second", workRelation: "new" as const, steerable: false }]);
  assert.notEqual(attention.get(owner.id, "main")?.id, work.id, "the conversation is on another request");

  assert.equal(mayAct(world, work, owner.id), false, "the owner starts nothing new under it");
  assert.equal(mayAct(world, work, owner.id, { conversation: "main" }), false, "nor in the conversation that moved on");
  assert.equal(mayAct(world, work, owner.id, { conversation: "fork/east", fork: east }), true, "the fork goes on: a turn started in this process names it, and the record agrees");
  assert.equal(mayAct(world, work, owner.id, { conversation: "fork/east" }), true, "and so does one picked up after a restart, which names the interrupted turn: the conversation is what both have");
  assert.equal(mayAct(world, work, owner.id, { conversation: "fork/east", fork: stray }), false, "a turn that names another fork than the one its conversation is recorded for is refused");
  assert.equal(mayAct(world, work, owner.id, { conversation: "fork/west" }), false, "no record, nothing allowed: not guessed from the name of a conversation");
  assert.equal(mayAct(world, work, owner.id, { conversation: "fork/stray", fork: stray }), false, "a fork kept for another request does not act under this one");
  assert.equal(mayAct({ bus: host.bus }, work, owner.id, { conversation: "fork/east", fork: east }), false, "without the ledger there is nothing to stand on");

  const check = bindExecution(world, owner.id, "fork/east", [{ ...request, id: "open", work, execution: { kind: "derived", source: "child", id: east } }], "turn-1", work);
  assert.equal(check.current(), true, "the fork's own execution check reads the same");
  assert.equal(bindExecution(world, owner.id, "fork/east", [{ ...request, id: "open", work, execution: { kind: "derived", source: "child", id: stray } }], "turn-2", work).current(), false);

  pendingWork.commit([{ id: east, how: "aborted", why: "stopped" }]);
  assert.equal(mayAct(world, work, owner.id, { conversation: "fork/east", fork: east }), false, "stopped or reported, its record is closed and it runs nothing more");
  assert.equal(check.current(), false);
});

test("a request with the focus: a fork still acts by its own open record, never as the owner; cancelled, the record gives it nothing (INV-3529)", () => {
  const { home, host, owner, attention, work, request } = fixture();
  const pendingWork = new PendingWork(join(home, "pending-work.jsonl")), world = { ...host, pendingWork };
  const east = pendingWork.prepare({ kind: "fork", agentId: owner.id, workId: work.id, parent: "main", child: "fork/east", brief: "east" });
  const stray = pendingWork.prepare({ kind: "fork", agentId: owner.id, workId: "another-request", parent: "main", child: "fork/stray", brief: "stray" });
  // The request has the focus and its owner may act. A fork is that same agent, and still stands on its own record only.
  const bound = (conversation: string, fork: string) => bindExecution(world, owner.id, conversation, [{ ...request, id: "open", work, execution: { kind: "derived", source: "child", id: fork } }], "turn", work).current();
  assert.equal(mayAct(world, work, owner.id, { conversation: "main" }), true, "the owner, in its own conversation");
  assert.equal(mayAct(world, work, owner.id, { conversation: "fork/east", fork: east }), true, "the fork its record names");
  assert.equal(bound("fork/east", east), true);
  assert.equal(mayAct(world, work, owner.id, { conversation: "fork/east", fork: stray }), false, "a turn naming another fork does not pass as the owner");
  assert.equal(bound("fork/east", stray), false);
  assert.equal(mayAct(world, work, owner.id, { conversation: "fork/west" }), false, "a fork with no record does not pass as the owner");
  assert.equal(mayAct(world, work, owner.id, { conversation: "fork/stray", fork: stray }), false, "nor one kept for another request");
  const closed = pendingWork.prepare({ kind: "fork", agentId: owner.id, workId: work.id, parent: "main", child: "fork/done", brief: "done" });
  pendingWork.commit([{ id: closed, how: "done" }]);
  assert.equal(mayAct(world, work, owner.id, { conversation: "fork/done", fork: closed }), false, "nor one whose record is closed");
  assert.equal(bound("fork/done", closed), false);
  attention.cancel(work, "owner", "not needed");
  assert.equal(mayAct(world, work, owner.id, { conversation: "fork/east", fork: east }), false);
});
