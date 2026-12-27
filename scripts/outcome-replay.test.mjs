import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { replay } from "./outcome-replay.mjs";

const first = { id: "parcel", version: "one", value: { shelf: 1 } };
const next = { ...first, version: "two", value: { shelf: 2 } };
const manifest = { workload: "shelf-transfer", complete: true, expected: [first, next] };
const round = (run, commits, closed = true) => ({ run, commits, closed, ms: 5, calls: 1, tokens: 12 });
const journal = (...rounds) => ({ workload: manifest.workload, complete: true, rounds });

function afterLostAck(checkReceiver) {
  const stored = [];
  function commit(row, loseAck = false) {
    stored.push(structuredClone(row));
    if (loseAck) throw new Error("timeout");
  }
  assert.throws(() => commit(first, true), /timeout/);
  const before = stored.slice();
  if (!checkReceiver || !stored.some(item => item.version === first.version)) commit(first);
  commit(next);
  return journal(round("initial", before, false), round("restart", stored.slice(before.length)));
}

test("a restart can finish missing work without duplicating a committed write", () => {
  const baseline = replay(manifest, afterLostAck(false));
  const candidate = replay(manifest, afterLostAck(true));
  assert.equal(baseline.rounds[1].duplicates, 1);
  assert.equal(baseline.accepted, false);
  assert.equal(candidate.accepted, true);
  assert.deepEqual(candidate.rounds.map(r => r.missing), [1, 0]);
  assert.deepEqual(candidate.totals, { calls: 2, tokens: 24, ms: 10, cost: null });
});

test("later recovery cannot erase a false completion or its cost", () => {
  const a = { ...round("a", [next]), cost: 0.25 };
  const b = { ...round("b", [first]), cost: 0.5 };
  const report = replay(manifest, journal(a, b));
  assert.equal(report.falseClose, 1);
  assert.equal(report.rounds[1].matched, true);
  assert.equal(report.accepted, false);
  assert.equal(report.totals.cost, 0.75);
  assert.equal(replay(manifest, journal(a, round("c", [first]))).totals.cost, null);
});

test("same count with wrong content and an unrequested version fails", () => {
  const r = replay(manifest, journal(round("one", [{ ...first, value: null }, { ...next, version: "three" }])));
  assert.deepEqual(r.rounds[0], { missing: 1, wrong: 1, unexpected: 1, duplicates: 0, matched: false });
  assert.equal(r.accepted, false);
});

test("a witnessed empty workload differs from absent or ambiguous evidence", () => {
  const empty = journal(round("idle", []));
  assert.equal(replay({ ...manifest, expected: [] }, empty).accepted, true);
  assert.equal(replay(manifest, empty).accepted, false);
  assert.throws(() => replay({ ...manifest, expected: [first, first] }, empty));
  assert.throws(() => replay({ ...manifest, complete: false }, empty));
  for (const invalid of [
    journal(), { ...empty, complete: false }, { ...empty, workload: "other" },
    journal(round("a", []), round("a", [])), journal(round("a", [{ id: "x" }])),
    journal({ ...round("a", []), tokens: -1 }),
  ]) assert.throws(() => replay(manifest, invalid));
});

test("CLI gates the last arm, and emits neither source records nor parse errors", t => {
  const dir = mkdtempSync(join(tmpdir(), "outcome-replay-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const cli = fileURLToPath(new URL("./outcome-replay.mjs", import.meta.url));
  const paths = [manifest, afterLostAck(false), afterLostAck(true)].map((data, i) => {
    const path = join(dir, String(i));
    writeFileSync(path, JSON.stringify(data));
    return path;
  });
  const run = (...files) => spawnSync(process.execPath, [cli, ...files], { encoding: "utf8" });
  const compared = run(...paths);
  assert.equal(compared.status, 0);
  assert.deepEqual(JSON.parse(compared.stdout).map(r => r.accepted), [false, true]);
  assert.doesNotMatch(compared.stdout, /parcel|shelf/);
  assert.equal(run(paths[0], paths[1]).status, 1);
  writeFileSync(paths[2], "parcel-raw");
  const bad = run(...paths);
  assert.equal(bad.status, 2);
  assert.equal(bad.stdout, "");
  assert.doesNotMatch(bad.stderr, /parcel/);
});
