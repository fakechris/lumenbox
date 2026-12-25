/**
 * The usage report (INV-3563): one selection of facts, added up any way, always the same total; what is not known is
 * said; what a reader may not see is in the total and nowhere else.
 */

import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";
import { UsageLog, type UsageRecord } from "./usage.ts";
import { belowTurn, callsOf, DIMENSIONS, factsOf, HIDDEN, runsOfWork, treeOf, usageReport, type Dimension, type Filters, type Selection, type WorldNames } from "./usage-report.ts";
import type { UsageSource } from "./usage-source.ts";
import type { Rates } from "./spend.ts";

useTempDirCleanup();

const T0 = Date.parse("2026-12-20T10:00:00Z"), HOUR = 3_600_000, DAY = 24 * HOUR;
type Entry = Omit<UsageRecord, "seq" | "at">;

function call(tokens: number, source: UsageSource | undefined, more: Partial<Entry> = {}): Entry {
  return { kind: "turn", agentId: "ada", agentName: "Ada", conversation: "main", provider: "p", model: "m", round: 0, metering: "complete",
    inputTokens: tokens, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, ...(source ? { source } : {}), ...more };
}

const routine = (root: string, key = "ada:daily", at = "sched/daily"): { main: UsageSource; more: Partial<Entry> } =>
  ({ main: { origin: "routine", root, routine: key, role: "main" }, more: { conversation: at, turnId: `t-${root}` } });

/** The contract's own case: 40 + 10 at the top, 30 in a fork, and one Pi started inside the fork that calls a model twice. */
function theCase(log: UsageLog, root = "run-1", at = T0, started: Partial<UsageSource> = {}): void {
  const { main, more } = routine(root), top = { agentId: "ada", conversation: "sched/daily" };
  const fork: UsageSource = { origin: "routine", root, routine: "ada:daily", role: "fork", parent: top, ...started }, forkAt = `fork/${root}`;
  const pi: UsageSource = { root, role: "delegate", parent: { agentId: "ada", conversation: forkAt }, job: `job-${root}`, turn: `t-f-${root}`, step: "step-1" };
  log.record(call(40, main, more), new Date(at));
  log.record(call(10, main, { ...more, kind: "select" }), new Date(at + 1_000));
  log.record(call(30, fork, { conversation: forkAt, turnId: `t-f-${root}` }), new Date(at + 2_000));
  log.record(call(12, pi, { kind: "delegate", engine: "pi", conversation: forkAt }), new Date(at + 3_000));
  log.record(call(8, pi, { kind: "delegate", engine: "pi", conversation: forkAt, round: 1 }), new Date(at + 4_000));
}

const openWorld: WorldNames = { mayRead: () => true, find: () => undefined, forkParent: () => undefined, workName: ({ routine }) => routine && `Name of ${routine}` };
const fresh = () => new UsageLog(join(tempDir("usage-report-"), "usage.jsonl"));
const chosen = (more: Partial<Selection> = {}): Selection => ({ timeZone: "UTC", by: "when", filters: {}, ...more });
function read(log: UsageLog, { world = openWorld, rates, ...more }: Partial<Selection> & { world?: WorldNames; rates?: Rates; group?: Dimension } = {}) {
  const selection = chosen(more), { sums, rows } = log.everything(), facts = factsOf([...sums, ...rows], world, selection.by, rates);
  return { facts, selection, report: usageReport(facts, selection, more.group ?? "origin", world, rates !== undefined) };
}
const total = (rows: readonly { tokens: number }[]) => rows.reduce((all, row) => all + row.tokens, 0);

