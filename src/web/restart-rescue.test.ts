/**
 * A start, as the three recoveries see it together (INV-2839).
 *
 * The turn ledger continues an interrupted turn, the delivery book sends the reply that is
 * owed, and the rescue reopens tasks nobody is working on. The rescue used to be told that
 * nothing was live, so a task the other two were about to finish was reopened and its chat
 * told "I lost track of it" — and then sent the answer. These scenarios run the recoveries
 * through the function the server runs them with (start-recovery.ts), on real stores, and count
 * what the chat receives.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import type Anthropic from "@anthropic-ai/sdk";
import { rescueAfterRestart, settleAnsweredCard } from "./restart-rescue.ts";
import { AgentRegistry } from "../agents/registry.ts";
import { Deliveries } from "../host/deliveries.ts";
import { DeliveryRecovery } from "../host/delivery-recovery.ts";
import { Orchestrator } from "../host/orchestrator.ts";
import { Outbox } from "../host/outbox.ts";
import { StepLedger, TurnLedger } from "../host/resume.ts";
import { StartGate } from "../host/start-gate.ts";
import { inHandFor, recoverThenOpen, type Recovered } from "../host/start-recovery.ts";
import { TaskStore } from "../host/tasks.ts";
import { fakeModel } from "../host/testing/fake-model.ts";
import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";

useTempDirCleanup();

const ROOM = "feishu-oc_room";
const CHAT = "feishu:oc_room";

const say = (text: string) => ({
  id: "m", type: "message", role: "assistant", model: "scenario",
  content: [{ type: "text", text, citations: [] }],
  stop_reason: "end_turn", stop_sequence: null,
  usage: { input_tokens: 1, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
}) as unknown as Anthropic.Message;

function installation() {
  const home = tempDir("agentbox-restart-rescue-");
  process.env.AGENTBOX_HOME = home;
  const registry = new AgentRegistry(join(home, "agents"));
  const ada = registry.create({ name: "Ada" });
  const tasksPath = join(home, "tasks.jsonl"), ledgerPath = join(home, "turns.jsonl"), stepsPath = join(home, "turn-steps.jsonl");
  const deliveries = new Deliveries(join(home, "deliveries.jsonl"));
  /** Everything the chat was sent, across every start. */
  const chat: string[] = [];
  const page: string[] = [];
  return {
    ada, registry, deliveries, chat, page,
    board: () => new TaskStore(tasksPath),
    ledger: () => new TurnLedger(ledgerPath),
    steps: () => new StepLedger(stepsPath),
    /** One process: the stores are read again from disk and the recoveries run in the server's order. */
    start: async (answer = "unused", sweepAtWorstMoment = false) => {
      const tasks = new TaskStore(tasksPath);
      const orchestrator = new Orchestrator({ registry, useBox: false, inbox: null, tasks, turns: new TurnLedger(ledgerPath), steps: new StepLedger(stepsPath), client: fakeModel(() => say(answer)) });
      const gate = new StartGate<Recovered>();
      orchestrator.bus.holdUntil = gate.opened;
      const inHand = inHandFor(orchestrator, () => deliveries.pending());
      const replies = new DeliveryRecovery({
        deliveries, outbox: new Outbox(join(home, "outbox.jsonl")), decisionsPath: join(home, "delivery-dispositions.jsonl"),
        workingSnapshot: inHand.turns, task: id => tasks.get(id), isWorking: row => inHand.turn(row.agentId, row.conversation),
        reply: row => row.messageId !== undefined ? orchestrator.replyForMessage(row.agentId, row.messageId, row.conversation) : orchestrator.replySince(row.agentId, row.before, row.conversation),
        send: async (row, text) => { chat.push(text); settleAnsweredCard(tasks, row, orchestrator.jobWatch.openJobs(row.agentId, row.conversation).length > 0); },
      });
      const firstSweep = replies.sweep();
      let worstMoment: Promise<void> | undefined;
      const { turns: picked, rescued } = await recoverThenOpen({
        host: orchestrator, gate, inHand, log: () => {},
        rescue: behind => {
          // The periodic sweep, arriving when every interrupted turn has been closed and its continuation has not begun.
          if (sweepAtWorstMoment) worstMoment = replies.sweep();
          return rescueAfterRestart({
            tasks, behind,
            chatKeyFor: conversation => (conversation === ROOM ? CHAT : undefined),
            push: async (_chatKey, message) => { chat.push(message); },
            announce: (_taskId, message) => { page.push(message); },
            log: () => {},
          });
        },
      });
      await firstSweep;
      await worstMoment;
      await orchestrator.settle();
      await replies.sweep(); // the periodic sweep, once the resumed turn has ended
      return { tasks, picked, rescued };
    },
  };
}

