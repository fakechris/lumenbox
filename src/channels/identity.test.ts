/**
 * Tests for channel records (docs/22 §4, §7 item 2, first slice).
 *
 * Three properties worth pinning: the grandfathered rows exist with their type as
 * their immutable id, so every recorded chatKey and allow-list entry keeps
 * working; the file survives reloads without re-minting; and namespace
 * replacement is *refused*, not half-supported — an incarnation other than 1
 * fails the load, because bumping it before the identity-link migration exists
 * would let a colliding vendor subject inherit an old principal.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { GRANDFATHERED_TYPES, ensureChannelRecords, removeChannelRecord, roomDecision, upsertChannelRecord } from "./identity.ts";

import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";

useTempDirCleanup();

function tempPath(): { path: string; cleanup: () => void } {
  const dir = tempDir("agentbox-channel-identity-");
  return { path: join(dir, "channels.json"), cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

test("first contact mints the grandfathered rows: id is the type, incarnation 1", () => {
  const { path, cleanup } = tempPath();
  try {
    const records = ensureChannelRecords(path, "box_test");
    assert.deepEqual(
      records.map(r => r.id).sort(),
      [...GRANDFATHERED_TYPES].sort()
    );
    for (const record of records) {
      assert.equal(record.id, record.type);
      assert.equal(record.incarnation, 1);
      assert.equal(record.boxId, "box_test");
    }

    const again = ensureChannelRecords(path, "box_test");
    assert.deepEqual(again, records, "a reload re-mints nothing");
  } finally {
    cleanup();
  }
});

test("a custom row survives reloads and missing grandfathered rows are re-added", () => {
  const { path, cleanup } = tempPath();
  try {
    const records = ensureChannelRecords(path, "box_test");
    const custom = {
      id: "feishu-work",
      type: "feishu" as const,
      name: "工作飞书",
      incarnation: 1,
      boxId: "box_test",
      createdAt: new Date().toISOString(),
    };
    // Operator adds a second door by hand (the supported path until a UI exists),
    // and accidentally drops a grandfathered row while editing.
    writeFileSync(
      path,
      `${JSON.stringify({ channels: [records[0], custom] }, null, 2)}\n`,
      "utf8"
    );
    const reloaded = ensureChannelRecords(path, "box_test");
    assert.ok(reloaded.some(r => r.id === "feishu-work"));
    for (const type of GRANDFATHERED_TYPES) {
      assert.ok(reloaded.some(r => r.id === type), `${type} row restored`);
    }
  } finally {
    cleanup();
  }
});

test("an incarnation other than 1 refuses to load — replacement is unbuilt", () => {
  const { path, cleanup } = tempPath();
  try {
    const records = ensureChannelRecords(path, "box_test");
    const bumped = records.map(r => (r.id === "feishu" ? { ...r, incarnation: 2 } : r));
    writeFileSync(path, `${JSON.stringify({ channels: bumped }, null, 2)}\n`, "utf8");
    assert.throws(() => ensureChannelRecords(path, "box_test"), /replacement/i);
  } finally {
    cleanup();
  }
});

test("a corrupt file throws instead of silently re-minting identities", () => {
  const { path, cleanup } = tempPath();
  try {
    writeFileSync(path, "{not json", "utf8");
    assert.throws(() => ensureChannelRecords(path, "box_test"), /channels\.json/);
  } finally {
    cleanup();
  }
});

test("upsert creates a feishu door and edits only what may change", () => {
  const { path, cleanup } = tempPath();
  try {
    const created = ensureUpsert(path, { id: "feishu-work", type: "feishu", name: "工作飞书", defaultAgent: "Bob" });
    const row = created.find(r => r.id === "feishu-work")!;
    assert.equal(row.name, "工作飞书");
    assert.equal(row.defaultAgent, "Bob");
    assert.equal(row.incarnation, 1);

    // name and defaultAgent change; clearing the default with "" removes it.
    const edited = ensureUpsert(path, { id: "feishu-work", type: "feishu", defaultAgent: "" });
    const after = edited.find(r => r.id === "feishu-work")!;
    assert.equal(after.name, "工作飞书", "an omitted name keeps its value");
    assert.equal(after.defaultAgent, undefined);

    // type is immutable, like id; telegram stays refused until parameterized.
    assert.throws(() => ensureUpsert(path, { id: "feishu-work", type: "dingtalk" }), /immutable/);
    assert.throws(() => ensureUpsert(path, { id: "tg-2", type: "telegram" }), /parameterized/);
    // dingtalk is parameterized now; a second door of it is ordinary.
    assert.ok(ensureUpsert(path, { id: "ding-2", type: "dingtalk" }).some(r => r.id === "ding-2"));
    // An id that is another adapter's namespace is refused outright.
    assert.throws(() => ensureUpsert(path, { id: "dingtalk", type: "feishu" }), /namespace/);
    assert.throws(() => ensureUpsert(path, { id: "Feishu Work", type: "feishu" }), /cannot be a channel id/);
  } finally {
    cleanup();
  }

  function ensureUpsert(p: string, input: Parameters<typeof upsertChannelRecord>[1]) {
    return upsertChannelRecord(p, input, "box_test");
  }
});

test("a custom door can be removed; the grandfathered ones cannot", () => {
  const { path, cleanup } = tempPath();
  try {
    upsertChannelRecord(path, { id: "feishu-work", type: "feishu" }, "box_test");
    const after = removeChannelRecord(path, "feishu-work", "box_test");
    assert.ok(!after.some(r => r.id === "feishu-work"));
    assert.throws(() => removeChannelRecord(path, "feishu", "box_test"), /grandfathered/);
  } finally {
    cleanup();
  }
});

test("room decisions require exact stable keys for the configured door", () => {
  const rules = { by: "chatKey" as const, allow: ["team:A", "team:B"], deny: ["team:B"] };
  assert.equal(roomDecision(rules, "team", "team:A"), "answer");
  assert.equal(roomDecision(rules, "team", "team:B"), "refuse");
  for (const key of ["team:a", "team:AB", "team:C"]) assert.equal(roomDecision(rules, "team", key), "refuse");
  for (const key of [undefined, "", "other:A", "team:"]) assert.equal(roomDecision(rules, "team", key), "unknown");
  const blocked = { ...rules, allow: [] };
  assert.equal(roomDecision(blocked, "team", "team:B"), "refuse");
  assert.equal(roomDecision(blocked, "team", "team:C"), "answer");
  assert.equal(roomDecision(blocked, "team", undefined), "unknown");
  assert.equal(roomDecision(undefined, "team", undefined), "answer");
  assert.equal(roomDecision({ allow: [], deny: [] }, "team", undefined), "answer");
  for (const deny of [["team:B"], ["[Internal]"], ["   "]]) {
    assert.equal(roomDecision({ allow: [], deny }, "team", "team:A"), "migrate");
  }
  assert.equal(roomDecision({ ...rules, deny: ["another:B"] }, "team", "team:A"), "migrate");
});

test("legacy rules survive edits, stay closed and migrate only with verified IDs", () => {
  const { path, cleanup } = tempPath();
  try {
    const door = { id: "team", type: "feishu" as const };
    const autoJoin = { by: "chatKey" as const, allow: ["team:A"], deny: ["team:B"] };
    const rows = upsertChannelRecord(path, { ...door, autoJoin, guest: "off" }, "box");
    const row = rows.find(r => r.id === door.id)!;
    assert.deepEqual(row.autoJoin, autoJoin);
    row.autoJoin = { allow: ["team:A"], deny: [] };
    writeFileSync(path, JSON.stringify({ channels: rows }));
    const changed = upsertChannelRecord(path, { ...door, name: "Support" }, "box").find(r => r.id === door.id)!;
    assert.equal(roomDecision(changed.autoJoin, "team", "team:A"), "migrate");
    assert.throws(() => upsertChannelRecord(path, { ...door, autoJoin: row.autoJoin }, "box"), /chatKey/);
    upsertChannelRecord(path, { ...door, autoJoin }, "box");
    const active = ensureChannelRecords(path, "box").find(r => r.id === door.id)!;
    assert.equal(active.guest, "off");
    assert.equal(roomDecision(active.autoJoin, "team", "team:A"), "answer");
    assert.equal(roomDecision(active.autoJoin, "team", "team:B"), "refuse");
  } finally { cleanup(); }
});

test("a legacy default migrates once, including an unresolved label that is later reused", () => {
  const { path } = tempPath(), id = "12345678-1234-1234-1234-123456789abc";
  upsertChannelRecord(path, { id: "feishu", type: "feishu", defaultAgent: "Editor" }, "box");
  upsertChannelRecord(path, { id: "dingtalk", type: "dingtalk", defaultAgent: "Lost" }, "box");
  ensureChannelRecords(path, "box", name => name === "Editor" ? id : undefined);
  const rows = ensureChannelRecords(path, "box", () => assert.fail("must not rebind after reuse"));
  assert.equal(rows.find(row => row.id === "feishu")?.defaultAgent, id);
  const missing = rows.find(row => row.id === "dingtalk")!;
  assert.equal(missing.defaultAgent, undefined);
  assert.equal(missing.unresolvedDefault, "Lost");
  const fixed = upsertChannelRecord(path, { id: "dingtalk", type: "dingtalk", defaultAgent: id }, "box");
  assert.equal(fixed.find(row => row.id === "dingtalk")?.unresolvedDefault, undefined);
});
