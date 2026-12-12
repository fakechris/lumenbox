/**
 * The page's store (INV-2853), as the page runs it: the same functions, fed events and reads in the orders a page
 * meets them. Each case ends by comparing with what the server would say.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { PAGE_STORE_JS, pageStore, type FlightSnapshot, type PageStore, type StoreEvent } from "./page-store.ts";

const { storeNew, storeApply, storeInstallFlight, storeAgentRunning, storeRunningIn, storeStalled, storeRecordEvent } = pageStore;

const started = (turnId: string, conversation = "main", agentId = "ada"): StoreEvent => ({ type: "turn_started", agentId, conversation, turnId, executionId: `x-${turnId}` });
const ended = (turnId: string, conversation = "main", agentId = "ada"): StoreEvent => ({ type: "turn_ended", agentId, conversation, turnId });
const stalled = (conversation = "main", error = "no key"): StoreEvent => ({ type: "turn_failed", agentId: "ada", conversation, scope: "conversation", messageIds: ["m1"], error });
/** What a view reads of the slice: the turns by id, and the stalls by conversation. */
const shown = (store: PageStore) => ({
  turns: Object.keys(store.flight.turns).sort(),
  stalled: Object.values(store.flight.stalled).map(stall => `${stall.conversation}: ${stall.error}`).sort(),
});
/** A server's side of one stream: it numbers what it sends, and can be read at any moment. */
function server(epoch = "e1") {
  const sent: { id: string; event: StoreEvent }[] = [], truth = storeNew();
  let seq = 0;
  return {
    send(event: StoreEvent) { const frame = { id: `${epoch}:${++seq}`, event }; sent.push(frame); storeApply(truth, event, frame.id); return frame; },
    read: (): FlightSnapshot => ({ cursor: `${epoch}:${seq}`, turns: Object.values(truth.flight.turns).map(turn => ({ ...turn })), stalled: Object.values(truth.flight.stalled).map(({ agentId, conversation, messageIds, error }) => ({ agentId, conversation, messageIds, error })) }),
    sent, truth,
  };
}

test("the same event applied twice changes nothing the second time; an event with a position at or before the last is a repeat", () => {
  const store = storeNew(), host = server();
  const first = host.send(started("t1"));
  assert.deepEqual(storeApply(store, first.event, first.id), { duplicate: false, reset: false, flight: true, expired: false, tasks: false, lists: [], attention: false, cards: false });
  const rev = store.flight.rev;
  assert.deepEqual(storeApply(store, first.event, first.id), { duplicate: true, reset: false, flight: false, expired: false, tasks: false, lists: [], attention: false, cards: false });
  assert.equal(store.flight.rev, rev, "a repeat is not a change");
  // With no position to tell it by, the reducer itself ends in the same place.
  const bare = storeNew();
  for (const event of [started("t1"), started("t1"), ended("t1"), ended("t1")]) storeApply(bare, event);
  assert.deepEqual(shown(bare), { turns: [], stalled: [] });
});

test("a turn's end and its start in either order end with the turn not running", () => {
  const forward = storeNew(), backward = storeNew();
  storeApply(forward, started("t1")); storeApply(forward, ended("t1"));
  storeApply(backward, ended("t1")); storeApply(backward, started("t1"));
  assert.deepEqual(shown(backward), shown(forward));
  assert.equal(storeAgentRunning(backward, "ada"), false, "a start that comes after its own end does not bring the turn back");
});

test("an agent is running while any of its conversations has a turn in flight; one conversation's end does not clear another's", () => {
  const store = storeNew(), host = server();
  for (const event of [started("t1", "main"), started("t2", "feishu-oc_room")]) { const frame = host.send(event); storeApply(store, frame.event, frame.id); }
  assert.equal(storeRunningIn(store, "ada", "feishu-oc_room")?.turnId, "t2");
  const end = host.send(ended("t2", "feishu-oc_room")); storeApply(store, end.event, end.id);
  assert.equal(storeAgentRunning(store, "ada"), true, "main still runs");
  assert.equal(storeRunningIn(store, "ada", "feishu-oc_room"), undefined);
  assert.equal(storeAgentRunning(store, "bob"), false);
});

