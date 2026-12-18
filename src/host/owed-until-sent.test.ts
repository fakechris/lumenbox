/**
 * What is owed stays owed until it went (INV-2849): a chat's reply, and an approved Outbox draft.
 *
 * The rows the waits' matrices (approval-endings-matrix.test.ts, person-waits-matrix.test.ts) leave to the delivery
 * machinery: a reply is closed in the owed ledger only after its send; a draft has an owner from "approved" until
 * "delivered", across a restart; and what an agent is told about a draft agrees with what its receipt says.
 */

import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { OutboxSender } from "../channels/outbox-sender.ts";
import { replied } from "../channels/reply-outcome.ts";
import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";
import { inboxItems } from "../web/client-api/inbox.ts";
import { type DecisionWorld, decisionsFor } from "../web/decisions.ts";
import { operationalNotice, owedReplyBlockers, tellOfUnsent, unsentNotice, unsentRecipients } from "../web/unsent-replies.ts";
import { resolveLocale } from "../i18n/locale.ts";
import { ignoredText } from "./attention.ts";
import { Deliveries, type Delivery } from "./deliveries.ts";
import { DeliveryRecovery, type UnsentReply } from "./delivery-recovery.ts";
import { describePurpose } from "./outbound.ts";
import { NotDelivered, Outbox, OUTBOX_MAX_ATTEMPTS, outboundId } from "./outbox.ts";
import { carryDraft, unsendDraft } from "./outbox-carry.ts";
import { DRAFT_RESUME_MS, OutboxDrafts } from "./outbox-drafts.ts";
import { PolicyGate } from "./policy.ts";
import { TaskStore } from "./tasks.ts";

useTempDirCleanup();

const NOW = new Date("2026-12-10T12:00:00Z");

// ── a chat's reply ──────────────────────────────────────────────────────────────────────

/** The owed ledger, the recovery machine and one reply owed, over one home; `again()` is the next process. */
function replyWorld() {
  const dir = tempDir("agentbox-owed-reply-");
  const tasks = new TaskStore(null);
  const task = tasks.create({ title: "Explain the speech models", requester: "person", assigneeId: "agent", sourceMessageId: "source", workRoot: { state: { id: "work", owner: "agent", conversation: "main", generation: 1, epoch: 0, status: "answered", messages: ["source"], peers: [], awaiting: [] } } as never })!;
  const recovered: string[] = [], notices: UnsentReply[] = [];
  const open = () => {
    const deliveries = new Deliveries(join(dir, "deliveries.jsonl")), outbox = new Outbox(join(dir, "outbox.jsonl"));
    const recovery = new DeliveryRecovery({ deliveries, outbox, decisionsPath: join(dir, "decisions.jsonl"), task: () => task, reply: () => "The answer", isWorking: () => false, now: () => NOW, send: async (_row, text) => { recovered.push(text); }, onUnsent: reply => notices.push(reply) });
    // "Needs you" as the page reads it, and the client API's inbox over the same projection.
    const records: DecisionWorld = {
      tasks: () => [], questions: () => [], approvals: () => [], drafts: () => [], paused: () => [], exceptions: () => [], routinesHeld: async () => [],
      undeliverable: () => [], unanswered: () => [], nameOf: id => (id === "agent" ? "Ada" : id), personIds: () => new Set(), agentIds: () => new Set(["agent"]), chatKeyOf: () => undefined,
      active: () => false, checkPending: () => false, workOf: () => "/home/box/work", defaultBoxId: () => "box", unsentReplies: () => recovery.unsent().map(reply => ({ ...reply, standing: "owner" as const })), // whose it is: web/reply-owner.test.ts
    };
    const viewer = { principalId: "p-chris", identities: [], sees: { box: () => true, agent: () => true, task: () => true }, all: true };
    const needsYou = async () => (await decisionsFor(records, viewer, NOW)).mine;
    const inbox = async () => {
      const call = { caller: { person: { id: "p-chris", name: "Chris", role: "admin" }, credential: { kind: "personal" } }, params: {},
        deps: { world: { reachOf: () => viewer.sees, tasks: () => [] }, decisions: { inbox: async () => { const found = await decisionsFor(records, viewer, NOW); return { items: [...found.mine, ...found.unread], approvals: [], drafts: [], tasks: [], secrets: [] }; } } } };
      return inboxItems(call as never);
    };
    return { deliveries, recovery, needsYou, inbox };
  };
  const first = open();
  const delivery: Delivery = { id: "owed", recoveryVersion: 1, messageId: "source", kind: "request", agentId: "agent", conversation: "main", chatKey: "feishu:room", at: NOW.toISOString(), taskId: task.id, before: 0 };
  first.deliveries.open(delivery);
  return { ...first, recovered, notices, again: open };
}

