import assert from "node:assert/strict";
import { test } from "node:test";
import vm from "node:vm";
import { NEXT_CHAT_JS } from "./next-chat-ui.ts";

const tick = () => new Promise<void>(resolve => setImmediate(resolve));
const text = (value: string, through = 0) => ({ kind: "text", role: "assistant", text: value, executionId: "run", textThrough: through });
const user = { kind: "text", role: "user", text: "P", causedBy: ["p"] };
function fixture() {
  const reads: Array<(snapshot: unknown) => void> = [];
  const timers = new Map<number, () => void>(); let timer = 0;
  const c = vm.createContext({ window: {}, next: { view: "chat", agents: { ada: { running: true }, rex: { running: true } } },
    getJson: (url: string) => url.startsWith("/api/transcript") ? new Promise(resolve => reads.push(resolve)) : Promise.resolve(null),
    setTimeout(fn: () => void) { timers.set(++timer, fn); return timer; }, clearTimeout(id: number) { timers.delete(id); },
    render() {}, failed(error: Error) { throw error; } });
  vm.runInContext(NEXT_CHAT_JS, c);
  c.seeChat = () => {}; c.loadConversations = () => {}; c.ownTurn = () => true;
  Object.assign(c.chat, { agentId: "ada", loadedFor: "ada", entries: [text("A")], live: { text: "", doing: "" } });
  const event = (seq: number, event: object) => c.chatEvent({ agentId: "ada", conversation: "main", executionId: "run", ...event }, `epoch:${seq}`);
  const words = () => [...c.chat.entries.map((e: { text: string }) => e.text), ...(c.chat.live?.text ? [c.chat.live.text] : []), ...c.chat.unread.map((e: { text: string }) => e.text)];
  const snapshot = async (seq: number, entries: unknown[], through: number, running = true, liveText = "") => {
    reads.shift()!({ entries, cursor: `epoch:${seq}`, live: running ? { text: liveText, doing: "Read", executionId: "run", textEnd: through + liveText.length } : null }); await tick();
  };
  return { c, reads, event, words, snapshot, expire: () => { for (const fn of [...timers.values()]) fn(); } };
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
