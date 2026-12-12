/** What a Goal's budget does under continuous running (INV-3001): told once and goes on; elsewhere it stops as before. */

import { test } from "node:test";
import assert from "node:assert/strict";
import { goalBudgetAlerts, goalBudgetOnlyAlerts } from "./continuous-work.ts";
import { SpendLimits } from "./spend-limits.ts";

const lines = (organisation: boolean, told: string[]) => new SpendLimits({ alertsOnly: () => organisation, ledger: () => [], rates: () => ({}), nameOf: id => id,
  notify: text => told.push(text), log: () => {}, isPaused: () => false, pause: async () => {}, resume: async () => {} });

test("a Goal over its budget only alerts for an organisation agent, once a day; a personal one, an agent on stopping lines and no agent all stop", () => {
  const told: string[] = [];
  const org = lines(true, told);
  assert.equal(goalBudgetOnlyAlerts(org, "ada", "t-1", 100), true);
  assert.equal(goalBudgetAlerts(() => org)({ id: "t-1", assigneeId: "ada" }, 100), true);
  assert.equal(told.length, 1, "said once");
  assert.equal(goalBudgetOnlyAlerts(org, undefined, "t-1", 100), false);
  org.setOperating("ada", "stops");
  assert.equal(goalBudgetOnlyAlerts(org, "ada", "t-1", 100), false);
  assert.equal(goalBudgetOnlyAlerts(lines(false, told), "ada", "t-1", 100), false);
  assert.equal(goalBudgetOnlyAlerts(undefined, "ada", "t-1", 100), false);
  assert.equal(told.length, 1);
});
