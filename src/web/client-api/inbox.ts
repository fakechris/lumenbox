/**
 * What waits on the person, and their answers (docs/106 §4.2 Decisions, docs/110 §4, INV-2214).
 *
 * `GET /inbox` is the page's own "Needs you" — one projection (web/decisions.ts), filtered by the
 * person's reach: only what needs the person (docs/121 §3), each saying what happens if they do nothing
 * (`ifIgnored`); `include=information` adds what is only to read, with its default. Each item says what may be done about
 * it here (`actions`); what is answered here goes through the page's own paths (approval-answer.ts,
 * outbox-answer.ts, secret-requests.ts, the board), so a phone's answer is recorded and followed through
 * as a click is, and names who answered: `user:<person> device:<id>`.
 *
 * Small-screen safety (docs/110 §4): `always` is never granted here; allowing or approving what leaves
 * the box needs a step-up proof from the device's biometric-held key (step-up.ts); a secret goes to the
 * vault and nowhere else.
 */

import type { AttentionItem } from "../../host/attention.ts";
import { ignoredText, isDecision, secretRefOf, urgencyOf } from "../../host/attention.ts";
import { mayActOn } from "../reply-owner.ts";
import type { InboxReplyAccess } from "./inbox-replies.ts";
import { replyItemId } from "./change-ledger.ts";
import { REPLY_ACTIONS } from "./schema-push.ts";
import { type Draft, REJECT_REASON_MAX } from "../../host/outbox-drafts.ts";
import type { PendingApproval } from "../../host/policy.ts";
import type { Task } from "../../host/tasks.ts";
import type { OutboxAnswer } from "../outbox-answer.ts";
import type { SecretRequest } from "../secret-requests.ts";
import type { ChangeInput } from "./change-ledger.ts";
import type { Call, ClientPerson } from "./frame.ts";
import { refuse } from "./frame.ts";
import { stepUpRequiredFor, stepUpText, verifyStepUp, wordsDigest } from "./step-up.ts";
import { apiTime } from "./times.ts";
import { conversationIdOf } from "./conversations.ts";
import { type eventResource, inboxEventOf } from "./ledgers.ts";
import { forkOfApproval } from "./forks.ts";
import { decodeCursor, encodeCursor, limitOf, sightOf } from "./visibility.ts";
import { ALLOW_MAX_ITEMS, type ALLOW_REFUSALS } from "./schema-intervene.ts";

/** What the decision operations read and do (mount.ts wires it to the server's own paths). */
export interface DecisionAccess {
  replies?: InboxReplyAccess;
  /** What waits on this person now, by the page's projection and their reach — what needs them and what is to read, each marked; with the records the items were made from. */
  inbox(person: ClientPerson): Promise<{
    items: readonly AttentionItem[]; approvals: readonly PendingApproval[]; drafts: readonly Draft[]; tasks: readonly Task[]; secrets: readonly SecretRequest[];
    /** The chains the bus paused (bus.ts): who wanted to message whom. */
    paused?: readonly { fromId: string; toId: string }[];
  }>;
  answerApproval(input: { id: string; allow: boolean; scope: "once" | "session"; reason?: string | undefined; decider: string }): boolean;
  answerDraft(id: string, answer: { decision: "approve" } | { decision: "edit"; body: string } | { decision: "reject"; reason: string }, by: string, decider: string): OutboxAnswer;
  /** The person's words to an agent, in a conversation, as their message (a question's answer). */
  say(person: ClientPerson, agentId: string, conversation: string, text: string, questionId?: string): Promise<void>;
  /** `forAgent`: the agent the person was shown asking; a request now made by another under that name is not theirs to answer. */
  saveSecret(id: string, value: string, by: string, forAgent: string, group?: string): import("../secret-requests.ts").SecretAnswerOutcome;
  dismissSecret(id: string, by: string, forAgent?: string, group?: string): boolean;
  membersAnswerSecrets?(): boolean;
  /** A decision on work, as the page's buttons make it. */
  work(person: ClientPerson, taskId: string, decision: "done" | "keep-open" | "put-off" | "stop", until?: string, note?: string): Promise<{ ok: true } | { ok: false; why: string }>;
  stepUpKeyOf(deviceId: string): { id: string; publicKey: string } | undefined;
  /** Writes what changed in what waits on people since the ledger last said (change-ledger.ts type `inbox`). */
  noteInbox(): Promise<void>;
}

