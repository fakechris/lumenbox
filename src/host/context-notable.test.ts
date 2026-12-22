import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";
import { notable, type Notable } from "./context-notable.ts";
import { contextView, type RequestView } from "./context-view.ts";
import { ModelCalls } from "./model-calls.ts";
import { wakeStorm } from "./testing/context-session.ts";

useTempDirCleanup();

const MINUTE = 60_000;
const job = { kind: "job", id: "job-1" } as const;
/** An ordinary request: 15,000 fixed, 60,000 threshold, mostly read from the cache. */
const request = (n: number, more: Partial<RequestView> = {}): RequestView => ({
  id: `r${n}`, turnId: `t${n}`, at: n * MINUTE, model: "one", cause: { kind: "person", id: `m${n}` }, status: "completed", ms: 3_000,
  line: 75_000, threshold: 60_000, thresholdSource: "default", cacheShare: 0.9, steps: [{ use: `u${n}`, name: "bash", status: "ok", ms: 800 }], ...more,
});
const many = (count: number, more: (n: number) => Partial<RequestView> = () => ({})) => Array.from({ length: count }, (_, n) => request(n, more(n)));
const rules = (requests: RequestView[], setting?: number) => notable(requests, setting).map(one => one.rule);
function only<R extends Notable["rule"]>(requests: RequestView[], rule: R, setting?: number) {
  const found = notable(requests, setting);
  assert.deepEqual(found.map(one => one.rule), [rule]);
  return found[0] as Extract<Notable, { rule: R }>;
}

test("one job waking a conversation 42 times on a spent account is one line that opens the turns", () => {
  const path = join(tempDir("notable-"), "calls");
  writeFileSync(path, wakeStorm({ agentId: "A", conversation: "chat" }, 42));
  const { calls, partial } = new ModelCalls(path).read("A", "chat", undefined);
  const [storm, ...rest] = contextView(calls, partial).notable;
  assert.deepEqual(rest, []);
  assert.ok(storm?.rule === "repeatedFailure");
  assert.deepEqual([storm.source, storm.id, storm.failure, storm.count, storm.to - storm.from], ["job", "job-1", "usage_limit", 42, 41 * MINUTE]);
  assert.deepEqual([storm.requests.length, storm.requests[0], storm.requests.at(-1)], [42, "wake-0", "wake-41"]);
});

test("an ordinary conversation, a compaction included, has nothing worth a look", () => {
  assert.deepEqual(notable([], undefined), []);
  assert.deepEqual(notable(many(30, n => n === 20 ? { compacted: { covers: 40, how: "summary" }, cacheShare: 0.5 } : {}), 60_000), []);
});

test("repeated failure: the same source, close together, every one failed", () => {
  const failing = (more: (n: number) => Partial<RequestView> = () => ({})) => many(4, n => ({ cause: job, status: "failed", failure: "transient", ...more(n) }));
  assert.equal(only(failing(), "repeatedFailure").count, 4);
  assert.equal(only(failing(n => ({ failure: n ? "transient" : "capacity" })), "repeatedFailure").failure, undefined, "different failures are not given one name");
  assert.deepEqual(rules(failing(n => n === 2 ? { status: "completed" } : {})), [], "one that worked breaks the run");
  assert.deepEqual(rules(failing(n => ({ at: n * 30 * MINUTE }))), [], "half an hour apart is not a storm");
  assert.deepEqual(rules(failing(n => ({ cause: { kind: "job", id: `job-${n}` } }))), []);
  assert.deepEqual(rules(failing(() => ({ cause: undefined }))), [], "no recorded source");
  assert.deepEqual(rules(failing(n => n === 2 ? { status: undefined } : {})), [], "an unknown ending is not a failure");
  assert.deepEqual(rules(failing().flatMap((end, n) => [end, { ...end, id: `again-${n}`, at: end.at + 1, status: "completed" }])), [], "a retry that went through");
});

