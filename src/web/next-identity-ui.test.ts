/**
 * What the page knows a message, a card and the conversation's scroll by (INV-2853): 04-F7 (a message by what it is,
 * not its place in the list read), 04-F17 (the conversation's scroll measured on the conversation), 04-F19 (a card's
 * messages by the call that sent them). The page's own functions over small stand-ins.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { pageFunctions } from "./testing/first-screen-page.ts";

test("a message is known by its id or its turn, not its place: a read that reaches further back changes no message's key (04-F7)", () => {
  const page = pageFunctions(["entryKey", "jumpAnchorKey"], {});
  const said = { kind: "text", role: "user", messageId: "m7", text: "Which one?", at: "2026-12-11T10:00:00Z" };
  const answer = { kind: "text", role: "assistant", turnId: "t3", text: "The second.", at: "2026-12-11T10:00:05Z" };
  const older = { kind: "text", role: "user", messageId: "m1", text: "Hello", at: "2026-12-11T09:00:00Z" };
  const keys = (entries: unknown[]) => entries.map(entry => page.entryKey!(entry));
  const first = keys([said, answer]), longer = keys([older, said, answer]);
  assert.deepEqual(longer.slice(1), first, "the same messages, the same keys, wherever the read put them");
  assert.equal(new Set(longer).size, 3);
  // The place the person was reading is held by that key.
  assert.equal(page.jumpAnchorKey!({ dataset: { entryKey: first[1] } }), `entry:${first[1]}`);
  assert.equal(page.jumpAnchorKey!({ dataset: { entry: "1" } }), "", "a place in the list is no key");
});

test("coming back to the conversation from a page scrolled elsewhere keeps where the conversation was read (04-F17)", () => {
  const chatScroll = { mode: "reading", anchor: { anchor: "entry:m:m7", offset: 12 } };
  const globals: Record<string, unknown> = {
    document: { body: { dataset: { view: "settings" } } }, chatScroll, next: { view: "chat", scrollTop: 640, atEnd: false },
    syncChatScrollMode: () => { chatScroll.mode = "follow"; }, captureJumpPlace: () => ({ anchor: "", scrollTop: 0 }),
  };
  // Only the opening of renderView: where the conversation was read, before the view is drawn again.
  const page = pageFunctions(["renderView", "measureChatPlace"], globals);
  const view = { scrollHeight: 4000, scrollTop: 0, clientHeight: 800, replaceChildren() { throw new Error("measured"); } };
  assert.throws(() => page.renderView!(view), /measured/);
  assert.deepEqual([chatScroll.mode, chatScroll.anchor.anchor, (globals.next as { scrollTop: number }).scrollTop], ["reading", "entry:m:m7", 640], "the settings page's scroll is not the conversation's");
  // The conversation on screen is measured as before.
  (globals.document as { body: { dataset: { view: string } } }).body.dataset.view = "chat";
  assert.throws(() => page.renderView!(view), /measured/);
  assert.equal(chatScroll.mode, "follow");
});

/** The cards script's surface functions, with a processor that records what it was given. */
function surfaces() {
  const processed: string[][] = [];
  let current: string[] = [];
  const el = (_tag: string, _cls = "", text = "") => ({ textContent: text, kids: [] as unknown[], appendChild(kid: unknown) { this.kids.push(kid); }, replaceChildren() {} });
  const globals: Record<string, unknown> = {
    chat: { agentId: "ada", conversation: "main" }, cards: { surfaces: {}, vendor: "ready", waiting: [] }, el, t: (key: string) => key,
    document: { createElement: () => ({}) },
    window: { A2UI: { catalog: {}, validation: {}, MessageProcessor: function () { current = []; processed.push(current); return { processMessages(list: { id: string }[]) {
      current.push(list[0]!.id);
      if (list[0]!.id.startsWith("bad")) throw new Error(`Validation failed for ${list[0]!.id}`); // what the page's strict processor does
    }, onSurfaceDeleted() {}, getSurface: () => ({}) }; } } },
    console: { warn() {} },
  };
  globals.vendorReady = (run: () => void) => run();
  globals.cardComments = () => ({}); globals.setTimeout = () => 0; // comments on a card: next-comments-ui.test.ts
  const page = pageFunctions(["surfaceItem", "surfaceSync", "feedSurface", "mountSurface"], globals);
  const m = (id: string) => ({ id });
  /** What the card has processed since it was last built, and how many times it was built. */
  const shown = () => ({ now: processed.at(-1) ?? [], built: processed.length });
  return { page, m, shown, globals };
}

