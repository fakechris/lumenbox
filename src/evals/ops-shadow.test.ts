import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";
import { compareShadows, observe, shadowPlan } from "./ops-shadow.ts";

useTempDirCleanup();
const rule = { baseline: "First", candidate: "Second", limit: 2, until: 100 };
const item = { id: "event", at: 10, input: "Room reservation timed out" };
const reply = (choice: string) => ({ text: JSON.stringify({ choice, reason: "Booking record" }), model: "m", tokens: 7 });
function setup() {
  const dir = tempDir("ops-shadow-");
  const write = (file: string, data: unknown) => writeFileSync(join(dir, `${file}.json`), JSON.stringify(data));
  write("plan", rule);
  write("1.input", item);
  const plan = shadowPlan(dir, "local", "m");
  const run = (ask?: Parameters<typeof observe>[2], at = 20) => observe(plan, plan.digest, ask, () => at);
  return { dir, plan, write, run };
}

test("late evidence is bound to a frozen pair and never sent to the model on restart", async () => {
  const { write, run } = setup();
  const calls: string[] = [];
  const ask = async (s: string) => {
    calls.push(s);
    return reply(s.includes("First") ? "urgent" : "clear");
  };
  const initial = await run(ask);
  const prediction = initial.rows[0]!.prediction;
  assert.equal(initial.checked, 0);
  assert.equal(initial.rows[0]!.status, "pending");
  assert.equal(initial.pairedTokens, 14);
  const outcome = { prediction, at: 30, expected: "urgent", evidence: "review from organizer" };
  write("1.outcome", outcome);
  assert.equal((await run(ask)).checked, 0);
  write("2.input", { ...item, id: "new", input: "Different workshop" });
  const second = await run(ask, 40);
  assert.equal(second.regressions, 1);
  assert.equal(second.missedUrgent, 1);
  assert.equal(second.missedHuman, 1);
  assert.equal(second.remaining, 1);
  write("2.outcome", { ...outcome, at: 50 });
  assert.equal((await run(undefined, 120)).checked, 1);
  write("2.outcome", { ...outcome, at: 50, prediction: second.rows[1]!.prediction, expected: "clear" });
  const last = await run(ask, 120);
  assert.equal(last.checked, 2);
  assert.equal(last.rows[1]!.status, "corrected");
  assert.equal(calls.length, 4);
  assert.ok(calls.every(p => !p.includes("organizer")));
});

test("input drift, early labels and duplicate observations cannot count as independent checks", async () => {
  const { run, write } = setup();
  write("2.input", { ...item, id: "copy" });
  let calls = 0;
  const first = await run(async () => { calls++; return reply("human"); });
  assert.equal(calls, 2);
  assert.equal(first.rows[1]!.status, "incomplete");
  write("1.outcome", { prediction: first.rows[0]!.prediction, at: 19, expected: "human", evidence: "early" });
  assert.equal((await run()).checked, 0);
  write("1.input", { ...item, input: "New facts" });
  assert.equal((await run()).rows[0]!.status, "incomplete");
});

test("plan changes, unapproved digests, expiry and pre-labelled items cause no calls", async () => {
  const { run, plan, write } = setup();
  let calls = 0;
  const ask = async () => { calls++; return reply("clear"); };
  await assert.rejects(observe(plan, "other", ask, () => 20));
  assert.equal((await run(ask, 100)).rows[0]!.status, "unobserved");
  write("1.outcome", {});
  assert.equal((await run(ask)).checked, 0);
  write("plan", { ...rule, limit: 3 });
  await assert.rejects(run(ask));
  assert.equal(calls, 0);
});

test("concurrent or restarted observers cannot re-spend a failed slot", async () => {
  const { run } = setup();
  let calls = 0;
  const ask = async () => {
    calls++;
    await Promise.resolve();
    return { ...reply("human"), model: "other" };
  };
  await Promise.all([run(ask), run(ask)]);
  assert.equal((await run(ask)).rows[0]!.status, "incomplete");
  assert.equal(calls, 1);
});

test("a late arrival does not displace an earlier observation and a missing label never means success", async () => {
  const { write, run, dir } = setup();
  const plan = shadowPlan(dir, "local", "m");
  const ask = async () => reply("human");
  write("1.input", { ...item, at: 80 });
  write("2.input", item);
  const first = await run(ask);
  const prediction = first.rows.find(row => row.slot === 2)!.prediction;
  write("2.outcome", { prediction, at: 50, expected: "investigate", evidence: "receipt found" });
  const final = await observe(plan, plan.digest, ask, () => 90);
  assert.equal(final.checked, 1);
  assert.equal(final.unnecessaryHuman, 1);
  assert.equal(final.rows.find(row => row.slot === 1)!.status, "incomplete");
});

test("an improved routine item cannot hide a missed urgent intervention", async () => {
  const { run, write } = setup();
  write("2.input", { ...item, id: "other", input: "Closing time" });
  const pending = await run(async s => reply(s.includes("First") ? "human" : "clear"));
  assert.equal(pending.verdict, "incomplete");
  for (const row of pending.rows) {
    write(`${row.slot}.outcome`, { prediction: row.prediction, at: 30,
      expected: row.slot === 1 ? "clear" : "urgent", evidence: "staff confirmation" });
  }
  const final = await run(undefined, 40);
  assert.equal(final.corrected, 1);
  assert.equal(final.missedUrgent, 1);
  assert.equal(final.verdict, "risk");
});

test("when the plan is changed during the first call the second instruction stays local", async () => {
  const { write, run } = setup();
  let calls = 0;
  await assert.rejects(run(async () => {
    calls++;
    write("plan", { ...rule, candidate: "Another" });
    return reply("clear");
  }));
  assert.equal(calls, 1);
});

test("compare models only with the same instructions, snapshots and independent outcomes", async () => {
  async function window(model: string, chosen: string, input = item, candidate = rule.candidate) {
    const { write, dir } = setup();
    write("plan", { ...rule, limit: 1, candidate });
    write("1.input", input);
    const plan = shadowPlan(dir, `local/${model}`, model);
    const r = await observe(plan, plan.digest, async () => ({ ...reply(chosen), model }), () => 20);
    const label = { prediction: r.rows[0]!.prediction, expected: "urgent", evidence: "original review", at: 30 };
    return { plan, finish: (change = {}) => write("1.outcome", { ...label, ...change }) };
  }
  const a = await window("model-a", "urgent");
  const b = await window("model-b", "clear");
  a.finish();
  await assert.rejects(compareShadows(a.plan, b.plan));
  b.finish({ at: 40 });
  const result = await compareShadows(a.plan, b.plan);
  assert.deepEqual(result.differingSlots, [1]);
  assert.equal(result.left.baselineCorrect, 1);
  assert.equal(result.right.missedUrgent, 1);
  for (const change of [{ evidence: "different review" }, { expected: "clear" }]) {
    b.finish(change);
    await assert.rejects(compareShadows(a.plan, b.plan));
  }
  for (const other of [await window("c", "clear", { ...item, input: "Changed" }), await window("d", "clear", item, "Third")]) {
    other.finish();
    await assert.rejects(compareShadows(a.plan, other.plan));
  }
});
