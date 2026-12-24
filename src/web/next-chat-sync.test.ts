import assert from "node:assert/strict";
import { test } from "node:test";
import vm from "node:vm";
import { NEXT_CHAT_JS } from "./next-chat-ui.ts";
import { NEXT_DOCK_JS } from "./next-dock-ui.ts";
import { NEXT_RESULT_JS } from "./next-result-ui.ts";

const tick = () => new Promise<void>(resolve => setImmediate(resolve));
const text = (value: string, through = 0) => ({ kind: "text", role: "assistant", text: value, executionId: "run", textThrough: through });
const user = { kind: "text", role: "user", text: "P", causedBy: ["p"] };
function fixture() {
  const reads: Array<{ url: string; resolve: (snapshot: unknown) => void; reject: (error: Error) => void }> = [];
  const errors: Error[] = [];
  const timers = new Map<number, { fn: () => void; delay: number }>(); let timer = 0;
  const c = vm.createContext({ window: {}, next: { view: "chat", agents: { ada: { running: true }, rex: { running: true } } },
    getJson: (url: string) => url.startsWith("/api/transcript") ? new Promise((resolve, reject) => reads.push({ url, resolve, reject })) : Promise.resolve(null),
    setTimeout(fn: () => void, delay: number) { timers.set(++timer, { fn, delay }); return timer; }, clearTimeout(id: number) { timers.delete(id); },
    render() {}, failed(error: Error) { errors.push(error); } });
  vm.runInContext(NEXT_CHAT_JS, c);
  c.seeChat = () => {}; c.loadConversations = () => {}; c.ownTurn = () => true;
  Object.assign(c.chat, { agentId: "ada", loadedFor: "ada", entries: [text("A")], live: { text: "", doing: "" } });
  const event = (seq: number, event: object) => c.chatEvent({ agentId: "ada", conversation: "main", executionId: "run", ...event }, `epoch:${seq}`);
  const words = () => [...c.chat.entries.map((e: { text: string }) => e.text), ...(c.chat.live?.text ? [c.chat.live.text] : []), ...c.chat.unread.map((e: { text: string }) => e.text)];
  const snapshot = async (seq: number, entries: unknown[], through: number, running = true, liveText = "") => {
    reads.shift()!.resolve({ entries, cursor: `epoch:${seq}`, live: running ? { text: liveText, doing: "Read", executionId: "run", textEnd: through + liveText.length } : null }); await tick();
  };
  const fireTimer = async () => {
    const next = [...timers.entries()].sort((a, b) => a[1].delay - b[1].delay)[0];
    assert.ok(next, "a pending sent/unread message schedules a transcript refresh");
    timers.delete(next[0]); next[1].fn(); await tick();
  };
  const rejectRead = async () => { reads.shift()!.reject(new Error("transcript temporarily unavailable")); await tick(); };
  return { c, reads, errors, timers, event, words, snapshot, fireTimer, rejectRead, expire: () => { for (const { fn } of [...timers.values()]) fn(); } };
}

test("a snapshot taken before live commits cannot erase them; it replays only uncovered events", async () => {
  const f = fixture(); f.c.loadThread();
  f.event(2, { type: "text", delta: "B", textStart: 0, textEnd: 1 });
  f.event(3, { type: "tool_start", tool: "Read" });
  await f.snapshot(1, [text("A"), { ...user, unread: true }], 0);
  assert.deepEqual(f.words(), ["A", "B", "P"]);
});

test("a snapshot ahead of delayed SSE never duplicates earlier text below the user's message", async () => {
  const f = fixture();
  f.event(1, { type: "text", delta: "B", textStart: 0, textEnd: 1 });
  f.c.loadThread(); await f.snapshot(4, [text("A"), text("B", 1), user], 1);
  f.event(2, { type: "tool_start", tool: "Read" });
  f.event(3, { type: "steered" });
  assert.deepEqual(f.words(), ["A", "B", "P"]);
  assert.equal(f.reads.length, 0, "covered lifecycle events do not trigger redundant reads");
});

test("a snapshot preserves uncommitted stream prefix and trims overlap by execution offsets", async () => {
  const f = fixture();
  f.event(1, { type: "text", delta: "BC", textStart: 0, textEnd: 2 });
  f.c.loadThread();
  f.event(2, { type: "text", delta: "D", textStart: 2, textEnd: 3 });
  await f.snapshot(2, [text("A"), text("B", 1)], 1, true, "CD");
  assert.deepEqual(f.words(), ["A", "B", "CD"]);
  f.event(2, { type: "text", delta: "D", textStart: 2, textEnd: 3 });
  assert.deepEqual(f.words(), ["A", "B", "CD"], "replayed transport frames are ignored");
});