test("one routine run: 100 in all, whichever way it is cut, with the fork's own 30 told from the 50 under it", () => {
  const log = fresh();
  theCase(log);
  const { facts, selection, report } = read(log);
  assert.equal(report.totals.tokens, 100);
  assert.deepEqual([report.totals.works, report.totals.calls, report.linked.tokens], [1, 5, 100]);
  for (const group of DIMENSIONS) {
    const cut = read(log, { group }).report;
    assert.equal(total(cut.groups), 100, `grouped by ${group}`);
    assert.equal(total(cut.ranking), 100);
    assert.equal(cut.trend.points.reduce((all, point) => all + Object.values(point.origins).reduce((a, b) => a + b, 0), 0), 100);
  }

  const tree = treeOf(facts, selection, "run-1", false), by = Object.fromEntries(tree.nodes.map(node => [node.role, node]));
  assert.deepEqual([by.main!.own.tokens, by.main!.within.tokens], [50, 100]);
  assert.deepEqual([by.fork!.own.tokens, by.fork!.within.tokens, by.fork!.parent], [30, 50, by.main!.id]);
  assert.deepEqual([by.delegate!.own.tokens, by.delegate!.parent, by.delegate!.engine], [20, by.fork!.id, "pi"]);
  assert.deepEqual([by.delegate!.own.starts, by.delegate!.own.calls], [1, 2], "one Pi started, two calls made");
  // A fork that says which execution it is and which tool call started it (INV-3586) is counted exactly as one that does not.
  const named = fresh();
  theCase(named, "run-1", T0, { execution: "pw-1", turn: "t-run-1", step: "step-0" });
  const same = read(named);
  assert.deepEqual(treeOf(same.facts, same.selection, "run-1", false), tree);
  assert.deepEqual(same.report.totals, report.totals);

  const forkOwn = read(log, { filters: { origin: ["routine"], role: ["fork"], kind: ["turn"] } });
  assert.equal(forkOwn.report.totals.tokens, 30, "routine × fork itself × turn");
  assert.equal(treeOf(forkOwn.facts, forkOwn.selection, "run-1", false).totals.tokens, 30, "the tree stands in the same selection");

  const calls = callsOf(facts, selection, "run-1", by.delegate!.id, false).calls;
  assert.deepEqual(calls.map(one => [one.tokens, one.step]), [[8, "step-1"], [12, "step-1"]]);
});

test("two routines with one name are two pieces of work, and each keeps its runs", () => {
  const log = fresh();
  for (const [root, key, tokens] of [["r1", "ada:daily", 10], ["r2", "ada:daily", 30], ["r3", "bob:daily", 5]] as const) {
    const { main, more } = routine(root, key, `sched/${root}`);
    log.record(call(tokens, main, more), new Date(T0));
  }
  const { facts, selection, report } = read(log, { world: { ...openWorld, workName: () => "Daily" } });
  assert.deepEqual(report.ranking.map(row => [row.value, row.name, row.tokens, row.works]), [["routine:ada:daily", "Daily", 40, 2], ["routine:bob:daily", "Daily", 5, 1]]);
  assert.deepEqual(report.ranking[0]!.each, { median: 20, p90: 30, most: 30 });
  assert.deepEqual(runsOfWork(facts, selection, "routine:ada:daily", false).runs.map(run => run.tokens).sort(), [10, 30]);
});

test("engines started side by side from one turn are two starts under the same execution", () => {
  const log = fresh(), { main, more } = routine("r1"), parent = { agentId: "ada", conversation: "sched/daily" };
  log.record(call(1, main, more), new Date(T0));
  for (const [job, tokens] of [["j1", 5], ["j2", 7], ["j1", 5]] as const)
    log.record(call(tokens, { root: "r1", role: "delegate", parent, job }, { kind: "delegate", engine: "pi", conversation: "sched/daily" }), new Date(T0 + 1_000));
  const { facts, selection } = read(log), engines = treeOf(facts, selection, "r1", false).nodes.filter(node => node.role === "delegate");
  assert.deepEqual(engines.map(node => [node.id, node.own.tokens, node.own.calls]), [["job:j1", 10, 2], ["job:j2", 7, 1]]);
  assert.equal(read(log, { filters: { role: ["delegate"] } }).report.totals.starts, 2);
});

