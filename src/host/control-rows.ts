/**
 * PROTOTYPE (INV-3508) — not for merge. The real bus and the real work attention on rows found by identity: the same
 * public faces as the inbox ledger and the work-root persistence, kept in tables of the control store instead of lines
 * that are read whole. What decides anything — who may act, what a late result becomes, what a stop revokes — stays
 * where it is; only where the facts are kept and how they are found changes.
 */
import type { StatementSync } from "node:sqlite";
import { Inbox, type Admitted } from "../agents/inbox.ts";
import type { CancelledWork, CurrentWork, RootPersistence } from "../agents/work-attention.ts";
import { appended, controlDb, transaction, writing } from "./control-store.ts";

const statements = new Map<string, StatementSync>();
const q = (sql: string): StatementSync => { let s = statements.get(sql); if (!s) statements.set(sql, s = controlDb()!.prepare(sql)); return s; };
/** One row written: under the store's version check, counted as a write for fault injection. */
const write = (sql: string, ...args: (string | number | null)[]) => { const result = transaction(() => { writing(); return q(sql).run(...args); }); appended(); return result; };

export function openControlRows(): void {
  statements.clear();
  controlDb()!.exec(`
    CREATE TABLE IF NOT EXISTS inbox_rows (seq INTEGER PRIMARY KEY AUTOINCREMENT, agent TEXT NOT NULL, state TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, at TEXT NOT NULL, message TEXT NOT NULL, why TEXT, again INTEGER);
    CREATE INDEX IF NOT EXISTS inbox_rows_pending ON inbox_rows(seq) WHERE state = 'pending';
    CREATE TABLE IF NOT EXISTS work_rows (id TEXT PRIMARY KEY, owner TEXT NOT NULL, conversation TEXT NOT NULL, status TEXT NOT NULL, record TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS work_rows_open ON work_rows(owner, conversation) WHERE status IN ('running', 'waiting');
    CREATE TABLE IF NOT EXISTS work_stops (id TEXT PRIMARY KEY, record TEXT NOT NULL);`);
}

/** The inbox's face, a row per message: taking or dropping one touches that row, and what is pending is an index read. */
export class RowInbox<T> extends Inbox<T> {
  constructor() { super(null); }
  override admit(agentId: string, message: T, now = new Date()): number | undefined {
    return Number(write("INSERT INTO inbox_rows (agent, state, at, message) VALUES (?, 'pending', ?, ?)", agentId, now.toISOString(), JSON.stringify(message)).lastInsertRowid);
  }
  override revise(seq: number, _agentId: string, message: T, at: string): void {
    if (Number(write("UPDATE inbox_rows SET message = ?, at = ? WHERE seq = ? AND state = 'pending'", JSON.stringify(message), at, seq).changes) === 0) throw new Error("Cannot revise pending inbox admission");
  }
  override start(seqs: readonly (number | undefined)[]): void {
    transaction(() => { for (const seq of seqs) if (seq !== undefined) write("UPDATE inbox_rows SET state = 'started' WHERE seq = ? AND state = 'pending'", seq); });
  }
  override attempt(seq: number | undefined, failureClass: string): number {
    if (seq === undefined) return 0;
    if (Number(write("UPDATE inbox_rows SET attempts = attempts + 1, why = ? WHERE seq = ? AND state = 'pending'", failureClass, seq).changes) === 0) return 0;
    return Number((q("SELECT attempts FROM inbox_rows WHERE seq = ?").get(seq) as { attempts: number }).attempts);
  }
  override drop(seq: number | undefined, why?: string, again?: number): boolean {
    if (seq === undefined) return false;
    return Number(write("UPDATE inbox_rows SET state = 'dropped', why = ?, again = ? WHERE seq = ? AND state = 'pending'", why ?? null, again ?? null, seq).changes) > 0;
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

/** The work roots' persistence, a row per request: a save writes the requests that changed and nothing else. */
export class RowRoots implements RootPersistence {
  private readonly stops = new Set<string>();
  load(): { records: CurrentWork[]; cancellations: CancelledWork[] } {
    const cancellations = (q("SELECT record FROM work_stops").all() as { record: string }[]).map(row => JSON.parse(row.record) as CancelledWork);
    for (const row of cancellations) this.stops.add(row.id);
    return { records: (q("SELECT record FROM work_rows").all() as { record: string }[]).map(row => JSON.parse(row.record) as CurrentWork), cancellations };
  }
  save(records: readonly CurrentWork[], cancellations: readonly CancelledWork[]): void {
    transaction(() => {
      for (const row of records) write("INSERT INTO work_rows (id, owner, conversation, status, record) VALUES (?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET status = excluded.status, record = excluded.record", row.id, row.owner, row.conversation, row.status, JSON.stringify(row));
      for (const row of cancellations) if (!this.stops.has(row.id)) { write("INSERT OR IGNORE INTO work_stops (id, record) VALUES (?, ?)", row.id, JSON.stringify(row)); this.stops.add(row.id); }
    });
  }
}