test("a task whose interrupted turn is resumed is not rescued, and its chat gets the answer once", async () => {
  const f = installation();
  // The process that died: a chat request was accepted, its card is `doing`, its turn had begun, its reply is owed.
  const task = f.board().create({
    title: "Summarise the release notes", requester: "p-chris", assigneeId: f.ada.id, conversation: ROOM, sourceMessageId: "m1",
    workRoot: { state: { id: "w1", owner: f.ada.id, conversation: ROOM, generation: 1, epoch: 0, status: "answered", messages: ["m1"], peers: [], awaiting: [] } },
  })!;
  f.board().update(task.id, { status: "doing" }, "channel");
  // It had finished one tool round, so the turn is continued in place under the id it began with.
  const at = new Date().toISOString();
  f.registry.appendTranscript(f.ada.id, { role: "user", text: "summarise the release notes", at, fromPerson: true, turnId: "t1", causedBy: ["m1"] }, ROOM);
  f.registry.appendTranscript(f.ada.id, { role: "assistant", kind: "blocks", blocks: [{ type: "tool_use", id: "c1", name: "read_file", input: { path: "notes.md" } }], at, turnId: "t1" }, ROOM);
  f.registry.appendTranscript(f.ada.id, { role: "user", kind: "results", blocks: [{ type: "tool_result", tool_use_id: "c1", content: [{ type: "text", text: "# Notes" }] }], at, turnId: "t1" }, ROOM);
  f.ledger().begin({ recoveryOwner: { kind: "person" }, id: "t1", agentId: f.ada.id, about: "summarise the release notes", conversation: ROOM, causedBy: ["m1"], taskBinding: { taskId: task.id, role: "executor" } });
  f.steps().pending("t1", "c1", "read_file");
  f.steps().settled("t1", "c1");
  f.deliveries.open({ id: "d1", recoveryVersion: 1, kind: "request", messageId: "m1", chatKey: CHAT, conversation: ROOM, agentId: f.ada.id, before: 0, taskId: task.id, at: new Date().toISOString() });

  const first = await f.start("Here is the summary.");

  assert.deepEqual(first.picked, { resumed: 1, abandoned: 0 });
  assert.deepEqual(first.rescued, [], "the resume holds this task; it is not stuck");
  assert.deepEqual(f.page, []);
  assert.deepEqual(f.chat, ["Here is the summary."], "the answer, once, and no notice that the work was lost");
  assert.doesNotMatch(first.tasks.get(task.id)!.history.map(change => change.note ?? "").join("\n"), /interrupted by a restart/);
  assert.equal(f.deliveries.pending().length, 0);
  // The card is settled when its reply lands, so it is not left `doing` for the next start to call lost.
  assert.equal(first.tasks.get(task.id)!.status, "done");

  const second = await f.start();
  assert.deepEqual(second.rescued, []);
  assert.deepEqual(f.chat, ["Here is the summary."], "a later start has nothing more to say about it");
});