test("a request over midnight counts on both days as it happened, or whole on the day it began, and never twice", () => {
  const log = fresh(), source: UsageSource = { origin: "request", root: "ask-1", role: "main" }, midnight = Date.parse("2026-12-21T00:00:00Z");
  log.record(call(60, source, { turnId: "t1" }), new Date(midnight - HOUR));
  log.record(call(40, source, { turnId: "t2" }), new Date(midnight + HOUR));
  const of = (by: "when" | "work", from: number) => read(log, { by, from, to: from + DAY }).report.totals.tokens;
  assert.deepEqual([of("when", midnight - DAY), of("when", midnight)], [60, 40]);
  assert.deepEqual([of("work", midnight - DAY), of("work", midnight)], [100, 0]);
  assert.equal(read(log).report.totals.works, 1, "one request, whichever days it ran on");
});

test("a call that failed and was made again is two calls; one reported twice is one, also after a restart", () => {
  const path = join(tempDir("usage-report-"), "usage.jsonl"), { main, more } = routine("r1"), log = new UsageLog(path);
  log.record(call(0, main, { ...more, call: "c1", metering: "missing" }), new Date(T0));
  log.record(call(20, main, { ...more, call: "c2" }), new Date(T0 + 1));
  log.record(call(20, main, { ...more, call: "c2" }), new Date(T0 + 2));
  const again = new UsageLog(path);
  again.record(call(20, main, { ...more, call: "c2" }), new Date(T0 + DAY));
  const { totals } = read(again).report;
  assert.deepEqual([totals.calls, totals.tokens, totals.uncounted], [2, 20, 1]);
  // However many came after it: every row still in the detailed record is known by its id.
  const long = join(tempDir("usage-report-"), "usage.jsonl");
  writeFileSync(long, Array.from({ length: 6_000 }, (_, i) => JSON.stringify({ seq: i + 1, at: new Date(T0 + i).toISOString(), ...call(1, main, { ...more, call: `n${i}` }) })).join("\n") + "\n");
  const held = new UsageLog(long);
  held.record(call(1, main, { ...more, call: "n0" }), new Date(T0 + DAY));
  assert.equal(read(held).report.totals.calls, 6_000);
});

test("a result that comes after a restart still lands on its work: the row names it", () => {
  const path = join(tempDir("usage-report-"), "usage.jsonl"), { main, more } = routine("r1");
  new UsageLog(path).record(call(10, main, more), new Date(T0));
  const after = new UsageLog(path);
  after.record(call(4, { root: "r1", role: "delegate", parent: { agentId: "ada", conversation: "sched/daily" }, job: "j1" }, { kind: "delegate", conversation: "sched/daily" }), new Date(T0 + HOUR));
  assert.deepEqual(read(after).report.groups.map(row => [row.value, row.tokens]), [["routine", 14]]);
});

test("shared, unlinked, unmetered and broken links each show as what they are, and nothing is guessed from the clock", () => {
  const log = fresh(), { main, more } = routine("r1");
  log.record(call(10, main, more), new Date(T0));
  log.record(call(20, { origin: "shared", root: "ask-1", role: "main" }, { turnId: "t-s" }), new Date(T0));
  log.record(call(3, undefined, { kind: "memory" }), new Date(T0));
  log.record(call(2, undefined, { kind: "recap", conversation: "main" }), new Date(T0)); // where a whole conversation stands: no one request's
  log.record(call(5, undefined, { conversation: "sched/daily" }), new Date(T0 + 1)); // the same place, a millisecond later, and no word on whose it is
  log.record(call(7, { root: "r1", role: "fork" }, { conversation: "fork/lost" }), new Date(T0));
  log.record(call(0, { root: "r1", role: "delegate", job: "j8" }, { kind: "anomaly", anomaly: "unmetered_delegate", engine: "codex", metering: "missing" }), new Date(T0));
  const { facts, selection, report } = read(log);
  assert.deepEqual(Object.fromEntries(report.groups.map(row => [row.value, row.tokens])), { shared: 25, routine: 17, unlinked: 5 });
  assert.equal(report.linked.tokens, 42);
  // One turn took 40 for its request and then 10 for that request and another: the 10 is in the total, and in nobody's tree or calls.
  const turn = fresh(), at = { conversation: "main", turnId: "t-1" };
  turn.record(call(40, { origin: "request", root: "ask-1", role: "main" }, at), new Date(T0));
  turn.record(call(10, { origin: "shared", root: "ask-1", role: "main", routine: "ada:daily" }, at), new Date(T0 + 1));
  const both = read(turn), opened = treeOf(both.facts, both.selection, "ask-1", false), listed = callsOf(both.facts, both.selection, "ask-1", opened.nodes[0]!.id, false);
  assert.deepEqual([both.report.totals.tokens, opened.totals.tokens, listed.totals.tokens, total(listed.calls), listed.total], [50, 40, 40, 40, 1]);
  assert.deepEqual(both.report.ranking.map(row => [row.value, row.tokens]), [["root:ask-1", 40], ["origin:shared", 10]]);
  assert.deepEqual([report.totals.outside, report.totals.calls], [1, 6], "an engine outside the host is a start, not a call");
  const loose = treeOf(facts, selection, "r1", false).nodes.find(node => node.role === "fork");
  assert.equal(loose?.loose, true, "nobody recorded who forked it");
});

