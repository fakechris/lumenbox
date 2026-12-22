/** A task's mandate (INV-1457): granted once, checked against the world now, withdrawn for good. */

import { test } from "node:test";
import assert from "node:assert/strict";
import { describeStale, grantMandate, type Mandate, mandateHeld, mandateState, reauthorisedBy, revalidateMandate } from "./mandate.ts";

const now = new Date("2026-11-01T06:00:00Z");

test("a person's own request is explicit; a proposal's work is inferred", () => {
  assert.equal(grantMandate({ by: "p-chris", now }).strength, "explicit");
  assert.equal(grantMandate({ by: "p-chris", proposedBy: "a1", now }).strength, "inferred");
  assert.deepEqual(grantMandate({ by: "p-chris", rulesHash: "abc", now }), { by: "p-chris", strength: "explicit", rulesHash: "abc", grantedAt: "2026-11-01T06:00:00.000Z" });
});

test("every way a mandate stops holding is reported, together", () => {
  const mandate = grantMandate({ by: "p-chris", rulesHash: "abc", now });
  assert.deepEqual(revalidateMandate(mandate, { mayDrive: () => true, rulesHash: "abc" }), { ok: true });
  assert.deepEqual(revalidateMandate(mandate, { mayDrive: () => false, rulesHash: "def" }), { ok: false, reasons: ["requester-cannot-drive", "rules-changed"] });
  // No rule store: nothing to compare against is not a change.
  assert.deepEqual(revalidateMandate(mandate, { mayDrive: () => true }), { ok: true });
});

test("a mandate stored with the source it once named is read as any other", () => {
  // Written by an earlier build: `source` was kept and never checked by anything that ran.
  const stored = { ...grantMandate({ by: "p-chris", proposedBy: "a1", rulesHash: "abc", now }), source: "routine:daily-brief" } as Mandate;
  assert.deepEqual(revalidateMandate(stored, { mayDrive: () => true, rulesHash: "abc" }), { ok: true });
  assert.deepEqual(mandateState(stored), { state: "valid" });
});

test("how a mandate stands is one reading: withdrawn before stale, and no mandate stands as valid", () => {
  const mandate = grantMandate({ by: "p-chris", now }), stale = { at: "t", reasons: ["rules-changed" as const] }, withdrawn = { at: "t", by: "p-chris", reason: "stop" };
  assert.deepEqual([mandateState(undefined), mandateState(mandate), mandateState({ ...mandate, stale }), mandateState({ ...mandate, stale, withdrawn })],
    [{ state: "valid" }, { state: "valid" }, { state: "stale", reasons: ["rules-changed"] }, { state: "withdrawn" }]);
  // Whether a person must be asked is the other question: not once it was withdrawn, nor once the request was answered.
  assert.deepEqual([mandateHeld({ mandate: { ...mandate, stale } })?.reasons, mandateHeld({ mandate: { ...mandate, stale, withdrawn } }), mandateHeld({ mandate: { ...mandate, stale }, pursuit: { status: "complete" } as never })],
    [["rules-changed"], undefined, undefined]);
});

test("only the person whose mandate it is, still able to drive, re-authorises; a withdrawn one nobody does", () => {
  const mandate = grantMandate({ by: "p-chris", now });
  const world = { mayDrive: (id: string) => id === "p-chris" };
  assert.equal(reauthorisedBy(mandate, "p-chris", world), true);
  assert.equal(reauthorisedBy(mandate, "p-mia", world), false);
  assert.equal(reauthorisedBy(mandate, "p-chris", { mayDrive: () => false }), false);
  assert.equal(reauthorisedBy({ ...mandate, withdrawn: { at: "t", by: "p-chris", reason: "stop" } }, "p-chris", world), false);
  assert.match(describeStale(["requester-cannot-drive", "rules-changed"]), /can no longer command.*; .*rules changed/);
});