test("a task with nothing behind it is rescued, once", async () => {
  const f = installation();
  const task = f.board().create({ title: "Look something up", requester: "p-chris", assigneeId: f.ada.id, conversation: ROOM })!;
  f.board().update(task.id, { status: "doing" }, "channel");

  const first = await f.start();

  assert.deepEqual(first.rescued.map(stuck => stuck.task.id), [task.id]);
  assert.equal(first.tasks.get(task.id)!.status, "open");
  assert.equal(f.chat.length, 1);
  assert.match(f.chat[0]!, /Look something up.*lost track of it/s);
  assert.equal(f.page.length, 1);

  // The next start finds it on the board where it was put, and says nothing more.
  const second = await f.start();
  assert.deepEqual(second.rescued, []);
  assert.equal(f.chat.length, 1);
});

test("a task whose reply is owed and held for a person is not called lost", async () => {
  const f = installation();
  // No interrupted turn: the turn ended before the stop, and the reply waits for an inspection (it carries no causal identity).
  const task = f.board().create({ title: "Draft the announcement", requester: "p-chris", assigneeId: f.ada.id, conversation: ROOM })!;
  f.board().update(task.id, { status: "doing" }, "channel");
  f.registry.appendTranscript(f.ada.id, { role: "assistant", text: "The draft.", at: new Date().toISOString() }, ROOM);
  f.deliveries.open({ id: "d2", chatKey: CHAT, conversation: ROOM, agentId: f.ada.id, before: 0, taskId: task.id, at: new Date().toISOString() });

  const first = await f.start();

  assert.deepEqual(first.rescued, []);
  assert.deepEqual(f.chat, []);
  assert.equal(first.tasks.get(task.id)!.status, "doing");
});

test("a sweep after the continuation is queued and before it begins does not send the interrupted turn's opening words (INV-2852)", async () => {
  const f = installation();
  const task = f.board().create({
    title: "Check the logs", requester: "p-chris", assigneeId: f.ada.id, conversation: ROOM, sourceMessageId: "m1",
    workRoot: { state: { id: "w1", owner: f.ada.id, conversation: ROOM, generation: 1, epoch: 0, status: "answered", messages: ["m1"], peers: [], awaiting: [] } },
  })!;
  f.board().update(task.id, { status: "doing" }, "channel");
  // The turn that was cut had said what it was about to do, and made one call.
  const at = new Date().toISOString();
  f.registry.appendTranscript(f.ada.id, { role: "user", text: "check the logs", at, fromPerson: true, turnId: "t1", causedBy: ["m1"] }, ROOM);
  f.registry.appendTranscript(f.ada.id, { role: "assistant", text: "I'll check the logs now.", at, turnId: "t1" }, ROOM);
  f.registry.appendTranscript(f.ada.id, { role: "assistant", kind: "blocks", blocks: [{ type: "tool_use", id: "c1", name: "read_file", input: { path: "app.log" } }], at, turnId: "t1" }, ROOM);
  f.registry.appendTranscript(f.ada.id, { role: "user", kind: "results", blocks: [{ type: "tool_result", tool_use_id: "c1", content: [{ type: "text", text: "ok" }] }], at, turnId: "t1" }, ROOM);
  f.ledger().begin({ recoveryOwner: { kind: "person" }, id: "t1", agentId: f.ada.id, about: "check the logs", conversation: ROOM, causedBy: ["m1"], taskBinding: { taskId: task.id, role: "executor" } });
  f.steps().pending("t1", "c1", "read_file");
  f.steps().settled("t1", "c1");
  f.deliveries.open({ id: "d1", recoveryVersion: 1, kind: "request", messageId: "m1", chatKey: CHAT, conversation: ROOM, agentId: f.ada.id, before: 0, taskId: task.id, at: new Date().toISOString() });

  const first = await f.start("The logs are clean.", true);

  assert.deepEqual(first.picked, { resumed: 1, abandoned: 0 });
  assert.deepEqual(f.chat, ["The logs are clean."], "the answer, once — not what the turn said before it was cut");
  assert.equal(f.deliveries.pending().length, 0);
});
