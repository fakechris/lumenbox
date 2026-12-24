/**
 * Work that has been accepted but not yet begun.
 *
 * The gap this closes: `/api/prompt` returns 202 and the message goes into a `Map` in the bus. A
 * person's request was accepted, they were told so, and the only record of it lived in the memory of
 * a process that could be killed a millisecond later. The same is true of an inter-agent message
 * whose sender was told "Sent to Bob". Everything else durable here — transcripts, memory, plans,
 * usage, policy, schedules — records what *happened*; nothing recorded what had been *promised*.
 *
 * **Only what has not started is replayed, and that is the whole of the safety argument.** A message
 * is marked as started the moment a turn takes it, before anything runs. So the window this replays
 * is the one where nothing has executed yet: no tool has run, no money has been spent, nothing has
 * been written. Replaying it cannot duplicate a side effect because there are none to duplicate.
 *
 * The orchestrator defers `start` until the turn ledger has taken custody, carrying the
 * admitted message ids. Startup reconciles that handoff before either ledger replays.
 * Standalone bus runners without a recovery ledger keep the original start-before-run boundary.
 * Appends are process-crash checkpoints, not a power-loss/fsync guarantee.
 */

import { envNumber } from "../config.ts";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { appendLine, type LedgerKind } from "../host/jsonl.ts";
import { controlClear, controlText } from "../host/control-store.ts";
import { dirname, join } from "node:path";
import { agentboxHome } from "../config.ts";

/** Kept alongside the transcripts: same lifetime, same volume, same backup. */
export function inboxPath(): string {
  return process.env.AGENTBOX_INBOX_LOG ?? join(agentboxHome(), "inbox.jsonl");
}

/**
 * What is outstanding for an agent. Emptied when nothing is — which is what a queue is
 * for, and is why the message a person actually sent is now kept elsewhere (messages.ts).
 */
export const LEDGER_KIND: LedgerKind = "queue";

/**
 * Rewritten once it passes this many lines *and* nothing is outstanding.
 *
 * Both conditions, because compacting with work outstanding means rewriting the very records that
 * are still needed, and the point of the file is that it is only ever appended to while anything
 * depends on it.
 */
const COMPACT_AT = envNumber("AGENTBOX_INBOX_COMPACT_AT", 5_000);

interface AdmitRecord<T> {
  seq: number;
  event: "admitted";
  agentId: string;
  at: string;
  message: T;
}

interface StartRecord {
  seq: number;
  event: "started";
  /** The turn that took it, when it had a name. */
  turn?: string;
}

/**
 * An admitted message that must not be replayed: its work was cancelled by something that
 * knows better than the inbox — the fork ledger's startup sweep (docs/32 §1), which is the
 * authority for `fork/*` conversations. Read exactly like `started`.
 */
interface DropRecord {
  seq: number;
  event: "dropped";
  /** Why it will not run, when whoever dropped it said (INV-2850). `requeued`: admitted again under `as`. */
  why?: string;
  as?: number;
}

/**
 * A turn tried to begin on this message and could not (INV-2850): the message stays admitted, to be
 * recovered at the next start, and this line is the count of such tries. A reader that does not know
 * the event skips it, so the message is still replayed.
 */
interface AttemptRecord {
  seq: number;
  event: "attempted";
  at: string;
  /** The failure's class, as the turn outcome named it. */
  class: string;
}

type InboxRecord<T> = AdmitRecord<T> | StartRecord | DropRecord | AttemptRecord;

/** One admitted-but-unstarted item, as it comes back after a restart. */
export interface Admitted<T> {
  seq: number;
  agentId: string;
  at: string;
  message: T;
}

export class Inbox<T> {
  private nextSeq = 1;
  private lines = 0;
  /** Admitted and not yet started, so compaction can tell whether anything depends on the file. */
  private outstanding = 0;
  /** Sequences admitted and neither started nor dropped, so `drop` cannot miscount. */
  private readonly pendingSeqs = new Set<number>();
  /** How many turns failed to begin on each pending sequence, as the file says: it survives a restart. */
  private readonly attempts = new Map<number, number>();

  private readonly path: string | undefined;

