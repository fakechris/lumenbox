import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { OutboxSender } from "../channels/outbox-sender.ts";
import { ExceptionLedger, noteRoutineHelp } from "../host/exceptions.ts";
import { NotDelivered, Outbox } from "../host/outbox.ts";
import { RoutineGrantLedger } from "../host/routine-grants.ts";
import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";
import { receiptChecks } from "./routine-receipts.ts";

useTempDirCleanup();

function setup() {
  const dir = tempDir("routine-retry-");
  const path = join(dir, "outbox");
  const exceptions = new ExceptionLedger(join(dir, "exceptions"));
  const grants = new RoutineGrantLedger({ path: join(dir, "grants") });
  const declaration = { action: "send_message", channel: "feishu", target: "room" } as const;
  const slug = "daily", agentId = "ada", boxId = "home", chatKey = "feishu:room";
  const state = { incarnation: 1, hash: "a".repeat(64), owner: "chris", address: "feishu:private", stopped: false, online: false, reads: true, calls: 0, day: 1 };
  const approve = () => grants.approve({ slug, agentId, grants: [declaration], contentHash: state.hash, by: "user:chris" });
  const grantId = approve().id;
  const adapter = { async sendToChat() { state.calls++; if (!state.online) throw new NotDelivered("offline"); } };
  const input = { adapter, chatKey, text: "report", purpose: { kind: "routine", slug, grantId, delivery: { declaration, slug, agentId, grantId, boxId } } } as const;
  const check = receiptChecks({
    incarnationOf: () => state.incarnation, grants, exceptions, ordinary: () => ({ allow: true }), box: () => boxId, stopped: () => state.stopped, refused: () => undefined,
    owner: () => state.owner, address: () => state.address, admin: () => false,
    resolve: async () => state.reads ? { slug, boxId, contentHash: state.hash, declared: [declaration], dir, files: {} } : undefined,
  });
  const sender = (wait = async () => {}) => new OutboxSender(new Outbox(path), () => {}, wait, () => new Date(2026, 1, state.day), undefined, check);
  return { state, input, approve, grants, sender, exceptions, outbox: new Outbox(path) };
}

test("a retry after backoff needs the exact grant and current files", async () => {
  for (const change of ["edit", "revoke", "replace", "channel"]) {
    const h = setup();
    const result = await h.sender(async () => {
      h.state.online = true;
      if (change === "channel") h.state.incarnation++;
      if (change === "edit") h.state.hash = "b".repeat(64);
      if (change === "revoke") h.grants.revoke("daily", "user:chris", undefined, "ada");
      if (change === "replace") h.approve();
    }).send(h.input);
    assert.equal(result.delivered, false);
    assert.equal(h.state.calls, 1);
    assert.equal(h.outbox.entries()[0]?.status, "dropped");
  }
});

test("restart and operator retry recheck the persisted grant, including after compaction", async () => {
  const h = setup();
  h.state.reads = false;
  await h.sender().send(h.input);
  for (let n = 0; n < 500; n++) h.outbox.sent(String(n));
  assert.equal(h.outbox.pending()[0]?.routine?.agentId, "ada");
  h.state.reads = true;
  h.state.online = true;
  h.state.stopped = true;
  assert.equal(await h.sender().resume(() => h.input.adapter), 1);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.state.calls, 0);
  h.state.stopped = false;
  assert.equal((await h.sender().retry(h.input.chatKey, h.input.adapter)).sent, 1);
  assert.equal(h.state.calls, 1);
});

test("private reminders recheck recipient, address and resolution, and do not repeat tomorrow", async () => {
  for (const change of ["owner", "address", "resolved", "notified", "none"]) {
    const h = setup();
    noteRoutineHelp(h.exceptions, "daily", "ada", "credential", "chris");
    const id = h.exceptions.list()[0]!.id;
    const input = { ...h.input, chatKey: h.state.address, purpose: { kind: "notice", about: "routine help " + id, help: { id, person: "chris" } } } as const;
    await h.sender(async () => {
      h.state.online = true;
      if (change === "owner") h.state.owner = "someone";
      if (change === "address") h.state.address = "feishu:other";
      if (change === "resolved") h.exceptions.succeeded({ kind: "routine", subject: "daily", agent: "ada", routineDone: true });
      if (change === "notified") h.exceptions.notified(id);
    }).send(input);
    h.state.day++;
    await h.sender().send({ ...input, text: "another locale" });
    await h.sender().retry(input.chatKey, input.adapter);
    assert.equal(h.state.calls, change === "none" ? 2 : 1, change);
  }
});

test("manual replay rejects legacy unbound sends while ordinary notices retain daily deduplication", async () => {
  const h = setup();
  h.state.online = true;
  const { chatKey, adapter } = h.input;
  h.outbox.enqueue({ id: "old", chatKey, text: "legacy", purpose: "routine daily (grant old)" });
  h.outbox.enqueue({ id: "private", chatKey, text: "legacy", purpose: "notice: routine help old" });
  assert.deepEqual(await h.sender().retry(chatKey, adapter), { tried: 2, sent: 0 });
  assert.equal(h.outbox.pending().length, 0);
  const ordinary = { adapter, chatKey, text: "healthy", purpose: { kind: "notice", about: "health" } } as const;
  await h.sender().send(ordinary);
  await h.sender().send(ordinary);
  assert.equal(h.state.calls, 1);
  h.state.day++;
  await h.sender().send(ordinary);
  assert.equal(h.state.calls, 2);
});
