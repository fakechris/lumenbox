/**
 * The turns one message set off, with their resumptions, and how they ended (INV-2153, INV-3423): what a routine's
 * result and cost are read from. By the message's id rather than by agent and time, so a neighbouring chat of the same
 * agent that failed meanwhile is not taken for the routine's turn.
 */
import { existsSync, readFileSync } from "node:fs";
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

/**
 * The same reading for a ledger that archives itself (INV-3423): when the live file knows nothing of the message and this
 * process has just moved its settled lines to an archive, the endings are read from there. A turn's own end can be the line
 * that triggers the move, and the run that waited for it reads the ledger right after.
 */
export function runEndsKept(live: Iterable<{ id: string }>, archive: string | undefined, messageId: string): { ids: Set<string>; ends: RunEnd[] } {
  const found = runEnds(live, messageId);
  if (found.ids.size > 0 || archive === undefined || !existsSync(archive)) return found;
  const lines: { id: string }[] = [];
  for (const line of readFileSync(archive, "utf8").split("\n")) {
    if (!line.includes(messageId) && !line.includes('"end"') && !line.includes('"resumeOf"')) continue; // a month of lines: parse only what can matter
    try { const record = JSON.parse(line) as { id?: unknown }; if (typeof record?.id === "string") lines.push(record as { id: string }); } catch { /* a torn line is skipped, as in the live file */ }
  }
  return runEnds(lines, messageId);
}