  /**
   * `null` means keep no file; omitted means the default path.
   *
   * Two words for two states, because one `undefined` for both is how this file's first version
   * wrote into the developer's home directory from a test that asked for no inbox at all — a
   * default parameter fires on an explicit `undefined` just as it does on an absent argument. The
   * same conflation this review keeps finding, committed while fixing instances of it.
   */
  constructor(
    path: string | null = inboxPath(),
    private readonly onWarn: (message: string) => void = () => {}
  ) {
    this.path = path ?? undefined;
    const pending = this.read();
    this.outstanding = pending.length;
    for (const item of pending) this.pendingSeqs.add(item.seq);
  }

  /**
   * Records that this message has been accepted, and returns the handle that marks it started.
   *
   * Returns `undefined` when there is no file to write to, which is what a test wants and what a
   * caller uses to tell "nothing was recorded" from "record 0".
   */
  admit(agentId: string, message: T, now = new Date()): number | undefined {
    if (this.path === undefined) return undefined;
    const seq = this.nextSeq++;
    const record: AdmitRecord<T> = {
      seq,
      event: "admitted",
      agentId,
      at: now.toISOString(),
      message,
    };
    if (!this.append(record)) throw new Error("Cannot persist inbox admission");
    this.outstanding += 1;
    this.pendingSeqs.add(seq);
    return seq;
  }

  /** Replace the payload of an unstarted admission under the same sequence and timestamp. */
  revise(seq: number, agentId: string, message: T, at: string): void {
    if (!this.pendingSeqs.has(seq) || !this.append({ seq, event: "admitted", agentId, message, at })) {
      throw new Error("Cannot revise pending inbox admission");
    }
  }

  /**
   * What else becomes true when a turn takes a message, said inside the same write: set by whoever keeps those facts (the
   * bus, for the work attention). A store with rows hands over the message as it was kept; this one only its sequence.
   */
  onStart?: (seq: number, turn: string | undefined, message?: T) => void;
  /** Records that a turn has taken these messages — `turn`, when it has a name. Called before anything runs. */
  start(seqs: readonly (number | undefined)[], turn?: string): void {
    for (const seq of seqs) {
      if (seq === undefined) continue;
      if (!this.pendingSeqs.has(seq)) continue;
      if (!this.append({ seq, event: "started", ...(turn !== undefined ? { turn } : {}) })) throw new Error("Cannot persist inbox start");
      this.onStart?.(seq, turn);
      if (this.pendingSeqs.delete(seq)) {
        this.outstanding = Math.max(0, this.outstanding - 1);
      }
    }
    if (this.outstanding === 0 && this.lines > COMPACT_AT) this.compact();
  }

  /**
   * A turn failed to begin on this message: it stays admitted, and the try is counted on the record.
   * Returns how many there have been, 0 when the sequence is not pending or the line could not be written.
   */
  attempt(seq: number | undefined, failureClass: string, now = new Date()): number {
    if (seq === undefined || !this.pendingSeqs.has(seq)) return 0;
    if (!this.append({ seq, event: "attempted", at: now.toISOString(), class: failureClass })) return 0;
    const count = (this.attempts.get(seq) ?? 0) + 1;
    this.attempts.set(seq, count);
    return count;
  }

