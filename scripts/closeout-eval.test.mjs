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

test("input volume counts cache reads, writes and summaries, but compares equally sized decision halves", async () => {
  const { closeoutMetrics } = await import("./closeout-metrics.mjs");
  const rows = [10,20,1500,999,40,60].map(ms => ({
    ms, summary: ms === 1500, input: ms === 1500 ? 100 : 10, cache: 5, write: 2,
  }));
  const m = closeoutMetrics(rows);
  assert.equal(m.totalInputTokens, 192);
  assert.equal(m.peakInputTokens, 107);
  assert.equal(m.firstHalf.medianMs, 15);
  assert.deepEqual(m.secondHalf, { requests: 2, samples: 2, medianMs: 50, maxMs: 60 });
  assert.equal(m.summaries.medianMs, 1500);
  assert.equal(closeoutMetrics(rows.slice(0, 1)).secondHalf.medianMs, null);
  assert.equal(closeoutMetrics([]).totalInputTokens, null);
  for (const patch of [{ cache: null }, { write: -1 }, { metering: "cache_unknown" }, { input: undefined }]) {
    const partial = closeoutMetrics([...rows, { ...rows[0], ...patch }]);
    assert.equal(partial.totalInputTokens, null);
    assert.equal(partial.peakInputTokens, null);
    assert.equal(partial.metered, 6);
  }
});

test("model errors remain errors and leave a timing sample without request or error content", async () => {
  const { closeoutMetrics, measureRequest } = await import("./closeout-metrics.mjs");
  const rows = [];
  const success = { usage: { input_tokens: 3, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } };
  assert.equal(await measureRequest(async () => success, {}, false, rows), success);
  await assert.rejects(measureRequest(async () => { throw Error("private"); }, { body: "sensitive" }, false, rows), /private/);
  assert.doesNotMatch(JSON.stringify(rows), /private|sensitive/);
  assert.ok(rows[1].ms >= 0);
  const m = closeoutMetrics(rows);
  assert.equal(m.failed, 1);
  assert.equal(m.totalInputTokens, null);
  assert.equal(m.firstHalf.samples, 1);
  assert.equal(m.secondHalf.samples, 0);
});