type Built = {
  id: string; kind: string; title: string; detail: string; decision: boolean; actions: string[]; stepUpRequired: boolean; ifIgnored?: string;
  deadline?: string; agentId?: string; agentName?: string; workId?: string; conversationId?: string;
  approval?: Record<string, unknown>; draft?: Record<string, unknown>; question?: Record<string, unknown>; secret?: Record<string, unknown>; closeProposal?: Record<string, unknown>;
  /** An urgent event or an urgent routine's stall (INV-2643), and the event it stands for (INV-2712, ledgers.ts). */
  urgent?: true; event?: ReturnType<typeof eventResource>;
  /** The background run an approval was asked for by and waits on (INV-2710, forks.ts). */
  forkId?: string;
  /** For `routine-paused`: the routine, as `GET /routines` lists it (INV-2758). */
  routineId?: string;
  /** Not in the resource: what an answer needs. */
  hidden: { approvalId?: string; draftId?: string; secretId?: string; secretGroup?: string; agentId?: string; conversation?: string; questionId?: string; options?: string[] };
};

/** What may be done here about work the item is on, by kind; the rest is the page's. */
const WORK_ACTIONS: Record<string, string[]> = { "close-proposal": ["done", "keep-open"], review: ["done", "put-off"], nudged: ["done", "put-off", "stop"], reauthorize: ["stop"], flagged: ["stop"] };
/** The kinds about an agent LumenBox paused (attention.ts `listedItem`): `resume` answers them. A `paused` item is a chain the bus stopped, answered by a message. */
const PAUSED_AGENT_KINDS: ReadonlySet<string> = new Set(["spend-limit", "boundary-probe"]);
const isAt = (value: string | undefined): value is string => value !== undefined && !Number.isNaN(Date.parse(value));

/** An item's id: what it is and which record it is, opaque to a client. One rule for the list, the answers and the change record. */
export function itemIdOf(item: AttentionItem): string {
  if (item.reply !== undefined) return replyItemId(item.reply.id);
  if (item.kind === "question" && item.answer !== undefined) return item.answer.questionId !== undefined ? `question:${item.answer.questionId}` : `question:task:${item.ref}`;
  return `${item.kind}:${item.ref}`;
}