test("older rows are linked only by an id on record, and the report says how much was", () => {
  const log = fresh();
  log.record(call(10, undefined, { workId: "run-old", conversation: "sched/daily" }), new Date(T0));
  log.record(call(6, undefined, { workId: "nobody-knows" }), new Date(T0));
  const { report } = read(log, { world: { ...openWorld, find: root => (root === "run-old" ? { origin: "routine", routine: "ada:daily", mayRead: true } : undefined) } });
  assert.deepEqual(report.groups.map(row => [row.value, row.tokens]), [["routine", 10], ["unlinked", 6]]);
  assert.equal(report.linked.found, 10);
});

test("the hit rate is weighted by input and leaves out input nobody split; money says what no price covers", () => {
  const log = fresh(), { main, more } = routine("r1");
  log.record(call(10, main, { ...more, cacheReadTokens: 90 }), new Date(T0));
  log.record(call(300, main, { ...more, metering: "cache_unknown", model: "no-price" }), new Date(T0));
  const { totals, unpricedModels } = read(log, { rates: { m: { inputPerM: 1, outputPerM: 1, cacheReadPerM: 0.1 } } }).report;
  assert.equal(totals.hit, 0.9);
  assert.equal(totals.cacheUnknown, 300);
  assert.deepEqual(unpricedModels, ["no-price"]);
  assert.equal(totals.unpriced, 300);
  assert.equal(read(log).report.totals.money, undefined, "no price list, no money");
});

test("arms of an experiment and calls with no label stand apart and add up", () => {
  const log = fresh(), { main, more } = routine("r1");
  for (const [tokens, labels] of [[10, { env: "dev", experiment: "prompt", arm: "a" }], [20, { env: "dev", experiment: "prompt", arm: "b" }], [5, undefined]] as const)
    log.record(call(tokens, main, { ...more, ...(labels ? { labels } : {}) }), new Date(T0));
  assert.deepEqual(read(log, { group: "arm" }).report.groups.map(row => [row.value, row.tokens]), [["b", 20], ["a", 10], ["", 5]]);
  assert.equal(read(log, { filters: { arm: [""] } }).report.totals.tokens, 5);
});