test("a reply is closed in the owed ledger only after the channel's send: owed while it goes, closed when it went", async () => {
  const w = replyWorld();
  assert.equal(w.recovery.claimOriginal("owed"), true);
  assert.deepEqual(w.deliveries.pending().map(row => row.id), ["owed"], "the turn has ended and the reply is still owed");
  assert.equal(w.recovery.preview("owed")!.phase, "sending");
  await w.recovery.sweep();
  assert.deepEqual(w.recovered, [], "the sweep leaves a send that is under way alone: nothing goes twice");
  w.recovery.settleOriginal("owed", { sent: true });
  assert.deepEqual(w.deliveries.pending(), []);
  assert.equal(w.recovery.preview("owed")!.phase, "sent");
  w.recovery.settleOriginal("owed", { sent: false, reason: "a late failure of the files that follow" });
  assert.equal(w.recovery.preview("owed")!.phase, "sent", "a second word about the same reply changes nothing");
});

test("a send that fails leaves the reply owed, and it is recovered through the same machine, once", async () => {
  const w = replyWorld();
  w.recovery.claimOriginal("owed");
  w.recovery.settleOriginal("owed", { sent: false, reason: "the door answered 502" });
  assert.deepEqual(w.deliveries.pending().map(row => row.id), ["owed"], "it used to be closed before the send, and lost here");
  const view = w.recovery.preview("owed")!;
  assert.deepEqual([view.phase, view.canSend, view.externalEffectUnconfirmed], ["unknown", true, true]);
  assert.match(view.reason, /not confirmed: the door answered 502/);
  await w.recovery.sweep();
  assert.deepEqual(w.recovered, [], "a send whose outcome is unknown is a person's to repeat, never the sweep's");
  assert.equal((await w.recovery.send("owed", view.token, "user:chris")).phase, "sent");
  assert.deepEqual(w.recovered, ["The answer"]);
  assert.deepEqual(w.deliveries.pending(), []);
});

test("a stop between the send and its closing is reported as unknown after the restart, and sends nothing again by itself", async () => {
  const w = replyWorld();
  w.recovery.claimOriginal("owed");
  // The process stops here: the door has no idempotency key, so whether the reply went cannot be known.
  const after = w.again();
  assert.deepEqual(after.deliveries.pending().map(row => row.id), ["owed"]);
  assert.equal(after.recovery.preview("owed")!.phase, "unknown");
  await after.recovery.sweep();
  assert.deepEqual(w.recovered, []);
  assert.equal(after.recovery.preview("owed")!.canSend, true, "a person who sees it did not arrive sends it");
});

test("the channel says what came of its send by the message that asked: sent once the words went, failed with why", () => {
  const said: [string, string | undefined][] = [];
  const deps = { replyOutcome: (messageId: string, failure?: string) => { said.push([messageId, failure]); } };
  replied(deps, { id: "m1" });
  replied(deps, { id: "m2" }, new Error("vendor 502"));
  replied(deps, {});
  assert.deepEqual(said, [["m1", undefined], ["m2", "vendor 502"]]);
});

test("a reply that did not go out is the person's to see: listed under Needs you and in the inbox, told once, gone when sent", async () => {
  const w = replyWorld();
  w.recovery.claimOriginal("owed");
  assert.deepEqual(await w.needsYou(), [], "a reply on its way is nobody's problem yet");
  w.recovery.settleOriginal("owed", { sent: false, reason: "the door answered 502" });

  const [item] = await w.needsYou();
  assert.deepEqual([item?.kind, item?.ref, item?.title, item?.decision], ["undeliverable", "reply:owed", "Not delivered: Ada's reply to feishu:room", true]);
  assert.deepEqual(item?.at, { agentId: "agent", conversation: "main", message: "source" }, "it is listed in the conversation it answers, at the message it answers");
  assert.deepEqual(item?.reply, { id: "owed", at: NOW.toISOString(), fate: "unknown", where: "feishu:room", error: "The send was not confirmed: the door answered 502", standing: "owner" });
  assert.equal(item!.detail, "It may or may not have arrived (just now). The send was not confirmed: the door answered 502");
  assert.equal(ignoredText(item!.ignored!), "It is not sent again by itself: send it again or discard it.");
  assert.deepEqual((await w.inbox()).map(entry => [entry.id, entry.kind, entry.decision, entry.title]), [["undeliverable:reply:owed", "undeliverable", true, "Not delivered: Ada's reply to feishu:room"]], "the phone's inbox lists the same item");
  assert.deepEqual(w.notices.map(reply => [reply.id, reply.chatKey, reply.fateKnown]), [["owed", "feishu:room", false]], "told when it happened");

  await w.recovery.sweep();
  await w.again().recovery.sweep();
  assert.equal(w.notices.length, 1, "one notice per failed reply: not at every sweep, and not again after a restart");
  assert.equal((await w.again().needsYou()).length, 1, "and it is still listed after a restart, from the ledger");

  const view = w.recovery.preview("owed")!;
  assert.equal(view.content, "The answer", "the reply's words are readable from it");
  await w.recovery.send("owed", view.token, "user:chris");
  assert.deepEqual(await w.needsYou(), []);
  assert.deepEqual(await w.inbox(), []);
});

