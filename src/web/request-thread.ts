/**
 * A conversation as the person who had it: what they asked and what they were told (INV-1843).
 *
 * On 2026-11-13 Chris opened three agents' main conversations and found a plan he had not asked for,
 * runs of "N steps", a wall of checkpoints and the same stop notice four times over. Counted on a copy
 * of the record: he had opened 64 turns in those conversations; the host's audit dispatch had opened
 * 1,208, and teammates and job notices 736 more. One agent's thread held 19,701 entries and two of his
 * requests. Every turn was drawn as conversation, so the conversation could not be found in it.
 *
 * Nothing is removed from the record and nothing is hidden for good. What no request opened is folded
 * where it happened into one line that says how much there was, and opens to it.
 */

import type { NotReadYet } from "../agents/not-read-yet.ts";
import type { messageFiles } from "./message-files.ts";
import { handedFilesIn } from "../channels/drop-files.ts";
import { withSurfaceCalls } from "./surface-calls.ts";
import { DISPLAY_TAIL, latestForDisplay, type DisplayEntry } from "./transcript.ts";

/** Runs of background entries become one entry each; everything else is left exactly as it was. */
export function asRequests(display: readonly DisplayEntry[]): DisplayEntry[] {
  const out: DisplayEntry[] = [];
  let run: Extract<DisplayEntry, { kind: "background" }> | undefined;
  /** How the request now open has already been said to have ended: a stopped turn refuses every call after the stop, in the same words each time. */
  let ended: string | undefined;
  display.forEach((entry, index) => {
    const pendingQuestion = entry.kind === "tools" && entry.tools.some(tool => tool.question?.questionId !== undefined);
    if (entry.background !== true || pendingQuestion) {
      if (entry.kind === "text" && entry.role === "user") ended = undefined;
      if (entry.kind === "status") { if (ended === entry.what) return; ended = entry.what; }
      run = undefined; out.push(entry); return;
    }
    const at = "at" in entry && typeof entry.at === "string" ? entry.at : undefined;
    if (run === undefined) { run = { kind: "background", turns: 0, steps: 0, first: index, last: index, ...(at !== undefined ? { from: at } : {}) }; out.push(run); }
    run.last = index;
    if (at !== undefined) run.to = at;
    // A turn is counted by what opened it; a note the host dropped into a turn already running is not another turn.
    if (entry.kind === "peer" || (entry.kind === "trigger" && !entry.skipped)) run.turns += 1;
    if (entry.kind === "tools") run.steps += entry.tools.length;
  });
  return out;
}

/** The entries one folded line stands for, for the person who opens it: bounded, because a single line has stood for thousands. */
export const SPAN_SHOWN = 200;
export function spanOf(display: readonly DisplayEntry[], first: number, last: number): { entries: DisplayEntry[]; more: number } {
  const from = Math.max(0, Math.trunc(first)), to = Math.min(display.length - 1, Math.trunc(last));
  if (!(to >= from)) return { entries: [], more: 0 };
  const start = Math.max(from, to - SPAN_SHOWN + 1);
  return { entries: display.slice(start, to + 1), more: start - from };
}

/**
 * What `GET /api/transcript` answers from `shown`, the record mapped for reading rather than replayed raw (the stored form is
 * written for the model, and the roster is what lets a wake prompt be split back into the messages that caused it): one
 * folded line's span, or the thread — by request when asked, with what the
 * chat was sent and the consents answered beside it when asked (`beside`) — whole or its newest part (INV-1624). With
 * `unread=1` the newest part ends with what the person sent that the agent has not taken in yet (INV-2386,
 * agents/not-read-yet.ts): their words, marked `unread`, the message's id in `causedBy` so the page knows its own copy.
 */
