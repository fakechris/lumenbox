/**
 * What `GET /api/attention` answers, from what waits on the reader (decisions.ts): each item with what its work is
 * doing where the reader may read that work, the urgent first, and the stream position the answer is at least as new
 * as (INV-2853). The position is taken by the route before anything is read, because what waits is gathered across an
 * `await`: an event during the reading may or may not be in the answer, so the page applies it again over the answer,
 * which is safe — an ending taken out twice is out, and a list marked as changed is read once more
 * (page-store.ts `storeInstallAttention`).
 */
import { type Attention, type AttentionItem, urgencyOf } from "../host/attention.ts";
import type { Task } from "../host/tasks.ts";

export interface AttentionAnswerDeps {
  position: string;
  who: string;
  task: (ref: string) => Task | undefined;
  mayRead: (task: Task) => boolean;
  reading: (task: Task) => unknown;
  /** Whether the reader may accept this work's result: a reminder about work they cannot says they must sign in as its requester. */
  mayAccept: (task: Task) => boolean;
}

export function attentionAnswer<A extends Attention>(answer: A, deps: AttentionAnswerDeps) {
  const shown = (item: AttentionItem) => {
    const task = deps.task(item.ref);
    const needsRequester = task && item.kind === "nudged" && !deps.mayAccept(task);
    return { ...item, ...(task && deps.mayRead(task) ? { reading: deps.reading(task) } : {}), level: task?.level, ...(needsRequester ? { requesterSignInRequired: true } : {}) };
  };
  const first = (a: AttentionItem, b: AttentionItem) => Number(b.urgent === true) - Number(a.urgent === true) || urgencyOf(a.kind) - urgencyOf(b.kind);
  return { ...answer, position: deps.position, mine: [...answer.mine].sort(first).map(shown), unread: [...answer.unread].sort(first).map(shown), who: deps.who };
}