test("what ran under a turn is read off the same chain as the tree: the same executions under the same parents, two levels down (INV-3591)", () => {
  const log = fresh(), root = "ask-9", top = { agentId: "ada", conversation: "main" }, at = (n: number) => new Date(T0 + n * 1_000);
  const under = (role: UsageSource["role"], parent: { agentId: string; conversation: string }, more: Partial<UsageSource>): UsageSource => ({ root, role, parent, ...more });
  log.record(call(40, { origin: "request", root, role: "main" }, { turnId: "t-1" }), at(0));
  log.record(call(9, under("colleague", top, { execution: "d-1", turn: "t-1", step: "s-1" }), { agentId: "bob", agentName: "Bob", conversation: "dm/ada", turnId: "t-b" }), at(1));
  log.record(call(30, under("fork", top, { execution: "f-1", turn: "t-1", step: "s-2" }), { conversation: "fork/f-1", turnId: "t-f1" }), at(2));
  log.record(call(7, under("fork", { agentId: "ada", conversation: "fork/f-1" }, { execution: "f-2", turn: "t-f1", step: "s-3" }), { conversation: "fork/f-2", turnId: "t-f2" }), at(3));
  log.record(call(12, under("delegate", { agentId: "ada", conversation: "fork/f-2" }, { job: "j-1", turn: "t-f2", step: "s-4" }), { kind: "delegate", engine: "pi", conversation: "fork/f-2" }), at(4));
  log.record(call(5, { origin: "request", root, role: "main" }, { turnId: "t-2" }), at(5));
  log.record(call(3, under("fork", top, { execution: "f-3", turn: "t-2", step: "s-5" }), { conversation: "fork/f-3", turnId: "t-f3" }), at(6));
  log.record(call(2, under("fork", top, {}), { conversation: "fork/old", turnId: "t-f4" }), at(7)); // a row from before the start was written down
  const { facts, selection } = read(log), tree = treeOf(facts, selection, root, false);
  const turn = (turnId: string, world = openWorld, receipts: string[] = []) => belowTurn(world === openWorld ? facts : read(log, { world }).facts, { ...top, turnId }, receipts);
  const first = turn("t-1"), second = turn("t-2");
  assert.deepEqual(first.children.map(one => [one.id, one.depth, one.role, one.tokens, one.started[0]?.execution, one.unplaced === true]), [
    ["at:bob/dm/ada", 0, "colleague", 9, "d-1", false], ["at:ada/fork/f-1", 0, "fork", 30, "f-1", false], ["at:ada/fork/f-2", 1, "fork", 7, "f-2", false], ["job:j-1", 2, "delegate", 12, "j-1", false],
    ["at:ada/fork/old", 0, "fork", 2, undefined, true],
  ], "each under the turn its record names; one with no turn on record says so");
  assert.deepEqual(second.children.map(one => [one.id, one.tokens, one.unplaced === true]), [["at:ada/fork/f-3", 3, false], ["at:ada/fork/old", 2, true]]);
  // The same executions, parents and figures as the tree, and between the turns nothing of the tree is left out.
  const nodes = new Map(tree.nodes.map(node => [node.id, node]));
  for (const one of [...first.children, ...second.children]) assert.deepEqual([one.parent, one.role, one.tokens], [nodes.get(one.id)?.parent, nodes.get(one.id)?.role, nodes.get(one.id)?.own.tokens], one.id);
  assert.deepEqual(new Set([...first.children, ...second.children].map(one => one.id)), new Set(tree.nodes.filter(node => node.role !== "main").map(node => node.id)));
  assert.deepEqual(belowTurn(facts, { agentId: "ada", conversation: "fork/f-1", turnId: "t-f1" }).children.map(one => [one.id, one.depth]), [["at:ada/fork/f-2", 0], ["job:j-1", 1]], "asked from the fork's own turn, what is under it");
  assert.deepEqual(turn("t-2", openWorld, ["f-1", "f-unknown"]).received, [{ execution: "f-1", id: "at:ada/fork/f-1" }], "a result it was handed is named by the execution on record, and one not on record is not");
  // A reader who may not read the colleague gets its figure and nothing else, here as in the tree.
  const world: WorldNames = { ...openWorld, mayRead: id => id !== "bob" }, hidden = turn("t-1", world);
  assert.deepEqual(hidden.children.filter(one => one.id === HIDDEN).map(one => [one.agent, one.tokens, one.started, one.conversation]), [[HIDDEN, 9, [], undefined]]);
  assert.doesNotMatch(JSON.stringify(hidden), /bob|dm\/ada|d-1/);
  assert.deepEqual(turn("t-1", { ...openWorld, mayRead: () => false }).children, [], "and one who may not read the turn gets nothing");
});