test("a send cut off by a restart is listed and told once after it, as one whose fate is unknown; discarding it clears it", async () => {
  const w = replyWorld();
  w.recovery.claimOriginal("owed");
  const after = w.again();
  assert.equal(w.notices.length, 0);
  await after.recovery.sweep();
  await after.recovery.sweep();
  assert.deepEqual(w.notices.map(reply => [reply.id, reply.fateKnown, reply.reason]), [["owed", false, "The host stopped while this reply was being sent; it may or may not have arrived."]]);
  assert.deepEqual((await after.needsYou()).map(item => [item.ref, item.reply?.fate]), [["reply:owed", "unknown"]]);
  after.recovery.discard("owed", after.recovery.preview("owed")!.token, "user:chris");
  assert.deepEqual(await after.needsYou(), []);
  assert.deepEqual(await after.inbox(), []);
  assert.equal(w.notices.length, 1);
});

test("the notice goes to the page and to every other door: never only into the chat that failed", () => {
  const reply: UnsentReply = { id: "owed-1234567890", agentId: "agent", conversation: "main", chatKey: "feishu:oc_room", identity: "feishu:ou_dee", at: NOW.toISOString(), reason: "The send was not confirmed: vendor 502", fateKnown: false };
  const people = [
    { id: "dee", role: "driver", identities: ["feishu:ou_dee", "ding:dee", "web:dee"] },
    { id: "chris", role: "admin", identities: ["feishu:ou_chris", "telegram:chris"] },
    { id: "someone", role: "viewer", identities: ["ding:someone"] },
  ];
  assert.deepEqual(unsentRecipients(reply, people, "dee"), { owner: [{ adapter: "ding", identity: "ding:dee" }], admins: [{ adapter: "telegram", identity: "telegram:chris" }] }, "the owner's other door and the Admin's, not Feishu");
  assert.deepEqual(unsentRecipients(reply, [{ id: "chris", role: "admin", identities: ["feishu:ou_chris"] }], "chris"), { owner: [], admins: [] }, "with Feishu the only door, the page is the notice");

  const feed: string[] = [], pushed: [string, string, string][] = [];
  tellOfUnsent({ registry: { tryGet: () => ({ profile: { name: "Ada" } }) }, principals: { list: () => people }, ownerOf: () => ({ id: "dee" }), broadcast: event => feed.push(event.message), log: () => {},
    channels: () => ({ push: async (adapter, identity, text) => { pushed.push([adapter, identity, text]); } }) })(reply);
  assert.equal(feed.length, 1);
  assert.equal(feed[0], operationalNotice(reply, "Ada", resolveLocale({})), "the feed reaches everybody: the fact, never whose words");
  assert.deepEqual(pushed.map(([adapter, identity]) => [adapter, identity]), [["ding", "ding:dee"], ["telegram", "telegram:chris"]]);
  assert.equal(pushed[0]![2], unsentNotice(reply, "Ada", resolveLocale({ channelType: "ding" })), "the person it answers is told it is theirs to settle");
  assert.equal(pushed[1]![2], operationalNotice(reply, "Ada", resolveLocale({ channelType: "telegram" })), "an Admin is told the channel failed, and whose the reply is");
  assert.equal(operationalNotice(reply, "Ada", "en"), "Ada's reply to feishu:oc_room could not be delivered (2026-12-10 12:00Z): The send was not confirmed: vendor 502 The person it answers sends it again or discards it; please check the channel.");
  assert.equal(unsentNotice(reply, "Ada", "en"), "Ada's reply to feishu:oc_room was not confirmed delivered (2026-12-10 12:00Z): it may or may not have arrived. The send was not confirmed: vendor 502 It is not sent again by itself: send it again or discard it under Needs you in the app.");
  assert.match(unsentNotice({ ...reply, fateKnown: true }, "Ada", "zh"), /^Ada 给 feishu:oc_room 的回复没有确认送达（2026-12-10 12:00Z）：没有发出。/);
});

