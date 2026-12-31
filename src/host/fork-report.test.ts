/**
 * A fork's report is a record before it is a message (INV-3603): telling its starter may fail or be skipped and loses nothing.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, renameSync, rmdirSync } from "node:fs";
import { join } from "node:path";
import type { InboundMessage } from "../agents/admitted-message.ts";
import type { WorkStamp } from "../agents/work-attention.ts";
import { ForkEvents } from "./fork-events.ts";
import { keepReport, spentReports, owedForks, REPORT_CHARS, UNSAVED, unreadReports, withReports } from "./fork-report.ts";
import { AgentBus } from "../agents/bus.ts";
import { Inbox } from "../agents/inbox.ts";
import { WorkAttention } from "../agents/work-attention.ts";
import { PendingWork } from "./pending-work.ts";
import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";

import { owedCount, owedTo, owedWorldOf } from "./work-owed.ts";
import { requestOutcome } from "./request-settlement.ts";
import { outcomeOfEnd } from "./turn-end.ts";

useTempDirCleanup();

const WORK = { id: "w1", owner: "ada", conversation: "main", generation: 1, epoch: 1 } as unknown as WorkStamp;
function world(standing: "focus" | "aside" | "over" = "focus") {
  const dir = tempDir("fork-report-"), pendingWork = new PendingWork(join(dir, "pending-work.jsonl"));
  pendingWork.forks = new ForkEvents(join(dir, "fork-events.jsonl"));
  const spawn = (child: string, over: { routineRunId?: string } = {}, workId = "w1") => {
    const id = pendingWork.prepare({ kind: "fork", agentId: "ada", workId, parent: "main", child, brief: "east", data: { background: true } });
    pendingWork.forks!.spawned({ id, agentId: "ada", parent: "main", child, brief: "east", ...over });
    return { id, agentId: "ada", parent: "main" };
  };
  const bus = { workAttention: { noteOf: () => standing === "over" ? undefined : { work: WORK, aside: standing === "aside" } } } as never;
  const transcript: unknown[] = [];
  return { dir, pendingWork, spawn, bus, transcript, registry: { readTranscript: () => transcript } };
}
const closed = (pendingWork: PendingWork): (string | undefined)[] =>
  (pendingWork as unknown as { read(): { event: string; how?: string }[] }).read().filter(row => row.event === "committed").map(row => row.how);
const person: InboundMessage = { id: "m2", fromId: "user", fromName: "Mia", text: "And the numbers?", priority: false, receivedAt: "2026-01-01T00:00:00.000Z", work: WORK };

for (const status of ["done", "partial", "failed"]) {
  test(`a fork that ended ${status}, whose starter could not be told: nothing is thrown, its record closes as it ended, and the report is on record for its request`, () => {
    const w = world(), fork = w.spawn("fork/east"), logged: string[] = [];
    keepReport({ bus: w.bus, pendingWork: w.pendingWork }, { ...fork, status }, "[fork] EAST_RESULT", WORK, () => { throw new Error("inbox full"); }, line => logged.push(line));
    assert.deepEqual([w.pendingWork.open().length, closed(w.pendingWork)], [0, [status === "failed" ? "failed" : "late"]], "how it ended is not rewritten by the telling");
    assert.deepEqual([w.pendingWork.forks!.get(fork.id)!.handed?.text, w.pendingWork.forks!.get(fork.id)!.handed?.work], ["[fork] EAST_RESULT", "w1"]);
    assert.equal(logged.length, 1, "and the log says once that nobody was reminded");
    assert.match(withReports({ registry: w.registry, pendingWork: w.pendingWork }, "ada", "main", WORK, [person]).map(message => message.text).join("|"), /EAST_RESULT/, "a turn of the request reads it");
  });
}

test("the request has the focus: its starter is reminded. Set aside, or over: nobody is sent anything, and the report is on record all the same", () => {
  for (const [standing, reminded] of [["focus", 1], ["aside", 0], ["over", 0]] as const) {
    const w = world(standing), fork = w.spawn("fork/east"); let sent = 0;
    keepReport({ bus: w.bus, pendingWork: w.pendingWork }, { ...fork, status: "done" }, "EAST_RESULT", WORK, () => { sent++; return { how: "queued", seq: 1 }; });
    assert.deepEqual([sent, w.pendingWork.forks!.get(fork.id)!.handed?.text], [reminded, "EAST_RESULT"], standing);
  }
});

test("a turn reads what its request has not read: once, only its own request's, and a reminder of what was read opens nothing", () => {
  const w = world(), fork = w.spawn("fork/east"), host = { registry: w.registry, pendingWork: w.pendingWork };
  // Every report here is written in the same millisecond: which was read is told by its id, never by a clock.
  const at = new Date("2026-01-01T00:00:01.000Z"), opened = (report: string) => w.transcript.push({ role: "user", at: at.toISOString(), forkReceipts: [{ id: fork.id, message: report }] });
  w.pendingWork.forks!.handed(fork.id, "r1", "EAST_RESULT", "w1", at);
  const other = { ...WORK, id: "w2" } as WorkStamp;
  assert.deepEqual(withReports(host, "ada", "main", other, [person]).map(message => message.id), ["m2"], "another request's turn is not handed it");
  assert.deepEqual(withReports(host, "ada", "side", WORK, [person]).map(message => message.id), ["m2"], "nor a turn in another conversation");
  const read = withReports(host, "ada", "main", WORK, [person]);
  assert.deepEqual(read.map(message => [message.id, message.forkReceipt, message.text, message.work?.id]), [["m2", undefined, "And the numbers?", "w1"], ["r1", fork.id, "EAST_RESULT", "w1"]], "carried under the report's own id");
  const reminder = read[1]!;
  assert.deepEqual(withReports(host, "ada", "main", WORK, [reminder]).map(message => message.id), ["r1"], "announced by its reminder, it is read through it and not added twice");
  opened("r1"); // the turn that read it says so in its opening entry
  assert.deepEqual(withReports(host, "ada", "main", WORK, [person]).map(message => message.id), ["m2"], "read once");
  assert.deepEqual(withReports(host, "ada", "main", WORK, [reminder]), [], "a reminder that arrives after it was read opens nothing");
  // Steered, it reports again in the same instant: a new report, not the one that was read.
  w.pendingWork.forks!.handed(fork.id, "r2", "EAST_AGAIN", "w1", at);
  assert.deepEqual(withReports(host, "ada", "main", WORK, [person]).map(message => [message.id, message.text]), [["m2", "And the numbers?"], ["r2", "EAST_AGAIN"]], "the new report is not taken for the one already read");
  assert.deepEqual(withReports(host, "ada", "main", WORK, [reminder]).map(message => message.id), ["r2"], "and a late reminder of the report it replaced does not stand in for it");
  opened("r2");
  // And a third before the second's reminder is read: only the newest is the fork's report.
  w.pendingWork.forks!.handed(fork.id, "r3", "EAST_THIRD", "w1", at);
  assert.deepEqual(withReports(host, "ada", "main", WORK, [{ ...reminder, id: "r2", text: "EAST_AGAIN" }, { ...reminder, id: "r3", text: "EAST_THIRD" }]).map(message => message.id), ["r3"]);
});

test("a routine's fork reports to its Run: a turn of that Run reads it, a person's turn in the same conversation and another Run's turn do not", () => {
  const w = world(), fork = w.spawn("fork/east", { routineRunId: "run-1" }), host = { registry: w.registry, pendingWork: w.pendingWork };
  w.pendingWork.forks!.handed(fork.id, "r1", "EAST_RESULT");
  const tick = (run: string): InboundMessage => ({ ...person, id: `tick-${run}`, routineRunId: run, work: undefined });
  assert.deepEqual(withReports(host, "ada", "main", WORK, [person]).map(message => message.id), ["m2"]);
  assert.deepEqual(withReports(host, "ada", "main", undefined, [tick("run-2")]).map(message => message.id), ["tick-run-2"]);
  assert.deepEqual(withReports(host, "ada", "main", undefined, [tick("run-1")]).map(message => [message.id, message.routineRunId, message.execution]),
    [["tick-run-1", "run-1", undefined], ["r1", "run-1", { kind: "derived", source: "routine", id: "run-1" }]]);
  assert.deepEqual(unreadReports(host, WORK), [], "and it is not something a person's request is owed");
});

test("a report too long to keep whole says so, how much is missing and where the whole of it is; it is never cut in silence", () => {
  const w = world(), fork = w.spawn("fork/east"); let reminded = "";
  const long = `HEAD ${"x".repeat(REPORT_CHARS + 500)} TAIL`;
  keepReport({ bus: w.bus, pendingWork: w.pendingWork }, { ...fork, status: "done" }, long, WORK, text => { reminded = text; return { how: "queued", seq: 1 }; });
  const kept = w.pendingWork.forks!.get(fork.id)!.handed!.text;
  assert.equal(kept, reminded, "what is on record is exactly what was handed over");
  assert.ok(kept.length <= 8000, "and fits a message whole, so nothing cuts it a second time");
  assert.match(kept, new RegExp(`^HEAD x+\\n\\n\\[This report was cut here: ${long.length - REPORT_CHARS} more characters are not in it\\. The whole of what the fork wrote is in its own conversation \\(fork/east\\)\\.\\]$`));
  keepReport({ bus: w.bus, pendingWork: w.pendingWork }, { ...fork, status: "done" }, "SHORT", WORK, () => ({ how: "queued", seq: 2 }));
  assert.equal(w.pendingWork.forks!.get(fork.id)!.handed!.text, "SHORT", "one that fits is kept as it is");
});

test("a report that cannot be saved does not close its fork's row: after a restart the request is still owed it, and saving it then settles it", () => {
  // The request is set aside, so nothing but the record would have carried the report.
  const w = world("aside"), fork = w.spawn("fork/east"), events = join(w.dir, "fork-events.jsonl"), logged: string[] = [], reminded: string[] = [];
  const reload = () => { const ledger = new PendingWork(join(w.dir, "pending-work.jsonl")); ledger.forks = new ForkEvents(events); return ledger; };
  const keep = (ledger: PendingWork) => keepReport({ bus: w.bus, pendingWork: ledger }, { ...fork, status: "done" }, "EAST_RESULT", WORK, text => { reminded.push(text); return { how: "queued", seq: 1 }; }, line => logged.push(line));
  renameSync(events, `${events}.aside`); mkdirSync(events); // the record cannot be written
  keep(w.pendingWork);
  rmdirSync(events); renameSync(`${events}.aside`, events);
  assert.equal(w.pendingWork.forks!.get(fork.id)!.handed, undefined, "what could not be written is not believed in this process either");
  const after = reload();
  assert.deepEqual([after.open().map(row => row.id), after.forks!.handedIn("ada", "main").length], [[fork.id], 0], "the row is the record that something is still owed");
  assert.match(logged.join("|"), /could not be saved/);
  assert.deepEqual(reminded, [`EAST_RESULT\n\n${UNSAVED}`], "and the starter is told at once, set aside or not, with the words that this is the only copy");
  // The next start reads the fork's conclusion again and keeps it: nothing was run twice for that.
  keep(after);
  const again = reload();
  assert.deepEqual([again.open().length, unreadReports({ registry: w.registry, pendingWork: again }, WORK as never)], [0, [fork.id]]);
});

test("cleaning old fork history keeps a report a standing request has not read and a fork whose row is open, and lets the rest go", () => {
  const w = world(), events = join(w.dir, "fork-events.jsonl"), forks = w.pendingWork.forks!;
  const works: Record<string, { id: string; owner: string; conversation: string; status: string }> = {
    w1: { id: "w1", owner: "ada", conversation: "main", status: "waiting" }, w2: { id: "w2", owner: "ada", conversation: "main", status: "answered" } };
  const host = { registry: w.registry, pendingWork: w.pendingWork, bus: { workAttention: { byId: (id: string) => works[id] } } } as never;
  forks.holds = owedForks(host);
  const old = new Date("2026-01-01T00:00:00.000Z"), report = (child: string, id: string, work: string) => {
    const fork = w.spawn(child); forks.handed(fork.id, id, `${id} RESULT`, work, old); w.pendingWork.commit([{ id: fork.id, how: "late" }]); return fork.id;
  };
  const unread = report("fork/unread", "r-unread", "w1"), read = report("fork/read", "r-read", "w1"), over = report("fork/over", "r-over", "w2"), running = w.spawn("fork/running").id;
  w.transcript.push({ role: "user", forkReceipts: [{ id: read, message: "r-read" }] });
  // Ordinary use from here: more than the 500 newest forks and the 4000 events that start a cleanup.
  for (let index = 0; index < 501; index++) {
    const id = `later-${index}`;
    forks.spawned({ id, agentId: "bo", parent: "main", child: `fork/later-${index}`, brief: "later" });
    for (let step = 0; step < 8; step++) forks.reported(id, "done");
  }
  const reloaded = new ForkEvents(events), kept = [unread, read, over, running].map(id => reloaded.get(id) !== undefined);
  assert.deepEqual(kept, [true, false, false, true], "unread for a standing request, read, its request answered, still running");
  assert.equal(reloaded.get("later-0"), undefined, "and the oldest of the rest is forgotten as before");
  assert.deepEqual(unreadReports({ registry: w.registry, pendingWork: Object.assign(new PendingWork(join(w.dir, "pending-work.jsonl")), { forks: reloaded }) }, works.w1 as never), [unread], "the request still finds it");
  assert.equal(reloaded.get(unread)!.handed!.text, "r-unread RESULT");
});

test("the report outlives the event file being read again", () => {
  const w = world(), fork = w.spawn("fork/east");
  w.pendingWork.forks!.handed(fork.id, "r1", "EAST_RESULT", "w1");
  assert.deepEqual(new ForkEvents(join(w.dir, "fork-events.jsonl")).handedIn("ada", "main").map(row => [row.id, row.handed.id, row.handed.text, row.handed.work]), [[fork.id, "r1", "EAST_RESULT", "w1"]]);
});

// The orders a report can meet after it is made — the person switches, takes the request up again, the queue is cleaned,
// the request is stopped, the host restarts — on the real bus, focus, inbox and records, with no model. What is asked each
// time is the outcome: what a turn of the request, as it is then, opens with.
const say = (id: string, over: Partial<InboundMessage> = {}): InboundMessage =>
  ({ id, admissionKind: "person" as const, fromId: "user", fromName: "Mia", principalId: "p", text: "Compile the numbers", priority: false, receivedAt: new Date().toISOString(), ...over });
function real(at = (() => { const dir = tempDir("fork-report-orders-"); return { dir, work: join(dir, "work.json"), inbox: join(dir, "inbox.jsonl") }; })()) {
  const focus = new WorkAttention(at.work), inbox = new Inbox<InboundMessage>(at.inbox);
  const bus = new AgentBus({ tryGet: (id: string) => ({ id, profile: { name: id } }), has: () => false } as never, async () => undefined as never, () => {}, inbox, false, undefined, focus);
  bus.holdUntil = new Promise<void>(() => {});
  const pendingWork = new PendingWork(join(at.dir, "pending-work.jsonl")); pendingWork.forks = new ForkEvents(join(at.dir, "fork-events.jsonl"));
  const transcript: unknown[] = [], host = { bus, pendingWork, registry: { readTranscript: () => transcript } };
  bus.spentReports = spentReports(host);
  const queued = () => ((bus as unknown as { pending: Map<string, InboundMessage[]> }).pending.get("ada") ?? []);
  /** What a turn of the request the conversation is on opens with, beside the person's word; and the entry it then writes. */
  const turn = (word = say(`w${++serial}`)) => {
    const work = focus.get("ada", "main"), opens = withReports(host, "ada", "main", work, [word, ...queued().filter(message => focus.eligible("ada", "main", message))]);
    transcript.push({ role: "user", forkReceipts: opens.flatMap(message => message.forkReceipt ? [{ id: message.forkReceipt, message: message.id }] : []) });
    return opens.filter(message => /FORK_RESULT/.test(message.text)).length;
  };
  return { at, focus, inbox, bus, pendingWork, host, queued, turn, transcript };
}
let serial = 0;
/** Ada's request has a fork out and waits; the fork reports while the request has the focus, and nothing has read it yet. */
function reportedTo(w = real()) {
  const first = w.focus.begin("ada", "main", [say("m1")])!;
  w.focus.hold(first, "fork/1");
  w.focus.settle(first, "waiting", "waiting for its fork", "dependency");
  const id = w.pendingWork.prepare({ kind: "fork", agentId: "ada", workId: first.id, parent: "main", child: "fork/1", brief: "east", data: { background: true } });
  w.pendingWork.forks!.spawned({ id, agentId: "ada", parent: "main", child: "fork/1", brief: "east" });
  keepReport(w.host, { id, agentId: "ada", parent: "main", child: "fork/1", status: "done" }, "FORK_RESULT", first, (text, mark) => w.bus.deliverSystem("ada", text, "main", first, undefined, undefined, undefined, mark));
  w.focus.release(first, "fork/1");
  assert.deepEqual(w.queued().map(message => message.forkReceipt), [id], "its starter is reminded: the request has the focus");
  return { ...w, first, id };
}
const away = (focus: WorkAttention) => focus.begin("ada", "main", [say(`n${++serial}`, { workRelation: "new", steerable: false })])!;
const back = (focus: WorkAttention, first: WorkStamp) => { focus.settle(focus.get("ada", "main")!, "answered", "done"); assert.ok(focus.resumePlan(focus.byId(first.id)!)); };

