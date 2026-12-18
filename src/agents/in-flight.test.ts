import { fixtureAdmission } from "../testing/admission.ts";
/**
 * One answer to "is something running" (INV-2850): the set of turns in flight, written at a turn's start and at its one
 * exit, and read by every reader with the conversation named — this one, or any of the agent's.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { join } from "node:path";
import type { BusEvent } from "./bus.ts";
import { AgentRegistry } from "./registry.ts";
import { TestBus } from "./testing/bus.ts";
import { PERSON_STOP, TurnInterrupt } from "./step-interrupt.ts";
import { WorkAttention } from "./work-attention.ts";
import { ConversationLive } from "../web/conversation-live.ts";
import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";

useTempDirCleanup();

function world(focus?: WorkAttention) {
  const dir = tempDir("in-flight-");
  const registry = new AgentRegistry(join(dir, "agents"));
  const mia = registry.create({ name: "Mia" }), bob = registry.create({ name: "Bob" });
  const events: BusEvent[] = [], live = new ConversationLive();
  /** The ids each running turn was handed, and the gate that keeps it in flight. */
  const handed: { conversation: string; turnId: string; executionId: string }[] = [];
  let open = () => {};
  const held = new Promise<void>(resolve => { open = resolve; });
  const bus = new TestBus(registry, async (_agent, _inbound, _signal, conversation, _acknowledge, turn) => {
    handed.push({ conversation, turnId: turn.turnId, executionId: turn.executionId });
    await held;
  }, event => { events.push(event); live.event(event); }, undefined, false, undefined, focus);
  const started = async () => { for (let i = 0; i < 50 && handed.length === 0; i++) await new Promise(resolve => setImmediate(resolve)); };
  return { registry, mia, bob, bus, events, live, handed, open, started, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

test("an agent running in a chat thread, a routine or a fork is working for every reader; main is not, and says so (01-F3)", async () => {
  for (const conversation of ["chat/feishu-room", "routine/morning-brief", "fork/main-abc-1"]) {
    const w = world();
    try {
      w.bus.sendFromUser(w.mia.id, "work here", fixtureAdmission({ conversation, steerable: false, ...(conversation.startsWith("fork/") ? { origin: "host:fork" } : {}) }));
      const running = w.bus.runExclusive(w.mia.id, { conversation });
      await w.started();
      // "Any conversation of this agent": the row's working mark, /api/state's running, the box update's and removal's busy list.
      assert.equal(w.bus.anyTurnOf(w.mia.id), true, conversation);
      assert.deepEqual(w.bus.activeAgentIds(), [w.mia.id]);
      assert.deepEqual([w.bus.activeTurnsOf(w.mia.id), w.bus.activeCount(), w.bus.activeConversationsOf(w.mia.id)], [1, 1, [conversation]]);
      // "This conversation": held (nothing else starts here) and written in (a page showing it draws it live).
      assert.deepEqual([w.bus.isActive(w.mia.id, conversation), w.bus.runningIn(w.mia.id, conversation)], [true, true]);
      assert.deepEqual([w.bus.isActive(w.mia.id, "main"), w.bus.runningIn(w.mia.id, "main")], [false, false], "and main is free: the reader that names main is told about main");
      assert.equal(w.bus.anyTurnOf(w.bob.id), false);
      // One entry, one id: what the runner was handed, the start event, the client API's current turn and the entry agree.
      const [entry] = w.bus.flight.of(w.mia.id), begun = w.events.find(event => event.type === "turn_started");
      assert.ok(entry !== undefined && begun?.type === "turn_started");
      assert.deepEqual([entry.conversation, entry.queueConversation, entry.for], [conversation, conversation, conversation.startsWith("fork/") ? "host" : "person"], "a fork's brief is the host's own prompt");
      assert.equal(entry.origin, conversation.startsWith("fork/") ? "host:fork" : undefined);
      assert.ok(!Number.isNaN(Date.parse(entry.startedAt)));
      assert.deepEqual(w.handed, [{ conversation, turnId: entry.turnId, executionId: entry.executionId }]);
      assert.deepEqual([begun.turnId, begun.executionId, w.bus.currentTurn(w.mia.id, conversation)?.turnId], [entry.turnId, entry.executionId, entry.turnId]);
      w.open(); await running;
      assert.deepEqual([w.bus.flight.size, w.bus.anyTurnOf(w.mia.id), w.bus.isActive(w.mia.id, conversation)], [0, false, false]);
    } finally { w.cleanup(); }
  }
});

test("a colleague's turn, taken from main and run in a conversation of its own, leaves no live bar on either (04-F1)", async () => {
  const w = world(new WorkAttention());
  try {
    w.bus.send({ fromId: w.bob.id, toId: w.mia.id, text: "is staging green?" });
    await w.started();
    const [entry] = w.bus.flight.of(w.mia.id);
    assert.ok(entry !== undefined);
    assert.equal(entry.queueConversation, "main");
    assert.match(entry.conversation, /^peer-/, "it runs, and tells its events, somewhere that is not the person's conversation");
    assert.equal(entry.for, "colleague");
    // Main is held, so nothing else starts there; but nothing is written there, so the page showing main draws no live turn.
    assert.deepEqual([w.bus.isActive(w.mia.id, "main"), w.bus.runningIn(w.mia.id, "main")], [true, false]);
    assert.equal(w.live.snapshot(w.mia.id, "main", [], w.bus.runningIn(w.mia.id, "main")), null, "no bar in main that no event will ever clear");
    assert.notEqual(w.live.snapshot(w.mia.id, entry.conversation, [], w.bus.runningIn(w.mia.id, entry.conversation)), null, "its own conversation is the live one");
    assert.equal(w.bus.anyTurnOf(w.mia.id), true, "and the agent is working");
    w.open(); await w.bus.idle();
    for (const conversation of ["main", entry.conversation]) {
      assert.equal(w.live.snapshot(w.mia.id, conversation, [], w.bus.runningIn(w.mia.id, conversation)), null, `${conversation}: nothing live after it ended`);
      assert.equal(w.bus.isActive(w.mia.id, conversation), false);
    }
    assert.equal(w.bus.flight.size, 0);
  } finally { w.cleanup(); }
});

test("two conversations of one agent in flight: one ending leaves the other running, for every reader (04-F8)", async () => {
  const dir = tempDir("in-flight-two-");
  try {
    const registry = new AgentRegistry(join(dir, "agents"));
    const mia = registry.create({ name: "Mia" });
    const gates = new Map<string, () => void>();
    const bus = new TestBus(registry, (_agent, _inbound, _signal, conversation) => new Promise<void>(resolve => { gates.set(conversation, resolve); }));
    bus.sendFromUser(mia.id, "long job", fixtureAdmission()); bus.sendFromUser(mia.id, "quick question", fixtureAdmission({ conversation: "chat/room" }));
    const main = bus.runExclusive(mia.id, { conversation: "main" }), room = bus.runExclusive(mia.id, { conversation: "chat/room" });
    for (let i = 0; i < 50 && gates.size < 2; i++) await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(bus.activeConversationsOf(mia.id).sort(), ["chat/room", "main"]);
    gates.get("chat/room")!(); await room;
    assert.deepEqual([bus.anyTurnOf(mia.id), bus.runningIn(mia.id, "main"), bus.runningIn(mia.id, "chat/room")], [true, true, false]);
    gates.get("main")!(); await main;
    assert.equal(bus.anyTurnOf(mia.id), false);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("a turn continued in place is started under the id it began with: the ledger's turn and the bus's are one", async () => {
  const w = world();
  try {
    w.bus.sendFromUser(w.mia.id, "carry on", fixtureAdmission({ resumeOf: { id: "turn-from-before", attempt: 2, continues: true } as never, steerable: false }));
    const running = w.bus.runExclusive(w.mia.id, { conversation: "main" });
    await w.started();
    const [entry] = w.bus.flight.of(w.mia.id);
    assert.deepEqual([entry?.turnId, entry?.for, w.handed[0]?.turnId], ["turn-from-before", "resume", "turn-from-before"]);
    w.open(); await running;
    const ended = w.events.find(event => event.type === "turn_ended");
    assert.equal(ended?.type === "turn_ended" && ended.turnId, "turn-from-before");
  } finally { w.cleanup(); }
});

test("Stop addresses the running conversation and execution, not its queue or a resumed execution of the same turn", () => {
  const w = world();
  try {
    const start = (conversation: string, turnId: string, executionId: string, queueConversation = conversation) => {
      const run = { agentId: w.mia.id, conversation, queueConversation, turnId, executionId,
        controller: new TurnInterrupt(), startedAt: "", inboundCount: 1, for: "person" as const, userDriven: true };
      w.bus.flight.start(run);
      return run;
    };
    const main = start("main", "main-turn", "main-execution");
    const original = start("topic", "topic-turn", "original", "topic-queue");
    assert.equal(w.bus.flight.stopTurn(w.mia.id, "topic-queue", "topic-turn", "original"), false);
    assert.equal(w.bus.flight.stopTurn(w.mia.id, "topic", "topic-turn", "original"), true);
    assert.equal(original.controller.signal.reason, PERSON_STOP);
    assert.equal(original.controller.stepSignal.reason, PERSON_STOP, "waits and model streams see the same stop");
    assert.equal(main.controller.signal.aborted, false);
    w.bus.flight.end(original);
    const replacement = start("topic", "topic-turn", "replacement");
    assert.equal(w.bus.flight.stopTurn(w.mia.id, "topic", "topic-turn", "original"), false);
    assert.equal(replacement.controller.signal.aborted, false, "the continued turn has a new execution");
  } finally { w.cleanup(); }
});