test("a read that was slow loses nothing that happened while it was out: the events since its position are applied over it", () => {
  const store = storeNew(), host = server();
  const one = host.send(started("t1")); storeApply(store, one.event, one.id);
  const read = host.read(); // asked now: t1 runs
  for (const event of [ended("t1"), started("t2", "feishu-oc_room")]) { const frame = host.send(event); storeApply(store, frame.event, frame.id); }
  assert.equal(storeInstallFlight(store, read), "installed");
  assert.deepEqual(shown(store), shown(host.truth), "t1 is not brought back and t2 is not forgotten");
  assert.deepEqual(shown(store).turns, ["t2"]);
});

test("a read answered before the stream has caught up with it: the events it already holds, arriving after, change nothing", () => {
  const store = storeNew(), host = server();
  // A turn started and ended, and a conversation stalled and then started, all before the read; the page has seen none of it yet.
  const frames = [started("t1"), ended("t1"), stalled("feishu-oc_room"), started("t2", "feishu-oc_room")].map(event => host.send(event));
  assert.equal(storeInstallFlight(store, host.read()), "installed");
  const rev = store.flight.rev;
  for (const frame of frames) {
    assert.equal(storeApply(store, frame.event, frame.id).flight, false, `${frame.event.type} is in the read already`);
    assert.deepEqual(shown(store), shown(host.truth), "t1 does not flicker back, nor the stall");
  }
  assert.equal(store.flight.rev, rev);
  const end = host.send(ended("t2", "feishu-oc_room")); storeApply(store, end.event, end.id);
  assert.deepEqual(shown(store), { turns: [], stalled: [] }, "what comes after the read is applied as ever");
});

test("two reads answered out of order: the older one, arriving last, is dropped", () => {
  const store = storeNew(), host = server();
  const one = host.send(started("t1")); storeApply(store, one.event, one.id);
  const older = host.read();
  const two = host.send(ended("t1")); storeApply(store, two.event, two.id);
  const newer = host.read();
  assert.equal(storeInstallFlight(store, newer), "installed");
  const rev = store.flight.rev;
  assert.equal(storeInstallFlight(store, older), "stale");
  assert.equal(store.flight.rev, rev);
  assert.deepEqual(shown(store), { turns: [], stalled: [] });
});

test("a page that opens mid-turn learns of it from the read, and of its end from the stream", () => {
  const store = storeNew(), host = server();
  host.send(started("t1")); // before this page existed
  assert.equal(storeInstallFlight(store, host.read()), "installed");
  assert.equal(storeAgentRunning(store, "ada"), true);
  const end = host.send(ended("t1")); storeApply(store, end.event, end.id);
  assert.equal(storeAgentRunning(store, "ada"), false);
});

test("after a gap in the stream what is shown stays until it is read again; a read from before the gap cannot be completed and asks again", () => {
  const store = storeNew(), host = server();
  const one = host.send(started("t1")); storeApply(store, one.event, one.id);
  const before = host.read();
  host.send(ended("t1")); host.send(started("t2")); // never reached this page: the buffer no longer held them
  assert.deepEqual(storeApply(store, { type: "reset" }, "e1:3"), { duplicate: false, reset: true, flight: false, expired: false, tasks: false, lists: [], attention: false, cards: false });
  assert.deepEqual(shown(store).turns, ["t1"], "nothing is guessed from a gap");
  assert.equal(storeInstallFlight(store, before), "again", "the events between it and now are gone: installing it would show t1 running for ever");
  assert.equal(storeInstallFlight(store, host.read()), "installed");
  assert.deepEqual(shown(store), shown(host.truth));
});

