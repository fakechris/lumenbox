import assert from "node:assert/strict";
import { test } from "node:test";
import { join } from "node:path";
import { WorkAttention, type CurrentWork } from "../agents/work-attention.ts";
import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";
import { newPursuit } from "./goal-mode.ts";
import { TaskStore, type Task } from "./tasks.ts";
import { jobAvailabilityChanged, settleWorkTurn, dispatchablePursuit, requestOutcome, requestWait, type RequestFacts } from "./request-settlement.ts";
import { holdsConversation } from "./task-attention.ts";
import { workWait } from "./work-reading.ts";
import { owedTo, owedCount, reconsider } from "./work-owed.ts";
useTempDirCleanup();

const root: CurrentWork = {
  id: "w",
  owner: "a",
  conversation: "main",
  epoch: 1,
  generation: 4,
  taskId: "t1",
  messages: ["m"],
  awaiting: [],
  peers: [],
  status: "running",
};
const active = { ...newPursuit({ objective: "work", workId: "w" }), completion: "answer" as const };
const store = new TaskStore(null);
const card = store.create({
  title: "work",
  requester: "person",
  assigneeId: "a",
  conversation: "main",
  workRoot: { automatic: true, state: root },
})!;
const now = Date.parse("2026-12-14T10:00Z");
const date = new Date(now + 3600000).toISOString();
const facts: RequestFacts = {
  work: root,
  how: "done",
  unfinished: true,
  requested: false,
  confirmation: false,
  owed: false,
  now,
};
const scenarios = {
  none: {},
  active: { pursuit: active },
  paused: { pursuit: { ...active, status: "paused" as const } },
  cleared: { pursuit: { ...active, status: "cleared" as const } },
  verifying: { pursuit: { ...active, status: "verifying" as const } },
  foreign: { pursuit: { ...active, workId: "foreign" } },
  dated: { due: date },
  spent: { due: new Date(now - 1).toISOString() },
  withdrawn: {
    mandate: {
      by: "p",
      grantedAt: date,
      strength: "explicit" as const,
      withdrawn: { at: date, by: "p", reason: "revoked" },
    },
  },
  cancelled: {
    workRoot: {
      ...card.workRoot!,
      cancellation: { ...root, by: "p", at: date, reason: "cancelled", participants: ["a"], resources: [] },
    },
  },
  stale: { workRoot: { ...card.workRoot!, state: { ...root, generation: 5 } } },
  superseded: { workRoot: { ...card.workRoot!, state: { ...root, epoch: 2 } } },
  moved: { assigneeId: "b" },
  elsewhere: { conversation: "side" },
  dropped: { status: "dropped" as const },
  delivered: { status: "done" as const },
};
const bits = [false, true];
for (const [name, change] of Object.entries(scenarios)) {
  test("request settlement invariants with " + name + " registration", () => {
    for (const unfinished of bits)
      for (const requested of bits)
        for (const confirmation of bits)
          for (const owed of bits)
            for (const lacking of [undefined, "browser"])
              for (const how of ["done", "failed", "incomplete", "empty_output"]) {
                const task = { ...card, ...change };
                const input = { ...facts, unfinished, requested, confirmation, owed, lacking, how };
                let attempts = 0;
                const result = requestOutcome(
                  input,
                  () => task,
                  () => {
                    attempts++;
                    return true;
                  },
                );
                const context = JSON.stringify({ name, unfinished, requested, confirmation, owed, lacking, how });
                if (name === "dated" && !confirmation && !lacking && !owed && how === "done")
                  assert.equal(result.wait, "scheduled");
                // A done card's request has one reading, however the turn ended (INV-3423): it waits for what it is still owed and is
                // answered otherwise. The turn's own failure is on the turn's record, not kept as a request behind a done card.
                if (name === "delivered") {
                  assert.deepEqual(result, owed ? { status: "waiting", wait: "dependency", reason: "waiting for related work", onDrain: "answered" } : { status: "answered" }, context);
                  assert.equal(attempts, 0, context);
                  continue;
                }
                if (result.status === "answered") {
                  assert.ok(!unfinished && !confirmation && !owed && !lacking && how === "done", context);
                } else {
                  assert.ok(result.reason && result.wait, context);
                  if (result.wait === "plan") assert.equal(name, "active", context);
                  if (result.wait === "scheduled") assert.equal(name, "dated", context);
                  if (confirmation) assert.equal(result.wait, "confirmation", context);
                  else if (lacking) assert.equal(result.wait, "capability", context);
                  else if (owed && how === "done") assert.equal(result.wait, "dependency", context);
                  else if (how === "done" && unfinished) {
                    assert.equal(
                      result.wait,
                      name === "dated" ? "scheduled" : name === "active" && requested ? "plan" : "handoff",
                      context,
                    );
                  }
                }
                if (attempts)
                  assert.ok(
                    attempts === 1 &&
                      requested &&
                      unfinished &&
                      !confirmation &&
                      !lacking &&
                      how === "done" &&
                      (name === "none" || name === "spent"),
                    context,
                  );
              }
  });
}

