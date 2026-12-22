/**
 * The four facts a person needs about each conversation before opening it (INV-1625):
 * when it last moved, when they last looked, how much arrived in between, and whether the
 * agent is waiting on them.
 *
 * On 2026-11-05 two commands sat waiting for consent for a day, and the person found them by
 * opening chats one by one: the agent list knew only "busy". A list that answers "what needs
 * me" needs state per conversation that outlives the page and the process, so it lives here, in
 * one ledger under the home, and the page reads it rather than inferring it.
 *
 * What counts as activity is the whole point, so it is a rule and not a judgement:
 * - the agent said something to the person, a message came in through a door, or the person
 *   spoke: activity — the row floats and, unless the person was looking, the count goes up;
 * - a teammate's message, a host-written prompt (origin `host:*`), a tool call, a job ending:
 *   **not** activity. Agents talk to each other all day; if that floated rows and raised
 *   counts, the list would again say nothing about the person.
 * The person's own message counts as activity (the conversation moved) but never as unread.
 *
 * Awaiting is separate from unread, and wins over it on the row: a conversation the person has
 * read but whose agent is parked on an approval is blocked, not quiet. It is set and cleared by
 * whoever knows — the policy gate, the question watch, the handoff, the spend line — this module
 * only keeps it, and clears it when the person speaks, because an answer in the chat is an
 * answer.
 *
 * Viewed is a moment, not a scroll position: opening the conversation while the window is
 * focused, or the window regaining focus on it, marks it viewed and clears the count; a message
 * that arrives while the person is looking is read as it lands. "Mark as unread" puts one back.
 *
 * Viewed and unread are each person's own (INV-2708): a look names its reader, and another member
 * looking clears nothing of mine. A reader who has never looked at a conversation reads it as the
 * ledger had it before looks had readers — what was read then was read by everybody — plus all
 * that arrived since. Activity is the conversation's, and counts for every reader.
 *
 * Whose exchange an activity was is kept beside it (INV-3381): the person who spoke, or whom the agent was answering, by
 * roster id; none for a turn that is nobody's. In an organisation one member's list moves with that member's own exchanges
 * and with what is nobody's in particular (`movedFor`), not with another member's. The count is everybody's, as before.
 */

import { existsSync, readFileSync } from "node:fs";
import { writeSnapshot } from "../snapshot-file.ts";
import { appendLine, type LedgerKind } from "./jsonl.ts";

/** A state ledger: the file is a log of changes, rewritten as one line per conversation when it grows. */
export const LEDGER_KIND: LedgerKind = "state";

/** Lines past which the ledger is rewritten as its current state. */
export const COMPACT_AT = 5_000;

export type ActivityKind = "agentSaid" | "channelIn" | "personSaid";
/** Arrivals that never count: kept as a type so a caller cannot pass one by mistake. */
export type QuietKind = "peerMessage" | "hostPrompt";
export type AwaitingKind = "approval" | "question" | "handoff" | "spend-limit" | "provider-resting";

export interface Awaiting {
  kind: AwaitingKind;
  /** One line for the row: "Waiting for you: {reason}". */
  reason: string;
  since: string;
}

/** One reader's own view of a conversation: when they last looked, and how much arrived since. */
export interface ReaderView {
  lastViewedAt?: string;
  unreadCount: number;
  /** They asked to come back to it, and have not looked since. */
  marked?: true;
}

/** When an exchange last moved, and when something last arrived in it that nobody was looking at. */
interface Moved { at: string; arrived?: string }

export interface ConversationFacts extends ReaderView {
  agentId: string;
  conversation: string;
  lastActivityAt?: string;
  awaiting?: Awaiting;
  /** Each reader who has looked or marked it unread, by their key; anybody else reads `lastViewedAt` and `unreadCount` above. */
  readers?: Record<string, ReaderView>;
  /** When each person's own exchange last moved, by roster id. */
  movedBy?: Record<string, Moved>;
  /** When it last moved for nobody in particular: a turn no person's message started, and all from before exchanges had a person. */
  movedForAll?: Moved;
}

export interface ActivityEvent {
  kind: ActivityKind | QuietKind;
  agentId: string;
  conversation: string;
  at?: string;
  /** True when the person had this conversation open in a focused window: read as it lands. */
  looking?: boolean;
  /** Whose exchange it is, by roster id (a chat contact's by their sign-in); none when it is nobody's. */
  person?: string;
}

type Line =
  | { kind: "activity"; agentId: string; conversation: string; at: string; unread: boolean; person?: string }
  | { kind: "viewed"; agentId: string; conversation: string; at: string; reader?: string }
  | { kind: "unread"; agentId: string; conversation: string; at: string; reader?: string }
  | { kind: "awaiting"; agentId: string; conversation: string; awaiting: Awaiting | null }
  | { kind: "state"; facts: ConversationFacts };

const key = (agentId: string, conversation: string): string => `${agentId}\u0000${conversation}`;

export class ConversationState {
  private readonly facts = new Map<string, ConversationFacts>();
  private lines = 0;