test("arrive, read: the report is read once, through its reminder, and not put in a second time", () => {
  const w = reportedTo();
  assert.deepEqual([w.turn(), w.turn()], [1, 0]);
});

test("read, steered, and the second report cannot be saved: the notice of that reaches the next turn, and is not taken for a reminder of the first report", () => {
  const w = reportedTo(), events = join(w.at.dir, "fork-events.jsonl");
  assert.equal(w.turn(), 1, "the first report is read");
  w.pendingWork.reopen({ id: w.id, agentId: "ada", parent: "main", child: "fork/1", brief: "east", workId: w.first.id });
  w.pendingWork.forks!.resumed("ada", "fork/1", "parent-steer");
  renameSync(events, `${events}.aside`); mkdirSync(events); // the record cannot be written
  keepReport(w.host, { id: w.id, agentId: "ada", parent: "main", child: "fork/1", status: "done" }, "FORK_RESULT again", w.first, (text, mark) => w.bus.deliverSystem("ada", text, "main", w.first, undefined, undefined, undefined, mark), () => {});
  rmdirSync(events); renameSync(`${events}.aside`, events);
  assert.deepEqual(w.queued().slice(-1).map(message => [message.forkReceipt, message.text.endsWith(UNSAVED)]), [[undefined, true]], "sent as a notice of the failure, under no report's mark");
  assert.equal(w.turn(), 1, "and the turn is handed it");
  assert.deepEqual(w.pendingWork.open().map(row => row.id), [w.id], "the fork's row stays open: the request is still owed");
});