/** The person's inbox, built field by field: never an internal record passed through. What is only to read is marked `decision: false`. */
export async function inboxOf(call: Call): Promise<Built[]> {
  const { person } = call.caller!;
  const found = await call.deps.decisions.inbox(person);
  const approvals = new Map(found.approvals.map(item => [item.id, item]));
  const drafts = new Map(found.drafts.map(draft => [draft.id, draft]));
  const tasks = new Map(found.tasks.map(task => [task.id, task]));
  const secrets = new Map(found.secrets.map(request => [secretRefOf(request), request]));
  const mayDecide = person.role !== "viewer";
  const mayAnswerSecret = person.role === "admin" || (mayDecide && call.deps.decisions.membersAnswerSecrets?.() === true);
  const sight = sightOf(call);
  /** The v1 id of the conversation an answer goes into, when the caller may read it. */
  const conversationAt = (agentId: string, conversation: string) => (sight.text && sight.agent(agentId) ? { conversationId: conversationIdOf(agentId, conversation) } : {});
  const built: Built[] = [];
  for (const item of [...found.items].sort((a, b) => urgencyOf(a.kind) - urgencyOf(b.kind))) {
    const task = tasks.get(item.ref);
    // An urgent one carries the event it stands for: where it came from, the words it arrived with, where an answer goes.
    const event = item.urgent === true ? inboxEventOf(call, item.ref) : undefined;
    const base = {
      kind: item.kind, title: item.title, detail: item.detail, decision: isDecision(item), ...(item.ignored !== undefined ? { ifIgnored: ignoredText(item.ignored) } : {}),
      ...(isAt(item.deadline) ? { deadline: apiTime(item.deadline) } : {}), ...(item.with !== undefined && item.with !== "" ? { agentName: item.with } : {}),
      ...(item.urgent === true ? { urgent: true as const } : {}), ...(event !== undefined ? { event } : {}),
    };
    if (item.kind === "approval") {
      const approval = approvals.get(item.ref);
      if (approval === undefined) continue;
      const scopes = approval.onceOnly === true ? ["once"] : ["once", "session"];
      built.push({
        ...base, id: itemIdOf(item), actions: mayDecide ? ["allow", "deny"] : [], stepUpRequired: stepUpRequiredFor(approval.tier), agentId: approval.agentId,
        ...(approval.returnTo?.work?.taskId !== undefined ? { workId: approval.returnTo.work.taskId } : {}), ...forkOfApproval(call, approval.agentId, approval.id),
        approval: {
          id: approval.id, description: approval.description, ...(approval.action !== undefined ? { action: approval.action } : {}), ...(approval.why !== undefined ? { why: approval.why } : {}),
          ...(approval.tier !== undefined ? { tier: approval.tier } : {}), scopes, requestedAt: apiTime(approval.requestedAt), fingerprint: approval.fingerprint,
        },
        hidden: { approvalId: approval.id },
      });
    } else if (item.kind === "outbox") {
      const draft = drafts.get(item.ref);
      if (draft === undefined) continue;
      built.push({
        ...base, id: itemIdOf(item), actions: mayDecide ? ["approve", "edit", "reject"] : [], stepUpRequired: true, agentId: draft.agentId, ...(draft.taskId !== undefined ? { workId: draft.taskId } : {}),
        draft: { kind: draft.kind, target: draft.target, body: draft.body, why: draft.why, ...(draft.background !== undefined ? { background: draft.background } : {}) },
        hidden: { draftId: draft.id },
      });
    } else if (item.kind === "question" && item.answer !== undefined) {
      const { agentId, conversation, questionId, options } = item.answer;
      built.push({
        ...base, id: itemIdOf(item), actions: mayDecide ? ["answer"] : [], stepUpRequired: false, agentId, ...conversationAt(agentId, conversation),
        ...(task !== undefined ? { workId: task.id } : {}),
        question: { ...(options !== undefined && options.length > 0 ? { options: [...options] } : {}), conversation },
        hidden: { agentId, conversation, ...(questionId !== undefined ? { questionId } : {}), ...(options !== undefined ? { options } : {}) },
      });
    } else if (item.kind === "secret") {
      // A secret an agent asked for: the vault is the installation's, so an Admin saves it. A setting asked on the same card
      // (INV-2496) is answered the same way and said to the agent instead of stored.
      const request = secrets.get(item.ref);
      if (request === undefined) continue;
      built.push({
        // Saving is stepped up: a value of somebody else's choosing (a key, an endpoint) is what the agent would then use.
        ...base, id: itemIdOf(item), actions: mayAnswerSecret ? ["save", "dismiss"] : ["open-on-page"], stepUpRequired: true, agentId: request.agentId, agentName: request.agentName,
        secret: { name: request.id, description: request.description }, hidden: { secretId: request.id, ...(request.group !== undefined ? { secretGroup: request.group } : {}) },
      });
    } else if (item.reply !== undefined) {
      // The words and recovery token are fetched separately, never from the inbox or its cache.
      const actions = mayDecide && mayActOn(item.reply.standing) ? [...REPLY_ACTIONS, "open-on-page"] : ["open-on-page"];
      built.push({ ...base, id: itemIdOf(item), actions, stepUpRequired: false, hidden: {} });
    } else if (item.kind === "paused") {
      // A chain the budget stopped is answered by a message to either agent (bus.ts): the one the person reaches, the sender first.
      const chain = found.paused?.find(entry => entry.fromId === item.ref);
      const agentId = [item.ref, chain?.toId].find(id => id !== undefined && sight.agent(id));
      built.push({
        ...base, id: itemIdOf(item), actions: mayDecide && agentId !== undefined ? ["answer"] : ["open-on-page"], stepUpRequired: false,
        ...(agentId !== undefined ? { agentId, ...conversationAt(agentId, "main") } : {}), hidden: agentId !== undefined ? { agentId, conversation: "main" } : {},
      });
    } else if (PAUSED_AGENT_KINDS.has(item.kind) && item.agentId !== undefined) {
      // An agent LumenBox paused (its daily spend line, or reaching for this machine's credentials): resumed here by an Admin,
      // as on the page, while it is paused still (INV-2535). Resuming lets it spend again, so it is stepped up.
      const agentId = sight.agent(item.agentId) ? item.agentId : undefined;
      const resumable = agentId !== undefined && person.role === "admin" && call.deps.pauses?.pauseOf(agentId) !== undefined;
      built.push({ ...base, id: itemIdOf(item), actions: resumable ? ["resume"] : ["open-on-page"], stepUpRequired: resumable, ...(agentId !== undefined ? { agentId } : {}), hidden: {} });
    } else {
      const work = task !== undefined && WORK_ACTIONS[item.kind] !== undefined;
      // A paused routine's ref is the scheduler's key, which is the routine's v1 id (INV-2758).
      const routine = item.kind === "routine-paused" ? item.ref : undefined;
      built.push({
        ...base, id: itemIdOf(item), ...(routine !== undefined ? { routineId: routine } : {}), actions: work && mayDecide ? [...WORK_ACTIONS[item.kind]!] : ["open-on-page"], stepUpRequired: false,
        ...(task !== undefined ? { workId: task.id, ...(task.assigneeId !== undefined ? { agentId: task.assigneeId } : {}) }
          // A desktop handed over is an agent's, not a task's (INV-2880); the person's own desktop is the page's to open.
          : item.kind === "handover" && item.agentId !== undefined && sight.agent(item.agentId) ? { agentId: item.agentId } : {}),
        ...(item.kind === "close-proposal" && task?.closeProposal !== undefined
          ? { closeProposal: { by: item.with ?? task.closeProposal.by, reason: task.closeProposal.reason, ...(isAt(task.closeProposal.decideBy) ? { decideBy: apiTime(task.closeProposal.decideBy) } : {}) } }
          : {}),
        hidden: {},
      });
    }
  }
  return built;
}

