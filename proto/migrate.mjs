// PROTOTYPE (INV-3508). Files into the store in one transaction, back out to files, and whether both ways lose nothing.
//   node proto/migrate.mjs <dir with tasks.jsonl and inbox.jsonl>
import { DatabaseSync } from "node:sqlite";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync, mkdtempSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
const dir = process.argv[2], files = ["tasks.jsonl", "inbox.jsonl"], sha = text => createHash("sha256").update(text).digest("hex").slice(0, 16);
const dbPath = join(dir, "control.db");
let s = performance.now();
const db = new DatabaseSync(dbPath);
db.exec(`PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; CREATE TABLE IF NOT EXISTS log (id INTEGER PRIMARY KEY AUTOINCREMENT, file TEXT NOT NULL, line TEXT NOT NULL); CREATE INDEX IF NOT EXISTS log_file ON log(file, id);
  CREATE TABLE IF NOT EXISTS version (one INTEGER PRIMARY KEY CHECK (one = 1), n INTEGER NOT NULL); INSERT OR IGNORE INTO version VALUES (1, 0);`);
const insert = db.prepare("INSERT INTO log (file, line) VALUES (?, ?)"); let count = 0, bytes = 0;
db.exec("BEGIN IMMEDIATE");
for (const file of files) { const text = readFileSync(join(dir, file), "utf8"); bytes += text.length; for (const line of text.split("\n")) if (line) { insert.run(file, line); count += 1; } }
db.exec("COMMIT");
const importMs = Number((performance.now() - s).toFixed(1));
s = performance.now();
const back = mkdtempSync(join(tmpdir(), "proto-back-")), same = {};
for (const file of files) {
  const text = db.prepare("SELECT line FROM log WHERE file = ? ORDER BY id").all(file).map(row => row.line + "\n").join("");
  writeFileSync(join(back, file), text);
  same[file] = sha(text) === sha(readFileSync(join(dir, file), "utf8"));
}
const exportMs = Number((performance.now() - s).toFixed(1));
db.exec("PRAGMA wal_checkpoint(TRUNCATE)"); db.close();
console.log(JSON.stringify({ lines: count, fileMB: Number((bytes / 1e6).toFixed(2)), importMs, dbMB: Number((statSync(dbPath).size / 1e6).toFixed(2)), exportMs, byteIdentical: same, back }));
