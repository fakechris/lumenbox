import assert from "node:assert/strict";
import { test } from "node:test";
import { replayRecall } from "./recall-replay.ts";

test("replay task changes and later reads against exact delivered facts", async () => {
  const { rows, summary } = await replayRecall();
  assert.equal(rows.length, 51);
  for (const row of rows) {
    console.log("recall-trial", JSON.stringify(row));
    assert.equal(row.calls, 4);
    assert.ok(row.reads <= 6 && row.bytes <= 800);
    if (row.mode === "shadow") assert.equal(row.reads, 0);
    if (row.mode !== "mid") assert.equal(row.midHints, 0);
    if (row.task.startsWith("opening")) {
      assert.equal(row.openingHit, true);
      assert.equal(row.delivered, "unknown");
    }
    if (row.task === "duplicate") assert.ok(row.midHints <= 1);
    if (["future", "held", "revoked", "foreign", "irrelevant", "stopped", "feedback"].includes(row.task)) {
      assert.equal(row.midHints, 0);
      assert.equal(row.delivered, "unknown");
    }
  }
  const answer = (task: string, mode: string) => rows.find(row => row.task === task && row.mode === mode)?.delivered;
  assert.equal(answer("current", "shadow"), "CSV");
  assert.equal(answer("alias", "shadow"), "unknown");
  assert.equal(answer("alias", "switch"), "unknown");
  assert.equal(answer("alias", "mid"), "CSV");
  assert.equal(answer("switch", "switch"), "CSV");
  assert.equal(answer("correction", "mid"), "JSON");
  assert.equal(answer("withdrawn", "mid"), "unknown");
  console.log("recall-summary", JSON.stringify(summary));
  assert.equal(answer("overlap", "shadow"), "CSV");
  assert.equal(answer("correction", "shadow"), "CSV");
  assert.ok(rows.filter(r => r.task === "current" || r.task === "overlap").every(r => r.reads === 0));
  assert.ok(summary.every(s => s.lookupP95Ms >= 0 && s.episodeP95Ms >= s.lookupP95Ms));
  assert.equal(summary.find(s => s.mode === "mid")?.wrong, 0);
});
