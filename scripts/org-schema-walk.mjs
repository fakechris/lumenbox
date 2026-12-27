import { verifyReconnect } from "./org-reconnect.mjs";
/** Disposable PostgreSQL only. Exercise the upgrade path separately from a new installation. */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { databaseAt, marker, OrgDatabase } from "../src/host/org-db.ts";
import { upgradeOrganisation } from "../src/host/org-migrate.ts";
import { migrations } from "../src/host/org-changes.ts";
import { schemaPlan } from "../src/host/org-schema.ts";
import { hermeticEnv } from "./test-env.mjs";

const env=hermeticEnv();
for(const key of Object.keys(process.env)) if(!(key in env))delete process.env[key];
Object.assign(process.env,env);
const { startWebServer }=await import("../src/web/server.ts");
async function bootWithoutUpgrade(directory, expected) {
  process.env.AGENTBOX_HOME=directory;
  const stop=await startWebServer({
    port:0,host:"127.0.0.1",token:randomUUID(),onLog:()=>{},
    boxProvisioner:{kind:"docker",boxName:"fixture",label:"Docker",connect:async()=>{throw Error("Unexpected connection");}},
  });
  try {
    assert.equal(databaseAt(directory)?.document("schema"),expected);
    if(!expected)assert.equal(existsSync(join(directory,marker)),false);
  } finally { stop(); }
  databaseAt(directory)?.close();
}


const home = mkdtempSync(join(tmpdir(),"org-upgrade-"));
const config = { backend:"postgres", installation:randomUUID(), uriPath:process.argv[2] };
const source = new OrgDatabase(home,config,true);
try {
  source.initialize(1);
  source.put("principals.json", JSON.stringify({principals:[
    {id:"owner",name:"Owner",role:"admin",identities:["door:owner"]},
    {id:"member",name:"Member",role:"driver",identities:["door:member"],adminScopes:["audit"]},
  ]}));
  source.put("session-epochs.json",JSON.stringify({one:7}));
  source.close();
  writeFileSync(join(home,marker), JSON.stringify(config));
  writeFileSync(join(home,"organisation-db.required"),config.installation);
  await bootWithoutUpgrade(home,"1");
  const db = databaseAt(home);
  assert.equal(schemaPlan(db).current,1);
  db.query("ALTER TABLE org_documents ADD CONSTRAINT old_version CHECK (name <> 'schema' OR data = '1')");
  assert.throws(()=>upgradeOrganisation(home));
  assert.equal(schemaPlan(db).current,1);
  db.query("ALTER TABLE org_documents DROP CONSTRAINT old_version");
  assert.equal(upgradeOrganisation(home).current,migrations.length);
  assert.deepEqual(upgradeOrganisation(home).pending,[]);
  assert.equal(JSON.parse(db.document("session-epochs.json")).one,7);
  assert.equal(db.query("SELECT duty FROM org_admin_grants WHERE member_id='member'")[0].duty,"audit");
  assert.equal(db.query("SELECT identity FROM org_identities WHERE member_id='member'")[0].identity,"door:member");
  await verifyReconnect(db);
  // Lose the worker before COMMIT. A new lookup must check the installation
  // again and must not continue or replay the interrupted transaction.
  assert.throws(() => db.transaction(() => {
    db.query("UPDATE org_sessions SET epoch=8 WHERE principal='one'");
    const wait = Atomics.wait;
    try {
      Atomics.wait = () => "timed-out";
      db.query("SELECT 1");
    } finally { Atomics.wait = wait; }
  }), /timed out/);
  const reopened = databaseAt(home);
  assert.notEqual(reopened, db);
  assert.equal(JSON.parse(reopened.document("session-epochs.json")).one, 7);
  db.close();
  assert.equal(databaseAt(home), reopened);
  reopened.query("DELETE FROM org_schema_migrations WHERE version=1");
  assert.throws(()=>schemaPlan(reopened),/history mismatch/);
  reopened.close();
  console.log("PostgreSQL PASS adoption, rollback, retry and history verification");
} finally {
  source.close();
  rmSync(home,{recursive:true,force:true});
}

for (const version of [undefined,1,2]) {
  const directory=mkdtempSync(join(tmpdir(),"org-preserve-"));
  try {
    writeFileSync(join(directory,"principals.json"),JSON.stringify({principals:[]}));
    if(version) {
      const selected={backend:"sqlite",installation:randomUUID()};
      const db=new OrgDatabase(directory,selected,true);
      db.initialize(version);
      db.close();
      writeFileSync(join(directory,marker),JSON.stringify(selected));
      writeFileSync(join(directory,"organisation-db.required"),selected.installation);
    }
    await bootWithoutUpgrade(directory,version && String(version));
  } finally { rmSync(directory,{recursive:true,force:true}); }
}
console.log("PASS startup preserves legacy, SQLite v1/v2 and PostgreSQL v1");
