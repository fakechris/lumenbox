import { test } from "node:test";
import assert from "node:assert/strict";
import { handBackPending } from "./handover-requests.ts";

test("INV-2590: a late hand-back for an old generation cannot complete the same agent's new handover", () => {
  const previous = { id: "handover-old", conversation: "old-turn" };
  const current = { id: "handover-new", conversation: "new-turn" };
  const pending = new Map<string, typeof previous>([["ada", previous]]);
  const delivered: string[] = [];
  pending.set("ada", current);

  assert.equal(handBackPending(pending, "ada", previous.id, handover => delivered.push(handover.id)), "changed");
  assert.equal(pending.get("ada"), current, "the new handover stays pending");
  assert.equal(delivered.length, 0, "the stale response does not wake the agent");
  assert.equal(handBackPending(pending, "ada", current.id, handover => delivered.push(handover.id)), "returned");
  assert.deepEqual(delivered, [current.id], "only the current generation is delivered once");
  assert.equal(handBackPending(pending, "ada", current.id, handover => delivered.push(handover.id)), "missing", "a duplicate is inert");
  assert.deepEqual(delivered, [current.id]);
});