test("what a reader may not see is in the total and has no name, id, option, filter or tree; taking the right away does it at the next read", () => {
  const log = fresh(), secret: UsageSource = { origin: "request", root: "ask-secret", role: "main" };
  theCase(log);
  log.record(call(70, secret, { agentId: "bob-private", agentName: "Bob's own", conversation: "topic/salary", turnId: "t-b", box: "bobs-box" }), new Date(T0));
  log.record(call(9, { root: "run-1", role: "colleague", parent: { agentId: "ada", conversation: "sched/daily" } }, { agentId: "bob-private", agentName: "Bob's own", conversation: "dm/ada", turnId: "t-c" }), new Date(T0));
  let allowed = true;
  const world: WorldNames = { ...openWorld, mayRead: id => id !== "bob-private" || allowed, workName: ({ root, routine }) => `${root ?? routine}` };
  assert.match(JSON.stringify(read(log, { world }).report), /ask-secret/, "while they may, they see it");
  allowed = false;
  const everything = DIMENSIONS.map(group => read(log, { world, group }).report);
  const { facts, selection, report } = read(log, { world });
  assert.equal(report.totals.tokens, 179);
  const tree = treeOf(facts, selection, "run-1", false);
  assert.equal(tree.totals.tokens, 109, "a hidden colleague's part is still in the run");
  assert.equal(tree.nodes.find(node => node.id === HIDDEN)?.own.tokens, 9);
  assert.doesNotMatch(JSON.stringify([everything, tree]), /secret|bob|salary|dm\/ada/i);
  const probe = (filters: Filters) => read(log, { world, filters }).report.totals.tokens;
  assert.equal(probe({ agent: ["bob-private"] }) + probe({ work: ["root:ask-secret"] }) + probe({ box: ["bobs-box"] }), 0, "asking by name finds nothing");
  assert.deepEqual(treeOf(facts, selection, "ask-secret", false).nodes, []);
  assert.equal(callsOf(facts, selection, "run-1", "at:bob-private/dm/ada", false).total, 0);
  assert.equal(callsOf(facts, selection, "run-1", HIDDEN, false).total, 0);
});

test("a colleague's calls do not say whose the work is: only its own record or its main turn does, and with neither it has no name", () => {
  const log = fresh(), helped: UsageSource = { origin: "request", root: "ask-secret", role: "colleague", parent: { agentId: "bob-private", conversation: "topic/salary" } };
  log.record(call(9, helped, { conversation: "dm/bob", turnId: "t-c" }), new Date(T0)); // the main run left no row; Ada, who helped, is readable
  const seen = (mayRead: boolean | undefined, recorded = true) => {
    const world: WorldNames = { ...openWorld, mayRead: id => id !== "bob-private", workName: () => "Salary review",
      find: () => (recorded ? { origin: "request", ...(mayRead !== undefined ? { mayRead } : {}) } : undefined) };
    const { facts, selection, report } = read(log, { world });
    assert.equal(report.totals.tokens, 9, "the total never depends on it");
    return { text: JSON.stringify(report), nodes: treeOf(facts, selection, "ask-secret", false).nodes.length };
  };
  for (const hidden of [seen(false), seen(undefined), seen(undefined, false)]) {
    assert.doesNotMatch(hidden.text, /secret|salary/i);
    assert.equal(hidden.nodes, 0);
  }
  assert.match(seen(true).text, /Salary review/);
});

test("a list that is cut says how many there are and what the rest used", () => {
  const log = fresh();
  for (let i = 1; i <= 101; i++) { const { main, more } = routine(`r${i}`); log.record(call(i, main, more), new Date(T0 + i * 1_000)); }
  const { facts, selection, report } = read(log), list = runsOfWork(facts, selection, "routine:ada:daily", false);
  assert.deepEqual([list.total, list.runs.length, list.runsRest], [101, 100, { n: 1, tokens: 1 }]);
  assert.equal(total(list.runs) + list.runsRest.tokens, report.ranking[0]!.tokens);
});
