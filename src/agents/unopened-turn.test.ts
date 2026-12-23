// A turn that fails while opening never reaches the place that settles its request (turn.ts `finish`). The bus's one exit
// settles it instead, so the record does not go on saying "running" with nothing running (INV-3423).
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { admitProgressMessage } from "../host/progress-admission.ts";
import { taskStage } from "../host/task-stage.ts";
import { TaskStore } from "../host/tasks.ts";
import { executionOf } from "../host/work-execution.ts";
import type { InboundMessage } from "./admitted-message.ts";
import { AgentBus, type TurnRunner } from "./bus.ts";
import type { BusEvent } from "./bus-event.ts";
import { Inbox } from "./inbox.ts";
import { personRoot } from "./principal-root.ts";
import { AgentRegistry } from "./registry.ts";
import { COMPLETED } from "./turn-outcome.ts";
import { WorkAttention } from "./work-attention.ts";

function world(dir: string, run: TurnRunner) {
  const registry = new AgentRegistry(join(dir, "agents"));
  const tasks = new TaskStore(join(dir, "tasks.jsonl")), inbox = new Inbox<InboundMessage>(join(dir, "inbox.jsonl"));
  const focus = new WorkAttention(undefined, () => 0, tasks.workRoots);
  const events: BusEvent[] = [];
  // Deferred start, as the orchestrator builds it: the runner acknowledges once its own record has the messages.
  const bus = new AgentBus(registry, run, event => events.push(event), inbox, true, (id, message) => admitProgressMessage(tasks, id, message), focus, tasks.workRoots.admission(focus));
  return { registry, tasks, inbox, focus, bus, events };
}

test("a turn that fails while opening leaves its request waiting, with why; the next start takes the kept message up", async () => {
  const dir = mkdtempSync(join(tmpdir(), "unopened-turn-"));
  try {
    const w = world(dir, async () => { throw new Error("box did not answer"); });
    const ada = w.registry.create({ name: "Ada" });
    w.bus.sendFromUser(ada.id, "Reconcile the March invoices", { execution: personRoot("p-mia"), principalId: "p-mia", messageId: "m1" });
    await assert.rejects(w.bus.runExclusive(ada.id, { userDriven: true }), /box did not answer/);
    await w.bus.idle();

    const ended = w.events.find(event => event.type === "turn_ended");
    assert.deepEqual(ended?.type === "turn_ended" && [ended.outcome.how, ended.outcome.how === "failed" && ended.outcome.phase], ["failed", "opening"]);
    assert.equal(w.bus.anyTurnOf(ada.id), false);
    const task = w.tasks.list()[0]!, root = w.focus.byId(task.workRoot!.state.id)!;
    assert.deepEqual([root.status, root.wait, root.reason], ["waiting", "interrupted", "the turn could not start: box did not answer"], "the request says nothing runs it, and why");
    assert.equal(executionOf(task), "waiting");
    assert.notEqual(taskStage(task, { undelivered: false, questionPending: false, active: false, reviewerIsAgent: false }), "working", "the page does not draw it as working");
    assert.equal(w.inbox.pending().length, 1, "the message is kept for the next start");

    // The next start reads the same waiting request and runs the kept message.
    const ran: string[] = [];
    const again = world(dir, async (_agent, inbound, _signal, _conversation, acknowledge) => { acknowledge(); ran.push(...inbound.map(message => message.text)); return COMPLETED; });
    assert.deepEqual([again.focus.byId(root.id)?.status, again.focus.byId(root.id)?.wait], ["waiting", "interrupted"]);
    assert.equal(again.bus.recover(), 1);
    await again.bus.idle();
    assert.deepEqual(ran, ["Reconcile the March invoices"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a turn that closed itself is left as it settled: the exit does not overwrite it", async () => {
  const dir = mkdtempSync(join(tmpdir(), "unopened-turn-"));
  try {
    const w = world(dir, async (_agent, inbound, _signal, _conversation, acknowledge) => {
      acknowledge();
      w.focus.settle(inbound[0]!.work!, "answered"); // what turn.ts `finish` does for a turn that answered
      return COMPLETED;
    });
    const ada = w.registry.create({ name: "Ada" });
    w.bus.sendFromUser(ada.id, "What day is it?", { execution: personRoot("p-mia"), principalId: "p-mia", messageId: "m1" });
    await w.bus.runExclusive(ada.id, { userDriven: true });
    await w.bus.idle();
    assert.equal(w.focus.byId(w.tasks.list()[0]!.workRoot!.state.id)?.status, "answered");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("when that record cannot be written, the turn still leaves flight and tells its end: the exit does not stop half way", async () => {
  const dir = mkdtempSync(join(tmpdir(), "unopened-turn-"));
  try {
    const w = world(dir, async () => { throw new Error("box did not answer"); });
    const ada = w.registry.create({ name: "Ada" });
    w.bus.sendFromUser(ada.id, "Reconcile the April invoices", { execution: personRoot("p-mia"), principalId: "p-mia", messageId: "m1" });
    const settle = w.focus.settle.bind(w.focus);
    w.focus.settle = ((...args: Parameters<typeof settle>) => { if (args[3] === "interrupted") throw new Error("disk full"); return settle(...args); }) as typeof settle;
    await assert.rejects(w.bus.runExclusive(ada.id, { userDriven: true }));
    await w.bus.idle();
    const ended = w.events.find(event => event.type === "turn_ended");
    assert.equal(ended?.type === "turn_ended" && ended.outcome.how, "failed", "its one terminal event was told");
    assert.equal(ended?.type === "turn_ended" && ended.outcome.how === "failed" && ended.outcome.error, "box did not answer", "as its own failure, not the bookkeeping's");
    assert.equal(w.bus.anyTurnOf(ada.id), false, "and nothing is left in flight");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
