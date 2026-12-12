/**
 * The audit view's cursor across a change of sequence space (INV-2952): the code both pages ship.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { AUDIT_CURSOR_JS } from "./audit-cursor-ui.ts";
import { APP_PAGE } from "./page-locale.ts";
import { NEXT_HTML } from "./next-page-ui.ts";

interface Cursor { next: number; epoch: string }
const { auditQuery, auditAdvance } = new Function(`${AUDIT_CURSOR_JS}; return { auditQuery, auditAdvance };`)() as {
  auditQuery: (cursor: Cursor, limit: number) => string;
  auditAdvance: (cursor: Cursor, answer: Record<string, unknown>) => boolean;
};

test("a view reads the tail, then what follows its cursor in the epoch the cursor came from", () => {
  const cursor = { next: 0, epoch: "" };
  assert.equal(auditQuery(cursor, 500), "tail=1&limit=200");
  assert.equal(auditAdvance(cursor, { events: [], next_seq: 48_211, epoch: "e1" }), false);
  assert.equal(auditQuery(cursor, 500), "since=48211&limit=500&epoch=e1");
  auditAdvance(cursor, { events: [], next_seq: 48_211, epoch: "e1" });
  assert.deepEqual(cursor, { next: 48_211, epoch: "e1" }, "an empty answer leaves the cursor where it was");
});

test("an answer marked reset replaces the view and moves the cursor back into the new space", () => {
  const cursor = { next: 48_211, epoch: "e1" };
  assert.equal(auditAdvance(cursor, { events: [{ seq: 1 }, { seq: 2 }], next_seq: 2, epoch: "e2", reset: true }), true);
  assert.deepEqual(cursor, { next: 2, epoch: "e2" });
  assert.equal(auditQuery(cursor, 200), "since=2&limit=200&epoch=e2", "the next read goes on in the new space");
});

test("a box that names no epoch is read as before", () => {
  const cursor = { next: 0, epoch: "" };
  auditAdvance(cursor, { events: [], next_seq: 7 });
  assert.equal(auditQuery(cursor, 500), "since=7&limit=500");
});

test("both pages that show the audit record ship the cursor and use it", () => {
  for (const [name, page] of [["classic", APP_PAGE("en")], ["rebuilt", NEXT_HTML]] as const) {
    assert.ok(page.includes("function auditAdvance(cursor, answer)"), `${name} page ships the cursor`);
    assert.match(page, /auditQuery\(/, `${name} page asks with it`);
    assert.match(page, /auditAdvance\((activity|auditCursor), /, `${name} page moves its cursor with each answer`);
  }
});
