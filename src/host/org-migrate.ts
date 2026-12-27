import { guardRoster, installationOf } from "./installation.ts";
import { importControls } from "./org-control-import.ts";
import { migrations } from "./org-changes.ts";
import { copyRelations } from "./org-relations.ts";
import { copyHistory, schemaPlan, upgradeSchema } from "./org-schema.ts";
import { HOME_LOCK_FILE } from "./home-lock.ts";
import { reserveWriter } from "../process-lock.ts";
import { randomUUID } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, statSync, renameSync, writeFileSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { deepStrictEqual } from "node:assert";
import { databaseAt, marker, OrgDatabase, streams, type OrgConfig } from "./org-db.ts";
import { ledgerSources } from "./audit-package.ts";
import { withRosterLock } from "./roster-lock.ts";

function legacy(home: string, file: string, table: string) {
  const path = join(home, "personal-boxes", file);
  if (!existsSync(path)) return [];
  const db = new DatabaseSync(path, { readOnly: true });
  try { return db.prepare("SELECT * FROM " + table).all() as Record<string, string>[]; }
  finally { db.close(); }
}

/** Offline only. Do not change the active store until the imported values have been read back. */
export function migrateOrganisation(directory: string, target: Omit<OrgConfig, "installation">): void {
  const home = resolve(directory);
  mkdirSync(home, { recursive: true, mode: 0o700 });
  offline(home, () => importRecords(home, target));
}

// Recheck under both writer locks immediately before provisioning. A legacy installation
// has no backend marker, so checking only databaseAt(home) would silently migrate it.
export function assertFreshHome(home: string) {
  const allowed = new Set(["FORMAT","format-migrations.jsonl"]);
  for (const lock of [HOME_LOCK_FILE,"principals.json"]) for (const suffix of [".lock.sqlite",".lock.sqlite-journal"]) allowed.add(lock + suffix);
  if (existsSync(home) && readdirSync(home).some(name=>!allowed.has(name))) throw new Error("Organisation home is not empty");
}

export function setupOrganisation(directory: string, provision: () => Omit<OrgConfig,"installation">) {
  const home = resolve(directory);
  assertFreshHome(home);
  mkdirSync(home,{recursive:true,mode:0o700});
  offline(home, () => {
    assertFreshHome(home);
    const target = provision();
    assertFreshHome(home);
    importRecords(home,target);
  });
  return schemaPlan(databaseAt(home)!);
}

export function upgradeOrganisation(directory: string) {
  const home = resolve(directory);
  return offline(home, () => {
    const db = databaseAt(home);
    if (!db) throw new Error("Select an organisation database first");
    const plan = upgradeSchema(db, migrations.length, previous => importControls(home,db,db,previous,migrations.length));
    db.activeVersion = plan.current;
    return plan;
  });
}

function offline<T>(home: string, run: () => T): T {
  const unlock = reserveWriter(join(home, HOME_LOCK_FILE), () => new Error("Stop the organisation server before migration"));
  try { return withRosterLock(join(home, "principals.json"), run); }
  finally { unlock(); }
}

/** Opt-in only. A new desktop, an undecided roster and an organisation
 * must never be converted by the personal adoption command. */
export function migratePersonal(directory:string):void {
  const home = resolve(directory);
  offline(home, () => {
    if (existsSync(join(home,marker))) throw new Error("Storage already selected");
    const file = JSON.parse(readFileSync(join(home,"principals.json"),"utf8"));
    const installation = installationOf(file);
    if (installation.mode !== "single-machine" || !installation.ownerId ||
        !Array.isArray(file.principals) || file.principals.length !== 1) throw new Error("Expected a personal installation");
    guardRoster(installation,file.principals);
    importRecords(home,{backend:"sqlite"},installation.ownerId);
  });
}

// The UUID-named configuration is written only after the verified import commits.
// A missing marker alone is never permission to adopt an arbitrary database.
function resumeSelection(home: string, target: Omit<OrgConfig, "installation">, personalOwner?:string): boolean {
  const required = join(home, "organisation-db.required");
  const path = join(home, marker);
  if (existsSync(path) || !existsSync(required)) return false;
  const installation = readFileSync(required, "utf8");
  const pending = readdirSync(home).filter(name =>
    name.startsWith(marker + ".") && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(name.slice(marker.length + 1))
  ).map(name => join(home, name)).filter(file => {
    if (!lstatSync(file).isFile()) return false;
    const config = JSON.parse(readFileSync(file, "utf8")) as OrgConfig;
    return config.installation === installation && config.backend === target.backend && config.uriPath === target.uriPath;
  });
  if (pending.length !== 1) throw new Error("Missing or ambiguous pending organisation database configuration");
  const db = new OrgDatabase(home, { ...target, installation });
  try {
    schemaPlan(db);
    if (db.document("personalOwner") !== personalOwner) throw new Error("Pending database belongs to a different installation mode");
  } finally { db.close(); }
  renameSync(pending[0]!, path);
  return true;
}

