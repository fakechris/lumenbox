/**
 * A colleague's result for a request that was set aside before it came back (INV-3482).
 *
 * Focus says what a conversation is on now; identity says whose a result is; authority says what may be done. The result
 * is the request's, so it is kept under it: a notice of that request, written where the request reads it when it is taken
 * up again. The host carries it, as it carries every notice of a request, and says whose result it is (in its first line)
 * and which delegations it ends (`settles`): in the sender's own voice it would open a turn in the conversation the owner keeps with that
 * colleague, where the request would never read it. It gives nothing to act with: no work to run under, no tools, nothing
 * to steer, and it is not answered back. Its id is minted by the bus, as for every message that came through no door.
 *
 * Three things a member's message can be, taken in this order by the bus: the result of work already asked for, which is
 * kept; otherwise a new delegation or a new wait, which is checked as one. And a result counts as received when it has been
 * kept, not before: it is written to the inbox first and its delegations are settled after, and a message found in the inbox
 * at start settles its own again, so a process that ended between the two leaves neither a lost result nor a debt nobody can pay.
 */
import type { InboundMessage } from "./admitted-message.ts";
import type { WorkAttention, WorkReturning, WorkStamp } from "./work-attention.ts";

/** What the owner reads: whose word it is — the result, or that the colleague's turn ended without one — and that it belongs to the request set aside, before the result itself. */
export const lateResultText = (fromName: string, text: string): string =>
  `From ${fromName}, for a request of yours that was set aside before this came back. It is kept with that request, for when you take it up again; nothing is asked of you now.\n\n${text}`;

export function lateResult(request: WorkStamp, id: string, system: string, settles: NonNullable<InboundMessage["settles"]>, fromName: string, text: string): InboundMessage {
  return {
    execution: { kind: "host", source: "notice" }, admissionKind: "host", noticeOf: request.id, settles, toolScope: [], steerable: false, relayed: true,
    conversation: request.conversation, id, fromId: system, fromName: system, text: lateResultText(fromName, text), priority: false,
    receivedAt: new Date().toISOString(),
  };
}

/** What a sender is queued when the turn its message reached did not finish: under the request it sent for, when there is one. */
function unfinishedMessage(id: string, system: string, text: string, work?: WorkStamp, settles?: InboundMessage["settles"]): InboundMessage {
  return {
    ...(work ? { execution: { kind: "derived", source: "work", id: work.id } as const } : { execution: { kind: "host", source: "notice" } as const, toolScope: [], steerable: false }),
    ...(work ? { work, conversation: work.conversation } : {}), ...(settles ? { settles } : {}),
    id, fromId: system, fromName: system, text, priority: false, receivedAt: new Date().toISOString(),
  };
}

/**
 * The scope a result travels with, read at the request as it is now. A member answers under the stamp it was asked with, and
 * what it sends back carries the chain it was asked through, stamped the same; the request may have been taken up again
 * since, at a later generation. The result is the request's, so its chain is read at the request's generation: the same
 * request, the same participants, the same tools, and no stamp from before that would refuse the owner its own result.
 */
export function atRequest(scope: NonNullable<InboundMessage["childScope"]>, work: WorkStamp): NonNullable<InboundMessage["childScope"]> {
  const held = scope.lineage?.work;
  return held && held.id === work.id && held.owner === work.owner && held.conversation === work.conversation && held.epoch === work.epoch
    ? { ...scope, lineage: { ...scope.lineage!, work } } : scope;
}

/**
 * What `sender` is queued when the turn its messages reached did not finish. The delegations that turn was answering (`back`)
 * end with it, failed or cut short; for a request set aside meanwhile the note is kept under it, as the result would have been.
 */
export function unfinishedFor(back: WorkReturning | undefined, id: string, system: string, sender: string, fromName: string, note: string, work: WorkStamp | undefined, stopped: boolean): InboundMessage {
  const settles = back && { ...back.settles, why: stopped ? "interrupted" as const : "failed" as const };
  return back?.aside && back.work.owner === sender ? lateResult(back.work, id, system, settles!, fromName, note) : unfinishedMessage(id, system, note, back?.work ?? work, settles);
}

/** What a host note keeps when it becomes a notice of a request set aside: what it is found by and how long it may be. Nothing that lets it act. */
export function noticeOptions(noticeOf: string, options?: { forkReceipt?: string; maxTextLength?: number }): { noticeOf: string; forkReceipt?: string; maxTextLength?: number } {
  return {
    noticeOf, ...(options?.forkReceipt ? { forkReceipt: options.forkReceipt } : {}),
    ...(options?.maxTextLength !== undefined ? { maxTextLength: options.maxTextLength } : {}),
  };
}

/**
 * A result the host has kept, met again in its queue after the request it belongs to moved on (docs/134). Whose it is was
 * decided when it was kept and does not lapse with the focus or the generation: while the request stands (`back`) the result
 * stays, read at the request as it is now. With the focus, under the request's present stamp; set aside, as a notice of the
 * request with nothing to act with — the same two readings a result gets when it arrives. Undefined when the request is gone.
 */
export function keptResult<T extends InboundMessage>(message: T, attention: Pick<WorkAttention, "arriving">, owner: string, system: string): T | undefined {
  const back = message.work && (message.forkReceipt || message.settles || message.jobBatch) ? attention.arriving(message.work, owner, message.work.conversation) : undefined;
  if (!back) return undefined;
  if (message.jobBatch) message = { ...message, jobBatch: { ...message.jobBatch, work: back.work } }; // a command's end names its jobs; they stay the request's
  if (!back.aside) return { ...message, work: back.work, ...(message.childScope ? { childScope: atRequest(message.childScope, back.work) } : {}) };
  const rest = { ...message };
  delete rest.work; delete rest.childScope; delete rest.asked;
  return message.settles && message.fromId !== system
    ? { ...rest, ...lateResult(back.work, message.id, system, message.settles, message.fromName, message.text), receivedAt: message.receivedAt }
    : { ...rest, execution: { kind: "host", source: "notice" }, toolScope: [], steerable: false, noticeOf: back.work.id };
}
