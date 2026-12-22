/**
 * Whose a reply that did not go out is, on every surface that shows it (INV-2849): the list under "Needs you", the routes
 * that read and settle it, the notice, and the mark on its bubble. One rule (reply-owner.ts), four places.
 */

import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import type { AdminAct } from "../host/admin-ledger.ts";
import { Deliveries, type Delivery } from "../host/deliveries.ts";
import { DeliveryRecovery, type RecoveryView } from "../host/delivery-recovery.ts";
import { Outbox } from "../host/outbox.ts";
import type { Role } from "../host/principals.ts";
import { TaskStore } from "../host/tasks.ts";
import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";
import { type DecisionWorld, decisionsFor } from "./decisions.ts";
import { deliveryRecoveryRoute } from "./delivery-recovery-routes.ts";
import { replyOwner, standingOn } from "./reply-owner.ts";
import { replyViewsOf } from "./unsent-replies.ts";

useTempDirCleanup();

const NOW = new Date("2026-12-10T12:00:00Z");
const ROSTER = [
  { id: "dee", name: "Dee", role: "driver", identities: ["feishu:ou_dee", "web:dee"] },
  { id: "eve", name: "Eve", role: "driver", identities: ["feishu:ou_eve", "web:eve"] },
  { id: "chris", name: "Chris", role: "admin", identities: ["telegram:chris", "web:chris"] },
];
// The roster's two lookups, kept apart as the real one keeps them: a stored roster id, and who holds a sign-in now.
const principals = { list: () => ROSTER, byId: (id: string) => ROSTER.find(person => person.id === id), signedIn: (signIn: string) => ROSTER.find(person => person.identities.includes(signIn)) };

/** One reply owed to a chat whose send was not confirmed. `asker`: the chat identity that asked; the task it opened waits on whoever that is. */
function world(asker = "feishu:ou_dee") {
  const dir = tempDir("agentbox-reply-owner-");
  const tasks = new TaskStore(null);
  const requester = principals.signedIn(asker)?.id ?? asker;
  const task = tasks.create({ title: "Explain the speech models", requester, assigneeId: "agent", sourceMessageId: "m-1", workRoot: { state: { id: "work", owner: "agent", conversation: "main", generation: 1, epoch: 0, status: "answered", messages: ["m-1"], peers: [], awaiting: [] } } as never })!;
  const deliveries = new Deliveries(join(dir, "deliveries.jsonl")), outbox = new Outbox(join(dir, "outbox.jsonl"));
  const sent: string[] = [];
  const marks: string[] = [];
  const recovery = new DeliveryRecovery({ deliveries, outbox, decisionsPath: join(dir, "decisions.jsonl"), task: () => tasks.get(task.id), reply: () => "The answer, in full", isWorking: () => false, now: () => NOW, send: async (_row, text) => { sent.push(text); },
    onMark: event => marks.push(`${event.type}:${event.id}:${event.agentId}/${event.conversation}:${event.state}`) });
  const delivery: Delivery = { id: "owed", recoveryVersion: 1, messageId: "m-1", kind: "request", agentId: "agent", conversation: "main", chatKey: "feishu:oc_room", identity: asker, at: NOW.toISOString(), taskId: task.id, before: 0 };
  deliveries.open(delivery);
  recovery.claimOriginal("owed");
  recovery.settleOriginal("owed", { sent: false, reason: "the door answered 502" });
  const views = replyViewsOf({ recovery, principals, registry: { has: id => id === "agent" }, tasks: () => tasks, reaches: () => true });
  const acts: AdminAct[] = [];
  /** The recovery routes, as one signed-in person calls them. */
  const route = async (who: string, method: "GET" | "POST", action?: "send" | "discard", list = false, role: Role = principals.signedIn(who)?.role === "admin" ? "admin" : "driver") => {
    const person = principals.signedIn(who)?.id; // the door finds the person for the sign-in, as the server does before it asks
    const token = recovery.preview("owed")?.token ?? "";
    const answer = await deliveryRecoveryRoute(`${method} /api/deliveries/recovery`, new URL(`http://localhost/api/deliveries/recovery${list ? "" : "?id=owed"}`), {
      recovery, refused: () => false, readJson: async () => ({ id: "owed", token, action }), mayRead: () => true, standing: id => views.standing(id, person, role), by: `user:${person}`, record: act => { acts.push(act); },
    });
    return answer as { status: number; body: { reply?: RecoveryView & { standing: string }; replies?: (RecoveryView & { standing: string })[]; code?: string } };
  };
  const records: DecisionWorld = {
    tasks: () => [], questions: () => [], approvals: () => [], drafts: () => [], paused: () => [], exceptions: () => [], routinesHeld: async () => [],
    undeliverable: () => [], unanswered: () => [], nameOf: id => (id === "agent" ? "Ada" : id), personIds: () => new Set(ROSTER.map(person => person.id)), agentIds: () => new Set(["agent"]), chatKeyOf: () => undefined,
    active: () => false, checkPending: () => false, workOf: () => "/home/box/work", defaultBoxId: () => "box", unsentReplies: views.listFor,
  };
  const needsYou = async (who: string, role?: Role) => (await decisionsFor(records, { principalId: who, identities: [], sees: { box: () => true, agent: () => true, task: () => true }, all: false, role }, NOW)).mine;
  return { recovery, deliveries, views, acts, sent, marks, route, needsYou, task };
}

