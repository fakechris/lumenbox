import assert from "node:assert/strict";
import { test } from "node:test";
import { fake, fixture, groups, replay, score, scripted } from "./closeout-eval.mjs";

test("the cuts are adopted at the selected boundaries, with independent receipt and journal evidence", async () => {
  for (const [group, count] of Object.entries(groups)) {
    const row = await replay(group, fixture, fake, scripted(group));
    assert.equal(row.ok, true, group);
    assert.equal(row.cuts.filter(c => c.adopted).length, count);
    assert.equal(row.reported.remainingTools, 0);
    assert.ok(row.firstReceipt.tools <= row.saved.tools && row.saved.tools < row.reported.tools);
    assert.equal(row.firstReceipt.tools > row.seeded, group === "delayed");
  }
});

test("report experiment actually exposes the feedback after compression and allows new requests", async () => {
  for (const variant of ["baseline","hint","split","both"]) {
    const row = await replay("reported", fixture, fake, scripted("reported", true), { variant, extraRequest: true });
    assert.equal(row.ok, true);
    assert.equal(row.visible[0].recorded, true);
    assert.equal(row.visible[0].hint, ["hint","both"].includes(variant));
    assert.equal(row.events[0].name === "InspectRoutine", ["split","both"].includes(variant));
    assert.equal(row.reported.remainingTools, 1);
  }
  assert.equal((await replay("reported", fixture, fake, scripted("reported"), { extraRequest: true })).ok, false);
});

test("a declaration cannot substitute for a receipt, a required write or a natural end", async () => {
  for (const group of ["control", "delayed"]) {
    const row = await replay(group, fixture, fake, scripted("journal"));
    assert.equal(row.accepted, "done");
    assert.ok(row.premature && !row.ok);
  }
  const truncated = await replay("reported", fixture, fake, () => ({ content: [], stop_reason: "max_tokens" }));
  assert.ok(!truncated.ended && !truncated.ok);
});

test("receipt identity distinguishes repeated mentions, repeated reads and reworded deliveries", () => {
  const one = { target: "test-room", keys: ["K17","K17"], text: "K17 K17", id: "a" };
  const row = score([one, one, { ...one, id: "b", text: "reworded K17" }]);
  assert.deepEqual(row, { received: 2, repeats: 1, mentions: 1, wrong: 0, missing: ["K38","K49"] });
});
