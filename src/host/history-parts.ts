import type Anthropic from "@anthropic-ai/sdk";
import { activeWindow, CHARS_PER_TOKEN, countBlock, MESSAGE_OVERHEAD_CHARS, personAuthoredText, renderPersonWords, sanitizePinnedEntry, TOKENS_PER_IMAGE,
  type HistoryEntry, type SummaryEntry } from "./compaction.ts";
import { previousSummary } from "./evidence-view.ts";
import { carriedBy } from "./summary-carry.ts";

/** What fills a request's history, in estimated tokens. The parts sum to `estimateMessageTokens` of the same messages. */
export interface HistoryParts { person: number; host: number; assistant: number; results: number; images: number; summary: number }
type Texts = "person" | "host" | "assistant" | "results" | "summary";
/** How much of one user-role text the person wrote, and whose the rest is. */
interface Said { person: number; rest: "host" | "summary" }

/**
 * Whose text each user-role string is (INV-3405).
 *
 * The request is only read. A user-role message holds the person's words, the host's additions and summaries
 * alike, so each string is looked up in the record it came from; text the record does not know is the host's.
 */
export class HistorySources {
  private from: readonly HistoryEntry[] | undefined;
  private known = new Map<string, Said>();
  /** What this turn opened with and was steered by: sent before the history is read again. */
  private readonly live = new Map<string, Said>();

  said(opener: { text: string; personRanges?: readonly (readonly [number, number])[] }): void {
    if (opener.text.trim() === "") return;
    this.live.set(opener.text, { person: (opener.personRanges ?? []).reduce((sum, [from, to]) => sum + to - from, 0), rest: "host" });
  }

  private read(history: readonly HistoryEntry[]): void {
    if (history === this.from) return;
    this.from = history;
    this.known = new Map();
    const note = (entry: HistoryEntry): void => {
      if ("kind" in entry) return;
      if (entry.role === "user" && entry.text.trim() !== "") {
        this.known.set(entry.text, { person: personAuthoredText(entry)?.length ?? 0, rest: "host" });
      }
    };
    for (const entry of activeWindow(history)) {
      if (!("kind" in entry) || entry.kind !== "summary") { note(entry); continue; }
      const summary = entry as SummaryEntry, words = summary.personWords ?? [];
      for (const one of [...carriedBy(summary), summary]) this.known.set(previousSummary(one.text), { person: 0, rest: "summary" });
      if (words.length > 0) {
        this.known.set(renderPersonWords(words, summary.personWordsOmitted ?? 0),
          { person: words.reduce((sum, word) => sum + word.text.length, 0), rest: "summary" });
      }
      for (const pinned of summary.pinned ?? []) note(sanitizePinnedEntry(pinned));
    }
  }

  private of(text: string): Said {
    const exact = this.live.get(text) ?? this.known.get(text);
    if (exact !== undefined) return exact;
    // The host appends to the message a request ends with, so a known text can be the start of a longer one.
    let opening = "", found: Said | undefined;
    for (const texts of [this.live, this.known]) for (const [start, said] of texts) {
      if (start.length > opening.length && text.startsWith(start)) { opening = start; found = said; }
    }
    return found ?? { person: 0, rest: "host" };
  }

  parts(messages: readonly Anthropic.MessageParam[], history: readonly HistoryEntry[]): HistoryParts {
    this.read(history);
    const chars: Record<Texts, number> = { person: 0, host: 0, assistant: 0, results: 0, summary: 0 };
    let images = 0;
    for (const message of messages) {
      const blocks = typeof message.content === "string" ? [{ type: "text" as const, text: message.content }] : message.content;
      let holder: Texts | undefined = message.role === "assistant" ? "assistant" : undefined;
      for (const block of blocks) {
        const counted = countBlock(block);
        images += counted.images;
        if (message.role === "assistant") { chars.assistant += counted.chars; continue; }
        if (block.type === "tool_result") { chars.results += counted.chars; holder ??= "results"; continue; }
        const said = block.type === "text" ? this.of(block.text) : { person: 0, rest: "host" as const };
        const person = Math.min(said.person, counted.chars);
        chars.person += person;
        chars[said.rest] += counted.chars - person;
        holder ??= person > 0 ? "person" : said.rest;
      }
      chars[holder ?? "host"] += MESSAGE_OVERHEAD_CHARS;
    }
    // Rounded on the running total, so the parts add up to the estimate exactly instead of to one near it.
    let running = 0;
    const tokens = (of: Texts): number => {
      const before = Math.ceil(running / CHARS_PER_TOKEN);
      running += chars[of];
      return Math.ceil(running / CHARS_PER_TOKEN) - before;
    };
    return { person: tokens("person"), host: tokens("host"), assistant: tokens("assistant"), results: tokens("results"),
      summary: tokens("summary"), images: images * TOKENS_PER_IMAGE };
  }
}
