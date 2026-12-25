/** Compaction adds old rows up instead of dropping them, and counts each once however it is interrupted (INV-3563). */

import assert from "node:assert/strict";
import { appendFileSync, copyFileSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";
import type { UsageRecord } from "./usage.ts";
import { applyConfigEnv, reapplyConfigEnv } from "../config.ts";

useTempDirCleanup();
// Read once, when usage.ts loads.
process.env.AGENTBOX_USAGE_COMPACT_AT = "20";
process.env.AGENTBOX_USAGE_KEEP = "5";
const { UsageLog } = await import("./usage.ts"), { UsageHistory, sumUsage } = await import("./usage-history.ts");
type Log = InstanceType<typeof UsageLog>;

const T0 = Date.parse("2026-12-01T00:00:00Z");
const row = (i: number): Omit<UsageRecord, "seq" | "at"> => ({ kind: "turn", agentId: "ada", agentName: "Ada", conversation: "main", turnId: `t${i % 3}`, provider: "p", model: "m",
  round: i, metering: i % 4 === 0 ? "cache_unknown" : "complete", inputTokens: i, outputTokens: 1, cacheReadTokens: 2, cacheWriteTokens: 0, source: { origin: "request", root: "ask", role: "main" } });
function counted(log: Log) {
  const { sums, rows, cut } = log.everything();
  return { calls: sums.reduce((all, one) => all + one.calls, 0) + rows.length, input: [...sums, ...rows].reduce((all, one) => all + one.inputTokens, 0), rows: rows.length, cut };
}
const DAY = 86_400_000;
/** Runs with the limits on single calls set, and puts back what was there. */
function withDetail<T>(set: { days?: string; mb?: string }, run: () => T): T {
  const names = { AGENTBOX_DETAIL_DAYS: set.days, AGENTBOX_DETAIL_MAX_MB: set.mb }, was = Object.keys(names).map(name => process.env[name]);
  for (const [name, value] of Object.entries(names)) if (value === undefined) delete process.env[name]; else process.env[name] = value;
  try { return run(); } finally { Object.keys(names).forEach((name, i) => { if (was[i] === undefined) delete process.env[name]; else process.env[name] = was[i]; }); }
}
const filled = (path: string, n: number) => { const log = new UsageLog(path); for (let i = 1; i <= n; i++) log.record(row(i), new Date(T0 + i * 60_000)); return log; };

test("a ledger past its limit keeps every token: the old rows as sums, the latest as calls", () => {
  const path = join(tempDir("usage-history-"), "usage.jsonl"), log = filled(path, 60);
  const got = counted(log);
  assert.deepEqual([got.calls, got.input, got.cut], [60, 1830, false]);
  assert.ok(readFileSync(path, "utf8").trim().split("\n").length <= 20, "the ledger was cut");
  assert.deepEqual(counted(new UsageLog(path)), got, "and a restart reads the same");
  // With no single calls kept, what was cut reads as sums: the same totals from fewer rows.
  const bare = withDetail({ days: "0" }, () => { const none = filled(join(tempDir("usage-history-"), "usage.jsonl"), 60); return { ...counted(none), sums: none.everything().sums }; });
  assert.deepEqual([bare.calls, bare.input, bare.cut], [60, 1830, false]);
  assert.ok(bare.rows <= 20, `only the ledger's own rows are single calls (${bare.rows})`);
  const { sums } = bare;
  assert.ok(sums.every(one => one.source?.root === "ask"), "a sum still says whose work it was");
  assert.ok(sums.some(one => !one.known.read) === false, "a count that was reported stays reported");
  assert.ok(sums.some(one => !one.known.write), "and one that was not stays unknown");
});

test("a call reported again is known for as long as its row is kept, also after a restart", () => {
  const path = join(tempDir("usage-history-"), "usage.jsonl"), log = new UsageLog(path), at = (i: number) => new Date(T0 + i * 60_000);
  for (let i = 1; i <= 60; i++) log.record({ ...row(i), call: `c${i}` }, at(i));
  const kept = readFileSync(path, "utf8").trim().split("\n").map(line => (JSON.parse(line) as UsageRecord).call!), before = counted(log);
  for (const one of [log, new UsageLog(path)]) for (const id of kept) one.record({ ...row(1), call: id }, at(61));
  assert.deepEqual(counted(new UsageLog(path)), before);
});

test("a host stopped between keeping the sums and cutting the ledger counts nothing twice", () => {
  const dir = tempDir("usage-history-"), path = join(dir, "usage.jsonl"), log = filled(path, 20), before = join(dir, "before");
  copyFileSync(path, before);
  log.record(row(21), new Date(T0 + 21 * 60_000)); // compacts
  const last = readFileSync(path, "utf8").trim().split("\n").at(-1)!;
  copyFileSync(before, path); // the cut never reached the disk; the sums did
  appendFileSync(path, `${last}\n`);
  assert.deepEqual([counted(new UsageLog(path)).calls, counted(new UsageLog(path)).input], [21, 231]);
});

test("when the sums cannot be written, no row is dropped", () => {
  const dir = tempDir("usage-history-"), path = join(dir, "usage.jsonl");
  mkdirSync(`${path}.history.jsonl`); // a directory where the file should be
  const warned: string[] = [], log = new UsageLog(path, message => warned.push(message));
  for (let i = 1; i <= 30; i++) log.record(row(i), new Date(T0 + i * 60_000));
  assert.equal(readFileSync(path, "utf8").trim().split("\n").length, 30);
  assert.ok(warned.length > 0, "and it is said");
  assert.equal(log.everything().damaged, true);
  rmSync(`${path}.history.jsonl`, { recursive: true });
  assert.equal(counted(new UsageLog(path)).calls, 30);
});

test("single calls are kept thirty days and up to a size; past either only the sum is left, and every total stays what it was (INV-3589)", () => {
  const path = join(tempDir("usage-history-"), "usage.jsonl"), now = T0 + 100 * DAY;
  let clock = now;
  const log = new UsageLog(path, () => {}, () => clock), calls = (rows: readonly { call?: string }[]) => rows.map(one => one.call);
  for (let i = 1; i <= 21; i++) log.record({ ...row(i), call: `old${i}` }, new Date(now - 31 * DAY + i)); // the 21st compacts: 16 rows of 31 days ago are set aside
  for (let i = 22; i <= 37; i++) log.record({ ...row(i), call: `new${i}` }, new Date(now - 29 * DAY + i)); // and again: the last 5 of those and 11 of 29 days ago
  const all = { calls: 37, input: 37 * 38 / 2 }, read = () => { const got = log.everything(); return { ...got, counted: counted(log) }; };
  const first = read();
  assert.deepEqual([first.counted.calls, first.counted.input], [all.calls, all.input]);
  assert.equal(first.sums.reduce((n, one) => n + one.calls, 0), 16, "the batch that ended 31 days ago is a sum");
  assert.ok(calls(first.rows).includes("new22") && !calls(first.rows).includes("old1"), "the one that ended 29 days ago is still call by call");
  assert.equal(first.detailFrom, new Date(now - 31 * DAY + 17).toISOString(), "and the record says where single calls start");
  // A reader that shows calls only from a later moment gets the older batch as its sum: the same total, less to read.
  const later = log.everything(now - DAY);
  assert.deepEqual([later.rows.length, later.sums.reduce((n, one) => n + one.calls, 0), later.detailFrom], [5, 32, first.detailFrom]);
  // The history has a size of its own and lets its oldest sums go. Rows still kept are read all the same (review of #1730).
  const young = join(tempDir("usage-history-"), "usage.jsonl"), fresh = new UsageLog(young, () => {}, () => clock);
  for (let i = 1; i <= 37; i++) fresh.record({ ...row(i), call: `c${i}` }, new Date(now - (i <= 21 ? 20 : 10) * DAY + i));
  const whole = fresh.everything(), sumsFile = `${young}.history.jsonl`, [, lastBatch] = readFileSync(sumsFile, "utf8").trim().split("\n");
  writeFileSync(sumsFile, `${lastBatch}\n`); // what trimming leaves: the newer half
  const trimmed = fresh.everything();
  assert.deepEqual([calls(trimmed.rows), trimmed.sums, trimmed.cut], [calls(whole.rows), [], false], "all 37, call by call, from the first");
  // A reader of the last days does not open the older piece: with that file unreadable it gets the same answer.
  const [older] = readdirSync(`${young}.detail`).sort();
  writeFileSync(join(`${young}.detail`, older!), "not a row\n");
  const recent = fresh.everything(now - 15 * DAY);
  assert.deepEqual([calls(recent.rows), recent.cut], [calls(whole.rows).slice(16), false], "the calls of its days, and the record still starts at the first");
  assert.deepEqual([fresh.everything().rows.length, fresh.everything().cut], [21, true], "read whole, a piece that cannot be read is not half used and the record says it is cut");
  // Two days on, that batch is past thirty days as well.
  clock = now + 2 * DAY;
  const second = read();
  assert.deepEqual([second.counted.calls, second.counted.input, second.rows.length], [all.calls, all.input, 5]);
  // A day count set in config.json is the one used, though this module loaded first, and a save is followed (INV-3404).
  clock = now;
  const config = (env: Record<string, string>) => ({ activityLimit: 5, env }), was = [process.env.AGENTBOX_HOME, process.env.AGENTBOX_DETAIL_DAYS, process.env.AGENTBOX_DETAIL_MAX_MB];
  try {
    delete process.env.AGENTBOX_DETAIL_DAYS; delete process.env.AGENTBOX_DETAIL_MAX_MB;
    process.env.AGENTBOX_HOME = tempDir("usage-history-config-");
    applyConfigEnv(config({ AGENTBOX_DETAIL_DAYS: "7" }));
    assert.equal(new UsageLog(path, () => {}, () => clock).everything().rows.length, 5, "seven days: the batch of 29 days ago is a sum");
    reapplyConfigEnv(config({ AGENTBOX_DETAIL_DAYS: "40" }));
    assert.ok(calls(new UsageLog(path, () => {}, () => clock).everything().rows).includes("new22"), "forty: call by call again, reading with a shorter time removed nothing");
    // The room: half a megabyte in all, a quarter for this record. More rows than fit, and the oldest pieces go.
    reapplyConfigEnv(config({ AGENTBOX_DETAIL_DAYS: "40", AGENTBOX_DETAIL_MAX_MB: "0.01" }));
    const tight = new UsageLog(path, () => {}, () => clock), pieces = () => readdirSync(`${path}.detail`).map(name => statSync(join(`${path}.detail`, name)).size);
    for (let i = 38; i <= 400; i++) tight.record({ ...row(i), call: `more${i}` }, new Date(now - DAY + i));
    const room = 0.01 * 1024 * 1024 / 2, sizes = pieces(), kept = tight.everything();
    assert.ok(sizes.reduce((a, b) => a + b, 0) <= room && sizes.length > 0, `the pieces fit the room (${sizes.join(", ")} in ${room})`);
    assert.ok(!calls(kept.rows).includes("new22") && calls(kept.rows).includes("more400"), "the oldest went first");
    assert.deepEqual([counted(tight).calls, counted(tight).input], [400, 400 * 401 / 2]);
  } finally {
    reapplyConfigEnv(config({}));
    ["AGENTBOX_HOME", "AGENTBOX_DETAIL_DAYS", "AGENTBOX_DETAIL_MAX_MB"].forEach((name, i) => { if (was[i] === undefined) delete process.env[name]; else process.env[name] = was[i]; });
  }
});

test("when the single calls cannot be set aside, or their sum cannot be written, no row is dropped", () => {
  const dir = tempDir("usage-history-"), path = join(dir, "usage.jsonl"), now = T0 + 10 * DAY;
  writeFileSync(`${path}.detail`, "a file where the directory should be");
  const warned: string[] = [], log = new UsageLog(path, message => warned.push(message), () => now);
  for (let i = 1; i <= 30; i++) log.record(row(i), new Date(T0 + i * 60_000));
  assert.equal(readFileSync(path, "utf8").trim().split("\n").length, 30);
  assert.ok(warned.length > 0, "and it is said");
  rmSync(`${path}.detail`);
  mkdirSync(`${path}.history.jsonl`); // now the pieces can be written and the sums cannot
  const next = new UsageLog(path, () => {}, () => now);
  for (let i = 31; i <= 40; i++) next.record(row(i), new Date(T0 + i * 60_000));
  assert.equal(readFileSync(path, "utf8").trim().split("\n").length, 40);
  // A piece whose sum was never written, as a host stopped between the two leaves it: it copies rows still in the ledger, and is not read as well.
  mkdirSync(`${path}.detail`);
  writeFileSync(join(`${path}.detail`, `${now}-1-25-${T0}.jsonl`), readFileSync(path, "utf8").split("\n").slice(0, 25).join("\n") + "\n");
  assert.deepEqual([counted(next).calls, counted(next).rows], [40, 40]);
  rmSync(`${path}.history.jsonl`, { recursive: true });
  const last = new UsageLog(path, () => {}, () => now);
  for (let i = 41; i <= 60; i++) last.record(row(i), new Date(T0 + i * 60_000));
  assert.deepEqual([counted(last).calls, counted(last).input, counted(last).rows], [60, 1830, 60], "once both can be written each call is there once");
});

test("the history has a limit too: the oldest goes, and the report says the record is cut", () => {
  const path = join(tempDir("usage-history-"), "h.jsonl"), history = new UsageHistory(path, 2_000);
  for (let i = 1; i <= 40; i++) history.keep([{ ...row(i), seq: i, at: new Date(T0 + i * 3_600_000).toISOString() }]);
  assert.ok(statSync(path).size <= 2_500);
  const { from, covered } = history.read();
  assert.ok(from! > 1);
  assert.equal(covered, 40);
});

test("calls are only added together when they agree on everything a report can group by", () => {
  const at = new Date(T0).toISOString(), one = { ...row(1), seq: 1, at };
  const sums = sumUsage([one, { ...one, seq: 2, round: 9 }, { ...one, seq: 3, model: "other" }, { ...one, seq: 4, labels: { arm: "b" } }, { ...one, seq: 5, at: new Date(T0 + 16 * 60_000).toISOString() },
    { ...one, seq: 6, rejection: { status: 429, message: "slow down" } as never }]);
  assert.deepEqual(sums.map(sum => sum.calls), [2, 1, 1, 1]);
});
