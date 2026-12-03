/**
 * The bound on summarising a summary, and what happens to a summary that reaches it (INV-2636).
 *
 * Repeat compaction summarises the previous summary, and each pass moves the text one step
 * further from the events. `MAX_SUMMARY_GENERATIONS` is where that stops: a summary folded that
 * many times is no longer paraphrased. It is **carried** — sent to the model word for word, ahead
 * of the summary of whatever came after it — and the summary written over the entries after it
 * starts again at generation one, of those entries only.
 *
 * Three places have to agree for the bound to be one, and each failed on its own before:
 *
 *   - the summariser is not given a summary at the bound (`foldable`), and the count ignores it,
 *     so the bound is met once per stretch of history and not on every pass after the fourth;
 *   - the carried summary rides on the next summary entry and is rendered into the request
 *     (`carriedBy`) — it was selected, weighed, and then never sent;
 *   - a budget takes it last (`shedToFit`): tool exemplars go first, and they used to be what
 *     stayed while the carried summary and its neighbour were dropped.
 *
 * Carrying is bounded too (`CARRIED_SUMMARY_CHARS`), because one more summary every few passes
 * is still growth. Past it the oldest carried summary leaves the request — it stays in the
 * transcript, where ReadHistory reaches it. A conversation that gets there has outgrown
 * compaction, and carrying is only what holds until its next turn: the host then writes one
 * handoff from the record and puts it where the summary at the bound stood
 * (conversation-rollover.ts, docs/117 §3.2). Carrying goes on only if that could not be written.
 */

import type { HistoryEntry, SummaryEntry } from "./compaction.ts";

/**
 * How many times a stretch of history may be re-summarised before it is left alone.
 *
 * Four was chosen as the point where the text is further from the events than it is from
 * the last paraphrase of them; it is a judgement, not a measurement, and it is written down
 * so it can be argued with.
 */
export const MAX_SUMMARY_GENERATIONS = 4;

/** All carried summaries together stay under this: about 6,000 tokens on every request. */
export const CARRIED_SUMMARY_CHARS = 24_000;

const isSummary = (entry: HistoryEntry): entry is SummaryEntry => "kind" in entry && entry.kind === "summary";
const generationOf = (entry: SummaryEntry): number => entry.replaced?.generation ?? 0;

/** Whether this is a summary that has been folded as often as one may be. */
export function atGenerationBound(entry: HistoryEntry): entry is SummaryEntry {
  return isSummary(entry) && generationOf(entry) >= MAX_SUMMARY_GENERATIONS;
}

/** What may still be paraphrased: everything but a summary at the bound. */
export function foldable(entries: readonly HistoryEntry[]): readonly HistoryEntry[] {
  return entries.some(atGenerationBound) ? entries.filter(entry => !atGenerationBound(entry)) : entries;
}

/**
 * The summaries a summary entry carries, oldest first.
 *
 * A summary *over* the bound was written before the bound held: what it has pinned was also
 * folded into it, so sending both would say one thing twice, the older copy less worn.
 */
export function carriedBy(entry: SummaryEntry): SummaryEntry[] {
  if (generationOf(entry) > MAX_SUMMARY_GENERATIONS) return [];
  return (entry.pinned ?? []).filter(isSummary);
}

/**
 * The summaries to carry past a range that is about to be summarised, oldest first: those its
 * summaries already carry, and any summary in it that is now at the bound. Each is its text and
 * its reference only — the person's words and the exemplars it held are chosen afresh.
 */
export function carriedSummaries(older: readonly HistoryEntry[]): SummaryEntry[] {
  const all: SummaryEntry[] = [];
  for (const entry of older) {
    if (!isSummary(entry)) continue;
    all.push(...carriedBy(entry));
    if (atGenerationBound(entry)) all.push(entry);
  }
  // The newest is always kept; older ones as long as they fit.
  let start = Math.max(0, all.length - 1);
  let chars = all[start]?.text.length ?? 0;
  while (start > 0 && chars + all[start - 1]!.text.length <= CARRIED_SUMMARY_CHARS) {
    start -= 1;
    chars += all[start]!.text.length;
  }
  return all.slice(start).map(({ pinned: _pinned, personWords: _words, personWordsOmitted: _omitted, ...bare }) => bare);
}

function withPinned<T extends SummaryEntry>(entry: T, pinned: HistoryEntry[]): T {
  const { pinned: _dropped, ...rest } = entry;
  return (pinned.length > 0 ? { ...rest, pinned } : rest) as T;
}

/** The entry without its tool exemplars and pinned ask: what yields first when a request must shrink. */
export function withoutExemplars<T extends SummaryEntry>(entry: T): T {
  return withPinned(entry, carriedBy(entry));
}

/**
 * Sheds what a summary entry holds verbatim until `fits` says yes: the exemplars at once, then
 * carried summaries oldest first. Returns with nothing pinned if even that was not enough.
 */
export function shedToFit<T extends SummaryEntry>(entry: T, fits: (candidate: T) => boolean): T {
  let bounded = withoutExemplars(entry);
  while (bounded.pinned !== undefined && !fits(bounded)) bounded = withPinned(bounded, bounded.pinned.slice(1));
  return bounded;
}
