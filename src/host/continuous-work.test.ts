/** What a Goal's budget does under continuous running (INV-3001): told once and goes on; elsewhere it stops as before. */

import { test } from "node:test";
import assert from "node:assert/strict";
import { goalBudgetOnlyAlerts, goalLimitAlerts } from "./continuous-work.ts";
import { SpendLimits } from "./spend-limits.ts";

const lines = (organisation: boolean, told: string[]) => new SpendLimits({ alertsOnly: () => organisation, ledger: () => [], rates: () => ({}), nameOf: id => id,
  notify: text => told.push(text), log: () => {}, isPaused: () => false, pause: async () => {}, resume: async () => {} });

test("a Goal over its budget only alerts for an organisation agent, once a day; a personal one, an agent on stopping lines and no agent all stop", () => {
  const told: string[] = [];
  const org = lines(true, told);
  assert.equal(goalBudgetOnlyAlerts(org, "ada", "t-1", 100), true);
  assert.equal(goalLimitAlerts(() => org)({ id: "t-1", assigneeId: "ada" }, "budget", 100), true);
  assert.equal(told.length, 1, "said once");
  assert.equal(goalBudgetOnlyAlerts(org, undefined, "t-1", 100), false);
  org.setOperating("ada", "stops");
  assert.equal(goalBudgetOnlyAlerts(org, "ada", "t-1", 100), false);
  assert.equal(goalBudgetOnlyAlerts(lines(false, told), "ada", "t-1", 100), false);
  assert.equal(goalBudgetOnlyAlerts(undefined, "ada", "t-1", 100), false);
  assert.equal(told.length, 1);
});

test("past the round limit a continuous run goes on while its plan moves, tells the admins every tenth fresh turn, and stops after three flat ones; others keep the old count (INV-3002)", async () => {
  const { ContinuousRun, FLAT_SLICES } = await import("./continuous-work.ts");
  const told: string[] = [];
  const moving = (n: number) => [{ signatures: ["bash:a"], stateHash: `s${n}` }, { signatures: ["bash:b"], stateHash: `s${n + 1}` }];
  const flat = [{ signatures: ["bash:a"], stateHash: "same" }, { signatures: ["bash:b"], stateHash: "same" }];
  const run = new ContinuousRun(lines(true, told), "ada", "Ada");
  for (let next = 1; next <= 12; next++) assert.deepEqual(run.atRoundLimit(true, moving(next), next, 400)?.cap, Number.POSITIVE_INFINITY);
  assert.equal(told.length, 1, "one alert at the tenth");
  assert.match(told[0]!, /fresh turn 10 of one piece of work \(4000 rounds\)/);
  for (let n = 1; n < FLAT_SLICES; n++) assert.equal(run.atRoundLimit(true, flat, 12 + n, 400)?.stuck, undefined);
  const stuck = run.atRoundLimit(true, flat, 15, 400);
  assert.equal(stuck?.cap, 0);
  assert.match(stuck?.note ?? "", /3 fresh turns in a row/);
  assert.equal(new ContinuousRun(lines(false, told), "ada", "Ada").atRoundLimit(true, moving(1), 4, 400), undefined, "a personal install keeps three");
  assert.equal(run.atRoundLimit(false, moving(1), 4, 400), undefined, "a turn that was not progressing ends as before");
});

test("a Goal past its continuation count or active time goes on for a continuous agent, told once a day (INV-3002)", () => {
  const told: string[] = [];
  const ask = goalLimitAlerts(() => lines(true, told));
  assert.equal(ask({ id: "t-1", assigneeId: "ada" }, "continuations"), true);
  assert.equal(ask({ id: "t-1", assigneeId: "ada" }, "deadline"), true);
  assert.equal(goalLimitAlerts(() => lines(false, told))({ id: "t-1", assigneeId: "ada" }, "continuations"), false);
  assert.equal(told.length, 2);
  assert.match(told[0]!, /past its usual number of continuations/);
});
