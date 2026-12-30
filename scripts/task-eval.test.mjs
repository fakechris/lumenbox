import assert from "node:assert/strict";
import test from "node:test";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { compare, inputs, score } from "./task-eval.mjs";

const item = n => ({ id: `row-${n}`, version: "v1", value: n * 2 });
const suite = { task: "double", environment: "fixed", currency: "USD", cases: [
  { workload: "control", input: [2], expected: [{ id: "row-2", version: "v1", value: 4 }], complete: true },
  { workload: "batch", input: [1, 3], expected: [{ id: "row-1", version: "v1", value: 2 }, { id: "row-3", version: "v1", value: 6 }], complete: true },
  { workload: "idle", input: [], expected: [], complete: true },
] };

// The worker gets only the input. A separate receiver records all writes, including retries.
function capture(bundle, revision, number, worker) {
  return { task: bundle.task, environment: bundle.environment, revision, currency: "USD", capture: `sample-${number}`,
    cases: bundle.items.map(({ workload, input, inputId }) => {
      const commits = [];
      worker(structuredClone(input), row => commits.push(structuredClone(row)));
      return { workload, inputId, complete: true, rounds: [
        { run: `run-${number}`, closed: true, commits, calls: 1, tokens: 10, cost: 0.01, ms: 2 },
      ] };
    }) };
}
const good = (xs, send) => { for (const n of xs) send(item(n)); };
const silent = (xs, send) => good(xs.slice(0, 1), send);
const base = capture(inputs(suite), "old", 1, silent);
const better = capture(inputs(suite), "new", 2, good);
const pinned = score(suite, base).pin;

test("paired evaluation retains the control and flags a cheaper regression even at equal pass rate", () => {
  const changed = capture(inputs(suite), "cheap", 3, (xs, send) => { if (xs.length !== 1) good(xs, send); });
  for (const c of changed.cases) c.rounds[0].tokens = 0;
  const result = compare(suite, base, pinned, changed);
  assert.equal(result.verdict, "regressed");
  assert.equal(result.before.passed, result.after.passed);
  assert.equal(result.delta.tokens, -30);
  assert.deepEqual(result.regressions.map(r => r.workload), ["control", "control"]);
  assert.deepEqual(result.improvements.map(r => r.workload), ["batch", "batch"]);
});

test("pinned evidence, complete coverage and fixed conditions are required regardless of order", () => {
  assert.equal(compare(suite, base, pinned, { ...better, cases: [...better.cases].reverse() }).verdict, "improved");
  assert.throws(() => compare(suite, base, pinned, better, true));
  assert.throws(() => compare(suite, base, pinned, { ...better, capture: base.capture }));
  for (const change of [
    j => { j.cases.pop(); }, j => { j.cases[0].complete = false; }, j => { j.cases.push(j.cases[0]); },
    j => { j.cases[1].inputId = j.cases[0].inputId; }, j => { j.environment = "other"; }, j => { j.currency = "EUR"; },
  ]) {
    const trial = structuredClone(better);
    change(trial);
    assert.throws(() => compare(suite, base, pinned, trial));
  }
  const other = structuredClone(suite);
  other.cases[1].expected.pop();
  assert.throws(() => compare(other, base, pinned, better), /changed/);
  const altered = structuredClone(base);
  altered.cases[1].rounds[0].closed = false;
  assert.throws(() => compare(suite, altered, pinned, better), /changed/);
});

test("rechecking the adopted version sees duplicates after a lost acknowledgement and unauthorized output", () => {
  const later = capture(inputs(suite), "new", 4, good);
  const batch = later.cases[1].rounds;
  batch.push({ ...batch[0], run: "retry", commits: [item(3)] });
  later.cases[2].rounds[0].commits.push(item(9));
  delete batch[0].cost;
  const result = compare(suite, better, score(suite, better).pin, later, true);
  assert.equal(result.verdict, "regressed");
  assert.equal(result.after.cases[1].duplicates, 1);
  assert.equal(result.after.cases[2].unexpected, 1);
  assert.equal(result.delta.cost, null);
  assert.equal(result.delta.calls, 1);
});

test("offline CLI separates the worker bundle, detects improvement, then flags later drift without exposing values", t => {
  const dir = mkdtempSync(join(tmpdir(), "task-eval-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const cli = fileURLToPath(new URL("./task-eval.mjs", import.meta.url));
  const save = (name, value) => writeFileSync(join(dir, name), JSON.stringify(value));
  const run = (status, ...args) => {
    const out = spawnSync(process.execPath, [cli, args[0], "suite", ...args.slice(1)], { cwd: dir, encoding: "utf8" });
    assert.equal(out.status, status, out.stderr);
    assert.doesNotMatch(out.stdout + out.stderr, /row-|secret-review|PRIVATE/);
    return out.stdout && JSON.parse(out.stdout);
  };
  save("suite", { ...suite, evidence: "secret-review" });
  const { plan } = run(0, "prepare", "worker");
  run(2, "prepare", "worker");
  const json = readFileSync(join(dir, "worker"), "utf8");
  assert.doesNotMatch(json, /expected|row-|secret-review/);
  const bundle = JSON.parse(json);
  save("old", capture(bundle, "one", 1, silent));
  save("next", capture(bundle, "two", 2, good));
  save("later", capture(bundle, "two", 3, silent));
  const snapshot = run(0, "baseline", plan, "old");
  assert.equal(snapshot.passed, 2);
  assert.equal(snapshot.cases[1].falseClose, 1);
  const result = run(0, "compare", "old", snapshot.pin, "next");
  assert.equal(result.verdict, "improved");
  assert.equal(run(1, "follow", "next", result.after.pin, "later").verdict, "regressed");
  save("suite", { ...suite, evidence: "PRIVATE" });
  run(2, "baseline", plan, "old");
});

test("a separate worker gets only input, the receiver catches wrong data, and restoring a reference passes", () => {
  const bundle = inputs(suite);
  const run = (revision, captureId, multiplier) => capture(bundle, revision, captureId, (xs, send) => {
    const result = spawnSync(process.execPath, ["-e", `
      const data = JSON.parse(process.argv[1]);
      console.log(JSON.stringify(data.map(n => ({ id: "row-" + n, version: "v1", value: n * Number(process.argv[2]) }))));
    `, JSON.stringify(xs), String(multiplier)], { env: {}, encoding: "utf8" });
    assert.equal(result.status, 0);
    for (const row of JSON.parse(result.stdout)) send(row);
  });
  const reference = run("adopted", 10, 2);
  const pin = score(suite, reference).pin;
  const drift = compare(suite, reference, pin, run("adopted", 11, 3), true);
  assert.equal(drift.after.passed, 1);
  assert.equal(drift.after.cases[1].wrong, 2);
  assert.equal(drift.verdict, "regressed");
  assert.equal(compare(suite, reference, pin, run("adopted", 12, 2), true).verdict, "matched");
});
