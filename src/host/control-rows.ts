/**
 * PROTOTYPE (INV-3508) — not for merge. The real bus and the real work attention on rows found by identity: the same
 * public faces as the inbox ledger and the work-root persistence, kept in tables of the control store instead of lines
 * that are read whole. What decides anything — who may act, what a late result becomes, what a stop revokes — stays
 * where it is; only where the facts are kept and how they are found changes.
 */
import type { StatementSync } from "node:sqlite";
import { Inbox, type Admitted } from "../agents/inbox.ts";
import { messageWorkId, type CancelledWork, type CurrentWork, type RootPersistence } from "../agents/work-attention.ts";
import type { InboundMessage } from "../agents/admitted-message.ts";
import { appended, controlDb, transaction, writing } from "./control-store.ts";

const statements = new Map<string, StatementSync>();
const q = (sql: string): StatementSync => { let s = statements.get(sql); if (!s) statements.set(sql, s = controlDb()!.prepare(sql)); return s; };
/** One row written: under the store's version check, counted as a write for fault injection. */
const write = (sql: string, ...args: (string | number | null)[]) => transaction(() => { writing(); const result = q(sql).run(...args); appended(); return result; });

export function openControlRows(): void {
  statements.clear();
  controlDb()!.exec(`
    CREATE TABLE IF NOT EXISTS inbox_rows (seq INTEGER PRIMARY KEY AUTOINCREMENT, agent TEXT NOT NULL, state TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, at TEXT NOT NULL, message TEXT NOT NULL, why TEXT, again INTEGER, work TEXT, message_id TEXT);
    CREATE INDEX IF NOT EXISTS inbox_rows_work ON inbox_rows(work) WHERE state = 'pending';
    CREATE INDEX IF NOT EXISTS inbox_rows_message ON inbox_rows(message_id) WHERE state = 'pending';
    CREATE INDEX IF NOT EXISTS inbox_rows_pending ON inbox_rows(seq) WHERE state = 'pending';
    CREATE INDEX IF NOT EXISTS inbox_rows_agent ON inbox_rows(agent, seq) WHERE state = 'pending';
    CREATE TABLE IF NOT EXISTS work_rows (id TEXT PRIMARY KEY, owner TEXT NOT NULL, conversation TEXT NOT NULL, status TEXT NOT NULL, generation INTEGER NOT NULL DEFAULT 0, record TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS work_rows_open ON work_rows(status) WHERE status IN ('running', 'waiting');
    CREATE INDEX IF NOT EXISTS work_rows_generation ON work_rows(owner, conversation, generation);
    CREATE TABLE IF NOT EXISTS work_stops (id TEXT PRIMARY KEY, record TEXT NOT NULL, unfinished INTEGER NOT NULL DEFAULT 0);
    CREATE INDEX IF NOT EXISTS work_stops_unfinished ON work_stops(id) WHERE unfinished = 1;
    CREATE TABLE IF NOT EXISTS stop_inputs (message TEXT PRIMARY KEY, stop TEXT NOT NULL) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS conversation_rows (owner TEXT NOT NULL, conversation TEXT NOT NULL, focus TEXT, generation INTEGER NOT NULL DEFAULT 0, version INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (owner, conversation)) WITHOUT ROWID;`);
  if (!(controlDb()!.prepare("SELECT name FROM pragma_table_info('inbox_rows')").all() as { name: string }[]).some(column => column.name === "turn")) controlDb()!.exec("ALTER TABLE inbox_rows ADD COLUMN turn TEXT");
  controlDb()!.exec("CREATE INDEX IF NOT EXISTS inbox_rows_turn ON inbox_rows(turn) WHERE turn IS NOT NULL");
  // A store written before conversations were kept: how far each conversation's generations went is in its requests, read
  // once. Which request each was on was never written down, and is not made up here: it stays unknown until one is taken up.
  if (!controlDb()!.prepare("SELECT 1 FROM stop_inputs LIMIT 1").get())
    controlDb()!.exec("INSERT OR IGNORE INTO stop_inputs (message, stop) SELECT m.value, s.id FROM work_stops s, json_each(s.record, '$.sourceMessages') m");
  if (!controlDb()!.prepare("SELECT 1 FROM conversation_rows LIMIT 1").get())
    controlDb()!.exec("INSERT INTO conversation_rows (owner, conversation, generation) SELECT owner, conversation, max(generation) FROM work_rows GROUP BY owner, conversation");
}

