/**
 * What a chat was sent that the transcript does not say, put where it happened (INV-1841).
 *
 * A thread on the page is drawn from the agent's transcript. A chat also receives things no transcript
 * holds: the acknowledgement while a long request runs, a card, a file, the screenshot at the end, the
 * host's own notices. Somebody reading the page beside the chat saw messages on one side with nothing
 * across from them. Here each of those becomes a row at its time. What the transcript already says —
 * the opening line, the reply — is the bubble it already is and is not repeated.
 *
 * A consent answered or ended (consent-in-thread.ts, INV-2385) is placed here too, by its own time: it
 * happened in the middle of a turn, between the step that asked and what the agent did next.
 */

import type { SentRow } from "../channels/sent-ledger.ts";
import type { DisplayEntry } from "./transcript.ts";

/** Enough of a text to know it again: sends are cut, cleaned and suffixed on their way out. */
const head = (text: string): string => text.replace(/\s+/g, " ").trim().slice(0, 120);

export function withSent(display: readonly DisplayEntry[], rows: readonly SentRow[], answered: readonly Extract<DisplayEntry, { kind: "consent" }>[] = []): DisplayEntry[] {
  if (rows.length === 0 && answered.length === 0) return [...display];
  const said = display.flatMap(entry => entry.kind === "text" && entry.role === "assistant" ? [head(entry.text)] : []).filter(text => text !== "");
  const extra = rows
    .filter(row => row.kind !== "text" || (head(row.text ?? "") !== "" && !said.some(text => text.startsWith(head(row.text ?? "")) || head(row.text ?? "").startsWith(text))))
    .sort((a, b) => a.at.localeCompare(b.at));
  const out: DisplayEntry[] = [], lines = [...answered].sort((a, b) => a.at.localeCompare(b.at));
  let next = 0;
  const place = (before?: string) => {
    while (next < extra.length && (before === undefined || extra[next]!.at < before)) {
      const row = extra[next++]!;
      out.push({ kind: "sent", what: row.kind, door: row.door, at: row.at, ...(row.card ? { card: row.card } : {}), ...(row.text ? { text: row.text } : {}), ...(row.name ? { name: row.name } : {}) });
    }
  };
  for (const entry of display) {
    // Placed before what a person said next, never between an agent's steps and its reply.
    if (entry.kind === "text" && entry.role === "user" && typeof entry.at === "string") place(entry.at);
    const at = "at" in entry ? entry.at : undefined;
    while (lines.length > 0 && typeof at === "string" && lines[0]!.at < at) out.push(lines.shift()!);
    out.push(entry);
  }
  place();
  return out.concat(lines);
}
