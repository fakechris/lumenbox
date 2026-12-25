import assert from "node:assert/strict";
import { test } from "node:test";
import { aggregateShards, attemptOf, latestAttempts, parseShard } from "./test-shards.mjs";

const files = ["scripts/a.test.mjs", "src/b.test.ts", "src/c.test.ts", "src/d.sweep.ts"];
const shard = (index, ran, tests = ran.length * 3) => ({
  shard: { index, total: 3 },
  files: ran,
  tests,
  pass: tests,
  fail: 0,
});
const partition = () => [shard(1, [files[0], files[3]]), shard(2, [files[1]]), shard(3, [files[2]])];

test("three shards that ran every tracked file once pass, and their counts add up", () => {
  const result = aggregateShards(files, partition(), { floor: 12 });
  assert.equal(result.ok, true, result.problems.join("; "));
  assert.equal(result.tests, 12);
  assert.equal(result.pass, 12);
});

test("fewer tests than the floor fail even when every file ran", () => {
  const result = aggregateShards(files, partition(), { floor: 13 });
  assert.equal(result.ok, false);
  assert.match(result.problems.join("\n"), /12 test\(s\) ran across the shards; the floor is 13/);
});

test("a tracked file no shard ran fails, however many tests the others ran", () => {
  const shards = [shard(1, [files[0], files[3]], 9999), shard(2, [files[1]]), shard(3, [])];
  const result = aggregateShards(files, shards);
  assert.equal(result.ok, false);
  assert.deepEqual(result.missing, [files[2]]);
});

test("a file two shards ran fails: the split is not a partition", () => {
  const shards = [shard(1, [files[0], files[3]]), shard(2, [files[1], files[2]]), shard(3, [files[2]])];
  const result = aggregateShards(files, shards);
  assert.equal(result.ok, false);
  assert.deepEqual(result.duplicated, [files[2]]);
  assert.match(result.problems.join("\n"), /src\/c\.test\.ts \(2, 3\)/);
});

test("a shard that did not report, or reported twice, fails", () => {
  const [one, two] = partition();
  assert.match(aggregateShards(files, [one, two]).problems.join("\n"), /shard 3\/3 did not report/);
  assert.match(aggregateShards(files, [...partition(), two]).problems.join("\n"), /shard 2\/3 reported 2 times/);
});

test("a failed test in any shard fails the whole run", () => {
  const shards = partition();
  shards[1].fail = 1;
  assert.match(aggregateShards(files, shards).problems.join("\n"), /1 test\(s\) failed/);
});

test("a shard run again is judged by its latest attempt, whichever way that went; one that never reported still fails (INV-3595)", () => {
  const failed = (attempt) => { const shards = partition().map(s => ({ ...s, attempt })); shards[2].fail = 1; return shards[2]; };
  const first = partition().map(s => ({ ...s, attempt: 1 }));
  // Attempt 1: shard 3 failed. Only it was run again, and passed: the run holds both of its summaries.
  const rerun = latestAttempts([first[0], first[1], failed(1), { ...first[2], attempt: 2 }]);
  assert.deepEqual(rerun.map(s => [s.shard.index, s.attempt]), [[1, 1], [2, 1], [3, 2]]);
  assert.equal(aggregateShards(files, rerun).ok, true);
  // The other way round: it passed, was run again and failed. The latest is the one that counts.
  assert.match(aggregateShards(files, latestAttempts([...first, failed(2)])).problems.join("\n"), /1 test\(s\) failed/);
  // Taking the latest never stands in for a shard with no summary at all, and two from one attempt are still two.
  assert.match(aggregateShards(files, latestAttempts([first[0], failed(1), { ...first[2], attempt: 2 }])).problems.join("\n"), /shard 2\/3 did not report/);
  assert.match(aggregateShards(files, latestAttempts([...first, first[1]])).problems.join("\n"), /shard 2\/3 reported 2 times/);
  // The attempt is read off the artifact's folder; a folder that names none is attempt 0.
  assert.deepEqual(["test-shard-3-2/shard-3.json", "test-shard-12-10/shard-12.json", "test-shard-3/shard-3.json", "shard-1.json"].map(attemptOf), [2, 10, 0, 0]);
});

test("a shard is i/n with 1 <= i <= n, as Node's --test-shard takes it", () => {
  assert.deepEqual(parseShard("2/3"), { index: 2, total: 3 });
  for (const bad of ["0/3", "4/3", "3", "a/b", undefined]) assert.equal(parseShard(bad), undefined);
});
