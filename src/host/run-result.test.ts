import { test } from "node:test";
import assert from "node:assert/strict";
import type { TurnOutcome } from "../agents/turn-outcome.ts";
import { describeRunResult, planResult, routineReason, routineResult } from "./run-result.ts";

test("a plan is done, partial or failed by its items, with the counts (INV-1404)", () => {
  const items = (statuses: string[]) => statuses.map(status => ({ status }));
  assert.deepEqual(planResult(items(["done", "done", "done"])), { result: "done", doneCount: 3, notDoneCount: 0 });
  assert.deepEqual(planResult(items(["done", "failed", "done", "unknown", "done"])), { result: "partial", doneCount: 3, notDoneCount: 2 }, "3 of 5 is partial, not done");
  assert.deepEqual(planResult(items(["failed", "aborted"])), { result: "failed", doneCount: 0, notDoneCount: 2 });
  assert.deepEqual(planResult([]), { result: "done", doneCount: 0, notDoneCount: 0 }, "nothing to do is done");
  assert.equal(describeRunResult(planResult(items(["done", "failed", "done", "unknown", "done"]))), "partial (3 done, 2 not done)");
  assert.equal(describeRunResult(planResult(items(["done"]))), "done (1 of 1)");
  assert.equal(describeRunResult(planResult(items(["failed"]))), "failed (none of 1 done)");
});

test("a routine's result is read off how its turns ended: a stop of its own is partial, a failure fails, nothing to say is done", () => {
  assert.equal(routineResult([{ how: "done" }]), "done");
  assert.equal(routineResult([{ how: "silent" }]), "done", "a run with nothing to say ran");
  assert.equal(routineResult([{ how: "incomplete", category: "turn_budget" }]), "partial", "the call budget stopped it");
  assert.equal(routineResult([{ how: "done" }, { how: "incomplete", category: "rounds" }]), "partial", "a continuation the loop detector stopped");
  assert.equal(routineResult([{ how: "incomplete" }, { how: "failed", category: "provider" }]), "failed", "a failure outranks a partial");
  assert.equal(routineResult([{ how: "aborted" }]), "failed");
  const yielded = [{ how: "incomplete", category: "send_now" }];
  assert.equal(routineResult(yielded), "partial");
  assert.equal(routineReason(yielded), "its turn yielded to a person's Send now");
  assert.equal(routineResult([]), "unreported", "no end on record: done is something a turn wrote, and nothing here says it ran to its end");
  assert.equal(routineResult([{ how: "resumed" }]), "unreported", "handed on and never ended: the same");
});

test("a routine's result is read from the outcome its turn wrote; an end nobody can read is unreported, never done (INV-3423)", () => {
  const end = (outcome: TurnOutcome, how = "x") => ({ how, outcome });
  assert.equal(routineResult([end({ how: "completed", as: "done" })]), "done");
  assert.equal(routineResult([end({ how: "completed", as: "waiting_confirmation" })]), "done");
  assert.equal(routineResult([end({ how: "completed", as: "tool_unavailable" })]), "partial");
  assert.equal(routineResult([end({ how: "budget", which: "spend_limit" })]), "partial");
  assert.equal(routineResult([end({ how: "interrupted", by: "send_now" })]), "partial");
  assert.equal(routineReason([end({ how: "interrupted", by: "send_now" })]), "its turn yielded to a person's Send now");
  assert.equal(routineResult([end({ how: "interrupted", by: "person" })]), "failed");
  // The host giving up a turn the process stopped under writes its outcome with its word (resume.ts `abandon`).
  for (const word of ["work-cancelled", "resource-stopped", "given-up", "context-superseded"]) {
    const given = [end({ how: "interrupted", by: "host", reason: word }, word)];
    assert.deepEqual([routineResult(given), routineReason(given)], ["failed", `its turn was stopped (${word})`], word);
  }
  assert.equal(routineResult([end({ how: "failed", class: "provider", error: "500" }), end({ how: "completed", as: "done" })]), "failed");
  // A line from before outcomes were written, in a word the turn loop never wrote: not known, so not done.
  assert.equal(routineResult([{ how: "some-word-from-elsewhere" }]), "unreported");
  assert.equal(routineResult([{ how: "some-word-from-elsewhere" }, { how: "done" }]), "unreported");
  // A turn handed on says nothing; its successor's end is the run's.
  assert.equal(routineResult([{ how: "resumed" }, end({ how: "completed", as: "done" })]), "done");
});
