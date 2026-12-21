import type { HistoryEntry } from "./compaction.ts";
import { currentRedactor } from "./secret-redaction.ts";

function validRanges(text: string, ranges: unknown): ranges is [number, number][] {
  if (!Array.isArray(ranges)) return false;
  let prior = 0;
  for (const range of ranges) {
    if (!Array.isArray(range) || range.length !== 2) return false;
    const [start, end] = range;
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < prior || end < start || end > text.length) return false;
    prior = end;
  }
  return true;
}

/** Rebuild offsets against the text the transcript will contain. Only the top-level
 * opener has speaker metadata. Unrelated fields, including tool inputs, use ordinary redaction. */
export function redactEntry(entry: unknown): unknown {
  const redactor = currentRedactor();
  const saved = redactor.deep(entry);
  if (saved === entry || !entry || typeof entry !== "object" || !("role" in entry) || entry.role !== "user"
    || !("text" in entry) || typeof entry.text !== "string" || !("personRanges" in entry)) return saved;
  const next = saved as { text: string; personRanges: [number, number][] };
  if (next.text === entry.text) return saved;
  const ranges: [number, number][] = [];
  let offset = 0, assembled = "";
  if (validRanges(entry.text, entry.personRanges)) {
    for (const [start, end] of entry.personRanges) {
      assembled += redactor.text(entry.text.slice(offset, start));
      const from = assembled.length;
      assembled += redactor.text(entry.text.slice(start, end));
      ranges.push([from, assembled.length]);
      offset = end;
    }
    assembled += redactor.text(entry.text.slice(offset));
  }
  // A secret can straddle speakers. Always keep the whole-record redaction.
  // An empty range list prevents legacy readers from attributing a guessed prefix.
  next.personRanges = assembled === next.text ? ranges : [];
  return next;
}

/** Separate the admitted spans before any display formatting can move offsets. */
export function admittedText(entry: HistoryEntry): { person: string; messages: string[]; context: string } | undefined {
  if ("kind" in entry || entry.role !== "user" || entry.fromPerson !== true || entry.host || !validRanges(entry.text, entry.personRanges)) return undefined;
  const words: string[] = [], context: string[] = [];
  let prior = 0;
  for (const [start, end] of entry.personRanges) {
    context.push(entry.text.slice(prior, start).trim());
    words.push(entry.text.slice(start, end));
    prior = end;
  }
  context.push(entry.text.slice(prior).trim());
  return words.length ? { messages: words, person: words.join("\n\n"), context: context.filter(Boolean).join("\n\n") } : undefined;
}