test("arrive, switch, read: the reminder goes with the cleanup, the other request's turn is handed nothing, and the report is still the first request's", () => {
  const w = reportedTo();
  away(w.focus); w.bus.discardRevoked();
  assert.deepEqual([w.inbox.pending().length, w.queued().length], [0, 0], "nothing of it is kept in the queue, in memory or on disk");
  assert.equal(w.turn(), 0, "a turn of what the person switched to does not read it");
  assert.deepEqual(unreadReports(w.host, w.focus.byId(w.first.id)!), [w.id], "it waits for its own request");
});

for (const order of ["switch, take up again, clean up", "switch, clean up, take up again, clean up"] as const) {
  test(`arrive, ${order}, read: the report is read under the request as it is now, once`, () => {
    const w = reportedTo();
    away(w.focus);
    if (order.startsWith("switch, clean up")) w.bus.discardRevoked();
    back(w.focus, w.first); w.bus.discardRevoked();
    assert.ok(w.focus.byId(w.first.id)!.generation > w.first.generation, "the request moved on a generation meanwhile");
    assert.deepEqual([w.turn(), w.turn()], [1, 0]);
  });
}

test("arrive, stop, read: a stopped request's report is handed to nobody", () => {
  const w = reportedTo();
  w.focus.cancel(w.focus.get("ada", "main")!, "user", "the person stopped it"); w.bus.discardRevoked();
  assert.deepEqual([w.inbox.pending().length, w.queued().length, w.focus.byId(w.first.id)?.status], [0, 0, "cancelled"]);
  away(w.focus);
  assert.equal(w.turn(), 0, "what the person asks next is another request");
});

