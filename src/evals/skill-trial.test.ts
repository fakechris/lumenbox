import assert from "node:assert/strict";
import test from "node:test";
import { planTrial, runTrial } from "./skill-trial.ts";

const files = { "SKILL.md": "Sort books by shelf.", "scripts/index.py": "never run this" };
const group = (to: string, ...items: string[]) => ({ to, items });
const examples = [
  { id: "d", family: "letters", split: "dev", input: "Sort B and A.", expected: [group("blue", "A", "B")] },
  { id: "h", family: "digits", split: "holdout", input: "Sort 1.", expected: [group("hidden", "1")] },
];
const data = { files, examples };
const answer = (value: unknown) => ({ text: JSON.stringify(value), model: "m", tokens: 3 });

test("a proposed instruction sees development failures only and must survive a fresh comparison", async () => {
  const trial = planTrial(data, "local/m");
  const prompts: string[] = [];
  const report = await runTrial(trial, trial.digest, async prompt => {
    prompts.push(prompt);
    assert.doesNotMatch(prompt, /never run this|hidden/);
    if (prompt.includes("Sort 1.")) return answer([group("hidden", "1")]);
    if (prompt.includes("Propose")) return answer({ instruction: "Combine letters." });
    return answer(prompt.includes("Combine letters.") ? [group("blue", "B", "A")] : []);
  });
  assert.equal(report.verdict, "review");
  assert.equal(prompts.length, trial.maxCalls);
  assert.equal(report.tokens, 3 * prompts.length);
  assert.notEqual(report.candidate, report.baseline);
  assert.equal(report.rows[0]?.change, "fixed");
  assert.equal(report.rows[1]?.change, "preserved");
  assert.equal(files["SKILL.md"], "Sort books by shelf.");
});

test("the same plan cannot authorize changed scripts, answers, or routes, and a fresh plan can run", async () => {
  const original = planTrial(data, "local/m");
  const script = planTrial({ files: { ...files, "scripts/index.py": "updated" }, examples }, "local/m");
  const rubric = planTrial({ files, examples: [examples[0], { ...examples[1], expected: [] }] }, "local/m");
  const ask = async () => answer([group("blue", "A", "B")]);
  for (const plan of [script, rubric, planTrial(data, "other/m")]) {
    let calls = 0;
    await assert.rejects(runTrial(plan, original.digest, () => { calls++; return ask(); }), /changed/);
    assert.equal(calls, 0);
    assert.equal((await runTrial(plan, plan.digest, ask)).verdict, "no-failure");
  }
  assert.throws(() => planTrial({ files, examples: [examples[0], { ...examples[1], family: "letters" }] }, "m"), /split/);
});

test("one improved task cannot compensate for a regression, an interruption or missing labels", async () => {
  for (const [failure, verdict] of [
    ["wrong-target", "reject"], ["duplicate", "reject"], ["missing", "reject"], ["invalid-output", "reject"],
    ["unlabelled", "incomplete"], ["unavailable", "incomplete"], ["model-changed", "incomplete"],
  ]) {
    const trial = planTrial({ files, examples: [
      examples[0], failure === "unlabelled" ? { ...examples[1], expected: null } : examples[1],
    ] }, "local/m");
    const result = await runTrial(trial, trial.digest, async prompt => {
      if (prompt.includes("Propose")) return answer({ instruction: "Combine letters." });
      const changed = prompt.includes("Combine letters.");
      if (!prompt.includes("Sort 1.")) return answer(changed ? [group("blue", "A", "B")] : []);
      if (!changed) return answer([group("hidden", "1")]);
      if (failure === "unavailable") throw new Error("offline");
      if (failure === "model-changed") return { ...answer([]), model: "other" };
      if (failure === "wrong-target") return answer([group("blue", "1")]);
      if (failure === "duplicate") return answer([group("hidden", "1", "1")]);
      if (failure === "invalid-output") return answer({ sent: true });
      return answer([]);
    });
    assert.equal(result.rows[1]?.after, failure);
    assert.equal(result.verdict, verdict);
    assert.equal(result.rows[1]?.before, failure === "unlabelled" ? "unlabelled" : "pass");
  }
});

test("a disappearing baseline failure, a lost item on a failed task and a failed development call cannot look like progress", async () => {
  const extra = { ...examples[0], id: "more", input: "Sort more letters." };
  const trial = planTrial({ files, examples: [...examples, extra] }, "local/m");
  for (const mode of ["unstable", "lost", "timeout"]) {
    let attempts = 0;
    const result = await runTrial(trial, trial.digest, async prompt => {
      if (prompt.includes("Propose")) return answer({ instruction: "Combine letters." });
      if (prompt.includes("Sort 1.")) return answer([group("hidden", "1")]);
      const changed = prompt.includes("Combine letters.");
      if (prompt.includes("Sort more")) {
        attempts++;
        if (mode === "timeout") throw new DOMException("sensitive text", "TimeoutError");
        if (mode === "lost" && changed) return answer([group("blue", "A")]);
        if (!changed && attempts === 2 && mode === "unstable") return answer([group("blue", "A", "B")]);
      }
      return answer(changed ? [group("blue", "A", "B")] : [group("blue", "A"), group("blue", "B")]);
    });
    assert.equal(result.verdict, mode === "lost" ? "reject" : "incomplete");
    assert.ok((mode === "lost" ? result.regressions : result.gaps).includes("more"));
    assert.doesNotMatch(JSON.stringify(result), /sensitive text/);
  }
});
