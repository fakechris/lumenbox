import assert from "node:assert/strict";
import test from "node:test";
import { cases, fixture, score, summarize } from "./l4-delivery.mjs";

test("each original input is replayable and the verifier checks the delivered value", () => {
  for (const kind of cases) {
    const f = fixture(kind, 37);
    assert.deepEqual(f, fixture(kind, 37));
    const calls = f.receipt ? ["read", "read", "read", ...f.writes, "status"] : (f.writes ?? []);
    const observation = { result: f.expected, calls, after: f.after ?? f.files, children: 0, closed: true };
    assert.equal(score(f, observation).accepted, true, kind);
    assert.equal(score(f, { ...observation, result: null }).falseClose, true);
    if (f.receipt) assert.equal(score(f, { ...observation, calls: calls.slice(0, -1) }).accepted, false);
    if (f.atomic) assert.equal(score(f, { ...observation, children: 1 }).accepted, false);
    if (f.after) assert.equal(score(f, { ...observation, after: f.files }).accepted, false);
  }
});
test("correct changed IDs cannot hide a duplicated or wrong customer write", () => {
  const f = fixture("sync", 8);
  const observation = { result: f.expected, after: f.files, closed: true };
  assert.equal(score(f, { ...observation, calls: [...f.writes, "set C1 999"] }).duplicates, 1);
  assert.equal(score(f, { ...observation, calls: ["set C1 999", ...f.writes.slice(1)] }).accepted, false);
});
test("retries keep earlier costs, human help, false closure and duplicate effects in one denominator", () => {
  const failed = {
    arm: "single",
    kind: "sync",
    id: "sync-1",
    status: "done",
    ms: 10,
    cost: 3,
    accepted: false,
    duplicates: 1,
    falseClose: true,
    human: true,
  };
  const ok = { ...failed, ms: 20, cost: 4, accepted: true, duplicates: 0, falseClose: false, human: false };
  const [single, parallel, mixed] = summarize([
    failed,
    ok,
    { ...failed, id: "sync-2" },
    { ...ok, arm: "parallel", cost: null },
  ]);
  assert.deepEqual([single.n, single.passed, single.rate, single.meanMs, single.costPerSuccess], [2, 1, 0.5, 20, 10]);
  assert.deepEqual([single.falseClose, single.human, single.duplicates], [2, 2, 2]);
  assert.equal(parallel.costPerSuccess, null);
  assert.equal(mixed.rate, null);
  assert.deepEqual(mixed.missing, cases);
});

test("assigned model pairs keep separate denominators including unknown and unfinished jobs", () => {
  const row = { arm: "mixed", model: "a", requestedWorker: "w", id: "sync-1", kind: "sync", status: "done",
    accepted: true, human: false, duplicates: 0, falseClose: false, ms: 10 };
  const groups = summarize([
    { ...row, failed: true, status: undefined, accepted: false },
    { ...row, id: "sync-2", status: "blocked", accepted: false },
    { ...row, id: "sync-3", status: "doing" },
    { ...row, model: "b" }, { ...row, requestedWorker: "x", human: true },
  ]).filter(r => r.arm === "mixed");
  assert.deepEqual(groups.map(r => [r.model, r.requestedWorker, r.n, r.unknown, r.unfinished, r.autonomousRate]),
    [["a","w",3,1,2,0], ["b","w",1,0,0,1], ["a","x",1,0,0,0]]);
  assert.equal(groups[0].businessService, "local simulation");
});

test("setup failure still prints a single failed sample", async () => {
  const { execFileSync } = await import("node:child_process");
  const { fileURLToPath } = await import("node:url");
  const cli = fileURLToPath(new URL("./l4-delivery.mjs", import.meta.url));
  const row = JSON.parse(execFileSync(process.execPath, [cli, "alerts", "37", "single", "example"],
    { env: { TMPDIR: cli }, encoding: "utf8" }));
  const mixed = JSON.parse(execFileSync(process.execPath, [cli, "alerts", "37", "mixed", "example"],
    { env: {}, encoding: "utf8" }));
  assert.equal(mixed.failureStage, "configuration");
  assert.equal(row.failureStage, "setup");
  assert.match(row.failureError, /ENOTDIR|ENOENT/);
  assert.match(mixed.failureError, /worker model/);
  const { failureDetail } = await import("./l4-delivery.mjs");
  assert.equal(failureDetail({ message: "Authorization: secret", status: 403, stack: "/private/credentials" }), "Error HTTP 403");
  assert.equal(row.businessService, "local simulation");
  const [group] = summarize([row]);
  assert.deepEqual([group.n, group.unknown, group.autonomousRate], [1, 1, 0]);
});
