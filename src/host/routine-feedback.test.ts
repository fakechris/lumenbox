import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import test from "node:test";
import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";
import { routinePolicy } from "./routine-authority.ts";
import { receiptReview } from "./routine-feedback.ts";
import { applyRoutineOutcomeRoster, dispatchRoutineOutcome } from "./routine-outcome.ts";
import type { RunRecord } from "./routine-runs.ts";
import { parseSchedule, Scheduler } from "./schedule.ts";

useTempDirCleanup();
const policy = { host: "release", generation: "v1", tools: "read", routes: "mail" };
const scope = { agent: "alice", key: "books", base: "files" };
const start: RunRecord = { slug: "books", run: randomUUID(), event: "started", at: "same time",
  conversation: "routine/books", agent: "alice", definition: "files", trigger: "window" };
const end: RunRecord = { ...start, event: "finished", authority: policy, result: "done" };
const id = "a".repeat(64);
function proof(status: string, changes = {}): RunRecord {
  return { ...start, event: "receipt", receipt: { kind: "send", attempt: start.run!, action: "deliver_report",
    transport: "transport", digest: "body", destination: "do not echo", id, status, ...changes } };
}
const queued = proof("queued"), late = proof("not-delivered");
const read = (...rows: RunRecord[]) => receiptReview(rows, scope, "files", "routine/books")(policy);

test("only an unresolved report followed by a matching late receipt changes the next window", () => {
  assert.deepEqual(read(start, queued, end, late, late), [{ run: start.run, id, status: "not-delivered" }]);
  assert.equal(read(start, proof("pending"), end, proof("delivered", { by: "person" }))[0]?.status, "delivered");
  for (const rows of [
    [start, end, late], [start, queued, late, end], [start, queued, end], [start, queued, end, proof("pending")],
    [start, queued, end, late, proof("delivered")], [start, queued, end, proof("delivered", { attempt: randomUUID() })],
    [start, queued, end, proof("delivered", { destination: "another" })],
    [start, queued, end, proof("delivered", { transport: "other" })],
    [start, queued, end, proof("delivered", { digest: "edited" })],
    [start, queued, end, proof("delivered", { id: "untrusted" })],
    [start, queued, end, { ...late, agent: "other" }], [start, queued, { ...end, authority: undefined }, late],
  ]) assert.deepEqual(read(...rows), []);
  for (const change of [{ definition: "new" }, { slug: "another" }, { agent: "other" }, { trigger: "manual" },
    { trigger: "event" }, { conversation: "another" }, { alertIds: ["unrelated"] }]) {
    assert.deepEqual(read({ ...start, ...change }, queued, end, late), []);
  }
  const project = receiptReview([start, queued, end, late], scope, "files", "routine/books");
  for (const change of [{ tools: "other" }, { routes: "other" }, { generation: "other" }, { host: "other" }]) {
    assert.deepEqual(project({ ...policy, ...change }), []);
  }
  assert.deepEqual(receiptReview([start, queued, end, late], scope, "new", "routine/books")(policy), []);
});

test("a later success alone is not a review and a failed review does not consume feedback", () => {
  const run = randomUUID();
  const records = [start, queued, end, late, { ...start, run }];
  const checked = { ...end, run, reviewedReceipts: [id] };
  assert.equal(read(...records, { ...end, run }).length, 1);
  assert.equal(read(...records, { ...checked, result: "failed" }).length, 1);
  assert.equal(read(...records, { ...checked, authority: { ...policy, generation: "other" } }).length, 1);
  assert.deepEqual(read(...records, checked, late), []);
});

test("late proof survives restart, is scoped to the scheduled turn and cannot authorize another delivery", async () => {
  const path = join(tempDir("feedback-"), "runs.jsonl");
  const parsed = parseSchedule("@every 1h");
  assert.ok("schedule" in parsed);
  let now = new Date("2026-11-02T01:00:00Z"), transport = "", sends = 0;
  const seen: string[][] = [];
  const make = () => new Scheduler({
    path, now: () => now, defaultAgent: () => "alice", definition: async () => "files",
    due: async () => [{ slug: "books", name: "Books", path: "/books", schedule: parsed.schedule }],
    run: async (...args) => {
      const run = args[9]!;
      const view = await routinePolicy(run, "alice", undefined, {});
      const tool = applyRoutineOutcomeRoster({ resident: [], deferred: [] }, true, view.hasUpdates).resident[0]!;
      run.authority = view.describe([tool]);
      const ids = run.authority.reviewIds ?? [];
      seen.push(ids);
      assert.equal(Object.hasOwn(tool.input_schema.properties as object, "reviewedReceipts"), !!ids.length);
      assert.doesNotMatch(run.authority.text, /private room|private message/);
      if (seen.length === 1) {
        await run.incident!.send("private room", "deliver_report", "private message", async t => {
          sends++;
          transport = t;
          return { delivered: false, queued: true };
        });
      }
      const declare = (fields: object) => dispatchRoutineOutcome({ outcome: "done", ...fields }, run.conversation!, () => run);
      assert.ok(declare({ reviewedReceipts: ["wrong"], reason: "unknown" }).isError);
      if (seen.length === 3) {
        assert.match(run.authority.text, /not-delivered/);
        assert.ok(declare({ reviewedReceipts: ids }).isError);
        assert.equal(declare({ reviewedReceipts: ids, reason: "Corrected the record. No second send." }).isError, undefined);
      } else declare({});
      return { result: "done" };
    },
  });
  const tick = async (scheduler: Scheduler) => {
    await scheduler.tick();
    await new Promise(resolve => setImmediate(resolve));
    now = new Date(now.getTime() + 3600000);
  };
  const first = make();
  await tick(first);
  assert.ok(transport);
  first.incidents.settle(transport, "not-delivered");
  for (let i = 0; i < 3; i++) await tick(make());
  assert.deepEqual(seen.map(ids => ids.length), [0, 1, 1, 0]);
  assert.deepEqual(seen[1], seen[2]);
  assert.equal(sends, 1);
  assert.ok(make().runs("books").every(row => !("reviewedReceipts" in row)));
});
