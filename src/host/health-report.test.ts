/** One selection of facts, added up: every part agrees with its total, and a name the reader may not read is nowhere (docs/136). */

import assert from "node:assert/strict";
import { test } from "node:test";
import { sumCalls } from "./call-history.ts";
import type { TurnFact, WaitFact } from "./health-records.ts";
import { healthReport, NOT_OFFERED, type HealthFacts, type HealthNames } from "./health-report.ts";
import { HIDDEN } from "./usage-report.ts";

const DAY = 86_400_000, T0 = Date.parse("2026-12-10T00:00:00+08:00");
const turn = (day: number, end: TurnFact["end"], more: Partial<TurnFact> = {}): TurnFact => ({ at: T0 + day * DAY + 3_600_000, agentId: "ada", end, ms: 60_000, ...more });
const call = (id: string, day: number, more = {}, end: object | null = { status: "completed", firstTextMs: 900, durationMs: 4_000 }, tools: [string | undefined, string | undefined][] = []) => [
  { id, at: T0 + day * DAY + 3_600_000, agentId: "ada", provider: "p", model: "m", ...more }, ...(end ? [{ id, result: end }] : []),
  ...tools.map(([name, status], i) => ({ id, tool: { use: `${id}${i}`, ...(name ? { name } : {}), ...(status ? { status, ms: 50 } : {}) } })),
];
const wait = (end: WaitFact["end"], more: Partial<WaitFact> = {}): WaitFact => ({ at: T0 + 1, agentId: "ada", kind: "approval", end, ...(end === "waiting" ? {} : { ms: 60_000 }), ...more });
const facts = (more: Partial<HealthFacts> = {}): HealthFacts => ({ turns: [], calls: [], tools: [], waits: [], runs: [], ...more });
const names: HealthNames = { all: true, mayRead: () => true, ownTool: name => name === "bash", routineName: key => (key === "digest" ? "Morning digest" : undefined) };
const window = { from: T0, to: T0 + 7 * DAY, timeZone: "Asia/Shanghai" };

test("the days add up to the turns, a day with none is there, and a day belongs to the reader's own clock", () => {
  const late = T0 + 2 * DAY - 1_000; // still the 11th in Shanghai, and the 11th's afternoon in UTC
  const got = healthReport(facts({ turns: [turn(0, "finished"), turn(0, "failed", { why: "timeout" }), turn(1, "stopped", { why: "person", at: late }), turn(3, "unknown", { ms: undefined }), turn(3, "running", { ms: undefined }), turn(-1, "failed"), turn(7, "failed")] }), window, names);
  assert.deepEqual(got.trend.points.slice(0, 4).map(point => [point.at, point.finished, point.stopped, point.failed, point.unknown]),
    [["2026-12-10", 1, 0, 1, 0], ["2026-12-11", 0, 1, 0, 0], ["2026-12-12", 0, 0, 0, 0], ["2026-12-13", 0, 0, 0, 2]]);
  assert.equal(got.trend.points.reduce((all, point) => all + point.finished + point.stopped + point.failed + point.unknown, 0), got.turns.total);
  assert.deepEqual([got.turns.total, got.turns.time.n], [5, 3], "what has no end is in the total and in no time");
  assert.deepEqual(got.why, [{ end: "failed", why: "timeout", n: 1 }, { end: "stopped", why: "person", n: 1 }]);
});

test("a rate speaks only of what is known: refused, not run and never answered tools are listed, not failures", () => {
  const { calls, tools } = sumCalls([...call("1", 0, {}, null, [["bash", "ok"], ["bash", "failed"], ["bash", "refused"], ["bash", "waiting"], ["bash", "not_run"], ["bash", undefined], ["bash", "unknown"], [undefined, "failed"]]),
    ...call("2", 0, {}, { status: "timeout", durationMs: 9 }), ...call("3", 0, {}, { status: "cancelled", durationMs: 9 }), ...call("4", 1), ...call("5", 1, { purpose: "review" }, { status: "failed", durationMs: 1 })]);
  const got = healthReport(facts({ calls, tools }), window, names), bash = got.tools.rows.find(row => row.tool === "bash")!;
  assert.deepEqual([bash.calls, bash.failed, bash.refused, bash.asked, bash.notRun, bash.unknown, bash.rate], [7, 1, 1, 1, 1, 2, 0.5]);
  assert.equal(got.tools.rows.reduce((all, row) => all + row.calls, 0), got.tools.all.calls);
  assert.ok(got.tools.rows.some(row => row.tool === NOT_OFFERED));
  assert.deepEqual([got.calls.calls, got.calls.failed, got.calls.cancelled, got.calls.unknown, got.calls.rate], [4, 1, 1, 1, 0.5], "a review beside a turn is not the turn's");
  assert.deepEqual([got.trend.points[0]!.firstText.n, got.trend.points[1]!.firstText.n], [0, 1], "a day without a first text has none, not zero seconds");
  const none = healthReport(facts(), window, names);
  assert.deepEqual([none.tools.all.rate, none.calls.rate, none.turns.time.typical], [undefined, undefined, undefined], "and nothing on record is no rate at all");
});