for (const moved of ["nothing else happened", "the focus moved", "the request was taken up again"] as const) {
  test(`arrive, restart, recover (${moved}): the report is found again, and read once by a turn of its request`, () => {
    const before = reportedTo();
    if (moved !== "nothing else happened") away(before.focus);
    if (moved === "the request was taken up again") back(before.focus, before.first);
    const after = real(before.at);
    after.bus.recover(); after.bus.discardRevoked();
    assert.deepEqual(after.pendingWork.forks!.handedIn("ada", "main").map(fork => fork.id), [before.id], "on record across the restart");
    if (moved === "the focus moved") {
      assert.equal(after.turn(), 0, "not by a turn of what the person switched to");
      assert.deepEqual(unreadReports(after.host, after.focus.byId(before.first.id)!), [before.id]);
    } else assert.deepEqual([after.turn(), after.turn()], [1, 0]);
  });
}

// INV-3973. Exercise the actual one-at-a-time, non-steerable drain. Passing the whole
// queue to withReports bypasses the second wake that used to interrupt the reply.
test("reading sibling reports together leaves no wake that reopens the request", async () => {
  for (const [count, serial] of [[1, false], [2, true], [2, false], [3, false], [10, false]] as const) {
    const w = world(), focus = new WorkAttention(join(w.dir, "work.json")), inbox = new Inbox<InboundMessage>(join(w.dir, "inbox.jsonl"));
    const first = focus.begin("ada", "main", [say("m1")])!;
    const events: string[] = [], read: string[] = [];
    const bus: AgentBus = new AgentBus({ tryGet: (id: string) => ({ id, profile: { name: id } }), has: () => false } as never,
      async (_agent, messages, signal, conversation, acknowledge) => {
        const opened = withReports(w, "ada", conversation, first, messages);
        if (!opened.length) return outcomeOfEnd(undefined, signal);
        const receipts = opened.map(m => ({ id: m.forkReceipt!, message: m.id }));
        w.transcript.push({ role: "user", forkReceipts: receipts });
        read.push(...receipts.map(r => r.id));
        acknowledge();
        const owed = owedTo(owedWorldOf({ ...w, bus }), focus.byId(first.id)!);
        const d = requestOutcome({ work: first, how: "done", now: Date.now(), confirmation: false, owed: owedCount(owed) > 0, unfinished: false, requested: false }, () => undefined);
        focus.settle(first, d.status, d.reason, d.wait, d.status === "waiting" ? d.onDrain : undefined);
        return outcomeOfEnd({ how: "done" }, signal);
      }, e => { if (e.type === "turn_ended") events.push(e.outcome.how); }, inbox, true, undefined, focus);
    bus.spentReports = spentReports(w);
    let release!: () => void;
    bus.holdUntil = new Promise<void>(resolve => { release = resolve; });
    const children = Array.from({ length: count }, (_, i) => w.spawn("fork/" + i, {}, first.id));
    for (const child of children) focus.hold(first, child.id);
    focus.settle(first, "waiting", "waiting for reports", "dependency");
    if (serial) release();
    for (const child of children) {
      keepReport({ ...w, bus }, { ...child, status: "done" }, "result", first,
        (text, mark) => bus.deliverSystem("ada", text, "main", first, undefined, undefined, undefined, mark));
      focus.release(first, child.id);
      if (serial) {
        await bus.runExclusive("ada");
        if (child !== children.at(-1)) assert.equal(focus.byId(first.id)?.wait, "dependency");
      }
    }
    release();
    await bus.wake("ada");
    await bus.idle();
    assert.deepEqual(read.sort(), children.map(c => c.id).sort());
    assert.deepEqual(events, Array(serial ? count : 1).fill("completed"));
    assert.equal(focus.byId(first.id)?.status, "answered");
    assert.equal(new WorkAttention(join(w.dir, "work.json")).byId(first.id)?.status, "answered");
    assert.equal(new Inbox(join(w.dir, "inbox.jsonl")).pending().length, 0);
  }
});