test("a conversation held by an owed reply is told so in words, naming the reply, in the asker's language", () => {
  const owed = [{ id: "owed-1234567890", agentId: "agent", conversation: "main" }, { id: "going-123456789", agentId: "agent", conversation: "main" }, { id: "other", agentId: "agent", conversation: "topic" }];
  const unsent: UnsentReply[] = [{ id: "owed-1234567890", agentId: "agent", conversation: "main", chatKey: "feishu:oc_room", at: NOW.toISOString(), reason: "x", fateKnown: false }];
  assert.deepEqual(owedReplyBlockers(owed, unsent, "agent", "main", "telegram:chris"), [
    "a reply did not reach the chat (owed-123: it may or may not have arrived) — send it again or discard it under Needs you in the app first",
    "reply going-12 is still being sent and is not confirmed delivered yet",
  ]);
  assert.deepEqual(owedReplyBlockers(owed, unsent, "agent", "main", "feishu:ou_chris"), [
    "有一条回复没有送达聊天（owed-123：不确定对方是否收到）——请先在应用的“需要你”里重新发送或放弃它",
    "回复 going-12 还在发送，尚未确认送达",
  ]);
  assert.deepEqual(owedReplyBlockers(owed, unsent, "agent", "elsewhere", "feishu:ou_chris"), []);
});

// ── an approved Outbox draft ────────────────────────────────────────────────────────────

/** The receipt a draft's message goes under: the id the first process opened it with, and the one a resume finds. */
const receiptId = (draft: { id: string; body: string }): string => outboundId("feishu:oc_room", describePurpose({ kind: "draft", id: draft.id }), draft.body);

/** Drafts, their consent, the receipts and a chat door over one home; `again()` is the next process. */
function draftWorld() {
  const dir = tempDir("agentbox-owed-draft-");
  let clock = NOW.getTime();
  const door = { fails: 0, sent: [] as string[] };
  const told: string[] = [], notes: string[] = [];
  const open = () => {
    const drafts = new OutboxDrafts(join(dir, "outbox-drafts.jsonl"), () => new Date(clock));
    const policy = new PolicyGate({ path: join(dir, "policy.jsonl"), now: () => new Date(clock), spentSince: () => 0 });
    const outbox = new Outbox(join(dir, "outbox.jsonl"));
    const sender = new OutboxSender(outbox, () => {}, async () => {}, () => new Date(clock));
    const adapter = { sendToChat: async (_chatKey: string, text: string) => { if (door.fails > 0) { door.fails -= 1; throw new NotDelivered("rejected before dispatch"); } door.sent.push(text); } };
    const push = (chatKey: string, text: string, purpose: Parameters<OutboxSender["send"]>[0]["purpose"]) => sender.send({ adapter, chatKey, text, purpose });
    drafts.connect({ chatFor: () => "feishu:oc_room", deliver: carryDraft({ push, outbox }), unsent: draft => unsendDraft(outbox, draft), tell: (_agent, _conversation, text) => told.push(text), note: (_task, text) => notes.push(text) });
    const finishing: Promise<unknown>[] = [];
    policy.settlements.on(({ approval, ending }) => finishing.push(drafts.settled(approval.id, ending)));
    return { drafts, policy, outbox, sender, adapter, finish: () => Promise.all(finishing) };
  };
  const first = open();
  const draft = (w: ReturnType<typeof open>, body = "The report is ready.") => {
    const id = w.drafts.newId();
    const approval = w.policy.requestConfirmation({ agentId: "ada", agentName: "Ada", description: `Outbox ${id}` });
    return w.drafts.record({ id, agentId: "ada", agentName: "Ada", conversation: "main", taskId: "t1", kind: "message", target: "here", body, why: "they asked", approvalId: approval.id });
  };
  const receiptOf = (w: ReturnType<typeof open>, id: string) => w.outbox.entries().find(receipt => receipt.purpose === describePurpose({ kind: "draft", id }));
  return { ...first, door, told, notes, draft, receiptOf, again: open, later: (ms: number) => { clock += ms; } };
}

