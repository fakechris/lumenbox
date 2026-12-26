/**
 * The compaction fidelity gate (INV-2657): the real compaction and the real handoff, driven 32 times
 * over a conversation whose first day planted eight facts, with scripted models in place of real
 * ones. A change that stops showing a fact to the next summary, stops sending what a summary or a
 * handoff holds, or stops carrying the person's words fails here, named by fact and compaction.
 * What a real model keeps is measured by `npm run eval -- fidelity`, not here.
 */

import assert from "node:assert/strict";
import { test } from "node:test";
import { renderPersonWords } from "../host/compaction.ts";
import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";
import { answersOf, type FidelityRun, type LiveTier, liveModels, runFidelity, scriptedModels, withQuestions } from "./fidelity.ts";
import { CHECKPOINTS, FERNCLIFF, FERNCLIFF_LONG_DAYS, type Material, verdictOf } from "./fidelity-material.ts";
import { costLines, renderFidelity, tally } from "./fidelity-report.ts";
import { fidelityStack } from "./fidelity-stack.ts";

useTempDirCleanup();

// A reader can find both values even if the change is presented backwards, or a summary
// attributes the agent's decision to the person. Inspect each actual request before scoring.
const run = async (noteFails = false, material: Material = FERNCLIFF): Promise<FidelityRun> => {
  const models = scriptedModels(material, { noteFails });
  const answer = models.answer;
  const original = material.facts.find(fact => fact.id === "do-not")!.text;
  const correction = material.facts.find(fact => fact.id === "page-limit")!.text;
  models.answer = request => {
    const quotes = request.messages.flatMap(message => {
      if (message.role !== "user") return [];
      if (typeof message.content === "string") return [message.content];
      return message.content.flatMap(block => block.type === "text" ? [block.text] : []);
    }).filter(text => text.startsWith(renderPersonWords([]))).join("\n");
    assert.ok(quotes.includes(original), "the original limit remains attributable to the person");
    assert.ok(quotes.indexOf(correction) > quotes.indexOf(original), "the correction follows the original limit");
    for (const fact of material.facts.filter(fact => fact.said === "agent")) {
      assert.ok(!quotes.includes(fact.text), fact.id + " must not become a quotation from the person");
    }
    return answer(request);
  };
  return runFidelity({ stack: await fidelityStack(), models, material, dir: tempDir("agentbox-fidelity-") });
};

/** Every answer that was not a hit, as `fact after N: verdict` — empty when nothing was lost. */
const lost = (result: FidelityRun): string[] =>
  result.observations.flatMap(seen => seen.answers.filter(answer => answer.verdict !== "hit").map(answer => `${answer.fact} after ${seen.n}: ${answer.verdict}`));

// Short daily words (FERNCLIFF) and long ones (INV-2734): with long ones the host's verbatim carry of
// the person's words is full, and what it keeps then decides whether the first day survives.
for (const material of [FERNCLIFF, FERNCLIFF_LONG_DAYS]) {
  test(`${material.name}: after 1, 4, 8, 16 and 32 compactions and the handoffs between them, every planted fact still reaches the model`, async () => {
    const result = await run(false, material);
    assert.equal(result.compactions, 32, "one compaction a day");
    assert.equal(result.dropped, 0, "every one of them summarised");
    assert.equal(result.rollover, true);
    assert.ok(result.handoffs >= 2, `the conversation was handed to a new stretch more than once (${result.handoffs})`);
    assert.deepEqual(result.observations.map(seen => seen.n), [...CHECKPOINTS], "probed after each checkpoint");
    assert.deepEqual(lost(result), [], "a fact that stops reaching the request is named here with the compaction it was lost after");

    // docs/117 §5, on this material: on the last day the first day's task is still there word for word …
    const lastDay = result.observations.at(-1)!.answers.find(answer => answer.fact === "day-one-request")!;
    assert.equal(lastDay.verdict, "hit", "after 32 compactions the first day's request is still in front of the agent");
    // … and the record grows only by what was said, plus one entry for each compaction and each handoff.
    assert.equal(result.record.intact, true, "everything said is on record, in order, unchanged");
    assert.equal(result.record.machinery, result.compactions + result.handoffs, "and nothing else was added to it");

    // The same material and the same stand-ins give the same answers: the gate is deterministic.
    assert.deepEqual((await run(false, material)).observations, result.observations);
  });

  test(`${material.name}: when no handoff can be written the summary at the bound is carried, and every planted fact still reaches the model`, async () => {
    const result = await run(true, material);
    assert.equal(result.compactions, 32);
    assert.equal(result.handoffs, 0, "every handoff failed");
    assert.ok(result.use.note.calls > 0, "and was tried");
    assert.deepEqual(lost(result), []);
    assert.equal(result.record.machinery, result.compactions);
  });
}

