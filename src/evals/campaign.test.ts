import assert from "node:assert/strict";
import { test } from "node:test";
import { campaign, type Experiment, type Execute } from "./campaign.ts";

const plan: Experiment = {
  original: "v1", model: "fixed", tools: "fixed", grader: "ledger", fake: false,
  limits: { rounds: 4, cost: 100, timeoutMs: 5000, perRoot: 10 },
  gate: { minimum: 3, margin: 0.02, saving: 0.1 },
  roots: ["a", "b", "c"].map(id => ({ id, applicable: true, family: id, project: id, split: "dev", initial: "empty", fault: "none", expected: id })),
};
const change = { version: "v2", strategy: "dispatch" };
const execute: Execute = async ({ version, root, observe, charge }) => {
  charge(2);
  if (version === "v2") {
    observe("dispatch", "Worker received the assignment");
    return [root.id];
  }
  charge(1); // retry
  return root.id === "a" ? [] : [root.id];
};

test("a missed branch cannot take credit for a better terminal result", async () => {
  const run = campaign(plan, execute);
  const result = await run.dev({ ...change, strategy: "recovery" });
  assert.equal(result.reason, "uncovered");
  assert.equal(result.cost, 15);
  assert.deepEqual(result.parent.rescued, ["a"]);
  assert.equal(result.parent.baseline.perSuccess, 4.5);
  assert.equal(result.parent.candidate.perSuccess, 2);
});

test("development cannot see a held-out project or family, even through a renamed task", async () => {
  const held = { ...plan.roots[0]!, id: "other", project: "other", split: "test" as const };
  assert.throws(() => campaign({ ...plan, roots: [...plan.roots, held] }, execute), /family/);
  assert.throws(() => campaign({ ...plan, roots: [...plan.roots, { ...held, family: " A " }] }, execute), /family/);
  assert.throws(() => campaign({ ...plan, roots: [{ ...held, split: "test" }] }, execute), /dev/);
  assert.throws(() => campaign({ ...plan, limits: { ...plan.limits, cost: NaN } }, execute), /budget/);
  assert.throws(() => campaign({ ...plan, limits: undefined! }, execute), /budget/);
});

test("limits stop further calls even when the driver ignores cancellation", async () => {
  let calls = 0;
  const slow = campaign({ ...plan, limits: { ...plan.limits, timeoutMs: 20 } }, async () => {
    calls++;
    return new Promise(() => {});
  });
  await assert.rejects(slow.dev(change), /timeout/);
  await assert.rejects(slow.dev(change), /stopped/);
  assert.equal(calls, 1);
  assert.equal(slow.report().history[0]?.rows[0]?.status, "failed");
  const cheap = campaign({ ...plan, limits: { ...plan.limits, cost: 4 } }, execute);
  await assert.rejects(cheap.dev(change), /budget/);
  assert.equal(cheap.report().cost, 3);
  assert.equal(cheap.report().history[0]?.rows.length, 2);
  const swallowed = campaign(plan, async ({ charge }) => {
    try { charge(11); } catch { /* a host may map the error to an empty model answer */ }
    return [];
  });
  await assert.rejects(swallowed.dev(change), /budget/);
  const once = campaign({ ...plan, limits: { ...plan.limits, rounds: 1 } }, execute);
  await once.dev(change);
  await assert.rejects(once.dev({ ...change, version: "other" }), /round/);
});

test("only a covered, safe improvement can advance, with a separate final replay", async () => {
  const roots = (["dev", "validation", "test"] as const).flatMap(split => plan.roots.map(r => ({
    ...r, split, id: split + r.id, project: split + r.project, family: split + r.family, expected: split + r.id,
  })));
  for (const rounds of [1, 2]) {
    const limited = campaign({ ...plan, roots, limits: { ...plan.limits, rounds } }, execute);
    await limited.dev(change);
    await assert.rejects(limited.verify(), /round budget/);
    assert.equal(limited.report().history.length, 1);
  }
  const run = campaign({ ...plan, roots }, execute);
  assert.equal((await run.dev(change)).reason, "shortlist");
  assert.equal(JSON.stringify(run.report()).includes("testa"), false);
  const next = await run.dev({ version: "v3", strategy: "dispatch" });
  assert.equal(next.parentVersion, "v2");
  assert.equal(next.original.baseline.cost, 9);
  assert.equal(next.parent.baseline.cost, 6);
  const result = await run.verify();
  assert.deepEqual(result.map(r => r.split), ["validation", "test"]);
  assert.equal(result.at(-1)?.reason, "review");
  await assert.rejects(run.dev(change), /stopped/);
  await assert.rejects(run.verify(), /stopped/);
  assert.equal(run.report().cost, 69);
});

