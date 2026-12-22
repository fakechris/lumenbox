/**
 * The Outbox on the page (INV-1739): a person approves a draft as written, edits and approves it,
 * or rejects it with a reason. The answer is written on the draft first (outbox-drafts.ts), then
 * its consent record is settled through the policy gate, which is what delivers it or tells the
 * agent — the same path a click on the chat card takes.
 */

import { type Draft, type OutboxDrafts, REJECT_REASON_MAX } from "../host/outbox-drafts.ts";
import type { PolicyGate } from "../host/policy.ts";
import type { RoutineOutboundBridge } from "../host/routine-outbound.ts";
import { isSignedInPerson, type RoutineGrantLedger } from "../host/routine-grants.ts";
import { apiError } from "./api-error.ts";
import { type OutboxAnswerChoice, answerDraft } from "./outbox-answer.ts";

export async function outboxRoute(
  route: string,
  deps: {
    drafts: Pick<OutboxDrafts, "get" | "decide" | "waiting" | "acknowledge">;
    policy: Pick<PolicyGate, "pending" | "grant" | "deny">;
    resolveRoutine?: RoutineOutboundBridge["resolve"];
    routineGrants?: Pick<RoutineGrantLedger, "approve" | "activeProof" | "unverifiable">;
    readJson: () => Promise<Record<string, unknown>>;
    /** Whether this caller may answer for the agent that drafted it; driving, like any consent. */
    mayAnswer: (draft: Draft) => boolean;
    /** The name the draft is answered under. */
    by: () => string;
    /** Who answered, as the consent record names them: `user:<principal>` (auth.ts `deciderOf`), as the API approvals do (docs/106 §5 R8). */
    decider: () => string;
  }
): Promise<{ status: number; body: unknown } | undefined> {
  if (route === "GET /api/outbox") return { status: 200, body: { drafts: deps.drafts.waiting().filter(deps.mayAnswer) } };
  if (route !== "POST /api/outbox/decide") return undefined;
  const body = await deps.readJson();
  const draft = deps.drafts.get(String(body.id ?? ""));
  if (draft === undefined || !deps.mayAnswer(draft)) return { status: 404, body: apiError("outbox-unknown") };
  if (body.decision === "acknowledge") return deps.drafts.acknowledge(draft.id, deps.decider())
    ? { status: 200, body: { ok: true } } : { status: 409, body: apiError("outbox-settled") };
  const answer: OutboxAnswerChoice | undefined =
    body.decision === "approve" ? { decision: "approve" }
      : body.decision === "approve_and_grant" ? { decision: "approve_and_grant" }
        : body.decision === "edit" ? { decision: "edit", body: String(body.body ?? "") }
          : body.decision === "reject" ? { decision: "reject", reason: String(body.reason ?? "") }
            : undefined;
  if (answer === undefined) return { status: 400, body: apiError("outbox-decision") };
  // The same path as an answer from a phone (outbox-answer.ts).
  const decider = deps.decider();
  const grant = answer.decision === "approve_and_grant";
  if (grant && !isSignedInPerson(decider)) return { status: 403, body: apiError("outbox-decision") };
  const verifiedRoutine = grant && draft.routine ? await deps.resolveRoutine?.(draft.routine.slug, draft.agentId).catch(() => undefined) : undefined;
  if (grant && !deps.mayAnswer(draft)) return { status: 403, body: apiError("outbox-decision") };
  const decided = answerDraft({ ...deps, ...(verifiedRoutine ? { verifiedRoutine } : {}) }, draft.id, answer, deps.by(), decider);
  if (!decided.ok) {
    if (decided.why === "long-reason") return { status: 400, body: apiError("outbox-long-reason", { max: REJECT_REASON_MAX }) };
    if (decided.why === "grants-unverified") return { status: 409, body: apiError("routine-grants-unverified") };
    const code = decided.why === "empty-body" ? "outbox-empty-body"
      : decided.why === "no-reason" ? "outbox-no-reason"
        : decided.why === "settled" ? "outbox-settled"
          : "outbox-decision";
    return { status: decided.why === "settled" ? 409 : 400, body: apiError(code) };
  }
  return { status: 200, body: { id: draft.id, status: decided.draft.status, ...(decided.routineGrant !== undefined ? { routineGrant: decided.routineGrant } : {}) } };
}
