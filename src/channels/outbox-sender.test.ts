/** Sending under a receipt (INV-1460): retried on a blink, dropped on a verdict, in order per chat, resumed after a restart. */

import { test } from "node:test";
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { NotDelivered, Outbox } from "../host/outbox.ts";
import { OutboxSender } from "./outbox-sender.ts";

import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";

useTempDirCleanup();

function harness(): { outbox: Outbox; sender: OutboxSender; waits: number[]; log: string[]; events: string[]; cleanup: () => void } {
  const dir = tempDir("agentbox-outbox-sender-");
  const outbox = new Outbox(join(dir, "outbox.jsonl"));
  const waits: number[] = [];
  const log: string[] = [];
  const events: string[] = [];
  const sender = new OutboxSender(outbox, line => log.push(line), async ms => { waits.push(ms); }, undefined, (event, detail) => events.push(`${event} ${detail.chatKey} ${detail.attempts}`));
  return { outbox, sender, waits, log, events, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

test("a blink is retried with backoff and the receipt settles as sent; the same message is not sent twice", async () => {
  const { outbox, sender, waits, cleanup } = harness();
  try {
    let calls = 0;
    const adapter = { sendToChat: async () => { calls += 1; if (calls < 3) throw new NotDelivered("rejected before dispatch"); } };
    const purpose = { kind: "answer" as const, deliveryId: "d1" };
    assert.deepEqual(await sender.send({ adapter, chatKey: "feishu:oc_1", text: "late", purpose }), { delivered: true });
    assert.equal(calls, 3);
    assert.deepEqual(waits, [5_000, 10_000]);
    assert.deepEqual(outbox.pending(), []);
    assert.deepEqual(await sender.send({ adapter, chatKey: "feishu:oc_1", text: "late", purpose }), { delivered: true, duplicate: true });
    assert.equal(calls, 3, "a duplicate id sends nothing");
  } finally { cleanup(); }
});

test("three failures leave the message pending for a person, who can Retry it; a door's verdict drops it at once", async () => {
  const { outbox, sender, waits, events, cleanup } = harness();
  try {
    const down = { sendToChat: async () => { throw new NotDelivered("rejected before dispatch"); } };
    const result = await sender.send({ adapter: down, chatKey: "telegram:1", text: "x", purpose: { kind: "notice", about: "digest" } });
    assert.equal(result.delivered, false);
    assert.deepEqual(waits, [5_000, 10_000]);
    assert.equal(outbox.problems().length, 1);
    // Each try reaches the exception list (INV-1741), and a person's Retry tries once more, past the limit.
    assert.deepEqual(events, ["failed telegram:1 1", "failed telegram:1 2", "failed telegram:1 3"]);
    assert.deepEqual(await sender.retry("telegram:1", down), { tried: 1, sent: 0 });
    assert.equal(waits.length, 2, "a person's Retry is one try, not another round of backoff");
    assert.deepEqual(await sender.retry("telegram:1", { sendToChat: async () => {} }), { tried: 1, sent: 1 });
    assert.equal(events.at(-1), "sent telegram:1 5");
    assert.deepEqual(outbox.problems(), []);
    const gone = { sendToChat: async () => { throw new NotDelivered("bot was removed from chat", true); } };
    const dropped = await sender.send({ adapter: gone, chatKey: "telegram:2", text: "y", purpose: { kind: "notice", about: "digest" } });
    assert.equal(dropped.delivered, false);
    assert.equal(waits.length, 2, "no retry after a verdict");
    assert.deepEqual(outbox.pending().map(r => r.chatKey), []);
  } finally { cleanup(); }
});

test("messages to one chat go out in order, each waiting for the one before it", async () => {
  const { sender, cleanup } = harness();
  try {
    const sent: string[] = [];
    let first = true;
    const adapter = { sendToChat: async (_chat: string, text: string) => { if (first) { first = false; throw new NotDelivered("rejected before dispatch"); } sent.push(text); } };
    const a = sender.send({ adapter, chatKey: "feishu:oc_1", text: "ack", purpose: { kind: "ack", messageId: "m1" } });
    const b = sender.send({ adapter, chatKey: "feishu:oc_1", text: "result", purpose: { kind: "result", taskId: "t1" } });
    await Promise.all([a, b]);
    assert.deepEqual(sent, ["ack", "result"]);
  } finally { cleanup(); }
});

test("after a restart, what was pending goes again through the door it was for", async () => {
  const { outbox, sender, cleanup } = harness();
  try {
    outbox.enqueue({ id: "r1", chatKey: "feishu:oc_1", purpose: "attention under t3", text: "which region?" });
    outbox.enqueue({ id: "r2", chatKey: "feishu:oc_1", purpose: "notice", text: "gave up" });
    for (let i = 0; i < 3; i += 1) outbox.failed("r2", "x", "rejected");
    const sent: string[] = [];
    const resumed = await sender.resume(() => ({ sendToChat: async (_c: string, text: string) => { sent.push(text); } }));
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(resumed, 1, "the one past its attempts is a person's problem, not a retry");
    assert.deepEqual(sent, ["which region?"]);
    assert.deepEqual(outbox.pending().map(r => r.id), ["r2"]);
  } finally { cleanup(); }
});

test("a lost response never authorizes automatic, duplicate or chat-wide resend, regardless of wording", async () => {
  for (const message of ["forbidden", "chat not found", "230002", "ETIMEDOUT", "retry now"]) {
    const path = join(tempDir("uncertain-"), "outbox");
    let calls = 0;
    const adapter = { sendToChat: async () => { calls++; throw new Error(message); } };
    const payload = { adapter, chatKey: "test:1", text: "one", purpose: { kind: "notice" as const, about: "report" } };
    const open = () => new OutboxSender(new Outbox(path), () => {}, async () => assert.fail("no retry"));
    assert.equal((await open().send(payload)).delivered, false);
    assert.equal(await open().resume(() => adapter), 0);
    assert.equal((await open().retry(payload.chatKey, adapter)).tried, 0);
    assert.equal((await open().send(payload)).delivered, false);
    assert.equal(new Outbox(path).problems()[0]?.uncertain, true);
    assert.equal(calls, 1);
  }
});

test("crash cuts distinguish never dispatched, interrupted, and verified rejection", async () => {
  const path = join(tempDir("cut-"), "outbox");
  const outbox = new Outbox(path);
  for (const id of ["queued", "lost", "rejected"]) {
    outbox.enqueue({ id, chatKey: "test:1", purpose: "run", text: id });
    if (id !== "queued") outbox.dispatch(id);
    if (id === "rejected") outbox.failed(id, "not sent", "rejected");
  }
  const sent: string[] = [];
  const sender = new OutboxSender(new Outbox(path), () => {});
  assert.equal(await sender.resume(() => ({ sendToChat: async (_, text) => { sent.push(text); } })), 2);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(sent, ["queued", "rejected"]);
  assert.deepEqual(outbox.problems().map(r => r.id), ["lost"]);
});

test("a post-dispatch exception cannot settle a routine receipt or authorize a retry", async () => {
  const path = join(tempDir("receipt-unknown-"), "outbox.jsonl");
  let calls = 0;
  const open = () => new OutboxSender(new Outbox(path), () => {}, async () => assert.fail("unexpected retry"));
  const chatKey = "test:room";
  for (const message of ["forbidden", "chat not found", "timeout", "回执丢失"]) {
    const incident = "attempt-" + calls;
    const adapter = { sendToChat: async () => { calls++; throw Error(message); } };
    const input = { adapter, chatKey, text: "report", purpose: { kind: "notice" as const, about: "report", incident } };
    const result = await open().send(input);
    assert.equal(result.delivered, false);
    assert.equal(result.notSent, undefined);
    assert.equal(new Outbox(path).get(incident)?.status, "pending");
    const next = open();
    assert.equal(await next.resume(() => adapter), 0);
    assert.equal((await next.retry(chatKey, adapter)).tried, 0);
    assert.equal((await next.send(input)).delivered, false);
  }
  assert.equal(calls, 4);
});

test("an event result receipt survives a new day and different wording without merging siblings", async () => {
  const { outbox, cleanup } = harness();
  try {
    const sent: string[] = [];
    const adapter = { sendToChat: async (_chat: string, text: string) => { sent.push(text); } };
    const send = (day: number, eventReceipt: string, text: string) =>
      new OutboxSender(outbox, () => {}, undefined, () => new Date(Date.UTC(2026, 11, day))).send({
        adapter, chatKey: "test:room", text, purpose: { kind: "notice", about: "event result", eventReceipt },
      });
    assert.equal((await send(1, "event-1/fork-1", "answer")).delivered, true);
    assert.equal((await send(2, "event-1/fork-1", "edited")).duplicate, true);
    assert.equal((await send(2, "event-1/fork-2", "answer")).delivered, true);
    assert.deepEqual(sent, ["answer", "answer"]);
  } finally { cleanup(); }
});
