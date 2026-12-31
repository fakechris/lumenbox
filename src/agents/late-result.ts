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
import type { Inbox } from "./inbox.ts";
import type { AgentRegistry } from "./registry.ts";
import { SYSTEM_SENDER } from "./senders.ts";
import { noticeHistory, type WorkAttention, type WorkReturning, type WorkStamp } from "./work-attention.ts";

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
export function unfinishedFor(back: WorkReturning | undefined, id: string, system: string, sender: string, fromName: string, note: string, work: WorkStamp | undefined, stopped: boolean | "ended"): InboundMessage {
  const settles = back && { ...back.settles, why: stopped === "ended" ? "ended" as const : stopped ? "interrupted" as const : "failed" as const };
  return back?.aside && back.work.owner === sender ? lateResult(back.work, id, system, settles!, fromName, note) : unfinishedMessage(id, system, note, back?.work ?? work, settles);
}

/** What the host writes after a notice it kept for a request set aside: the turn that kept it ran nobody, and its record says so. */
export const NOTICE_KEPT = "(Kept with the request it belongs to, for when that is taken up again. Nobody was run for it.)";

/**
 * Whether a turn was opened only by notices of requests that are set aside now, and so ends here (INV-3529). What came back
 * for such a request is that request's to keep and asks nothing of anybody. The turn's opener has already written it where the
 * request reads it when it is taken up again; this adds the host's line that it was kept, and the caller ends the turn before
 * any model call: a reply to it would be one nobody asked for, in a conversation that is on something else, and keeping a
 * result must not be a way of running somebody. A notice of a request that has the focus again is read by a turn as before.
 */
export function noticeKept(registry: AgentRegistry, focus: WorkAttention | undefined, agent: string, conversation: string, inbound: readonly InboundMessage[], turn: object): boolean {
  if (inbound.length === 0 || !inbound.every(message => message.noticeOf !== undefined && focus?.noteOf(message.noticeOf, agent, conversation)?.aside === true)) return false;
  noticeHistory(registry, focus, agent, conversation, inbound[0]!.noticeOf).appendTranscript(agent, { role: "assistant", text: NOTICE_KEPT, at: new Date().toISOString(), host: true, ...turn }, conversation);
  return true;
}

/**
 * What becomes of a queued message once its work no longer lets `agent` act: asked by the queue's cleanup, which runs whenever
 * the focus may have moved. It is dropped, as a message for work that is over or replaced must be. Except what the host carried
 * back to a request's owner — a fork's report, a command's end — while the request had the focus, and which was not read before
 * the person turned to something else. That result is the request's and the request still stands, so it stays: as a notice of
 * it with nothing to act with, exactly what it would have been had it arrived a moment later (INV-3529). A result is what the
 * host issued as one and marked so: a fork's report by its receipt, a command's end by its batch; and a colleague's answer,
 * marked by the delegations of this request it ends. Nothing else
 * queued under the request is kept this way — a fork's opening brief or a steer is an instruction to act, not something that
 * came back, and it goes with the standing it was sent under. Whose it is, is read
 * from the request it carries, not from where it was queued: a fork's command ends in the fork's conversation, and its request
 * is in the owner's, where the notice goes. Only what is the owner's own is moved this way; nothing is passed from one agent
 * to another here. Taken up again before it was read, it is read where it is, at the request as it is now.
 */
export function queuedOnceStale(focus: WorkAttention, agent: string, message: InboundMessage): InboundMessage | undefined {
  const conversation = message.conversation ?? message.work?.conversation ?? "";
  if (message.informational || !message.work || focus.admittedPerson(agent, conversation, message) || focus.valid(message.work, agent)) return message;
  const answer = message.settles?.request === message.work.id ? message.settles : undefined;
  const own = message.jobBatch !== undefined || answer ? focus.noteOf(message.work, agent, message.work.conversation) : undefined;
  if (!own) return undefined;
  // A colleague's answer is kept as one that arrives after the switch is: carried by the host, saying whose word it is (INV-3602).
  if (answer && own.aside) return { ...lateResult(own.work, message.id, SYSTEM_SENDER, answer, message.fromName, message.text), receivedAt: message.receivedAt, ...(message.admission !== undefined ? { admission: message.admission } : {}) };
  if (!own.aside) return { ...message, work: own.work, ...(message.childScope ? { childScope: atRequest(message.childScope, own.work) } : {}) };
  const { work, childScope: _scope, routineRunId: _run, jobBatch: _batch, ...kept } = message;
  return { ...kept, conversation: work.conversation, execution: { kind: "host", source: "notice" }, noticeOf: work.id, toolScope: [], steerable: false };
}

/** The durable record of what the cleanup decided: gone, or kept in the form it has now, so a restart finds the notice and not the message it was. */
export function writtenAs(inbox: Inbox<InboundMessage> | undefined, agent: string, was: InboundMessage, stays: InboundMessage | undefined): InboundMessage[] {
  if (!stays) { inbox?.drop(was.admission); return []; }
  if (stays !== was && was.admission !== undefined) try { inbox?.revise(was.admission, agent, stays, was.receivedAt); } catch { /* not written: it is kept in this process as it is queued */ }
  return [stays];
}

/** What a host note keeps when it becomes a notice of a request set aside: what it is found by and how long it may be. Nothing that lets it act. */
export function noticeOptions(noticeOf: string, options?: { forkReceipt?: string; maxTextLength?: number }): { noticeOf: string; forkReceipt?: string; maxTextLength?: number } {
  return {
    noticeOf, ...(options?.forkReceipt ? { forkReceipt: options.forkReceipt } : {}),
    ...(options?.maxTextLength !== undefined ? { maxTextLength: options.maxTextLength } : {}),
  };
}

/** Discard a redundant wake before it can take ownership of a request (INV-3973). */
export function refreshQueue(queue: readonly InboundMessage[], agent: string, inbox: Inbox<InboundMessage> | undefined,
  focus: WorkAttention | undefined, allowed: (message: InboundMessage) => boolean, spent?: (message: InboundMessage) => boolean): InboundMessage[] {
  return queue.flatMap(message => {
    const stays = !allowed(message) || focus?.cancelledMessage(message) || spent?.(message) ? undefined : focus ? queuedOnceStale(focus, agent, message) : message;
    return writtenAs(inbox, agent, message, stays);
  });
}
