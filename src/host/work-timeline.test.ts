/** One piece of work on one real time axis (INV-3592): rows from the usage record's chain, times from the call record. */

import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";
import { executionsOf, factsOf, HIDDEN, type WorldNames } from "./usage-report.ts";
import { UsageLog, type UsageRecord } from "./usage.ts";
import type { UsageSource } from "./usage-source.ts";
import { workTimeline } from "./work-timeline.ts";

useTempDirCleanup();
const T = Date.parse("2026-12-20T10:00:00Z"), S = 1_000, root = "ask-1", top = { agentId: "ada", conversation: "main" };
const open: WorldNames = { mayRead: () => true, find: () => undefined, forkParent: () => undefined, workName: () => undefined };

/** The main agent starts a fork and an engine side by side from one turn, then hands the result to a colleague. */
function episode() {
  const path = join(tempDir("work-timeline-"), "usage.jsonl"), calls: object[] = [];
  const used = (tokens: number, source: UsageSource, more: Partial<UsageRecord>, at: number) => ({ at: new Date(T + at).toISOString(), kind: "turn", agentId: "ada", agentName: "Ada", conversation: "main", provider: "p", model: "m",
    round: 0, metering: "complete", inputTokens: tokens, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, source, ...more });
  const under = (role: UsageSource["role"], more: Partial<UsageSource>): UsageSource => ({ root, role, parent: top, ...more });
  const rows = [
    used(40, { origin: "request", root, role: "main" }, { turnId: "t-1" }, 0),
    used(30, under("fork", { execution: "f-1", turn: "t-1", step: "s-fork" }), { conversation: "fork/f-1", turnId: "t-f1" }, 2.2 * S),
    used(12, under("delegate", { job: "j-1", turn: "t-1", step: "s-pi" }), { kind: "delegate", engine: "pi" }, 2.3 * S),
    used(10, { origin: "request", root, role: "main" }, { turnId: "t-1", round: 1 }, 7 * S),
    used(9, under("colleague", { execution: "d-1", turn: "t-1", step: "s-bob" }), { agentId: "bob", agentName: "Bob", conversation: "dm/ada", turnId: "t-b" }, 8.5 * S),
    used(2, under("fork", {}), { conversation: "fork/old", turnId: "t-old" }, 9 * S), // from before starts were written down
  ];
  writeFileSync(path, rows.map((row, i) => JSON.stringify({ seq: i + 1, ...row })).join("\n") + "\n");
  const call = (id: string, at: number, ms: number | undefined, where: object, tools: object[] = []) => {
    calls.push({ id, at: T + at, agentId: "ada", conversation: "main", workId: root, executionId: "e", continuation: 0, round: 0, attempt: 1, provider: "p", model: "m", ...where });
    for (const tool of tools) calls.push({ id, tool });
    if (ms !== undefined) calls.push({ id, result: { status: "completed", durationMs: ms, stop: tools.length ? "tool_use" : "end_turn" } });
  };
  call("c1", 0, 2 * S, { turnId: "t-1" }, [{ use: "s-fork", name: "Fork", at: T + 2 * S, ms: 100, status: "ok" }, { use: "s-pi", name: "Delegate", at: T + 2.1 * S, ms: 3 * S, status: "ok" }]);
  call("cf", 2.2 * S, 3.8 * S, { turnId: "t-f1", conversation: "fork/f-1" });
  call("cp", 2.3 * S, 2 * S, { turnId: "t-1", engine: "pi", job: "j-1" }, [{ use: "pi-tool", name: "bash", at: T + 4.3 * S, atMostMs: 700 }]);
  call("c2", 7 * S, S, { turnId: "t-1", round: 1 }, [{ use: "s-bob", name: "AskColleague", at: T + 8 * S, ms: 200, status: "ok" }, { use: "s-ask", name: "AskUser", at: T + 8.2 * S, ms: 100, waitedMs: 4 * S, status: "ok" }]);
  call("cb", 8.5 * S, undefined, { agentId: "bob", conversation: "dm/ada", turnId: "t-b" }); // no end on record: still running, or lost
  call("co", 9 * S, 500, { turnId: "t-old", conversation: "fork/old" });
  writeFileSync(`${path}.calls.jsonl`, calls.map(row => JSON.stringify(row)).join("\n") + "\n");
  return new UsageLog(path);
}
const timeline = (log: UsageLog, world = open) => workTimeline(executionsOf(factsOf(log.everything().rows, world, "when"), root), log.calls);