/** The inbox's face, a row per message: taking or dropping one touches that row, and what is pending is an index read. */
export class RowInbox<T> extends Inbox<T> {
  constructor() { super(null); }
  override admit(agentId: string, message: T, now = new Date()): number | undefined {
    const names = message as InboundMessage;
    return Number(write("INSERT INTO inbox_rows (agent, state, at, message, work, message_id) VALUES (?, 'pending', ?, ?, ?, ?)", agentId, now.toISOString(), JSON.stringify(message), messageWorkId(names) ?? names.noticeOf ?? null, names.id ?? null).lastInsertRowid);
  }
  override revise(seq: number, _agentId: string, message: T, at: string): void {
    if (Number(write("UPDATE inbox_rows SET message = ?, at = ? WHERE seq = ? AND state = 'pending'", JSON.stringify(message), at, seq).changes) === 0) throw new Error("Cannot revise pending inbox admission");
  }
  /** One commit: the row is the turn's, and whatever that makes true elsewhere (`onStart`) is written with it or not at all. */
  override start(seqs: readonly (number | undefined)[], turn?: string): void {
    transaction(() => {
      for (const seq of seqs) {
        const row = seq === undefined ? undefined : this.waiting(seq);
        if (!row) continue;
        write("UPDATE inbox_rows SET state = 'started', turn = ? WHERE seq = ? AND state = 'pending'", turn ?? null, row.seq);
        this.onStart?.(row.seq, turn, row.message);
      }
    });
  }
  /** The messages a turn took, by its id. */
  takenBy(turn: string): string[] { return (q("SELECT message_id FROM inbox_rows WHERE turn = ? ORDER BY seq").all(turn) as { message_id: string | null }[]).flatMap(row => row.message_id === null ? [] : [row.message_id]); }
  override attempt(seq: number | undefined, failureClass: string): number {
    if (seq === undefined) return 0;
    if (Number(write("UPDATE inbox_rows SET attempts = attempts + 1, why = ? WHERE seq = ? AND state = 'pending'", failureClass, seq).changes) === 0) return 0;
    return Number((q("SELECT attempts FROM inbox_rows WHERE seq = ?").get(seq) as { attempts: number }).attempts);
  }
  override waitingOf(agentId: string): Map<number, T> {
    return new Map((q("SELECT seq, message FROM inbox_rows WHERE state = 'pending' AND agent = ? ORDER BY seq").all(agentId) as { seq: number; message: string }[]).map(row => [row.seq, JSON.parse(row.message) as T]));
  }
  override waiting(seq: number): Admitted<T> | undefined {
    const row = q("SELECT seq, agent, at, message FROM inbox_rows WHERE seq = ? AND state = 'pending'").get(seq) as { seq: number; agent: string; at: string; message: string } | undefined;
    return row && { seq: row.seq, agentId: row.agent, at: row.at, message: JSON.parse(row.message) as T };
  }
  override dropMessages(ids: readonly string[], why: string): number {
    return transaction(() => {
      let dropped = 0;
      for (const id of ids) for (const row of q("SELECT seq FROM inbox_rows WHERE state = 'pending' AND message_id = ?").all(id) as { seq: number }[]) if (this.drop(row.seq, why)) dropped += 1;
      return dropped;
    });
  }
  override isPending(seq: number): boolean { return q("SELECT 1 FROM inbox_rows WHERE seq = ? AND state = 'pending'").get(seq) !== undefined; }
  override drop(seq: number | undefined, why?: string, again?: number): boolean {
    if (seq === undefined) return false;
    return Number(write("UPDATE inbox_rows SET state = 'dropped', why = ?, again = ? WHERE seq = ? AND state = 'pending'", why ?? null, again ?? null, seq).changes) > 0;
  }
  /** What is still waiting for a stopped request — sent for it, about it, or one of the messages it was begun from — is closed,
   *  found by the request, not by reading the queue. Returns the admissions closed. */
  override dropStopped(workId: string, inputs: readonly string[]): number[] {
    return transaction(() => {
      const seqs = new Set((q("SELECT seq FROM inbox_rows WHERE state = 'pending' AND work = ?").all(workId) as { seq: number }[]).map(row => row.seq));
      for (const id of inputs) for (const row of q("SELECT seq FROM inbox_rows WHERE state = 'pending' AND message_id = ?").all(id) as { seq: number }[]) seqs.add(row.seq);
      for (const seq of seqs) this.drop(seq, "request stopped");
      return [...seqs];
    });
  }
  override dropWhere(select: (item: Admitted<T>) => boolean): number {
    let dropped = 0;
    for (const item of this.pending()) if (select(item) && this.drop(item.seq)) dropped += 1;
    return dropped;
  }
  override pending(): Admitted<T>[] {
    return (q("SELECT seq, agent, at, message FROM inbox_rows WHERE state = 'pending' ORDER BY seq").all() as { seq: number; agent: string; at: string; message: string }[])
      .map(row => ({ seq: row.seq, agentId: row.agent, at: row.at, message: JSON.parse(row.message) as T }));
  }
}

