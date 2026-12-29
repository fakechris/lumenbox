/**
 * Offline experiment. The harness binds the actor and supplies a live authorization check
 * for each selected artifact. Only synthetic document bytes and public reference IDs cross
 * the boundary. No environment snapshot, access token or delivery state travels with them.
 */
import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";

type Packet = { body: Buffer; remaining: string[]; references: string[] };
type Meta = Omit<Packet, "body"> & { operation: string; resolved: string | null; author: string; base: string | null; source: string | null };
type Grant = (actor: string, item: string, action: "read" | "write" | "select") => boolean;
type Revision = { version: string; meta: string; body: Uint8Array; conflict: number };

function openStore(path: string) {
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

function get(db: DatabaseSync, item: string, version: string) {
  const row = db.prepare("SELECT * FROM revisions WHERE item=? AND version=?").get(item, version) as Revision | undefined;
  if (!row) return;
  if (digest(item, row.meta, row.body, row.conflict) !== version) throw Error("damaged revision");
  const { author, base, source, remaining, references, resolved, operation } = JSON.parse(row.meta) as Meta;
  return { state: "draft" as const, coverage: "saved-only" as const, version, author, base, source, resolved, operation,
    remaining, references, body: Buffer.from(row.body), conflict: row.conflict === 1 };
}

// Validate before deciding which records affect the head, including conflict markers.
function timeline(db: DatabaseSync, item: string) {
  let head: string | null = null;
  const conflicts = new Set<string>();
  const operations = new Map<string, { version: string; conflict: boolean; head: string | null }>();
  for (const row of db.prepare("SELECT version FROM revisions WHERE item=? ORDER BY seq").all(item)) {
    const entry = get(db, item, String(row.version))!;
    if (entry.conflict !== (entry.base !== head)) throw Error("damaged lineage");
    if (entry.conflict) conflicts.add(entry.version);
    else head = entry.version;
    if (entry.resolved) conflicts.delete(entry.resolved);
    operations.set(entry.operation, { version: entry.version, conflict: entry.conflict, head });
  }
  return { head, conflicts, operations };
}

function identifiers(values: string[]) {
  if (!Array.isArray(values) || values.some(value => typeof value !== "string" || !/^[A-Za-z0-9_-]{1,80}$/.test(value))) throw Error("invalid identifier");
  return [...values];
}

export function drafts(path: string, actor: string, allowed: Grant, credentials: readonly string[]) {
  // Only known, literal fixture credentials can be checked here.
  function checkContent(body: Buffer, metadata: string) {
    if (credentials.some(secret => secret && (body.includes(secret) || metadata.includes(secret)))) throw Error("known credential");
  }

  function access<T>(item: string, action: Parameters<Grant>[2], run: (db: DatabaseSync) => T) {
    identifiers([actor, item]);
    checkContent(Buffer.alloc(0), JSON.stringify([actor, item]));
    const check = () => {
      if (!allowed(actor, item, "read") || (action !== "read" && !allowed(actor, item, "write")) ||
          (action === "select" && !allowed(actor, item, "select"))) throw Error("denied");
    };
    check();
    const db = openStore(path);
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

  function append(db: DatabaseSync, item: string, base: string | null, packet: Packet, operation: string,
      state: ReturnType<typeof timeline>, source: string | null = null, resolved: string | null = null) {
    if (base !== null && !get(db, item, base)) throw Error("missing base");
    const meta = JSON.stringify({ operation, author: actor, base, source, resolved,
      remaining: identifiers(packet.remaining), references: identifiers(packet.references) });
    const body = Buffer.from(packet.body);
    checkContent(body, meta);
    const prior = state.operations.get(operation);
    const conflict = Number(prior ? prior.conflict : state.head !== base);
    const version = digest(item, meta, body, conflict);
    if (prior && prior.version !== version) throw Error("operation reused with different content");
    if (!prior) db.prepare("INSERT INTO revisions (item,version,meta,body,conflict) VALUES (?,?,?,?,?)").run(item, version, meta, body, conflict);
    return { state: conflict ? "conflict" as const : "draft" as const, version, head: prior ? prior.head : conflict ? state.head : version };
  }

  return {
    read(item: string, version: string) {
      return access(item, "read", db => {
        const entry = get(db, item, version);
        if (!entry) return { state: "missing" as const };
        const { body, ...metadata } = entry;
        checkContent(body, JSON.stringify(metadata));
        return entry;
      });
    },
    save(item: string, base: string | null, packet: Packet & { operation: string }) {
      identifiers([packet.operation]);
      return access(item, "write", db => append(db, item, base, packet, "save:" + packet.operation, timeline(db, item)));
    },
    list(item: string) {
      return access(item, "read", db => {
        const { head, conflicts } = timeline(db, item);
        return { head, conflicts: [...conflicts] };
      });
    },
    choose(item: string, expected: string, version: string, keep: "current" | "alternative" = "alternative") {
      return access(item, "select", db => {
        const state = timeline(db, item);
        if (expected !== state.head) throw Error("head changed");
        if (!state.conflicts.has(version)) throw Error("missing conflict");
        if (keep !== "current" && keep !== "alternative") throw Error("invalid choice");
        const source = keep === "current" ? expected : version;
        const selected = get(db, item, source)!;
        return append(db, item, expected, selected, "choose:" + version, state, source, version);
      });
    },
  };
}
