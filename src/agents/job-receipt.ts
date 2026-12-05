import type { InboundMessage } from "./admitted-message.ts";
import type { Inbox } from "./inbox.ts";
import { clampMessage } from "./registry.ts";
import type { WorkStamp } from "./work-attention.ts";

export interface JobReceipt {
  jobId: string;
  note: string;
}

export function sameJobWork(a?: WorkStamp, b?: WorkStamp): boolean {
  return a?.id === b?.id && a?.generation === b?.generation && a?.epoch === b?.epoch;
}

/** Several ends that woke within one window, as one message. */
export function mergedEndsNote(notes: readonly string[]): string {
  if (notes.length === 1) return notes[0]!;
  return `[${notes.length} commands you started earlier ended within a few seconds of each other; all of them follow.]\n\n` + notes.join("\n\n---\n\n");
}

export interface JobBatch {
  receipts: JobReceipt[];
  work?: WorkStamp;
}

/** Withdraw a single receipt from a pending host batch, preserving the rest across replay. */
export function withdrawReceipt(pending: Map<string, InboundMessage[]>, inbox: Inbox<InboundMessage> | undefined,
  agentId: string, conversation: string, jobId: string, work: WorkStamp | undefined, textLimit: number): void {
  const queue = pending.get(agentId);
  if (!queue) return;
  for (const message of [...queue]) {
    const batch = message.jobBatch;
    if (message.origin !== "host:jobs" || message.conversation !== conversation || !batch || !sameJobWork(batch.work, work)) continue;
    const receipts = batch.receipts.filter(receipt => receipt.jobId !== jobId);
    if (receipts.length === batch.receipts.length) continue;
    if (!receipts.length) {
      if (message.admission !== undefined && !inbox?.drop(message.admission)) throw Error("Cannot withdraw pending job receipt");
      queue.splice(queue.indexOf(message), 1);
    } else {
      const text = clampMessage(mergedEndsNote(receipts.map(receipt => receipt.note)), textLimit);
      const updated = { ...message, text, jobBatch: { ...batch, receipts } };
      if (message.admission !== undefined) inbox?.revise(message.admission, agentId, updated, message.receivedAt);
      queue[queue.indexOf(message)] = updated;
    }
  }
  if (!queue.length) pending.delete(agentId);
}
