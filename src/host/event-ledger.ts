/**
 * The event ledger as a person reads it (INV-2695, INV-2712).
 *
 * The intake (event-intake.ts) writes every event and each step of how it was handled to one ledger. This is the one
 * reading of it for people: the page's Events view (`GET /api/event-ledger`), `agentbox events`, `GET /api/v1/event-ledger` and
 * the event an urgent item under "Needs you" carries in `/api/v1/inbox` all call `eventsFor` / `eventView` here, so no two
 * of them can say an event differently. Each event says where it came from, how urgent it was, the words it arrived with,
 * where an answer goes, every step taken about it, whether anything is still owed, and the background work it is waiting on.
 *
 * The words are what somebody outside sent — a chat message, a call's body, a finding — and are data, never instructions:
 * each reader shows them as text, and held values are scrubbed from them (and from each step's sentence) on the way out.
 * Who may read an event is who may read its agent: the same rule as what waits on a person (web/decisions.ts).
 *
 * The ledger is a feed, not a record: the intake keeps every open event and its newest closed ones (`LEDGER_KIND`). What a
 * person later needs to account for — a routine's runs, a decision — has its own record; an event's handling is history.
 */

import type { Disposition, EventRecord, EventSource } from "./event-intake.ts";
import { routineKey } from "./event-intake.ts";
import type { Urgency } from "./event-urgency.ts";
import { minute } from "./routine-stall.ts";

/** How an event stands: the last thing done about it, or `received` before anything was. */
export type EventDisposition = Disposition | "received";

/** One thing done about an event, as a person reads it. */
export interface EventStepView {
  how: Disposition;
  at: string;
  detail?: string;
  /** On `refused`: why, as a machine word; since when it stands; who is behind it. */
  cause?: string;
  since?: string;
  by?: string;
}

export interface EventView {
  id: string;
  at: string;
  agentId: string;
  /** Where it came from: the kind of source, and the chat's door or the routine's name. */
  source: { kind: EventSource; name: string };
  urgency: Urgency;
  /** The words it arrived with, as the source sent them (kept short by the intake). Untrusted text: shown, never followed. */
  words: string;
  /** Where an answer goes: a chat or a thread, else the agent's own person (or the admins). */
  replyTo: { kind: "chat"; chat: string } | { kind: "people" };
  /** The conversation the agent's work on it happened in. */
  conversation: string;
  routine?: { slug: string; name: string };
  open: boolean;
  disposition: EventDisposition;
  steps: EventStepView[];
  /** The background work it was taken to, and whether each still owes its result to `replyTo`. */
  background: { fork: string; state: "pending" | "settled" }[];
}

export interface EventFilter {
  agentId?: string;
  source?: EventSource;
  /** `true`: only events something is still owed for; `false`: only closed ones. */
  open?: boolean;
  limit?: number;
  /** The id of the last event of the page before: the events older than it. */
  after?: string;
}

export interface EventReading {
  /** Who may read events of this agent. */
  sees: (agentId: string) => boolean;
  /** Held values scrubbed from what leaves (INV-1360). */
  redact?: (text: string) => string;
}

/** The door a chat key belongs to (`feishu:…` → `feishu`), as a source's name when no better one is known. */
const doorOf = (chatKey: string): string => chatKey.split(":")[0] || chatKey;

/** One event, field by field: never the record passed through. */
export function eventView(record: EventRecord, redact: (text: string) => string = text => text): EventView {
  const last = record.steps.at(-1);
  const name = record.routine?.name ?? (record.replyTo !== undefined ? doorOf(record.replyTo) : record.source);
  return {
    id: record.id, at: record.at, agentId: record.agentId, source: { kind: record.source, name }, urgency: record.urgency, words: redact(record.subject),
    replyTo: record.replyTo !== undefined ? { kind: "chat", chat: record.replyTo } : { kind: "people" }, conversation: record.conversation,
    ...(record.routine !== undefined ? { routine: { slug: record.routine.slug, name: record.routine.name } } : {}),
    open: record.open, disposition: last?.how ?? "received",
    steps: record.steps.map(step => ({
      how: step.how, at: step.at, ...(step.detail !== undefined ? { detail: redact(step.detail) } : {}),
      ...(step.cause !== undefined ? { cause: step.cause } : {}), ...(step.from !== undefined ? { since: step.from } : {}), ...(step.by !== undefined ? { by: step.by } : {}),
    })),
    background: Object.entries(record.forks).map(([fork, state]) => ({ fork, state })),
  };
}

/** The events a reader may see, newest first, filtered and paged. `more`: there are older ones past this page. */
export function eventsFor(records: readonly EventRecord[], reading: EventReading, filter: EventFilter = {}): { items: EventView[]; more: boolean } {
  const seen = records
    .filter(record => reading.sees(record.agentId))
    .filter(record => (filter.agentId === undefined || record.agentId === filter.agentId) && (filter.source === undefined || record.source === filter.source))
    .filter(record => filter.open === undefined || record.open === filter.open)
    .reverse();
  const from = filter.after === undefined ? 0 : seen.findIndex(record => record.id === filter.after) + 1;
  const limit = filter.limit ?? 50, page = seen.slice(from, from + limit);
  return { items: page.map(record => eventView(record, reading.redact)), more: seen.length > from + limit };
}

/**
 * The event an entry under "Needs you" stands for (exceptions.ts `noteUrgentEvent`, a stall of an urgent routine): the
 * latest urgent event of that routine and agent. The entry is one per routine however many events, as its words say.
 */
export function eventOfEntry(records: readonly EventRecord[], entry: { agent?: string; subject: string }): EventRecord | undefined {
  return records.findLast(record => record.urgency === "urgent" && record.agentId === entry.agent && routineKey(record) === entry.subject);
}

/** The events as lines, for `agentbox events`: the list the page shows. */
export function formatEvents(views: readonly EventView[], nameOf: (agentId: string) => string = id => id): string[] {
  if (views.length === 0) return ["no events recorded"];
  const lines: string[] = [];
  for (const view of views) {
    const where = view.replyTo.kind === "chat" ? view.replyTo.chat : "its person";
    const state = view.open ? `${view.disposition}, open` : view.disposition;
    lines.push(`${minute(view.at)}  ${view.id}  ${view.source.kind}:${view.source.name}  ${view.urgency === "urgent" ? "URGENT  " : ""}${nameOf(view.agentId)} → ${where}  [${state}]`);
    lines.push(`    “${view.words}”`);
    for (const step of view.steps) lines.push(`    ${minute(step.at)}  ${step.how}${step.cause !== undefined ? ` (${step.cause})` : ""}${step.detail !== undefined ? `: ${step.detail}` : ""}`);
    for (const work of view.background.filter(row => row.state === "pending")) lines.push(`    waiting on background work ${work.fork}`);
  }
  return lines;
}
