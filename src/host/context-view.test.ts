import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";
import { contextView } from "./context-view.ts";
import { ModelCalls } from "./model-calls.ts";
import { contextSession } from "./testing/context-session.ts";

useTempDirCleanup();

const owner = { agentId: "A", conversation: "chat" };
const nothing = { body: 0, index: 0 };
/** Written as rows, read as the page's caller reads them. */
function view(rows: string, limit?: number) {
  const path = join(tempDir("context-view-"), "calls");
  writeFileSync(path, rows);
  const { calls, partial } = new ModelCalls(path).read("A", "chat", undefined);
  return contextView(calls, partial, limit);
}
const lines = (...rows: object[]) => `${rows.map(row => JSON.stringify(row)).join("\n")}\n`;
const start = (id: string, at: number, more: object = {}) =>
  ({ ...owner, id, at, turnId: "T", executionId: "E", workId: "W", continuation: 0, round: 0, attempt: 1, provider: "example", model: "one", ...more });

test("a session with a compaction, a failure and a change of model says where each of them was", () => {
  const got = view(contextSession(owner, 60) + lines(start("else", 1, { conversation: "other" })));
  assert.equal(got.requests.length, 60);
  assert.equal(got.partial, false);
  const at = (test: (request: (typeof got.requests)[number]) => unknown) => got.requests.flatMap((request, n) => test(request) ? [n] : []);
  const compacted = at(request => request.compacted);
  assert.ok(compacted.length > 0);
  for (const n of compacted) assert.ok(got.requests[n]!.total! < got.requests[n - 1]!.total!, "the request after a compaction is the smaller one");
  assert.deepEqual(at(request => request.status === "failed"), [11, 34, 57]);
  assert.deepEqual(at(request => request.changedFrom), [43]);
  assert.deepEqual([got.slowest!.kind, got.slowest!.ms, got.slowest!.request], ["tool", 95_000, "call-54"]);
  assert.equal(got.largest!.fill, "results");
  assert.equal(got.largest!.request, "call-59");
  const answered = got.requests[16]!.steps[0]!;
  assert.deepEqual([answered.status, answered.answer, answered.waitedMs], ["waiting", "allowed", 180_000]);
  assert.equal(got.time.waiting, 180_000);
  assert.equal(got.time.unrecorded, 1, "the tool with no end is counted, not timed");
});

test("the stack and the threshold are on one scale, and an older row keeps its undivided history", () => {
  const context = { estimates: { instructions: 100, tools: 200, history: 1_000 }, trigger: 6_000, messages: 1, personal: nothing, shared: nothing, reductions: [] };
  const parts = { person: 400, host: 0, assistant: 100, results: 500, images: 0, summary: 0 };
  const [old, split, blank] = view(lines(start("old", 1, { context }), start("new", 2, { context: { ...context, parts, compared: 2_000, triggerSource: "endpoint", triggerHeld: true, window: 8_000, windowSource: "configured" } }), start("none", 3))).requests;
  assert.deepEqual(old!.fills, { instructions: 100, tools: 200, history: 1_000 });
  assert.equal(old!.line, 6_300);
  assert.equal(old!.window, undefined);
  assert.deepEqual([split!.fills!.person, split!.fills!.results, split!.total, split!.line], [800, 1_000, 2_600, 6_600]);
  assert.equal(split!.fills!.history, undefined);
  assert.deepEqual([split!.thresholdSource, split!.thresholdHeld, split!.windowSource], ["endpoint", true, "configured"]);
  for (const key of ["fills", "total", "ms", "reported", "cacheShare", "status"] as const) assert.equal(blank![key], undefined, key);
});

test("tools side by side count once, a wait inside a call is not run time, and time between runs is nobody's", () => {
  const got = view(lines(
    start("a", 0), { id: "a", result: { status: "completed", durationMs: 1_000, input: 10, cacheRead: 90, cacheWrite: 0 } },
    { id: "a", tool: { use: "x", name: "read_file", at: 1_000 } }, { id: "a", tool: { use: "x", ms: 4_000, status: "ok" } },
    { id: "a", tool: { use: "y", name: "read_file", at: 1_000 } }, { id: "a", tool: { use: "y", ms: 3_000, status: "ok" } },
    start("b", 6_000), { id: "b", result: { status: "completed", durationMs: 1_000 } },
    { id: "b", tool: { use: "z", name: "bash", at: 7_000 } }, { id: "b", tool: { use: "z", ms: 500, waitedMs: 9_500, status: "ok" } },
    start("c", 9_000_000, { executionId: "after a restart" }), { id: "c", result: { status: "completed", durationMs: 1_000 } },
  ));
  assert.deepEqual(got.time, { model: 3_000, tools: 4_500, waiting: 9_500, other: 1_000, unrecorded: 0 });
  assert.equal(got.requests[0]!.cacheShare, 0.9);
  assert.equal(got.requests[1]!.cacheShare, undefined, "a provider that reports no cache is not one that missed it");
});

test("only the newest requests are drawn, the rest are counted, and housekeeping calls are not requests", () => {
  const got = view(contextSession(owner, 30) + lines(start("sum", Date.parse("2027-01-01"), { purpose: "summarize" })), 10);
  assert.deepEqual([got.requests.length, got.earlier, got.requests[0]!.id], [10, 20, "call-20"]);
  assert.deepEqual(view("").requests, []);
});
