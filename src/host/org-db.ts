import { guardRoster, installationOf } from "./installation.ts";
import { control, controlLines, insertControl, catalogs } from "./org-control.ts";
import { relationalMembers, storeMembers, indexDirectory } from "./org-relations.ts";
import { initializeBaseline, initializeMysql, prepareMysql, schemaPlan, upgradeSchema } from "./org-schema.ts";
import { checkIdentity, identityQuery } from "./org-identity.ts";
import { openAdapter } from "./org-adapters.ts";
import { basename, dirname, join, resolve } from "node:path";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import type { Backend } from "./org-dialects.ts";
export type { Backend } from "./org-dialects.ts";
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
    db.activeVersion = schemaPlan(db).current;
    if (db.document("personalOwner") !== undefined) {
      db.validateEdition(JSON.parse(db.document("principals.json") ?? "null"));
    }
  } catch (error) { db.close(); throw error; }
  stores.set(home, db);
  return db;
}

export class OrgDatabase {
  activeVersion = 0;
  private readonly adapter;
  readonly query;
  readonly transaction;
  readonly sql;
  constructor(readonly home: string, readonly config: OrgConfig, create = false) {
    if (!config.installation) throw new Error("Missing installation id");
    this.adapter = openAdapter(home, config, create, () => this.close(), () => this.activeVersion);
    this.query = this.adapter.query;
    this.transaction = this.adapter.transaction;
    this.sql = this.adapter.sql;
  }
  // A file fallback is itself a routing decision. Check the live connection
  // before using files on a pre-adoption installation, including after failover.
  adopted(version: number): boolean {
    if (this.activeVersion >= version) return true;
    checkIdentity(this.query(identityQuery), this.config.installation, String(this.activeVersion));
    return false;
  }
  checkReady(): void {
    const plan = schemaPlan(this);
    if (this.activeVersion && plan.current !== this.activeVersion) throw new Error("Organisation schema changed. Restart the server");
  }
  close(): void {
    if (stores.get(this.home) === this) stores.delete(this.home);
    this.adapter.close();
  }
  initialize(version?: number, populate?: () => void): void {
    const mysql = this.config.backend === "mysql";
    if (mysql) prepareMysql(this,version);
    this.transaction(() => {
      if (mysql) initializeMysql(this);
      else {
        if (this.query(this.sql.occupied).length) throw new Error("Expected an empty destination");
        initializeBaseline(this);
        upgradeSchema(this, version);
      }
      populate?.();
    });
  }
  usesRelations(): boolean {
    return Number(this.document("schema")) >= 3;
  }
  document(name: string): string | undefined {
    const raw = this.query("SELECT data FROM org_documents WHERE name=?", name)[0]?.data;
    if (raw === undefined) return undefined;
    if (name === "principals.json") {
      const principals = this.usesRelations() ? relationalMembers(this) : this.query("SELECT id,name,role,data FROM org_members ORDER BY position_no").map(({ id, name, role, data }) => ({ ...JSON.parse(data!), id, name, role }));
      return JSON.stringify({ ...JSON.parse(raw), principals });
    }
    if (name === "session-epochs.json") return JSON.stringify(Object.fromEntries(this.query("SELECT principal,epoch FROM org_sessions").map(row => [row.principal, Number(row.epoch)])));
    return raw;
  }
  // Personal and organisation installations share tables, never authority.
  // Pin the existing Owner independently of any subsequent roster writes.
  validateEdition(file: {installation?:{mode?:string}; principals?:{id:string;role:string}[]} | null): void {
    if (!file || !Array.isArray(file.principals)) throw new Error("Expected members");
    const owner = this.document("personalOwner");
    if (owner === undefined) {
      if (file.installation?.mode === "single-machine") throw new Error("Expected organisation members");
      return;
    }
    const installation = installationOf(file);
    if (this.config.backend !== "sqlite" || installation.mode !== "single-machine" || installation.ownerId !== owner || file.principals.length !== 1) {
      throw new Error("Personal SQLite must preserve the original Owner");
    }
    guardRoster(installation,file.principals);
  }
  put(name: string, data: string, mode: "write" | "baseline" = "write"): void {
    this.transaction(() => {
      let document = data;
      if (name === "principals.json") {
        const file = JSON.parse(data);
        this.validateEdition(file);
        const { principals, ...installation } = file;
        if (this.usesRelations()) storeMembers(this, principals, mode === "baseline");
        else {
          const held = new Map(this.query("SELECT * FROM org_members").map(row => [row.id, row]));
          const seen = new Set<string>();
          for (const [index, { id, name, role, ...rest }] of principals.entries()) {
            if (typeof id !== "string" || typeof name !== "string" || !["admin", "driver", "viewer"].includes(role)) throw new Error("Invalid member");
            if (!id || seen.has(id)) throw new Error("Duplicate or empty member ID");
            seen.add(id);
            const old = held.get(id), payload = JSON.stringify(rest);
            if (old && Number(old.position_no) === index && old.name === name && old.role === role && old.data === payload) continue;
            const sql = this.sql.member;
            this.query(sql, id, String(index), name, role, payload);
          }
          for (const id of held.keys()) if (!seen.has(id!)) this.query("DELETE FROM org_members WHERE id=?", id!);
        }
        // The legacy file no longer changes. Invalidate open event streams in the
        // same transaction as the membership or role change.
        this.put("rosterRevision", crypto.randomUUID());
        document = JSON.stringify(installation);
      } else if (name === "directory.json" && this.usesRelations()) {
        indexDirectory(this, data);
      } else if (name === "session-epochs.json") {
        for (const [id, epoch] of Object.entries(JSON.parse(data))) {
          this.query(this.sql.session, id, String(epoch));
        }
        document = "{}";
      }
      this.query(this.sql.document, name, document);
    });
  }
  append(name: string, data: string): void {
    if (control(name)) { insertControl(this,name,data); return; }
    this.query("INSERT INTO org_events(stream,data) VALUES(?,?)", name, data);
  }
  lines(name: string): string[] {
    return [...this.iterate(name)];
  }
  *iterate(name: string): Generator<string> {
    if (control(name)) { yield* controlLines(this,name); return; }
    const last = this.query(this.sql.lastEvent, name)[0]?.last;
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
    this.transaction(() => {
      // MySQL cannot select the conflict target. Only update an existing ID.
      if (this.config.backend === "mysql" && this.query("SELECT id FROM org_boxes WHERE id=?",id).length) {
        this.query("UPDATE org_boxes SET owner=?,request=?,data=? WHERE id=?",owner,request,data,id);
      } else this.query(this.sql.box, id, owner, request, data);
      this.put("boxRevision", crypto.randomUUID());
    });
  }
}

