/** Restart state for the single host serving an installation. Never store submitted credentials.
 * Each failure touches only the affected counters. The live guard keeps enforcing its in-memory
 * limits when the volume is unwritable. */
import { DatabaseSync } from "node:sqlite";
import { chmodSync, existsSync } from "node:fs";
import { join } from "node:path";

export class LoginLimitsStore {
  private readonly file: string;
  private warned = false;
  private writes = 0;
  constructor(home: string, private readonly log: (line: string) => void) {
    this.file = join(home, "login-limits.sqlite");
  }

  private transaction(action: (db: DatabaseSync) => void): void {
    try {
      const fresh = !existsSync(this.file);
      const db = new DatabaseSync(this.file);
      try {
        if (fresh) chmodSync(this.file, 0o600);
        db.exec("CREATE TABLE IF NOT EXISTS limits (key TEXT PRIMARY KEY, value TEXT NOT NULL, expires INTEGER NOT NULL)");
        db.exec("BEGIN IMMEDIATE");
        action(db);
        db.exec("COMMIT");
      } finally { db.close(); }
      this.warned = false;
    } catch {
      if (!this.warned) this.log("Sign-in limits: restart state unavailable. Check login-limits.sqlite and disk space.");
      this.warned = true;
    }
  }

  load(prefix: string, now: number): Map<string, unknown> {
    const entries = new Map<string, unknown>();
    if (existsSync(this.file)) this.transaction(db => {
      db.prepare("DELETE FROM limits WHERE expires <= ?").run(now);
      for (const row of db.prepare("SELECT key, value FROM limits WHERE key LIKE ? ORDER BY rowid").all(prefix + "%")) {
        entries.set(String(row.key).slice(prefix.length), JSON.parse(String(row.value)));
      }
    });
    return entries;
  }

  save(key: string, value: unknown, expires: number): void {
    this.transaction(db => {
      if (value === undefined) db.prepare("DELETE FROM limits WHERE key = ?").run(key);
      else db.prepare("INSERT OR REPLACE INTO limits VALUES (?, ?, ?)").run(key, JSON.stringify(value), expires);
      if (++this.writes % 256 === 0) db.prepare("DELETE FROM limits WHERE expires <= ?").run(Date.now());
    });
  }
}
