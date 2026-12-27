import { verifyReconnect } from "./org-reconnect.mjs";
// Build a released v3 installation in a dedicated empty test database.
import assert from "node:assert/strict";
import { mkdirSync,writeFileSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { changes,migrations,statements } from "../src/host/org-changes.ts";
import { databaseAt,marker,OrgDatabase } from "../src/host/org-db.ts";
import { upgradeOrganisation } from "../src/host/org-migrate.ts";
import { schemaPlan } from "../src/host/org-schema.ts";

const root = process.argv[2], home = join(root,"old");
mkdirSync(home);
const config = {backend:"mysql",installation:randomUUID(),uriPath:join(root,"upgrade.uri")};
const old = new OrgDatabase(home,config,true);
try {
  assert.equal(old.query(old.sql.occupied).length,0);
  for (const step of changes.slice(0,3)) for (const ddl of statements(step,"mysql")) old.query(ddl);
  old.put("schema","3");
  old.put("installation",config.installation);
  for (const m of migrations.slice(0,3)) {
    old.query("INSERT INTO org_schema_migrations VALUES(?,?,?,?,?,?)",String(m.version),m.name,m.checksum,new Date().toISOString(),"0","fixture");
  }
} finally { old.close(); }
writeFileSync(join(home,marker),JSON.stringify(config));
writeFileSync(join(home,"organisation-db.required"),config.installation);
writeFileSync(join(home,"usage.jsonl"),'{"seq":1,"inputTokens":5}');
const file = join(home,"org-knowledge.jsonl");
writeFileSync(file,"{");
assert.throws(()=>upgradeOrganisation(home),/Cannot import/);
databaseAt(home).close();
const db = databaseAt(home);
try {
  assert.equal(schemaPlan(db).current,3);
  assert.equal(db.query("SELECT * FROM org_usage").length,0);
  writeFileSync(file,'{"kind":"test"}');
  assert.equal(upgradeOrganisation(home).current,migrations.length);
  assert.equal(upgradeOrganisation(home).pending.length,0);
  assert.equal(db.lines("usage.jsonl").length,1);
  assert.equal(db.lines("org-knowledge.jsonl").length,1);
  assert.equal(db.document("controlPreparation"),undefined);
  await verifyReconnect(db);
  console.log("PASS MySQL v3 offline upgrade, interruption and retry");
} finally { db.close(); }