test("the rule: a reply is the person's its work waits on, else the roster person who asked; an Admin gets no reach into it by role", () => {
  const w = world();
  const rosterWorld = { task: () => w.task, isAgent: (id: string) => id === "agent", person: principals.byId, holder: principals.signedIn };
  assert.equal(replyOwner({ taskId: w.task.id, identity: "feishu:ou_eve" }, rosterWorld)?.id, "dee", "the work's person, before the chat identity");
  assert.equal(replyOwner({ identity: "feishu:ou_eve" }, { ...rosterWorld, task: () => undefined })?.id, "eve", "with no work on record, whoever holds the identity that asked");
  assert.equal(replyOwner({ identity: "feishu:ou_stranger" }, { ...rosterWorld, task: () => undefined }), undefined, "an identity nobody on the roster holds is nobody's");
  const reply = { agentId: "agent", taskId: w.task.id, identity: "feishu:ou_dee" }, reaches = () => true;
  assert.deepEqual(["dee", "eve", "chris"].map(id => standingOn(reply, { id, admin: id === "chris", reaches }, rosterWorld)), ["owner", "none", "operational"]);
  assert.equal(standingOn({ agentId: "agent", identity: "feishu:ou_stranger" }, { id: "chris", admin: true, reaches }, { ...rosterWorld, task: () => undefined }), "unowned");
  assert.equal(standingOn({ agentId: "agent", identity: "feishu:ou_stranger" }, { id: "eve", admin: false, reaches }, { ...rosterWorld, task: () => undefined }), "none");
});

test("the member it answers, who is no Admin, has it under Needs you, reads it, and sends it again; it is their own act, not an administration act", async () => {
  const w = world();
  const [item] = await w.needsYou("dee");
  assert.deepEqual([item?.ref, item?.for, item?.reply?.standing, item?.ignored?.code], ["reply:owed", "dee", "owner", "reply-waits"]);
  const read = await w.route("web:dee", "GET");
  assert.deepEqual([read.status, read.body.reply?.content, read.body.reply?.standing], [200, "The answer, in full", "owner"]);
  assert.equal((await w.route("web:dee", "POST", "send")).status, 200);
  assert.deepEqual(w.sent, ["The answer, in full"]);
  assert.deepEqual(w.acts, [], "nothing is written to the Admins' ledger for somebody settling their own reply");
  assert.equal(w.recovery.preview("owed")?.phase, "sent");
  assert.deepEqual(await w.needsYou("dee"), []);
  assert.deepEqual(w.views.marked([{ kind: "text", role: "user", turnId: "t1", causedBy: ["m-1"] }, { kind: "text", role: "assistant", turnId: "t1" }], "agent", "main", "dee", "driver")[1]?.undelivered?.state, "sent", "and its bubble says it was sent again");
});

test("the member it answers may discard it instead", async () => {
  const w = world();
  assert.equal((await w.route("web:dee", "POST", "discard")).status, 200);
  assert.deepEqual([w.sent, w.acts, w.deliveries.pending()], [[], [], []]);
  assert.deepEqual(await w.needsYou("dee"), []);
});

test("another member sees nothing of it: not the item, not the reply, not the acts", async () => {
  const w = world();
  assert.deepEqual(await w.needsYou("eve"), []);
  assert.deepEqual((await w.route("web:eve", "GET", undefined, true)).body.replies, []);
  for (const who of ["eve", "web:eve", "web:unknown"]) {
    assert.deepEqual([(await w.route(who, "GET")).status, (await w.route(who, "POST", "send")).status, (await w.route(who, "POST", "discard")).status], [404, 404, 404]);
  }
  assert.deepEqual(w.sent, []);
});

test("an Admin who is not that person sees that the channel failed, and is refused the reply's words and both acts", async () => {
  const w = world();
  const [item] = await w.needsYou("chris");
  assert.deepEqual([item?.ref, item?.title, item?.for, item?.reply?.standing, item?.ignored?.code], ["reply:owed", "Not delivered: Ada's reply to feishu:oc_room", undefined, "operational", "reply-channel"]);
  assert.match(item!.detail, /The send was not confirmed: the door answered 502$/, "which reply, when, and the channel's error");
  assert.equal(JSON.stringify(item).includes("The answer, in full"), false);
  assert.deepEqual(await w.needsYou("chris", "driver"), [], "a gateway member session cannot see the Admin recovery summary");
  const read = await w.route("web:chris", "GET");
  assert.deepEqual([read.status, read.body.reply?.content, read.body.reply?.token, read.body.reply?.canSend, read.body.reply?.canDiscard, read.body.reply?.standing], [200, "", "", false, false, "operational"]);
  assert.deepEqual((await w.route("web:chris", "GET", undefined, true)).body.replies?.map(row => [row.id, row.content, row.token]), [["owed", "", ""]]);
  for (const action of ["send", "discard"] as const) {
    const refused = await w.route("web:chris", "POST", action);
    assert.deepEqual([refused.status, refused.body.code], [403, "delivery-not-yours"]);
  }
  assert.deepEqual([w.sent, w.acts, w.deliveries.pending().length], [[], [], 1], "nothing was sent, discarded or recorded as done");
});

