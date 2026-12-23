/**
 * PROTOTYPE (INV-3508) — not for merge. One seam under the line-per-record ledgers: with a store opened, the ledgers
 * named to it keep their lines in one SQLite database and several appends can commit together; without one, files as
 * before. It also counts completed appends and stops the process after the n-th, for fault injection at every write
 * boundary in either mode.
 */
import { DatabaseSync } from "node:sqlite";
import { basename } from "node:path";

let db: DatabaseSync | undefined, held = new Set<string>(), depth = 0, appends = 0, known = 0, fenced = true, wrote = false;
const cutAfter = Number(process.env.PROTO_CUT_AFTER ?? 0), cutAtCommit = Number(process.env.PROTO_CUT_AT_COMMIT ?? 0);
let throwAfter = Number(process.env.PROTO_THROW_AFTER ?? 0);
/** Fault injection: the write that brings the count to n throws. 0 turns it off. */
export function failAfterWrites(n: number): void { throwAfter = n; }
/** Another writer committed since this process loaded: what it holds in memory is no longer what the store holds. */
export class StaleWriter extends Error { constructor() { super("the control store was written by someone else since this state was loaded; reload before writing"); } }
export const stats = { appends: () => appends, commits: 0, rollbacks: 0, busy: 0, publishErrors: 0, txnMs: [] as number[] };
// The unit of work's two lists. What is said to the rest of the host — an event, a wake, a record of having sent — waits
// for the COMMIT; what a component changed in its own memory on the way is put back if there is none.
let said: { run: () => void; must: boolean }[] = [], undone: (() => void)[] = [], doomed = false;
/** A unit of work in which something failed does not commit, whoever caught the failure. */
export class RolledBack extends Error { constructor() { super("a part of this unit of work failed; none of it was committed"); } }
/** Said after a commit and failed, of the kind that has to happen: kept to be tried again. Each is something the committed
 *  rows also say — a message still pending is a wake still owed — so a restart that never retries them loses nothing. */
export const owed: (() => void)[] = [];
export function settleOwed(): number { const again = owed.splice(0); for (const run of again) { try { run(); } catch { owed.push(run); } } return owed.length; }
export const inTransaction = (): boolean => depth > 0;
/** Runs once the transaction has committed; at once when there is none. One that throws does not stop the others, and does
 *  not turn a committed operation into a failed one: the store is the truth, and a restart says again what is still owed. */
export function afterCommit(run: () => void, must = false): void { if (depth === 0) run(); else said.push({ run, must }); }
/** Runs if the transaction does not commit, newest first. Nothing to do when there is no transaction. */
export function onRollback(run: () => void): void { if (depth > 0) undone.push(run); }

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
  if (throwAfter > 0 && appends === throwAfter) { if (depth > 0) doomed = true; throw new Error("injected failure after an append"); }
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
  if (db === undefined) return run();
  // Joined to the unit of work under way. A failure in here is a failure of the whole of it, even if somebody above catches it.
  if (depth > 0) { try { return run(); } catch (error) { doomed = true; throw error; } }
  const started = performance.now();
  try { db.exec("BEGIN IMMEDIATE"); } catch (error) { stats.busy += 1; throw error; }
  depth += 1; wrote = false; said = []; undone = []; doomed = false;
  let value: T;
  try {
    value = run();
    if (doomed) throw new RolledBack();
    if (wrote) db.exec("UPDATE version SET n = n + 1");
    db.exec("COMMIT");
  } catch (error) {
    // One exit for a failed body and a failed COMMIT alike.
    try { db.exec("ROLLBACK"); } catch { /* already ended */ }
    stats.rollbacks += 1;
    depth -= 1;
    const back = undone.reverse(); said = []; undone = [];
    for (const put of back) put();
    throw error;
  }
  depth -= 1;
  if (wrote) known += 1;
  wrote = false;
  stats.commits += 1; stats.txnMs.push(performance.now() - started);
  if (cutAtCommit > 0 && stats.commits === cutAtCommit) process.kill(process.pid, "SIGKILL");
  const say = said; said = []; undone = [];
  for (const each of say) { try { each.run(); } catch { stats.publishErrors += 1; if (each.must) owed.push(each.run); } }
  return value;
}
