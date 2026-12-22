/** The Outbox's routes (INV-1739): the answer is on the draft before its consent is settled, and a settled or unknown draft is refused by code. */

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { OutboxDrafts, REJECT_REASON_MAX } from "../host/outbox-drafts.ts";
import { PolicyGate } from "../host/policy.ts";
import { RoutineGrantLedger, routineContentHash } from "../host/routine-grants.ts";
import { outboxRoute } from "./outbox-routes.ts";

import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";

useTempDirCleanup();

test("approve, edit and reject from the page settle the draft's consent; a second answer, an unknown id and a missing reason are refused", async () => {
  const root = tempDir("agentbox-outbox-routes-");
  try {
    const drafts = new OutboxDrafts(join(root, "outbox-drafts.jsonl"));
    const policy = new PolicyGate({ path: join(root, "policy.jsonl"), limits: { budgetWindowHours: 24, wakesPerWindow: 30, wakeWindowMinutes: 10, approvalRequiredTools: [], approvalRequiredCommands: [] }, spentSince: () => 0 });
    const settled: string[] = [];
    policy.settlements.on(({ approval, ending }) => { settled.push(`${drafts.byApproval(approval.id)?.status}:${ending.how}`); });
    const make = () => { const id = drafts.newId(); const approval = policy.requestConfirmation({ agentId: "a1", agentName: "Ada", description: `Outbox ${id}` }); return drafts.record({ id, agentId: "a1", agentName: "Ada", conversation: "main", kind: "message", target: "here", body: "hi", why: "asked", approvalId: approval.id }); };
    const call = (body: Record<string, unknown>, mayAnswer = true) => outboxRoute("POST /api/outbox/decide", { drafts, policy, readJson: async () => body, mayAnswer: () => mayAnswer, by: () => "Chris", decider: () => "user:chris-id" });
    const a = make(), b = make(), c = make();

    assert.equal(((await outboxRoute("GET /api/outbox", { drafts, policy, readJson: async () => ({}), mayAnswer: () => true, by: () => "Chris", decider: () => "user:chris-id" }))!.body as { drafts: unknown[] }).drafts.length, 3);
    assert.equal((await call({ id: a.id, decision: "approve" }, false))!.status, 404, "an agent this person cannot drive is not theirs to answer");
    assert.equal((await call({ id: a.id, decision: "maybe" }))!.status, 400);
    assert.equal((await call({ id: c.id, decision: "reject" }))!.status, 400, "a rejection carries a reason");
    const long = await call({ id: c.id, decision: "reject", reason: "x".repeat(REJECT_REASON_MAX + 1) });
    assert.deepEqual([long!.status, (long!.body as { code: string }).code], [400, "outbox-long-reason"], "refused, never cut");
    assert.equal((await call({ id: a.id, decision: "approve" }))!.status, 200);
    assert.equal((await call({ id: b.id, decision: "edit", body: "hello, all" }))!.status, 200);
    assert.equal((await call({ id: c.id, decision: "reject", reason: "not yet" }))!.status, 200);
    assert.deepEqual(settled, ["approved:allowed", "approved:allowed", "rejected:refused"], "the decision is on file before the consent settles");
    assert.equal(drafts.get(b.id)?.body, "hello, all");
    assert.equal(drafts.get(c.id)?.reason, "not yet");
    const decided = readFileSync(join(root, "policy.jsonl"), "utf8").trim().split("\n").map(line => JSON.parse(line) as { kind: string; by?: string })
      .filter(row => row.kind === "approval-granted" || row.kind === "approval-denied");
    assert.deepEqual(decided.map(row => [row.kind, row.by]), [["approval-granted", "user:chris-id"], ["approval-granted", "user:chris-id"], ["approval-denied", "user:chris-id"]],
      "the consent record names the person who answered, not \"user\" (docs/106 §5 R8)");
    const again = await call({ id: a.id, decision: "reject", reason: "changed my mind" });
    assert.equal(again!.status, 409);
    assert.equal((again!.body as { code: string }).code, "outbox-settled");
    assert.equal(((await call({ id: "ob-nope", decision: "approve" }))!.body as { code: string }).code, "outbox-unknown");
    assert.equal(await outboxRoute("GET /api/tasks", { drafts, policy, readJson: async () => ({}), mayAnswer: () => true, by: () => "Chris", decider: () => "user:chris-id" }), undefined);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("approve_and_grant approves a routine draft and records a hash-bound grant in RoutineGrantLedger (INV-2960)", async () => {
  const root = tempDir("agentbox-outbox-routine-grant-");
  try {
    const drafts = new OutboxDrafts(join(root, "outbox-drafts.jsonl"));
    const routineGrants = new RoutineGrantLedger({ path: join(root, "routine-grants.jsonl") });
    const policy = new PolicyGate({ path: join(root, "policy.jsonl"), routineGrants, limits: { budgetWindowHours: 24, wakesPerWindow: 30, wakeWindowMinutes: 10, approvalRequiredTools: [], approvalRequiredCommands: [] }, spentSince: () => 0 });
    const hash = routineContentHash({ "SKILL.md": "---\nname: Brief\ndeliver: feishu:oc_vip\n---\nSend brief" });
    const makeRoutineDraft = (reason: "no_grant" | "target_not_declared", target = "oc_vip") => {
      const id = drafts.newId();
      const approval = policy.requestConfirmation({ agentId: "a1", agentName: "Ada", description: `Outbox ${id}` });
      return drafts.record({
        id, agentId: "a1", agentName: "Ada", conversation: "routine/brief", kind: "message", target: `feishu:${target}`,
        body: "Today's brief", why: "daily", approvalId: approval.id,
        routine: { slug: "brief", boxId: "box-1", contentHash: hash, declaration: { action: "send_message", channel: "feishu", target }, reason },
      });
    };
    let version = hash, person = "user:chris";
    const call = (body: Record<string, unknown>, grants = routineGrants) =>
      outboxRoute("POST /api/outbox/decide", { drafts, policy, routineGrants: grants, resolveRoutine: async slug => ({ slug, boxId: "box-1", contentHash: version, dir: "/", files: {}, declared: [{ action: "send_message", channel: "feishu", target: "oc_vip" }] }), readJson: async () => body, mayAnswer: () => true, by: () => "Chris", decider: () => person });

    // Non-routine draft cannot use approve_and_grant
    const plainApproval = policy.requestConfirmation({ agentId: "a1", agentName: "Ada", description: "plain" });
    const plain = drafts.record({ id: drafts.newId(), agentId: "a1", agentName: "Ada", conversation: "main", kind: "message", target: "here", body: "hi", why: "asked", approvalId: plainApproval.id });
    assert.equal((await call({ id: plain.id, decision: "approve_and_grant" }))!.status, 400);

    // Undeclared target cannot receive a standing grant (only one-time approve)
    const undeclared = makeRoutineDraft("target_not_declared", "oc_random");
    assert.equal((await call({ id: undeclared.id, decision: "approve_and_grant" }))!.status, 400);
    assert.equal((await call({ id: undeclared.id, decision: "approve" }))!.status, 200);

    // Declared routine draft approves & grants current contentHash
    const rDraft = makeRoutineDraft("no_grant", "oc_vip");
    person = "user";
    assert.equal((await call({ id: rDraft.id, decision: "approve_and_grant", by: "user:chris" }))!.status, 403);
    person = "user:chris";
    version = "0".repeat(64);
    assert.equal((await call({ id: rDraft.id, decision: "approve_and_grant" }))!.status, 400);
    assert.equal(drafts.get(rDraft.id)?.status, "waiting");
    assert.equal(routineGrants.activeProof("brief", "a1"), undefined);
    version = hash;
    // Grant records that cannot be verified: no standing grant is claimed, and the draft still waits for a one-time answer.
    const damagedPath = join(root, "damaged-grants.jsonl");
    writeFileSync(damagedPath, "{cut short\n");
    const damaged = await call({ id: rDraft.id, decision: "approve_and_grant" }, new RoutineGrantLedger({ path: damagedPath }));
    assert.deepEqual([damaged!.status, (damaged!.body as { code?: string }).code], [409, "routine-grants-unverified"]);
    assert.equal(drafts.get(rDraft.id)?.status, "waiting");
    assert.equal(readFileSync(damagedPath, "utf8"), "{cut short\n", "nothing is appended over it");
    const res = await call({ id: rDraft.id, decision: "approve_and_grant" });
    assert.equal(res!.status, 200);
    const body = res!.body as { id: string; status: string; routineGrant?: { id: string; contentHash: string } };
    assert.equal(body.status, "approved");
    assert.equal(body.routineGrant?.contentHash, hash);
    assert.equal(routineGrants.verify({ slug: "brief", agentId: "a1", contentHash: hash, action: "send_message", channel: "feishu", target: "oc_vip" }).allowed, true);
    assert.equal(routineGrants.verify({ slug: "brief", agentId: "a1", contentHash: "0".repeat(64), action: "send_message", channel: "feishu", target: "oc_vip" }).allowed, false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
