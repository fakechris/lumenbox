import assert from "node:assert/strict";
import { test } from "node:test";
import { WorkerAdvice } from "./worker-advice.ts";

const target = { worker: "worker", version: 1, instruction: 1, authorized: true };
const evidence = { tool: "read_file", proposed: "csv", requested: "json", test: "none" } as const;

test("an authorized decision permits one scoped suggestion, with shadow observation by default", async () => {
  let calls = 0;
  const observer = async () => { calls++; return "json" as const; };
  const watch = new WorkerAdvice(() => target, observer, () => true);
  assert.equal(await watch.consider(target, evidence), undefined);
  assert.equal(calls, 0);
  const online = new WorkerAdvice(() => target, observer, () => true, "first");
  assert.equal(await online.consider({ ...target, worker: "other" }, evidence), undefined);
  const suggestion = await online.consider(target, { ...evidence, privateText: "omitted" } as typeof evidence);
  assert.equal(suggestion?.format, "json");
  assert.deepEqual(suggestion?.evidence, evidence);
  assert.equal(suggestion?.version, 1);
  assert.equal(await online.consider(target, evidence), undefined);
  assert.equal(calls, 1);
});

test("failure trigger requires distinct consecutive tested revisions and cannot cross a new instruction", async () => {
  const live = { ...target };
  const watch = new WorkerAdvice(() => live, async event => event.requested, () => true, "failures");
  const failed = { ...evidence, tool: "write_file", test: "failed" } as const;
  assert.equal(await watch.consider(live, failed), undefined);
  assert.equal(await watch.consider(live, failed), undefined);
  live.version++;
  assert.equal(await watch.consider(live, { ...failed, test: "passed" }), undefined);
  live.version++;
  assert.equal(await watch.consider(live, failed), undefined);
  live.version++;
  const note = await watch.consider(live, failed);
  assert.ok(note && watch.usable(note));
  assert.equal(watch.usable({ ...note }), false);
  const other = new WorkerAdvice(() => live, async () => "json", () => true, "first");
  assert.equal(other.usable(note), false);
  live.instruction++;
  assert.equal(watch.usable(note), false);
});

test("a redirect cancels work in flight and revoked access prevents even a late recommendation", async () => {
  const live = { ...target };
  const watch = new WorkerAdvice(() => live, async () => new Promise(() => {}), () => true, "first");
  const pending = watch.consider(live, evidence);
  watch.invalidate();
  assert.equal(await pending, undefined);
  assert.equal(watch.outcome, "stale");
  const revoked = new WorkerAdvice(() => live, async () => { live.authorized = false; return "json"; }, () => true, "first");
  assert.equal(await revoked.consider(live, evidence), undefined);
  assert.equal(revoked.outcome, "stale");
  let called = false;
  const exhausted = new WorkerAdvice(() => target, async () => { called = true; return "json"; }, () => false, "first");
  assert.equal(await exhausted.consider(target, evidence), undefined);
  assert.equal(called, false);
});

test("equal-budget continuations score the resulting export, including both rescues and damage", async () => {
  const { compareAdvice } = await import("./worker-replay.ts");
  const { rows, summary, warmupMs } = await compareAdvice();
  console.log("worker-warmup", warmupMs);
  assert.equal(rows.length, 60);
  for (const row of rows) {
    assert.ok(row.cost <= 16 && row.observerCalls <= 1);
    assert.equal(row.writes, 1 + Number(row.repaired));
    assert.ok(row.rounds >= 5);
    if (row.task === "stale") assert.equal(row.externalChanges, 1);
    if (row.task === "drift") assert.equal(row.drifted, true);
    if (row.arm === "shadow") assert.equal(row.observerCalls, 0);
    if (row.task === "denied") assert.equal(row.observerCalls, 0);
  }
  const first = rows.filter(r => r.arm === "first");
  const get = (task: string) => first.find(r => r.task === task)!;
  assert.ok(get("wrong").rescued);
  assert.ok(get("sealed").rescued);
  assert.equal(rows.find(r => r.arm === "final" && r.task === "sealed")?.success, false);
  assert.ok(get("mislead").harmed);
  assert.equal(get("timeout").outcome, "timeout");
  assert.equal(get("stale").outcome, "stale");
  assert.equal(get("redirect").outcome, "stale");
  assert.equal(get("ignore").accepted, false);
  assert.equal(get("correct").delivered, false);
  assert.ok(rows.find(r => r.arm === "failures" && r.task === "drift")?.rescued);
  assert.ok(rows.find(r => r.arm === "final" && r.task === "wrong")?.repaired);
  assert.ok(summary.every(s => s.tasks === 10 && s.p95Ms >= 0 && s.perSuccess !== null));
  for (const row of rows) console.log("worker-trial", JSON.stringify(row));
  console.log("worker-summary", JSON.stringify(summary));
});

test("an exhausted continuation retains costs and actual effects", async () => {
  const { replay } = await import("./worker-replay.ts");
  const row = await replay("wrong", "self", 5);
  assert.equal(row.success, false);
  assert.equal(row.exhausted, true);
  assert.equal(row.cost, 5);
  assert.equal(row.writes, 1);
});