test("global reset invalidates an in-flight read and recovers without agentId", async () => {
  const f = fixture(); f.c.loadThread();
  f.c.chatEvent({ type: "reset" }, "new:0");
  assert.equal(f.reads.length, 2);
  await f.snapshot(1, [text("obsolete")], 0);
  assert.deepEqual(f.c.chat.entries.map((e: { text: string }) => e.text), ["A"]);
  await f.snapshot(8, [text("recovered")], 0, false);
  assert.deepEqual(f.words(), ["recovered"]); assert.equal(f.c.chat.live, null);
});

test("switching conversations rejects the old response even on the same agent", async () => {
  const f = fixture(); f.c.loadThread();
  f.c.chat.conversation = "another"; f.c.loadThread();
  await f.snapshot(1, [text("wrong conversation")], 0);
  await f.snapshot(2, [text("right conversation")], 0);
  assert.deepEqual(f.words(), ["right conversation"]);
});

test("an overlapping history read retries after the active snapshot and preserves buffered text", async () => {
  const f = fixture(); f.c.loadThread();
  f.c.loadThread(); // Earlier history was requested while this window was still loading.
  f.event(3, { type: "text", delta: "B", textStart: 0, textEnd: 1 });
  await f.snapshot(1, [text("A"), user], 0);
  assert.equal(f.reads.length, 1, "the overlapping request starts another read without a steering event");
  await f.snapshot(3, [text("A"), user], 0, true, "B");
  assert.deepEqual(f.words(), ["A", "P", "B"]);
});


test("a snapshot supersedes discarded drafts and previous executions, including delayed old text", async () => {
  const f = fixture(); f.event(1, { type: "text", delta: "discarded", textStart: 0, textEnd: 9 });
  f.c.loadThread(); f.event(2, { type: "retrying", discardPartial: true });
  await f.snapshot(2, [text("A")], 0);
  assert.deepEqual(f.words(), ["A"]);
  f.event(3, { type: "text", delta: "new", textStart: 9, textEnd: 12 });
  f.c.loadThread(); f.event(4, { type: "step_interrupted" });
  await f.snapshot(4, [text("A")], 0);
  assert.deepEqual(f.words(), ["A"]);
});


test("a stalled history read releases buffered events and its late response cannot overwrite them", async () => {
  const f = fixture(); f.c.loadThread();
  f.event(2, { type: "text", delta: "B", textStart: 0, textEnd: 1 });
  f.expire();
  assert.deepEqual(f.words(), ["A", "B"]);
  f.event(3, { type: "text", delta: "C", textStart: 1, textEnd: 2 });
  await f.snapshot(1, [text("obsolete")], 0);
  assert.deepEqual(f.words(), ["A", "BC"], "late HTTP completion is no longer authoritative");
  f.c.loadThread(); await f.snapshot(3, [text("A"), text("BC", 2)], 2, false);
  assert.deepEqual(f.words(), ["A", "BC"]);
});

test("a missed completion and failed transcript read converge without losing queued or compacted history", async () => {
  const f = fixture(); f.c.chat.tail = 40;
  f.event(1, { type: "prompt", messageId: "p", text: "P", at: "2026-12-03T01:30:48.866Z" });
  await f.snapshot(1, [text("Compacted history"), { ...user, unread: true }], 0, true);
  assert.equal(f.c.chat.unread[0]!.unread, true, "the server's pending queue remains visible");
  assert.equal(f.c.chat.sent[0]!.messageId, "p", "the accepted message is retained once while queued");

  await f.fireTimer();
  assert.match(f.reads[0]!.url, /tail=40/, "refreshes preserve the currently requested history window");
  await f.rejectRead();
  assert.equal(f.errors.length, 1, "the synthetic transcript read failed once");
  assert.equal(f.c.chat.unread[0]!.unread, true, "a failed refresh does not discard a legitimate pending message");
  await f.fireTimer();
  await f.snapshot(7, [text("Compacted history"), user, text("Answer")], 1, false);

  assert.deepEqual(f.words(), ["Compacted history", "P", "Answer"]);
  assert.equal(f.c.chat.live, null, "the authoritative snapshot recovers a missed turn_finished event");
  assert.equal(f.c.chat.sent.length, 0, "the message is reconciled from its transcript cause, not resubmitted");
  assert.equal(f.c.chat.unread.length, 0);
  assert.equal(f.c.chat.tail, 40);
  assert.equal(f.reads.length, 0);
  assert.equal(f.timers.size, 0);
});

// INV-2767: the turn's end took the words off the page before the record holding them was read again, so the redraw the page's
// own refresh makes 400 ms on (or any other) drew neither, and the answer vanished until the read came back.
test("the agent's last words stay from the turn's end until the record holding them is read, and are then said once", async () => {
  const f = fixture(); f.c.chat.entries = [text("A"), user];
  f.event(1, { type: "text", delta: "Done.", textStart: 0, textEnd: 5 });
  f.event(2, { type: "turn_finished" });
  assert.equal(f.reads.length, 1, "the turn's end reads the record again");
  assert.deepEqual(f.words(), ["A", "P", "Done."], "a draw while that read is out still shows the answer");
  await f.snapshot(2, [text("A"), user, text("Done.", 5)], 5, false);
  assert.deepEqual(f.words(), ["A", "P", "Done."], "the record's copy takes its place: said once");
  f.event(3, { type: "turn_started" }); f.event(4, { type: "text", delta: "Partly", textStart: 0, textEnd: 6 });
  f.event(5, { type: "turn_failed" }); await f.rejectRead();
  assert.deepEqual(f.words(), ["A", "P", "Done.", "Partly"], "a read that fails leaves what was said where it was");
});

