import { test } from "node:test";
import assert from "node:assert/strict";
import { study } from "./output-study.mjs";

test("a kept shell stream and a stored view of it answer different recovery questions", () => {
  const [small,large] = study();
  assert.ok(small.arms.every(a=>a.host.every(Boolean)));
  assert.ok(large.fullCopy && large.expired);
  for (const arm of large.arms) {
    assert.ok(arm.summaryLookup && arm.located);
    assert.ok(arm.host[0]);
    assert.equal(arm.host[1],false,"middle requires the complete copy");
    assert.deepEqual(arm.storedToolView,arm.host);
    assert.equal(arm.locatedAfterExpiry,arm.host[2],"a pointer by itself cannot recover expired bytes");
  }
  const [baseline,ends] = large.arms;
  assert.equal(ends.host[2],true);
  assert.ok(ends.diagnosticReads<=baseline.diagnosticReads);
});
