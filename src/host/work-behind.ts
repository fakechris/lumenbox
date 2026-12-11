/**
 * One answer to "is anything going to finish this", for every recovery that asks (INV-2852).
 *
 * A start has three recoveries for one piece of work: the turn ledger continues the turn, the
 * delivery book sends the reply that is owed, and the rescue reopens a task nobody is working on.
 * Each used to read its own evidence. The reply sweep read the turn ledger alone, and a turn being
 * continued is, for a moment, in no ledger at all: its old record is closed as soon as the
 * continuation is queued, and the new one is written when that turn begins. A sweep in that moment
 * found nothing working, took the words the interrupted turn had written before it stopped for the
 * answer, sent them and closed the delivery; the real answer then had nothing left to carry it.
 *
 * So the evidence is gathered in one place and all three read it: a turn open in the ledger, a turn
 * in flight on the bus, a message queued for the conversation, a command the turn started that
 * still runs, and a reply still owed. A task is in hand while any of them holds. A reply waits for
 * its turn only: open, in flight, or queued as a continuation — not for an unrelated message queued
 * behind it, which on a paused agent could wait for a person while an answer already written sat unsent.
 */
import { replyExecutionKey } from "./delivery-recovery.ts";
import { MAIN_CONVERSATION_ID } from "./resume.ts";
import type { WorkBehind } from "./rescue.ts";

type OpenTurn = ReturnType<WorkBehind["openTurns"]>[number];

/** Where the evidence is read from: the turn ledger, the bus, the job watch and the delivery book. */
export interface BehindSources {
  /** Turns that began and have not ended, forks included. */
  openTurns: () => readonly OpenTurn[];
  bus: {
    isActive: (agentId: string, conversation: string) => boolean;
    queuedCount: (agentId: string, conversation: string) => number;
    snapshot: () => { running: readonly { agentId: string; conversation: string }[]; queued: readonly { agentId: string; message: { conversation?: string; resumeOf?: unknown } }[] };
  };
  /** Commands a turn in this conversation started that have not ended. */
  openJobs: (agentId: string, conversation: string) => number;
  owed: WorkBehind["owed"];
}

export interface InHand {
  /** For a task: the rescue's question (rescue.ts `willBeFinished`). */
  behind: WorkBehind;
  /** For a reply: whether a turn of this conversation is open, in flight or queued to be continued, so its answer is still being written. */
  turn: (agentId: string, conversation?: string) => boolean;
  /** `turn` for every conversation at once, from one reading of the ledger: the keys of `replyExecutionKey`. */
  turns: () => ReadonlySet<string>;
}

export function inHandOf(sources: BehindSources): InHand {
  const turns = (): ReadonlySet<string> => {
    const { running, queued } = sources.bus.snapshot();
    return new Set([
      ...sources.openTurns().map(turn => replyExecutionKey(turn.agentId, turn.conversation ?? MAIN_CONVERSATION_ID)),
      ...running.map(turn => replyExecutionKey(turn.agentId, turn.conversation)),
      ...queued.filter(row => row.message.resumeOf !== undefined).map(row => replyExecutionKey(row.agentId, row.message.conversation ?? MAIN_CONVERSATION_ID)),
    ]);
  };
  return {
    behind: {
      openTurns: sources.openTurns,
      working: (agentId, conversation) => sources.bus.isActive(agentId, conversation) || sources.bus.queuedCount(agentId, conversation) > 0 || sources.openJobs(agentId, conversation) > 0,
      owed: sources.owed,
    },
    turn: (agentId, conversation = MAIN_CONVERSATION_ID) => turns().has(replyExecutionKey(agentId, conversation)),
    turns,
  };
}