function documentStore(path:string) {
  const db = databaseAt(dirname(path));
  return catalogs.includes(basename(path)) && !db?.adopted(6) ? undefined : db;
}

export function readOrg(path: string): string | undefined {
  const db = documentStore(path);
  if (db) return db.document(basename(path));
  return existsSync(path) ? readFileSync(path, "utf8") : undefined;
}

/** The same atomic replacement for every legacy control document. */
export function writeOrg(path: string, value: unknown, beforeFile?:()=>void): void {
  const db = documentStore(path);
  if (db) { db.put(basename(path), JSON.stringify(value)); return; }
  mkdirSync(dirname(path), { recursive: true });
  beforeFile?.();
  // Preserve the legacy roster replacement path under the roster writer lock.
  const suffix = basename(path) === "principals.json" ? process.pid : crypto.randomUUID();
  const temp = path+"."+suffix+".tmp";
  writeFileSync(temp, JSON.stringify(value,null,2)+"\n", {mode:0o600,flag:"wx"});
  chmodSync(temp,0o600);
  renameSync(temp,path);
}

export const streams = ["activations.jsonl", "administration.jsonl", "tokens.jsonl"];
export function orgStream(path: string): OrgDatabase | undefined {
  if (streams.includes(basename(path))) return databaseAt(dirname(path));
  const name = streamName(path);
  const spec = control(name);
  if (!spec) return undefined;
  const db = databaseAt(name.startsWith("agents/") ? dirname(dirname(dirname(path))) : dirname(path));
  return db && db.adopted(spec.version) ? db : undefined;
}
export function appendOrg(path: string, line: string): boolean {
  const db = orgStream(path);
  if (!db) return false;
  db.append(streamName(path), line);
  return true;
}

export function streamName(path: string) {
  if (basename(path) === "config-versions.jsonl" && basename(dirname(dirname(path))) === "agents") {
    return "agents/" + basename(dirname(path)) + "/config-versions.jsonl";
  }
  return basename(path);
}
