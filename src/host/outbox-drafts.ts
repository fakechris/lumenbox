/**
 * The Outbox (INV-1739): what an agent wants to say or do outside the box, held for a person.
 *
 * An L4 task does most of its work alone, and every step that reaches someone else waits for the
 * person (autonomy-level.ts). A gated tool call already waits on its consent card and goes on once
 * it is allowed. A message did not: an agent that had written the words could only put them in its
 * answer and stop, and after a "yes" somebody had to wake it again and tell it to send. So a draft
 * is its own record — the kind of step, who it is for, the words, the background and the agent's
 * case — and the person's answer finishes it:
 *
 *   - **approve** — the host delivers it (a message to a chat it can reach) and the result is
 *     written here and on the task; the agent is woken and told, and carries on.
 *   - **edit and approve** — the same, with the person's words; the record keeps that they changed.
 *   - **reject** — nothing goes; the reason reaches the agent's next turn.
 *
 * A draft nobody answered is neither (INV-2849, INV-2928): its consent record **expired**, or was **withdrawn**
 * with the work it belonged to. Nothing goes, and the record and the agent are told exactly that — an hour of
 * nobody looking used to be written "rejected by a person in the chat", and the agent told its words were refused.
 *
 * The decision itself is the policy gate's (policy.ts `requestConfirmation`): one consent record
 * per draft, so the card, the chat push, the Feishu buttons, the expiry and the audit are
 * the ones every other approval has. This file keeps what the gate does not — the draft, who
 * decided, and what happened to it. Not to be confused with outbox.ts, the receipts of what the
 * host has sent: an approved message is handed to that, under the purpose `draft`, and the
 * delivery gate (outbound.ts) lets it through only once it is approved here.
 *
 * Append-only and replayed; a record, never compacted.
 */

import type {WorkStamp} from "../agents/work-attention.ts";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import { type ApprovalEnding, unreachable } from "./approval-ending.ts";
import { appendLineDurably, type LedgerKind } from "./jsonl.ts";
import type { RoutineOutboundDeclaration } from "./routine-grants.ts";

export const LEDGER_KIND: LedgerKind = "record";

export const OUTBOX_FILE = "outbox-drafts.jsonl";

/** How long after its approval an interrupted delivery is still taken up again at a start; later than that it is not sent. */
export const DRAFT_RESUME_MS = 60 * 60_000;

export const DRAFT_KINDS = ["message", "publish", "submit", "email", "other"] as const;
export type DraftKind = (typeof DRAFT_KINDS)[number];

export type DraftRoutineReason = "no_grant" | "hash_mismatch" | "target_not_declared" | "policy_ask";

/** Host-verified routine metadata attached when a routine outbound send is intercepted into Outbox (INV-2960). */
export interface DraftRoutine {
  slug: string;
  boxId?: string;
  contentHash: string;
  declaration: RoutineOutboundDeclaration;
  reason: DraftRoutineReason;
  expectedHash?: string;
}

export interface Delivery {
  delivered: boolean;
  uncertain?: true;
  /** The independent transport record used to repair a lost confirmation. */
  receipt?: string;
  /** The chat it went to, when it went. */
  where?: string;
  /** Why it did not go, or what the door said. */
  detail?: string;
  at: string;
}

export interface Draft {
  id: string;
  agentId: string;
  principalId?: string; personId?: string; // who the asking turn ran for (turn-principal.ts `askedBy`)
  agentName: string;
  conversation: string;
  taskId?: string;
  work?: WorkStamp;
  level?: number;
  kind: DraftKind;
  /** Who or where it is for, as the agent named it: a chat key, "here", a person, a site. */
  target: string;
  /** The words, or the command; after an edit, the person's. */
  body: string;
  background?: string;
  /** The agent's one-line case for sending it. */
  why: string;
  /** The consent record the person answers (policy.ts). */
  approvalId: string;
  createdAt: string;
  /** `expired`: nobody answered in the time it could wait. `withdrawn`: what it was for ended first. Neither is a person's answer. */
  status: "waiting" | "approved" | "rejected" | "expired" | "withdrawn";
  seenAt?: string;
  decidedAt?: string;
  decidedBy?: string;
  reason?: string;
  /** The person changed the words before approving. */
  edited?: boolean;
  delivery?: Delivery;
  /** Present when the host intercepted an unapproved or modified routine outbound send (INV-2960). */
  routine?: DraftRoutine;
}

