/** A task's mandate (INV-1457): granted once, checked against the world now, withdrawn for good. */

import { test } from "node:test";
import assert from "node:assert/strict";
import { applyRevalidation, describeStale, grantMandate, type Mandate, mandateHeld, mandateState, revalidateMandate } from "./mandate.ts";
import type { Task } from "./tasks.ts";

const now = new Date("2026-11-01T06:00:00Z");

test("a person's own request is explicit; a proposal's work is inferred", () => {
  assert.equal(grantMandate({ by: "p-chris", now }).strength, "explicit");
  assert.equal(grantMandate({ by: "p-chris", proposedBy: "a1", now }).strength, "inferred");
  assert.deepEqual(grantMandate({ by: "p-chris", now }), { by: "p-chris", strength: "explicit", grantedAt: "2026-11-01T06:00:00.000Z" });
});

test("a mandate stops holding when its person can no longer command work, and for nothing else the host watches", () => {
  const mandate = grantMandate({ by: "p-chris", now });
  assert.deepEqual(revalidateMandate(mandate, { mayDrive: () => true }), { ok: true });
  assert.deepEqual(revalidateMandate(mandate, { mayDrive: () => false }), { ok: false, reasons: ["requester-cannot-drive"] });
});

test("the operator's rules changing is no reason: a record that kept the rule set, or went stale for that alone, reads as valid (INV-3431)", () => {
  // Written by an earlier build. The gate applies today's rules to each action; the work itself was never what a rule named.
  const kept = { ...grantMandate({ by: "p-chris", now }), rulesHash: "abc" } as Mandate;
  const lapsed = { ...kept, stale: { at: "t", reasons: ["rules-changed"] } } as unknown as Mandate;
  const both = { ...kept, stale: { at: "t", reasons: ["requester-cannot-drive", "rules-changed"] } } as unknown as Mandate;
  assert.deepEqual([mandateState(kept), mandateState(lapsed), mandateHeld({ mandate: lapsed })], [{ state: "valid" }, { state: "valid" }, undefined], "nothing stands in the way and nobody is asked");
  assert.deepEqual([mandateState(both), mandateHeld({ mandate: both })?.reasons], [{ state: "stale", reasons: ["requester-cannot-drive"] }, ["requester-cannot-drive"]], "the reason there still is stays");
  // The next check clears the old mark without anybody's word, whoever's wake it is; a requester who cannot drive still holds it.
  const task = { id: "t1", requester: "p-chris", createdAt: now.toISOString(), history: [], mandate: lapsed } as unknown as Task;
  const cleared = applyRevalidation(task, "p-mia", { mayDrive: () => true }, now);
  assert.deepEqual([cleared.result, cleared.task?.mandate?.stale], [{ status: "ok" }, undefined]);
  assert.deepEqual(applyRevalidation(task, "p-chris", { mayDrive: () => false }, now).result, { status: "stale", reasons: ["requester-cannot-drive"] });
});

test("a mandate stored with the source it once named is read as any other", () => {
  // Written by an earlier build: `source` was kept and never checked by anything that ran.
  const stored = { ...grantMandate({ by: "p-chris", proposedBy: "a1", now }), source: "routine:daily-brief" } as Mandate;
  assert.deepEqual(revalidateMandate(stored, { mayDrive: () => true }), { ok: true });
  assert.deepEqual(mandateState(stored), { state: "valid" });
});

test("how a mandate stands is one reading: withdrawn before stale, and no mandate stands as valid", () => {
  const mandate = grantMandate({ by: "p-chris", now }), stale = { at: "t", reasons: ["requester-cannot-drive" as const] }, withdrawn = { at: "t", by: "p-chris", reason: "stop" };
  assert.deepEqual([mandateState(undefined), mandateState(mandate), mandateState({ ...mandate, stale }), mandateState({ ...mandate, stale, withdrawn })],
    [{ state: "valid" }, { state: "valid" }, { state: "stale", reasons: ["requester-cannot-drive"] }, { state: "withdrawn" }]);
  // Whether a person must be asked is the other question: not once it was withdrawn, nor once the request was answered.
  assert.deepEqual([mandateHeld({ mandate: { ...mandate, stale } })?.reasons, mandateHeld({ mandate: { ...mandate, stale, withdrawn } }), mandateHeld({ mandate: { ...mandate, stale }, pursuit: { status: "complete" } as never })],
    [["requester-cannot-drive"], undefined, undefined]);
});

test("a stale mandate says why in words", () => {
  assert.match(describeStale(["requester-cannot-drive"]), /can no longer command/);
});
