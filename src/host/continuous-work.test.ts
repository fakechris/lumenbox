/** What a Goal's budget does under continuous running (INV-3001): told once and goes on; elsewhere it stops as before. */

import { test } from "node:test";
import assert from "node:assert/strict";
import { goalBudgetOnlyAlerts, goalLimitAlerts } from "./continuous-work.ts";
import { SpendLimits } from "./spend-limits.ts";

const lines = (organisation: boolean, told: string[]) => new SpendLimits({ alertsOnly: () => organisation, ledger: () => [], rates: () => ({}), nameOf: id => id,
  notify: text => told.push(text), log: () => {}, isPaused: () => false, pause: async () => {}, resume: async () => {} });

test("a Goal alerts by default on both installations and observes explicit stopping lines", () => {
  const told: string[] = [];
  const org = lines(true, told);
  assert.equal(goalBudgetOnlyAlerts(org, "ada", "t-1", 100), true);
  assert.equal(goalLimitAlerts(() => org)({ id: "t-1", assigneeId: "ada" }, "budget", 100), true);
  assert.equal(told.length, 1, "said once");
  assert.equal(goalBudgetOnlyAlerts(org, undefined, "t-1", 100), false);
  org.setOperating("ada", "stops");
  assert.equal(goalBudgetOnlyAlerts(org, "ada", "t-1", 100), false);
  const personal = lines(false, told);
  assert.equal(goalBudgetOnlyAlerts(personal, "ada", "t-1", 100), true);
  personal.setBudgetMode("ada", "stop");
  assert.equal(goalBudgetOnlyAlerts(personal, "ada", "t-1", 100), false);
  assert.equal(goalBudgetOnlyAlerts(undefined, "ada", "t-1", 100), false);
  assert.equal(told.length, 2);
});

test("past the round limit a continuous run goes on while it brings back anything new, with or without a todo list; three flat fresh turns stop it; the long run is said once (INV-3002)", async () => {
  const { ContinuousRun, FLAT_SLICES } = await import("./continuous-work.ts");
  const told: string[] = [];
  // New calls or new execution statuses with the todo list never touched: progress.
  const fresh = (n: number) => [{ signatures: [`bash:${n}`], stateHash: "same", resultHash: `r${n}` }];
  const sameCallNewStatus = (n: number) => [{ signatures: ["bash:poll"], stateHash: "same", statuses: [`bash:poll:${n}`] }];
  const replayed = [{ signatures: ["bash:poll"], stateHash: "same", statuses: ["bash:poll:2"] }]; // seen at fresh turn 2
  const run = new ContinuousRun(lines(true, told), "ada", "Ada");
  for (let next = 1; next <= 12; next++) assert.equal(run.atRoundLimit(true, next % 2 ? fresh(next) : sameCallNewStatus(next), next, 400)?.cap, Number.POSITIVE_INFINITY);
  assert.equal(told.length, 1, "one alert for the long run, not one per fresh turn");
  assert.doesNotMatch(told.join(" "), /making progress/i);
  assert.match(told[0]!, /more than 1200 rounds/);
  for (let n = 1; n < FLAT_SLICES; n++) assert.equal(run.atRoundLimit(true, replayed, 12 + n, 400)?.stuck, undefined);
  const stuck = run.atRoundLimit(true, replayed, 15, 400);
  assert.equal(stuck?.cap, 0);
  assert.doesNotMatch(told.join(" "), /making progress|no outcome/i);
  assert.match(stuck?.note ?? "", /3 fresh turns in a row[\s\S]*plan and todo list unchanged/);
  const moved = new ContinuousRun(lines(true, told), "bob", "Bob");
  moved.atRoundLimit(true, replayed, 1, 400);
  for (let n = 2; n < 6; n++) assert.equal(moved.atRoundLimit(true, [{ ...replayed[0]!, stateHash: `plan ${n}` }], n, 400)?.stuck, undefined, "a moving plan counts too");
  assert.equal(new ContinuousRun(lines(false, told), "ada", "Ada").atRoundLimit(true, fresh(1), 4, 400), undefined, "a personal install keeps three");
  assert.equal(run.atRoundLimit(false, fresh(1), 4, 400), undefined, "a turn that was not progressing ends as before");
});

test("a Goal past its continuation count or active time goes on for a continuous agent, told once a day (INV-3002)", () => {
  const told: string[] = [];
  const ask = goalLimitAlerts(() => lines(true, told));
  assert.equal(ask({ id: "t-1", assigneeId: "ada" }, "continuations"), true);
  assert.equal(ask({ id: "t-1", assigneeId: "ada" }, "deadline"), true);
  assert.equal(goalLimitAlerts(() => lines(false, told))({ id: "t-1", assigneeId: "ada" }, "continuations"), false);
  assert.equal(told.length, 2);
  assert.doesNotMatch(told.join(" "), /making progress/i);
  assert.match(told[0]!, /past its usual number of continuations/);
});

test("a continuous agent's own work keeps its tools on a turn's last round, so it goes on in a fresh turn; a Goal and a personal agent's last round is for saying where it is (INV-3004)", async () => {
  const { ContinuousRun } = await import("./continuous-work.ts");
  const told: string[] = [];
  assert.equal(new ContinuousRun(lines(true, told), "ada", "Ada").lastRoundForDelivery(false), false);
  assert.equal(new ContinuousRun(lines(true, told), "ada", "Ada").lastRoundForDelivery(true), true, "a Goal's continuation is the loop's, not the turn's");
  assert.equal(new ContinuousRun(lines(false, told), "ada", "Ada").lastRoundForDelivery(false), true);
  assert.equal(new ContinuousRun(undefined, "ada", "Ada").lastRoundForDelivery(false), true);
});

test("INV-3012: rolling history still detects a stall after 50,000 marks and accepts new execution statuses", async () => {
  const { ContinuousRun, FLAT_SLICES } = await import("./continuous-work.ts");
  const run = new ContinuousRun(lines(true, []), "ada", "Ada");
  for (let i = 0; i < 125; i++) {
    const slice = Array.from({ length: 400 }, (_, j) => ({ signatures: ["op" + (400 * i + j)], stateHash: "fixed" }));
    assert.equal(run.atRoundLimit(true, slice, i + 1, 400)?.cap, Infinity);
  }
  const step = (n: number, status: string) => run.atRoundLimit(true, [{ signatures: ["poll", "check"], stateHash: "fixed", statuses: ["poll:" + status], resultHash: "clock:" + n }], n, 400);
  for (let i = 126; i <= 140; i++) assert.equal(step(i, String(i))?.cap, Infinity);
  for (let i = 1; i < FLAT_SLICES; i++) assert.equal(step(140 + i, "140")?.cap, Infinity);
  assert.equal(step(140 + FLAT_SLICES, "140")?.stuck, true);
});