type Line =
  | { event: "drafted"; draft: Omit<Draft, "status"> }
  | { event: "decided"; id: string; decision: "approved" | "rejected" | "expired" | "withdrawn"; by: string; at: string; reason?: string; body?: string }
  | { event: "seen"; id: string; at: string; by: string }
  | { event: "delivered"; id: string; delivery: Delivery };

/** What the host does with an answered draft: carry it, tell the agent, note it on the task. */
export interface OutboxWorld {
  /** Where a draft can be delivered by the host itself; undefined when it cannot be (another kind, an unknown target). */
  chatFor: (draft: Draft) => string | undefined;
  /** Carries it. An answer of "not delivered" is final: nothing is left that could still send it (outbox-carry.ts). */
  deliver: (draft: Draft, chatKey: string) => Promise<{ delivered: boolean; uncertain?: true; detail?: string }>;
  sentReceipt?: (draft: Draft) => string | undefined;
  /** The draft is reported as not sent without being tried: whatever could still send it is taken back. */
  unsent?: (draft: Draft) => void;
  tell: (agentId: string, conversation: string, text: string, work?:WorkStamp) => void;
  note?: (taskId: string, text: string, work?:WorkStamp) => void;
  log?: (line: string) => void;
}

/**
 * The longest reason a rejection may carry, in characters as JSON Schema counts them (code points):
 * the one limit the client API declares, the page enforces and the draft keeps whole (INV-3248).
 */
export const REJECT_REASON_MAX = 1000;

export type Decision =
  | { decision: "approve" }
  | { decision: "edit"; body: string }
  | { decision: "reject"; reason: string };

export type DecideRefusal = "unknown" | "settled" | "empty-body" | "no-reason" | "long-reason";

export function missedRoutineSend(draft: Draft): boolean {
  return !!draft.routine && !draft.seenAt && ((draft.status === "expired" && !draft.delivery) ||
    (draft.status === "approved" && draft.delivery?.delivered === false));
}

export class OutboxDrafts {
  private world: OutboxWorld | undefined;

  constructor(private readonly path: string, private readonly now: () => Date = () => new Date()) {}

  /** The host's hands, given once the doors exist; until then an answered draft is recorded and waits to be told. */
  connect(world: OutboxWorld): void {
    this.world = world;
  }

  newId(): string {
    return `ob-${randomBytes(4).toString("hex")}`;
  }

  /** Writes a draft down; it waits until its consent record is answered. */
  record(draft: Omit<Draft, "status" | "createdAt">): Draft {
    const kept: Omit<Draft, "status"> = { ...draft, body: draft.routine ? draft.body : draft.body.slice(0, 8000), why: draft.why.slice(0, 300), createdAt: this.now().toISOString() };
    this.append({ event: "drafted", draft: kept });
    return { ...kept, status: "waiting" };
  }

  get(id: string): Draft | undefined {
    return this.replay().get(id);
  }

  byApproval(approvalId: string): Draft | undefined {
    return [...this.replay().values()].find(draft => draft.approvalId === approvalId);
  }

  /** Every draft still waiting for a person, oldest first. */
  waiting(): Draft[] {
    return this.list().filter(draft => draft.status === "waiting");
  }

  /** This is an informational receipt. It never reopens consent or dispatches the draft. */
  attention(): Draft[] {
    return this.list().filter(draft => draft.status === "waiting" || missedRoutineSend(draft));
  }

  acknowledge(id: string, by: string): boolean {
    const draft = this.get(id);
    if (!draft || !missedRoutineSend(draft)) return false;
    this.append({ event: "seen", id, by, at: this.now().toISOString() });
    return true;
  }

  /** Finds an existing waiting routine outbound draft matching the same target, body, sandbox and version hash (INV-2816 dedup). */
  waitingRoutine(
    agentId: string,
    slug: string,
    declaration: RoutineOutboundDeclaration,
    contentHash: string, body: string, boxId?: string
  ): Draft | undefined {
    return this.waiting().find(
      draft =>
        draft.agentId === agentId && draft.body === body && draft.routine?.boxId === boxId &&
        draft.routine !== undefined &&
        draft.routine.slug === slug &&
        draft.routine.contentHash === contentHash &&
        draft.routine.declaration.action === declaration.action &&
        draft.routine.declaration.channel === declaration.channel &&
        draft.routine.declaration.target === declaration.target
    );
  }