const resourceOf = ({ hidden: _hidden, ...item }: Built) => item;

/** What `GET /inbox` lists: what needs the person, and what is only to read when `information` is asked for too (docs/121 §3). `GET /boxes` counts the same. */
export async function inboxItems(call: Call, information = false): Promise<Built[]> {
  return (await inboxOf(call)).filter(item => item.decision || information);
}

/**
 * The filters `GET /inbox` was given (INV-2535), as a predicate and as the key a cursor is made for: with none, the key is
 * what it always was, so a cursor from before still works. `decision=false` lists what is only to read, with or without `include`.
 */
function inboxFilter(call: Call) {
  const { agentId, kind, decision, q } = call.params;
  const words = typeof q === "string" ? q.trim().toLocaleLowerCase() : "";
  const given = [agentId, kind, decision, words === "" ? undefined : words];
  const keep = (item: Built): boolean => (agentId === undefined || item.agentId === agentId) && (kind === undefined || item.kind === kind)
    && (decision === undefined || item.decision === decision)
    && (words === "" || [item.title, item.detail, item.agentName ?? ""].some(field => field.toLocaleLowerCase().includes(words)));
  return { keep, key: given.every(value => value === undefined) ? "inbox" : `inbox:${JSON.stringify(given.map(value => value ?? null))}` };
}

export async function listInbox(call: Call) {
  const filter = inboxFilter(call);
  const items = (await inboxItems(call, call.params.include === "information" || call.params.decision === false)).filter(filter.keep);
  const after = decodeCursor(call.params.cursor, filter.key, (value: unknown): value is string => typeof value === "string");
  const at = after === undefined ? -1 : items.findIndex(item => item.id === after);
  // The item a cursor stopped at was answered meanwhile: say so, rather than start the list again under the client's feet.
  if (after !== undefined && at < 0) return refuse("api-cursor-invalid");
  const rest = items.slice(at + 1);
  const page = rest.slice(0, limitOf(call));
  return { items: page.map(resourceOf), ...(rest.length > page.length ? { nextCursor: encodeCursor(page.at(-1)!.id, filter.key) } : {}) };
}

/** Who answered, as the gate records it: the person, and the device or token they answered with (docs/106 §5 R8). */
export const deciderOf = (call: Call): string => {
  const { person, credential } = call.caller!;
  return `user:${person.id} ${credential.kind === "device" ? "device" : "token"}:${credential.id}`;
};