test("after repeated failures the agent's word and the receipt agree: not sent, and nothing can send it later", async () => {
  const w = draftWorld();
  const asked = w.draft(w);
  w.door.fails = OUTBOX_MAX_ATTEMPTS;
  w.policy.grant(asked.approvalId, "user:chris", "once");
  await w.finish();
  assert.deepEqual(w.drafts.get(asked.id)?.delivery?.delivered, false);
  assert.match(w.told.at(-1)!, /could not be delivered .* Nothing was sent/);
  assert.equal(w.receiptOf(w, asked.id)?.status, "dropped", "the receipt used to stay pending, and a person's Retry then sent what the agent was told was not sent");
  assert.deepEqual(await w.sender.retry("feishu:oc_room", w.adapter), { tried: 0, sent: 0 });
  assert.deepEqual(w.door.sent, []);
});

test("an approved draft whose send was under way when the process stopped is delivered once after the restart, and its agent told", async () => {
  const w = draftWorld();
  const asked = w.draft(w);
  // Approved and decided on file, its receipt opened, and the process stops before the door answered.
  w.drafts.decide(asked.id, { decision: "approve" }, "Chris");
  w.outbox.enqueue({ id: receiptId(asked), chatKey: "feishu:oc_room", purpose: describePurpose({ kind: "draft", id: asked.id }), text: asked.body });
  assert.deepEqual([w.drafts.get(asked.id)?.status, w.drafts.get(asked.id)?.delivery], ["approved", undefined]);

  w.later(5 * 60_000);
  const after = w.again();
  // The restart's own receipt resume and the draft's owner both reach for it: it goes once.
  void after.sender.resume(() => after.adapter);
  assert.deepEqual(await after.drafts.resumeApproved(), [asked.id]);
  assert.equal(after.drafts.get(asked.id)?.delivery?.delivered, true);
  assert.deepEqual(w.door.sent, [asked.body], "sent once, though two reached for it");
  assert.equal(w.told.length, 1);
  assert.match(w.told[0]!, /approved your message, and it was delivered to feishu:oc_room/);
  assert.match(w.notes.at(-1)!, /sent to feishu:oc_room/);
  assert.deepEqual(await w.again().drafts.resumeApproved(), [], "and it is nobody's to resume at the next start");
});

test("a send that went just before the stop is not repeated: the draft's owner reads its receipt", async () => {
  const w = draftWorld();
  const asked = w.draft(w);
  w.drafts.decide(asked.id, { decision: "approve" }, "Chris");
  await w.sender.send({ adapter: w.adapter, chatKey: "feishu:oc_room", text: asked.body, purpose: { kind: "draft", id: asked.id } });
  assert.deepEqual(w.door.sent, [asked.body]);

  const after = w.again();
  assert.deepEqual(await after.drafts.resumeApproved(), [asked.id]);
  assert.deepEqual(w.door.sent, [asked.body], "sent once");
  assert.equal(after.drafts.get(asked.id)?.delivery?.delivered, true);
  assert.equal(w.told.length, 1);
});

test("an interrupted delivery found too late is not sent: its agent is told plainly, and its receipt is taken back", async () => {
  const w = draftWorld();
  const asked = w.draft(w);
  w.drafts.decide(asked.id, { decision: "approve" }, "Chris");
  w.outbox.enqueue({ id: receiptId(asked), chatKey: "feishu:oc_room", purpose: describePurpose({ kind: "draft", id: asked.id }), text: asked.body });

  w.later(DRAFT_RESUME_MS + 2 * 3_600_000);
  const after = w.again();
  assert.deepEqual(await after.drafts.resumeApproved(), [asked.id]);
  assert.deepEqual(w.door.sent, [], "a message approved hours ago is not sent now");
  assert.match(w.told[0]!, /could not be delivered — its delivery was interrupted by a restart 3 h ago and is not taken up again this late\. Nothing was sent/);
  assert.equal(after.outbox.get(receiptId(asked))?.status, "dropped");
});

test("a draft the agent itself carries out, and one still waiting, are not the host's to resume", async () => {
  const w = draftWorld();
  const waiting = w.draft(w);
  const own = w.draft(w, "post it on the forum");
  w.drafts.connect({ chatFor: draft => (draft.id === own.id ? undefined : "feishu:oc_room"), deliver: async () => ({ delivered: true }), tell: () => {} });
  w.drafts.decide(own.id, { decision: "approve" }, "Chris");
  assert.deepEqual(await w.drafts.resumeApproved(), []);
  assert.equal(w.drafts.get(waiting.id)?.status, "waiting");
});
