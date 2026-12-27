import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";
import { databaseAt, marker, OrgDatabase } from "./org-db.ts";
import { migratePersonal, upgradeOrganisation } from "./org-migrate.ts";
import { ensureOwner } from "./installation.ts";
import { backupNow } from "./backup.ts";
import { readChannels, readSettings, saveChannels, saveSettings } from "./settings-store.ts";
import { loadConfig, saveConfig } from "../config.ts";

useTempDirCleanup();
const door = {id:"team",type:"dingtalk",incarnation:1,boxId:"default",name:"Team"};

for (const version of [7,8]) test(`v${version} remains on files until a complete offline upgrade, including validated channel identities`,()=>{
  const home = tempDir("settings-upgrade-");
  const config = {backend:"sqlite" as const,installation:"fixture"};
  const old = new OrgDatabase(home,config,true);
  old.initialize(version);
  old.close();
  writeFileSync(join(home,marker),JSON.stringify(config));
  writeFileSync(join(home,"organisation-db.required"),config.installation);
  const db = databaseAt(home)!;
  const file = join(home,"config.json"), channels = join(home,"channels.json");
  try {
    saveSettings(file,{model:"original",personBoxQuotas:{},personalBoxQuota:0});
    const before = readFileSync(file,"utf8");
    for (const rows of [[door,door],[{...door,type:"invalid"}],[{...door,incarnation:2}],[{...door,secret:"fixture"}]]) {
      saveChannels(channels,rows);
      assert.throws(()=>upgradeOrganisation(home));
      assert.equal(db.document("schema"),String(version));
      assert.equal(readFileSync(file,"utf8"),before);
      assert.deepEqual(JSON.parse(readChannels(channels)!).channels,rows);
    }
    saveChannels(channels,[door]);
    saveSettings(file,{personalBoxQuota:100});
    assert.throws(()=>upgradeOrganisation(home));
    writeFileSync(file,before);
    upgradeOrganisation(home);
    assert.deepEqual(readSettings(file),{model:"original",personalBoxQuota:0});
    saveChannels(channels,[]);
    saveSettings(file,{});
    assert.equal(readFileSync(file,"utf8"),before);
    upgradeOrganisation(home);
    assert.deepEqual(readSettings(file),{});
    assert.deepEqual(JSON.parse(readChannels(channels)!).channels,[]);
  } finally { db.close(); }
});

test("personal adoption keeps credentials local, resolves interrupted mixed saves and restores database settings",()=>{
  const home = tempDir("settings-personal-");
  process.env.AGENTBOX_HOME = home;
  delete process.env.AGENTBOX_CONFIG;
  ensureOwner(join(home,"principals.json"),join(home,"bootstrap-code"),{desktop:true,name:"Owner"});
  const file = join(home,"config.json"), channels = join(home,"channels.json");
  const local = {env:{LOCAL_ONLY:"fixture"},baseUrl:"https://example.invalid"};
  saveSettings(file,{...local,model:"first",personBoxQuotas:{owner:2}});
  saveChannels(channels,[door]);
  migratePersonal(home);
  const db = databaseAt(home)!;
  try {
    assert.deepEqual(db.query("SELECT id FROM org_model_settings").map(row=>row.id),["model"]);
    assert.equal(loadConfig().personBoxQuotas?.owner,2);
    saveConfig({model:"updated",boxCpus:"2",personBoxQuotas:{owner:null}});
    assert.deepEqual(JSON.parse(readFileSync(file,"utf8")),{...local,boxCpus:"2"});
    const revision = db.document("settingsRevision");
    assert.ok(revision);
    for (const id of ["uncommitted",revision]) {
      writeFileSync(file+".pending",JSON.stringify({installation:db.config.installation,revision:id,local:{...local,boxCpus:"4"}}));
      assert.equal(loadConfig().boxCpus,id===revision?"4":"2");
      assert.equal(existsSync(file+".pending"),false);
    }
    assert.throws(()=>saveSettings(file,{providerSettings:{example:{apiKey:"fixture"}}}));
    assert.equal(loadConfig().model,"updated");
    process.env.AGENTBOX_CONFIG = join(home,"other.json");
    assert.throws(()=>loadConfig(),/standard config/);
    delete process.env.AGENTBOX_CONFIG;
    saveChannels(channels,[{...door,name:"Renamed"}]);
    const copy = backupNow({from:home,to:tempDir("settings-copy-"),stamp:"backup"}).path;
    try {
      assert.deepEqual(readSettings(join(copy,"config.json")),{...local,boxCpus:"4",model:"updated"});
      assert.deepEqual(JSON.parse(readChannels(join(copy,"channels.json"))!).channels,[{...door,name:"Renamed"}]);
    } finally { databaseAt(copy)?.close(); }
  } finally { db.close(); }
});
