/**
 * Whose a wait is, and the one rule the page, a reply and a chat card read it by (INV-2976).
 */

import assert from "node:assert/strict";
import { test } from "node:test";
import type { PendingApproval } from "../host/policy.ts";
import type { Role } from "../host/principals.ts";
import { approvalChatTarget } from "./approval-chat.ts";
import { operationalWaits, mayAnswerInChat, mayReadWait, memberWaitsOf, type WaitStanding } from "./member-waits.ts";
import { mayActOn, standingOn } from "./reply-owner.ts";

const ROSTER: Record<string, Role> = { ada: "driver", bob: "driver", olga: "admin" };

function world(organisation = true) {
  return memberWaitsOf({ organisation: () => organisation, person: id => (id in ROSTER ? id : undefined), workPrincipal: () => undefined, taskPrincipal: () => undefined });
}

test("a wait's owner is what was recorded on it; who is in the box now never makes it somebody's", () => {
  const standing = world(), wait = { agentId: "solo" };
  const reader = (principalId: string, inBox: boolean) => ({ principalId, all: false, role: ROSTER[principalId], sees: { agent: () => inBox } });
  // Ada was the box's only member when a routine asked; Bob is now. Neither owns it: nobody asked for it.
  assert.deepEqual(["ada", "bob"].map(id => standing(wait, reader(id, true))), ["none", "none"]);
  assert.equal(standing(wait, reader("olga", false)), "unowned", "the Admin answers it as the operator");
  assert.equal(standing({ ...wait, personId: "ada" }, reader("ada", true)), "owned");
  assert.equal(standing({ ...wait, principalId: "ada" }, reader("ada", true)), "none", "the name the asking turn came under is not whose it is: only the person its door found");
  assert.equal(standing({ ...wait, personId: "ada" }, reader("olga", true)), "operational");
});

test("the page, a reply and a chat card give the same answer for the same person and thing", () => {
  const standing = world();
  const asReply = (owner: string | undefined): { agentId: string; identity?: string } => (owner === undefined ? { agentId: "a" } : { agentId: "a", identity: owner });
  const replyWorld = { task: () => undefined, isAgent: () => false, person: (id: string) => (id in ROSTER ? { id } : undefined), holder: (id: string) => (id in ROSTER ? { id } : undefined) };
  for (const owner of ["ada", undefined]) {
    for (const who of Object.keys(ROSTER)) {
      for (const inBox of [true, false]) {
        const sees = { agent: () => inBox };
        const page: WaitStanding = standing({ agentId: "a", ...(owner ? { personId: owner } : {}) }, { principalId: who, all: false, role: ROSTER[who], sees });
        const reply = standingOn(asReply(owner), { id: who, admin: ROSTER[who] === "admin", reaches: () => inBox }, replyWorld);
        const chat = mayAnswerInChat(standing, { agentId: "a", ...(owner ? { personId: owner } : {}) }, who, ROSTER[who], sees);
        const label = `${who} on ${owner ?? "nobody"}'s, ${inBox ? "in" : "out of"} the box`;
        assert.equal(reply === "owner" ? "owned" : reply, page, label);
        assert.equal(mayActOn(reply), mayReadWait(page), label);
        assert.equal(chat, mayReadWait(page), label);
      }
    }
  }
});

const approval = (principalId?: string) => ({ id: "ap", agentId: "a", agentName: "Ada's agent", description: "deploy", requestedAt: "", fingerprint: "f", ...(principalId ? { principalId } : {}) }) as PendingApproval;

test("in an organisation an approval nobody asked for is carded to an Admin who may answer it, and says why", () => {
  const doors: Record<string, { adapterName: string; identity: string; chatKey: string }> = { olga: { adapterName: "feishu", identity: "feishu:olga", chatKey: "feishu:olga" } };
  const deps = { owner: (wait: PendingApproval) => wait.principalId, mayAnswer: (wait: PendingApproval, id: string) => (wait.principalId === undefined ? ROSTER[id] === "admin" : wait.principalId === id),
    admins: () => ["olga"], addressOf: (id: string) => doors[id], personOf: (identity: string) => identity.split(":")[1] };
  const unowned = approvalChatTarget(approval(), deps);
  assert.deepEqual([unowned.direct?.identity, unowned.unowned], ["feishu:olga", true]);
  assert.equal(unowned.askedHere("dingtalk:bob"), false, "a member who last drove the agent is not who answers it");
  // An owner the bot cannot write to directly: no direct door, and the chat they drove the agent from is where it goes.
  const owned = approvalChatTarget(approval("bob"), deps);
  assert.deepEqual([owned.direct, owned.unowned, owned.askedHere("dingtalk:bob"), owned.askedHere("feishu:olga")], [null, false, true, false]);
});

test("the team's operational list excludes expired receipts from pending drafts", () => {
  const rows = operationalWaits({
    approvals: () => [], secrets: () => [], handovers: () => [],
    drafts: () => ["expired", "waiting"].map(status => ({ agentId: "solo", personId: "ada", status, createdAt: status })),
  }, { principalId: "olga", all: false, role: "admin", sees: { agent: () => true } }, world());
  assert.deepEqual(rows, [{ agentId: "solo", kind: "draft", at: "waiting" }]);
});