test("changing any one field of a valid request identity invalidates its wake", () => {
  for (const receipt of [{ pursuit: active }, { due: date }]) {
    for (const [key, value] of Object.entries(root)) {
      if (typeof value !== "string" && typeof value !== "number") continue;
      if (key === "status") continue;
      const other = { ...root, [key]: typeof value === "number" ? value + 1 : value + "-other" };
      for (const [work, state] of [[root, other], [other, root]] as const) {
        const task = { ...card, ...receipt, workRoot: { ...card.workRoot!, state } };
        const result = requestOutcome({ ...facts, work, requested: true }, () => task, () => assert.fail(key));
        assert.equal(result.wait, "handoff", key);
      }
    }
  }
});

test("a stale active flag alone cannot reclaim a returned or settled request", () => {
  for (const state of [
    { ...root, status: "waiting" as const, wait: "handoff" as const },
    { ...root, status: "answered" as const },
    { ...root, status: "cancelled" as const },
  ]) {
    const task = { ...card, pursuit: active, workRoot: { ...card.workRoot!, state } };
    assert.equal(dispatchablePursuit(task), false);
    assert.equal(dispatchablePursuit({ ...task, workRoot: card.workRoot }), true);
  }
});

test("registration is checked after the write, including replacement and revocation races", () => {
  const input = { ...facts, requested: true };
  for (const [name, change] of Object.entries(scenarios)) {
    let attempts = 0;
    const result = requestOutcome(
      input,
      () => (attempts ? { ...card, ...change } : card),
      () => {
        attempts++;
        return true;
      },
    );
    assert.equal(attempts, 1, name);
    assert.equal(result.wait, name === "active" ? "plan" : name === "dated" ? "scheduled" : "handoff", name);
  }
  for (const accepted of bits) {
    let wrote = false;
    const outcome = requestOutcome(
      input,
      () => (wrote ? undefined : card),
      () => {
        wrote = true;
        return accepted;
      },
    );
    assert.equal(outcome.wait, "handoff");
  }
});

test("only a matching persisted registration authorizes next-slice, including after restart", () => {
  const path = join(tempDir("request-restart-"), "tasks.jsonl");
  const tasks = new TaskStore(path);
  const task = tasks.create({
    title: "work",
    requester: "person",
    assigneeId: "a",
    conversation: "main",
    workRoot: { automatic: true, state: root },
  })!;
  const decision = requestOutcome(
    { ...facts, requested: true },
    () => tasks.get(task.id),
    () => {
      tasks.setPursuit(task.id, (p) => p, "test", undefined, undefined, active);
      return true;
    },
  );
  assert.equal(decision.wait, "plan");
  const focus = new WorkAttention(undefined, () => 1, tasks.workRoots);
  focus.settle(root, decision.status, decision.reason, decision.wait);
  for (let i = 0; i < 2; i++) {
    const disk = new TaskStore(path);
    const restored = new WorkAttention(undefined, () => 1, disk.workRoots);
    assert.equal(restored.byId("w")?.wait, i ? "handoff" : "plan");
    assert.equal(workWait(disk.get(task.id)!, { questionPending: false })?.endsWhen, i ? "person-decides" : "next-slice");
    disk.setPursuit(task.id, (p) => ({ ...p, status: "paused", pausedReason: "person" }), "paused");
  }
});

