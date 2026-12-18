/**
 * What one run of a routine did, read back from the routine's own conversation (INV-3256).
 *
 * A routine's conversation is given a new stretch every few runs (routine-session.ts) so the agent starts light. The
 * earlier stretches stay on disk as earlier versions of the same conversation, so a run is found in whichever stretch
 * holds it: the entry the host opened it with, which carries the run's id, and everything up to the next run's opening.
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
  /** The opening was found by when it was written, not by the run's id: the entry is from before openings carried one. */
  inferred?: true;
}

type Opening = { at?: string; text: string; routineRunId?: string };

/**
 * The entries of one run. An opening carries the id of the run it opened (`routineRunId`, written by the turn), and that
 * is what joins the two records: the run's own id, never a guess. Only where no opening in what was read carries an id at
 * all, as in a conversation from before they did, is the run found by the opening written nearest its start, and the
 * answer says so (`inferred`). `before` is when the next run of the routine started, which bounds that older search.
 */
export function sliceRun(epochs: TranscriptEpochs, run: { id: string; startedAt: string }, before?: string): RunSlice {
  const cut = epochs.partial === true || (epochs.gaps?.length ?? 0) > 0;
  const openings = epochs.flatMap(({ entries }) => entries.flatMap((entry, index) => isRoutineTrigger(entry as HistoryEntry) ? [{ entries, index, opening: entry as Opening }] : []));
  const slice = (found: typeof openings[number], inferred: boolean): RunSlice => {
    // Up to the next opening in the same stretch that is another run's: a run picked up again writes no second opening of its own.
    const next = openings.find(other => other.entries === found.entries && other.index > found.index && (inferred || other.opening.routineRunId !== run.id));
    return { brief: found.opening.text, entries: found.entries.slice(found.index + 1, next?.index ?? found.entries.length), coverage: cut ? "partial" : "full", ...(inferred ? { inferred: true as const } : {}) };
  };
  const keyed = openings.find(one => one.opening.routineRunId === run.id);
  if (keyed !== undefined) return slice(keyed, false);
  // Some opening names a run and none names this one: its opening was not kept. Time is not asked to say otherwise.
  if (openings.some(one => one.opening.routineRunId !== undefined)) return { entries: [], coverage: "none" };
  const started = Date.parse(run.startedAt), until = before === undefined ? Infinity : Date.parse(before);
  let best: { found: typeof openings[number]; off: number } | undefined;
  for (const found of openings) {
    const at = Date.parse(found.opening.at ?? "");
    if (!(at >= started - EARLY_MS) || at >= until) continue;
    const off = Math.abs(at - started);
    if (best === undefined || off < best.off) best = { found, off };
  }
  return best === undefined ? { entries: [], coverage: "none" } : slice(best.found, true);
}
