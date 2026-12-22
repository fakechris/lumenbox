/** The Outbox (INV-1739): a draft waits for a person; approve delivers it, edit sends their words, reject carries the reason to the agent. */

import { test } from "node:test";
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { AgentRegistry } from "../agents/registry.ts";
import { AgentBus } from "../agents/bus.ts";
import { attentionFor, isDecision } from "./attention.ts";
import { outboundVerdict } from "./outbound.ts";
import { chatTarget, type Draft, OutboxDrafts, type OutboxWorld, REJECT_REASON_MAX } from "./outbox-drafts.ts";
import { PolicyGate } from "./policy.ts";
import { TaskStore } from "./tasks.ts";
import { dispatchTool } from "./tools.ts";

import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";
import { TestBus } from "../agents/testing/bus.ts";

useTempDirCleanup();

function world() {
  const root = tempDir("agentbox-outbox-");
  const drafts = new OutboxDrafts(join(root, "outbox-drafts.jsonl"));
  const policy = new PolicyGate({ path: join(root, "policy.jsonl"), limits: { budgetWindowHours: 24, wakesPerWindow: 30, wakeWindowMinutes: 10, approvalRequiredTools: [], approvalRequiredCommands: [] }, spentSince: () => 0 });
  policy.settlements.on(({ approval, ending }) => { void drafts.settled(approval.id, ending); });
  const sent: { chatKey: string; text: string }[] = [];
  const told: { agentId: string; conversation: string; text: string }[] = [];
  const notes: { taskId: string; text: string }[] = [];
  const hands: OutboxWorld = {
    chatFor: draft => chatTarget(draft, { canSend: key => key.startsWith("feishu:"), chatOf: conversation => (conversation === "main" ? "feishu:oc_team" : undefined) }),
    deliver: async (draft, chatKey) => { sent.push({ chatKey, text: draft.body }); return { delivered: true }; },
    tell: (agentId, conversation, text) => { told.push({ agentId, conversation, text }); },
    note: (taskId, text) => { notes.push({ taskId, text }); },
  };
  drafts.connect(hands);
  const draft = (over: Partial<Draft> = {}) => {
    const id = drafts.newId();
    const approval = policy.requestConfirmation({ agentId: "a1", agentName: "Ada", description: `Outbox ${id}` });
    return drafts.record({ id, agentId: "a1", agentName: "Ada", conversation: "main", taskId: "t1", level: 4, kind: "message", target: "here", body: "The release moves to Friday.", why: "the team asked for the date", approvalId: approval.id, ...over });
  };
  const settle = () => new Promise(resolve => setImmediate(resolve));
  return { root, drafts, policy, sent, told, notes, draft, settle, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

test("a draft is written down, read back after a restart, and waits until its consent is answered", () => {
  const w = world();
  try {
    const kept = w.draft({ background: "the vendor slipped" });
    assert.equal(kept.status, "waiting");
    const again = new OutboxDrafts(join(w.root, "outbox-drafts.jsonl"));
    const [read] = again.waiting();
    assert.equal(read?.id, kept.id);
    assert.equal(read?.body, "The release moves to Friday.");
    assert.equal(read?.background, "the vendor slipped");
    assert.equal(again.byApproval(kept.approvalId)?.id, kept.id);
    assert.deepEqual(w.sent, [], "nothing goes before a person answers");
  } finally { w.cleanup(); }
});

test("approve: delivered to the chat it names, written on the draft and the task, and the agent is told to carry on", async () => {
  const w = world();
  try {
    const kept = w.draft();
    assert.equal(w.drafts.decide(kept.id, { decision: "approve" }, "Chris").ok, true);
    w.policy.grant(kept.approvalId, "user", "once");
    await w.settle();
    const done = w.drafts.get(kept.id)!;
    assert.equal(done.status, "approved");
    assert.equal(done.decidedBy, "Chris");
    assert.deepEqual(done.delivery && { delivered: done.delivery.delivered, where: done.delivery.where }, { delivered: true, where: "feishu:oc_team" });
    assert.deepEqual(w.sent, [{ chatKey: "feishu:oc_team", text: "The release moves to Friday." }]);
    assert.match(w.notes[0]!.text, /sent to feishu:oc_team, approved by Chris/);
    assert.match(w.told[0]!.text, /approved your message, and it was delivered to feishu:oc_team[\s\S]*Do not send it again; carry on/);
    assert.deepEqual(w.drafts.waiting(), []);
  } finally { w.cleanup(); }
});

test("edit and approve: the person's words are what is sent, and the agent is told they changed", async () => {
  const w = world();
  try {
    const kept = w.draft();
    assert.deepEqual(w.drafts.decide(kept.id, { decision: "edit", body: "  " }, "Chris"), { ok: false, why: "empty-body" });
    assert.equal(w.drafts.decide(kept.id, { decision: "edit", body: "The release moves to Friday 18:00." }, "Chris").ok, true);
    w.policy.grant(kept.approvalId, "user", "once");
    await w.settle();
    assert.equal(w.drafts.get(kept.id)?.edited, true);
    assert.deepEqual(w.sent.map(item => item.text), ["The release moves to Friday 18:00."]);
    assert.match(w.told[0]!.text, /after changing it[\s\S]*What was sent:\nThe release moves to Friday 18:00\./);
  } finally { w.cleanup(); }
});

test("reject: nothing is sent and the reason is in the message the agent's next turn reads", async () => {
  const w = world();
  try {
    const kept = w.draft();
    // The limit counts code points, as the client API's contract does (INV-3248): an emoji is one character, kept whole.
    const reason = `wait until legal signs off ${"x".repeat(REJECT_REASON_MAX - 29)} 🙂`;
    assert.equal([...reason].length, REJECT_REASON_MAX);
    assert.deepEqual(w.drafts.decide(kept.id, { decision: "reject", reason: "" }, "Chris"), { ok: false, why: "no-reason" });
    assert.deepEqual(w.drafts.decide(kept.id, { decision: "reject", reason: `${reason}!` }, "Chris"), { ok: false, why: "long-reason" }, "refused, not cut");
    assert.equal(w.drafts.decide(kept.id, { decision: "reject", reason }, "Chris").ok, true);
    assert.deepEqual(w.drafts.decide(kept.id, { decision: "approve" }, "Chris"), { ok: false, why: "settled" }, "the first answer stands");
    assert.equal(w.drafts.get(kept.id)?.reason, reason, "the record keeps every character the contract accepted");
    w.policy.deny(kept.approvalId, "user", reason);
    await w.settle();
    assert.equal(w.drafts.get(kept.id)?.status, "rejected");
    assert.ok(w.told[0]!.text.includes(`Their reason: "${reason}"`), "the agent reads the whole reason");
    assert.deepEqual(w.sent, []);
    assert.equal(w.told[0]!.agentId, "a1");
    assert.equal(w.told[0]!.conversation, "main");
    assert.match(w.told[0]!.text, /Chris refused your message to here\. Their reason: "wait until legal signs off x+ 🙂"\. Nothing was sent/);
    assert.match(w.notes[0]!.text, /refused by Chris — wait until legal signs off/);
  } finally { w.cleanup(); }
});

test("answered from the chat card instead: still recorded, still finished", async () => {
  const w = world();
  try {
    const yes = w.draft(), no = w.draft();
    w.policy.grant(yes.approvalId, "user", "once");
    w.policy.deny(no.approvalId, "channel:feishu:ou_chris");
    await w.settle();
    assert.equal(w.drafts.get(yes.id)?.decidedBy, "a person in the chat");
    assert.equal(w.sent.length, 1);
    assert.equal(w.drafts.get(no.id)?.status, "rejected");
    assert.match(w.told.find(item => item.text.includes(no.id))!.text, /no reason was given/);
  } finally { w.cleanup(); }
});

test("a draft nobody answered expires: the record and the agent hear that, never that a person refused it (INV-2849, INV-2928)", async () => {
  const w = world();
  try {
    const lapsed = w.draft(), gone = w.draft();
    w.policy.end(lapsed.approvalId, { how: "expired", by: "host", reason: "waited 1 hours for an answer; the limit is 1" });
    w.policy.end(gone.approvalId, { how: "withdrawn", why: "work-cancelled", by: "user:chris" });
    await w.settle();
    const expired = w.drafts.get(lapsed.id)!;
    assert.deepEqual([expired.status, expired.decidedBy, expired.reason], ["expired", "host", "waited 1 hours for an answer; the limit is 1"]);
    const told = w.told.filter(item => item.text.includes(lapsed.id));
    assert.equal(told.length, 1);
    assert.match(told[0]!.text, /nobody answered your message .* so it expired\. Nothing was sent, and nobody refused it/);
    assert.doesNotMatch(told[0]!.text, /a person|the person|refused your/);
    assert.deepEqual([w.drafts.get(gone.id)?.status, w.drafts.get(gone.id)?.reason], ["withdrawn", "work-cancelled"]);
    assert.equal(w.told.some(item => item.text.includes(gone.id)), false, "a withdrawn draft's agent is not woken about it: what it was for has ended");
    assert.equal(w.sent.length, 0);
    assert.equal(w.drafts.waiting().length, 0);
  } finally { w.cleanup(); }
});

test("a step the host cannot carry is approved for the agent to do, with the approved words", async () => {
  const w = world();
  try {
    const post = w.draft({ kind: "publish", target: "the company blog", body: "Q3 notes" });
    const stranger = w.draft({ target: "Mia's phone" });
    w.policy.grant(post.approvalId, "user", "once");
    w.policy.grant(stranger.approvalId, "user", "once");
    await w.settle();
    assert.deepEqual(w.sent, []);
    assert.match(w.told[0]!.text, /approved your publish to the company blog\. The host has no door to carry it, so do it now with exactly these words:\n\nQ3 notes/);
    assert.match(w.told[1]!.text, /no door to carry it/);
    assert.equal(w.drafts.get(post.id)?.delivery, undefined);
  } finally { w.cleanup(); }
});

test("where a message goes: this chat for \"here\", a chat key a door can send to, nowhere for anything else", () => {
  const doors = { canSend: (key: string) => key === "feishu:oc_ops", chatOf: (conversation: string) => (conversation === "c1" ? "feishu:oc_here" : undefined) };
  assert.equal(chatTarget({ kind: "message", target: "here", conversation: "c1" }, doors), "feishu:oc_here");
  assert.equal(chatTarget({ kind: "message", target: "feishu:oc_ops", conversation: "c1" }, doors), "feishu:oc_ops");
  assert.equal(chatTarget({ kind: "message", target: "Mia", conversation: "c1" }, doors), undefined);
  assert.equal(chatTarget({ kind: "email", target: "feishu:oc_ops", conversation: "c1" }, doors), undefined, "only a message is carried");
});

test("the delivery gate lets a draft through only once a person approved it", () => {
  const world = { taskStatus: () => undefined, pendingQuestion: () => undefined, answerOwed: () => false };
  assert.equal(outboundVerdict({ kind: "draft", id: "ob-1" }, world, new Set()).allow, false, "no Outbox, no draft goes");
  assert.equal(outboundVerdict({ kind: "draft", id: "ob-1" }, { ...world, draftApproved: id => id === "ob-1" }, new Set()).allow, true);
  assert.equal(outboundVerdict({ kind: "draft", id: "ob-2" }, { ...world, draftApproved: id => id === "ob-1" }, new Set()).allow, false);
});

test("the Outbox tool drafts against the task in hand and asks the person on a consent record; nothing is sent", async () => {
  const w = world();
  const home = tempDir("agentbox-outbox-tool-");
  try {
    const registry = new AgentRegistry(join(home, "agents"));
    const bus = new TestBus(registry, async () => {});
    const ada = registry.create({ name: "Ada" });
    const tasks = new TaskStore(join(home, "tasks.jsonl"));
    const task = tasks.create({ title: "Tell the team the new release date", requester: "chris", assigneeId: ada.id, level: 4 })!;
    tasks.update(task.id, { status: "doing" }, ada.id);
    const context = { agent: ada, registry, bus, box: undefined, tasks, taskBinding:{taskId:task.id,role:"executor"}, policy: w.policy, outbox: w.drafts };
    const refused = await dispatchTool("Outbox", { kind: "message", target: "here", body: "Friday." }, context as never);
    assert.equal(refused.isError, true, "no reason, no draft");
    const said = await dispatchTool("Outbox", { kind: "message", target: "here", body: "Friday.", why: "they asked" }, context as never);
    assert.match(said.text, /in the Outbox as ob-[0-9a-f]{8}[\s\S]*Nothing has been sent/);
    const [draft] = w.drafts.waiting();
    assert.equal(draft?.taskId, task.id);
    assert.equal(draft?.level, 4);
    const [approval] = w.policy.pending();
    assert.equal(approval?.id, draft?.approvalId);
    assert.equal(approval?.harnessResumes, true, "the host carries it on; the agent is not told to retry");
    assert.equal(approval?.why, "they asked");
    assert.match(approval?.description ?? "", /message to here:\n\nFriday\./);
    const none = await dispatchTool("Outbox", { kind: "message", target: "here", body: "x", why: "y" }, { agent: ada, registry, bus, box: undefined } as never);
    assert.equal(none.isError, true, "no Outbox, no one to approve");
  } finally { w.cleanup(); rmSync(home, { recursive: true, force: true }); }
});

test("the person's list shows a draft once, as itself, as a decision — never again as its consent record", () => {
  const w = world();
  try {
    const kept = w.draft();
    const answer = attentionFor({ principalId: "", identities: [], tasks: [], questions: [], nameOf: id => id, all: true, outbox: w.drafts.waiting(), approvals: w.policy.pending() });
    assert.deepEqual(answer.mine.map(item => item.kind), ["outbox"]);
    assert.equal(answer.mine[0]!.draft?.body, "The release moves to Friday.");
    assert.equal(answer.mine[0]!.ref, kept.id);
    assert.equal(isDecision(answer.mine[0]!), true, "counted in the strip's N decisions");
  } finally { w.cleanup(); }
});

test("an expired routine send is a durable receipt, never an approval or a resend (INV-3061)", async () => {
  const w = world();
  const { outboxRoute } = await import("../web/outbox-routes.ts");
  const draft = w.draft({ target: "feishu:ops", principalId: "owner",
    routine: { slug: "brief", contentHash: "old", declaration: { action: "send_message", channel: "feishu", target: "ops" }, reason: "target_not_declared" } });
  const read = (mayAnswer: boolean) => outboxRoute("POST /api/outbox/decide", {
    drafts: w.drafts, policy: w.policy, readJson: async () => ({ id: draft.id, decision: "acknowledge" }),
    mayAnswer: () => mayAnswer, by: () => "owner", decider: () => "user:owner",
  });
  assert.equal((await read(true))!.status, 409);
  const plain = w.draft();
  for (const d of [draft, plain]) w.policy.end(d.approvalId, { how: "expired", by: "host" });
  await w.settle();
  const reopen = () => new OutboxDrafts(join(w.root, "outbox-drafts.jsonl"));
  assert.deepEqual(reopen().waiting(), []);
  const inbox = attentionFor({ principalId: "owner", identities: [], tasks: [], questions: [], nameOf: id => id,
    checkPending: () => false, outbox: reopen().attention() });
  assert.deepEqual(inbox.mine, []);
  assert.equal(inbox.unread.length, 1);
  const item = inbox.unread[0]!;
  assert.equal(item.expired?.target, draft.target);
  assert.equal(item.resolution?.help, "target_not_declared");
  assert.equal(JSON.stringify(item).includes(draft.body), false);
  assert.equal((await read(false))!.status, 404);
  assert.equal((await read(true))!.status, 200);
  assert.deepEqual(reopen().attention(), []);
  assert.equal(reopen().get(draft.id)?.status, "expired");
  assert.deepEqual(w.sent, []);
});

test("approval of a routine draft cannot substitute a channel in another sandbox", async () => {
  const w = world();
  try {
    const { carryDraft } = await import("./outbox-carry.ts");
    const deliver = carryDraft({
      channelBox: () => "another", push: async () => assert.fail("wrong sender"),
      outbox: { pending: () => [], dropped: () => assert.fail() },
    });
    const target = "feishu:oc_customer";
    w.drafts.connect({ chatFor: () => target, deliver, tell: () => {} });
    const draft = w.draft({ target, routine: { slug: "brief", boxId: "original", contentHash: "v1", reason: "no_grant",
      declaration: { action: "send_message", channel: "feishu", target: "oc_customer" } } });
    await w.drafts.settled(draft.approvalId, { how: "allowed", scope: "once", by: "owner" });
    const disk = new OutboxDrafts(join(w.root, "outbox-drafts.jsonl"));
    assert.match(disk.attention()[0]?.delivery?.detail ?? "", /another sandbox/);
    assert.equal(disk.acknowledge(draft.id, "owner"), true);
    assert.deepEqual(disk.attention(), []);
  } finally { w.cleanup(); }
});

test("an uncertain approved routine draft adopts only its own durable transport proof, without redelivery", async () => {
  const { outboundId } = await import("./outbox.ts");
  const { describePurpose } = await import("./outbound.ts");
  const { deliveryOutbox, draftTransport } = await import("./outbox-carry.ts");
  const w = world();
  try {
    const target = "feishu:oc_customer";
    const draft = w.draft({ target, routine: { slug: "brief", boxId: "original", contentHash: "v1", reason: "no_grant",
      declaration: { action: "send_message", channel: "feishu", target: "oc_customer" } } });
    const outbox = deliveryOutbox(join(w.root, "transport.jsonl"), {
      outboxDrafts: w.drafts, scheduler: { incidents: { pendingTransports: () => [] } },
    });
    const purpose = describePurpose({ kind: "draft", id: draft.id });
    const body = "Edited by the owner";
    const told: string[] = [];
    const open = () => {
      const drafts = new OutboxDrafts(join(w.root, "outbox-drafts.jsonl"));
      drafts.connect({ chatFor: () => undefined,
        ...draftTransport({ outbox, push: async () => assert.fail("must never redeliver") }),
        tell: (_agent, _chat, text) => told.push(text) });
      return drafts;
    };
    w.drafts.connect({ chatFor: () => target, deliver: async () => ({ delivered: false, uncertain: true }), tell: () => {} });
    w.drafts.decide(draft.id, { decision: "edit", body }, "owner");
    await w.drafts.settled(draft.approvalId, { how: "allowed", scope: "once", by: "owner" });
    const send = (chatKey: string, text: string, why: string) => {
      const id = outboundId(chatKey, why, text);
      outbox.enqueue({ id, chatKey, text, purpose: why });
      assert.ok(outbox.dispatch(id));
      return id;
    };
    outbox.sent(send(target, draft.body, purpose));
    outbox.sent(send(target, body, purpose + "-other"));
    outbox.sent(send("feishu:another", body, purpose));
    const exact = send(target, body, purpose);
    assert.deepEqual(await open().resumeApproved(), []);
    assert.equal(open().attention()[0]?.delivery?.uncertain, true);
    assert.equal(told.length, 0);
    // An acknowledgement at the compaction boundary must survive a crash before adoption.
    for (let i = 0; i < 496; i++) outbox.sent("unrelated-" + i);
    outbox.sent(exact);
    assert.deepEqual(outbox.entries().map(row => [row.id, row.text]), [[exact, ""]]);
    assert.deepEqual(await open().resumeApproved(), [draft.id]);
    assert.equal(open().get(draft.id)?.delivery?.delivered, true);
    assert.equal(open().get(draft.id)?.delivery?.receipt, exact);
    assert.deepEqual(open().attention(), []);
    assert.deepEqual(await open().resumeApproved(), []);
    assert.equal(told.length, 1);
    for (let i = 0; i < 500; i++) outbox.sent("more-" + i);
    assert.deepEqual(outbox.entries(), [], "an adopted acknowledgement need not stay in the sender queue");
  } finally { w.cleanup(); }
});
