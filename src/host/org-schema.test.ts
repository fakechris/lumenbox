import assert from "node:assert/strict";
import { test } from "node:test";
import { join } from "node:path";
import { writeFileSync } from "node:fs";
import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";
import { databaseAt, marker, OrgDatabase } from "./org-db.ts";
import { holdHome } from "./home-lock.ts";
import { migrations } from "./org-changes.ts";
import { schemaPlan } from "./org-schema.ts";
import { upgradeOrganisation } from "./org-migrate.ts";

useTempDirCleanup();

test("released migrations remain immutable across both dialects", () => {
  assert.deepEqual(migrations.map(m => m.checksum), [
    "a0ce2891dee26e51bbec8b2523ca8d72e128dbfc4e671abf36d5eb86ee0143f8",
    "a0d7ba189ac6fdd1a224f0a71b8c32a58757be6f9188741d1dfd219a5a2130db",
  ]);
});

test("offline adoption rolls back DDL and data together, retries once, rejects drift and unknown versions", () => {
  const home = tempDir("org-upgrade-");
  const config = { backend: "sqlite" as const, installation: "fixture" };
  const old = new OrgDatabase(home, config, true);
  old.initialize(1);
  old.put("principals.json", JSON.stringify({ principals: [{ id: "one", name: "One", role: "admin", identities: ["door:one"] }] }));
  old.close();
  writeFileSync(join(home, marker), JSON.stringify(config));
  writeFileSync(join(home, "organisation-db.required"), config.installation);
  const db = databaseAt(home)!;
  assert.equal(schemaPlan(db).current, 1);
  const lock = holdHome(home);
  try { assert.throws(() => upgradeOrganisation(home), /Stop the organisation/); }
  finally { lock.stopped("test"); }
  db.query("CREATE TRIGGER stop_upgrade BEFORE UPDATE ON org_documents WHEN NEW.name='schema' BEGIN SELECT RAISE(ABORT,'interrupted'); END");
  assert.throws(() => upgradeOrganisation(home), /interrupted/);
  assert.equal(schemaPlan(db).current, 1);
  db.query("DROP TRIGGER stop_upgrade");
  assert.deepEqual(upgradeOrganisation(home).pending, []);
  const rows = db.query("SELECT * FROM org_schema_migrations");
  assert.equal(rows.length, migrations.length);
  upgradeOrganisation(home);
  assert.deepEqual(db.query("SELECT * FROM org_schema_migrations"), rows);
  assert.equal(JSON.parse(db.document("principals.json")!).principals[0].id, "one");
  db.query("UPDATE org_schema_migrations SET checksum='changed' WHERE version=1");
  assert.throws(() => schemaPlan(db), /history mismatch/);
  db.query("UPDATE org_schema_migrations SET checksum=? WHERE version=1", migrations[0]!.checksum);
  db.put("schema", "9999");
  assert.throws(() => db.checkReady(), /identity mismatch/);
  db.put("schema", String(migrations.length));
  db.query("ALTER TABLE org_sessions RENAME COLUMN epoch TO unexpected");
  db.close();
  assert.throws(() => databaseAt(home), /columns changed/);
});
