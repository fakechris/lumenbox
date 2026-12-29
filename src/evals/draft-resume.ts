/**
 * Offline experiment. The harness binds the actor and supplies a live authorization check
 * for each selected artifact. Only synthetic document bytes and public reference IDs cross
 * the boundary. No environment snapshot, access token or delivery state travels with them.
 */
import { createHash, randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";

type Packet = { body: Buffer; remaining: string[]; references: string[] };
type Meta = Omit<Packet, "body"> & { author: string; base: string | null; source: string | null };
type Grant = (actor: string, item: string, action: "read" | "write" | "select") => boolean;
type Revision = { version: string; meta: string; body: Uint8Array; conflict: number };
type Handle = ReturnType<typeof transaction>;

function transaction(path: string) {
  const db = new DatabaseSync(path);
  try {
    db.exec(`PRAGMA busy_timeout=5000;
      CREATE TABLE IF NOT EXISTS revisions (
        seq INTEGER PRIMARY KEY, item TEXT NOT NULL, version TEXT UNIQUE NOT NULL,
        meta TEXT NOT NULL, body BLOB NOT NULL, conflict INTEGER NOT NULL
      )`);
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

function digest(item: string, meta: string, body: Uint8Array, conflict: number) {
  return createHash("sha256").update(JSON.stringify([item, meta, conflict])).update(body).digest("hex");
}

function get(db: Handle, item: string, version: string) {
  const row = db.prepare("SELECT * FROM revisions WHERE item=? AND version=?").get(item, version) as Revision | undefined;
  if (!row) return;
  if (digest(item, row.meta, row.body, row.conflict) !== version) throw Error("damaged revision");
  const { author, base, source, remaining, references } = JSON.parse(row.meta) as Meta;
  return { state: "draft" as const, coverage: "saved-only" as const, version, author, base, source,
    remaining, references, body: Buffer.from(row.body), conflict: row.conflict === 1 };
}

function head(db: Handle, item: string) {
  const row = db.prepare("SELECT version FROM revisions WHERE item=? AND conflict=0 ORDER BY seq DESC LIMIT 1").get(item);
  return row ? get(db, item, String(row.version))!.version : null;
}

function identifiers(values: string[]) {
  if (!Array.isArray(values) || values.some(value => typeof value !== "string" || !/^[A-Za-z0-9_-]{1,80}$/.test(value))) throw Error("invalid identifier");
  return [...values];
}

export function drafts(path: string, actor: string, allowed: Grant) {
  function access<T>(item: string, action: Parameters<Grant>[2], run: (db: Handle) => T) {
    identifiers([actor, item]);
    const check = () => {
      if (!allowed(actor, item, "read") || (action !== "read" && !allowed(actor, item, "write")) ||
          (action === "select" && !allowed(actor, item, "select"))) throw Error("denied");
    };
    check();
    const db = transaction(path);
    try {
      db.exec(action === "read" ? "BEGIN" : "BEGIN IMMEDIATE");
      check();
      const result = run(db);
      check();
      db.exec("COMMIT");
      return result;
    } finally {
      db.close(); // SQLite rolls back any uncommitted transaction.
    }
  }

  function append(db: Handle, item: string, base: string | null, packet: Packet, source: string | null = null) {
    const current = head(db, item);
    if (base !== null && !get(db, item, base)) throw Error("missing base");
    const conflict = Number(current !== base);
    const meta = JSON.stringify({ id: randomUUID(), author: actor, base, source,
      remaining: identifiers(packet.remaining), references: identifiers(packet.references) });
    const body = Buffer.from(packet.body);
    const version = digest(item, meta, body, conflict);
    db.prepare("INSERT INTO revisions (item,version,meta,body,conflict) VALUES (?,?,?,?,?)").run(item, version, meta, body, conflict);
    return { state: conflict ? "conflict" as const : "draft" as const, version, head: conflict ? current : version };
  }

  return {
    read(item: string, version: string) {
      return access(item, "read", db => get(db, item, version) ?? { state: "missing" as const });
    },
    save(item: string, base: string | null, packet: Packet) {
      return access(item, "write", db => append(db, item, base, packet));
    },
    list(item: string) {
      return access(item, "read", db => {
        const rows = db.prepare("SELECT version FROM revisions WHERE item=? ORDER BY seq").all(item);
        const conflicts = new Set<string>();
        for (const row of rows) {
          const entry = get(db, item, String(row.version))!;
          if (entry.conflict) conflicts.add(entry.version);
          if (entry.source) conflicts.delete(entry.source);
        }
        return { head: head(db, item), conflicts: [...conflicts] };
      });
    },
    choose(item: string, expected: string, version: string) {
      return access(item, "select", db => {
        if (expected !== head(db, item)) throw Error("head changed");
        const selected = get(db, item, version);
        if (!selected?.conflict) throw Error("missing conflict");
        return append(db, item, expected, selected, version);
      });
    },
  };
}