test("restart after reading a report but before dropping its notification preserves an independent wait", () => {
  const before = reportedTo();
  assert.equal(before.turn(), 1);
  before.focus.settle(before.first, "waiting", "needs approval", "confirmation");
  assert.equal(before.inbox.pending().length, 1);
  const after = real(before.at);
  after.transcript.push(...before.transcript);
  after.bus.recover();
  assert.deepEqual(after.bus.drain("ada", "main"), []);
  assert.equal(after.focus.byId(before.first.id)?.wait, "confirmation");
  assert.equal(new Inbox(before.at.inbox).pending().length, 0);
});

test("a saved report is owed once whether its reminder is missing, queued or duplicated", () => {
  const w = reportedTo();
  const owed = () => owedTo(owedWorldOf(w.host), w.focus.byId(w.first.id)!);
  const check = (wakes: number) => {
    const due = owed();
    assert.deepEqual(due.reports, [w.id]);
    assert.equal(owedCount(due), 1);
    assert.equal(w.bus.relatedPending("ada", w.first), wakes, "the page still knows whether someone is coming");
  };
  check(1);
  w.bus.deliverSystem("ada", "another reminder", "main", w.first, undefined, undefined, undefined, { forkReceipt: w.id });
  check(2);
  assert.equal(w.bus.drain("ada", "main").length, 1);
  assert.equal(w.bus.drain("ada", "main").length, 1);
  check(0);
  assert.equal(w.turn(), 1);
  assert.equal(owedCount(owed()), 0);
  w.bus.deliverSystem("ada", UNSAVED, "main", w.first);
  assert.equal(owed().queued, 1, "a failure notice has no record to stand in for it");
  w.bus.deliverSystem("ada", "unknown", "main", w.first, undefined, undefined, undefined, { forkReceipt: "missing" });
  assert.equal(owed().queued, 2, "absence from the ledger is not proof of a read");
});

test("a receipt arriving during selection cannot clear an independent approval wait", () => {
  const w = reportedTo();
  w.focus.settle(w.first, "waiting", "needs approval", "confirmation");
  const eligible = w.focus.eligible.bind(w.focus);
  w.focus.eligible = (...args) => {
    const allowed = eligible(...args);
    w.transcript.push({ role: "user", forkReceipts: [{ id: w.id, message: w.queued()[0]!.id }] });
    return allowed;
  };
  assert.deepEqual(w.bus.drain("ada", "main"), []);
  assert.equal(w.focus.byId(w.first.id)?.wait, "confirmation");
  assert.equal(new Inbox(w.at.inbox).pending().length, 0);
});