test("the host restarted: a read from its new life is taken whichever of the read and the stream's reset arrives first, and a late read from the old life is dropped", () => {
  for (const order of ["read first", "reset first"] as const) {
    const store = storeNew(), old = server("e1");
    const one = old.send(started("t1")); storeApply(store, one.event, one.id);
    const late = old.read();
    const fresh = server("e2"); // nothing in flight after the restart
    if (order === "read first") assert.equal(storeInstallFlight(store, fresh.read()), "stale", "only the stream establishes the new epoch");
    assert.equal(storeApply(store, { type: "reset" }, "e2:0").reset, true);
    assert.equal(storeInstallFlight(store, fresh.read()), "installed", "reset requests a fresh read");
    assert.deepEqual(shown(store), { turns: [], stalled: [] }, order);
    assert.equal(storeInstallFlight(store, late), "stale", `${order}: the old life's answer, arriving last`);
    assert.deepEqual(shown(store), { turns: [], stalled: [] }, order);
    const next = fresh.send(started("t9")); storeApply(store, next.event, next.id);
    assert.deepEqual(shown(store), shown(fresh.truth), order);
  }
});

test("two pages fed the same stream, each reading at its own moment, end up showing the same", () => {
  const host = server(), tabs = [storeNew(), storeNew()];
  const script = [started("t1"), stalled("feishu-oc_room"), started("t2", "dingtalk-c1"), ended("t1"), started("t3", "feishu-oc_room"), ended("t2", "dingtalk-c1")];
  const reads: FlightSnapshot[] = [];
  script.forEach((event, index) => {
    const frame = host.send(event);
    storeApply(tabs[0]!, frame.event, frame.id); // the first tab was open from the start
    if (index === 1) reads.push(host.read()); // the second opens here, and its read is answered only at the end
    if (index >= 2) { storeApply(tabs[1]!, frame.event, frame.id); storeApply(tabs[1]!, frame.event, frame.id); } // and is sent each event twice
  });
  assert.equal(storeInstallFlight(tabs[1]!, reads[0]!), "installed");
  assert.deepEqual(shown(tabs[0]!), shown(host.truth));
  assert.deepEqual(shown(tabs[1]!), shown(host.truth));
  assert.deepEqual(shown(host.truth), { turns: ["t3"], stalled: [] });
});

test("a conversation where no turn could start says so until one does: from the stream, and from a read", () => {
  const store = storeNew(), host = server();
  const failed = host.send(stalled("main", "the heard record cannot be written")); storeApply(store, failed.event, failed.id);
  assert.equal(storeStalled(store, "ada", "main")?.error, "the heard record cannot be written");
  assert.equal(storeStalled(store, "ada", "feishu-oc_room"), undefined, "it is that conversation's, not the agent's");
  assert.equal(pageStore.storeNotStarted(store, "ada", "main", ["m0", "m1"])?.error, "the heard record cannot be written", "and of the messages it names");
  assert.equal(pageStore.storeNotStarted(store, "ada", "main", ["m0"]), undefined, "not of another message there");
  assert.equal(pageStore.storeNotStarted(store, "ada", "feishu-oc_room", ["m1"]), undefined, "nor of the same id somewhere else");
  const reloaded = storeNew();
  storeInstallFlight(reloaded, host.read());
  assert.equal(storeStalled(reloaded, "ada", "main")?.error, "the heard record cannot be written", "a page opened afterwards is told too");
  const start = host.send(started("t1"));
  for (const page of [store, reloaded]) { storeApply(page, start.event, start.id); assert.equal(storeStalled(page, "ada", "main"), undefined); }
  // A failure of a started turn, or of the agent, is not this.
  storeApply(store, { type: "turn_failed", agentId: "ada", conversation: "main", turnId: "t1", error: "the model gave up" });
  storeApply(store, { type: "turn_failed", agentId: "ada", scope: "agent", error: "no desktop" });
  assert.equal(storeStalled(store, "ada", "main"), undefined);
});

