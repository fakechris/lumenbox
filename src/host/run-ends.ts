/**
 * The turns one message set off, with their resumptions, and how they ended (INV-2153, INV-3423): what a routine's
 * result and cost are read from. By the message's id rather than by agent and time, so a neighbouring chat of the same
 * agent that failed meanwhile is not taken for the routine's turn.
 */
import type { TurnOutcome } from "../agents/turn-outcome.ts";

/** One turn's end as a run reads it: the outcome the turn wrote, and the words its line carries. */
export interface RunEnd { how: string; category?: string; modelFailure?: string; outcome?: TurnOutcome }

/** The two kinds of ledger line read here, by the fields read; every other kind is passed over. */
type Line = { id: string; event?: string; causedBy?: string[]; resumeOf?: string; how?: string; category?: string; modelFailure?: string; outcome?: TurnOutcome };

export function runEnds(lines: Iterable<{ id: string }>, messageId: string): { ids: Set<string>; ends: RunEnd[] } {
  const ids = new Set<string>(), last = new Map<string, RunEnd>(), handedOn = new Set<string>();
  for (const record of lines as Iterable<Line>) {
    if (record.event === "begin" && (record.causedBy?.includes(messageId) === true || (record.resumeOf !== undefined && ids.has(record.resumeOf)))) {
      ids.add(record.id);
      // A resumption is the same attempt going on: how the turn it resumes was put down is not how the run went. Resumed under a
      // new id, the old turn is passed over; resumed in place, the turn keeps its id, and only the end it wrote before going on is
      // dropped — the one it writes after is how it ended, and until then it has none.
      if (record.resumeOf !== undefined && record.resumeOf !== record.id) handedOn.add(record.resumeOf);
      last.delete(record.id);
    } else if (record.event === "end" && ids.has(record.id) && record.how !== undefined) {
      // A turn continued in place keeps its id and ends more than once: its last end is how it ended.
      last.set(record.id, {
        how: record.how, ...(record.outcome !== undefined ? { outcome: record.outcome } : {}),
        ...(record.modelFailure ? { modelFailure: record.modelFailure } : {}), ...(record.category !== undefined ? { category: record.category } : {}),
      });
    }
  }
  return { ids, ends: [...last].filter(([id]) => !handedOn.has(id)).map(([, end]) => end) };
}
