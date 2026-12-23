/**
 * PROTOTYPE (INV-3508) — not for merge. One seam under the line-per-record ledgers: with a store opened, the ledgers
 * named to it keep their lines in one SQLite database and several appends can commit together; without one, files as
 * before. It also counts completed appends and stops the process after the n-th, for fault injection at every write
 * boundary in either mode.
 */
import { DatabaseSync } from "node:sqlite";
import { basename } from "node:path";

let db: DatabaseSync | undefined, held = new Set<string>(), depth = 0, appends = 0;
const cutAfter = Number(process.env.PROTO_CUT_AFTER ?? 0);
export const stats = { appends: () => appends, commits: 0 };

export function openControlStore(path: string, files: readonly string[], synchronous: "FULL" | "NORMAL" = "FULL"): void {
  db = new DatabaseSync(path);
  db.exec(`PRAGMA journal_mode=WAL; PRAGMA synchronous=${synchronous}; CREATE TABLE IF NOT EXISTS log (id INTEGER PRIMARY KEY AUTOINCREMENT, file TEXT NOT NULL, line TEXT NOT NULL); CREATE INDEX IF NOT EXISTS log_file ON log(file, id);`);
  held = new Set(files.map(file => basename(file)));
}
export function closeControlStore(): void { db?.close(); db = undefined; held = new Set(); }
const holds = (path: string) => db !== undefined && held.has(basename(path));

/** Called by every append once its write has returned, in either mode. */
export function appended(): void {
  appends += 1;
  if (cutAfter > 0 && appends === cutAfter) process.kill(process.pid, "SIGKILL");
}
/** True when the store took the line. */
export function controlAppend(path: string, record: string): boolean {
  if (!holds(path)) return false;
  db!.prepare("INSERT INTO log (file, line) VALUES (?, ?)").run(basename(path), record);
  if (depth === 0) stats.commits += 1;
  return true;
}
export function controlText(path: string): string | undefined {
  if (!holds(path)) return undefined;
  return (db!.prepare("SELECT line FROM log WHERE file = ? ORDER BY id").all(basename(path)) as { line: string }[]).map(row => row.line).join("\n");
}
export function controlClear(path: string): boolean {
  if (!holds(path)) return false;
  db!.prepare("DELETE FROM log WHERE file = ?").run(basename(path));
  return true;
}
/** Everything appended inside commits together or not at all. Nested calls join the outer one. Without a store, runs as it is. */
export function transaction<T>(run: () => T): T {
  if (db === undefined || depth > 0) return run();
  db.exec("BEGIN IMMEDIATE");
  depth += 1;
  try {
    const value = run();
    depth -= 1;
    db.exec("COMMIT");
    stats.commits += 1;
    return value;
  } catch (error) {
    depth -= 1;
    db.exec("ROLLBACK");
    throw error;
  }
}
