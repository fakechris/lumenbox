/**
 * Tests for exclusive display access.
 *
 * The failure this prevents is silent — two agents' keystrokes interleaving into
 * one window, and each seeing the other's screen — so the invariant is worth
 * pinning down rather than trusting to review. And the failure the 2026-09-01 fix
 * removed was loud in the wrong place: a single global slot refused Ada her own
 * screen because Bob held his, so the exclusivity is per display, never across.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { DisplayLease } from "./display-lease.ts";

test("the first claimant gets a display and its second claimant is refused", () => {
  const lease = new DisplayLease();

  assert.equal(lease.acquire(1, "ada"), true);
  assert.equal(lease.acquire(1, "bob"), false, "a second agent must not get the same screen");
  assert.equal(lease.heldBy(1), "ada");
});

test("agents on their own displays never contend — the 周报-day failure", () => {
  const lease = new DisplayLease();

  // Bob mid-task on his desktop must not cost Ada the browser on hers.
  assert.equal(lease.acquire(2, "bob"), true);
  assert.equal(lease.acquire(1, "ada"), true, "her own screen, no colleague can refuse it");
  assert.equal(lease.heldBy(1), "ada");
  assert.equal(lease.heldBy(2), "bob");
});

test("the holder can re-acquire, so a turn may use the computer repeatedly", () => {
  const lease = new DisplayLease();

  assert.equal(lease.acquire(1, "ada"), true);
  assert.equal(lease.acquire(1, "ada"), true);
  assert.equal(lease.heldBy(1), "ada");
});

test("releaseAll hands the display to the next claimant, and only the holder's own", () => {
  const lease = new DisplayLease();

  lease.acquire(1, "ada");
  assert.equal(lease.acquire(1, "bob"), false);

  // Bob was refused, so his turn's cleanup must not free Ada's lease.
  lease.releaseAll("bob");
  assert.equal(lease.heldBy(1), "ada", "ada still holds it");

  lease.releaseAll("ada");
  assert.equal(lease.heldBy(1), undefined);
  assert.equal(lease.acquire(1, "bob"), true, "bob can take it once ada is done");
});

test("releasing when nothing is held is harmless", () => {
  const lease = new DisplayLease();
  lease.releaseAll("nobody");
  assert.equal(lease.heldBy(1), undefined);
  assert.equal(lease.acquire(1, "ada"), true);
});

test("hold duration is reported for diagnostics and reset on release", async () => {
  const lease = new DisplayLease();
  assert.equal(lease.heldForMs(1), 0, "nothing held yet");

  lease.acquire(1, "ada");
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.ok(lease.heldForMs(1) >= 15, "elapsed time is tracked while held");

  lease.releaseAll("ada");
  assert.equal(lease.heldForMs(1), 0, "reset once free");
});

test("one of an agent's conversations has its desktop at a time: a turn's seat ends with the turn, a run's reservation with the run (INV-2684)", () => {
  const lease = new DisplayLease();
  assert.equal(lease.enter("ada", "main"), undefined, "the first conversation to use the desktop has it");
  assert.equal(lease.enter("ada", "main"), undefined, "and keeps it call after call");
  assert.equal(lease.enter("ada", "routine/portal"), "main", "another of her conversations is told which one has it");
  assert.equal(lease.reserve("ada", "routine/portal"), "main", "and a run cannot reserve it either");
  assert.equal(lease.enter("bob", "routine/portal"), undefined, "a colleague's desktop is his own");

  lease.acquire(1, "ada");
  lease.releaseAll("ada", "routine/portal");
  assert.deepEqual([lease.seatOf("ada"), lease.heldBy(1)], ["main", "ada"], "a turn ending in a conversation that does not have the desktop releases nothing of the one that does");
  lease.releaseAll("ada", "main");
  assert.deepEqual([lease.seatOf("ada"), lease.heldBy(1)], [undefined, undefined], "the turn that had it gives it back when it ends");

  assert.equal(lease.reserve("ada", "routine/portal"), undefined);
  lease.releaseAll("ada", "routine/portal");
  assert.equal(lease.seatOf("ada"), "routine/portal", "a run's reservation outlives the turns in it");
  assert.equal(lease.enter("ada", "main"), "routine/portal", "so the main conversation is refused between them too");
  lease.vacate("ada", "main");
  assert.equal(lease.seatOf("ada"), "routine/portal", "only the conversation that has it can give it up");
  lease.vacate("ada", "routine/portal");
  assert.equal(lease.enter("ada", "main"), undefined, "and once the run is over the desktop is free again");
});
