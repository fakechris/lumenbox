import assert from "node:assert/strict";
import { appendFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";
import { type Evidence, evidenceDigest, type Review, reviewStep } from "./review-evidence.ts";

useTempDirCleanup();
const scope = { organization: "o", box: "b", agent: "a", principal: "p", routine: "r", grant: "epoch" };
const result = (step: object) => ({ text: JSON.stringify(step), tokens: 55, model: "trial" });
function source(id: string, value = "Original order", observed = 1): Evidence {
  return { scope, id, observed, title: "Order", digest: evidenceDigest(value), read: () => value };
}
const finished = result({ findings: [] });
const askFor = (...read: string[]) => result({ read });
const cite = (...refs: string[]) => result({ findings: [{ claim: "Revisit", alternative: "Delayed", check: "Verify", refs }] });
function setup(): Review {
  return { scope, cutoff: 10, evidence: [source("a")], method: "Review", route: "trial",
    directory: tempDir("evidence-"), allowed: () => true, ask: async () => finished };
}

test("read only the chosen evidence, recover a failed model step, and skip unchanged reviews", async () => {
  const r = setup();
  r.evidence.push({ ...source("b"), read: () => assert.fail("unneeded") });
  r.ask = async prompt => {
    assert.doesNotMatch(prompt, /Original order/);
    return askFor("a", "a", "outside");
  };
  assert.equal((await reviewStep(r)).status, "reading");
  await assert.rejects(reviewStep({ ...r, ask: async () => { throw new Error("offline"); } }), /offline/);
  const row = await reviewStep({ ...r, ask: async prompt => {
    assert.match(prompt, /Original order/);
    assert.match(prompt, /"available":\[{"id":"b"/);
    return cite("a");
  } });
  assert.equal(row.status, "reviewed");
  assert.deepEqual(row.opened, ["a"]);
  r.evidence.reverse();
  assert.equal((await reviewStep({ ...r, ask: async () => assert.fail() })).status, "idle");
  r.evidence.push(source("late", "Late arrival", 2));
  assert.equal((await reviewStep({ ...r, ask: async prompt => {
    assert.match(prompt, /"id":"late"[^}]*"changed":true/);
    assert.match(prompt, /"id":"a"[^}]*"changed":false/);
    return finished;
  } })).status, "reviewed");
  assert.equal((await reviewStep(r)).status, "idle");
});

test("same IDs across scopes, future data and inaccessible content never enter the catalog", async () => {
  const r = setup();
  for (const field of Object.keys(scope)) {
    r.evidence.push({ ...source("a"), scope: { ...scope, [field]: "different" }, title: "Hidden" });
  }
  r.evidence.push({ ...source("later", "next", 11), title: "Hidden" }, { ...source("excluded"), title: "Hidden" });
  r.allowed = e => e.id !== "excluded";
  r.ask = async prompt => {
    assert.doesNotMatch(prompt, /Hidden/);
    return finished;
  };
  assert.equal((await reviewStep(r)).status, "reviewed");
  assert.equal((await reviewStep({ ...r, cutoff: 0 })).status, "idle");
  assert.equal((await reviewStep({ ...r, scope: { ...scope, agent: "another" } })).status, "idle");
});

test("revocation while waiting discards the answer, later authorization can resume", async () => {
  const r = setup();
  let ok = true;
  r.allowed = () => ok;
  await assert.rejects(reviewStep({ ...r, ask: async () => { ok = false; return finished; } }), /access changed/);
  ok = true;
  assert.equal((await reviewStep(r)).status, "reviewed");
});

test("concurrent reader cannot double bill; a torn tail does not erase committed work", async () => {
  const r = setup();
  await reviewStep({ ...r, ask: async () => {
    await assert.rejects(reviewStep(r), /in progress/);
    return finished;
  } });
  const file = readdirSync(r.directory).find(name => name.endsWith(".jsonl"))!;
  appendFileSync(join(r.directory, file), '{"tokens":');
  assert.equal((await reviewStep(r)).status, "idle");
  assert.ok(readdirSync(r.directory).some(f => f.includes(".partial-")));
  appendFileSync(join(r.directory, file), "bad\n");
  await assert.rejects(reviewStep(r), /Damaged/);
});

test("no fabricated citations, unlisted reads, stale body or ambiguous evidence", async () => {
  const r = setup();
  await assert.rejects(reviewStep({ ...r, ask: async () => cite("a") }), /Unobserved/);
  await assert.rejects(reviewStep({ ...r, ask: async () => askFor("x") }), /No new/);
  await assert.rejects(reviewStep({ ...r, evidence: [source("a"), source("a")] }), /Ambiguous/);
  await reviewStep({ ...r, ask: async () => askFor("a") });
  await assert.rejects(reviewStep({ ...r, evidence: [{ ...source("a"), read: () => "stale" }] }), /changed/);
  assert.equal((await reviewStep({ ...r, ask: async prompt => {
    assert.match(prompt, /Finish now/);
    return cite("a");
  } })).status, "reviewed");
});

test("an authorized finished run can be revisited once for late evidence without exposing destinations", async () => {
  const { reviewRun } = await import("./review-run.ts");
  const r = setup();
  const at = (n: number) => new Date(n).toISOString();
  const run = "run-1";
  const common = { run, slug: scope.routine, agent: scope.agent };
  const start = { ...common, at: at(1), event: "started" as const };
  const end = { ...common, at: at(2), event: "finished" as const, result: "done" as const };
  const late = { ...common, at: at(3), event: "receipt" as const,
    receipt: { id: "receipt", kind: "send" as const, status: "delivered", destination: "private" } };
  const rows = [start, end, late];
  assert.equal(reviewRun(scope, rows, run, 1, scope.box), undefined);
  assert.equal(reviewRun(scope, rows, run, 3, "another"), undefined);
  assert.equal(reviewRun(scope, [start, start, end], run, 3, scope.box), undefined);
  assert.equal(reviewRun(scope, [start, { ...end, agent: "another" }], run, 3, scope.box), undefined);
  const initial = reviewRun(scope, rows, run, 2, scope.box)!;
  const updated = reviewRun(scope, rows, run, 3, scope.box)!;
  assert.equal(initial.id, updated.id);
  assert.doesNotMatch(initial.read(), /delivered/);
  assert.match(updated.read(), /delivered/);
  assert.doesNotMatch(updated.read(), /private/);
  r.evidence = [initial];
  assert.equal((await reviewStep(r)).status, "reviewed");
  r.evidence = [updated];
  assert.equal((await reviewStep(r)).status, "reviewed");
  assert.equal((await reviewStep(r)).status, "idle");
});

test("include small changes once and let the reviewer open other records as needed", async () => {
  const r = setup();
  r.includeChanged = () => true;
  r.ask = async prompt => {
    assert.match(prompt, /Original order/);
    return cite("a");
  };
  assert.equal((await reviewStep(r)).status, "reviewed");
  r.evidence.push(source("b", "Correction", 5));
  r.ask = async prompt => {
    assert.doesNotMatch(prompt, /Original order/);
    assert.match(prompt, /Correction/);
    return cite("b");
  };
  assert.equal((await reviewStep(r)).status, "reviewed");
  assert.equal((await reviewStep(r)).status, "idle");
});

test("the same provider result cannot commit after the approved window changes", async () => {
  const r = setup();
  let current = true;
  r.isCurrent = () => current;
  await assert.rejects(reviewStep({ ...r, ask: async () => { current = false; return finished; } }), /access changed/);
  current = true;
  assert.equal((await reviewStep(r)).status, "reviewed");
});
