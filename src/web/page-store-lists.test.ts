/**
 * The lists the page reads whole, as its store holds them (INV-2853): what waits on the person, who is here, and the
 * cards. A stand-in host keeps approvals, handovers, work waiting on credentials and questions, numbers the events it
 * sends, and answers each read with the position it is true at. Each case feeds a page events and reads in an order a
 * real page meets them, and ends by comparing with the host.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { pageStore, type AttentionSnapshot, type CardsSnapshot, type PageStore, type StateSnapshot, type StoreEvent } from "./page-store.ts";

const { storeNew, storeApply, storeCheckpoint, storeInstallAttention, storeInstallCards, storeInstallState, storeListStale, storeEventLists } = pageStore;

interface Frame { id: string; event: StoreEvent }
function host(epoch = "e1") {
  const approvals: string[] = [], handovers: string[] = [], credentials: string[] = [], questions: string[] = [], agents = ["ada"], sent: Frame[] = [];
  let seq = 0;
  const send = (event: StoreEvent): Frame => { const frame = { id: `${epoch}:${++seq}`, event }; sent.push(frame); return frame; };
  const out = (list: string[], id: string) => { const at = list.indexOf(id); if (at >= 0) list.splice(at, 1); };
  const position = () => `${epoch}:${seq}`;
  return {
    sent, position,
    ask(id: string) { approvals.push(id); return send({ type: "approval_pending", id, agentId: "ada" }); },
    answer(id: string) { out(approvals, id); return send({ type: "approval_settled", id, agentId: "ada" }); },
    /** An approval ends and the page is never told: what a gap in the stream swallows. */
    answerUnheard(id: string) { out(approvals, id); seq++; },
    hand(id: string) { handovers.push(id); return send({ type: "handover_pending", id, agentId: "ada" }); },
    handBack(id: string) { out(handovers, id); return send({ type: "wait_settled", kind: "handover", id, agentId: "ada" }); },
    lack(task: string) { credentials.push(task); return send({ type: "credentials_needed", key: `task:${task}`, agentId: "ada" }); },
    cover(task: string) { out(credentials, task); return send({ type: "credentials_covered", key: `task:${task}`, agentId: "ada" }); },
    question(id: string) { questions.push(id); return send({ type: "question", agentId: "ada", conversation: "main", questionId: id }); },
    hire(id: string) { agents.push(id); return send({ type: "told", agentId: id, conversation: "main", scope: "conversation" }); },
    words() { return send({ type: "text", agentId: "ada", conversation: "main", turnId: "t1" }); },
    attention: (): AttentionSnapshot => ({ position: position(), unread: [], mine: [
      ...approvals.map(ref => ({ kind: "approval", ref })), ...handovers.map(ref => ({ kind: "handover", ref })),
      ...credentials.map(ref => ({ kind: "credentials", ref })), ...questions.map(ref => ({ kind: "question", ref }))] }),
    cards: (): CardsSnapshot => ({ position: position(), approvals: approvals.map(id => ({ id, agentId: "ada" })), secrets: [], handovers: handovers.map(id => ({ id, agentId: "ada" })) }),
    state: (): StateSnapshot => ({ agents: agents.map(id => ({ id })), flight: { cursor: position(), turns: [], stalled: [] } }),
  };
}
const apply = (store: PageStore, frame: Frame) => storeApply(store, frame.event, frame.id);
const needs = (store: PageStore) => store.attention.mine.map(item => `${item.kind} ${item.ref}`);
const cards = (store: PageStore) => [...store.cards.approvals.map(row => `approval ${row.id}`), ...store.cards.handovers.map(row => `handover ${row.id}`)];
const truth = (h: ReturnType<typeof host>) => ({ needs: (h.attention().mine ?? []).map(item => `${item.kind} ${item.ref}`), cards: [...(h.cards().approvals ?? []).map(row => `approval ${row.id}`), ...(h.cards().handovers ?? []).map(row => `handover ${row.id}`)] });
const shown = (store: PageStore) => ({ needs: needs(store), cards: cards(store) });
/** The page reads every list that is marked, as many times as it takes, each read answered at once. */
function settle(store: PageStore, h: ReturnType<typeof host>): string[] {
  const read: string[] = [];
  for (let n = 0; n < 10 && ["attention", "state", "cards"].some(name => storeListStale(store, name)); n++) {
    if (storeListStale(store, "attention")) { storeInstallAttention(store, h.attention()); read.push("attention"); }
    if (storeListStale(store, "state")) { storeInstallState(store, h.state()); read.push("state"); }
    if (storeListStale(store, "cards")) { storeInstallCards(store, h.cards()); read.push("cards"); }
  }
  return read;
}

