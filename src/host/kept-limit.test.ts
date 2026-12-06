import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";
import { keptFilesReport } from "./doctor-cli.ts";
import { keptUsage, removeKeys } from "./kept-files.ts";
import { keepUnderLimit, limitState, RELEASED_LEDGER, sentCopyGone, withKeptState } from "./kept-limit.ts";
import { deliverablesDir, keyDir, readSnapshot, sentFilesKey, writeSnapshot } from "./task-deliverables.ts";

useTempDirCleanup();

const KB = 1024;
const bytes = (fill: string) => Buffer.alloc(10 * KB, fill);

/** Keeps the bytes under the key as if on that day, so "kept longest ago" is the order the test says. */
function keptOn(tasksFile: string, key: string, payload: Buffer, day: number): string {
  const sha256 = writeSnapshot(tasksFile, key, payload);
  const at = new Date(Date.UTC(2026, 11, day));
  utimesSync(join(keyDir(tasksFile, key), sha256), at, at);
  return sha256;
}

test("past the limit the copies only conversations hold go, kept longest ago first; what a task delivered stays, however old", () => {
  const tasksFile = join(tempDir("kept-limit-"), "tasks.jsonl");
  const here = sentFilesKey("a-ada", "main"), there = sentFilesKey("a-bo", "feishu:chat-1");
  const delivered = keptOn(tasksFile, "t1", bytes("d"), 1); // the oldest of all, and a task's
  const first = keptOn(tasksFile, here, bytes("a"), 2);
  const second = keptOn(tasksFile, there, bytes("b"), 3);
  const third = keptOn(tasksFile, here, bytes("c"), 4);
  const shared = keptOn(tasksFile, there, bytes("d"), 5); // the task's bytes, sent too: the task holds them

  const kept = keepUnderLimit(tasksFile, 25 * KB, new Date("2026-12-06T00:00:00Z"));
  assert.deepEqual(kept, { released: 2, bytes: 20 * KB, over: false });
  assert.equal(readSnapshot(tasksFile, here, { sha256: first }), undefined, "the oldest sent copy went first");
  assert.equal(readSnapshot(tasksFile, there, { sha256: second }), undefined);
  assert.ok(readSnapshot(tasksFile, here, { sha256: third }), "the newest stays once the store fits");
  assert.ok(readSnapshot(tasksFile, "t1", { sha256: delivered }));
  assert.ok(readSnapshot(tasksFile, there, { sha256: shared }), "a sent copy of a task's deliverable is the task's bytes, never let go here");

  // Each entry let go is written down, so a reader can say why it is not there.
  const ledger = readFileSync(join(deliverablesDir(tasksFile), RELEASED_LEDGER), "utf8").trim().split("\n").map(line => JSON.parse(line));
  assert.deepEqual(ledger.map(row => [row.key, row.sha256, row.why]), [[here, first, "space-limit"], [there, second, "space-limit"]]);
  assert.equal(sentCopyGone(tasksFile, "a-ada", "main", first), "space-limit");
  assert.equal(sentCopyGone(tasksFile, "a-ada", "main", third), undefined);
  removeKeys(tasksFile, [here]);
  assert.equal(sentCopyGone(tasksFile, "a-ada", "main", third), "removed", "gone without being let go for space: removed");

  // Sent again, it is kept again, and today's.
  writeSnapshot(tasksFile, here, bytes("a"));
  assert.equal(sentCopyGone(tasksFile, "a-ada", "main", first), undefined);
});

test("what tasks delivered alone past the limit: nothing is let go, and the store says it is over", () => {
  const tasksFile = join(tempDir("kept-limit-"), "tasks.jsonl");
  keptOn(tasksFile, "t1", bytes("a"), 1);
  keptOn(tasksFile, "t2", bytes("b"), 2);
  assert.deepEqual(keepUnderLimit(tasksFile, 15 * KB), { released: 0, bytes: 20 * KB, over: true });
  assert.equal(keptUsage(tasksFile).entries, 2);
  const report = keptFilesReport(tasksFile, 15 * KB);
  assert.equal(report.attention, true);
  assert.match(report.lines.join("\n"), /what tasks delivered alone, none of which is let go: raise keptFilesLimitMB/);
});

test("a blob no entry links to is let go whatever the size: nothing can read it", () => {
  const tasksFile = join(tempDir("kept-limit-"), "tasks.jsonl");
  keptOn(tasksFile, "t1", bytes("a"), 1);
  const orphan = join(deliverablesDir(tasksFile), ".blobs", "0".repeat(64));
  mkdirSync(join(deliverablesDir(tasksFile), ".blobs"), { recursive: true });
  writeFileSync(orphan, "left by a crash between the blob and its link");
  assert.deepEqual(keepUnderLimit(tasksFile, 1024 * KB), { released: 0, bytes: 10 * KB, over: false });
  assert.equal(existsSync(orphan), false);
});

test("the page and /api/v1 read a sent file whose copy is gone as gone, and why; a kept one and a deliverable's are as they were", () => {
  const tasksFile = join(tempDir("kept-limit-"), "tasks.jsonl");
  const kept = writeSnapshot(tasksFile, sentFilesKey("a-ada", "main"), bytes("k"));
  const released = keptOn(tasksFile, sentFilesKey("a-ada", "main"), bytes("r"), 1);
  keepUnderLimit(tasksFile, 15 * KB);
  const entries = [
    { kind: "text", files: [{ name: "kept.txt", sha256: kept }, { name: "old.txt", sha256: released }, { name: "never.txt" }] },
    { kind: "tools" },
  ];
  const shown = withKeptState(entries, tasksFile, "a-ada", "main");
  assert.deepEqual(shown[0]!.files, [{ name: "kept.txt", sha256: kept }, { name: "old.txt", sha256: released, copyGone: "space-limit" }, { name: "never.txt" }]);
  assert.equal(shown[1], entries[1]);
  assert.equal(withKeptState(entries, undefined, "a-ada", "main"), entries, "no board, nothing to say");
});

test("near the limit is said from nine tenths on, by doctor and by the state Settings reads", () => {
  assert.deepEqual(limitState(89, 100), { usedBytes: 89, limitBytes: 100, share: 0.89, near: false, over: false });
  assert.equal(limitState(90, 100).near, true);
  assert.equal(limitState(101, 100).over, true);
  const tasksFile = join(tempDir("kept-limit-"), "tasks.jsonl");
  writeSnapshot(tasksFile, sentFilesKey("a-ada", "main"), bytes("a"));
  const fine = keptFilesReport(tasksFile, 1024 * KB);
  assert.deepEqual([fine.attention, fine.lines[0]], [false, "kept files: 10.0 KB of 1.0 MB (1%)"]);
  const near = keptFilesReport(tasksFile, 11 * KB);
  assert.equal(near.attention, true);
  assert.match(near.lines.join("\n"), /near the limit: past it the copies sent longest ago go first/);
});
