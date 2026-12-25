/** Compaction adds old rows up instead of dropping them, and counts each once however it is interrupted (INV-3563). */

import assert from "node:assert/strict";
import { appendFileSync, copyFileSync, mkdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";
import type { UsageRecord } from "./usage.ts";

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
const filled = (path: string, n: number) => { const log = new UsageLog(path); for (let i = 1; i <= n; i++) log.record(row(i), new Date(T0 + i * 60_000)); return log; };

test("a ledger past its limit keeps every token: the old rows as sums, the latest as calls", () => {
  const path = join(tempDir("usage-history-"), "usage.jsonl"), log = filled(path, 60);
  const got = counted(log);
  assert.deepEqual([got.calls, got.input, got.cut], [60, 1830, false]);
  assert.ok(got.rows <= 20, `the ledger was cut (${got.rows})`);
  assert.deepEqual(counted(new UsageLog(path)), got, "and a restart reads the same");
  const { sums } = log.everything();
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