test("what may have changed a conversation's record is everything but the words and steps that stream", () => {
  for (const type of ["text", "tool_start", "tool_end", "usage", "turn_started", "surface"]) assert.equal(storeRecordEvent(type), false, type);
  for (const type of ["prompt", "told", "turn_finished", "turn_failed", "turn_interrupted", "reply_mark", "wait_settled", "question_expired", "a_type_added_later"]) assert.equal(storeRecordEvent(type), true, type);
});

test("the page is handed the same functions, and one store", () => {
  const page = vm.createContext({});
  vm.runInContext(PAGE_STORE_JS, page);
  vm.runInContext(`storeApply(store, { type: "turn_started", agentId: "ada", conversation: "main", turnId: "t1" }, "e1:1")`, page);
  assert.equal(vm.runInContext(`storeAgentRunning(store, "ada")`, page), true);
  assert.equal(vm.runInContext(`storeInstallFlight(store, { cursor: "e1:2", turns: [], stalled: [] })`, page), "installed");
  assert.equal(vm.runInContext(`storeAgentRunning(store, "ada")`, page), false);
});

test("a list read whole: of two answers the one asked later is kept, whichever arrives first; the same answer twice is taken once", () => {
  const store = storeNew(), { storeAsk, storeTake } = pageStore;
  const older = storeAsk(store, "attention"), newer = storeAsk(store, "attention");
  assert.equal(storeTake(store, "attention", newer), true);
  assert.equal(storeTake(store, "attention", older), false, "the late, older answer is dropped");
  assert.equal(storeTake(store, "attention", newer), false, "and an answer is installed once");
  assert.equal(storeTake(store, "tasks", storeAsk(store, "tasks")), true, "each list counts for itself");
});

test("where the stream stands as a connection begins: the first is taken; the same place is nothing; ahead of the page, or another host's, is a gap", () => {
  const { storeCheckpoint } = pageStore, store = storeNew();
  assert.equal(storeCheckpoint(store, "e1:5"), "first");
  assert.equal(storeInstallFlight(store, { cursor: "e1:3", turns: [], stalled: [] }), "again", "a read from before the stream began cannot be completed");
  assert.equal(storeInstallFlight(store, { cursor: "e1:5", turns: [], stalled: [] }), "installed");
  storeApply(store, started("t1"), "e1:6");
  assert.equal(storeCheckpoint(store, "e1:6"), "same", "reconnected with everything replayed");
  assert.equal(storeCheckpoint(store, "e1:9"), "gap", "a new connection replays nothing: 7 to 9 were missed");
  assert.equal(storeCheckpoint(store, "e2:0"), "gap", "another life of the host");
  assert.deepEqual([store.epoch, store.seq], ["e1", 6], "a gap changes nothing by itself: the reset that follows does");
  const late = storeNew();
  storeInstallFlight(late, { cursor: "e1:3", turns: [], stalled: [] }); // the page read before its stream opened
  assert.equal(storeCheckpoint(late, "e1:5"), "gap", "and the stream began later than that read: what lay between was never sent");
  assert.equal(storeCheckpoint(storeNew(), "not a position"), "same");
});

test("a first checkpoint protects every slice from a previous host never seen by this page", () => {
  const store = storeNew();
  assert.equal(pageStore.storeCheckpoint(store, "B:1"), "first");
  assert.equal(pageStore.storeInstallTasks(store, { position: "A:5", tasks: [] }), "stale");
  assert.equal(pageStore.storeInstallAttention(store, { position: "A:5", mine: [] }), "stale");
  assert.equal(pageStore.storeInstallCards(store, { position: "A:5" }), "stale");
  assert.equal(storeInstallFlight(store, { cursor: "A:5", turns: [], stalled: [] }), "stale");
  assert.deepEqual(storeApply(store, { type: "approval_pending" }, "B:2").lists, ["attention", "state", "cards"]);
  assert.equal(pageStore.storeInstallAttention(store, { position: "B:2", mine: [] }), "installed");
  assert.equal(storeApply(store, { type: "reset" }, "C:0").reset, true);
  assert.equal(storeApply(store, { type: "reset" }, "B:3").duplicate, true);
  assert.equal(store.epoch, "C");
});
