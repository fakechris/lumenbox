/**
 * PROTOTYPE (INV-3508) — not for merge. One seam under the line-per-record ledgers: with a store opened, the ledgers
 * named to it keep their lines in one SQLite database and several appends can commit together; without one, files as
 * before. It also counts completed appends and stops the process after the n-th, for fault injection at every write
 * boundary in either mode.
 */
import { DatabaseSync } from "node:sqlite";
import { basename } from "node:path";

let db: DatabaseSync | undefined, held = new Set<string>(), depth = 0, appends = 0, known = 0, fenced = true, wrote = false;
const cutAfter = Number(process.env.PROTO_CUT_AFTER ?? 0), throwAfter = Number(process.env.PROTO_THROW_AFTER ?? 0);
/** Another writer committed since this process loaded: what it holds in memory is no longer what the store holds. */
export class StaleWriter extends Error { constructor() { super("the control store was written by someone else since this state was loaded; reload before writing"); } }
export const stats = { appends: () => appends, commits: 0, rollbacks: 0, busy: 0, txnMs: [] as number[] };

export function openControlStore(path: string, files: readonly string[], synchronous: "FULL" | "NORMAL" = "FULL", busyMs = 0): void {
  db = new DatabaseSync(path);
  db.exec(`PRAGMA busy_timeout=${busyMs}; PRAGMA journal_mode=WAL; PRAGMA synchronous=${synchronous};
    CREATE TABLE IF NOT EXISTS log (id INTEGER PRIMARY KEY AUTOINCREMENT, file TEXT NOT NULL, line TEXT NOT NULL); CREATE INDEX IF NOT EXISTS log_file ON log(file, id);
    CREATE TABLE IF NOT EXISTS version (one INTEGER PRIMARY KEY CHECK (one = 1), n INTEGER NOT NULL); INSERT OR IGNORE INTO version VALUES (1, 0);`);
  held = new Set(files.map(file => basename(file)));
  known = version();
}
const version = (): number => Number((db!.prepare("SELECT n FROM version").get() as { n: number }).n);
/** Without the version check, to show what it prevents. */
export function unfenced(): void { fenced = false; }
/** The state in memory was loaded again from the store: it may write again. */
export function reloaded(): void { if (db) known = version(); }
export function closeControlStore(): void { db?.close(); db = undefined; held = new Set(); }
export const controlDb = (): DatabaseSync | undefined => db;
const holds = (path: string) => db !== undefined && held.has(basename(path));

/** Called by every append once its write has returned, in either mode. */
export function appended(): void {
  appends += 1;
  if (cutAfter > 0 && appends === cutAfter) process.kill(process.pid, "SIGKILL");
  if (throwAfter > 0 && appends === throwAfter) throw new Error("injected failure after an append");
}
/** The first write of a transaction asserts that nobody else committed since this process loaded: a whole-snapshot write
 *  from a stale copy would silently undo the other writer's change, so the store refuses it instead. Held under the write lock. */
export function writing(): void {
  if (wrote) return;
  if (fenced && version() !== known) throw new StaleWriter();
  wrote = true;
}
/** True when the store took the line. */
export function controlAppend(path: string, record: string): boolean {
  if (!holds(path)) return false;
  transaction(() => { writing(); db!.prepare("INSERT INTO log (file, line) VALUES (?, ?)").run(basename(path), record); });
  return true;
}
export function controlText(path: string): string | undefined {
  if (!holds(path)) return undefined;
  return (db!.prepare("SELECT line FROM log WHERE file = ? ORDER BY id").all(basename(path)) as { line: string }[]).map(row => row.line).join("\n");
}
export function controlClear(path: string): boolean {
  if (!holds(path)) return false;
  transaction(() => { writing(); db!.prepare("DELETE FROM log WHERE file = ?").run(basename(path)); });
  return true;
}
/** Everything appended inside commits together or not at all. Nested calls join the outer one. Without a store, runs as it is. */
export function transaction<T>(run: () => T): T {
  if (db === undefined || depth > 0) return run();
  const started = performance.now();
  try { db.exec("BEGIN IMMEDIATE"); } catch (error) { stats.busy += 1; throw error; }
  depth += 1; wrote = false;
  let value: T;
  try {
    value = run();
    if (wrote) db.exec("UPDATE version SET n = n + 1");
    db.exec("COMMIT");
  } catch (error) {
    // One exit for a failed body and a failed COMMIT alike: the depth is given back once, below.
    try { db.exec("ROLLBACK"); } catch { /* already ended */ }
    stats.rollbacks += 1;
    throw error;
  } finally { depth -= 1; }
  if (wrote) known += 1;
  wrote = false;
  stats.commits += 1; stats.txnMs.push(performance.now() - started);
  return value;
}
