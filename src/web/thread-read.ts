/**
 * What `GET /api/transcript` answers: the display entries of a conversation, shaped as the query asks.
 *
 * `requests=1` folds turns nobody asked for (request-thread.ts); `sent=1` puts what a chat door sent among them
 * (INV-1841); `span=a-b` is what one folded line stands for; `all=1` is everything, else the newest `tail`
 * (INV-1624). `unread=1` ends the newest part with what the person sent that the agent has not taken in yet
 * (INV-2386, agents/not-read-yet.ts): each the person's words, marked `unread`, with the message's id in `causedBy`
 * so the page can tell its own copy of the message from the record's.
 */

import type { NotReadYet } from "../agents/not-read-yet.ts";
import type { SentRow } from "../channels/sent-ledger.ts";
import { asRequests, spanOf } from "./request-thread.ts";
import { withSent } from "./sent-in-thread.ts";
import { DISPLAY_TAIL, latestForDisplay, type DisplayEntry } from "./transcript.ts";

export type UnreadEntry = { kind: "text"; role: "user"; text: string; at: string; causedBy: string[]; unread: true };

export function threadRead(query: URLSearchParams, shown: readonly DisplayEntry[], sent: () => readonly SentRow[], unread: () => readonly NotReadYet[]) {
  const span = /^(\d+)-(\d+)$/.exec(query.get("span") ?? "");
  if (span) return spanOf(shown, Number(span[1]), Number(span[2]));
  const asked = query.get("requests") === "1" ? asRequests(shown) : [...shown];
  const drawn = query.get("sent") === "1" ? withSent(asked, sent()) : asked;
  const newest: (DisplayEntry | UnreadEntry)[] = query.get("all") === "1" ? drawn : latestForDisplay(drawn, Math.min(Math.max(Number(query.get("tail")) || DISPLAY_TAIL, 1), 5000));
  if (query.get("unread") !== "1") return newest;
  return newest.concat(unread().map(row => ({ kind: "text", role: "user", text: row.text, at: row.at, causedBy: [row.messageId], unread: true })));
}