test("what the open conversation was sent while another view was shown is read on the way back: the answer is there and the working bar is gone (INV-2841)", async () => {
  const f = fixture();
  f.c.next.view = "work";
  f.event(1, { type: "text", delta: "B", textStart: 0, textEnd: 1 });
  f.event(2, { type: "turn_finished" });
  assert.equal(f.reads.length, 0, "nothing is read for a view that is not shown");
  f.c.enterChat();
  assert.equal(f.c.next.view, "chat");
  assert.equal(f.reads.length, 1, "coming back reads the thread once");
  await f.snapshot(2, [text("A"), text("B", 1)], 1, false);
  assert.deepEqual(f.words(), ["A", "B"]); assert.equal(f.c.chat.live, null, "the turn ended while away: no working bar, no Stop");
  f.c.next.view = "work"; f.c.enterChat();
  assert.equal(f.reads.length, 0, "and that one read settled it");
});

test("coming back to a conversation nothing happened in asks the server nothing (INV-2841)", () => {
  const f = fixture();
  f.c.next.view = "work";
  f.c.chatEvent({ agentId: "rex", conversation: "main", type: "turn_finished" }, "epoch:1"); // another agent's
  f.c.enterChat();
  assert.equal(f.c.next.view, "chat"); assert.equal(f.reads.length, 0);
});

test("a reset while another view is shown, with the first read still out, does not leave the conversation blank on the way back (INV-2841)", async () => {
  const f = fixture(); f.c.chat.loadedFor = ""; f.c.chat.entries = [];
  f.c.loadThread();
  f.c.next.view = "work";
  f.c.chatEvent({ type: "reset" }, "new:0");
  await f.snapshot(1, [text("obsolete")], 0); // the read the reset superseded answers and is not installed
  assert.equal(f.c.chat.loadedFor, "");
  f.c.enterChat();
  assert.equal(f.reads.length, 1, "the thread is read again");
  await f.snapshot(3, [text("recovered")], 0, false);
  assert.deepEqual([f.c.chat.loadedFor, f.c.chat.loading, f.words()], ["ada", "", ["recovered"]]);
});

test("a read that answers after the person left replays nothing into the hidden view, and the thread is read on the way back (INV-2841)", async () => {
  const f = fixture(); f.c.loadThread();
  f.event(2, { type: "turn_finished" }); // buffered behind the read
  f.c.next.view = "work";
  await f.snapshot(1, [text("A")], 0);
  assert.equal(f.reads.length, 0);
  f.c.enterChat();
  assert.equal(f.reads.length, 1);
  await f.snapshot(2, [text("A"), text("B", 1)], 1, false);
  assert.deepEqual(f.words(), ["A", "B"]); assert.equal(f.c.chat.live, null);
});

test("reading further back keeps the conversation shown and owes no jump to the end, also when the read fails (INV-3544)", async () => {
  const f = fixture(); vm.runInContext(NEXT_RESULT_JS, f.c);
  let press = () => {}; const button = { disabled: false, addEventListener(_: string, run: () => void) { press = run; } };
  Object.assign(f.c, { el: () => button, t: (key: string) => key });
  f.c.earlierRow({ skipped: 3 }, "main"); press();
  assert.match(f.reads[0]!.url, /tail=1600/);
  assert.deepEqual([f.c.chat.loadedFor, f.words(), button.disabled], ["ada", ["A"], true], "what is shown stays while it is read");
  await f.rejectRead();
  assert.deepEqual([f.c.chat.loadedFor, f.c.chat.jump, f.words()], ["ada", false, ["A"]]);
  press(); await f.snapshot(1, [text("Older"), text("A")], 0);
  assert.deepEqual([f.c.chat.jump, f.words()], [false, ["Older", "A"]]);
});

test("reading further back in a topic is staying there too: the answer to a message still being sent asks for no jump to the end (INV-3544)", () => {
  const f = fixture(); vm.runInContext(NEXT_RESULT_JS + NEXT_DOCK_JS, f.c);
  let press = () => {}; const asked: unknown[] = [];
  Object.assign(f.c, { el: () => ({ addEventListener(_: string, run: () => void) { press = run; } }), t: (key: string) => key, openTopic: (...args: unknown[]) => { asked.push(args); } });
  f.c.chat.jump = true; f.c.earlierRow({ skipped: 3 }, "topic-1"); press();
  assert.deepEqual([f.c.chat.jump, f.c.chatScroll.left, asked.length, f.reads.length], [false, true, 1, 0]);
});
