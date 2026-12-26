import { checkIdentity, identityQuery } from "./org-identity.ts";
import { DatabaseSync } from "node:sqlite";
import { MessageChannel, receiveMessageOnPort, Worker } from "node:worker_threads";
import { basename, dirname, join, resolve } from "node:path";
import { chmodSync, existsSync, readFileSync } from "node:fs";

declare const ORG_PG_WORKER: string;
type Row = Record<string, string>;
export type Backend = "sqlite" | "postgres";
export interface OrgConfig { backend: Backend; installation: string; uriPath?: string }
export const marker = "organisation-db.json";
const stores = new Map<string, OrgDatabase>();

export function databaseAt(home: string): OrgDatabase | undefined {
  home = resolve(home);
  const open = stores.get(home);
  if (open) return open;
  const path = join(home, marker);
  if (!existsSync(path)) {
    if (existsSync(join(home, "organisation-db.required"))) throw new Error("Missing organisation database configuration");
    return undefined;
  }
  const config = JSON.parse(readFileSync(path, "utf8")) as OrgConfig;
  if (readFileSync(join(home, "organisation-db.required"), "utf8") !== config.installation) throw new Error("Wrong organisation configuration");
  const db = new OrgDatabase(home, config);
  try {
    db.checkReady();
  } catch (error) { db.close(); throw error; }
  stores.set(home, db);
  return db;
}

