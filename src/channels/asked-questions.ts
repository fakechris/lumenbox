/**
 * The questions put to people in chats, by question id: who was asked, through which door, in which chat (INV-2849).
 *
 * The host watches every question (host/question-expiry.ts) and keeps it across a restart. What only a chat knows —
 * whose press or `/answer` may answer it, and where — was a table in memory: after a restart a press on the card was
 * told "this question is no longer valid" while "Needs you" still listed the question and its clock still ran. The
 * table is now a ledger of its own (host/person-waits.ts), replayed at start.
 *
 * Whether a question still waits is the host's to say, and it is asked each time: one answered on the page, expired,
 * or withdrawn with its work is not answerable here either, without this table having to be told.
 */

import type { PersonWait, PersonWaits } from "../host/person-waits.ts";

export interface AskedInChat extends PersonWait {
  agentName: string;
  /** Who was asked: only they answer it. */
  identity: string;
  adapterName: string;
  /** The chat or thread it was asked in. */
  conversationKey: string;
  question: string;
  expiresAt: number;
}

export class AskedQuestions {
  private opened: PersonWaits<AskedInChat> | undefined;

  /** `open`: the ledger, opened on first use. `waits`: the host's answer to "does this question still wait". */
  constructor(private readonly open: () => PersonWaits<AskedInChat>, private readonly waits: (questionId: string) => boolean) {}

  private get ledger(): PersonWaits<AskedInChat> {
    this.opened ??= this.open();
    return this.opened;
  }

  /** A question was put in a chat. What this agent asked there before gives way to it, and what ran out of time is cleared. */
  asked(entry: Omit<AskedInChat, "waitId" | "at"> & { questionId: string }, now = Date.now()): void {
    const { questionId, ...asked } = entry;
    this.ledger.withdraw(old => old.agentId === entry.agentId && old.conversationKey === entry.conversationKey, "asker-withdrew", `agent:${entry.agentId}`, "asked again");
    for (const old of this.ledger.list()) {
      if (old.expiresAt <= now) this.ledger.end(old.waitId, { how: "expired", by: "host" });
      else if (!this.waits(old.waitId)) this.ledger.end(old.waitId, { how: "withdrawn", why: "wait-failed", by: "host", reason: "the question ended elsewhere" });
    }
    this.ledger.ask({ ...asked, waitId: questionId, at: new Date(now).toISOString() });
  }

  /** The question, while it can still be answered here: in time, and still waiting at the host. */
  live(questionId: string, now = Date.now()): AskedInChat | undefined {
    const asked = this.ledger.get(questionId);
    return asked !== undefined && asked.expiresAt > now && this.waits(questionId) ? asked : undefined;
  }

  /** Answered here, by a card's button or `/answer`. */
  answered(questionId: string, by: string): void {
    this.ledger.end(questionId, { how: "answered", by });
  }

  /** Whether a question still waits in this chat or thread: what holds a new context back. */
  waitingIn(conversationKey: string, now = Date.now()): boolean {
    return this.ledger.list().some(asked => asked.conversationKey === conversationKey && this.live(asked.waitId, now) !== undefined);
  }
}