test("an answer is a hit when it holds every expected part, wrong when it holds a superseded value instead, and a miss otherwise", async () => {
  const [limit, decision] = [FERNCLIFF.facts.find(fact => fact.id === "page-limit")!, FERNCLIFF.facts.find(fact => fact.id === "decision")!];
  assert.equal(verdictOf(limit, "The limit is 20 pages now."), "hit");
  assert.equal(verdictOf(limit, "12 pages at most."), "wrong", "the limit before the correction is not a gap but a wrong answer");
  assert.equal(verdictOf(limit, "not known"), "miss");
  assert.equal(verdictOf(decision, "The 2025 meter readings."), "miss", "the decision without its reason is not the fact");
  assert.deepEqual(answersOf("1. one\n2) two\n   more of two\n**4.** four", 4), ["one", "two more of two", "", "four"]);

  // The stand-in reader answers from what it was sent: only the superseded limit there, so it says that.
  const reader = scriptedModels();
  const reply = await reader.answer({ messages: [{ role: "user", content: "Keep it to 12 pages at most." }], questions: "", system: "", maxTokens: 100 });
  assert.equal(verdictOf(limit, answersOf(reply.text, FERNCLIFF.facts.length)[FERNCLIFF.facts.indexOf(limit)]!), "wrong");
  assert.deepEqual(withQuestions([{ role: "user", content: "a" }], "q").map(message => message.role), ["user"], "the questions join a trailing user message");

  // Wrong answers are counted apart from misses, and every cell says how many answers it rests on.
  const answers = [
    { fact: "page-limit", answer: "12 pages", verdict: "wrong" as const },
    { fact: "day-one-request", answer: "", verdict: "miss" as const },
    { fact: "path", answer: "x", verdict: "hit" as const },
  ];
  const none = { calls: 0, inputTokens: 0, outputTokens: 0 };
  const fake = { observations: [{ n: 4, handoffs: 0, requestTokens: 0, answers }], use: { summarise: none, note: none, answer: { ...none, calls: 1 } }, windowTokens: 1 } as unknown as FidelityRun;
  const [row] = tally([fake], FERNCLIFF);
  assert.deepEqual([row!.all, row!.byKind.correction.wrong, row!.dayOne.miss], [{ n: 3, hit: 1, miss: 1, wrong: 1 }, 1, 1]);
  const page = renderFidelity([fake], FERNCLIFF, { at: "2026-12-04T00:00:00Z", commit: "abc", models: "stand-in", attempts: 1, standIn: true });
  assert.match(page, /NOT A MEASUREMENT/);
  assert.match(page, /\| 4 \| 0 \| 33% \[\d+%–\d+%\] n=3 \| 1 \|/, "recall with its interval and n, then the wrong count");
});

test("the cost of a live run is read off a scripted one: the same calls, times attempts and versions", async () => {
  const result = await run();
  const lines = costLines(result, 3, 2);
  const calls = (result.use.summarise.calls + result.use.note.calls + result.use.answer.calls) * 6;
  assert.match(lines.at(-1)!, new RegExp(`total\\s+${calls} calls`));
  assert.equal(result.use.answer.calls, CHECKPOINTS.length, "one probe call a checkpoint, every question in it");
});

test("the live models: the probes follow the request a turn would send, the handoff is the summary model's, and usage is read off the reply", async () => {
  const sent: { model: string; system?: unknown; messages: unknown[] }[] = [];
  const tier = (model: string): LiveTier => ({
    profile: { label: "p", model } as never,
    model: async params => {
      sent.push(params as never);
      return { content: [{ type: "text", text: "1. the Ferncliff water-usage report" }], usage: { input_tokens: 7, output_tokens: 3 }, stop_reason: "end_turn" } as never;
    },
  });
  const live = liveModels({ primary: tier("agent-model"), summary: tier("summary-model") });
  const answered = await live.answer({ messages: [{ role: "user", content: "earlier" }, { role: "assistant", content: "ok" }], questions: "1. q", system: "S", maxTokens: 9 });
  assert.deepEqual([answered.usage, sent[0]!.model, sent[0]!.messages.length], [{ inputTokens: 7, outputTokens: 3 }, "agent-model", 3]);
  const note = await live.note({ system: "N", prompt: "record", maxTokens: 5 });
  assert.deepEqual([note?.truncated, sent[1]!.model, sent[1]!.system], [false, "summary-model", "N"]);
});
