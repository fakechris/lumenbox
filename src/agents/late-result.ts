/**
 * A colleague's result for a request that was set aside before it came back (INV-3482).
 *
 * Focus says what a conversation is on now; identity says whose a result is; authority says what may be done. The result
 * is the request's, so it is kept under it: a notice of that request, written where the request reads it when it is taken
 * up again. The host carries it, as it carries every notice of a request, and says whose result it is (`resultFrom`, and
 * in its first line): in the sender's own voice it would open a turn in the conversation the owner keeps with that
 * colleague, where the request would never read it. It gives nothing to act with: no work to run under, no tools, nothing
 * to steer, and it is not answered back. Its id is minted by the bus, as for every message that came through no door.
 *
 * Three things a member's message can be, taken in this order by the bus: the result of work already asked for, which is
 * kept; otherwise a new delegation or a new wait, which is checked as one. And a result counts as received when it has been
 * kept, not before: it is written to the inbox first and the debt is cleared after, and a notice found in the inbox at start
 * clears its debt again, so a process that ended between the two leaves neither a lost result nor a debt nobody can pay.
 */
import type { InboundMessage } from "./admitted-message.ts";
import type { WorkStamp } from "./work-attention.ts";

/** What the owner reads: whose word it is — the result, or that the colleague's turn ended without one — and that it belongs to the request set aside, before the result itself. */
export const lateResultText = (fromName: string, text: string): string =>
  `From ${fromName}, for a request of yours that was set aside before this came back. It is kept with that request, for when you take it up again; nothing is asked of you now.\n\n${text}`;

export function lateResult(request: WorkStamp, id: string, system: string, from: string, fromName: string, text: string): InboundMessage {
  return {
    execution: { kind: "host", source: "notice" }, admissionKind: "host", noticeOf: request.id, resultFrom: from, toolScope: [], steerable: false, relayed: true,
    conversation: request.conversation, id, fromId: system, fromName: system, text: lateResultText(fromName, text), priority: false,
    receivedAt: new Date().toISOString(),
  };
}

/** What a sender is queued when the turn its message reached did not finish: under the request it sent for, when there is one. */
export function unfinishedMessage(id: string, system: string, text: string, work?: WorkStamp): InboundMessage {
  return {
    ...(work ? { execution: { kind: "derived", source: "work", id: work.id } as const } : { execution: { kind: "host", source: "notice" } as const, toolScope: [], steerable: false }),
    ...(work ? { work, conversation: work.conversation } : {}),
    id, fromId: system, fromName: system, text, priority: false, receivedAt: new Date().toISOString(),
  };
}

/** What a host note keeps when it becomes a notice of a request set aside: what it is found by and how long it may be. Nothing that lets it act. */
export function noticeOptions(noticeOf: string, options?: { forkReceipt?: string; maxTextLength?: number }): { noticeOf: string; forkReceipt?: string; maxTextLength?: number } {
  return {
    noticeOf, ...(options?.forkReceipt ? { forkReceipt: options.forkReceipt } : {}),
    ...(options?.maxTextLength !== undefined ? { maxTextLength: options.maxTextLength } : {}),
  };
}