  /** Everything accepted that no turn ever took. In admission order. */
  /**
   * Cancels an admitted message so a replay never runs it. Only a sequence that is actually
   * pending counts against `outstanding` — a started or unknown one is ignored, so a sweep
   * cannot make unrelated pending work look absent and trigger a compaction that deletes it.
   */
  /** Closes what is still waiting for a stopped request. Here by reading what is pending; a store with rows finds it by the request. */
  dropStopped(_workId: string, _inputs: readonly string[], stopped: (message: T) => boolean = () => false): number[] {
    const seqs: number[] = [];
    for (const item of this.read()) if (stopped(item.message) && this.drop(item.seq, "request stopped")) seqs.push(item.seq);
    return seqs;
  }
  /** Everything of one agent's that is still waiting to be started, as the record has it now, by admission. */
  waitingOf(agentId: string): Map<number, T> { return new Map(this.read().filter(item => item.agentId === agentId && this.pendingSeqs.has(item.seq)).map(item => [item.seq, item.message])); }
  /** The admission as the record has it now, if it is still waiting to be started. */
  waiting(seq: number): Admitted<T> | undefined { return this.pendingSeqs.has(seq) ? this.read().find(item => item.seq === seq) : undefined; }
  /** Closes the messages with these ids that are still waiting to be started. Returns how many. */
  dropMessages(ids: readonly string[], why: string): number {
    let dropped = 0;
    for (const item of this.read()) if (ids.includes((item.message as { id?: string }).id ?? "") && this.drop(item.seq, why)) dropped += 1;
    return dropped;
  }
  /** Whether this admission is still waiting to be started, as the record has it now. */
  isPending(seq: number): boolean { return this.pendingSeqs.has(seq); }
  drop(seq: number | undefined, why?: string, again?: number): boolean {
    if (seq === undefined || !this.pendingSeqs.has(seq)) return false;
    if (!this.append({ seq, event: "dropped", ...(why !== undefined ? { why } : {}), ...(again !== undefined ? { as: again } : {}) })) return false;
    this.pendingSeqs.delete(seq);
    this.outstanding = Math.max(0, this.outstanding - 1);
    return true;
  }

  /** Drops every pending message the predicate selects; returns how many. */
  dropWhere(select: (item: Admitted<T>) => boolean): number {
    let dropped = 0;
    for (const item of this.read()) {
      if (select(item) && this.drop(item.seq)) dropped += 1;
    }
    return dropped;
  }

  pending(): Admitted<T>[] {
    return this.read();
  }

  private append(record: InboxRecord<T>): boolean {
    if (this.path === undefined) return false;
    try {
      mkdirSync(dirname(this.path), { recursive: true });
      appendLine(this.path, JSON.stringify(record));
      this.lines += 1;
      return true;
    } catch (error) {
      // Admission and start callers fail closed; a drop can report false to its sweep.
      // Logging a failed write must never be mistaken for durable acknowledgement.
      const detail = error instanceof Error ? error.message : String(error);
      this.onWarn(`inbox: cannot write ${this.path} (${detail})`);
      return false;
    }
  }

  private read(): Admitted<T>[] {
    const stored = this.path === undefined ? undefined : controlText(this.path);
    if (this.path === undefined || (stored === undefined && !existsSync(this.path))) return [];
    const admitted = new Map<number, Admitted<T>>();
    this.attempts.clear();
    try {
      let lines = 0;
      for (const line of (stored ?? readFileSync(this.path, "utf8")).split("\n")) {
        if (line.trim() === "") continue;
        lines += 1;
        let record: InboxRecord<T>;
        try {
          record = JSON.parse(line) as InboxRecord<T>;
        } catch {
          // A torn last line is the normal cost of append-only. Skipping it loses at most one
          // message; refusing to read the file would lose every one of them.
          continue;
        }
        if (typeof record?.seq !== "number") continue;
        if (record.seq >= this.nextSeq) this.nextSeq = record.seq + 1;
        if (record.event === "admitted") {
          admitted.set(record.seq, {
            seq: record.seq,
            agentId: record.agentId,
            at: record.at,
            message: record.message,
          });
        } else if (record.event === "started" || record.event === "dropped") {
          admitted.delete(record.seq);
          this.attempts.delete(record.seq);
        } else if (record.event === "attempted") {
          this.attempts.set(record.seq, (this.attempts.get(record.seq) ?? 0) + 1);
        }
      }
      this.lines = lines;
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      this.onWarn(`inbox: cannot read ${this.path} (${detail})`);
      return [];
    }
    return [...admitted.values()].sort((a, b) => a.seq - b.seq);
  }

  /** Rewrites the file empty. Temp plus rename, so a reader never sees half a file. */
  private compact(): void {
    if (this.path === undefined) return;
    try {
      if (controlClear(this.path)) { this.lines = 0; return; }
      const temp = `${this.path}.${process.pid}.tmp`;
      writeFileSync(temp, "", "utf8");
      renameSync(temp, this.path);
      this.lines = 0;
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      this.onWarn(`inbox: cannot compact ${this.path} (${detail})`);
    }
  }
}
