// PROTOTYPE (INV-3508). A second process reading while the writer writes: the list a page or an audit would ask for.
//   node proto/reader.mjs <A|B> <dir> <seconds> [hold]     hold = keep one read transaction open the whole time and sample the WAL
import { DatabaseSync } from "node:sqlite";
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
const [mode, dir, seconds, hold] = process.argv.slice(2);
const dbPath = join(dir, "control.db"), files = ["tasks.jsonl", "inbox.jsonl"];
const ready = () => mode === "A" ? files.every(f => existsSync(join(dir, f))) : existsSync(dbPath);
while (!ready()) await new Promise(r => setTimeout(r, 20));
await new Promise(r => setTimeout(r, 300));
const db = mode === "A" ? undefined : new DatabaseSync(dbPath, { readOnly: true });
const lines = file => mode === "A" ? readFileSync(join(dir, file), "utf8").split("\n").filter(Boolean) : db.prepare("SELECT line FROM log WHERE file = ? ORDER BY id").all(file).map(row => row.line);
const size = path => existsSync(path) ? statSync(path).size : 0;
const times = [], wal = []; let rows = 0, torn = 0;
if (hold) db.exec("BEGIN"), db.prepare("SELECT count(*) FROM log").get();
const until = Date.now() + Number(seconds) * 1000;
while (Date.now() < until) {
  const s = performance.now();
  if (!hold) for (const file of files) for (const line of lines(file)) { rows += 1; try { JSON.parse(line); } catch { torn += 1; } }
  times.push(performance.now() - s);
  wal.push(size(dbPath + "-wal"));
  await new Promise(r => setTimeout(r, 100));
}
if (hold) db.exec("COMMIT");
times.sort((a, b) => a - b);
const q = p => Number(times[Math.min(times.length - 1, Math.floor(p * times.length))].toFixed(2));
console.log(JSON.stringify({ reader: mode, hold: !!hold, queries: times.length, queryMs: hold ? undefined : { p50: q(0.5), p99: q(0.99), max: q(1) }, rowsPerQuery: hold ? undefined : Math.round(rows / times.length), unparsable: torn,
  walMB: { max: Number((Math.max(...wal) / 1e6).toFixed(2)), end: Number((wal.at(-1) / 1e6).toFixed(2)) } }));
