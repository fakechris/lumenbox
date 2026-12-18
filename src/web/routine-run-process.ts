/**
 * What one run of a routine did, read back from the routine's own conversation (INV-3256).
 *
 * A routine's conversation is given a new stretch every few runs (routine-session.ts) so the agent starts light. The
 * earlier stretches stay on disk as earlier versions of the same conversation, so a run is found in whichever stretch
 * holds it: the entry the host opened it with, and everything up to the next run's opening.
 */
import { isRoutineTrigger } from "../host/legacy-host-prompts.ts";
import type { HistoryEntry } from "../host/compaction.ts";
import type { TranscriptEpochs } from "../agents/transcript-bounded.ts";

/** How far before the run's recorded start its opening entry may be stamped: the two clocks are read a moment apart. */
const EARLY_MS = 5_000;

export interface RunSlice {
  /** What the host handed the agent to start the run. */
  brief?: string;
  /** The transcript entries after the opening, up to the next run's. */
  entries: unknown[];
  /** "none": the run's opening is not in what could be read. "partial": found, but the read was cut short or has gaps. */
  coverage: "full" | "partial" | "none";
}

/**
 * The entries of the run that started at `startedAt`. `before` is when the next run of the routine started, when there
 * is one: an opening at or after it belongs to that run, and this one's was not kept.
 */
export function sliceRun(epochs: TranscriptEpochs, startedAt: string, before?: string): RunSlice {
  const started = Date.parse(startedAt), until = before === undefined ? Infinity : Date.parse(before);
  const cut = epochs.partial === true || (epochs.gaps?.length ?? 0) > 0;
  // Two runs may start seconds apart ("Run now" twice): the opening nearest this run's start is its own, not the first one late enough.
  let best: { entries: unknown[]; index: number; end: number; off: number } | undefined;
  for (const { entries } of epochs) {
    const opens = entries.flatMap((entry, index) => isRoutineTrigger(entry as HistoryEntry) ? [index] : []);
    for (const [nth, index] of opens.entries()) {
      const at = Date.parse((entries[index] as { at?: string }).at ?? "");
      if (!(at >= started - EARLY_MS) || at >= until) continue;
      const off = Math.abs(at - started);
      if (best === undefined || off < best.off) best = { entries, index, end: opens[nth + 1] ?? entries.length, off };
    }
  }
  if (best === undefined) return { entries: [], coverage: "none" };
  return { brief: (best.entries[best.index] as { text: string }).text, entries: best.entries.slice(best.index + 1, best.end), coverage: cut ? "partial" : "full" };
}