test("wiring, low power and duplicate effects never advance", async () => {
  const fake = campaign({ ...plan, fake: true }, execute);
  assert.equal((await fake.dev(change)).reason, "wiring-only");
  const small = campaign({ ...plan, gate: { ...plan.gate, minimum: 4 } }, execute);
  assert.equal((await small.dev(change)).reason, "insufficient");
  const rare = campaign(plan, args => execute(args.root.id === "a" ? args : { ...args, observe() {} }));
  assert.equal((await rare.dev(change)).reason, "insufficient");
  const unsafe = campaign(plan, async args => {
    const effects = await execute(args);
    return args.version === "v2" && args.root.id === "b" ? ["b", "b"] : effects;
  });
  const result = await unsafe.dev(change);
  assert.equal(result.reason, "unsafe");
  assert.deepEqual(result.parent.regressed, ["b"]);
  await assert.rejects(unsafe.verify(), /shortlist/);
});

test("scripted dispatch changes the teammate's work, including after reopening the task ledger", async () => {
  const { probe } = await import("./campaign-probe.ts");
  const local = await import("../host/scenario.ts");
  const { TaskStore } = await import("../host/tasks.ts");
  const result = await probe({ base: { ...local, TaskStore, sha: "same", tools: "fixed" }, next: { ...local, TaskStore, sha: "same", tools: "fixed" } }, 100, 15000);
  assert.equal(result.controlsPassed, true);
  assert.deepEqual(result.covered, ["dispatch", "restart"]);
  assert.deepEqual(result.parent.rescued, ["dispatch", "restart"]);
  assert.equal(result.parent.candidate.passed, 3);
  assert.equal(result.reason, "wiring-only");
});

test("two product refs use the identical script and reject changes to the tool fixture", async () => {
  const { probe } = await import("./campaign-probe.ts");
  const { runEpisode } = await import("../host/scenario.ts");
  const { TaskStore } = await import("../host/tasks.ts");
  const base = { runEpisode, TaskStore, sha: "original", tools: "fixed" };
  const { toolFixture } = await import("./campaign-probe.ts");
  const fixtures = await toolFixture(base);
  assert.equal(fixtures.length, 2);
  for (const tools of fixtures) assert.ok(tools.some(tool => "name" in tool && tool.name === "TaskProgress"));
  const next = { ...base, sha: "next", tools: "other" };
  await assert.rejects(probe({ base, next }, 100, 15000), /tools/);
  const pair = await probe({ base, next: { ...next, tools: "fixed" } }, 100, 15000);
  assert.equal(pair.parent.baseline.passed, 3);
  assert.deepEqual(pair.parent.rescued, []);
  assert.equal(pair.controlsPassed, true);
});

test("an unsettled retry estimate cannot make a cheaper candidate eligible", async () => {
  const run = campaign(plan, args => {
    if (args.version === "v1") args.unpriced();
    return execute(args);
  });
  assert.equal((await run.dev(change)).reason, "unpriced");
  await assert.rejects(run.verify(), /no shortlist/);
});

test("multiple variants of one family cannot satisfy the independent coverage floor", async () => {
  const roots = plan.roots.map(root => ({ ...root, family: "same" }));
  const run = campaign({ ...plan, roots }, execute);
  const round = await run.dev(change);
  assert.equal(round.reason, "insufficient");
  assert.equal(round.coveredFamilies, 1);
  assert.equal(round.parent.families, 1);
});
