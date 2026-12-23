import { fixtureAdmission } from "../testing/admission.ts";
/**
 * Every way a turn ends, at the bus (INV-2850): one terminal event with the outcome the runner returned, the
 * conversation free when it is told, and a fate for every message the turn had taken. The events older readers
 * know follow it unchanged. How the turn loop itself reaches each outcome is `host/turn.test.ts`.
 */
import { madeWay } from "../host/routine-run.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { AgentBus, type BusEvent, type TurnRunner } from "./bus.ts";
import type { InboundMessage } from "./admitted-message.ts";
import { Inbox } from "./inbox.ts";
import { AgentRegistry } from "./registry.ts";
import { stepInterrupt, TurnInterrupt } from "./step-interrupt.ts";
import { TurnExits, type StartedTurn, type TurnEnded } from "./turn-exit.ts";
import { interrupted, notStarted, type MessageFate, type TurnOutcome } from "./turn-outcome.ts";
import { WorkAttention } from "./work-attention.ts";
import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";
import { TestBus, type StandIn } from "./testing/bus.ts";

useTempDirCleanup();

type Script = (turn: { inbound: readonly InboundMessage[]; signal: AbortSignal; acknowledge: () => void }) => Promise<TurnOutcome | void>;

function world() {
  const dir = tempDir("turn-exit-");
  const registry = new AgentRegistry(join(dir, "agents"));
  const mia = registry.create({ name: "Mia" }), bob = registry.create({ name: "Bob" });
  const path = join(dir, "inbox.jsonl");
  const inbox = new Inbox<InboundMessage>(path);
  const events: BusEvent[] = [];
  /** Whether the conversation was already free each time a turn's end was told. */
  const freeAtEnd: boolean[] = [];
  const scripts = new Map<string, Script>();
  const runner: StandIn = async (_agent, inbound, signal, _conversation, acknowledge) => {
    const script = [...scripts.entries()].find(([text]) => inbound.some(message => message.text.includes(text)))?.[1];
    if (script === undefined) { acknowledge(); return; }
    return script({ inbound, signal, acknowledge });
  };
  // The runner takes custody itself (deferred start), as the host's does once its turn ledger has the turn.
  const bus: AgentBus = new TestBus(registry, runner, event => {
    events.push(event);
    if (event.type === "turn_ended") freeAtEnd.push(!bus.isActive(event.agentId, event.queueConversation) && !bus.isActive(event.agentId, event.conversation) && bus.flight.size === 0);
  }, inbox, true);
  const ended = () => events.filter((event): event is TurnEnded => event.type === "turn_ended");
  const records = () => readFileSync(path, "utf8").split("\n").filter(Boolean).map(line => JSON.parse(line) as { seq: number; event: string; why?: string; as?: number });
  return { dir, registry, mia, bob, inbox, path, bus, events, ended, freeAtEnd, scripts, records, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

/** Resolves when the signal aborts: a runner parked in its work until somebody asks it to end. */
const aborted = (signal: AbortSignal) => new Promise<void>(resolve => { if (signal.aborted) resolve(); else signal.addEventListener("abort", () => resolve(), { once: true }); });
const typesOf = (events: readonly BusEvent[]) => events.map(event => event.type).filter(type => type.startsWith("turn_"));
const fatesOf = (event: TurnEnded) => event.messages.map(message => message.fate.fate);

test("each exit ends its turn once: the outcome, a free conversation, a fate for every message, and the older events after it", async () => {
  const exits: { name: string; say: string; script?: Script; how: TurnOutcome["how"]; fates: MessageFate["fate"][]; rejects?: RegExp; after: string[] }[] = [
    { name: "ran to its end", say: "finish this", how: "completed", fates: ["consumed"], after: ["turn_finished"] },
    { name: "ran to its end without ever taking custody", say: "silent runner", script: async () => {}, how: "completed", fates: ["consumed"], after: ["turn_finished"] },
    { name: "failed after its ledger had the messages", say: "fail late", script: async ({ acknowledge }) => { acknowledge(); throw new Error("the model gave up"); },
      how: "failed", fates: ["consumed"], rejects: /the model gave up/, after: ["turn_finished"] },
    { name: "failed before it took custody", say: "fail early", script: async () => { throw new Error("the task binding is gone"); },
      how: "failed", fates: ["kept"], rejects: /the task binding is gone/, after: ["turn_finished"] },
    { name: "handed back at a budget", say: "spend it all", script: async ({ acknowledge }) => { acknowledge(); return { how: "budget", which: "turn_budget" }; }, how: "budget", fates: ["consumed"], after: ["turn_finished"] },
    { name: "stopped itself going in circles", say: "go round", script: async ({ acknowledge }) => { acknowledge(); return { how: "budget", which: "rounds" }; }, how: "budget", fates: ["consumed"], after: ["turn_finished"] },
    { name: "the goal's own budget", say: "goal cap", script: async ({ acknowledge }) => { acknowledge(); return { how: "budget", which: "goal_budget" }; }, how: "budget", fates: ["consumed"], after: ["turn_finished"] },
    { name: "the spending limit", say: "too dear", script: async ({ acknowledge }) => { acknowledge(); return { how: "budget", which: "spend_limit" }; }, how: "budget", fates: ["consumed"], after: ["turn_finished"] },
    { name: "cut by Send now", say: "yield now", script: async ({ acknowledge }) => { acknowledge(); return { how: "interrupted", by: "send_now" }; }, how: "interrupted", fates: ["consumed"], after: ["turn_finished"] },
    { name: "a goal wake refused before it started", say: "stale wake", script: async () => notStarted("goal-stopped", "a person pressed Stop before the continuation began"),
      how: "not_started", fates: ["dropped"], after: ["turn_finished"] },
    { name: "returned before it opened", say: "nothing in it", script: async () => notStarted("nothing-to-run", "the turn returned before it opened"), how: "not_started", fates: ["dropped"], after: ["turn_finished"] },
  ];
  for (const exit of exits) {
    const w = world();
    try {
      if (exit.script) w.scripts.set(exit.say, exit.script);
      w.bus.sendFromUser(w.mia.id, exit.say, fixtureAdmission());
      const run = w.bus.runExclusive(w.mia.id, { userDriven: true });
      if (exit.rejects) await assert.rejects(run, exit.rejects, exit.name); else await run;
      const [end, ...more] = w.ended();
      assert.ok(end !== undefined && more.length === 0, `${exit.name}: exactly one turn_ended`);
      assert.equal(end.outcome.how, exit.how, exit.name);
      assert.deepEqual(fatesOf(end), exit.fates, `${exit.name}: what became of its message`);
      assert.deepEqual(w.freeAtEnd, [true], `${exit.name}: the conversation was free when its end was told`);
      assert.equal(w.bus.isActive(w.mia.id, "main"), false);
      assert.deepEqual([w.bus.flight.size, w.bus.anyTurnOf(w.mia.id)], [0, false], `${exit.name}: the in-flight set is empty after it`);
      assert.deepEqual(typesOf(w.events), ["turn_started", "turn_ended", ...exit.after], `${exit.name}: the older events follow, made from the one`);
      const started = w.events.find(event => event.type === "turn_started"), finished = w.events.find(event => event.type === "turn_finished");
      assert.ok(started?.type === "turn_started" && started.executionId !== undefined && started.executionId === end.executionId && started.turnId === end.turnId, "one turn id and one execution id from start to end");
      assert.deepEqual(finished, { type: "turn_finished", agentId: w.mia.id, conversation: "main", turnId: end.turnId, ...(exit.how === "failed" ? { outcome: "failed" } : {}) }, `${exit.name}: turn_finished as it always was`);
      assert.deepEqual([end.conversation, end.queueConversation], ["main", "main"]);
      // The inbox agrees: nothing this turn took is still admitted, so a restart replays none of it.
      // Except the one kept for recovery, which says so on its row.
      assert.equal(new Inbox<InboundMessage>(w.path).pending().length, exit.fates[0] === "kept" ? 1 : 0, `${exit.name}: nothing left admitted without a fate`);
      if (exit.how === "not_started") assert.equal(w.records().at(-1)?.why, end.outcome.how === "not_started" ? end.outcome.code : "", "dropped under the refusal's own code");
    } finally { w.cleanup(); }
  }
});

test("a turn that fails before it takes its messages keeps them for recovery, counted across restarts; the third failure drops them and tells the sender once (01-F4)", async () => {
  const w = world();
  try {
    const failing: StandIn = async (_agent, inbound) => { if (inbound.some(message => message.text.includes("fail early"))) throw new Error("the turn ledger cannot be written"); };
    const told = (bus: AgentBus) => bus.pendingCount(w.bob.id) + new Inbox<InboundMessage>(w.path).pending().filter(item => item.agentId === w.bob.id).length;
    const attempts = () => w.records().filter(record => record.event === "attempted").length;
    w.scripts.set("fail early", async () => { throw new Error("the turn ledger cannot be written"); });
    w.bus.send({ fromId: w.bob.id, toId: w.mia.id, text: "fail early",
      childScope: { lineage: { id: "bob-request", participants: [{ agent: w.bob.id, conversation: "main", box: w.registry.boxOf(w.bob.id).id }] } } });
    await w.bus.idle().catch(() => {});
    // First failure: failed while opening, kept, counted; the sender is told nothing yet, because it will be tried again.
    const first = w.ended()[0]!;
    assert.deepEqual(first.outcome, { how: "failed", class: "thrown", error: "the turn ledger cannot be written", phase: "opening" });
    assert.deepEqual(first.messages.map(message => message.fate), [{ fate: "kept", attempt: 1, why: "thrown" }]);
    assert.deepEqual(new Inbox<InboundMessage>(w.path).pending().map(item => item.message.text), ["fail early"], "still admitted: the next start recovers it");
    assert.equal(w.events.some(event => event.type === "message_sent" && event.fromId === "system"), false);
    assert.equal(w.bus.pendingCount(w.bob.id), 0, "no notice to the sender before the bound");

    // Two restarts. The count is on the inbox row, so the second process knows the first one's try.
    const ends: TurnEnded[] = [];
    const restart = async () => {
      const bus: AgentBus = new TestBus(w.registry, (agent, inbound, ...rest) => agent.id === w.bob.id ? new Promise<void>(() => {}) : failing(agent, inbound, ...rest),
        event => { if (event.type === "turn_ended") ends.push(event); }, new Inbox<InboundMessage>(w.path), true);
      const restored = bus.recover();
      await new Promise(resolve => setTimeout(resolve, 30));
      return { bus, restored };
    };
    const second = await restart();
    assert.equal(second.restored, 1);
    assert.deepEqual(ends.at(-1)!.messages.map(message => message.fate), [{ fate: "kept", attempt: 2, why: "thrown" }]);
    assert.equal(attempts(), 2);
    assert.equal(told(second.bus), 0, "and still no notice: not once per replay");

    const third = await restart();
    assert.equal(third.restored, 1);
    const last = ends.at(-1)!.messages[0]!.fate;
    assert.ok(last.fate === "dropped" && /never-started: a turn failed to begin on it 3 times/.test(last.why), JSON.stringify(last));
    assert.deepEqual(new Inbox<InboundMessage>(w.path).pending().filter(item => item.agentId === w.mia.id), [], "bounded: not admitted for ever");
    const notes = new Inbox<InboundMessage>(w.path).pending().filter(item => item.agentId === w.bob.id).map(item => item.message.text);
    assert.equal(notes.length, 1, "the sender is told once");
    assert.match(notes[0]!, /the turn ledger cannot be written — it never started, after 3 tries, and was given up/);
    await restart();
    assert.equal(attempts(), 3, "nothing of it is replayed again");
    assert.equal(new Inbox<InboundMessage>(w.path).pending().filter(item => item.agentId === w.bob.id).length, 1, "and the sender is not told a second time");
  } finally { w.cleanup(); }
});

test("a failed turn nobody awaits is told as turn_failed after its end; one somebody awaits is thrown to them instead (01-F7)", async () => {
  const w = world();
  try {
    w.scripts.set("fail late", async ({ acknowledge }) => { acknowledge(); throw new Error("the model gave up"); });
    w.bus.sendFromUser(w.mia.id, "fail late", fixtureAdmission());
    await w.bus.wake(w.mia.id);
    assert.deepEqual(typesOf(w.events), ["turn_started", "turn_ended", "turn_finished", "turn_failed"]);
    const end = w.ended()[0]!, told = w.events.at(-1)!;
    assert.deepEqual(told, { type: "turn_failed", agentId: w.mia.id, conversation: "main", turnId: end.turnId, error: "the model gave up", waiting: 0 });
    assert.deepEqual(end.outcome, { how: "failed", class: "thrown", error: "the model gave up", phase: "running" });
  } finally { w.cleanup(); }
});

test("a person's Stop, pressed twice, is one request and one ending; three priority messages are one interruption (01-F7)", async () => {
  const w = world();
  try {
    w.scripts.set("long job", async ({ signal, acknowledge }) => { acknowledge(); await aborted(signal); return interrupted(stepInterrupt(signal).request); });
    // A person's Stop.
    w.bus.sendFromUser(w.mia.id, "long job", fixtureAdmission());
    const stopped = w.bus.runExclusive(w.mia.id, { userDriven: true });
    await new Promise(resolve => setImmediate(resolve));
    w.bus.interruptAgents([w.mia.id], "stopped", "person"); w.bus.interruptAgents([w.mia.id], "stopped", "person");
    await stopped;
    // That it was interrupted is told with its ending, made from it: after `turn_ended`, before `turn_finished`, with the word the interrupter gave.
    assert.deepEqual(typesOf(w.events), ["turn_started", "turn_ended", "turn_interrupted", "turn_finished"]);
    assert.deepEqual(w.events.find(event => event.type === "turn_interrupted"), { type: "turn_interrupted", agentId: w.mia.id, conversation: "main", turnId: w.ended()[0]!.turnId, reason: "stopped" });
    assert.deepEqual(w.ended()[0]!.outcome, { how: "interrupted", by: "person", reason: "stopped" });
    assert.deepEqual(fatesOf(w.ended()[0]!), ["consumed"]);

    // A background turn, and three priority messages from a colleague while it runs.
    w.events.length = 0;
    w.bus.deliverSystem(w.mia.id, "long job, in the background");
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(w.bus.isActive(w.mia.id, "main"), true);
    for (const text of ["now one", "now two", "now three"]) w.bus.send({ fromId: w.bob.id, toId: w.mia.id, text, priority: true });
    await w.bus.idle();
    const asked = w.events.filter(event => event.type === "turn_interrupted");
    assert.deepEqual(asked.map(event => event.type === "turn_interrupted" && event.reason), ["priority_message"], "told once, with the ending");
    assert.deepEqual(w.ended()[0]!.outcome, { how: "interrupted", by: "priority_message", reason: "priority_message" });
    assert.equal(w.ended().length, 2, "the cut turn, then the one that reads what cut it");
    assert.deepEqual(w.ended()[1]!.outcome, { how: "completed", as: "done" });
  } finally { w.cleanup(); }
});

test("an errand that gave way to the person's work is queued again under a new admission, and runs once more", async () => {
  const w = world();
  try {
    let tries = 0;
    w.scripts.set("errand", async ({ acknowledge }) => { tries += 1; if (tries === 1) return { how: "preempted", for: "user_work" }; acknowledge(); return undefined; });
    w.bus.send({ fromId: w.bob.id, toId: w.mia.id, text: "errand" });
    await w.bus.idle();
    const [first, second] = w.ended();
    assert.deepEqual([first!.outcome.how, second!.outcome.how], ["preempted", "completed"]);
    const fate = first!.messages[0]!.fate;
    assert.equal(fate.fate, "requeued");
    assert.deepEqual(w.records().map(record => [record.seq, record.event, record.why, record.as]), [
      [1, "admitted", undefined, undefined], [2, "admitted", undefined, undefined], [1, "dropped", "requeued", 2], [2, "started", undefined, undefined],
    ], "the first admission is closed naming the second; the second is the one a turn took");
    assert.equal(tries, 2);
  } finally { w.cleanup(); }
});

test("a listener that throws at a turn's start or end changes neither the outcome nor the count of endings", async () => {
  const dir = tempDir("turn-exit-listener-");
  try {
    const registry = new AgentRegistry(join(dir, "agents"));
    const mia = registry.create({ name: "Mia" });
    const seen: BusEvent[] = [];
    const bus = new TestBus(registry, async () => {}, event => { seen.push(event); if (event.type === "turn_started" || event.type === "turn_ended") throw new Error("a listener broke"); });
    bus.sendFromUser(mia.id, "hello", fixtureAdmission());
    await bus.runExclusive(mia.id, { userDriven: true });
    const ends = seen.filter((event): event is TurnEnded => event.type === "turn_ended");
    assert.deepEqual(ends.map(event => event.outcome), [{ how: "completed", as: "done" }]);
    assert.deepEqual(typesOf(seen), ["turn_started", "turn_ended", "turn_finished"]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("a process that ends mid-turn tells no ending: what the turn had not taken is replayed, what it had is not", async () => {
  for (const taken of [false, true]) {
    const w = world();
    try {
      w.scripts.set("still running", ({ acknowledge }) => { if (taken) acknowledge(); return new Promise<void>(() => {}); });
      w.bus.sendFromUser(w.mia.id, "still running", fixtureAdmission());
      void w.bus.runExclusive(w.mia.id, { userDriven: true });
      await new Promise(resolve => setImmediate(resolve));
      assert.deepEqual(typesOf(w.events), ["turn_started"], "the process is gone before any ending");
      const replayed: string[] = [];
      const next = new TestBus(w.registry, async (_agent, inbound) => { replayed.push(...inbound.map(message => message.text)); }, () => {}, new Inbox<InboundMessage>(w.path), true);
      assert.equal(next.recover(), taken ? 0 : 1);
      await next.idle();
      assert.deepEqual(replayed, taken ? [] : ["still running"]);
    } finally { w.cleanup(); }
  }
});

test("a second ending for one turn, or an ending for a turn that never started, is thrown and not sent", () => {
  const sent: BusEvent[] = [];
  const exits = new TurnExits(event => sent.push(event));
  const turn: StartedTurn = { agentId: "a", conversation: "main", queueConversation: "main", turnId: "t1", executionId: "e1", inboundCount: 1, startedAt: "2026-12-10T00:00:00.000Z", for: "person", controller: new TurnInterrupt(), userDriven: true };
  exits.started(turn);
  exits.ended(turn, { how: "completed", as: "done" }, []);
  assert.throws(() => exits.ended(turn, { how: "completed", as: "done" }, []), /ended twice, or never started/);
  assert.throws(() => exits.ended({ ...turn, turnId: "t2" }, { how: "completed", as: "done" }, []), /ended twice, or never started/);
  assert.deepEqual(sent.map(event => event.type), ["turn_started", "turn_ended", "turn_finished"]);
});

test("a system note dropped as superseded is said to be, and is handed no sequence number (02-F15)", () => {
  const dir = tempDir("turn-exit-deliver-");
  try {
    const registry = new AgentRegistry(join(dir, "agents"));
    const mia = registry.create({ name: "Mia" });
    const path = join(dir, "inbox.jsonl");
    const bus = new TestBus(registry, async () => {}, () => {}, new Inbox<InboundMessage>(path), false, undefined, new WorkAttention());
    assert.deepEqual(bus.deliverSystem(mia.id, "a fork's late result", "main", "work-that-is-not-current"), { how: "superseded" });
    const records = readFileSync(path, "utf8").split("\n").filter(Boolean).map(line => JSON.parse(line) as { event: string; why?: string });
    assert.deepEqual(records.map(record => [record.event, record.why]), [["admitted", undefined], ["dropped", "superseded"]], "kept on the record, and dropped under its reason");
    assert.equal(bus.pendingCount(mia.id), 0);
    const queued = bus.deliverSystem(mia.id, "a note with no work behind it");
    assert.ok(queued.how === "queued" && typeof queued.seq === "number");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("a run asks whether its own turn was cut off, not whether its conversation is marked: a later run there that nothing interrupted is kept (05-F8)", async () => {
  const w = world();
  try {
    const conversation = "routine/queue-check";
    w.scripts.set("first run", async ({ signal, acknowledge }) => { acknowledge(); await aborted(signal); return interrupted(stepInterrupt(signal).request); });
    w.bus.sendFromUser(w.mia.id, "first run", fixtureAdmission({ conversation, messageId: "run-1", synthetic: true, steerable: false }));
    const first = w.bus.runExclusive(w.mia.id, { conversation });
    await new Promise(resolve => setImmediate(resolve));
    // An urgent event takes the agent's attention; its own work lasts a long time.
    let over = () => {};
    const urgent = new Promise<void>(resolve => { over = resolve; });
    assert.deepEqual(w.bus.supersede(w.mia.id, () => true, urgent), [conversation]);
    await first;
    // How a run's own turn ended is on its end line (resume.ts `outcomeOf`); here, read off the terminal event that carries the same value.
    const outcomeOf = (id: string) => w.ended().filter(end => end.messages.some(message => message.id === id)).at(-1)?.outcome;
    assert.equal(madeWay(outcomeOf("run-1"), w.bus.cutOffUntil(w.mia.id, conversation) !== undefined), true, "the run that was cut made way");

    // The routine's next window, while the urgent work is still going: nothing interrupts this turn.
    w.bus.sendFromUser(w.mia.id, "second run", fixtureAdmission({ conversation, messageId: "run-2", synthetic: true, steerable: false }));
    await w.bus.runExclusive(w.mia.id, { conversation });
    assert.ok(w.bus.cutOffUntil(w.mia.id, conversation) !== undefined, "the conversation's mark still stands");
    assert.deepEqual(outcomeOf("run-2"), { how: "completed", as: "done" });
    assert.equal(madeWay(outcomeOf("run-2"), true), false, "and the run that finished is not thrown away as having made way");
    assert.equal(madeWay(undefined, true), true, "only where no ending is known is the mark read");
    over(); await urgent;
  } finally { w.cleanup(); }
});

test("a failure before any turn started is told for its conversation and says it has no turn (INV-2853)", async () => {
  const w = world();
  try {
    w.bus.heard = { note: () => { throw new Error("the heard record cannot be written"); } } as unknown as NonNullable<AgentBus["heard"]>;
    /** The id the bus gave what was sent with these words: still admitted, since no turn took it. */
    const idOf = (text: string) => new Inbox<InboundMessage>(w.path).pending().find(item => item.message.text === text)!.message.id;
    w.bus.sendFromUser(w.mia.id, "never begins", fixtureAdmission({ conversation: "telegram-1" }));
    await w.bus.wake(w.mia.id);
    assert.deepEqual(typesOf(w.events), ["turn_failed"], "no turn started, so none ended");
    w.bus.sendFromUser(w.mia.id, "nor does this", fixtureAdmission({ conversation: "telegram-2" }));
    await w.bus.wake(w.mia.id);
    const failures = w.events.filter(event => event.type === "turn_failed");
    assert.deepEqual(failures[0],
      { type: "turn_failed", agentId: w.mia.id, conversation: "telegram-1", scope: "conversation", messageIds: [idOf("never begins")], error: "the heard record cannot be written", waiting: 0 });
    assert.deepEqual(failures[1] && "messageIds" in failures[1] ? failures[1].messageIds : undefined, [idOf("nor does this")], "each failure names the messages it was the failure to start on, so the mark can sit on them");
  } finally { w.cleanup(); }
});
