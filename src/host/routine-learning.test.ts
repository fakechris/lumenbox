import assert from "node:assert/strict";
import test from "node:test";
import { controlFor, latestSends, repeatNotice } from "./routine-learning.ts";
import { routineSource } from "./routine-process.ts";
import { replayPair } from "./routine-replay.ts";
import type { RoutineRun } from "./routine-runs.ts";

const scope = { key: "catalog", agent: "alice", base: "tree" };
function run(id: string, outcome: RoutineRun["outcome"], input = id): RoutineRun {
  const source = routineSource({ id, key: scope.key }, input);
  return { run: id, at: "now", outcome, trigger: "event", conversation: "returns", agent: scope.agent,
    process: { name: "Returns", owners: [], revision: "text", definition: scope.base },
    source: { ...source, triggerLength: input.length } };
}

test("late proof makes only the corresponding send eligible as a control", () => {
  const failed = run("a", "failed"), good = run("b", "done");
  const receipts: NonNullable<RoutineRun["receipts"]> = [];
  good.receipts = receipts;
  assert.ok(controlFor(failed, good));
  for (const status of ["pending", "queued", "not-delivered"]) {
    receipts.push({ kind: "send", id: "one", status });
    assert.ok(!controlFor(failed, good));
  }
  receipts.push({ kind: "send", id: "two", status: "delivered" });
  assert.ok(!controlFor(failed, good));
  receipts.push({ kind: "send", id: "one", status: "delivered" });
  assert.deepEqual(latestSends(good), ["delivered", "delivered"]);
  assert.ok(controlFor(failed, good));
  assert.ok(!controlFor(failed, { ...good, effect: "unknown" }));
});

test("retries, resumed work, shared items and policy changes are not independent observations", () => {
  const newer = run("a", "partial"), older = run("b", "partial");
  newer.alertIds = ["same"];
  const notice = (other: RoutineRun) => repeatNotice([newer, other], scope, scope.base, "event");
  assert.match(notice(older), /partial/);
  for (const other of [
    { ...older, retry: 1 }, { ...older, alertIds: ["same"] },
    { ...older, source: { ...older.source!, resumedFrom: "initial" } },
    { ...older, authority: { generation: "other", host: "h", tools: "t", routes: "r" } },
  ]) {
    assert.equal(notice(other), "");
    assert.ok(!controlFor(newer, { ...other, outcome: "done" }));
  }
  assert.equal(notice({ ...older, agent: "someone-else" }), "");
  assert.equal(notice({ ...older, process: { ...older.process!, amendment: "new" } }), "");
});

test("an unpaired latest failure does not hide a usable earlier pair", () => {
  const latest = run("a", "failed", "c"), older = run("b", "partial"), control = run("c", "noop");
  const runs = [latest, older, control];
  const entries = runs.map(r => ({ role: "user", turnId: r.run, text: r === latest ? "c" : r.run, causedBy: [r.source!.messageId] }));
  const pair = replayPair(runs, entries, "", text => text);
  assert.equal(pair.failure?.observed.run, "b");
  assert.equal(pair.control?.observed.run, "c");
  assert.equal(replayPair([latest, control], entries, "", text => text).control, undefined);
});
