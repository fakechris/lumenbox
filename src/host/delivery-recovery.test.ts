import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DeliveryRecovery } from "./delivery-recovery.ts";
import { Deliveries, type Delivery } from "./deliveries.ts";
import { NotDelivered, Outbox } from "./outbox.ts";
import { TaskStore, type Task } from "./tasks.ts";
import { OutboxSender } from "../channels/outbox-sender.ts";
import { outboundId } from "./outbox.ts";
import { describePurpose } from "./outbound.ts";
import type { AdminAct } from "./admin-ledger.ts";
import { deliveryRecoveryRoute } from "../web/delivery-recovery-routes.ts";

import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";

useTempDirCleanup();

const NOW = new Date("2026-11-11T12:00:00Z");
function fixture() {
  const dir = tempDir("reply-recovery-"), queuePath = join(dir, "deliveries.jsonl"), decisionsPath = join(dir, "decisions.jsonl");
  const deliveries = new Deliveries(queuePath), outbox = new Outbox(join(dir, "outbox.jsonl")), tasks = new TaskStore(null);
  const task = tasks.create({ title: "Explain the speech models", requester: "person", assigneeId: "agent", sourceMessageId: "source", workRoot: { state: { id: "work", owner: "agent", conversation: "main", generation: 1, epoch: 0, status: "answered", messages: ["source"], peers: [], awaiting: [] } } })!;
  let current: Task | undefined = task, content = "The recovered answer", working = false, reads = 0;
  const sent: string[] = [];
  const delivery: Delivery = { id: "owed", recoveryVersion: 1, messageId: "source", kind: "request", agentId: "agent", conversation: "main", chatKey: "feishu:room", at: NOW.toISOString(), taskId: task.id, before: 0 };
  deliveries.open(delivery);
  const deps = { deliveries, outbox, decisionsPath, task: () => current, reply: () => { reads++; return content; }, isWorking: () => working, now: () => NOW, send: async (_row: Delivery, text: string) => { sent.push(text); } };
  return { dir, queuePath, decisionsPath, deliveries, outbox, task, delivery, sent, deps, recovery: new DeliveryRecovery(deps), setTask: (t: Task | undefined) => { current = t; }, setContent: (s: string) => { content = s; }, setWorking: (v: boolean) => { working = v; }, reads: () => reads, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

test("verified completed work can send its owed reply once without accepting or rewriting the task", async () => {
  const f = fixture(); try {
    f.setTask({ ...f.task, status: "done" });
    const before = JSON.stringify(f.deps.task());
    f.setWorking(true); assert.equal(f.recovery.preview("owed")!.phase, "waiting");
    await f.recovery.sweep(); assert.equal(f.sent.length, 0); f.setWorking(false);
    assert.equal(f.recovery.preview("owed")!.phase, "ready");
    await f.recovery.sweep(); await new DeliveryRecovery(f.deps).sweep();
    assert.deepEqual(f.sent, ["The recovered answer"]);
    assert.equal(JSON.stringify(f.deps.task()), before);
    assert.equal(f.recovery.preview("owed")!.phase, "sent");
    assert.equal(f.deliveries.entries().length, 0);
  } finally { f.cleanup(); }
});

test("missing requests, changed assignees and completed interactions are held with readable reasons", async () => {
  const f = fixture(); try {
    f.setTask(undefined); f.setContent("");
    let view = f.recovery.preview("owed")!;
    assert.match(view.title, /2026-11-11/); assert.equal(view.source, "missing"); assert.equal(view.canSend, false);
    await f.recovery.sweep(); assert.equal(f.sent.length, 0);
    await assert.rejects(f.recovery.send("owed", view.token, "operator"));
    f.setContent("The original answer"); f.setTask({ ...f.task, assigneeId: "other" });
    view = f.recovery.preview("owed")!; assert.equal(view.source, "conflict"); assert.equal(view.phase, "needs_review");
    await f.recovery.sweep(); assert.equal(f.sent.length, 0);
    f.setTask({ ...f.task, workRoot: { ...f.task.workRoot!, state: { ...f.task.workRoot!.state, conversation: "other-conversation" } } });
    assert.equal(f.recovery.preview("owed")!.source, "conflict");
    f.setTask({ ...f.task, workRoot: { ...f.task.workRoot!, state: { ...f.task.workRoot!.state, status: "cancelled" } } });
    assert.equal(f.recovery.preview("owed")!.canSend, false);
    assert.equal(f.recovery.allowReceipt({ purpose: describePurpose({ kind: "answer", deliveryId: "owed" }) }), false);
    f.setTask({ ...f.task, status: "done" }); f.deliveries.open({ ...f.delivery, kind: "interaction" });
    view = f.recovery.preview("owed")!; assert.match(view.reason, /interaction has ended/); assert.equal(view.phase, "needs_review");
  } finally { f.cleanup(); }
});

test("an operator previews a legacy reply before sending; changed contents invalidate its action token", async () => {
  const f = fixture(); try {
    f.deliveries.open({ ...f.delivery, messageId: undefined, at: "2026-09-01T00:00:00Z" });
    let view = f.recovery.preview("owed")!; assert.equal(view.phase, "needs_review");
    await f.recovery.sweep(); assert.equal(f.sent.length, 0);
    f.setContent("Changed answer");
    await assert.rejects(f.recovery.send("owed", view.token, "operator"), /changed/);
    view = f.recovery.preview("owed")!;
    const sent = await f.recovery.send("owed", view.token, "operator");
    assert.equal(sent.phase, "sent"); assert.deepEqual(f.sent, ["Changed answer"]);
  } finally { f.cleanup(); }
});

test("discard survives queue loss and restart, blocks already queued outbox retries, and leaves unrelated work alone", async () => {
  const f = fixture(); try {
    const purpose = describePurpose({ kind: "answer", deliveryId: "owed" });
    f.outbox.enqueue({ id: "receipt", chatKey: f.delivery.chatKey, purpose, text: "old reply" });
    const discarded = f.recovery.discard("owed", f.recovery.preview("owed")!.token, "operator");
    assert.equal(discarded.phase, "discarded"); assert.equal(f.outbox.pending().length, 0);
    writeFileSync(f.queuePath, ""); // A compacted queue is not the authority for this decision.
    const restarted = new DeliveryRecovery(f.deps);
    f.deliveries.open(f.delivery); // A stale callback tries to re-open the old debt.
    await restarted.sweep(); assert.equal(f.sent.length, 0);
    assert.equal(restarted.allowReceipt({ purpose }), false);
    assert.equal(restarted.allowReceipt({ purpose: "notice: other work" }), true);
    assert.equal(restarted.allowReceipt({ purpose: "answer owed as " }), false);
    assert.equal(restarted.preview("owed")!.phase, "discarded");
  } finally { f.cleanup(); }
});

test("a lost send is unknown after restart, never automatically repeated or called undone", async () => {
  const f = fixture(); let finish!: () => void;
  try {
    const recovery = new DeliveryRecovery({ ...f.deps, send: async () => new Promise<void>(resolve => { finish = resolve; }) });
    const sending = recovery.send("owed", recovery.preview("owed")!.token, "operator");
    const restarted = new DeliveryRecovery(f.deps), view = restarted.preview("owed")!;
    assert.equal(view.phase, "unknown");
    await restarted.sweep(); assert.equal(f.sent.length, 0);
    // The sweep wrote the cut-off send down as unknown, once (INV-2849), so the reply is listed and its person told: a preview from before that is stale.
    assert.throws(() => restarted.discard("owed", view.token, "operator"), /preview it again/);
    await restarted.sweep();
    const discarded = restarted.discard("owed", restarted.preview("owed")!.token, "operator");
    assert.equal(discarded.externalEffectUnconfirmed, true);
    finish(); await sending;
    assert.equal(restarted.preview("owed")!.phase, "discarded");
    assert.equal(restarted.preview("owed")!.externalEffectUnconfirmed, true);
  } finally { f.cleanup(); }
});

test("outbox rechecks disposition after backoff instead of reviving a discarded recovery", async () => {
  const f = fixture(); let release!: () => void, waiting!: () => void;
  try {
    const paused = new Promise<void>(resolve => { waiting = resolve; });
    let calls = 0;
    const sender = new OutboxSender(f.outbox, () => {}, async () => { waiting(); await new Promise<void>(resolve => { release = resolve; }); }, () => NOW, undefined, receipt => recovery.allowReceipt(receipt));
    const recovery = new DeliveryRecovery({ ...f.deps, send: async (row, text) => {
      const result = await sender.send({ adapter: { sendToChat: async () => { calls++; throw new NotDelivered("rejected before dispatch"); } }, chatKey: row.chatKey, text, purpose: { kind: "answer", deliveryId: row.id } });
      if (!result.delivered) throw new Error(result.why);
    } });
    const sending = recovery.send("owed", recovery.preview("owed")!.token, "operator");
    await paused; recovery.discard("owed", recovery.preview("owed")!.token, "operator"); release(); await sending;
    assert.equal(calls, 1); assert.equal(recovery.preview("owed")!.phase, "discarded");
    await new DeliveryRecovery(f.deps).sweep(); assert.equal(f.sent.length, 0);
  } finally { f.cleanup(); }
});

test("the inventory is paged before loading content, and reads do not close replaced-channel records", () => {
  const f = fixture(); try {
    for (let n = 0; n < 1600; n++) f.deliveries.open({ ...f.delivery, id: `old-${n}` });
    assert.equal(f.recovery.list(50).length, 50); assert.equal(f.reads(), 0);
    assert.equal(f.recovery.list(50, 50)[0]!.id, "old-49");
    const before = readFileSync(f.queuePath, "utf8");
    const replaced = new Deliveries(f.queuePath, { incarnationOf: () => 2 });
    const recovery = new DeliveryRecovery({ ...f.deps, deliveries: replaced });
    assert.equal(recovery.preview("owed")!.phase, "cancelled");
    assert.equal(readFileSync(f.queuePath, "utf8"), before);
  } finally { f.cleanup(); }
});

test("route access and stale previews protect disposition, an Admin's discard is on the record first; corrupt decisions fail closed", async () => {
  const f = fixture(); try {
    const row = f.recovery.preview("owed")!, url = new URL("http://localhost/api/deliveries/recovery?id=owed");
    const acts: AdminAct[] = [];
    const deps = { recovery: f.recovery, refused: () => false, readJson: async () => ({ id: "owed", action: "discard", token: row.token }), mayRead: () => false, by: "operator",
      standing: () => "unowned" as const, // a reply nobody on the roster is answered by: an Admin's to settle (web/reply-owner.ts)
      record: (act: AdminAct) => { acts.push(act); } };
    assert.equal((await deliveryRecoveryRoute("POST /api/deliveries/recovery", url, deps))!.status, 404);
    assert.equal(f.deliveries.entries().length, 1);
    const unwritable = { ...deps, mayRead: () => true, record: () => { throw new Error("ENOSPC"); } };
    assert.equal((await deliveryRecoveryRoute("POST /api/deliveries/recovery", url, unwritable))!.status, 503, "no line, no discard (INV-2366)");
    assert.equal(f.recovery.preview("owed")!.phase, row.phase, "the reply is where it was");
    assert.equal((await deliveryRecoveryRoute("POST /api/deliveries/recovery", url, { ...deps, mayRead: () => true }))!.status, 200);
    assert.deepEqual(acts.map(act => [act.act, act.subject, act.items?.[0]?.title]), [["delivery.discard", row.agentId, row.title]]);
    // A line that does not parse is one whose append was cut short: it is skipped and logged, and recovery goes on (INV-2848).
    // A line that parses and is not a decision is a damaged record, and still holds recovery.
    writeFileSync(f.decisionsPath, "{broken cancellation record\n");
    assert.doesNotThrow(() => f.recovery.preview("owed"));
    writeFileSync(f.decisionsPath, `${JSON.stringify({ schema: "delivery-disposition/v1", id: "owed", phase: "invented" })}\n`);
    assert.throws(() => f.recovery.preview("owed"), /Invalid delivery disposition/);
  } finally { f.cleanup(); }
});


test("a durable discard still fences recovery when closing the old queue fails", async () => {
  const f = fixture(); try {
    const preview = f.recovery.preview("owed")!;
    f.deliveries.close = () => { throw new Error("queue unavailable after durable decision"); };
    assert.throws(() => f.recovery.discard("owed", preview.token, "operator"));
    const reopened = new Deliveries(f.queuePath);
    const restarted = new DeliveryRecovery({ ...f.deps, deliveries: reopened });
    assert.equal(restarted.preview("owed")!.phase, "discarded");
    await restarted.sweep(); assert.equal(f.sent.length, 0);
    assert.equal(restarted.discard("owed", preview.token, "operator").phase, "discarded", "a repeated discard is idempotent");
    assert.equal(reopened.entries().length, 0, "the durable decision also resumes interrupted queue cleanup");
  } finally { f.cleanup(); }
});


test("a queued old payload cannot borrow a newly pinned reply's authority", async () => {
  const f = fixture(); let release!: () => void, started!: () => void;
  try {
    const blocked = new Promise<void>(resolve => { started = resolve; });
    const wire: string[] = [];
    const adapter = { sendToChat: async (_key: string, text: string) => { if (text === "notice") { started(); await new Promise<void>(resolve => { release = resolve; }); } wire.push(text); } };
    const sender = new OutboxSender(f.outbox, () => {}, undefined, () => NOW, undefined, receipt => recovery.authorizeReceipt(receipt));
    const recovery = new DeliveryRecovery({ ...f.deps, send: async (row, text) => {
      const result = await sender.send({ adapter, chatKey: row.chatKey, text, purpose: { kind: "answer", deliveryId: row.id } });
      if (!result.delivered) throw new Error(result.why);
    } });
    const notice = sender.send({ adapter, chatKey: f.delivery.chatKey, text: "notice", purpose: { kind: "notice", about: "test" } });
    await blocked;
    const purpose = describePurpose({ kind: "answer", deliveryId: "owed" });
    f.outbox.enqueue({ id: outboundId(f.delivery.chatKey, purpose, "old answer"), chatKey: f.delivery.chatKey, text: "old answer", purpose });
    await sender.resume(() => adapter);
    const sending = recovery.send("owed", recovery.preview("owed")!.token, "operator");
    release(); await notice; await sending;
    assert.deepEqual(wire, ["notice", "The recovered answer"]);
    assert.equal(recovery.preview("owed")!.phase, "sent");
  } finally { f.cleanup(); }
});

test("an unclaimed outbox reply is held; channel replacement during backoff fences its retry", async () => {
  const f = fixture(); let incarnation = 1, release!: () => void, started!: () => void;
  try {
    const deliveries = new Deliveries(f.queuePath, { incarnationOf: () => incarnation });
    const paused = new Promise<void>(resolve => { started = resolve; });
    let calls = 0;
    const adapter = { sendToChat: async () => { calls++; throw new NotDelivered("rejected before dispatch"); } };
    const sender = new OutboxSender(f.outbox, () => {}, async () => { started(); await new Promise<void>(resolve => { release = resolve; }); }, () => NOW, undefined, receipt => recovery.authorizeReceipt(receipt));
    const recovery = new DeliveryRecovery({ ...f.deps, deliveries, send: async (row, text) => {
      const result = await sender.send({ adapter, chatKey: row.chatKey, text, purpose: { kind: "answer", deliveryId: row.id } });
      if (!result.delivered) throw new Error(result.why);
    } });
    const purpose = describePurpose({ kind: "answer", deliveryId: "owed" });
    const id = outboundId(f.delivery.chatKey, purpose, "The recovered answer");
    f.outbox.enqueue({ id, chatKey: f.delivery.chatKey, text: "The recovered answer", purpose });
    assert.equal((await sender.retry(f.delivery.chatKey, adapter)).sent, 0);
    assert.equal(calls, 0, "a queued receipt alone cannot authorize a wire send");
    const sending = recovery.send("owed", recovery.preview("owed")!.token, "operator");
    await paused; incarnation = 2; release(); await sending;
    assert.equal(calls, 1, "the replaced channel must never receive the backoff retry");
    assert.equal(recovery.preview("owed")!.phase, "unknown");
  } finally { f.cleanup(); }
});

test("the original promise owns its reply until it settles, even between model turns", async () => {
  const f = fixture(); let release!: () => void;
  try {
    const original = f.recovery.trackOriginal("owed", () => new Promise<void>(resolve => { release = resolve; }));
    const view = f.recovery.preview("owed")!;
    assert.equal(view.phase, "waiting"); assert.equal(view.canDiscard, false);
    assert.throws(() => f.recovery.discard("owed", view.token, "operator"), /still active/);
    await f.recovery.sweep(); assert.equal(f.sent.length, 0);
    release(); await original;
    assert.equal(f.recovery.preview("owed")!.canDiscard, true);
  } finally { f.cleanup(); }
});

test("a held inventory uses one queue and execution snapshot per sweep, without loading 1600 bodies", async () => {
  const f = fixture(); try {
    f.setTask(undefined);
    for (let n = 0; n < 1600; n++) f.deliveries.open({ ...f.delivery, id: `held-${n}` });
    const entries = f.deliveries.entries.bind(f.deliveries); let scans = 0, snapshots = 0;
    f.deliveries.entries = () => { scans++; return entries(); };
    const recovery = new DeliveryRecovery({ ...f.deps, isWorking: () => { throw new Error("per-row ledger scan"); }, workingSnapshot: () => { snapshots++; return new Set<string>(); } });
    await recovery.sweep();
    assert.equal(scans, 1); assert.equal(snapshots, 1); assert.equal(f.reads(), 0); assert.equal(f.sent.length, 0);
  } finally { f.cleanup(); }
});


test("old transport receipts without a disposition never authorize automatic replay", async () => {
  for (const status of ["pending", "sent", "dropped"] as const) {
    const f = fixture(); try {
      const purpose = describePurpose({ kind: "answer", deliveryId: "owed" });
      f.outbox.enqueue({ id: "legacy-receipt", chatKey: f.delivery.chatKey, purpose, text: "Old wrapped answer" });
      if (status === "sent") f.outbox.sent("legacy-receipt");
      if (status === "dropped") f.outbox.dropped("legacy-receipt", "old failure");
      f.deliveries.open({ ...f.delivery, recoveryVersion: undefined });
      const view = f.recovery.preview("owed")!;
      assert.equal(view.phase, "unknown"); assert.equal(view.externalEffectUnconfirmed, true);
      await f.recovery.sweep(); assert.equal(f.sent.length, 0);
      for (let n = 0; n < 500; n++) {
        f.outbox.enqueue({ id: `unrelated-${n}`, chatKey: "other-room", purpose: "notice", text: "unrelated" });
        f.outbox.sent(`unrelated-${n}`);
      }
      const restarted = new DeliveryRecovery(f.deps);
      assert.equal(restarted.preview("owed")!.phase, "unknown", "queue compaction cannot erase observed uncertainty");
      await restarted.sweep(); assert.equal(f.sent.length, 0);
      const discarded = restarted.discard("owed", restarted.preview("owed")!.token, "operator");
      assert.equal(discarded.externalEffectUnconfirmed, true);
    } finally { f.cleanup(); }
  }
});


test("a legacy debt remains held even when its old transport evidence was compacted before recovery", async () => {
  const f = fixture(); try {
    f.deliveries.open({ ...f.delivery, recoveryVersion: undefined });
    assert.equal(f.recovery.preview("owed")!.phase, "needs_review");
    await f.recovery.sweep(); assert.equal(f.sent.length, 0);
    const view = f.recovery.preview("owed")!;
    await f.recovery.send("owed", view.token, "operator");
    assert.equal(f.sent.length, 1, "legacy delivery requires explicit preview approval");
  } finally { f.cleanup(); }
});
