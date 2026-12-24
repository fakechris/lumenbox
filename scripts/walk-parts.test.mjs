import assert from "node:assert/strict";
import { test } from "node:test";
import { aggregateParts, LANGS, walkGroups } from "./lib/walk-parts.mjs";
import { STEPS } from "./lib/walk-steps.mjs";

const names = STEPS.map(step => step.name);
const summary = index => {
  const steps = walkGroups(STEPS, { index, total: 2 }).flatMap(([group]) => group);
  return { part: { index, total: 2 }, failed: 0, walked: LANGS.flatMap(lang => steps.map(step => ({ lang, step: step.name, outcome: "ok" }))) };
};
const problems = parts => aggregateParts(names, parts).problems.join("\n");

test("the two parts of the real walk are the whole walk, each step once in each language", () => {
  const result = aggregateParts(names, [summary(1), summary(2)]);
  assert.deepEqual(result.problems, []);
  assert.equal(result.walked, names.length * 2);
});

test("without a part every step is walked, the main conversation unbroken and in its order", () => {
  const [[main], ...others] = walkGroups(STEPS);
  const [[first]] = walkGroups(STEPS, { index: 1, total: 2 }), [[second]] = walkGroups(STEPS, { index: 2, total: 2 });
  assert.deepEqual([...first, ...second], main);
  assert.equal(main.length + others.flatMap(([group]) => group).length, STEPS.length);
});

test("a step no part walked fails, also when only one language missed it", () => {
  const second = summary(2), [gone] = second.walked.splice(3, 1);
  assert.equal(problems([summary(1), second]), `walked in no part: ${gone.lang} ${gone.step}`);
});

test("a step walked twice fails", () => {
  const first = summary(1), second = summary(2);
  second.walked.push(first.walked[0]);
  assert.match(problems([first, second]), /walked more than once \(parts 1, 2\): zh /);
});

test("a step that is not ok, a failure, and a part missing or reported twice each fail", () => {
  // Each on its own, with the part's own count of failures at 0: the count is not what says a step went well.
  for (const outcome of ["skipped", "failed", "something else", undefined]) {
    const first = summary(1); first.walked[0].outcome = outcome;
    assert.equal(problems([first, summary(2)]), `${outcome ?? "no outcome"}, not ok: zh ${first.walked[0].step}`);
  }
  assert.match(problems([{ ...summary(1), failed: 1 }, summary(2)]), /part 1\/2 had 1 failure/);
  assert.match(problems([summary(1)]), /part 2\/2 reported 0 times/);
  assert.match(problems([summary(1), summary(2), summary(2)]), /part 2\/2 reported 2 times/);
});

test("a walk with no place to cut, or two, is refused rather than walked in part", () => {
  const bare = STEPS.map(({ partStart: _cut, ...step }) => step);
  assert.throws(() => walkGroups(bare, { index: 1, total: 2 }), /not 0/);
  assert.throws(() => walkGroups(STEPS, { index: 1, total: 3 }), /2 parts, not 3/);
});
