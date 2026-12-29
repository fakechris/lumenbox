import assert from "node:assert/strict";
import { join } from "node:path";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";
import { drafts } from "./draft-resume.ts";

useTempDirCleanup();

const item = "report-1";
const original = "草稿 — check totals";
const content = (text: string) => ({ body: Buffer.from(text), remaining: ["verify"], references: ["source-1"] });
function setup() {
  const path = join(tempDir("draft-store-"), "versions.db");
  const rights = new Set(["read", "write", "select"]);
  const connect = (actor: string) => drafts(path, actor, (who, key, op) =>
    key === item && who !== "outsider" && rights.has(op) && (op !== "select" || who === "owner"));
  const owner = connect("owner");
  const old = connect("worker-a");
  return { connect, rights, owner, old, path };
}

test("offline recovery materializes only the selected revision in a fresh workspace", () => {
  const { old, connect, path } = setup();
  const box = tempDir("old-box-");
  const file = join(box, "report");
  const secret = "fixture-only-private-value";
  writeFileSync(join(box, "credentials"), secret);
  writeFileSync(file, original);
  const packet = { ...content(readFileSync(file, "utf8")), environment: { secret } };
  const saved = old.save(item, null, packet);
  writeFileSync(file, "unsynchronized edit");
  rmSync(box, { recursive: true });
  const worker = connect("worker-b");
  const start = performance.now();
  const draft = worker.read(item, saved.version);
  assert.equal(draft.state, "draft");
  if (draft.state !== "draft") assert.fail();
  const restored = join(tempDir("new-box-"), "report");
  writeFileSync(restored, draft.body, { flag: "wx" });
  const ms = performance.now() - start;
  assert.equal(readFileSync(restored, "utf8"), original);
  assert.equal(draft.author, "worker-a");
  assert.deepEqual(draft.remaining, ["verify"]);
  assert.deepEqual(draft.references, ["source-1"]);
  assert.equal(draft.coverage, "saved-only");
  assert.equal(readFileSync(path).includes(secret), false);
  assert.deepEqual(worker.read(item, "missing"), { state: "missing" });
  assert.throws(() => worker.read("another-report", saved.version), /denied/);
  console.log("resume-trial", JSON.stringify({ name: "offline", ms, payloadBytes: draft.body.length, packetBytes: Buffer.byteLength(JSON.stringify(draft)) }));
});

test("old and new workers preserve both branches after a person edits, selection checks the current head", () => {
  const { old, owner, connect } = setup();
  const first = old.save(item, null, content(original));
  const next = connect("worker-b");
  const continued = next.save(item, first.version, content("continued"));
  const edit = owner.save(item, continued.version, content("owner edit"));
  const late = old.save(item, first.version, content("late"));
  assert.equal(late.state, "conflict");
  assert.equal(late.head, edit.version);
  const choices = connect("owner").list(item);
  assert.equal(choices.head, edit.version);
  assert.deepEqual(choices.conflicts, [late.version]);
  for (const [version, text] of [[first.version, original], [edit.version, "owner edit"], [late.version, "late"]] as const) {
    const draft = owner.read(item, version);
    assert.ok(draft.state === "draft");
    assert.equal(draft.body.toString(), text);
  }
  assert.throws(() => old.choose(item, edit.version, late.version), /denied/);
  const newer = owner.save(item, edit.version, content("another edit"));
  assert.throws(() => owner.choose(item, edit.version, late.version), /changed/);
  const chosen = owner.choose(item, newer.version, late.version);
  const reopened = owner.read(item, chosen.version);
  assert.ok(reopened.state === "draft");
  assert.equal(reopened.body.toString(), "late");
  assert.equal(reopened.source, late.version);
  assert.equal(reopened.base, newer.version);
  assert.deepEqual(owner.list(item), { head: chosen.version, conflicts: [] });
  assert.equal(owner.read(item, newer.version).state, "draft");
});

test("current permission and original revision are required on each operation", () => {
  const { old, rights, owner, connect } = setup();
  const first = old.save(item, null, content(original));
  assert.throws(() => old.save(item, "unknown", content("bad")), /missing/);
  assert.throws(() => connect("outsider").read(item, first.version), /denied/);
  rights.delete("write");
  assert.throws(() => old.save(item, first.version, content("denied")), /denied/);
  assert.equal(owner.read(item, first.version).state, "draft");
  rights.delete("read");
  assert.throws(() => owner.read(item, first.version), /denied/);
  assert.throws(() => owner.list(item), /denied/);
  rights.add("read");
  assert.deepEqual(owner.list(item), { head: first.version, conflicts: [] });
});

test("damaged content cannot be restored or silently used as the next base", () => {
  const { old, owner, path } = setup();
  const first = old.save(item, null, content(original));
  const db = new DatabaseSync(path);
  try { db.exec("UPDATE revisions SET body = x'00'"); } finally { db.close(); }
  assert.throws(() => owner.read(item, first.version), /damaged/);
  assert.throws(() => old.save(item, first.version, content("next")), /damaged/);
});
