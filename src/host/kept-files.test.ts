import assert from "node:assert/strict";
import { existsSync, linkSync, mkdirSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";
import { keptMentioning, keptNeedSharing, keptUsage, removeAgent, removeDigests, removeKeys, shareKept } from "./kept-files.ts";
import { blobFile, deliverablesDir, digestOf, readSnapshot, sentFilesKey, writeSnapshot } from "./task-deliverables.ts";

useTempDirCleanup();

const REPORT = Buffer.from("the quarterly report, as handed over\n");
const CHART = Buffer.from("a chart nobody else was sent\n");

function home(): { home: string; tasksFile: string } {
  const dir = tempDir("kept-files-");
  return { home: dir, tasksFile: join(dir, "tasks.jsonl") };
}

test("the same bytes delivered on a task and sent in two conversations take their size once, and each key still reads them", () => {
  const { tasksFile } = home();
  const sentHere = sentFilesKey("a-ada", "main"), sentThere = sentFilesKey("a-ada", "feishu:chat-1");
  const sha256 = writeSnapshot(tasksFile, "t1", REPORT);
  writeSnapshot(tasksFile, sentHere, REPORT);
  writeSnapshot(tasksFile, sentThere, REPORT);
  writeSnapshot(tasksFile, sentHere, CHART);

  const usage = keptUsage(tasksFile);
  assert.equal(usage.bytes, REPORT.length + CHART.length, "one copy of the report, not three");
  assert.equal(usage.unsharedBytes, 3 * REPORT.length + CHART.length);
  assert.deepEqual([usage.entries, usage.copies, usage.taskKeys, usage.sentKeys], [4, 2, 1, 2]);
  assert.deepEqual([usage.taskBytes, usage.sentBytes], [REPORT.length, CHART.length], "bytes a task holds count as the task's even when a conversation sent them too");
  for (const key of ["t1", sentHere, sentThere]) assert.deepEqual(readSnapshot(tasksFile, key, { sha256 }), REPORT);
  assert.equal(statSync(blobFile(tasksFile, sha256)).nlink, 4, "the blob and its three entries are one inode");
});

test("letting go of a key removes only what nobody else holds: shared bytes stay until the last entry goes", () => {
  const { tasksFile } = home();
  const sent = sentFilesKey("a-ada", "main");
  const shared = writeSnapshot(tasksFile, "t1", REPORT);
  const own = writeSnapshot(tasksFile, sent, CHART);
  writeSnapshot(tasksFile, sent, REPORT);

  assert.deepEqual(removeKeys(tasksFile, [sent]), { entries: 2, bytes: CHART.length }, "the chart was the conversation's alone; the report is the task's too");
  assert.equal(existsSync(blobFile(tasksFile, own)), false);
  assert.deepEqual(readSnapshot(tasksFile, "t1", { sha256: shared }), REPORT, "the task's deliverable is untouched");
  assert.equal(existsSync(join(deliverablesDir(tasksFile), sent)), false, "the key's directory goes with its entries");

  assert.deepEqual(removeKeys(tasksFile, ["t1"]), { entries: 1, bytes: REPORT.length });
  assert.deepEqual(readdirSync(join(deliverablesDir(tasksFile), ".blobs")), [], "nothing is left on disk");
  assert.equal(keptUsage(tasksFile).bytes, 0);
});

test("a blob that is no longer its bytes is never linked to: the new entry is a copy of its own", () => {
  const { tasksFile } = home();
  const sha256 = writeSnapshot(tasksFile, "t1", REPORT);
  const blob = blobFile(tasksFile, sha256);
  removeKeys(tasksFile, ["t1"]);
  mkdirSync(join(deliverablesDir(tasksFile), ".blobs"), { recursive: true });
  writeFileSync(blob, "tampered");
  writeSnapshot(tasksFile, "t2", REPORT);
  assert.deepEqual(readSnapshot(tasksFile, "t2", { sha256 }), REPORT);
});

test("an agent deleted with its records takes its conversations' sent copies; archived, they stay for the records that can come back", () => {
  const { tasksFile } = home();
  const registry = (conversations: string[]) => {
    const removed: string[] = [];
    return {
      removed,
      listConversations: () => conversations.map(id => ({ id })),
      contextStore: () => ({ root: join(tasksFile, "no-routines", "x") }) as never,
      remove: (agentId: string, options: { archive: boolean }) => { removed.push(agentId); return options.archive ? { archivedTo: "/archive/ada" } : {}; },
    };
  };
  writeSnapshot(tasksFile, sentFilesKey("a-ada", "main"), CHART);
  writeSnapshot(tasksFile, sentFilesKey("a-ada", "feishu:chat-1"), REPORT);
  writeSnapshot(tasksFile, sentFilesKey("a-bo", "main"), REPORT);

  const archived = registry(["main", "feishu:chat-1"]);
  assert.deepEqual(removeAgent(archived, tasksFile, "a-ada", { archive: true }), { archivedTo: "/archive/ada" });
  assert.equal(keptUsage(tasksFile).entries, 3);

  const deleted = registry(["main", "feishu:chat-1"]);
  assert.deepEqual(removeAgent(deleted, tasksFile, "a-ada", { archive: false }), { kept: { entries: 2, bytes: CHART.length } }, "Bo sent the report too: its bytes stay");
  assert.deepEqual(deleted.removed, ["a-ada"], "the roster's removal happens either way");
  assert.deepEqual(readSnapshot(tasksFile, sentFilesKey("a-bo", "main"), { sha256: digestOf(REPORT) }), REPORT);
  assert.equal(keptUsage(tasksFile).entries, 1);
});

test("Forget finds a kept file by its text and removes it under every key that names it", () => {
  const { tasksFile } = home();
  writeSnapshot(tasksFile, "t1", REPORT);
  writeSnapshot(tasksFile, sentFilesKey("a-ada", "main"), REPORT);
  writeSnapshot(tasksFile, "t2", CHART);
  const found = keptMentioning(tasksFile, "QUARTERLY");
  assert.deepEqual(found, [digestOf(REPORT)], "one file, however many keys");
  assert.equal(removeDigests(tasksFile, found), 1);
  assert.equal(readSnapshot(tasksFile, "t1", { sha256: digestOf(REPORT) }), undefined);
  assert.deepEqual(keptMentioning(tasksFile, "quarterly"), []);
  assert.deepEqual(readSnapshot(tasksFile, "t2", { sha256: digestOf(CHART) }), CHART);
});

test("format 3: entries written one copy each become links to one blob per digest, without copying bytes, and a second pass changes nothing", () => {
  const { home: dir, tasksFile } = home();
  // The layout before: a file per key, the same bytes twice, and an entry that no longer matches its name.
  const legacy = (key: string, name: string, bytes: Buffer | string) => {
    mkdirSync(join(deliverablesDir(tasksFile), key), { recursive: true });
    writeFileSync(join(deliverablesDir(tasksFile), key, name), bytes, { mode: 0o444 });
  };
  const report = digestOf(REPORT), chart = digestOf(CHART);
  legacy("t1", report, REPORT);
  legacy("t2", report, REPORT);
  legacy("t2", chart, CHART);
  legacy("t3", chart, "altered since");
  const firstIno = statSync(join(deliverablesDir(tasksFile), "t1", report)).ino;
  assert.equal(keptNeedSharing(dir), true);
  assert.equal(keptUsage(tasksFile).bytes, 2 * REPORT.length + CHART.length + "altered since".length);

  shareKept(dir);
  assert.equal(keptNeedSharing(dir), true, "the altered entry is left as it is, and so still unshared");
  assert.equal(statSync(blobFile(tasksFile, report)).ino, firstIno, "the first entry became the blob: linked, not copied");
  assert.equal(keptUsage(tasksFile).bytes, REPORT.length + CHART.length + "altered since".length, "the duplicate's space came back");
  for (const [key, sha256, bytes] of [["t1", report, REPORT], ["t2", report, REPORT], ["t2", chart, CHART]] as const) assert.deepEqual(readSnapshot(tasksFile, key, { sha256 }), bytes);
  assert.equal(readSnapshot(tasksFile, "t3", { sha256: chart }), undefined, "still refused, as before");
  assert.equal(statSync(join(deliverablesDir(tasksFile), "t2", report)).mode & 0o777, 0o444);

  const before = JSON.stringify(keptUsage(tasksFile));
  shareKept(dir);
  assert.equal(JSON.stringify(keptUsage(tasksFile)), before);
});

test("format 3 meets its own half-finished work: a pass interrupted between its link and its rename is finished by the next", () => {
  const { home: dir, tasksFile } = home();
  const report = digestOf(REPORT), entry = (key: string) => join(deliverablesDir(tasksFile), key, report);
  for (const key of ["t1", "t2"]) {
    mkdirSync(join(deliverablesDir(tasksFile), key), { recursive: true });
    writeFileSync(entry(key), REPORT, { mode: 0o444 });
  }
  // As far as the first pass got: t1 became the blob, and t2's replacement link was made but not renamed over it.
  mkdirSync(join(deliverablesDir(tasksFile), ".blobs"));
  linkSync(entry("t1"), blobFile(tasksFile, report));
  linkSync(blobFile(tasksFile, report), `${entry("t2")}.share`);
  shareKept(dir);
  assert.equal(keptNeedSharing(dir), false);
  assert.deepEqual(readdirSync(join(deliverablesDir(tasksFile), "t2")), [report], "no leftover beside the entry");
  assert.equal(keptUsage(tasksFile).bytes, REPORT.length);
  assert.equal(keptNeedSharing(tempDir("kept-empty-")), false, "a home with no store has nothing to do");
});