  list(): Draft[] {
    return [...this.replay().values()].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }

  /**
   * A person's answer from the Outbox, written before the consent record is settled so the
   * reason and the edited words are on file when the agent is told. Refused for a draft that is
   * not waiting, an edit with no words, and a rejection with no reason or one over REJECT_REASON_MAX.
   */
  decide(id: string, answer: Decision, by: string): { ok: true; draft: Draft } | { ok: false; why: DecideRefusal } {
    const draft = this.get(id);
    if (draft === undefined) return { ok: false, why: "unknown" };
    if (draft.status !== "waiting") return { ok: false, why: "settled" };
    if (answer.decision === "edit" && answer.body.trim() === "") return { ok: false, why: "empty-body" };
    if (answer.decision === "reject" && answer.reason.trim() === "") return { ok: false, why: "no-reason" };
    if (answer.decision === "reject" && [...answer.reason.trim()].length > REJECT_REASON_MAX) return { ok: false, why: "long-reason" };
    this.append({
      event: "decided", id, by, at: this.now().toISOString(),
      decision: answer.decision === "reject" ? "rejected" : "approved",
      ...(answer.decision === "reject" ? { reason: answer.reason.trim() } : {}),
      ...(answer.decision === "edit" && answer.body !== draft.body ? { body: draft.routine ? answer.body : answer.body.slice(0, 8000) } : {}),
    });
    return { ok: true, draft: this.get(id)! };
  }

  /**
   * The consent record ended (the gate's settlement, approval-ending.ts) — answered from the Outbox, a chat card
   * or a word in the chat, expired, or withdrawn. A draft that was not answered in the Outbox gets what happened
   * written here, as what it was; then it is finished: delivered and reported, the refusal and its reason
   * reported, or the agent told that nobody answered. A withdrawn draft's agent is told nothing: what it was
   * for has ended.
   */
  async settled(approvalId: string, ending: ApprovalEnding): Promise<Draft | undefined> {
    let draft = this.byApproval(approvalId);
    if (draft === undefined || draft.delivery !== undefined) return draft;
    if (draft.status === "waiting") {
      this.append({ event: "decided", id: draft.id, at: this.now().toISOString(), ...decidedBy(ending) });
      draft = this.get(draft.id)!;
    }
    const world = this.world;
    if (world === undefined) return draft;
    if (draft.status === "rejected") {
      world.tell(draft.agentId, draft.conversation, rejectedText(draft),draft.work);
      if (draft.taskId !== undefined) world.note?.(draft.taskId, `Outbox ${draft.id}: ${draft.kind} to ${draft.target} refused by ${draft.decidedBy ?? "a person"} — ${draft.reason ?? "no reason given"}`);
      return draft;
    }
    if (draft.status === "expired" || draft.status === "withdrawn") {
      if (draft.status === "expired") world.tell(draft.agentId, draft.conversation, expiredText(draft), draft.work);
      if (draft.taskId !== undefined) world.note?.(draft.taskId, `Outbox ${draft.id}: ${draft.kind} to ${draft.target} ${draft.status === "expired" ? "expired — nobody answered in time" : "withdrawn before anyone answered"}; nothing was sent`);
      return draft;
    }
    const chat = world.chatFor(draft);
    if (chat === undefined) {
      if (draft.routine) return this.carry(draft, draft.target, world, "No host channel for this routine target.");
      world.tell(draft.agentId, draft.conversation, approvedToDoText(draft),draft.work);
      if (draft.taskId !== undefined) world.note?.(draft.taskId, `Outbox ${draft.id}: ${draft.kind} to ${draft.target} approved by ${draft.decidedBy ?? "a person"}${draft.edited === true ? " (edited)" : ""}; the agent carries it out`);
      return draft;
    }
    return this.carry(draft, chat, world);
  }

