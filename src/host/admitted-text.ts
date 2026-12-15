import type { HistoryEntry } from "./compaction.ts";

/** Separate the admitted spans before any display formatting can move offsets. */
export function admittedText(entry: HistoryEntry): { person: string; context: string } | undefined {
  if ("kind" in entry || entry.role !== "user" || entry.fromPerson !== true || entry.host || !Array.isArray(entry.personRanges)) return undefined;
  const words: string[] = [], context: string[] = [];
  let prior = 0;
  for (const range of entry.personRanges) {
    if (!Array.isArray(range) || range.length !== 2) return undefined;
    const [start, end] = range;
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < prior || end < start || end > entry.text.length) return undefined;
    context.push(entry.text.slice(prior, start).trim());
    words.push(entry.text.slice(start, end));
    prior = end;
  }
  context.push(entry.text.slice(prior).trim());
  return words.length ? { person: words.join("\n\n"), context: context.filter(Boolean).join("\n\n") } : undefined;
}
