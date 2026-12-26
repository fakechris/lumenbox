import { backfillRelations } from "./org-relations.ts";
import { changes, migrations, statements } from "./org-changes.ts";
import type { OrgDatabase } from "./org-db.ts";
import { packageVersion } from "./build-info.ts";

function history(db: OrgDatabase) {
  return db.query("SELECT * FROM org_schema_migrations ORDER BY version");
}

export function schemaPlan(db: OrgDatabase) {
  db.checkReady();
  const current = Number(db.document("schema"));
  const sqlite = db.config.backend === "sqlite";
  const catalog = sqlite
    ? db.query("SELECT name FROM sqlite_master WHERE type IN ('table','index') AND name LIKE 'org_%'")
    : db.query("SELECT relname AS name FROM pg_class WHERE relnamespace=current_schema()::regnamespace AND relkind IN ('r','i') AND relname LIKE 'org_%'");
  const names = new Set(catalog.map(row => row.name));
  const fields = sqlite
    ? db.query("SELECT m.name AS relation,p.name AS field FROM sqlite_master m,pragma_table_info(m.name) p WHERE m.type='table' AND m.name LIKE 'org_%' ORDER BY m.name,p.cid")
    : db.query("SELECT table_name AS relation,column_name AS field FROM information_schema.columns WHERE table_schema=current_schema() AND table_name LIKE 'org_%' ORDER BY table_name,ordinal_position");
  for (const [index, change] of changes.entries()) {
    for (const sql of change.sql) {
      const name = /^CREATE (?:TABLE|INDEX) (\w+)/.exec(sql)?.[1];
      if (!name) continue;
      if (names.has(name) !== (index < current)) throw new Error("Organisation schema drift");
      if (index < current && sql.startsWith("CREATE TABLE")) {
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

/** Called only inside the same transaction as the version marker and verification. */
export function initializeBaseline(db: OrgDatabase) {
  for (const sql of statements(changes[0]!, db.config.backend)) db.query(sql);
  db.put("schema", "1");
  db.put("installation", db.config.installation);
}

export function upgradeSchema(db: OrgDatabase, target = migrations.length) {
  return db.transaction(() => {
    const plan = schemaPlan(db);
    if (!Number.isInteger(target) || target < plan.current || target > plan.latest) throw new Error("Unsupported target schema");
    for (const step of plan.pending) {
      if (step.version > target) break;
      const started = Date.now();
      for (const sql of statements(changes[step.version - 1]!, db.config.backend)) db.query(sql);
      if (step.version === 3) backfillRelations(db);
      if (step.version === 2) record(db, 1, 0);
      record(db, step.version, Date.now() - started);
      db.put("schema", String(step.version));
    }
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