/** Refuses unless the caller is a device whose registered key signed exactly this decision. */
export function stepUp(call: Call, itemId: string, decision: string, detail: string): void {
  const { credential } = call.caller!;
  const proof = call.body.stepUp as { keyId?: string; signature?: string } | undefined;
  const key = credential.kind === "device" ? call.deps.decisions.stepUpKeyOf(credential.id) : undefined;
  if (key === undefined || proof === undefined) refuse("step-up-required");
  if (proof!.keyId !== key!.id || typeof proof!.signature !== "string" || !verifyStepUp(key!.publicKey, stepUpText(credential.id, itemId, decision, detail), proof!.signature)) refuse("step-up-invalid");
}

const now = () => apiTime(new Date().toISOString());

export async function decideApproval(call: Call) {
  if (call.caller!.person.role === "viewer") return refuse("api-role-needed");
  const id = String(call.params.id);
  const item = (await inboxOf(call)).find(entry => entry.hidden.approvalId === id);
  if (item === undefined) return refuse("api-not-found");
  if (!item.actions.includes("allow")) return refuse("api-role-needed");
  const body = call.body as { decision: string; scope?: string; reason?: string };
  if (body.decision === "deny") {
    if (!call.deps.decisions.answerApproval({ id, allow: false, scope: "once", reason: body.reason, decider: deciderOf(call) })) return refuse("api-not-found");
    return { id, outcome: "denied", at: now() };
  }
  if (body.decision !== "allow") return refuse("inbox-answer-invalid", { why: "decision is allow or deny" });
  const scope = body.scope ?? "once";
  // A standing grant is not made on a small screen, nor by a script: the page makes those (docs/110 §4).
  if (scope === "always") return refuse("approval-always-refused");
  if (scope !== "once" && scope !== "session") return refuse("inbox-answer-invalid", { why: "scope is once or session" });
  if (!(item.approval!.scopes as string[]).includes(scope)) return refuse("inbox-answer-invalid", { why: "this one may be allowed once only" });
  if (item.stepUpRequired) stepUp(call, id, `allow:${scope}`, "-");
  if (!call.deps.decisions.answerApproval({ id, allow: true, scope, decider: deciderOf(call) })) return refuse("api-not-found");
  return { id, outcome: "allowed", at: now() };
}

/**
 * `POST /inbox/allow` (INV-2535): approvals allowed together, each named with what the client was shown of it. Each is checked
 * on its own as `decideApproval` checks one, and refused on its own: one that needs a step-up, asks `always`, changed since it
 * was shown or is not the caller's is refused, and nothing about it lets another through or holds one back. Per item, not all
 * or nothing: each allowed one is exactly what the person was shown and may allow without a step-up, so allowing it alone
 * would be right, and a refusal says why. Each allowed one is its own line in the gate's record, as one allowed alone is.
 */
export async function allowInboxItems(call: Call) {
  if (call.caller!.person.role === "viewer") return refuse("api-role-needed");
  const raw = call.body.items as unknown[];
  const invalid = (why: string) => refuse("api-param-invalid", { name: "items", why });
  if (raw.length === 0 || raw.length > ALLOW_MAX_ITEMS) return invalid(`1 to ${ALLOW_MAX_ITEMS} approvals`);
  const asked = raw.map(entry => {
    const { id, fingerprint, scope } = (typeof entry === "object" && entry !== null ? entry : {}) as Record<string, unknown>;
    if (typeof id !== "string" || typeof fingerprint !== "string" || (scope !== undefined && scope !== null && typeof scope !== "string")) return invalid("each has an id and a fingerprint");
    return { id, fingerprint, scope: typeof scope === "string" ? scope : "once" };
  });
  if (new Set(asked.map(entry => entry.id)).size !== asked.length) return invalid("no id twice");
  const listed = new Map((await inboxOf(call)).filter(item => item.kind === "approval").map(item => [item.id, item]));
  const results = asked.map(({ id, fingerprint, scope }) => {
    const item = listed.get(id), refused = (refusal: (typeof ALLOW_REFUSALS)[number]) => ({ id, outcome: "refused", refusal });
    if (item === undefined || !item.actions.includes("allow")) return refused("not-found");
    if (item.stepUpRequired) return refused("step-up-required");
    if (item.approval!.fingerprint !== fingerprint) return refused("changed");
    if (scope === "always") return refused("always-refused");
    if (!(item.approval!.scopes as string[]).includes(scope)) return refused("scope-invalid");
    const allowed = call.deps.decisions.answerApproval({ id: item.hidden.approvalId!, allow: true, scope: scope as "once" | "session", decider: deciderOf(call) });
    return allowed ? { id, outcome: "allowed" } : refused("not-found");
  });
  return { results, at: now() };
}

