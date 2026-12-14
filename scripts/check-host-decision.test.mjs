import assert from "node:assert/strict";
import { test } from "node:test";
import { checkDecision } from "./check-host-decision.mjs";

test("a case label, key order and intervening rows cannot distinguish identical observations", () => {
  assert.throws(() => checkDecision([
    { case: "local", facts: { input: "xyz", active: true }, required: "permit" },
    { case: "stopped", facts: { input: "xyz", active: false }, required: "refuse" },
    { case: "new implementation", facts: { active: true, input: "xyz" }, required: "refuse" },
  ]), /local.*new implementation/);
});

test("the same authority decision survives an unrelated change of implementation", () => {
  const cases = [];
  for (const stopped of [false, true]) for (const granted of [false, true]) {
    for (const version of [1, 2]) cases.push({ case: `version ${version}`, facts: { stopped, granted }, required: stopped || !granted ? "refuse" : "permit" });
  }
  assert.match(checkDecision(cases), /8 cases, 4 distinct/);
});

test("reject incomplete comparisons instead of treating absent facts as observations", () => {
  const yes = { case: "yes", facts: { approved: true }, required: "permit" };
  const no = { case: "no", facts: {}, required: "refuse" };
  assert.throws(() => checkDecision([yes, no]), /same observations/);
  assert.throws(() => checkDecision([yes, yes]), /both sides/);
  assert.throws(() => checkDecision([yes, { ...no, facts: { approved: null } }]), /scalar/);
  assert.throws(() => checkDecision([yes]), /at least two/);
});