test("repeated failure with records missing claims the failures seen, never that every turn failed", () => {
  // Each turn's retry went through, and exactly those rows were lost.
  const path = join(tempDir("notable-"), "calls");
  writeFileSync(path, `${wakeStorm({ agentId: "A", conversation: "chat" }, 3)}{torn\n`);
  const { calls, partial } = new ModelCalls(path).read("A", "chat", undefined);
  assert.equal(partial, true);
  const [seen] = contextView(calls, partial).notable;
  assert.ok(seen?.rule === "repeatedFailure");
  assert.deepEqual([seen.count, seen.partial], [3, true]);
  const slow = many(3, () => ({ ms: 90_000 }));
  assert.deepEqual(notable(slow, undefined, true), notable(slow, undefined), "a rule that rests on what is recorded is not changed by what is not");
});

test("cache after compaction: both shares are known and even the fixed part was read afresh", () => {
  const cut = (more: Partial<RequestView>) => many(6, n => n === 3 ? { compacted: { covers: 40, how: "summary" }, cacheShare: 0, ...more } : {});
  const drop = only(cut({}), "cacheAfterCompaction");
  assert.deepEqual([drop.before, drop.after, drop.requests], [0.9, 0, ["r3"]]);
  assert.deepEqual(rules(cut({ cacheShare: undefined })), []);
  assert.deepEqual(rules(cut({ compacted: undefined })), [], "a drop with no compaction is not this");
  assert.deepEqual(rules(cut({ changedFrom: "two" })), [], "another model never had the cache");
  assert.deepEqual(rules(many(6, n => ({ cacheShare: 0, ...(n === 3 ? { compacted: { covers: 40, how: "summary" as const } } : {}) }))), [], "a provider that caches nothing");
});

test("fixed part: instructions and tools stand near the threshold on the latest request that says", () => {
  const near = only(many(3, () => ({ line: 110_000 })), "fixedPart");
  assert.deepEqual([near.fixed, near.threshold, near.count], [50_000, 60_000, 3]);
  assert.deepEqual(rules(many(3, n => ({ line: n === 2 ? 75_000 : 110_000 }))), [], "it has since become smaller");
  assert.deepEqual(rules(many(3, () => ({ line: undefined, threshold: undefined }))), []);
});

test("slowest step and most-failing tool: only from a minute, and only several failures of what came back", () => {
  const slow = only(many(5, n => n === 1 ? { steps: [{ use: "x", name: "browser_act", status: "ok", ms: 95_000 }] } : {}), "slowStep");
  assert.deepEqual([slow.kind, slow.name, slow.ms, slow.requests], ["tool", "browser_act", 95_000, ["r1"]]);
  assert.deepEqual(rules(many(5, () => ({ ms: undefined, steps: [{ use: "x", name: "bash", status: "ok", waitedMs: 900_000 }] }))), [], "waiting for a person is not a slow tool");
  const status = (word: string | undefined, of = 3) => many(10, n => ({ steps: [{ use: `u${n}`, name: "bash", status: n < of ? word : "ok", ms: 800 }] }));
  const failing = only(status("failed"), "failingTool");
  assert.deepEqual([failing.name, failing.count, failing.calls, failing.requests], ["bash", 3, 10, ["r0", "r1", "r2"]]);
  assert.deepEqual(rules(status("failed", 2)), []);
  for (const word of ["refused", "unknown", undefined]) assert.deepEqual(rules(status(word)), [], String(word));
});

test("threshold: what the latest request used is not what was set", () => {
  const set = only(many(2), "threshold", 200_000);
  assert.deepEqual([set.used, set.configured, set.held, set.requests], [60_000, 200_000, false, ["r1"]]);
  assert.equal(only(many(2, () => ({ thresholdSource: "setting", thresholdHeld: true })), "threshold", 200_000).held, true);
  assert.deepEqual(rules(many(2), undefined), [], "nobody set one");
  assert.deepEqual(rules(many(2, () => ({ thresholdSource: "setting" })), 60_000), []);
  assert.deepEqual(rules(many(2, () => ({ thresholdSource: "endpoint" })), 200_000), [], "the endpoint's own number outranks the setting");
  assert.equal(only(many(2, () => ({ thresholdSource: "endpoint", thresholdHeld: true })), "threshold", 200_000).configured, undefined);
  assert.deepEqual(rules(many(2, () => ({ thresholdSource: undefined })), 200_000), [], "an older row does not say whose number it was");
});
