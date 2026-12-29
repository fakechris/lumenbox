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
const secret = "fixture-only-private-value";
let serial = 0;
const content = (text: string) => ({ operation: "save-" + ++serial, body: Buffer.from(text), remaining: ["verify"], references: ["source-1"] });
function setup() {
  const path = join(tempDir("draft-store-"), "versions.db");
  const rights = new Set(["read", "write", "select"]);
  const connect = (actor: string) => drafts(path, actor, (who, key, op) =>
    key === item && who !== "outsider" && rights.has(op) && (op !== "select" || who === "owner"), [secret]);
  const owner = connect("owner");
  const old = connect("worker-a");
  return { connect, rights, owner, old, path };
}

test("offline recovery materializes only the selected revision in a fresh workspace", () => {
  const { old, connect, path } = setup();
  const box = tempDir("old-box-");
  const file = join(box, "report");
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
  const packetBytes = Buffer.from(JSON.stringify({ ...draft, body: draft.body.toString("base64") }));
  const received = JSON.parse(packetBytes.toString());
  writeFileSync(restored, Buffer.from(received.body, "base64"), { flag: "wx" });
  const ms = performance.now() - start;
  assert.equal(readFileSync(restored, "utf8"), original);
  assert.equal(received.version, saved.version);
  assert.equal(draft.author, "worker-a");
  assert.deepEqual(draft.remaining, ["verify"]);
  assert.deepEqual(draft.references, ["source-1"]);
  assert.equal(draft.coverage, "saved-only");
  assert.equal(readFileSync(path).includes(secret), false);
  assert.deepEqual(worker.read(item, "missing"), { state: "missing" });
  assert.throws(() => worker.read("another-report", saved.version), /denied/);
  console.log("resume-trial", JSON.stringify({ name: "offline", ms, payloadBytes: draft.body.length, packetBytes: packetBytes.length }));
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

test("revocation before commit rolls back the revision and does not consume a conflict", () => {
  const { owner, old, path } = setup();
  const base = owner.save(item, null, content("base"));
  const late = old.save(item, null, content("concurrent creation"));
  assert.equal(late.state, "conflict");
  let checks = 0;
  const expiring = drafts(path, "owner", (_who, _item, action) => action !== "select" || ++checks < 3, [secret]);
  assert.throws(() => expiring.choose(item, base.version, late.version), /denied/);
  assert.deepEqual(owner.list(item), { head: base.version, conflicts: [late.version] });
  const resolved = owner.choose(item, base.version, late.version);
  assert.throws(() => owner.choose(item, resolved.version, late.version), /missing conflict/);
});

test("owner may retain current work while preserving a conflicting draft for inspection", () => {
  const { owner, old } = setup();
  const current = owner.save(item, null, content("keep this"));
  const late = old.save(item, null, content("alternative"));
  const retained = owner.choose(item, current.version, late.version, "current");
  assert.deepEqual(owner.list(item), { head: retained.version, conflicts: [] });
  const copy = owner.read(item, retained.version);
  assert.ok(copy.state === "draft");
  assert.equal(copy.body.toString(), "keep this");
  assert.equal(copy.source, current.version);
  assert.equal(owner.read(item, late.version).state, "draft");
});

test("retry after a lost save acknowledgement returns the original version without a conflict", () => {
  const { old, connect, owner } = setup();
  const request = content("save once");
  const saved = old.save(item, null, request);
  const edited = owner.save(item, saved.version, content("newer"));
  const retry = connect("worker-a").save(item, null, request);
  assert.deepEqual(retry, saved);
  assert.throws(() => old.save(item, null, { ...request, body: Buffer.from("different") }), /operation/);
  assert.deepEqual(owner.list(item), { head: edited.version, conflicts: [] });
});

test("a damaged head marker cannot move the current version back", () => {
  const { old, owner, path } = setup();
  const first = old.save(item, null, content(original));
  const edit = owner.save(item, first.version, content("latest"));
  const db = new DatabaseSync(path);
  try { db.prepare("UPDATE revisions SET conflict=1 WHERE version=?").run(edit.version); } finally { db.close(); }
  assert.throws(() => old.save(item, first.version, content("late")), /damaged/);
  assert.equal(old.read(item, first.version).state, "draft");
});

test("explicitly known credentials in selected bytes or identifiers never leave the workspace", () => {
  const { old, path } = setup();
  for (const part of [{ body: Buffer.from("prefix " + secret) }, { references: [secret] }, { remaining: [secret] }]) {
    assert.throws(() => old.save(item, null, { ...content(original), ...part }), /credential/);
  }
  assert.deepEqual(old.list(item), { head: null, conflicts: [] });
  assert.equal(readFileSync(path).includes(secret), false);
});

test("an explicitly selected older version can seed a fresh worker without replacing the newer head", () => {
  const { old, connect, owner } = setup();
  const first = old.save(item, null, content(original));
  const edit = owner.save(item, first.version, content("newer"));
  const fresh = connect("worker-c");
  const draft = fresh.read(item, first.version);
  assert.ok(draft.state === "draft");
  const result = fresh.save(item, draft.version, content(draft.body.toString() + " checked"));
  assert.equal(result.state, "conflict");
  assert.deepEqual(owner.list(item), { head: edit.version, conflicts: [result.version] });
  const alternate = owner.read(item, result.version);
  assert.ok(alternate.state === "draft");
  assert.equal(alternate.base, first.version);
  assert.equal(alternate.author, "worker-c");
  assert.equal(alternate.body.toString(), original + " checked");
});