test("an event marks the lists it may have changed and no others; words as they stream mark none", () => {
  assert.deepEqual(storeEventLists({ type: "text" }), []);
  assert.deepEqual(storeEventLists({ type: "turn_started" }), []);
  assert.deepEqual(storeEventLists({ type: "turn_finished" }), ["attention", "state"]);
  assert.deepEqual(storeEventLists({ type: "task_changed" }), ["attention", "state"]);
  assert.deepEqual(storeEventLists({ type: "approval_pending" }), ["attention", "state", "cards"]);
  assert.deepEqual(storeEventLists({ type: "approval_settled" }), ["attention", "state"], "what ended leaves the cards by its id: they are not read for it");
  assert.deepEqual(storeEventLists({ type: "box_status" }), ["state"]);
  assert.deepEqual(storeEventLists({ type: "tool_end", tool: "SetTodos" }), ["state"]);
  assert.deepEqual(storeEventLists({ type: "tool_end", tool: "Bash" }), []);
  const h = host(), store = storeNew();
  assert.deepEqual(apply(store, h.words()).lists, []);
  assert.deepEqual(apply(store, h.ask("a1")).lists, ["attention", "state", "cards"]);
  assert.deepEqual(settle(store, h), ["attention", "state", "cards"], "each read once");
  assert.deepEqual(shown(store), truth(h));
});

test("an event while a list is being read: the read is installed and the list stays marked, so it is read again; a read from after the event clears the mark", () => {
  const h = host(), store = storeNew();
  storeInstallAttention(store, h.attention());
  const slow = h.attention();                 // true now, answered late
  apply(store, h.question("q1"));
  assert.equal(storeInstallAttention(store, slow), "installed");
  assert.deepEqual(needs(store), []);
  assert.equal(storeListStale(store, "attention"), true, "the question asked meanwhile is not in what was installed");
  assert.equal(storeInstallAttention(store, h.attention()), "installed");
  assert.equal(storeListStale(store, "attention"), false);
  assert.deepEqual(needs(store), ["question q1"]);
});

test("a read answered before the stream has caught up with it: the events it already holds, arriving after, ask for nothing", () => {
  const h = host(), store = storeNew();
  const frames = [h.ask("a1"), h.question("q1"), h.hand("h1")];
  storeInstallAttention(store, h.attention()); storeInstallCards(store, h.cards()); storeInstallState(store, h.state());
  for (const frame of frames) assert.deepEqual(apply(store, frame).lists, []);
  assert.deepEqual(settle(store, h), []);
  assert.deepEqual(shown(store), truth(h));
});

test("two reads of one list answered out of order: the older one, arriving last, is dropped", () => {
  const h = host(), store = storeNew();
  const older = { attention: h.attention(), cards: h.cards(), state: h.state() };
  h.ask("a1"); h.hire("bob");
  assert.equal(storeInstallAttention(store, h.attention()), "installed");
  assert.equal(storeInstallCards(store, h.cards()), "installed");
  assert.equal(storeInstallState(store, h.state()), "installed");
  assert.equal(storeInstallAttention(store, older.attention), "stale");
  assert.equal(storeInstallCards(store, older.cards), "stale");
  assert.equal(storeInstallState(store, older.state), "stale");
  assert.deepEqual(shown(store), truth(h));
  assert.deepEqual(Object.keys(store.agents), ["ada", "bob"], "Bob, hired meanwhile, does not vanish again");
});

test("an approval answered leaves its card and Needs you in one step, by its id; a read from before the answer, arriving after, does not bring either back", () => {
  const h = host(), store = storeNew();
  h.ask("a1"); h.ask("a2");
  storeInstallAttention(store, h.attention()); storeInstallCards(store, h.cards());
  const before = { attention: h.attention(), cards: h.cards() };
  const settled = h.answer("a1");
  // A read begun before the answer lands first, at the same position as what is held…
  const change = apply(store, settled);
  assert.deepEqual([change.cards, change.attention], [true, true]);
  assert.deepEqual(shown(store), { needs: ["approval a2"], cards: ["approval a2"] }, "no draw counts a consent whose card has gone");
  // …and the reads from before it, arriving after the event, are from the position already held: installed, and the answered one is not in them.
  assert.equal(storeInstallAttention(store, before.attention), "installed");
  assert.equal(storeInstallCards(store, before.cards), "installed");
  assert.deepEqual(shown(store), { needs: ["approval a2"], cards: ["approval a2"] });
  // The same event again changes nothing.
  const again = storeApply(store, settled.event);
  assert.deepEqual([again.cards, again.attention], [false, false]);
  settle(store, h);
  assert.deepEqual(shown(store), truth(h));
});

