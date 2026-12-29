import assert from "node:assert/strict";
import { test } from "node:test";
import type { MemoryRecord } from "../host/memory.ts";
import { RecallWindow } from "./active-recall.ts";

const at = "2025-01-01T00:00:00Z";
const now = Date.parse("2025-02-01T00:00:00Z");
const scope = { agent: "a", box: "b", person: "p", conversation: "main", task: "export", epoch: 1 };
const catalog = new Map([["云杉", "Spruce"], ["杉木组", "Spruce"]]);
const original: MemoryRecord = {
  kind: "fact", text: "Spruce: format=CSV", about: "p", scope: "agent", at,
  verifiedBy: "p", verifiedAt: at, from: [`main@${at}`],
};
const clue = { ...scope, reason: "entity", entity: "云杉" } as const;

test("shadow observes without reading, a scoped hint can be checked until access changes", () => {
  let allowed = true, reads = 0;
  const source = { scope, catalog, current: () => allowed ? scope : undefined, now: () => now, load: () => { reads++; return [original]; } };
  const shadow = new RecallWindow(source);
  assert.equal(shadow.observe(clue), undefined);
  assert.equal(shadow.stats.observed, 1);
  assert.equal(reads, 0);
  const run = new RecallWindow(source, "mid");
  const hint = run.observe(clue);
  assert.ok(hint);
  assert.equal(hint.text, original.text);
  assert.equal(hint.at, at);
  assert.equal(hint.scope, "agent");
  assert.deepEqual(hint.from, original.from);
  assert.equal(run.observe({ ...clue, entity: "杉木组" }), undefined);
  assert.equal(reads, 1);
  assert.equal(run.verify(hint.id)?.text, original.text);
  allowed = false;
  assert.equal(run.verify(hint.id), undefined);
  assert.equal(reads, 2);
});

test("corrections invalidate issued versions without reviving the old preference after expiry or withdrawal", () => {
  const records = [original];
  const run = new RecallWindow({ scope, catalog, current: () => scope, now: () => now, load: () => records }, "mid");
  const first = run.observe({ ...clue, reason: "switch" })!;
  const correction: MemoryRecord = { ...original, text: "Spruce: format=JSON", supersedes: first.id, from: ["main@2025-01-03T00:00Z"] };
  records.push(correction);
  assert.equal(run.verify(first.id), undefined);
  const updated = run.observe({ ...clue, reason: "conflict" });
  assert.equal(updated?.text, correction.text);
  records.push({ at, text: correction.text, kind: "retraction", revokedSources: correction.from });
  assert.equal(run.verify(updated!.id), undefined);
  assert.equal(run.verify(first.id), undefined);
  const expired = new RecallWindow({ scope, catalog, current: () => scope, now: () => now,
    load: () => [original, { ...correction, validUntil: "2025-01-31" }] }, "mid");
  assert.equal(expired.observe(clue), undefined);
});

test("reject future, unconfirmed, stale, cite-only and foreign facts, including a future citation", () => {
  for (const patch of [
    { held: { question: "check", confidence: 0.2 } }, { verifiedBy: undefined }, { verifiedAt: "2026-01-01" },
    { from: ["main@2026-01-01T00:00"] }, { at: "2026-01-01" }, { validFrom: "2026-01-01" },
    { surface: "cite-only" as const }, { about: "other" }, { box: "other" }, { scope: "org" as const },
    { reviewBy: at }, { kind: "note" as const }, { text: `Spruce: ${"x".repeat(850)}` },
  ]) {
    const run = new RecallWindow({ scope, catalog, current: () => scope, now: () => now, load: () => [{ ...original, ...patch }] }, "mid");
    assert.equal(run.observe(clue), undefined, JSON.stringify(patch));
  }
});

test("foreign events, changes of reader and a stopped task cannot read or validate a prior hint", () => {
  let live = scope;
  const source = { scope, catalog, current: () => live, now: () => now, load: () => [original] };
  const run = new RecallWindow(source, "mid");
  for (const other of [{ person: "q" }, { task: "next" }, { agent: "x" }, { box: "c" }, { epoch: 2 }]) {
    assert.equal(run.observe({ ...clue, ...other }), undefined);
  }
  assert.equal(run.stats.reads, 0);
  const hint = run.observe(clue)!;
  live = { ...scope, epoch: 2 };
  assert.equal(run.verify(hint.id), undefined);
  live = scope;
  assert.equal(run.verify(hint.id), undefined);
  const stopped = new RecallWindow(source, "mid");
  stopped.stop();
  assert.equal(stopped.observe(clue), undefined);
  assert.equal(stopped.stats.reads, 0);
});

test("a later confirmation of identical text cannot hide what was known at the cutoff", () => {
  const late = { ...original, at: "2025-01-04", verifiedAt: "2025-02-03" };
  const source = { scope, catalog, current: () => scope, now: () => now, load: () => [original, late] };
  const run = new RecallWindow(source, "mid");
  assert.equal(run.observe(clue)?.at, at);
});

test("rechecking a hint spends the same output budget as discovering it", () => {
  const record = { ...original, text: `Spruce: ${"s".repeat(300)}` };
  const run = new RecallWindow({ scope, catalog, current: () => scope, now: () => now, load: () => [record] }, "mid");
  const hint = run.observe(clue)!;
  assert.ok(hint);
  assert.equal(run.verify(hint.id), undefined);
  assert.ok(run.stats.bytes <= 800);
});