test("a card drawn twice under one id shows its second draw after a reload, whatever the lengths (04-F19)", () => {
  // Two calls on one id, [a] then [b]: live, the card shows a then b.
  let s = surfaces();
  s.page.feedSurface!("plan", "Plan", [s.m("a")], false, "main", "call-1");
  s.page.feedSurface!("plan", "Plan", [s.m("b")], false, "main", "call-2");
  assert.deepEqual(s.shown().now, ["a", "b"]);
  // After a reload the record gives each call's whole draw: the second, no longer than the first, is what the card shows.
  s = surfaces();
  s.page.feedSurface!("plan", "Plan", [s.m("a")], true, "main", "call-1");
  s.page.feedSurface!("plan", "Plan", [s.m("b")], true, "main", "call-2");
  assert.deepEqual(s.shown().now, ["b"], "it showed its first state");
  // [a] then [b, c]: none of the second draw is skipped.
  s = surfaces();
  s.page.feedSurface!("plan", "Plan", [s.m("a")], true, "main", "call-1");
  s.page.feedSurface!("plan", "Plan", [s.m("b"), s.m("c")], true, "main", "call-2");
  assert.deepEqual(s.shown().now, ["b", "c"], "b was skipped");
});

test("each call is taken once from either source: a live part delivered twice, and a record read after the live parts, change nothing (04-F19)", () => {
  const s = surfaces();
  s.page.feedSurface!("plan", "Plan", [s.m("a")], true, "main", "call-1");           // the record, on load
  s.page.feedSurface!("plan", "Plan", [s.m("b+")], false, "main", "call-2");         // a call made since, live
  s.page.feedSurface!("plan", "Plan", [s.m("b+")], false, "main", "call-2");         // the same event again
  assert.deepEqual(s.shown(), { now: ["a", "b+"], built: 1 });
  // The thread is drawn again from the same record: nothing is processed again.
  s.page.feedSurface!("plan", "Plan", [s.m("a")], true, "main", "call-1");
  assert.deepEqual(s.shown(), { now: ["a", "b+"], built: 1 }, "the card is made once and kept");
  // The record is read again and now has the second call's whole draw: the card is that draw.
  s.page.feedSurface!("plan", "Plan", [s.m("a")], true, "main", "call-1");
  s.page.feedSurface!("plan", "Plan", [s.m("a"), s.m("b")], true, "main", "call-2");
  assert.deepEqual(s.shown().now, ["a", "b"]);
  s.page.feedSurface!("plan", "Plan", [s.m("c+")], false, "main", "call-3");
  assert.deepEqual(s.shown().now, ["a", "b", "c+"], "a later call adds its part to it");
});

test("a record that does not draw does not replace the card the person is looking at (INV-3357)", () => {
  const s = surfaces();
  s.page.feedSurface!("plan", "Plan", [s.m("a")], false, "main", "call-1");            // live: drawn
  const item = s.page.surfaceItem!("plan", "Plan", "main") as { surface: unknown; messages: { id: string }[]; done: { textContent: string } };
  const drawn = item.surface;
  assert.ok(drawn);
  s.page.feedSurface!("plan", "Plan", [s.m("bad-record")], true, "main", "call-1");     // the record of the same call, which the page refuses
  assert.equal(item.surface, drawn, "the card drawn live stays");
  assert.equal(item.messages.map(message => message.id).join(","), "a");
  assert.equal(item.done.textContent, "", "no error put in its place");
  const built = s.shown().built;
  s.page.feedSurface!("plan", "Plan", [s.m("bad-record")], true, "main", "call-1");     // read again: not tried again
  assert.equal(s.shown().built, built);
  s.page.feedSurface!("plan", "Plan", [s.m("b")], true, "main", "call-2");              // a later call that draws replaces it as before
  assert.deepEqual(s.shown().now, ["b"]);
  assert.notEqual(item.surface, drawn);
});