  constructor(private readonly path?: string, private readonly now: () => Date = () => new Date()) {
    if (path !== undefined) this.restore(path);
  }

  /** Something arrived or was said. Quiet kinds are accepted and change nothing, so a caller needs no branch. */
  note(event: ActivityEvent): ConversationFacts {
    if (event.kind === "peerMessage" || event.kind === "hostPrompt") return this.summary(event.agentId, event.conversation);
    const at = event.at ?? this.now().toISOString();
    const unread = event.kind !== "personSaid" && event.looking !== true;
    this.write({ kind: "activity", agentId: event.agentId, conversation: event.conversation, at, unread, ...(event.person !== undefined ? { person: event.person } : {}) });
    // The person spoke: whatever the agent was waiting for, the chat now has an answer.
    if (event.kind === "personSaid" && this.summary(event.agentId, event.conversation).awaiting !== undefined) this.setAwaiting(event.agentId, event.conversation, undefined);
    return this.summary(event.agentId, event.conversation);
  }

  /** The person looked: opened the conversation while focused, or focus came back to it. `reader`: whose look it is; none, everybody's. */
  viewed(agentId: string, conversation: string, at = this.now().toISOString(), reader?: string): ConversationFacts {
    this.write({ kind: "viewed", agentId, conversation, at, ...(reader !== undefined ? { reader } : {}) });
    return this.summary(agentId, conversation, reader);
  }

  /** The person wants to come back to this: one unread, and the view time moved behind the last activity. */
  markUnread(agentId: string, conversation: string, reader?: string): ConversationFacts {
    this.write({ kind: "unread", agentId, conversation, at: this.now().toISOString(), ...(reader !== undefined ? { reader } : {}) });
    return this.summary(agentId, conversation, reader);
  }

  /** What the agent waits on the person for, or nothing. Set by whoever knows; the same awaiting twice is written once. */
  setAwaiting(agentId: string, conversation: string, awaiting: Awaiting | undefined): ConversationFacts {
    const current = this.summary(agentId, conversation).awaiting;
    if (sameAwaiting(current, awaiting)) return this.summary(agentId, conversation);
    this.write({ kind: "awaiting", agentId, conversation, awaiting: awaiting ?? null });
    return this.summary(agentId, conversation);
  }

  /** The conversation as `reader` sees it (`seenBy`); none given, as somebody who never looked on their own does. */
  summary(agentId: string, conversation: string, reader?: string): ConversationFacts {
    const found = this.facts.get(key(agentId, conversation));
    return found !== undefined ? seenBy({ ...found, ...(found.awaiting !== undefined ? { awaiting: { ...found.awaiting } } : {}) }, reader) : { agentId, conversation, unreadCount: 0 };
  }

  /**
   * When a conversation last moved for one person — their own exchange, or nobody's in particular — and whether something of
   * that is still unread by them (`reader`: the key their looks are kept under). Another person's exchange is in neither.
   */
  movedFor(agentId: string, conversation: string, person: string, reader: string = person): { at?: string; unread: boolean } {
    const facts = this.facts.get(key(agentId, conversation));
    if (facts === undefined) return { unread: false };
    const own = [facts.movedBy?.[person], facts.movedForAll].filter(moved => moved !== undefined), look = facts.readers?.[reader], view = look ?? facts;
    const at = own.map(moved => moved.at).sort().at(-1), arrived = own.map(moved => moved.arrived).filter(time => time !== undefined).sort().at(-1);
    // Only this reader's own look is compared: the time kept for everybody moves when anybody speaks, and that is no look of theirs.
    const since = arrived !== undefined && (look?.lastViewedAt === undefined || arrived > look.lastViewedAt);
    return { ...(at !== undefined ? { at } : {}), unread: view.unreadCount > 0 && (view.marked === true || since) };
  }

  /** Every conversation with a fact on it, for the roster, each as `reader` sees it. */
  all(reader?: string): ConversationFacts[] {
    return [...this.facts.values()].map(facts => seenBy(facts, reader));
  }

  /** Whether the conversation has something the person has not seen. */
  hasUnread(agentId: string, conversation: string): boolean {
    const facts = this.summary(agentId, conversation);
    return facts.unreadCount > 0 || (facts.lastActivityAt !== undefined && (facts.lastViewedAt === undefined || facts.lastActivityAt > facts.lastViewedAt));
  }

  private write(line: Line): void {
    this.apply(line);
    if (this.path === undefined) return;
    try {
      appendLine(this.path, JSON.stringify(line));
      this.lines += 1;
      if (this.lines > COMPACT_AT) this.compact();
    } catch {
      // A ledger that cannot write still answers for this process.
    }
  }