test("a date and a continuation may coexist but the root authorizes only one next action", () => {
  for (const requested of bits) {
    const task = { ...card, pursuit: active, due: date, actedAt: new Date(now).toISOString() };
    const result = requestOutcome({ ...facts, requested }, () => task);
    assert.equal(result.wait, requested ? "plan" : "scheduled");
    const state = { ...root, status: "waiting" as const, wait: result.wait };
    const waiting = { ...task, workRoot: { ...card.workRoot!, state } };
    assert.equal(requestWait(waiting), result.wait);
    assert.equal(dispatchablePursuit(waiting), requested);
    const spent = { ...waiting, actedAt: new Date(Date.parse(date) + 1).toISOString() };
    assert.equal(requestWait(spent), requested ? "plan" : "handoff");
  }
});

test("a recovered legacy plan or missing date does not authorize an autonomous run", () => {
  for (const wait of [undefined, "unknown" as never]) {
    const state = { ...root, status: "waiting" as const, wait };
    assert.equal(holdsConversation({ workRoot: { state } }), wait === undefined);
  }
  for (const wait of ["plan", "scheduled"] as const) {
    const state = { ...root, status: "waiting" as const, wait };
    const task = { ...card, workRoot: { state } };
    assert.equal(requestWait(task), "handoff");
    assert.equal(workWait(task, { questionPending: false })?.endsWhen, "person-decides");
  }
});

test("an unrelated reminder, routine or other request never pays this request's debt", () => {
  for (const workId of ["other", root.id])
    for (const kind of ["fork", "reminder", "command"] as const) {
      const owed = owedTo({ approvals: () => [], queued: () => 0, ledger: () => [{ kind, workId, id: "x" }] }, root);
      const outcome = requestOutcome({ ...facts, owed: owedCount(owed) > 0 }, () => card);
      assert.equal(outcome.wait, workId === root.id && kind === "fork" ? "dependency" : "handoff");
    }
});

for (const requested of bits) test("restart and quiet dependency drain preserve continuation request = " + requested, () => {
  const path = join(tempDir("dependency-restart-"), "tasks.jsonl");
  const store = new TaskStore(path);
  const task = store.create({
    title: "remaining work",
    requester: "person",
    assigneeId: "a",
    conversation: "main",
    workRoot: { automatic: true, state: root },
  })!;
  const focus = new WorkAttention(undefined, () => 1, store.workRoots);
  const decision = requestOutcome({ ...facts, owed: true, requested }, () => store.get(task.id), () => {
    store.setPursuit(task.id, p => p, "test", undefined, undefined, active);
    return true;
  });
  assert.equal(decision.status, "waiting");
  focus.settle(root, decision.status, decision.reason, decision.wait, decision.onDrain);
  assert.equal(dispatchablePursuit(store.get(task.id)!), false);
  const tasks = new TaskStore(path);
  const attention = new WorkAttention(undefined, () => 1, tasks.workRoots);
  let wakes = 0;
  const world = {
    tasks,
    attention,
    active: () => false,
    approvals: () => [],
    queued: () => 0,
    ledger: () => [],
    wake: () => {
      wakes++;
    },
    log: () => {},
  };
  assert.equal(reconsider(world, "w"), "returned");
  assert.equal(reconsider(world, "w"), "not-waiting");
  assert.equal(wakes, 1);
  assert.equal(attention.byId("w")?.wait, requested ? "plan" : "handoff");
  assert.equal(dispatchablePursuit(tasks.get(task.id)!), requested);
  assert.notEqual(tasks.get(task.id)?.status, "done");
  assert.equal(tasks.get(task.id)?.workRoot?.state.onDrain, undefined);
});

