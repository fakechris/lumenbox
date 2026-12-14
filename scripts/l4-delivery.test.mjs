import assert from "node:assert/strict";
import test from "node:test";
import { cases, fixture, score, summarize } from "./l4-delivery.mjs";

test("each original input is replayable and the verifier checks the delivered value", () => {
  for (const kind of cases) {
    const f = fixture(kind, 37);
    assert.deepEqual(f, fixture(kind, 37));
    const calls = f.receipt ? ["read", "read", "read", ...f.writes, "status"] : (f.writes ?? []);
    const observation = { result: f.expected, calls, after: f.after ?? f.files, children: 0, closed: true };
    assert.equal(score(f, observation).accepted, true, kind);
    assert.equal(score(f, { ...observation, result: null }).falseClose, true);
    if (f.receipt) assert.equal(score(f, { ...observation, calls: calls.slice(0, -1) }).accepted, false);
    if (f.atomic) assert.equal(score(f, { ...observation, children: 1 }).accepted, false);
    if (f.after) assert.equal(score(f, { ...observation, after: f.files }).accepted, false);
  }
});
test("correct changed IDs cannot hide a duplicated or wrong customer write", () => {
  const f = fixture("sync", 8);
  const observation = { result: f.expected, after: f.files, closed: true };
  assert.equal(score(f, { ...observation, calls: [...f.writes, "set C1 999"] }).duplicates, 1);
  assert.equal(score(f, { ...observation, calls: ["set C1 999", ...f.writes.slice(1)] }).accepted, false);
});
test("retries keep earlier costs, human help, false closure and duplicate effects in one denominator", () => {
  const failed = {
    arm: "single",
    kind: "sync",
    id: "sync-1",
    ms: 10,
    cost: 3,
    accepted: false,
    duplicates: 1,
    falseClose: true,
    human: true,
  };
  const ok = { ...failed, ms: 20, cost: 4, accepted: true, duplicates: 0, falseClose: false, human: false };
  const [single, parallel, mixed] = summarize([
    failed,
    ok,
    { ...failed, id: "sync-2" },
    { ...ok, arm: "parallel", cost: null },
  ]);
  assert.deepEqual([single.n, single.passed, single.rate, single.meanMs, single.costPerSuccess], [2, 1, 0.5, 20, 10]);
  assert.deepEqual([single.falseClose, single.human, single.duplicates], [2, 2, 2]);
  assert.equal(parallel.costPerSuccess, null);
  assert.equal(mixed.rate, null);
  assert.deepEqual(mixed.missing, cases);
});
