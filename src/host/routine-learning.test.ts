import assert from "node:assert/strict";
import test from "node:test";
import { controlFor, latestSends, repeatNotice } from "./routine-learning.ts";
import { parseSchedule, Scheduler } from "./schedule.ts";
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
  const idle = Array.from({ length: 30 }, (_, i) => run(String(i), "unchanged"));
  assert.match(repeatNotice([newer, ...idle, older], scope, scope.base, "event"), /partial/);
  assert.equal(repeatNotice([newer, run("quiet", "noop"), older], scope, scope.base, "event"), "");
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
  assert.equal(replayPair(runs, [], "", text => text).failure?.observed.run, "a");
  assert.equal(pair.failure?.observed.run, "b");
  assert.equal(pair.control?.observed.run, "c");
  assert.equal(replayPair([latest, control], entries, "", text => text).control, undefined);
});

test("ordinary hourly runs learn from distinct cutoffs without exposing private source references in the run list", async () => {
  const parsed = parseSchedule("@every 1h");
  assert.ok("schedule" in parsed);
  let now = new Date("2026-11-02T01:00:00Z");
  const entries: unknown[] = [], prompts: string[] = [];
  const scheduler = new Scheduler({
    path: null, now: () => now, defaultAgent: () => "alice",
    definition: async () => "tree", requestHelp: () => {},
    due: async () => [{ slug: "catalog", name: "Catalog", path: "/catalog", schedule: parsed.schedule }],
    run: async (...args) => {
      const source = args[9]!.source!;
      prompts.push(args[1]);
      entries.push({ role: "user", text: args[1], causedBy: [source.messageId], turnId: source.runId });
      return { result: prompts.length <= 2 ? "blocked" : "done" };
    },
  });
  for (let i = 0; i < 4; i++) {
    await scheduler.tick();
    await new Promise(resolve => setImmediate(resolve));
    now = new Date(now.getTime() + 3600000);
  }
  assert.equal(prompts.length, 4);
  assert.match(prompts[2]!, /repeat outcome/);
  assert.doesNotMatch(prompts[3]!, /repeat outcome/);
  assert.ok(scheduler.runs("catalog").every(r => !r.source));
  const pair = replayPair(scheduler.reviewRuns("catalog"), entries, "", t => t);
  assert.match(pair.failure!.frozen!.input, /Fixed cutoff for this run 2026-11-02T02:00/);
  assert.match(pair.control!.frozen!.input, /Fixed cutoff for this run 2026-11-02T04:00/);
  assert.doesNotMatch(pair.control!.frozen!.input, /run record|repeat outcome/);
});

test("normal windows recheck changed work once without changing a schedule or replay input", async () => {
  const parsed = parseSchedule("@every 1h");
  assert.ok("schedule" in parsed);
  let now = new Date("2026-11-02T01:00:00Z");
  let version = "tree";
  const prompts: string[] = [];
  const scheduler = new Scheduler({
    path: null, now: () => now, defaultAgent: () => "alice",
    definition: async () => version, requestHelp: () => {},
    due: async () => [{ slug: "catalog", name: "Catalog", path: "/catalog", schedule: parsed.schedule }],
    run: async (...args) => {
      prompts.push(args[1]);
      args[9]!.followup = { main: "report", progress: { object: "a".repeat(64), version: prompts.length < 3 ? 3 : 4, remaining: 8, carried: 3 } };
      return { result: "done" };
    },
  });
  for (let i = 0; i < 5; i++) {
    if (i === 4) version = "replaced";
    await scheduler.tick();
    await new Promise(resolve => setImmediate(resolve));
    now = new Date(now.getTime() + 3600000);
  }
  assert.deepEqual(prompts.map(p => p.includes("[Prior window]")), [false, true, false, true, false]);
  assert.match(prompts[1]!, /version 3, remaining 8 .*5 current, 3 carried/);
  assert.match(prompts[3]!, /version 4, remaining 8/);
  assert.match(prompts[3]!, /newest first: 8, 8, 8.*one reversible change/);
  for (const i of [1,2,4]) assert.doesNotMatch(prompts[i]!, /one reversible change/);
});