export class OrgDatabase {
  private readonly sqlite?: DatabaseSync;
  private readonly worker?: Worker;
  private readonly port?: MessageChannel["port1"];
  private stopped = false;
  private inside = false;
  constructor(readonly home: string, readonly config: OrgConfig, create = false) {
    if (!config.installation) throw new Error("Missing installation id");
    if (config.backend === "sqlite") {
      const path = join(home, "organisation.sqlite");
      if (!create && !existsSync(path)) throw new Error("Missing organisation database");
      this.sqlite = new DatabaseSync(path);
      chmodSync(path, 0o600);
      this.sqlite.exec("PRAGMA busy_timeout=4000");
    } else if (config.backend === "postgres" && config.uriPath && /^postgres(ql)?:\/\//.test(readFileSync(config.uriPath, "utf8").trim())) {
      const { port1, port2 } = new MessageChannel();
      this.port = port1;
      const bundled = typeof ORG_PG_WORKER !== "undefined";
      this.worker = new Worker(bundled ? ORG_PG_WORKER : new URL(import.meta.url.endsWith(".ts") ? "./org-pg-worker.ts" : "./org-pg-worker.js", import.meta.url), {
        eval: bundled, workerData: { channel: port2, uriPath: config.uriPath, installation: config.installation, create }, transferList: [port2],
      });
      this.worker.on("error", () => { this.stopped = true; });
      this.worker.unref();
    } else throw new Error("Invalid organisation database configuration");
  }
  checkReady(): void { checkIdentity(this.query(identityQuery), this.config.installation); }
  close(): void {
    if (stores.get(this.home) === this) stores.delete(this.home);
    this.stopped = true;
    this.sqlite?.close();
    this.port?.close();
    void this.worker?.terminate();
  }
  query(sql: string, ...values: string[]): Row[] {
    if (this.stopped) throw new Error("Organisation database unavailable");
    if (this.sqlite) return this.sqlite.prepare(sql).all(...values) as Row[];
    let index = 0;
    const signal = new Int32Array(new SharedArrayBuffer(4));
    this.port!.postMessage({ sql: sql.replaceAll("?", () => "$" + ++index), values, signal, inside: this.inside });
    if (Atomics.wait(signal, 0, 0, 9000) === "timed-out") {
      this.close();
      throw new Error("Organisation database timed out");
    }
    const answer = receiveMessageOnPort(this.port!)?.message;
    if (!answer?.rows) throw new Error("Organisation database query failed");
    return answer.rows;
  }
  transaction<T>(action: () => T): T {
    if (this.inside) return action();
    this.query(this.sqlite ? "BEGIN IMMEDIATE" : "BEGIN");
    this.inside = true;
    try {
      if (!this.sqlite) this.query("SELECT pg_advisory_xact_lock(7812493)");
      const result = action();
      this.query("COMMIT");
      return result;
    } catch (error) {
      if (!this.stopped) this.query("ROLLBACK");
      throw error;
    } finally { this.inside = false; }
  }
  initialize(): void {
    this.query("CREATE TABLE org_documents (name TEXT PRIMARY KEY, data TEXT NOT NULL)");
    this.query("CREATE TABLE org_members (id TEXT PRIMARY KEY, position_no INTEGER NOT NULL, name TEXT NOT NULL, role TEXT NOT NULL, data TEXT NOT NULL)");
    this.query("CREATE TABLE org_sessions (principal TEXT PRIMARY KEY, epoch BIGINT NOT NULL CHECK(epoch >= 0))");
    this.query("CREATE TABLE org_boxes (id TEXT PRIMARY KEY, owner TEXT NOT NULL, request TEXT NOT NULL, data TEXT NOT NULL, UNIQUE(owner,request))");
    this.query("CREATE TABLE org_provision (owner TEXT PRIMARY KEY, outcome TEXT NOT NULL, at TEXT NOT NULL)");
    const sequence = this.sqlite ? "INTEGER PRIMARY KEY" : "BIGSERIAL PRIMARY KEY";
    this.query("CREATE TABLE org_events (seq " + sequence + ", stream TEXT NOT NULL, data TEXT NOT NULL)");
    this.query("CREATE INDEX org_stream ON org_events(stream,seq)");
    this.put("schema", "1");
    this.put("installation", this.config.installation);
  }
  document(name: string): string | undefined {
    const raw = this.query("SELECT data FROM org_documents WHERE name=?", name)[0]?.data;
    if (raw === undefined) return undefined;
    if (name === "principals.json") {
      const principals = this.query("SELECT id,name,role,data FROM org_members ORDER BY position_no").map(({ id, name, role, data }) => ({ ...JSON.parse(data!), id, name, role }));
      return JSON.stringify({ ...JSON.parse(raw), principals });
    }
    if (name === "session-epochs.json") return JSON.stringify(Object.fromEntries(this.query("SELECT principal,epoch FROM org_sessions").map(row => [row.principal, Number(row.epoch)])));
    return raw;
  }
  put(name: string, data: string): void {
    this.transaction(() => {
      let document = data;
      if (name === "principals.json") {
        const { principals, ...installation } = JSON.parse(data);
        if (!Array.isArray(principals) || installation.installation?.mode === "single-machine") throw new Error("Expected organisation members");
        const held = new Map(this.query("SELECT * FROM org_members").map(row => [row.id, row]));
        const seen = new Set<string>();
        for (const [index, { id, name, role, ...rest }] of principals.entries()) {
          if (typeof id !== "string" || typeof name !== "string" || !["admin", "driver", "viewer"].includes(role)) throw new Error("Invalid member");
          if (!id || seen.has(id)) throw new Error("Duplicate or empty member ID");
          seen.add(id);
          const old = held.get(id), payload = JSON.stringify(rest);
          if (old && Number(old.position_no) === index && old.name === name && old.role === role && old.data === payload) continue;
          const sql = "INSERT INTO org_members VALUES(?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET position_no=excluded.position_no,name=excluded.name,role=excluded.role,data=excluded.data";
          this.query(sql, id, String(index), name, role, payload);
        }
        for (const id of held.keys()) if (!seen.has(id!)) this.query("DELETE FROM org_members WHERE id=?", id!);
        // The legacy file no longer changes. Invalidate open event streams in the
        // same transaction as the membership or role change.
        this.put("rosterRevision", crypto.randomUUID());
        document = JSON.stringify(installation);
      } else if (name === "session-epochs.json") {
        for (const [id, epoch] of Object.entries(JSON.parse(data))) {
          this.query("INSERT INTO org_sessions VALUES(?,?) ON CONFLICT(principal) DO UPDATE SET epoch=excluded.epoch WHERE org_sessions.epoch<excluded.epoch", id, String(epoch));
        }
        document = "{}";
      }
      this.query("INSERT INTO org_documents VALUES(?,?) ON CONFLICT(name) DO UPDATE SET data=excluded.data", name, document);
    });
  }
  append(name: string, data: string): void {
    this.query("INSERT INTO org_events(stream,data) VALUES(?,?)", name, data);
  }
  lines(name: string): string[] {
    return [...this.iterate(name)];
  }
  *iterate(name: string): Generator<string> {
    const last = this.query("SELECT CAST(MAX(seq) AS TEXT) AS last FROM org_events WHERE stream=?", name)[0]?.last;
    if (!last) return;
    let cursor = "0";
    while (cursor !== last) {
      const rows = this.query("SELECT seq,data FROM org_events WHERE stream=? AND seq>? AND seq<=? ORDER BY seq LIMIT 256", name, cursor, last);
      if (!rows.length) throw new Error("Missing organisation ledger records");
      for (const row of rows) { cursor = String(row.seq); yield row.data!; }
    }
  }
  /** One round trip per event, including on older databases without a roster revision yet. */
  accessRevision(): string {
    return JSON.stringify(this.query("SELECT name,data FROM org_documents WHERE name IN ('boxRevision','rosterRevision') ORDER BY name"));
  }
  saveBox(id: string, owner: string, request: string, data: string): void {
    this.query("INSERT INTO org_boxes VALUES(?,?,?,?) ON CONFLICT(id) DO UPDATE SET owner=excluded.owner,request=excluded.request,data=excluded.data", id, owner, request, data);
    this.put("boxRevision", crypto.randomUUID());
  }
}

export function readOrg(path: string): string | undefined {
  const db = databaseAt(dirname(path));
  if (db) return db.document(basename(path));
  return existsSync(path) ? readFileSync(path, "utf8") : undefined;
}

export function writeOrg(path: string, value: unknown): boolean {
  const db = databaseAt(dirname(path));
  if (!db) return false;
  db.put(basename(path), JSON.stringify(value));
  return true;
}

export const streams = ["activations.jsonl", "administration.jsonl", "tokens.jsonl"];
export function orgStream(path: string): OrgDatabase | undefined {
  return streams.includes(basename(path)) ? databaseAt(dirname(path)) : undefined;
}
export function appendOrg(path: string, line: string): boolean {
  const db = orgStream(path);
  if (!db) return false;
  db.append(basename(path), line);
  return true;
}