test("the time a person took is the answered ones'; what nobody answered is counted, not timed", () => {
  const got = healthReport(facts({ waits: [wait("answered"), wait("refused"), wait("expired", { ms: 3_600_000 }), wait("waiting"), wait("answered", { kind: "secret", ms: 1_000 })] }), window, names).waits;
  assert.deepEqual([got.all.total, got.all.time.n, got.all.expired, got.all.waiting], [5, 3, 1, 1]);
  assert.deepEqual(got.rows.map(row => [row.kind, row.total]), [["approval", 4], ["secret", 1]]);
});

test("a routine's runs are done, partial or failed; a window it did not run in is no run", () => {
  const run = (outcome: HealthFacts["runs"][number]["outcome"]) => ({ at: T0 + 1, routine: "digest", agentId: "ada", outcome, ms: 5_000 });
  const [row] = healthReport(facts({ runs: (["done", "noop", "partial", "failed", "blocked", "unreported", "interrupted", "skipped", "unchanged", "observed"] as const).map<HealthFacts["runs"][number]>(run).concat({ ...run("skipped"), windows: 24 }) }), window, names).routines.rows;
  assert.deepEqual([row!.name, row!.runs, row!.done, row!.partial, row!.failed, row!.blocked, row!.unknown, row!.skipped, row!.time.n], ["Morning digest", 7, 2, 1, 1, 1, 2, 25, 7]);
});

test("what a reader may not read stays in every total and loses its names; a connector's tool is such a name, LumenBox's own is not", () => {
  const { calls, tools } = sumCalls([...call("1", 0, { agentId: "bob" }, null, [["bash", "ok"], ["search_payroll", "failed"]]), ...call("2", 0, {}, null, [["bash", "ok"]])]);
  const all = facts({ turns: [turn(0, "finished"), turn(0, "failed", { agentId: "bob", why: "auth" })], calls, tools, waits: [wait("answered", { agentId: "bob" })],
    runs: [{ at: T0 + 1, routine: "payroll", agentId: "bob", outcome: "failed" }, { at: T0 + 1, routine: "orphan-payroll", outcome: "done" }] });
  const reader: HealthNames = { ...names, all: false, mayRead: id => id === "ada", routineName: key => `The ${key}` }, got = healthReport(all, window, reader);
  assert.deepEqual([got.turns.total, got.calls.calls, got.tools.all.calls, got.waits.all.total, got.routines.all.runs], [2, 2, 3, 1, 2]);
  assert.doesNotMatch(JSON.stringify(got), /bob|payroll/);
  assert.deepEqual(got.tools.rows.map(row => [row.tool, row.calls]), [["bash", 2], [HIDDEN, 1]]);
  assert.deepEqual(got.agents, [{ value: "ada", turns: 1 }, { value: HIDDEN, turns: 1 }]);
  const asked = healthReport(all, { ...window, agent: "bob" }, reader);
  assert.deepEqual([asked.turns.total, asked.tools.all.calls, asked.gone], [0, 0, true], "asking by an id somebody has finds nothing");
  assert.equal(healthReport(all, { ...window, agent: "ada" }, reader).gone, undefined);
  assert.equal(healthReport(facts(), { ...window, agent: "ada" }, reader).gone, undefined, "an agent with nothing in the window is still the one that was asked for");
  assert.equal(healthReport(facts(), { ...window, agent: "ada" }, { ...reader, all: true }).gone, undefined);
  assert.match(JSON.stringify(healthReport(all, window, { ...reader, all: true })), /search_payroll.*The payroll/, "who reads everything reads it all");
});
