import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";
import { cli } from "../testing/home-format-kit.ts";
import { databaseAt, marker, writeOrg } from "./org-db.ts";
import { migrateOrganisation, migratePersonal } from "./org-migrate.ts";
import { ensureOwner, OWNER_ID } from "./installation.ts";
import { holdHome } from "./home-lock.ts";
import { Principals } from "./principals.ts";
import { SessionEpochs } from "../web/session-epochs.ts";
import { backupNow } from "./backup.ts";
import { UsageLog } from "./usage.ts";
import { appendLineDurably, ledgerLines } from "./ledger-store.ts";
import { principalFor } from "../watchdog/install.ts";

useTempDirCleanup();

test("personal adoption is explicit and preserves the Owner, usage and revocations across reopen and restore", async t => {
  const home = tempDir("personal-db-");
  const roster = join(home,"principals.json"), usage = join(home,"usage.jsonl");
  const policy = join(home,"policy.jsonl");
  ensureOwner(roster,join(home,"bootstrap-code"),{desktop:true,name:"Original"});
  const entry = {agentId:"one",agentName:"One",provider:"test",model:"fixture",inputTokens:5,outputTokens:2,cacheReadTokens:0,cacheWriteTokens:0,round:0};
  new UsageLog(usage).record({...entry,call:"before"});
  appendLineDurably(policy,'{"kind":"first"}');
  const original = readFileSync(roster,"utf8");
  assert.equal(databaseAt(home),undefined);
  assert.throws(()=>migrateOrganisation(home,{backend:"sqlite"}));
  const lock = holdHome(home);
  try { assert.throws(()=>migratePersonal(home),/Stop the organisation/); }
  finally { lock.stopped("test"); }
  assert.equal(existsSync(join(home,marker)),false);
  const result = await cli(t,home,["org-db","migrate","personal-sqlite"]);
  assert.equal(result.status,0,result.stderr);
  assert.equal(JSON.parse(result.stdout).backend,"sqlite");
  const db = databaseAt(home)!;
  assert.throws(()=>migratePersonal(home));
  assert.throws(()=>migrateOrganisation(home,{backend:"postgres"}),/local only/);
  assert.throws(()=>writeOrg(roster,{principals:[],installation:{mode:"organisation"}}));
  const people = new Principals(roster);
  people.save(people.list().map(p=>({...p,name:"Updated"})));
  assert.equal(readFileSync(roster,"utf8"),original);
  assert.equal(principalFor({home},"Updated"),OWNER_ID);
  const log = new UsageLog(usage);
  assert.equal(log.record({...entry,call:"before"}).seq,1);
  assert.equal(log.record({...entry,call:"after"}).seq,2);
  new SessionEpochs(join(home,"session-epochs.json")).bump(OWNER_ID);
  appendLineDurably(policy,'{"kind":"second"}');
  assert.equal(readFileSync(policy,"utf8"),'{"kind":"first"}\n');
  db.query("CREATE TRIGGER deny_write BEFORE INSERT ON org_security_events BEGIN SELECT RAISE(ABORT,'offline'); END");
  assert.throws(()=>appendLineDurably(policy,'{"kind":"third"}'),/offline/);
  assert.equal(readFileSync(policy,"utf8"),'{"kind":"first"}\n');
  db.query("DROP TRIGGER deny_write");
  const copy = backupNow({from:home,to:tempDir("personal-copy-"),stamp:"backup"}).path;
  db.close();
  for (const dir of [home,copy]) {
    const current = new Principals(join(dir,"principals.json"));
    assert.equal(current.installation().mode,"single-machine");
    assert.deepEqual(current.list().map(p=>[p.id,p.name]),[[OWNER_ID,"Updated"]]);
    assert.throws(()=>current.save([]));
    assert.equal(new SessionEpochs(join(dir,"session-epochs.json")).of(OWNER_ID),1);
    assert.deepEqual(new UsageLog(join(dir,"usage.jsonl")).since().map(r=>r.call),["before","after"]);
    assert.deepEqual([...ledgerLines(join(dir,"policy.jsonl"))],['{"kind":"first"}','{"kind":"second"}']);
    databaseAt(dir)!.close();
  }
});

test("personal adoption refuses organisation and malformed rosters without selecting a database", () => {
  for (const installation of [{mode:"organisation"},{mode:"single-machine",ownerId:"other"}]) {
    const home = tempDir("not-personal-");
    writeFileSync(join(home,"principals.json"),JSON.stringify({installation,principals:[{id:"one",name:"One",role:"admin"}]}));
    assert.throws(()=>migratePersonal(home));
    assert.equal(databaseAt(home),undefined);
    assert.equal(existsSync(join(home,"organisation.sqlite")),false);
  }
});
