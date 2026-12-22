import assert from "node:assert/strict";
import test from "node:test";
import { outcomeFacts } from "./review-facts.ts";
import { journalEvidence, type JournalSnapshot } from "./review-run.ts";
import type { RoutineResultRecord } from "./routine-resolve.ts";

const at = (n: number) => new Date(n).toISOString();
const scope = { organization: "org", box: "box", agent: "runner", principal: "owner", routine: "stock", grant: "one" };
const source = { key: "stock@box", runId: "x", messageId: "trigger", inputDigest: "in", definition: "base" };
const row = { run: "x", slug: "stock", box: "box", agent: "runner" };
const snap: JournalSnapshot = { ownBox: "home", from: 1, through: 2, captured: 8, rows: [
  { ...row, at: at(1), event: "started", source },
  { ...row, at: at(2), event: "execution", activity: { kind: "attempt", id: "a", tool: "private" } },
  { ...row, at: at(3), event: "execution", activity: { kind: "result", id: "a", outcome: "ok" } },
  { ...row, at: at(4), event: "finished", result: "done" },
  { ...row, at: at(7), event: "receipt", receipt: { kind: "send", id: "late", status: "delivered" } },
] };
const result: RoutineResultRecord = { id: "report", slug: "stock", source, agentId: "runner", deliver: "main",
  at: at(4), text: "private", sha256: "body", verdict: "push_now", reason: "private" };
const final = { ...result, delivered: true, reportFile: { status: "unavailable" as const } };
const read = (snapshot: JournalSnapshot) => journalEvidence(scope, snapshot).map(e => e.read());

test("duplicate activities, independent interleaving and display labels cannot change attribution", () => {
  const results = [{ ...result, delivered: false }, final];
  const base = read({ ...snap, results });
  assert.equal(base.length, 1);
  assert.doesNotMatch(base[0]!, /private|trigger/);
  const data = JSON.parse(base[0]!);
  assert.equal(data.activity.paired, 1);
  assert.equal(data.receipts[0].status, "delivered");
  assert.equal(data.related.reports.length, 1);
  assert.equal(data.related.reports[0].attachment, "unavailable");
  assert.equal(data.related.reports[0].textStatus, "delivered");
  for (const changed of [{ runId: "other" }, { key: "stock@else" }, { messageId: "m" }, { inputDigest: "other" }]) {
    const other = { ...result, source: { ...source, ...changed } };
    assert.deepEqual(read({ ...snap, rows: [...snap.rows, snap.rows[1]!, ...snap.rows.map(r => ({ ...r, box: "else" }))],
      results: [...results, { ...final, agentName: "renamed" }, other] }), base);
    assert.deepEqual(JSON.parse(read({ ...snap, results: [other] })[0]!).related.reports, []);
  }
  assert.equal(JSON.parse(read({ ...snap, results: [results[0]!] })[0]!).related.reports[0].textStatus, "unconfirmed");
  assert.equal(JSON.parse(read({ ...snap, captured: 5 })[0]!).receipts.length, 0);
});

test("an artifact alone does not identify an object or prove contemporaneous progress", () => {
  const artifact = "a".repeat(64);
  const saved = { ...final, reportFile: { status: "saved" as const, sha256: artifact, name: "private", size: 1 } };
  const progress = { artifact, version: "2", observed: 6, summary: "current balance", object: "product" };
  const project = (extra: typeof progress[]) => outcomeFacts(source, "runner", "stock", [saved], [], undefined, extra, 8).reports[0]!;
  assert.equal(project([progress]).observations[0]?.version, "2");
  assert.equal(project([{ ...progress, observed: 9 }]).observations.length, 0);
  assert.equal(project([{ ...progress, artifact: "other" }]).observations.length, 0);
  const ambiguous = project([progress, { ...progress, object: "another" }]);
  assert.ok(ambiguous.ambiguousArtifact);
  assert.deepEqual(ambiguous.observations, []);
});

test("a later replacement does not rewrite historical guidance or grant authority", () => {
  const first = { key: source.key, base: "base", agent: "runner", at: at(1), id: "v1", parent: "base",
    text: "private", by: "private", evidence: "private", samples: [] };
  const next = { ...first, id: "v2", parent: "v1", restored: "base", at: at(7) };
  const project = (id: string, cutoff: number) => outcomeFacts(source, "runner", "stock", [], [first, next], id, [], cutoff);
  assert.equal(project("v1", 9).guidance?.id, "v1");
  assert.equal(project("v2", 5).guidance, undefined);
  assert.equal(project("v2", 9).guidance?.replaces, "v1");
  assert.equal(project("v2", 9).guidance?.restored, "base");
  assert.doesNotMatch(JSON.stringify(project("v1", 9)), /private/);
});

test("progress is structured, optional and local to the report directory", async () => {
  const { observedProgress, progressFor } = await import("./review-observation.ts");
  const progress = { object: "a".repeat(64), version: 1, remaining: 2 };
  for (const remaining of [-1, "2", null, 2.5]) {
    assert.equal(observedProgress(JSON.stringify({ reviewProgress: { ...progress, remaining } })), undefined);
  }
  assert.equal(observedProgress("{"), undefined);
  assert.deepEqual(observedProgress(JSON.stringify({ reviewProgress: { ...progress, text: "private" } })), progress);
  assert.equal(progressFor({ path: "/one/progress.json", progress }, "/two/result.md"), undefined);
});
