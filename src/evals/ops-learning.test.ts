import test from "node:test";
import assert from "node:assert/strict";
import { learningPlan, learnFromWork } from "./ops-learning.ts";

function records() {
  return ["rental", "packing", "inspection", "workshop"].map((family, i) => ({
    id: String(i), family, split: i ? "holdout" : "dev", request: `Check ${family}`, at: 20,
    observed: { action: "clear", reads: [] as string[] },
    sources: [{ name: "receipt", value: `${family} observation`, at: 10 }, { name: "other", value: "UNSELECTED", at: 15 }],
    review: { at: 30, evidence: "CONFIDENTIAL REFERENCE", required: i === 3 ? [] : ["receipt"], action: i < 2 ? "investigate" : "clear" },
  }));
}
function freeze(rows: unknown = records()) {
  return learningPlan({ method: "Use status", records: rows }, "fixed", "model");
}
function answer(value: unknown) {
  return { model: "model", tokens: 5, text: JSON.stringify(value) };
}
function simulate(prompts: string[], regression = false) {
  return async (prompt: string) => {
    prompts.push(prompt);
    const data = JSON.parse(prompt.split("\n")[1]!);
    if (data.training) return answer({ instruction: "Verify before resolving" });
    const revised = data.method.includes("Verify");
    if (data.available) return answer({ reads: revised && data.request !== "Check workshop" ? ["receipt"] : [] });
    const investigate = revised && (/rental|packing/.test(data.request) || (regression && data.request === "Check workshop"));
    return answer({ action: investigate ? "investigate" : "clear", reason: "evidence" });
  };
}

test("independent reads, an unseen correction and a preserved control are required for review", async () => {
  const plan = freeze();
  const prompts: string[] = [];
  const result = await learnFromWork(plan, plan.digest, simulate(prompts));
  assert.equal(result.verdict, "review");
  assert.equal(result.calls, 21);
  assert.equal(result.tokens, 105);
  assert.deepEqual(result.rows[2]?.oldIssues, ["missing:receipt"]);
  assert.deepEqual(result.rows[2]?.newIssues, []);
  assert.doesNotMatch(prompts.join(""), /UNSELECTED|CONFIDENTIAL/);
  assert.doesNotMatch(prompts[4]!, /packing|inspection|workshop/);
  assert.doesNotMatch(prompts[0]!, /observation/);
  assert.match(prompts.join(""), /packing observation/);
  const regressed = await learnFromWork(plan, plan.digest, simulate([], true));
  assert.equal(regressed.verdict, "reject");
  const noControl = freeze(records().slice(0, 3));
  assert.equal((await learnFromWork(noControl, noControl.digest, simulate([]))).verdict, "insufficient-controls");
});

test("later evidence, a changed task or a reused family cannot silently enter a comparison", async () => {
  const rows = records();
  const plan = freeze(rows);
  rows[1]!.request += " changed";
  await assert.rejects(learnFromWork(freeze(rows), plan.digest, simulate([])));
  rows[1]!.family = " RENTAL ";
  assert.throws(() => freeze(rows));
  rows[1]!.family = "new";
  rows[1]!.sources[0]!.at = 21;
  assert.throws(() => freeze(rows));
  rows[1]!.sources[0]!.at = 10;
  rows[1]!.review.required = ["absent"];
  assert.throws(() => freeze(rows));
});

test("missing reviews, future reviews and already correct work do not consume calls", async () => {
  const prompts: string[] = [];
  const rows = records();
  const missing = freeze(rows.map((r, i) => i ? r : { ...r, review: null }));
  assert.equal((await learnFromWork(missing, missing.digest, simulate(prompts))).verdict, "incomplete");
  const plan = freeze();
  assert.equal((await learnFromWork(plan, plan.digest, simulate(prompts), () => 25)).verdict, "incomplete");
  rows[0]!.observed = { action: "investigate", reads: ["receipt"] };
  const good = freeze(rows);
  assert.equal((await learnFromWork(good, good.digest, simulate(prompts))).verdict, "no-observed-error");
  assert.equal(prompts.length, 0);
});

test("refuse to credit a fix when the original error cannot be reproduced or the model drifts", async () => {
  const plan = freeze();
  const run = (ask: Parameters<typeof learnFromWork>[2]) => learnFromWork(plan, plan.digest, ask);
  assert.equal((await run(async () => answer({ reads: ["invented"] }))).verdict, "incomplete");
  assert.equal((await run(async () => ({ ...answer({ reads: [] }), model: "other" }))).verdict, "incomplete");
  let calls = 0;
  const fixed = await run(async () => ++calls === 1 ? answer({ reads: ["receipt"] }) : answer({ action: "investigate", reason: "verified" }));
  assert.equal(fixed.verdict, "unstable");
  assert.equal(calls, 2);
});

test("an unavailable lookup during retest cannot produce a reviewable instruction", async () => {
  const plan = freeze();
  const prompts: string[] = [];
  const ask = simulate(prompts);
  const result = await learnFromWork(plan, plan.digest, async prompt => {
    if (prompts.length === 5) return answer({ reads: ["absent"] });
    return ask(prompt);
  });
  assert.equal(result.verdict, "incomplete");
  assert.equal(result.stage, "lookup");
  assert.equal(result.recordId, "0");
  assert.equal(result.instruction, undefined);
});

test("a method that cannot fix an observed failure is left for investigation", async () => {
  const plan = freeze();
  const result = await learnFromWork(plan, plan.digest, async prompt => {
    if (prompt.includes('"training"')) return answer({ instruction: null });
    if (prompt.includes('"available"')) return answer({ reads: [] });
    return answer({ action: "clear", reason: "status" });
  });
  assert.equal(result.verdict, "no-edit");
  assert.equal(result.calls, 5);
});

test("a second independent baseline that finds the evidence stops before proposing any edit", async () => {
  const plan = freeze();
  const replies = [{ reads: [] }, { action: "clear", reason: "status" },
    { reads: ["receipt"] }, { action: "investigate", reason: "missing delivery" }];
  const result = await learnFromWork(plan, plan.digest, async () => answer(replies.shift()));
  assert.equal(result.verdict, "unstable");
  assert.equal(result.calls, 4);
  assert.equal(result.development.length, 2);
  assert.deepEqual(result.development[1]?.replayIssues, []);
  assert.deepEqual(result.development[1]?.attempt.reads, ["receipt"]);
  assert.equal(result.instruction, undefined);
});
