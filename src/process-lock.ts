import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";

// Keep a stable inode. Metadata can be torn or stale without admitting a second writer.
// A connection owns the reservation until explicit close or process death, including across awaits.
export function reserveWriter(path: string, busy?: () => Error): () => void {
  mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(`${path}.lock.sqlite`);
  try {
    db.exec(busy ? "BEGIN IMMEDIATE" : "PRAGMA busy_timeout=5000; BEGIN IMMEDIATE");
  } catch (error) {
    db.close();
    if (busy && (error as { errcode?: number }).errcode === 5) throw busy();
    throw error;
  }
  return () => db.close();
}