test("a desktop handed back leaves its card and Needs you the same way", () => {
  const h = host(), store = storeNew();
  h.hand("h1");
  storeInstallAttention(store, h.attention()); storeInstallCards(store, h.cards());
  const before = h.attention();
  const change = apply(store, h.handBack("h1"));
  assert.deepEqual([change.cards, change.attention], [true, true]);
  storeInstallAttention(store, before);
  assert.deepEqual(shown(store), { needs: [], cards: [] });
});

test("credentials that came in take the work out of Needs you, and out of a read from before; work that lacks them again later is listed again", () => {
  const h = host(), store = storeNew();
  h.lack("t1");
  storeInstallAttention(store, h.attention());
  const before = h.attention();
  assert.equal(apply(store, h.cover("t1")).attention, true);
  assert.deepEqual(needs(store), []);
  storeInstallAttention(store, before);
  assert.deepEqual(needs(store), [], "the read from before they came in");
  apply(store, h.lack("t1"));
  settle(store, h);
  assert.deepEqual(needs(store), ["credentials t1"], "a task can wait on credentials again: nothing is remembered past the read that says so");
});

test("an approval that ended unheard: the cards' next read no longer lists it, and it leaves Needs you in that same step, for good", () => {
  const h = host(), store = storeNew();
  h.ask("a1");
  storeInstallAttention(store, h.attention()); storeInstallCards(store, h.cards());
  const old = h.attention();
  h.answerUnheard("a1");
  storeInstallCards(store, h.cards());
  assert.deepEqual(shown(store), { needs: [], cards: [] });
  storeInstallAttention(store, old);
  assert.deepEqual(needs(store), [], "a read of what waits from before it ended does not put it back");
});

test("the stream lost events: what is shown stays; a read from before the gap asks to be read again; the next reads are the truth", () => {
  const h = host(), store = storeNew();
  h.ask("a1");
  storeInstallAttention(store, h.attention()); storeInstallCards(store, h.cards()); storeInstallState(store, h.state());
  const before = { attention: h.attention(), cards: h.cards(), state: h.state() };
  h.answerUnheard("a1"); h.ask("a2");
  assert.equal(storeApply(store, { type: "reset" }, h.position()).reset, true);
  assert.deepEqual(shown(store), { needs: ["approval a1"], cards: ["approval a1"] });
  assert.equal(storeInstallAttention(store, before.attention), "again");
  assert.equal(storeInstallCards(store, before.cards), "again");
  assert.equal(storeInstallState(store, before.state), "again");
  storeInstallAttention(store, h.attention()); storeInstallCards(store, h.cards());
  assert.deepEqual(shown(store), truth(h));
});

test("a connection that begins ahead of a list's read is a gap", () => {
  const h = host(), store = storeNew();
  storeInstallAttention(store, h.attention());
  h.question("q1");
  assert.equal(storeCheckpoint(store, h.position()), "gap");
  const level = storeNew();
  storeInstallAttention(level, h.attention());
  assert.equal(storeCheckpoint(level, h.position()), "first");
});

test("the host restarted: an old life's positions cover nothing in the new one, its late reads are dropped, and an approval answered in the old life stays out", () => {
  const old = host("e1"), store = storeNew();
  old.ask("a1"); old.ask("a2"); old.question("q1");
  storeInstallAttention(store, old.attention()); storeInstallCards(store, old.cards());
  for (const frame of old.sent) apply(store, frame);
  apply(store, old.answer("a1"));
  const late = { attention: old.attention(), cards: old.cards() };
  const now = host("e2");
  const first = now.ask("a3");
  const change = apply(store, first);
  assert.equal(change.reset, true);
  assert.deepEqual(change.lists, ["attention", "state", "cards"], "position 1 of the new life is not hidden by position 4 of the old");
  assert.equal(storeInstallAttention(store, late.attention), "stale");
  assert.equal(storeInstallCards(store, late.cards), "stale");
  settle(store, now);
  assert.deepEqual(shown(store), truth(now));
});

test("two pages on one stream, each reading at its own moment, end up showing the same", () => {
  const h = host(), a = storeNew(), b = storeNew();
  storeInstallAttention(a, h.attention()); storeInstallCards(a, h.cards());
  const frames = [h.ask("a1"), h.hand("h1"), h.answer("a1"), h.lack("t1"), h.handBack("h1"), h.ask("a2")];
  for (const frame of frames) { apply(a, frame); settle(a, h); }
  const midway = { attention: h.attention(), cards: h.cards() };
  for (const frame of frames.slice(3)) apply(b, frame);
  storeInstallAttention(b, midway.attention); storeInstallCards(b, midway.cards);
  settle(b, h);
  assert.deepEqual(shown(a), truth(h));
  assert.deepEqual(shown(b), truth(h));
});
