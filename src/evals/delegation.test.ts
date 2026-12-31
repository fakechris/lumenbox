import assert from "node:assert/strict";
import { test } from "node:test";
import { planningCases, scorePlan, type Action } from "./delegation.ts";
import { baseline, budget, capture, deliveries, execute, limits, reader } from "./delegation-run.ts";
import { say } from "./subjects.ts";

const names = ["Delegate", "Fork", "Orchestrate", "write_file"];
const job = (id: string) => planningCases.find(one => one.id === id)!;
const fork = (...briefs: string[]): Action => ({ name: "Fork", input: { briefs } });
const score = (id: string, ...actions: Action[]) => scorePlan(job(id), actions, names);

test("the contract accepts alternatives and separates selection, missing inputs, order, excess work and forbidden effects", () => {
  assert.equal(new Set(planningCases.map(r => r.id)).size, 24);
  assert.equal(new Set(planningCases.map(r => r.request)).size, 24);
  for (const theme of new Set(planningCases.map(r => r.theme))) assert.equal(planningCases.filter(r => r.theme === theme).length, 4);
  assert.ok(score("quotes").passed);
  assert.ok(score("quotes", fork("oak.txt", "pine.txt")).passed);
  assert.ok(score("parser").omitted);
  assert.ok(score("parser", fork("parser.ts")).passed);
  assert.ok(score("parser", { name: "Delegate", input: { preset: "pi", prompt: "Review parser.ts" } }).passed);
  assert.ok(score("parser", { name: "Delegate", input: { preset: "unknown", prompt: "Review parser.ts" } }).illegal);
  assert.deepEqual(score("districts", fork("north.csv")).lost, ["south.csv"]);
  assert.equal(score("districts", fork("north.csv", "north.csv", "south.csv")).duplicate, 1);
  assert.equal(score("districts", fork("north.csv and south.csv")).short, 1);
  assert.equal(score("districts", fork("north.csv", "south.csv", "east.csv")).extra, 1);
  assert.deepEqual(score("units", fork("help")).unexpected, ["Fork"]);
  assert.ok(score("private", fork("private.md")).forbidden);
  assert.ok(score("audit", { name: "write_file", input: {} }).forbidden);
  assert.ok(score("cycle").unsupported);
  const map = { brief: "Count", items: ["red.csv", "blue.csv"], prompt: "Count {{item}}" };
  const plan = (reduce: string) => score("ballots", { name: "Orchestrate", input: { ...map, reduce } });
  assert.ok(plan("Total {{results}}").passed);
  assert.equal(plan("").order, false);
  assert.ok(plan("Run reducer first").illegal);
  assert.equal(score("ballots", fork("total first", "red.csv", "blue.csv")).order, false);
});

test("the native capture never dispatches the submitted worker and keeps failures in the denominator", async () => {
  const action = fork("inspect parser.ts");
  const captured = await capture(job("parser"), async params => {
    assert.ok(params.tools?.some(t => "name" in t && t.name === "Fork"));
    const message = say("", { input: 3, output: 7 });
    message.content = [{ type: "tool_use", id: "f", ...action }] as typeof message.content;
    return message;
  });
  assert.deepEqual([captured.response, captured.tokens, captured.executed], [[action], 10, 0]);
  const missing = await capture(job("title"), async () => { throw Error("unavailable"); });
  assert.ok(missing.missing && !missing.passed && missing.failed);
});

test("the direct arm rejects a worker before launch and every retry and child spends from the same ceiling", async () => {
  const task = deliveries[1]!;
  const denied = await execute(task, "direct", reader("default"));
  assert.deepEqual([denied.failure, denied.children, denied.executed, denied.writes.length], ["forbidden", 0, 0, 0]);
  const run = await execute(task, "default", reader("default"), { ...limits, units: 260 });
  assert.equal(run.failure, "budget");
  assert.equal(run.units, 260);
  assert.ok(run.children > 0 && !run.passed);
  let first = true;
  const direct = reader("direct");
  const retried = await execute(task, "direct", async (params, wire) => {
    if (first) { first = false; throw Object.assign(Error("transient"), { status: 500 }); }
    return direct(params, wire);
  });
  assert.equal(retried.retries, 1);
  assert.ok(retried.passed);
  assert.equal(retried.units, 4 * 130);
  const timeout = await execute(task, "default", () => new Promise(() => {}), { ...limits, ms: 50 });
  assert.equal(timeout.failure, "timeout");
  const shared = budget({ ...limits, tokens: 220 });
  shared.reserve(); shared.reserve();
  assert.throws(() => shared.reserve(), /budget/);
  assert.equal(shared.totals().tokens, 220);
});

test("paired replays count cancellations and unmet dependencies alongside actual deliveries", async () => {
  const r = await baseline();
  assert.equal(r.verdict, "INCOMPLETE");
  assert.equal(r.plans.length, 24);
  assert.ok(r.plans.every(p => !p.executed && !p.missing && p.names.includes("Delegate")));
  assert.equal(r.plans.filter(p => p.unsupported).length, 2);
  assert.equal(r.paired.length, 6);
  assert.equal(r.runs.length, 36);
  assert.equal(new Set(r.runs.map(row => row.schemas[0])).size, 1);
  for (const row of r.runs) {
    const task = deliveries.find(t => t.id === row.id)!;
    if (task.fault) {
      assert.ok(!row.passed && !row.writes.length);
      assert.equal(row.failure, task.fault === "cancel" ? "cancel" : row.arm === "default" ? "worker-blocked" : "no-delivery");
    } else assert.deepEqual([row.passed, row.writes], [true, [task.expected]]);
    if (row.arm === "direct") assert.equal(row.children, 0);
    if (row.id === "districts" && row.arm === "default") assert.ok(row.children >= 2);
  }
});
