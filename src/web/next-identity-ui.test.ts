/**
 * What the page knows a message, a card and the conversation's scroll by (INV-2853): 04-F7 (a message by what it is,
 * not its place in the list read) and 04-F17 (the conversation's scroll measured on the conversation). The page's
 * own functions over small stand-ins. A card's calls, known by their ids (04-F19), are in surface-calls.test.ts.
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