  private apply(line: Line): void {
    if (line.kind === "state") {
      const { facts } = line, last = facts.lastActivityAt;
      const before = facts.movedBy === undefined && facts.movedForAll === undefined && last !== undefined ? { at: last, ...((facts.unreadCount ?? 0) > 0 ? { arrived: last } : {}) } : facts.movedForAll; // from before exchanges had a person
      this.facts.set(key(facts.agentId, facts.conversation), { ...facts, unreadCount: facts.unreadCount ?? 0, ...(before !== undefined ? { movedForAll: before } : {}) });
      return;
    }
    const k = key(line.agentId, line.conversation);
    const facts = this.facts.get(k) ?? { agentId: line.agentId, conversation: line.conversation, unreadCount: 0 };
    switch (line.kind) {
      case "activity": {
        facts.lastActivityAt = line.at;
        const was = line.person === undefined ? facts.movedForAll : facts.movedBy?.[line.person];
        const moved: Moved = { ...was, at: line.at, ...(line.unread ? { arrived: line.at } : {}) };
        if (line.person === undefined) facts.movedForAll = moved;
        else facts.movedBy = { ...facts.movedBy, [line.person]: moved };
        if (line.unread) for (const view of [facts, ...Object.values(facts.readers ?? {})]) view.unreadCount += 1; // unread to every reader
        else facts.lastViewedAt = line.at; // the person was looking, or speaking: seen as it lands
        break;
      }
      case "viewed": {
        const view = viewOf(facts, line.reader);
        view.lastViewedAt = line.at;
        view.unreadCount = 0;
        delete view.marked;
        if (line.reader === undefined) for (const moved of [facts.movedForAll, ...Object.values(facts.movedBy ?? {})]) delete moved?.arrived; // everybody looked
        break;
      }
      case "unread": {
        const view = viewOf(facts, line.reader);
        view.unreadCount = Math.max(view.unreadCount, 1);
        view.marked = true;
        // The view time steps behind the last activity, so "new since you" has something to sit above.
        if (facts.lastActivityAt !== undefined) view.lastViewedAt = new Date(Date.parse(facts.lastActivityAt) - 1).toISOString();
        break;
      }
      case "awaiting":
        if (line.awaiting === null) delete facts.awaiting;
        else facts.awaiting = { ...line.awaiting };
        break;
    }
    this.facts.set(k, facts);
  }

  /** The file as one line per conversation: the state is what matters, not the history of clicks. */
  private compact(): void {
    if (this.path === undefined) return;
    const lines = [...this.facts.values()].map(facts => JSON.stringify({ kind: "state", facts } satisfies Line));
    writeSnapshot(this.path, lines.length > 0 ? `${lines.join("\n")}\n` : ""); // whole or not at all: a stop here used to lose every unread count (INV-2848)
    this.lines = lines.length;
  }

  private restore(path: string): void {
    if (!existsSync(path)) return;
    let raw: string;
    try {
      raw = readFileSync(path, "utf8");
    } catch {
      return;
    }
    for (const text of raw.split("\n")) {
      if (text.trim() === "") continue;
      try {
        this.apply(JSON.parse(text) as Line);
        this.lines += 1;
      } catch {
        // A torn line is skipped; the facts before and after it still hold.
      }
    }
  }
}

/** The view a look writes: the reader's own, begun from what everybody had; none named, everybody's. */
function viewOf(facts: ConversationFacts, reader: string | undefined): ReaderView {
  if (reader === undefined) return facts;
  facts.readers ??= {};
  facts.readers[reader] ??= { ...(facts.lastViewedAt !== undefined ? { lastViewedAt: facts.lastViewedAt } : {}), unreadCount: facts.unreadCount };
  return facts.readers[reader];
}

/** A conversation's facts as one reader sees them: their own look when they have one, else everybody's; never the other readers'. */
export function seenBy(facts: ConversationFacts, reader: string | undefined): ConversationFacts {
  const { readers, lastViewedAt, unreadCount, marked: _marked, movedBy: _movedBy, movedForAll: _movedForAll, ...rest } = facts; // whose exchanges they were is nobody else's to read
  const view = (reader !== undefined ? readers?.[reader] : undefined) ?? { ...(lastViewedAt !== undefined ? { lastViewedAt } : {}), unreadCount };
  return { ...rest, ...(view.lastViewedAt !== undefined ? { lastViewedAt: view.lastViewedAt } : {}), unreadCount: view.unreadCount };
}

function sameAwaiting(a: Awaiting | undefined, b: Awaiting | undefined): boolean {
  if (a === undefined || b === undefined) return a === b;
  return a.kind === b.kind && a.reason === b.reason;
}

/** The row's one marker, in the order that matters to a person: blocked beats unread beats working. */
export function rowMarker(facts: Pick<ConversationFacts, "unreadCount" | "awaiting">, working: boolean): "blocked" | "unread" | "working" | undefined {
  if (facts.awaiting !== undefined) return "blocked";
  if (facts.unreadCount > 0) return "unread";
  return working ? "working" : undefined;
}

/** What an inbound bus message is to this ledger: the person's words, a door's, a teammate's, or the host's own. */
export function activityOfInbound(message: { fromId: string; synthetic?: boolean; origin?: string; messageId?: string }): ActivityKind | QuietKind {
  if (message.synthetic === true || message.origin !== undefined) return "hostPrompt";
  // A message with the door's own id came through a door (INV-613); the web and MCP mint none.
  if (message.fromId === "user") return message.messageId !== undefined ? "channelIn" : "personSaid";
  return "peerMessage";
}
