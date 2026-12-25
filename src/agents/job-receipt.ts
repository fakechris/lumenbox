import type { InboundMessage } from "./admitted-message.ts";
import type { Admitted, Inbox } from "./inbox.ts";
import { clampMessage, MAIN_CONVERSATION } from "./registry.ts";
import type { WorkStamp } from "./work-attention.ts";

export interface JobReceipt {
  jobId: string;
  note: string;
  /** How it ended, in a few words and nothing of the job's own: no command, no output, no path. What somebody other than its starter may be told. */
  brief?: string;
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

/** Withdraw only this result. During startup an admission may still be on disk awaiting replay. */
export function withdrawReceipt(pending: Map<string, InboundMessage[]>, inbox: Inbox<InboundMessage> | undefined,
  agentId: string, conversation: string, jobId: string, work: WorkStamp | undefined, textLimit: number,
  awaitingReplay: Admitted<InboundMessage>[]): void {
  const queue = pending.get(agentId) ?? [];
  const revise = (message: InboundMessage, seq?: number): InboundMessage | undefined => {
    const batch = message.jobBatch;
    if (message.origin !== "host:jobs" || (message.conversation ?? MAIN_CONVERSATION) !== conversation ||
        !batch || !sameJobWork(batch.work, work)) return message;
    const receipts = batch.receipts.filter(receipt => receipt.jobId !== jobId);
    if (receipts.length === batch.receipts.length) return message;
    if (!receipts.length) {
      if (seq !== undefined && !inbox?.drop(seq)) throw Error("Cannot withdraw pending job receipt");
      return undefined;
    }
    const text = clampMessage(mergedEndsNote(receipts.map(receipt => receipt.note)), textLimit);
    const updated = { ...message, text, jobBatch: { ...batch, receipts } };
    if (seq !== undefined) inbox?.revise(seq, agentId, updated, message.receivedAt);
    return updated;
  };

  const queuedSeqs = new Set(queue.map(message => message.admission));
  for (const item of awaitingReplay) {
    if (item.agentId === agentId && !queuedSeqs.has(item.seq)) revise(item.message, item.seq);
  }
  for (let index = queue.length - 1; index >= 0; index--) {
    const message = queue[index]!;
    const updated = revise(message, message.admission);
    if (updated) queue[index] = updated;
    else queue.splice(index, 1);
  }
  if (!queue.length) pending.delete(agentId);
}
