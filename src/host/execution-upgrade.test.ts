import assert from "node:assert/strict";
import { test } from "node:test";
import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";
import { fixture, restart } from "./testing/execution-upgrade.ts";

useTempDirCleanup();
for (const version of ["0.5.3", "0.5.4"] as const) for (const schedulerFirst of [true, false]) {
  test("legacy execution recovery " + version + " scheduler first=" + schedulerFirst, async t => {
    const root = tempDir("upgrade-execution-");
    fixture(root, version);
    const prior = process.env.AGENTBOX_HOME;
    process.env.AGENTBOX_HOME = root;
    t.after(() => { if (prior === undefined) delete process.env.AGENTBOX_HOME; else process.env.AGENTBOX_HOME = prior; });
    const first = await restart(root, schedulerFirst);
    const next = await restart(root, !schedulerFirst);
    assert.equal(first.recovery.left.turns, 2);
    assert.equal(first.recovery.messages, 1);
    assert.equal(next.recovery.messages, 0);
    for (const result of [first, next]) {
      assert.equal(result.notices.filter(subject => subject.includes("unverified")).length, 1);
      assert.equal(result.legacy, "interrupted");
      assert.equal(result.recovery.turns.resumed, 0);
      assert.equal(result.recovery.forks.continued, 0);
      assert.equal(result.jobs, 0);
      assert.equal(result.pending, 0);
      assert.equal(result.left, 0);
      assert.deepEqual(result.events, ["failed"]);
      assert.deepEqual(result.begins, [["human-request"]]);
      assert.deepEqual(result.effects, ["attempt", "write:saved"]);
      assert.equal(result.human, "Saved");
    }
  });
}
