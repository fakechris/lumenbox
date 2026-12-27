import { checkIdentity, identityQuery } from "./org-identity.ts";
import { upgradeUsage } from "./org-control.ts";
import { backfillRelations } from "./org-relations.ts";
import { changes, migrations, statements } from "./org-changes.ts";
import type { OrgDatabase } from "./org-db.ts";
import { packageVersion } from "./build-info.ts";

function history(db: OrgDatabase) {
  return db.query("SELECT * FROM org_schema_migrations ORDER BY version");
}

export function schemaPlan(db: OrgDatabase) {
  checkIdentity(db.query(identityQuery), db.config.installation);
  const current = Number(db.document("schema"));
  const staged = db.config.backend === "mysql" && db.document("controlPreparation") === String(current);
  const catalog = db.query(db.sql.catalog);
  const fields = db.query(db.sql.columns);
  const names = new Set(catalog.map(row => row.name));
  for (const [index, change] of changes.entries()) {
    for (const sql of change.sql) {
      const name = /^CREATE (?:TABLE|INDEX) (\w+)/.exec(sql)?.[1];
      if (!name) continue;
      if (staged && index >= current && index >= 3 && names.has(name)) {
        if (sql.startsWith("CREATE TABLE") && db.query("SELECT 1 FROM "+name+" LIMIT 1").length) throw new Error("Unexpected staged organisation data");
      } else if (names.has(name) !== (index < current)) throw new Error("Organisation schema drift");
      if (names.has(name) && sql.startsWith("CREATE TABLE")) {
        const columns = fields.filter(r => r.relation === name).map(r => r.field);
        const expected = sql.slice(sql.indexOf("(") + 1).split(/, (?=[a-z])/).map(column => column.split(" ")[0]);
        if (columns.join() !== expected.join()) throw new Error("Organisation schema columns changed");
      }
    }
  }
  if (current >= 2) {
    const rows = history(db);
    if (rows.length !== current || rows.some((row, i) => Number(row.version) !== i + 1 ||
        row.name !== migrations[i]?.name || row.checksum !== migrations[i]?.checksum)) throw new Error("Organisation migration history mismatch");
  }
  return { backend: db.config.backend, current, latest: migrations.length, pending: migrations.slice(current) };
}

function record(db: OrgDatabase, version: number, elapsed: number) {
  const entry = migrations[version - 1]!;
  db.query("INSERT INTO org_schema_migrations VALUES(?,?,?,?,?,?)", String(version), entry.name, entry.checksum, new Date().toISOString(), String(elapsed), packageVersion());
}

// MySQL DDL commits implicitly. Build the complete physical schema in an
// empty destination first. A failed import leaves no selected installation.
export function prepareMysql(db: OrgDatabase, version = migrations.length) {
  if (version !== migrations.length) throw new Error("MySQL requires the current baseline");
  if (db.config.backend !== "mysql" || db.query(db.sql.occupied).length) throw new Error("Expected empty MySQL database");
  for (const change of changes) for (const sql of statements(change,"mysql")) db.query(sql);
}

export function initializeMysql(db: OrgDatabase) {
  db.put("schema",String(migrations.length));
  db.put("installation",db.config.installation);
  for (const step of migrations) record(db,step.version,0);
  schemaPlan(db);
}

/** Called only inside the same transaction as the version marker and verification. */
export function initializeBaseline(db: OrgDatabase) {
  for (const sql of statements(changes[0]!, db.config.backend)) db.query(sql);
  db.put("schema", "1");
  db.put("installation", db.config.installation);
}

export function upgradeSchema(db: OrgDatabase, target = migrations.length, populate?: (previous:number) => void) {
  // MySQL commits DDL separately. Under the offline writer lock we can
  // resume only our own empty additions. Old readers still use the files.
  const mysql = db.config.backend === "mysql";
  if (mysql) {
    const before = schemaPlan(db);
    if (target !== before.latest || before.current < 3) throw new Error("Unsupported MySQL schema target");
    if (before.pending.length) {
      db.put("controlPreparation",String(before.current));
      const names = new Set(db.query(db.sql.catalog).map(r=>r.name));
      for (const change of changes.slice(before.current)) for (const sql of statements(change,"mysql")) {
        const name = /^CREATE (?:TABLE|INDEX) (\w+)/.exec(sql)?.[1];
        if (!name) throw new Error("Unsupported MySQL upgrade operation");
        if (!names.has(name)) db.query(sql);
      }
    }
  }
  return db.transaction(() => {
    const plan = schemaPlan(db);
    if (!Number.isInteger(target) || target < plan.current || target > plan.latest) throw new Error("Unsupported target schema");
    if (mysql && plan.pending.length) db.query("DELETE FROM org_documents WHERE name='controlPreparation'");
    for (const step of plan.pending) {
      if (step.version > target) break;
      const started = Date.now();
      if (!mysql) for (const sql of statements(changes[step.version - 1]!, db.config.backend)) db.query(sql);
      if (step.version === 3) backfillRelations(db);
      if (step.version === 8 && plan.current >= 4) upgradeUsage(db);
      if (step.version === 2) record(db, 1, 0);
      record(db, step.version, Date.now() - started);
      db.put("schema", String(step.version));
    }
    if (plan.current < target) populate?.(plan.current);
    return schemaPlan(db);
  });
}

export function copyHistory(source: OrgDatabase, dest: OrgDatabase) {
  schemaPlan(source);
  if (Number(source.document("schema")) < 2) return;
  for (const r of history(source)) {
    dest.query("DELETE FROM org_schema_migrations WHERE version=?", String(r.version));
    dest.query("INSERT INTO org_schema_migrations VALUES(?,?,?,?,?,?)", String(r.version), r.name!, r.checksum!, r.applied_at!, String(r.execution_ms), r.app_version!);
  }
  schemaPlan(dest);
}
