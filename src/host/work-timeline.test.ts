/** One piece of work on one real time axis (INV-3592): rows from the usage record's chain, times from the call record. */

import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { test } from "node:test";
import { useTempDirCleanup } from "../testing/temp-dir.ts";
import { episode, root, S, T } from "../testing/work-episode.ts";
import { executionsOf, factsOf, HIDDEN, type WorldNames } from "./usage-report.ts";
import type { UsageLog } from "./usage.ts";
import { workTimeline } from "./work-timeline.ts";

useTempDirCleanup();
const open: WorldNames = { mayRead: () => true, find: () => undefined, forkParent: () => undefined, workName: () => undefined };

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

test("a tool call id used again in a later turn starts only what that turn started; one that names two calls starts nothing", () => {
  const view = timeline(episode(true)), row = Object.fromEntries(view.rows.map(one => [one.id, one]));
  const first = row["at:ada/fork/f-1"]!, second = row["at:ada/fork/f-2"]!, third = row["at:ada/fork/f-3"]!;
  assert.deepEqual([first.started, second.started], [[{ execution: "f-1", turn: "t-1", step: "s-fork" }], [{ execution: "f-2", turn: "t-2", step: "s-fork" }]], "the record names the same id for both");
  assert.deepEqual([first.from, second.from], [T + 2 * S, T + 21.1 * S], "each at the call of its own turn, not at whichever was read last");
  assert.deepEqual([third.from, third.noStart, third.spans.length], [undefined, true, 1], "two calls answer to the id it names: it is listed apart, under neither");
});

test("an execution the reader may not read is a figure on the axis with no name, call or span", () => {
  const view = timeline(episode(), { ...open, mayRead: id => id !== "bob" }), hidden = view.rows.find(one => one.id === HIDDEN)!;
  assert.deepEqual([hidden.agent, hidden.tokens, hidden.spans, hidden.started, hidden.from, hidden.conversation], [HIDDEN, 9, [], [], undefined, undefined]);
  assert.doesNotMatch(JSON.stringify(view), /bob|dm\/ada|"cb"|d-1|t-b/);
  assert.deepEqual(timeline(episode(), { ...open, mayRead: () => false }).rows, [], "and a reader who may not see the work gets no row");
});