  /**
   * After a start: an approved draft the host was carrying when the process stopped has no delivery on file, and
   * nothing else owns it (INV-2849). One approved within `DRAFT_RESUME_MS` is carried again — the receipt it was sent
   * under is the same one, so a send that already went is not repeated — and its agent told what came of it. An older
   * one is not sent late: its agent is told it was interrupted, and nothing is left that could still send it. A draft
   * the agent itself carries out is not the host's to resume. The ids it finished.
   */
  async resumeApproved(): Promise<string[]> {
    const world = this.world;
    if (world === undefined) return [];
    const finished: string[] = [];
    for (const draft of this.list()) {
      if (draft.status !== "approved" || (draft.delivery && !draft.delivery.uncertain)) continue;
      // Evidence can arrive after a failed carry. Never ask the current route to send it again.
      const receipt = world.sentReceipt?.(draft);
      if (receipt) {
        this.recordDelivery(draft, draft.target, world, { delivered: true, receipt });
        finished.push(draft.id);
        continue;
      }
      if (draft.delivery) continue;
      const chat = world.chatFor(draft);
      if (chat === undefined) {
        if (draft.routine) { await this.carry(draft, draft.target, world, "No host channel for this routine target."); finished.push(draft.id); }
        continue;
      }
      const waited = this.now().getTime() - Date.parse(draft.decidedAt ?? draft.createdAt);
      const stale = waited > DRAFT_RESUME_MS ? `its delivery was interrupted by a restart ${Math.round(waited / 3_600_000)} h ago and is not taken up again this late` : undefined;
      await this.carry(draft, chat, world, stale);
      finished.push(draft.id);
    }
    return finished;
  }

  /** Carries an approved draft to its chat, writes down what came of it, and tells its agent and its task. `instead`: why it is not sent at all. */
  private async carry(draft: Draft, chat: string, world: OutboxWorld, instead?: string): Promise<Draft> {
    let result: { delivered: boolean; uncertain?: true; detail?: string };
    try {
      result = instead === undefined ? await world.deliver(draft, chat) : { delivered: false, detail: instead };
      if (instead !== undefined) world.unsent?.(draft);
    } catch (error) {
      result = { delivered: false, uncertain: true, detail: error instanceof Error ? error.message : String(error) };
    }
    const receipt = result.uncertain ? world.sentReceipt?.(draft) : undefined;
    return this.recordDelivery(draft, chat, world, receipt ? { delivered: true, receipt } : result);
  }

  private recordDelivery(draft: Draft, chat: string, world: OutboxWorld, result: Omit<Delivery, "at" | "where">): Draft {
    const delivery: Delivery = { delivered: result.delivered, ...(result.receipt ? { receipt: result.receipt } : {}),
       ...(result.uncertain ? { uncertain: true } : {}), ...(result.delivered ? { where: chat } : {}), ...(result.detail !== undefined ? { detail: result.detail.slice(0, 300) } : {}), at: this.now().toISOString() };
    this.append({ event: "delivered", id: draft.id, delivery });
    draft = this.get(draft.id)!;
    const status = delivery.uncertain ? "delivery unconfirmed" : "not delivered";
    world.log?.(`outbox ${draft.id}: ${delivery.delivered ? `delivered to ${chat}` : `${status} — ${delivery.detail ?? "no reason"}`}`);
    world.tell(draft.agentId, draft.conversation, deliveredText(draft),draft.work);
    if (draft.taskId !== undefined) world.note?.(draft.taskId, delivery.delivered
      ? `Outbox ${draft.id}: sent to ${chat}${draft.edited === true ? " as edited by " : ", approved by "}${draft.decidedBy ?? "a person"}` : `Outbox ${draft.id}: approved, but ${status} — ${delivery.detail ?? "no reason"}`);
    return draft;
  }

  private replay(): Map<string, Draft> {
    const drafts = new Map<string, Draft>();
    if (!existsSync(this.path)) return drafts;
    for (const raw of readFileSync(this.path, "utf8").split("\n")) {
      if (raw.trim() === "") continue;
      let line: Line;
      try {
        line = JSON.parse(raw) as Line;
      } catch {
        continue; // a torn last line is what a crash leaves
      }
      if (line.event === "drafted") { drafts.set(line.draft.id, { ...line.draft, status: "waiting" }); continue; }
      const draft = drafts.get(line.id);
      if (draft === undefined) continue;
      if (line.event === "decided") {
        if (draft.status !== "waiting") continue; // the first answer stands
        Object.assign(draft, { status: line.decision, decidedAt: line.at, decidedBy: line.by }, line.reason !== undefined ? { reason: line.reason } : {}, line.body !== undefined ? { body: line.body, edited: true } : {});
      } else if (line.event === "seen") draft.seenAt = line.at;
      else draft.delivery = line.delivery;
    }
    return drafts;
  }

