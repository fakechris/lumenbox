import assert from "node:assert/strict";
import { test } from "node:test";
import { join } from "node:path";
import { writeFileSync } from "node:fs";
import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";
import { databaseAt, marker, OrgDatabase } from "./org-db.ts";
import { holdHome } from "./home-lock.ts";
import { createHash } from "node:crypto";
import { changes, statements, migrations } from "./org-changes.ts";
import { schemaPlan, upgradeSchema } from "./org-schema.ts";
import { upgradeOrganisation } from "./org-migrate.ts";

useTempDirCleanup();

test("released migration checksums and the MySQL v3 baseline remain immutable", () => {
  const mysql = changes.slice(0,3).map(change => statements(change,"mysql"));
  assert.equal(createHash("sha256").update(JSON.stringify(mysql)).digest("hex"),"c53ef27bda6625010a8432b790d2e993675f0654339aa7f929c1a6cbd15baf49");
  assert.deepEqual(migrations.map(m => m.checksum), [
    "a0ce2891dee26e51bbec8b2523ca8d72e128dbfc4e671abf36d5eb86ee0143f8",
    "a0d7ba189ac6fdd1a224f0a71b8c32a58757be6f9188741d1dfd219a5a2130db",
    "42c7fabe4877d61c4b8655cb3d165804634bbd12c06965f6b1ed6c8d11ceea35",
    "48123de30f84e69902aa9fd4309d779538c08c49e20c4ce21251408e2e651b52",
    "a7cd001f6385123bb964dc54bce4d23ff5d4f46101940df00bc5cae6ad8ed330",
    "f1d0c9424c9851f0fd1b8d09324c22a3f3d6cf68490bd2fa8a45beb247bc32cb",
    "936cf1ac3a5928dc5947a3d31db55dbf0a5309186637628efd354bea47cf37cf",
    "a2d0b9afacdda45e96be6d8907d5c16ee3ed34e4f13c152f04f5885a0b01cbfc",
    "a9af5b60ba0a90c1c3f44d49157900122097d2ccd3bdf5949af08f60b5868a10",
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

test("v2 backfill preserves tenant boundaries, ordered identities and duty revocation, including across failed writes", () => {
  const home = tempDir("org-relations-");
  const db = new OrgDatabase(home, { backend:"sqlite", installation:"fixture" }, true);
  try {
    db.initialize(2);
    const owner = {id:"owner",name:"Owner",role:"admin",identities:["door:owner"]};
    const member = {id:"one",name:"One",role:"driver",identities:["door:one",{ identity:"staff:one",incarnation:2,browserExpiresAt:120 }],adminScopes:["storage","audit"],aliases:["former"]};
    const roster = { principals:[owner,member] };
    const directory = (channelId: string, departmentVendorIds: string[]) => ({
      source:{channelId,incarnation:2,tenantKey:"tenant-"+channelId},
      snapshot:{departments:departmentVendorIds.map(vendorId=>({name:"Unit",vendorId,parentVendorId:null})),
        people:[{vendorSubject:"one",name:"One",departmentVendorIds}]},
    });
    db.put("principals.json",JSON.stringify(roster));
    db.put("directory.json",JSON.stringify({door:directory("door",["a","b"]),staff:directory("staff",["a"])}));
    assert.equal(schemaPlan(db).current,2);
    upgradeSchema(db);
    assert.deepEqual(JSON.parse(db.document("principals.json")!),roster);
    assert.equal(db.query("SELECT * FROM org_memberships WHERE subject='one'").length,3);
    assert.equal(db.query("SELECT DISTINCT source_id FROM org_departments WHERE department_id='a'").length,2);
    assert.equal(db.query("SELECT * FROM org_member_history WHERE event_kind='baseline'").length,2);
    assert.throws(()=>db.put("principals.json",JSON.stringify({principals:[owner,{...member,identities:["door:owner"]}]})));
    assert.deepEqual(JSON.parse(db.document("principals.json")!),roster);
    db.put("principals.json",JSON.stringify({principals:[owner,{...member,role:"viewer",adminScopes:[]}]}));
    assert.equal(db.query("SELECT * FROM org_admin_grants").length,0);
    db.put("principals.json",JSON.stringify({principals:[owner]}));
    assert.equal(db.query("SELECT * FROM org_identities WHERE member_id='one'").length,0);
    assert.deepEqual(db.query("SELECT event_kind FROM org_member_history WHERE member_id='one'").map(row=>row.event_kind).sort(),["baseline","duties","removed","role"]);
  } finally { db.close(); }
});

test("v7 usage backfill rolls back an inconsistent cursor and preserves original payloads on retry", () => {
  const home = tempDir("org-window-");
  const db = new OrgDatabase(home,{backend:"sqlite",installation:"fixture"},true);
  try {
    db.initialize(7);
    const payload = JSON.stringify({seq:2,at:"2026-01-01T08:00:00+08:00"});
    db.append("usage.jsonl",payload);
    db.query("UPDATE org_usage SET occurred_at=?, usage_seq=1","2026-01-01T08:00:00+08:00");
    assert.throws(()=>upgradeSchema(db), /cursor mismatch/);
    assert.equal(schemaPlan(db).current,7);
    db.query("UPDATE org_usage SET usage_seq=2");
    upgradeSchema(db);
    assert.equal(db.query("SELECT occurred_at FROM org_usage")[0]?.occurred_at,"2026-01-01T00:00:00.000Z");
    assert.deepEqual(db.lines("usage.jsonl"),[payload]);
  } finally { db.close(); }
});
