/**
 * Stepping in from a phone (INV-2535, 1.26): pausing and resuming an agent, narrowing the inbox, and allowing several
 * low-risk approvals at once — part of the one schema source (schema.ts spreads them in; everything said there holds here).
 *
 * Pause and resume are the page's own (host/agent-pause.ts, INV-1554), taken by an Admin as on the page; resuming lets an
 * agent spend again, so it is stepped up. Allowing several approvals names each one and what the client was shown of it:
 * nothing is allowed by a filter, `always` is never granted, and what needs a step-up is never allowed in a batch.
 */

import type { Operation } from "./schema.ts";
import type { Param } from "./schema-types.ts";
import { flag, known, list, object, ref, request, text, time } from "./schema-types.ts";
import { INBOX_KINDS } from "./schema-push.ts";

/** What pausing or resuming did. */
export const PAUSE_OUTCOMES = ["paused", "resumed", "unchanged"] as const;
/** Why one approval of a batch was not allowed. */
export const ALLOW_REFUSALS = ["not-found", "step-up-required", "changed", "always-refused", "scope-invalid"] as const;
/** The most approvals one batch names. */
export const ALLOW_MAX_ITEMS = 50;

/** `GET /inbox`'s filters beside `include`: each optional; a cursor is good only for the filters it was given with. */
export const INBOX_FILTERS: Param[] = [
  { name: "agentId", description: "Only items with this agent. Since 1.26.", schema: { type: "string", maxLength: 200 } },
  { name: "kind", description: "Only items of this kind. Since 1.26.", schema: { type: "string", "x-extensible-enum": [...INBOX_KINDS] } },
  {
    name: "decision", description: "`true`: only what needs the person; `false`: only what is only to read (`include` is then not needed). Since 1.26.",
    schema: { type: "boolean" },
  },
  { name: "q", description: "Only items whose title, detail or agent name holds these words, in any case. Since 1.26.", schema: { type: "string", maxLength: 200 } },
];

/** What `Agent` gains. */
export const AGENT_PAUSE_FIELDS = {
  pause: ref("AgentPause"),
} as const;

export const INTERVENE_SCHEMAS = {
  AgentPause: object([
    "The agent is paused (INV-1554): it starts no turn, and messages to it wait until it is resumed. Said to an Admin, as the page says it;",
    "absent when it is not paused, and for anyone else. Since 1.26.",
  ].join(" "), {
    at: time("Since when, when the record says."),
    by: text("Who paused it: a person's name, or LumenBox for its own lines (`LumenBox (spend limit)`, `LumenBox (boundary probes)`)."),
    reason: text("Why, when they said."),
  }, ["by"]),
  AgentPauseRequest: request("Pausing an agent.", {
    reason: text("Why: kept with the pause and told to the agent when it is resumed.", { maxLength: 200 }),
  }, []),
  AgentResumeRequest: request("Resuming an agent: it may spend again, so the device signs decision `resume` for the agent's id, detail `-`.", {
    stepUp: ref("StepUpProof"),
  }, []),
  AgentPauseAck: object("What pausing or resuming did.", {
    agentId: text("The agent."),
    outcome: known("`paused`, `resumed`, or `unchanged`: it was paused already, or was not paused.", PAUSE_OUTCOMES),
    paused: flag("Whether it is paused now."),
    pause: ref("AgentPause"),
    at: time("When."),
  }, ["agentId", "outcome", "paused", "at"]),
  InboxAllowRequest: request(`Allowing approvals, each named. At most ${ALLOW_MAX_ITEMS}, no id twice.`, {
    items: list(ref("InboxAllowItem"), "The approvals, as `GET /inbox` listed them."),
  }, ["items"]),
  InboxAllowItem: object("One approval to allow, and what the client was shown of it.", {
    id: text("The inbox item: `InboxItem.id` of kind `approval`.", { maxLength: 200 }),
    fingerprint: text("`InboxItem.approval.fingerprint` as listed: an approval whose action is not that one now is not allowed.", { maxLength: 200 }),
    scope: known("`once` (the default) or `session`, one of the item's `approval.scopes`. `always` is refused.", ["once", "session"]),
  }, ["id", "fingerprint"]),
  InboxAllowResult: object("What became of each approval named, in the order named.", {
    results: list(ref("InboxAllowOutcome"), "One per approval named."),
    at: time("When."),
  }, ["results", "at"]),
  InboxAllowOutcome: object("What became of one approval of a batch.", {
    id: text("The inbox item, as named."),
    outcome: known("`allowed`, or `refused`: nothing was done to it.", ["allowed", "refused"]),
    refusal: known([
      "Why it was refused: `not-found` (answered already, no such item, or not the caller's to see), `step-up-required` (`stepUpRequired`:",
      "allow it on its own at `POST /approvals/{id}`), `changed` (the fingerprint is not the approval's), `always-refused`, `scope-invalid`.",
    ].join(" "), ALLOW_REFUSALS),
  }, ["id", "outcome"]),
} as const;

const agentParam: Param = { name: "id", description: "The agent's id.", schema: { type: "string", maxLength: 200 } };

export const PAUSE_OPERATIONS = [
  {
    operationId: "pauseAgent", method: "POST", path: "/agents/{id}/pause", auth: "credential", scope: "work:decide", tier: "stable", response: "AgentPauseAck",
    requestBody: "AgentPauseRequest", pathParams: [agentParam], errors: ["api-not-found", "api-role-needed", "admin-ledger-failed"],
    summary: "Pause an agent until somebody resumes it",
    description: [
      "The page's Pause (Settings → Team → Agents): the turn in flight ends, its background jobs are stopped, and it starts nothing until resumed.",
      "Takes an Admin, as on the page; recorded in the administration ledger with the person and the credential. Paused already: `unchanged`.",
      "An agent the caller may not reach is 404. Since 1.26.",
    ].join(" "),
  },
  {
    operationId: "resumeAgent", method: "POST", path: "/agents/{id}/resume", auth: "credential", scope: "work:decide", tier: "stable", response: "AgentPauseAck",
    requestBody: "AgentResumeRequest", pathParams: [agentParam], errors: ["api-not-found", "api-role-needed", "step-up-required", "step-up-invalid", "admin-ledger-failed"],
    summary: "Resume a paused agent",
    description: [
      "The page's Resume, for any pause: a person's, the daily spend line's (it then runs on for the rest of the day; the line is not raised),",
      "or the boundary probes'. The agent is told who resumed it and reads what waited. Takes an Admin and `stepUp` (decision `resume`, item the",
      "agent's id); an inbox item it ends offers `resume`. Not paused: `unchanged`, with no proof needed. Since 1.26.",
    ].join(" "),
  },
] as const satisfies readonly Operation[];

export const ALLOW_OPERATION = {
  operationId: "allowInboxItems", method: "POST", path: "/inbox/allow", auth: "credential", scope: "work:decide", tier: "stable", response: "InboxAllowResult",
  requestBody: "InboxAllowRequest", errors: ["api-role-needed"],
  summary: "Allow several low-risk approvals, each named",
  description: [
    "Each approval named is checked on its own, as `POST /approvals/{id}` would check it, against the fingerprint the client was shown: what",
    "needs a step-up, `always`, an approval that changed, and one that is not the caller's are refused one by one, and the others are allowed.",
    "One line per approval goes to the gate's record, naming `user:<person> device:<id>`. Since 1.26.",
  ].join(" "),
} as const satisfies Operation;
