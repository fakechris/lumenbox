/**
 * What an agent asked a person for and is still waiting on, kept by the wait's own id and on disk (INV-2849).
 *
 * Three such waits lived only in memory, each keyed by something borrowed. A secret request was kept under the
 * secret's name, so a second agent asking for the same name erased the first agent's request without a word. A
 * desktop handed to a person was kept under the agent, so a second handover replaced the first. A question put in a
 * chat was kept by the chat's side only. A restart emptied all three while the agent's instruction ("you will be told
 * what they saved", "wait for the hand-back") stood, and a cancelled work deleted its rows without telling anything
 * that showed them.
 *
 * Here a wait is asked once, under an id made for it, and ends once, through `end`: the ending is appended to the
 * ledger, the wait leaves the table, and every listener is told how it ended, in the words an approval's ending uses
 * (approval-ending.ts) — answered, refused, expired, or withdrawn with what it was for. The ledger is replayed at
 * start: whatever was asked and not settled is still waiting, and can still be answered.
 *
 * A record, never compacted: a few lines per ask.
 */

import { randomBytes } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import type { WorkStamp } from "../agents/work-attention.ts";
import type { Unallowed, Withdrawal } from "./approval-ending.ts";
import { appendLine, type LedgerKind, readRecords } from "./jsonl.ts";
import { Notifier } from "./notifier.ts";

export const LEDGER_KIND: LedgerKind = "record";

/** How a wait on a person ends: they gave what was asked, or one of the endings an approval has that is not "allowed". */
export type WaitEnding = { how: "answered"; by: string } | Unallowed;

/** What every wait carries, whatever it asks for. */
export interface PersonWait {
  /** Made for this wait when it was asked; what every table, event and answer names. */
  waitId: string;
  agentId: string;
  principalId?: string;
  /** The roster person the asking turn ran for: whose the wait is (turn-principal.ts `askedBy`). */
  personId?: string;
  at: string;
  work?: WorkStamp;
  conversation?: string;
}

export interface WaitSettlement<T extends PersonWait> {
  wait: T;
  ending: WaitEnding;
}

type Line<T> = { event: "asked"; wait: T } | { event: "settled"; waitId: string; at: string; ending: WaitEnding };

export class PersonWaits<T extends PersonWait> {
  private readonly waiting = new Map<string, T>();
  private readonly told: Notifier<WaitSettlement<T>>;

  /** `path`: the ledger, replayed now; null keeps the waits in memory only, which is what a test wants and a host must not. */
  constructor(
    private readonly path: string | null,
    private readonly log: (line: string) => void = () => {},
    private readonly now: () => Date = () => new Date()
  ) {
    this.told = new Notifier<WaitSettlement<T>>(error => log(`waits: a listener failed: ${error instanceof Error ? error.message : String(error)}`));
    if (path !== null) this.replay(path);
  }

  /** An id for a new wait: unique, and short enough to say. */
  newId(prefix: string): string {
    return `${prefix}-${randomBytes(6).toString("hex")}`;
  }

  /** Starts waiting. Written down first, so a restart finds it. */
  ask(wait: T): T {
    this.append({ event: "asked", wait });
    this.waiting.set(wait.waitId, wait);
    return wait;
  }

  /** The one exit: the wait ends as `ending`, is written down, leaves the table, and every listener is told. Undefined when it was not waiting. */
  end(waitId: string, ending: WaitEnding): T | undefined {
    const wait = this.waiting.get(waitId);
    if (wait === undefined) return undefined;
    this.waiting.delete(waitId);
    this.append({ event: "settled", waitId, at: this.now().toISOString(), ending });
    this.told.notify({ wait, ending });
    return wait;
  }

  /** Withdraws every wait `owned` picks, with what it was for; the waits it ended. */
  withdraw(owned: (wait: T) => boolean, why: Withdrawal, by: string, reason?: string): T[] {
    return this.list().filter(owned).filter(wait => this.end(wait.waitId, { how: "withdrawn", why, by, ...(reason !== undefined ? { reason } : {}) }) !== undefined);
  }

  get(waitId: string): T | undefined {
    return this.waiting.get(waitId);
  }

  /** Everything still waiting, oldest first. */
  list(): T[] {
    return [...this.waiting.values()];
  }

  /** Subscribes to every ending; the function returned unsubscribes. */
  on(listener: (settlement: WaitSettlement<T>) => unknown): () => void {
    return this.told.on(listener);
  }

  private append(line: Line<T>): void {
    if (this.path === null) return;
    try {
      mkdirSync(dirname(this.path), { recursive: true });
      appendLine(this.path, JSON.stringify(line));
    } catch (error) {
      // A wait the ledger could not record is still a wait: it is answered in this process, and lost only by a restart.
      this.log(`waits: cannot write ${this.path} (${error instanceof Error ? error.message : String(error)})`);
    }
  }

  private replay(path: string): void {
    const lines = readRecords<Line<T>>(path, (number, detail) => this.log(`waits: ${path} line ${number} skipped (${detail})`));
    for (const line of lines) {
      if (line.event === "asked" && typeof line.wait?.waitId === "string") this.waiting.set(line.wait.waitId, line.wait);
      else if (line.event === "settled") this.waiting.delete(line.waitId);
    }
  }
}