export async function answerInboxItem(call: Call) {
  const id = String(call.params.id);
  const { person } = call.caller!;
  if (person.role === "viewer") return refuse("api-role-needed");
  const item = (await inboxOf(call)).find(entry => entry.id === id);
  if (item === undefined) return refuse("api-not-found");
  const body = call.body as { action: string; text?: string; body?: string; reason?: string; value?: string };
  const answersHere = item.kind === "question" || item.kind === "paused" || item.kind === "outbox" || item.kind === "secret";
  if (item.kind === "secret" && person.role !== "admin" && call.deps.decisions.membersAnswerSecrets?.() !== true) return refuse("api-role-needed");
  // Approvals and work have their own operations; anything else is answered on the page.
  if (!answersHere || !item.actions.includes(body.action)) return refuse("inbox-answer-invalid", { why: answersHere ? `it takes ${item.actions.join(", ")}` : "it is answered elsewhere" });
  const decisions = call.deps.decisions, by = person.id;
  if (item.kind === "question" || item.kind === "paused") {
    const text = (body.text ?? "").trim();
    if (text === "") return refuse("inbox-answer-invalid", { why: "an answer has words" });
    await decisions.say(person, item.hidden.agentId!, item.hidden.conversation!, text, item.hidden.questionId);
    return { id, outcome: "answered", at: now() };
  }
  if (item.kind === "secret") {
    if (body.action === "dismiss") {
      if (!decisions.dismissSecret(item.hidden.secretId!, by, item.agentId, item.hidden.secretGroup)) return refuse("api-not-found");
      return { id, outcome: "dismissed", at: now() };
    }
    const value = body.value ?? "";
    if (value.trim() === "") return refuse("inbox-answer-invalid", { why: "a secret has a value" });
    // Planting a value is an effect: a stolen fifteen-minute token must not choose what the agent then uses. The proof covers the value.
    stepUp(call, id, "save", wordsDigest(value));
    const saved = decisions.saveSecret(item.hidden.secretId!, value, by, item.agentId!, item.hidden.secretGroup);
    if (saved === "unknown") return refuse("api-not-found");
    if (saved === "empty") return refuse("inbox-answer-invalid", { why: "a secret has a value" });
    if (saved === "conflict") return refuse("inbox-answer-invalid", { why: "that credential name cannot be used; ask for another name" });
    return { id, outcome: "saved", at: now() };
  }
  // An Outbox draft: approving or editing sends something outside the box, so it is stepped up; rejecting is not.
  const draftId = item.hidden.draftId!;
  if (body.action === "reject") {
    const answered = decisions.answerDraft(draftId, { decision: "reject", reason: (body.reason ?? "").trim() }, person.name, deciderOf(call));
    if (!answered.ok && answered.why === "long-reason") return refuse("inbox-answer-invalid", { why: `a reason is at most ${REJECT_REASON_MAX} characters` });
    if (!answered.ok) return answered.why === "no-reason" ? refuse("inbox-answer-invalid", { why: "a rejection has a reason" }) : refuse("api-not-found");
    return { id, outcome: "rejected", at: now() };
  }
  const words = body.action === "edit" ? (body.body ?? "") : undefined;
  if (words !== undefined && words.trim() === "") return refuse("inbox-answer-invalid", { why: "an edit has words" });
  stepUp(call, id, body.action, words === undefined ? "-" : wordsDigest(words));
  const answered = decisions.answerDraft(draftId, words === undefined ? { decision: "approve" } : { decision: "edit", body: words }, person.name, deciderOf(call));
  if (!answered.ok) return answered.why === "empty-body" ? refuse("inbox-answer-invalid", { why: "an edit has words" }) : refuse("api-not-found");
  return { id, outcome: words === undefined ? "approved" : "edited", at: now() };
}