test("the fork and the engine start at their tool calls and overlap; the colleague comes after both; nothing is drawn longer than it is known to be", () => {
  const log = episode(), view = timeline(log), row = Object.fromEntries(view.rows.map(one => [one.id, one]));
  assert.deepEqual(view.rows.map(one => [one.id, one.depth, one.parent]), [["at:ada/main", 0, undefined], ["at:ada/fork/f-1", 1, "at:ada/main"], ["job:j-1", 1, "at:ada/main"],
    ["at:bob/dm/ada", 1, "at:ada/main"], ["at:ada/fork/old", 1, "at:ada/main"]], "one row each, under whoever asked");
  const fork = row["at:ada/fork/f-1"]!, pi = row["job:j-1"]!, bob = row["at:bob/dm/ada"]!, end = (one: typeof fork) => Math.max(...one.spans.map(span => span.at + (span.ms ?? 0)));
  assert.deepEqual([fork.from, pi.from, bob.from], [T + 2 * S, T + 2.1 * S, T + 8 * S], "each begins where the tool call that started it began");
  assert.ok(fork.spans[0]!.at < end(pi) && pi.spans[0]!.at < end(fork), "side by side in time");
  assert.ok(bob.from! > end(fork) && bob.from! > end(pi), "the colleague after both ended");
  // A call with no end has a start and no length; an engine's own tool has a ceiling and says so; a tool that mostly stood still for a person is a wait.
  assert.deepEqual(bob.spans.map(span => [span.kind, span.at, span.ms]), [["model", T + 8.5 * S, undefined]]);
  assert.deepEqual(pi.spans.filter(span => span.kind === "tool").map(span => [span.ms, span.atMost]), [[700, true]]);
  assert.deepEqual(row["at:ada/main"]!.spans.filter(span => span.kind === "wait").map(span => [span.name, span.at, span.ms, span.waitedMs]), [["AskUser", T + 8.2 * S, 4.1 * S, 4 * S]]);
  // No starting call on record: said, and hung under no tool call.
  assert.deepEqual([row["at:ada/fork/old"]!.noStart, row["at:ada/fork/old"]!.from, fork.noStart], [true, undefined, undefined]);
  assert.deepEqual([view.from, view.to], [T, T + 12.3 * S]);
  assert.deepEqual([view.slowest?.kind, view.slowest?.ms, view.time.waiting], ["model", 3.8 * S, 4 * S], "the facts above it are the context view's own");
  // When the record grows, so does the picture: the colleague's call ends.
  writeFileSync(`${log["path"]}.calls.jsonl`, JSON.stringify({ id: "cb", result: { status: "completed", durationMs: 1.5 * S } }) + "\n", { flag: "a" });
  assert.deepEqual(timeline(log).rows.find(one => one.id === "at:bob/dm/ada")!.spans.map(span => span.ms), [1.5 * S]);
});

test("an execution the reader may not read is a figure on the axis with no name, call or span", () => {
  const view = timeline(episode(), { ...open, mayRead: id => id !== "bob" }), hidden = view.rows.find(one => one.id === HIDDEN)!;
  assert.deepEqual([hidden.agent, hidden.tokens, hidden.spans, hidden.started, hidden.from, hidden.conversation], [HIDDEN, 9, [], [], undefined, undefined]);
  assert.doesNotMatch(JSON.stringify(view), /bob|dm\/ada|"cb"|d-1|t-b/);
  assert.deepEqual(timeline(episode(), { ...open, mayRead: () => false }).rows, [], "and a reader who may not see the work gets no row");
});