export type UnreadEntry = { kind: "text"; role: "user"; text: string; at: string; causedBy: string[]; unread: true; canSendNow?: true };
export function threadAnswer(shown: readonly DisplayEntry[], params: URLSearchParams, beside: (asked: readonly DisplayEntry[]) => DisplayEntry[], unread: () => readonly NotReadYet[] = () => [],
  references?: ReturnType<typeof messageFiles>) {
  function project(entry: DisplayEntry) {
    if (entry.kind === "trigger" && entry.internal) return { ...entry, text: "" };
    if (entry.kind === "text" && entry.role === "user") return withHandedFiles(entry);
    const fileReferences = references?.(entry);
    return fileReferences?.length ? { ...entry, fileReferences } : entry;
  }
  const span = /^(\d+)-(\d+)$/.exec(params.get("span") ?? "");
  if (span) { const { entries, more } = spanOf(shown, Number(span[1]), Number(span[2])); return { entries: withSurfaceCalls(entries, shown).map(project), more }; }
  // Old permalinks counted the ungrouped transcript before sent items and background folds.
  const original = params.get("originalIndex");
  if (original !== null && /^(0|[1-9][0-9]*)$/.test(original)) {
    const index = Number(original);
    if (shown[index]?.kind === "text") {
      const limit = Math.min(Math.max(Number(params.get("tail")) || DISPLAY_TAIL, 1), 5000);
      const start = Math.max(0, Math.min(index - Math.floor(limit / 3), shown.length - limit));
      const slice = shown.slice(start, start + limit).map((entry, offset) =>
        offset + start === index && entry.kind === "text" ? { ...entry, anchored: true as const } : entry);
      return withSurfaceCalls(slice, shown).map(project);
    }
  }
  const asked = params.get("requests") === "1" ? asRequests(shown) : [...shown], drawn = params.get("sent") === "1" ? beside(asked) : asked;
  const anchor = anchorAt(drawn, params);
  const limit = Math.min(Math.max(Number(params.get("tail")) || DISPLAY_TAIL, 1), 5000);
  let selected = params.get("all") === "1" ? drawn : latestForDisplay(drawn, limit);
  if (anchor >= 0 && params.get("all") !== "1") {
    const start = Math.max(0, Math.min(anchor - Math.floor(limit / 3), drawn.length - limit));
    selected = drawn.slice(start, start + limit);
  }
  // The message a press on "Needs you" is about is marked for the page to scroll to and highlight (INV-2739).
  const marked = drawn[anchor]?.kind === "text" ? drawn[anchor] : undefined;
  const newest: (DisplayEntry | UnreadEntry)[] = marked === undefined ? selected : selected.map(entry => (entry === marked ? { ...entry, anchored: true as const } : entry));
  const all = params.get("unread") !== "1" ? newest : newest.concat(unread().map(({ messageId, ...row }) =>
    ({ ...row, kind: "text", role: "user", causedBy: [messageId], unread: true })));
  return withSurfaceCalls(all, shown).map(project);
}

/**
 * Where a read is centred (INV-2739, host/attention.ts `ItemAnchor`): an AskUser question's call by its id (`questionId`);
 * a turn's last words to the person (`turn`), else anything it drew; the person's message that opened the work (`message`).
 * -1 when the conversation does not hold it, and the read is its newest part as usual.
 */
export function anchorAt(drawn: readonly DisplayEntry[], params: URLSearchParams): number {
  const questionId = params.get("questionId"), turn = params.get("turn"), message = params.get("message");
  if (questionId) return drawn.findIndex(entry => entry.kind === "tools" && entry.tools.some(tool => tool.question?.questionId === questionId));
  const said = (entry: DisplayEntry) => entry.kind === "text" && entry.role === "assistant" && (entry.aside !== true || entry.live === true);
  if (turn) {
    const ofTurn = (entry: DisplayEntry) => entry.kind === "text" && entry.turnId === turn;
    const last = drawn.findLastIndex(entry => ofTurn(entry) && said(entry));
    if (last >= 0) return last;
    const any = drawn.findIndex(ofTurn);
    if (any >= 0) return any;
  }
  return message ? drawn.findIndex(entry => entry.kind === "text" && entry.role === "user" && entry.causedBy?.includes(message) === true) : -1;
}

/**
 * A person's message with the files it carried drawn as files (INV-2492): the note the agent reads (drop-files.ts) becomes
 * `handed`, each file's path, name and — where the note says — type and size, and the words are what was typed.
 */
export function withHandedFiles<T extends { text: string }>(said: T): T & { handed?: ReturnType<typeof handedFilesIn>["files"] } {
  const { text, files } = handedFilesIn(said.text);
  return files.length === 0 ? said : { ...said, text, handed: files };
}

/** Captured synchronously with the transcript and the SSE publication boundary. */
export function threadSnapshot(
  params: URLSearchParams,
  entries: unknown,
  cursor: string,
  live: import("./conversation-live.ts").ConversationLiveState | null,
  forks?: readonly import("./fork-routes.ts").ForkSummaryView[]
) {
  return params.get("sync") === "1" ? { entries, cursor, live, ...(forks !== undefined ? { forks } : {}) } : entries;
}