  private append(line: Line): void {
    mkdirSync(dirname(this.path), { recursive: true }); // on the first draft, not at construction: a host that never drafts writes nothing
    appendLineDurably(this.path, JSON.stringify(line));
  }
}

/** How the consent card words a draft: the host's phrase, then the agent's words verbatim. */
export function draftDescription(draft: Pick<Draft, "id" | "kind" | "target" | "body">): string {
  return `Outbox ${draft.id} — ${draft.kind} to ${draft.target}:\n\n${draft.body}`;
}

/** Where a message goes when the host carries it: a chat key a door can send to, or this conversation's chat for "here". */
export function chatTarget(draft: Pick<Draft, "kind" | "target" | "conversation">, doors: { canSend: (chatKey: string) => boolean; chatOf: (conversation: string) => string | undefined }): string | undefined {
  if (draft.kind !== "message") return undefined;
  const target = draft.target.trim();
  if (/^(here|this chat|this conversation|当前会话|这里)$/i.test(target) || target === "") return doors.chatOf(draft.conversation);
  return doors.canSend(target) ? target : undefined;
}

/** The line a consent record's ending writes on a draft nobody answered in the Outbox. Only a person's answer is signed by a person. */
function decidedBy(ending: ApprovalEnding): { decision: Exclude<Draft["status"], "waiting">; by: string; reason?: string } {
  switch (ending.how) {
    case "allowed":
      return { decision: "approved", by: "a person in the chat" };
    case "refused":
      return { decision: "rejected", by: "a person in the chat", reason: ending.reason ?? "refused from the chat; no reason was given" };
    case "expired":
      return { decision: "expired", by: ending.by, reason: ending.reason ?? "nobody answered in time" };
    case "withdrawn":
      return { decision: "withdrawn", by: ending.by, reason: ending.reason ?? ending.why };
    default:
      return unreachable(ending);
  }
}

function expiredText(draft: Draft): string {
  return (
    `[Outbox ${draft.id}: nobody answered your ${draft.kind} to ${draft.target} in the time it could wait, so it expired. ` +
    `Nothing was sent, and nobody refused it. If it still needs to go, draft it again; otherwise say on the task that it was not sent.]`
  );
}

function rejectedText(draft: Draft): string {
  return `[Outbox ${draft.id}: ${draft.decidedBy ?? "the person"} refused your ${draft.kind} to ${draft.target}. Their reason: "${draft.reason ?? "none given"}". Nothing was sent. Do not send it again as it was; act on the reason — revise and draft again, or say what cannot be done.]`;
}

function approvedToDoText(draft: Draft): string {
  return `[Outbox ${draft.id}: ${draft.decidedBy ?? "the person"} approved your ${draft.kind} to ${draft.target}${draft.edited === true ? ", with their own changes" : ""}. The host has no door to carry it, so do it now with exactly these words:\n\n${draft.body}\n\nThen carry on with the task.]`;
}

function deliveredText(draft: Draft): string {
  if ((draft.routine || draft.delivery?.uncertain) && draft.delivery?.delivered !== true) return "[Outbox " + draft.id + ": delivery unconfirmed. Check the original destination before retrying. Do not switch senders.]";
  if (draft.delivery?.delivered !== true) return `[Outbox ${draft.id}: approved by ${draft.decidedBy ?? "the person"}, but it could not be delivered — ${draft.delivery?.detail ?? "no reason given"}. Nothing was sent. Say so on the task, or find another way to reach ${draft.target}.]`;
  return `[Outbox ${draft.id}: ${draft.decidedBy ?? "the person"} approved your message${draft.edited === true ? " after changing it — the words sent were theirs" : ""}, and it was delivered to ${draft.delivery.where}. It is on the task's record. Do not send it again; carry on with the task.]${draft.edited === true ? `\n\nWhat was sent:\n${draft.body}` : ""}`;
}

/** Only a configured channel with a send operation can carry a host draft. */
export function draftChatFor(channels: { adapterFor(key: string): { sendToChat?: unknown } | undefined },
  conversations: { chatKeyFor(conversation: string): string | undefined }) {
  return (draft: Draft) => chatTarget(draft, {
    canSend: key => channels.adapterFor(key)?.sendToChat !== undefined,
    chatOf: conversation => conversations.chatKeyFor(conversation),
  });
}