test("a reply that answers nobody the roster can name falls to an Admin, who acts on the record; the row says why", async () => {
  const w = world("feishu:ou_stranger");
  assert.equal(w.views.ownerOf({ taskId: w.task.id, identity: "feishu:ou_stranger" }), undefined);
  const [item] = await w.needsYou("chris");
  assert.equal(item?.reply?.standing, "unowned");
  assert.match(item!.detail, /It answers nobody the roster can name, so it is an Admin's to settle\.$/);
  assert.deepEqual(await w.needsYou("dee"), [], "and it is no other member's");
  assert.equal((await w.route("web:dee", "GET")).status, 404);
  assert.equal((await w.route("web:chris", "POST", "discard", false, "driver")).status, 404, "a linked sign-in with a lower gateway role cannot act as Admin");
  assert.equal((await w.route("web:chris", "GET")).body.reply?.content, "The answer, in full");
  assert.equal((await w.route("web:chris", "POST", "send")).status, 200);
  assert.deepEqual(w.acts.map(act => [act.act, act.subject]), [["delivery.send", "agent"]], "an Admin deciding what a stranger is told is an administration act, written first");
  assert.deepEqual(w.sent, ["The answer, in full"]);
});

test("the bubble's mark follows the reply, and only an owner who can drive may settle it there", async () => {
  const w = world();
  const thread = [
    { kind: "text", role: "user", turnId: "t0", causedBy: ["m-0"], text: "an earlier question" },
    { kind: "text", role: "assistant", turnId: "t0", text: "The answer, in full" },
    { kind: "text", role: "user", turnId: "t1", causedBy: ["m-1"], text: "the question" },
    { kind: "tools", turnId: "t1" },
    { kind: "text", role: "assistant", turnId: "t1", text: "an opening line" },
    { kind: "text", role: "assistant", turnId: "t1", text: "The answer, in full" },
    { kind: "text", role: "user", turnId: "t2", causedBy: ["m-2"], text: "a later question" },
    { kind: "text", role: "assistant", turnId: "t2", text: "The answer, in full" },
  ];
  const marked = w.views.marked(thread, "agent", "main", "dee", "driver");
  assert.deepEqual(marked.map(entry => entry.undelivered?.id), [undefined, undefined, undefined, undefined, undefined, "owed", undefined, undefined], "the last thing said in that turn — not the same words said in another");
  assert.deepEqual(marked[5]!.undelivered, { id: "owed", where: "feishu:oc_room", state: "unknown", at: NOW.toISOString(), error: "The send was not confirmed: the door answered 502", may: true });
  assert.equal(w.views.marked(thread, "agent", "main", "eve", "driver")[5]!.undelivered?.may, false);
  assert.equal(w.views.marked(thread, "agent", "main", "chris", "admin")[5]!.undelivered?.may, false);
  assert.deepEqual(w.views.marked(thread, "agent", "main", "dee", "viewer")[5]!.undelivered,
    { ...marked[5]!.undelivered, may: false }, "a read-only owner still sees the mark but cannot settle it");
  assert.deepEqual(await w.needsYou("dee", "viewer"), [], "a read-only owner is not asked to settle it in Needs you either");
  assert.deepEqual(w.views.marked(thread, "agent", "another-topic", "dee", "driver").map(entry => entry.undelivered), thread.map(() => undefined));
});

test("with nobody signed in, the installation's own credential is its sole Admin: the owner when it is theirs", () => {
  const w = world("telegram:chris");
  assert.equal(w.views.standing("owed", undefined, "admin"), "owner");
  assert.equal(world().views.standing("owed", undefined, "admin"), "operational");
});

test("what a reply's bubble says is announced when it changes, once each: not confirmed, then sent again or given up", async () => {
  const resent = world();
  assert.deepEqual(resent.marks, ["reply_mark:owed:agent/main:unknown"], "at the failure");
  await resent.recovery.sweep();
  assert.equal(resent.marks.length, 1, "a sweep that finds it written says nothing more");
  await resent.route("web:dee", "POST", "send");
  assert.deepEqual(resent.marks.slice(1), ["reply_mark:owed:agent/main:sent"]);
  assert.equal(resent.views.listFor("dee")[0], undefined);

  const given = world();
  await given.route("web:dee", "POST", "discard");
  assert.deepEqual(given.marks, ["reply_mark:owed:agent/main:unknown", "reply_mark:owed:agent/main:discarded"]);
  const [item] = await world().needsYou("dee");
  assert.deepEqual(item?.at, { agentId: "agent", conversation: "main", message: "m-1" }, "and a press on its item lands on the message it answers");
});