function importRecords(home: string, target: Omit<OrgConfig, "installation">, personalOwner?:string): void {
    const source = existsSync(join(home,marker)) ? databaseAt(home) : undefined;
    if (source?.document("personalOwner") !== undefined) throw new Error("Personal storage is local only");
    if (target.backend !== "sqlite") {
      const file = target.uriPath && realpathSync(target.uriPath);
      if (!file || file.startsWith(realpathSync(home)+sep) || resolve(target.uriPath!).startsWith(home+sep)) {
        throw new Error("Use a separate database URI file outside the home");
      }
      const stat = statSync(file);
      if (!stat.isFile() || stat.size > 16384) throw new Error("Invalid database URI file");
    }
    if (resumeSelection(home, target, personalOwner)) return;
    if (source?.config.backend === target.backend) throw new Error("Already using this database mode");
    const config = { ...target, installation: source?.config.installation ?? randomUUID() };
    const dest = new OrgDatabase(home, config, true);
    try {
      dest.initialize(undefined, () => {
        if (personalOwner) dest.put("personalOwner",personalOwner);
        if (source) copyHistory(source, dest);
        importControls(home,source,dest,source?.activeVersion ?? 0,migrations.length);
        for (const name of ["principals.json", "session-epochs.json", "directory.json"]) {
          const path = join(home, name);
          const raw = source ? source.document(name) : existsSync(path) ? readFileSync(path, "utf8") : undefined;
          if (raw === undefined && personalOwner && name === "principals.json") throw new Error("Missing personal roster");
          if (raw === undefined) continue;
          const parsed = JSON.parse(raw);
          if (name === "principals.json") {
            if (!Array.isArray(parsed.principals) || (parsed.installation?.mode && parsed.installation.mode !== (personalOwner ? "single-machine" : "organisation"))) throw new Error("Organisation roster required");
            const ids = parsed.principals.map((p: { id: string }) => p.id);
            if (ids.some((id: unknown) => !id) || new Set(ids).size !== ids.length) throw new Error("Invalid principal IDs");
          } else if (!parsed || Array.isArray(parsed) || typeof parsed !== "object") throw new Error("Invalid organisation record");
          else if (name === "session-epochs.json" && Object.values(parsed).some(v => !Number.isSafeInteger(v) || Number(v) < 0)) throw new Error("Invalid session epochs");
          dest.put(name, raw, "baseline");
          deepStrictEqual(JSON.parse(dest.document(name)!), parsed);
        }
        if (source) copyRelations(source, dest, false);
        for (const stream of streams) {
          const lines = source ? source.lines(stream) : ledgerSources(join(home, stream)).flatMap(path => readFileSync(path, "utf8").split("\n").filter(line => line.trim()));
          for (const line of lines) { JSON.parse(line); dest.append(stream, line); }
          deepStrictEqual(dest.lines(stream), lines);
        }
        const boxes = source ? source.query("SELECT * FROM org_boxes") : legacy(home, "personal-boxes.sqlite", "boxes");
        for (const row of boxes) {
          const data = JSON.parse(row.data!);
          if (data.id !== row.id || data.owner !== row.owner || data.request !== row.request) throw new Error("Invalid box record");
          dest.saveBox(row.id!, row.owner!, row.request!, row.data!);
        }
        const done = source ? source.query("SELECT * FROM org_provision") : legacy(home, "auto-personal-box.sqlite", "done");
        for (const row of done) dest.query("INSERT INTO org_provision VALUES(?,?,?)", row.owner!, row.outcome!, row.at!);
        const ordered = (rows: Record<string, string>[], key: string) => rows.map(row => ({ ...row })).sort((a,b) => a[key]!.localeCompare(b[key]!));
        deepStrictEqual(ordered(dest.query("SELECT * FROM org_boxes"), "id"), ordered(boxes, "id"));
        deepStrictEqual(ordered(dest.query("SELECT * FROM org_provision"), "owner"), ordered(done, "owner"));
      });
      const path = join(home, marker);
      const temporary = path + "." + randomUUID();
      writeFileSync(temporary, JSON.stringify(config), { mode: 0o600, flag: "wx" });
      if (!source) writeFileSync(join(home, "organisation-db.required"), config.installation, { mode: 0o600, flag: "wx" });
      renameSync(temporary, path);
      source?.close();
    } finally { dest.close(); }
}

/** A restored file backup must never reconnect to the live external database.
 * Keep a portable, transactionally consistent SQLite image alongside the other home files. */
export function snapshotOrganisation(from: string, output: string): void {
  const source = databaseAt(from);
  if (!source) return;
  const config: OrgConfig = { backend: "sqlite", installation: source.config.installation };
  const dest = new OrgDatabase(output, config, true);
  try {
    source.transaction(() => dest.transaction(() => {
      const { current } = schemaPlan(source);
      dest.initialize(current);
      copyHistory(source, dest);
      importControls(from,source,dest,current,current);
      for (const row of source.query("SELECT name,data FROM org_documents")) {
        if (row.name === "controlPreparation") continue;
        dest.query(dest.sql.document, row.name!, row.data!);
      }
      for (const row of source.query("SELECT * FROM org_members")) {
        dest.query("INSERT INTO org_members VALUES(?,?,?,?,?)", row.id!, String(row.position_no), row.name!, row.role!, row.data!);
      }
      copyRelations(source, dest, true);
      for (const row of source.query("SELECT * FROM org_sessions")) dest.query("INSERT INTO org_sessions VALUES(?,?)", row.principal!, String(row.epoch));
      for (const row of source.query("SELECT * FROM org_boxes")) dest.query("INSERT INTO org_boxes VALUES(?,?,?,?)", row.id!, row.owner!, row.request!, row.data!);
      for (const row of source.query("SELECT * FROM org_provision")) dest.query("INSERT INTO org_provision VALUES(?,?,?)", row.owner!, row.outcome!, row.at!);
      for (const stream of streams) for (const line of source.iterate(stream)) dest.append(stream, line);
    }));
    writeFileSync(join(output, marker), JSON.stringify(config), { mode: 0o600, flag: "wx" });
  } finally { dest.close(); }
}
