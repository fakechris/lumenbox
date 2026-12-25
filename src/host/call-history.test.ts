/** Rotation adds the older calls up instead of dropping them, and counts each once however it is interrupted (docs/136). */

import assert from "node:assert/strict";
import fs, { appendFileSync, copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmdirSync, statSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import { test } from "node:test";
import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";
import { CallHistory, sumCalls, type CallSums } from "./call-history.ts";
import { ModelCalls } from "./model-calls.ts";

useTempDirCleanup();

const scope = { agentId: "ada", conversation: "main", turnId: "T", workId: "W", executionId: "E", attempt: 1, round: 0, continuation: 0, model: "m", provider: "p" };
/** Calls with a known mix: every third fails, every fifth never ends, each asks for one tool, every fourth of which fails. */
function run(log: ModelCalls, from: number, to: number) {
  for (let i = from; i < to; i++) {
    const call = log.start(scope);
    call.tool({ use: `u${i}`, name: "bash", at: Date.now() });
    call.tool({ use: `u${i}`, status: i % 4 === 0 ? "failed" : "ok", ms: 20 });
    if (i % 5 !== 0) call.end(i % 3 === 0 ? { status: "failed", failure: "timeout" } : { status: "completed" });
  }
}
function counted(sums: CallSums) {
  const add = (into: Record<string, number>, from: Record<string, number>) => { for (const [key, n] of Object.entries(from)) into[key] = (into[key] ?? 0) + n; return into; };
  return { calls: sums.calls.reduce((all, one) => all + one.calls, 0), ended: sums.calls.reduce((all, one) => add(all, one.ended), {}),
    failed: sums.calls.reduce((all, one) => add(all, one.failed), {}), tools: sums.tools.reduce((all, one) => all + one.calls, 0), toolsEnded: sums.tools.reduce((all, one) => add(all, one.ended), {}) };
}
const whole = { calls: 300, ended: { completed: 160, failed: 80 }, failed: { timeout: 80 }, tools: 300, toolsEnded: { ok: 225, failed: 75 } };
const fresh = (limit = 12_000) => { const path = join(tempDir("call-history-"), "calls"); return { path, log: new ModelCalls(path, limit) }; };

test("a record cut many times still says how every call and tool ended, also after a restart", () => {
  const { path, log } = fresh();
  run(log, 0, 300);
  assert.ok(readFileSync(`${path}.history.jsonl`, "utf8").trim().split("\n").length > 3, "it was cut more than once");
  assert.ok(statSync(path).size + statSync(`${path}.previous`).size < 30_000, "and stays bounded");
  assert.deepEqual(counted(log.sums()), whole);
  const again = new ModelCalls(path, 12_000).sums();
  assert.deepEqual(counted(again), whole);
  assert.deepEqual([again.cut, again.damaged], [false, false]);
});

test("the calls rotation sets aside are read call by call for thirty days and up to a size; past either the sums alone are left (INV-3589)", () => {
  const { path, log } = fresh(), DAY = 86_400_000, other = { ...scope, conversation: "side", turnId: "S" };
  const first = log.start(scope); first.tool({ use: "first", name: "bash", at: Date.now() });
  run(log, 1, 150);
  first.tool({ use: "first", status: "ok", ms: 5 }); first.end({ status: "completed" }); // written many files after its start
  log.start(other).end({ status: "completed" });
  run(log, 150, 300);
  const pieces = () => readdirSync(`${path}.detail`).filter(name => name.endsWith(".jsonl"));
  assert.ok(pieces().length > 3, "it was cut more than once, and each file set aside was kept");
  const all = log.read("ada", "main", "T").calls, mine = all.find(call => call.id === first.id);
  assert.equal(all.length, 300, "every call of the turn is still there");
  assert.deepEqual([mine?.result?.status, mine?.tools?.[0]?.status], ["completed", "ok"], "with the end and the tool result written later");
  assert.equal(log.read("ada", "side", "S").calls.length, 1);
  // Which pieces hold a conversation is written beside each; one whose list is gone is worked out again.
  for (const name of readdirSync(`${path}.detail`)) if (name.endsWith(".keys")) writeFileSync(join(`${path}.detail`, name), "not a list");
  assert.equal(new ModelCalls(path, 12_000).read("ada", "side", "S").calls.length, 1);
  // The sums are what they were before pieces were kept: an end written more than one file after its start is not in them.
  const whole300 = { ...whole, calls: 301, ended: { completed: 161, failed: 80 }, tools: 300, toolsEnded: { ok: 225, failed: 74 } };
  assert.deepEqual(counted(log.sums()), whole300);
  // 29 days on they are still read; 31 days on only what is in the two working files is, and the sums say what they said.
  const at = (days: number) => new ModelCalls(path, 12_000, () => Date.now() + days * DAY);
  assert.equal(at(29).read("ada", "main", "T").calls.length, 300);
  const late = at(31);
  assert.ok(late.read("ada", "main", "T").calls.length < 100);
  assert.deepEqual(counted(late.sums()), whole300);
  // The room, set small: the oldest pieces go, the sums do not change.
  const was = process.env.AGENTBOX_DETAIL_MAX_MB;
  process.env.AGENTBOX_DETAIL_MAX_MB = "0.05";
  try {
    run(log, 300, 420);
    const sizes = pieces().map(name => statSync(join(`${path}.detail`, name)).size);
    assert.ok(sizes.reduce((a, b) => a + b, 0) <= 0.05 * 1024 * 1024 / 2, `the pieces fit the room (${sizes.length} pieces)`);
    assert.ok(!log.read("ada", "main", "T").calls.some(call => call.id === first.id), "the oldest went first");
    assert.equal(counted(log.sums()).calls, 421);
  } finally { if (was === undefined) delete process.env.AGENTBOX_DETAIL_MAX_MB; else process.env.AGENTBOX_DETAIL_MAX_MB = was; }
});

test("a host stopped between keeping the sums and moving the files counts nothing twice", () => {
  const { path, log } = fresh(1e9), oldest = `${path}.previous`;
  run(log, 0, 100); renameSync(path, oldest); run(log, 100, 300);
  assert.deepEqual(counted(log.sums()), whole);
  new CallHistory(`${path}.history.jsonl`).keep(oldest, path); // and here it stopped
  assert.deepEqual(counted(new ModelCalls(path, 1e9).sums()), whole, "read before the next cut");
  const next = new ModelCalls(path, 1);
  next.answered({ id: "none", requestedAt: new Date().toISOString() }, "allowed"); // the first write after the restart cuts
  assert.equal(readFileSync(`${path}.history.jsonl`, "utf8").trim().split("\n").length, 1, "the file it already stands for is not added again");
  assert.deepEqual(counted(next.sums()), whole);
});

test("while the sums cannot be written no call is dropped, and they are kept once they can be", () => {
  const { path, log } = fresh();
  mkdirSync(`${path}.history.jsonl`); // a directory where the file should be
  run(log, 0, 200);
  assert.equal(counted(log.sums()).calls, 200);
  assert.equal(log.sums().damaged, true, "and it is said");
  rmdirSync(`${path}.history.jsonl`);
  run(log, 200, 300);
  assert.ok(existsSync(`${path}.history.jsonl`));
  assert.deepEqual(counted(log.sums()), whole);
});

test("an end written after its call's file was set aside still counts, and one torn line costs only itself", () => {
  const { path, log } = fresh(1e9), open = log.start(scope);
  renameSync(path, `${path}.previous`);
  open.end({ status: "completed" });
  appendFileSync(path, '{"id":"torn\n');
  const history = new CallHistory(`${path}.history.jsonl`);
  history.keep(`${path}.previous`, path);
  copyFileSync(path, `${path}.previous`);
  const got = history.everything(`${path}.previous`, join(path, "none"));
  assert.deepEqual([counted(got).calls, counted(got).ended], [1, { completed: 1 }]);
  assert.equal(got.damaged, true);
});

test("a write that failed after its line had reached the file is not written and counted twice", t => {
  const { path, log } = fresh(), sync = fs.fsyncSync;
  t.after(() => { fs.fsyncSync = sync; syncBuiltinESMExports(); });
  run(log, 0, 150);
  let failed = 0;
  fs.fsyncSync = fd => { if (failed++ === 0) throw new Error("EIO"); sync(fd); }; syncBuiltinESMExports();
  run(log, 150, 300);
  assert.ok(failed > 1);
  assert.deepEqual(counted(log.sums()), whole);
  assert.equal(log.sums().damaged, false);
});

test("a row that could not be read is said for as long as its sums are kept; a batch written again after half a line is no loss", () => {
  const { path, log } = fresh();
  appendFileSync(path, '{"id":"torn\n'); run(log, 0, 300);
  assert.equal(log.sums().damaged, true);
  const other = fresh();
  run(other.log, 0, 150); appendFileSync(`${other.path}.history.jsonl`, '{"n":9,"of":"ab\n'); run(other.log, 150, 300);
  assert.deepEqual(counted(other.log.sums()), whole);
  assert.equal(other.log.sums().damaged, false);
  const kept = `${other.path}.history.jsonl`, all = readFileSync(kept, "utf8").split("\n"); fs.writeFileSync(kept, [all[0], ...all.slice(2)].join("\n"));
  assert.equal(other.log.sums().damaged, true, "a batch that is missing is");
});

test("past its own limit the oldest sums go, and the record says it is cut", () => {
  const dir = tempDir("call-history-"), history = new CallHistory(join(dir, "h.jsonl"), 1_500), file = join(dir, "f");
  for (let i = 0; i < 30; i++) {
    appendFileSync(file, `${JSON.stringify({ ...scope, id: `c${i}`, at: Date.parse("2026-12-01T00:00:00Z") + i * 3_600_000 })}\n`);
    history.keep(file, join(dir, "none"));
  }
  assert.ok(statSync(join(dir, "h.jsonl")).size < 12_000);
  assert.equal(history.everything(join(dir, "none"), join(dir, "none")).cut, true);
});

test("only calls that agree on what a report can ask by are added together, and an unnamed tool keeps no name", () => {
  const at = Date.parse("2026-12-01T00:00:00Z"), row = (id: string, more = {}) => ({ id, at, agentId: "ada", provider: "p", model: "m", ...more });
  const sums = sumCalls([row("1"), row("2"), row("3", { model: "other" }), row("4", { purpose: "review" }), row("5", { at: at + 16 * 60_000 }), row("6", { agentId: "bob" }),
    { id: "1", tool: { use: "a", status: "not_run" } }, { id: "gone", result: { status: "completed" } }]);
  assert.deepEqual(sums.calls.map(one => [one.calls, one.aside === true]), [[2, false], [1, false], [1, true], [1, false], [1, false]]);
  assert.deepEqual(sums.tools, [{ at: new Date(at).toISOString(), agentId: "ada", calls: 1, ended: { not_run: 1 }, took: {} }]);
});
