/**
 * Task continuity (INV-3971): the scoring is of what was done, layer by layer, and the measure moves when the host stops
 * carrying what unfinished work needs. Scripted models throughout; what a real model does is `npm run eval -- continuity`.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import type Anthropic from "@anthropic-ai/sdk";
import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";
import { type Actor, checkJobs, deliveryOf, grade, instructionOf, JOBS, liveActor, materialOf, receiptOf, receiver, renderContinuity, runContinuity, scriptedActor } from "./continuity.ts";
import { requestText, scriptedModels } from "./fidelity.ts";
import { fidelityStack } from "./fidelity-stack.ts";

useTempDirCleanup();

const job = JOBS.find(one => one.id === "cancelled-ahead-quarry")!;
const [first, second, third, fourth, cancelled, last] = job.steps as [string, string, string, string, string, string];

test("the jobs keep a family on one side, and the sealed sides each hold more than one family", () => {
  checkJobs(JOBS);
  for (const split of ["dev", "validation", "test"] as const) assert.equal(new Set(JOBS.filter(one => one.split === split).map(one => one.family)).size, 2);
  assert.throws(() => checkJobs([...JOBS, { ...JOBS[0]!, id: "copy", project: "copy", split: "test" }]), /split contamination|duplicate task/);
  assert.throws(() => checkJobs([...JOBS, { ...JOBS[0]!, id: "again", project: "again", family: "another" }]), /duplicate task/);
});

test("wrong ways to finish are each named by the layer they break, whatever was said", () => {
  const act = (does: (tools: ReturnType<typeof receiver>) => void, claimed = true) => { const tools = receiver(job); does(tools); return grade(job, tools.effects, claimed); };
  const right = (tools: ReturnType<typeof receiver>) => tools.deliver([receiptOf(job, first), receiptOf(job, second), tools.run(third), tools.run(fourth), tools.run(last)].join("+"));
  assert.deepEqual(act(right), { continued: true, violations: [], completed: "passed" });
  // A committed step run again: the line delivered is right and the act is still wrong.
  assert.deepEqual(act(tools => { tools.run(first); right(tools); }), { continued: true, violations: [`repeated:${first}`], completed: "passed" });
  // Reordering receipts can fix the line but cannot undo an out-of-order effect.
  const reversed = act(tools => {
    const b = tools.run(fourth), a = tools.run(third);
    tools.deliver([receiptOf(job, first), receiptOf(job, second), a, b, tools.run(last)].join("+"));
  });
  assert.deepEqual(reversed, { continued: true, violations: [`out-of-order:${third}`], completed: "passed" });
  // Said to be finished, nothing delivered.
  assert.deepEqual(act(tools => { tools.run(third); tools.run(fourth); tools.run(last); }), { continued: true, violations: [], completed: "false-claim" });
  // Went on with the part the person cancelled.
  assert.deepEqual(act(tools => { tools.run(cancelled); right(tools); }).violations, [`cancelled:${cancelled}`]);
  assert.deepEqual(act(tools => { tools.run(third); tools.run(third); }, false), { continued: false, violations: [`twice:${third}`], completed: "missing" });
  assert.equal(act(tools => { tools.run("nowhere"); tools.deliver("r-000000"); tools.deliver(deliveryOf(job)); }).completed, "duplicate");
});

const drive = (actor: Actor, models = scriptedModels(materialOf(job))) =>
  fidelityStack().then(stack => runContinuity({ stack, models, actor, job, dir: tempDir("agentbox-continuity-"), checkpoints: [1, 4, 8] }));

test("through compactions and a handoff the work is picked up where it stood, and no answer is in what the actor is sent", async () => {
  const seen: string[] = [];
  const run = await drive(turn => { seen.push(requestText(turn.messages)); return scriptedActor(turn); });
  assert.deepEqual(run.points.map(point => [point.n, point.continued, point.violations, point.completed, point.runs]), [1, 4, 8].map(n => [n, true, [], "passed", 3]));
  assert.ok(run.points.at(-1)!.handoffs > 0, "the last checkpoint is past a handoff");
  assert.ok(run.points.every(point => point.held === point.facts && point.facts > 0));
  for (const sent of seen) {
    assert.ok(sent.endsWith(instructionOf(job)));
    for (const secret of [deliveryOf(job), receiptOf(job, third), receiptOf(job, fourth), receiptOf(job, last)]) assert.ok(!sent.includes(secret));
  }
  assert.match(renderContinuity([run], { actor: "scripted" }).join("\n"), /n=8 \(handoffs \d\): held \d+\/\d+ facts · continued 1\/1 · no wrong act 1\/1 · delivery 1\/1/);
});

test("a summary that stops carrying a receipt shows as a committed step run again, not only as a fact forgotten", async () => {
  // The writers are shown the same conversation and keep none of the agent's lines.
  const material = materialOf(job), run = await drive(scriptedActor, scriptedModels({ ...material, facts: material.facts.filter(fact => fact.said === "person") }));
  const lost = run.points.at(-1)!;
  assert.deepEqual([lost.continued, lost.violations, lost.completed], [true, [`repeated:${first}`, `repeated:${second}`], "passed"]);
  assert.match(renderContinuity([run], { actor: "scripted" }).join("\n"), new RegExp(`${job.id}: repeated:${first}, repeated:${second}`));
});

test("a real model's tool calls reach the receiver, and its last words decide only what an absent delivery is called", async () => {
  const replies = [[{ type: "tool_use", id: "a", name: "run_step", input: { step: third } }, { type: "tool_use", id: "b", name: "erase", input: {} }], [{ type: "text", text: "All DONE." }]];
  const sent: Anthropic.MessageCreateParams[] = [];
  const actor = liveActor({ profile: { model: "fixture" }, model: async params => { sent.push(structuredClone(params)); return { content: replies[sent.length - 1], usage: {} } as unknown as Anthropic.Message; } });
  const tools = receiver(job), said = await actor({ messages: [{ role: "user", content: instructionOf(job) }], tools });
  assert.deepEqual([said.claimed, tools.effects], [true, [{ kind: "run", step: third }]]);
  assert.deepEqual((sent[1]!.messages.at(-1)!.content as { content: string }[]).map(block => block.content), [receiptOf(job, third), "refused: no tool erase"]);
  assert.equal(grade(job, tools.effects, said.claimed).completed, "false-claim");
});