test("the work boundary can issue one retry notice only to a waiting person after successful settlement", () => {
  const message = { fromId: "user", fromName: "user", admissionKind: "person" as const, text: "check", priority: false, id: "ask", receivedAt: "" };
  for (const origin of ["person", "internal", "joined", "stale", "cancelled", "member", "confirmation", "dependency", "person with dependency", "store failure"]) {
    const attention = new WorkAttention();
    const stamp = attention.begin("a", "main", [message])!;
    const internal = { ...message, id: "return", admissionKind: "host" as const, synthetic: true, work: stamp };
    if (origin === "cancelled") attention.cancel(stamp, "person", "stop");
    if (origin === "store failure") attention.settle = () => { throw new Error("write failed"); };
    const settle = () => settleWorkTurn({
      attention, stamp: origin === "stale" ? { ...stamp, generation: stamp.generation + 1 } : stamp,
      agent: origin === "member" ? "b" : "a", conversation: "main", chinese: false, how: "empty_output",
      inputs: origin === "joined" ? [internal, message] : ["internal", "dependency"].includes(origin) ? [internal] : [message],
      facts: () => ({ ...facts, how: "empty_output", confirmation: origin === "confirmation", owed: origin.endsWith("dependency") }),
      register: () => false, read: () => undefined,
    });
    if (origin === "store failure") { assert.throws(settle, /write failed/); continue; }
    assert.equal(!!settle().notice, ["person", "joined"].includes(origin), origin);
    assert.equal(settle().notice, undefined, "replay: " + origin);
    const after = attention.byId(stamp.id);
    if (origin === "person with dependency") assert.deepEqual([after?.wait, after?.onDrain], ["dependency", "reassess"]);
    if (origin === "internal" || origin === "dependency") assert.equal(after?.status, "running");
    if (origin === "cancelled") assert.equal(after?.status, "cancelled");
  }
});

test("an unsolicited turn has no failure verdict, including at restart and when dependencies drain", () => {
  for (const how of ["empty_output", "failed", "aborted", "silent", "unknown"]) {
    const path = join(tempDir("work-reader-"), "tasks.jsonl");
    const store = new TaskStore(path);
    const task = store.create({ title: "check", requester: "person", assigneeId: "a", conversation: "main",
      workRoot: { automatic: true, state: { ...root, status: "waiting", wait: "dependency", onDrain: "answered" } } })!;
    const load = (tasks: TaskStore) => new WorkAttention(undefined, () => 1, tasks.workRoots);
    const attention = load(store);
    const before = attention.byId(root.id)!;
    const check = (reader: WorkAttention) => {
      const current = reader.byId(root.id)!;
      assert.deepEqual([current.status, current.wait, current.onDrain], ["waiting", "dependency", "answered"], how);
    };
    for (const fromId of ["system", "peer", "user"]) {
      const input = { id: "event", text: "report", fromId, fromName: fromId, priority: false, receivedAt: "", synthetic: true, work: before };
      const stamp = attention.begin("a", "main", [input])!;
      assert.ok(stamp);
      check(load(new TaskStore(path)));
      const result = settleWorkTurn({ stamp, attention, agent: "a", conversation: "main", inputs: [input], how, chinese: true,
        category: "unknown", read: () => store.get(task.id), register: () => assert.fail(), facts: () => assert.fail("no new decision") });
      assert.deepEqual(result, {});
      attention.interruptedTurn(stamp, "bus fallback");
      check(attention);
    }
    const tasks = new TaskStore(path), restored = load(tasks);
    check(restored);
    assert.equal(requestWait(tasks.get(task.id)!), "dependency");
    assert.equal(reconsider({ tasks, attention: restored, active: () => false, approvals: () => [], queued: () => 0,
      ledger: () => [], wake: () => {}, log: () => {} }, root.id), "ended");
    assert.equal(load(new TaskStore(path)).byId(root.id)?.status, "answered");
  }
});

test("a reader can settle after the job box recovers, but cannot overwrite a new decision", () => {
  for (const confirmed of bits) {
    const attention = new WorkAttention();
    const message = { fromId: "user", fromName: "user", text: "check", id: "work", receivedAt: "", priority: false };
    const work = attention.begin("a", "main", [{ ...message, admissionKind: "person" }])!;
    attention.settle(work, "waiting", "awaiting check", "dependency");
    jobAvailabilityChanged(attention, work, "a", false);
    const input = { ...message, id: "reader", synthetic: true, work };
    const stamp = attention.begin("a", "main", [input])!;
    assert.equal(attention.byId(work.id)?.wait, "capability");
    jobAvailabilityChanged(attention, work, "a", true);
    if (confirmed) attention.settle(work, "waiting", "Confirm?", "confirmation");
    settleWorkTurn({ attention, stamp, agent: "a", conversation: "main", inputs: [input], how: "done", chinese: false,
      facts: () => ({ ...facts, how: "done", unfinished: false, owed: true }), read: () => undefined, register: () => false });
    const current = attention.byId(work.id)!;
    assert.deepEqual([current.wait, current.onDrain], confirmed ? ["confirmation", undefined] : ["dependency", "answered"]);
  }
});