/** The work roots' persistence, a row per request: open requests are loaded, any other is found by its id, and a save
 *  writes what it is given. It remembers nothing of its own, so there is nothing of its own to go wrong on a rollback. */
export class RowRoots implements RootPersistence {
  /** The open requests. Stops and conversations are not loaded: each is found by its key when it is asked for. */
  load(): { records: CurrentWork[]; cancellations: CancelledWork[] } {
    return { records: (q("SELECT record FROM work_rows WHERE status IN ('running', 'waiting')").all() as { record: string }[]).map(row => JSON.parse(row.record) as CurrentWork), cancellations: [] };
  }
  find(id: string): CurrentWork | undefined {
    const row = q("SELECT record FROM work_rows WHERE id = ?").get(id) as { record: string } | undefined;
    return row && JSON.parse(row.record) as CurrentWork;
  }
  conversation(owner: string, conversation: string): { focus?: string; generation: number } | undefined {
    const row = q("SELECT focus, generation FROM conversation_rows WHERE owner = ? AND conversation = ?").get(owner, conversation) as { focus: string | null; generation: number } | undefined;
    return row && { focus: row.focus ?? undefined, generation: row.generation };
  }
  saveFocus(rows: readonly { owner: string; conversation: string; focus?: string; generation: number }[]): void {
    for (const row of rows) write("INSERT INTO conversation_rows (owner, conversation, focus, generation) VALUES (?, ?, ?, ?) ON CONFLICT(owner, conversation) DO UPDATE SET focus = excluded.focus, generation = max(generation, excluded.generation), version = version + 1", row.owner, row.conversation, row.focus ?? null, row.generation);
  }
  stop(id: string): CancelledWork | undefined {
    const row = q("SELECT record FROM work_stops WHERE id = ?").get(id) as { record: string } | undefined;
    return row && JSON.parse(row.record) as CancelledWork;
  }
  /** Stops with something still to clean up, a page at a time: what a recovery works from, whatever is in memory. */
  unfinishedStops(limit: number, after = ""): CancelledWork[] {
    return (q("SELECT record FROM work_stops WHERE unfinished = 1 AND id > ? ORDER BY id LIMIT ?").all(after, limit) as { record: string }[]).map(row => JSON.parse(row.record) as CancelledWork);
  }
  stoppedInput(messageId: string): boolean { return q("SELECT 1 FROM stop_inputs WHERE message = ?").get(messageId) !== undefined; }
  save(records: readonly CurrentWork[], cancellations: readonly CancelledWork[]): void {
    transaction(() => {
      for (const row of records) {
        write("INSERT INTO work_rows (id, owner, conversation, status, generation, record) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET status = excluded.status, generation = excluded.generation, record = excluded.record", row.id, row.owner, row.conversation, row.status, row.generation, JSON.stringify(row));
        // How far a conversation's generations have gone is the conversation's: it does not go back when a request leaves memory.
        q("INSERT INTO conversation_rows (owner, conversation, generation) VALUES (?, ?, ?) ON CONFLICT(owner, conversation) DO UPDATE SET generation = max(generation, excluded.generation)").run(row.owner, row.conversation, row.generation);
      }
      for (const row of cancellations) {
        write("INSERT INTO work_stops (id, record, unfinished) VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET record = excluded.record, unfinished = excluded.unfinished", row.id, JSON.stringify(row), row.resources.some(item => item.state !== "confirmed") ? 1 : 0);
        for (const id of row.sourceMessages ?? [row.id]) q("INSERT OR IGNORE INTO stop_inputs (message, stop) VALUES (?, ?)").run(id, row.id);
      }
    });
  }
}
