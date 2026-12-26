/** Disposable PostgreSQL only. Exercise the upgrade path separately from a new installation. */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { databaseAt, marker, OrgDatabase } from "../src/host/org-db.ts";
import { upgradeOrganisation } from "../src/host/org-migrate.ts";
import { migrations } from "../src/host/org-changes.ts";
import { schemaPlan } from "../src/host/org-schema.ts";

const home = mkdtempSync(join(tmpdir(),"org-upgrade-"));
const config = { backend:"postgres", installation:randomUUID(), uriPath:process.argv[2] };
const source = new OrgDatabase(home,config,true);
try {
  source.initialize(1);
  source.put("session-epochs.json",JSON.stringify({one:7}));
  source.close();
  writeFileSync(join(home,marker), JSON.stringify(config));
  writeFileSync(join(home,"organisation-db.required"),config.installation);
  const db = databaseAt(home);
  assert.equal(schemaPlan(db).current,1);
  db.query("ALTER TABLE org_documents ADD CONSTRAINT old_version CHECK (name <> 'schema' OR data = '1')");
  assert.throws(()=>upgradeOrganisation(home));
  assert.equal(schemaPlan(db).current,1);
  db.query("ALTER TABLE org_documents DROP CONSTRAINT old_version");
  assert.equal(upgradeOrganisation(home).current,migrations.length);
  assert.deepEqual(upgradeOrganisation(home).pending,[]);
  assert.equal(JSON.parse(db.document("session-epochs.json")).one,7);
  db.query("DELETE FROM org_schema_migrations WHERE version=1");
  assert.throws(()=>schemaPlan(db),/history mismatch/);
  db.close();
  console.log("PostgreSQL PASS adoption, rollback, retry and history verification");
} finally {
  source.close();
  rmSync(home,{recursive:true,force:true});
}