export async function decideWork(call: Call) {
  const id = String(call.params.id);
  const { person } = call.caller!;
  const task = call.deps.world.tasks().find(row => row.id === id);
  if (task === undefined || !sightOf(call).task(task)) return refuse("api-not-found");
  if (person.role === "viewer") return refuse("api-role-needed");
  const body = call.body as { decision: string; until?: string; note?: string };
  const decision = body.decision;
  if (decision !== "done" && decision !== "keep-open" && decision !== "put-off" && decision !== "stop") return refuse("inbox-answer-invalid", { why: "decision is done, keep-open, put-off or stop" });
  if (decision === "put-off" && (!isAt(body.until) || Date.parse(body.until!) <= Date.now())) return refuse("inbox-answer-invalid", { why: "put-off needs until, a time to come" });
  const result = await call.deps.decisions.work(person, id, decision, body.until, body.note);
  if (!result.ok) return refuse("decision-refused", { why: result.why });
  return { id, outcome: decision === "keep-open" ? "kept-open" : decision === "stop" ? "stopped" : decision, at: now() };
}

type InboxRoute = { id: string; agentId?: string; requester?: string; secretOwner?: string | null };
type InboxLine = Pick<ChangeInput, "op" | "assigneeId" | "requester" | "secretOwner">;

/** Upsert to the new route; delete from the old route when a request goes away or changes owners. */
export function inboxChanges(last: ReadonlyMap<string, InboxLine>, rows: readonly InboxRoute[]): ChangeInput[] {
  const lines: ChangeInput[] = [], present = new Set<string>();
  const routed = (agentId?: string, requester?: string, secretOwner?: string | null) => ({
    ...(agentId !== undefined ? { assigneeId: agentId } : {}), ...(requester !== undefined ? { requester } : {}),
    ...(secretOwner !== undefined ? { secretOwner } : {}),
  });
  for (const row of rows) {
    if (present.has(row.id)) continue;
    present.add(row.id);
    const before = last.get(row.id);
    const moved = before !== undefined && (before.assigneeId !== row.agentId || before.requester !== row.requester || before.secretOwner !== row.secretOwner);
    if (moved && before.op === "upsert" && before.secretOwner !== undefined) {
      lines.push({ type: "inbox", id: row.id, op: "delete", ...routed(before.assigneeId, before.requester, before.secretOwner) });
    }
    if (before === undefined || before.op === "delete" || moved) lines.push({ type: "inbox", id: row.id, op: "upsert", ...routed(row.agentId, row.requester, row.secretOwner) });
  }
  for (const [id, line] of last) if (line.op !== "delete" && !present.has(id)) lines.push({ type: "inbox", id, op: "delete", ...routed(line.assigneeId, line.requester, line.secretOwner) });
  return lines;
}

/** What the change record keeps of what waits on people: the item's id and how it is routed (visibility.ts). Never its words. */
export function inboxRouting(found: Awaited<ReturnType<DecisionAccess["inbox"]>>, ownerOfSecret?: (request: SecretRequest) => string | undefined): InboxRoute[] {
  const approvals = new Map(found.approvals.map(item => [item.id, item.agentId]));
  const drafts = new Map(found.drafts.map(draft => [draft.id, draft.agentId]));
  const tasks = new Map(found.tasks.map(task => [task.id, task]));
  const secrets = new Map(found.secrets.map(request => [secretRefOf(request), request]));
  const rows: InboxRoute[] = [];
  for (const item of found.items) {
    if (item.reply !== undefined || (!isDecision(item) && item.urgent !== true)) continue; // Replies use their owner route, not the general projection.
    const task = tasks.get(item.ref);
    const agentId = item.kind === "approval" ? approvals.get(item.ref) : item.kind === "outbox" ? drafts.get(item.ref)
      : item.answer?.agentId ?? task?.assigneeId ?? (item.kind === "paused" || item.kind === "secret" ? item.agentId ?? item.ref : undefined);
    const id = itemIdOf(item);
    if (item.kind === "secret" && ownerOfSecret !== undefined) {
      const request = secrets.get(item.ref);
      if (request !== undefined) rows.push({ id, agentId: request.agentId, secretOwner: ownerOfSecret(request) ?? null });
      continue;
    }
    rows.push({ id, ...(agentId !== undefined ? { agentId } : task !== undefined ? { requester: task.requester } : {}) });
  }
  return rows;
}
