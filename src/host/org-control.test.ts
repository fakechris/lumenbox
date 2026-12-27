import { OrgSharedCatalogStore } from "./org-shared-catalog.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";
import { auditRecords } from "./ledger-store.ts";
import { appendOrg, orgStream, databaseAt, marker, OrgDatabase } from "./org-db.ts";
import { migrateOrganisation, snapshotOrganisation, upgradeOrganisation } from "./org-migrate.ts";
import { schemaPlan } from "./org-schema.ts";
import { controls } from "./org-control.ts";
import { ledgerSources, streamLines } from "./audit-package.ts";
import { ConfigVersions } from "../agents/config-versions.ts";
import { lastActiveByPrincipal } from "./self-merge.ts";
import { UsageLog } from "./usage.ts";
import { OrgConnectorStore } from "./org-connectors.ts";

useTempDirCleanup();

test("offline v3 adoption is atomic, preserves archive boundaries and ignores stale files through recovery", async () => {
  const home = tempDir("control-source-"), copy = tempDir("control-backup-");
  const path = (name:string) => join(home,name);
  const config = { backend:"sqlite" as const,installation:"fixture" };
  const old = new OrgDatabase(home,config,true);
  old.initialize(3);
  old.close();
  writeFileSync(path(marker),JSON.stringify(config));
  writeFileSync(path("organisation-db.required"),config.installation);
  const db = databaseAt(home)!;
  try {
    for (const spec of controls) for (const stream of spec.streams) {
      writeFileSync(path(stream),JSON.stringify({seq:1,kind:"initial",inputTokens:17,call:"original"}));
      assert.equal(appendOrg(path(stream),"{}"),false);
    }
    const policy = path("policy.jsonl"), previous = '{"kind":"previous"}';
    writeFileSync(path("policy.2026-01.jsonl"),previous);
    const agent = path("agents/a");
    mkdirSync(agent,{recursive:true});
    writeFileSync(join(agent,"config-versions.jsonl"),'{"kind":"version","n":3,"config":{"standing":{"SOUL":"old"}}}');
    const network = Array.from({length:305},(_,i)=>JSON.stringify({i,host:"测试".repeat(55)}));
    writeFileSync(path("network-events.jsonl.1"),network.join("\r\n"));
    writeFileSync(path("org-connectors.json"),'{"items":[]}');
    writeFileSync(path("org-shared-catalog.json"),'{');
    assert.throws(()=>upgradeOrganisation(home));
    assert.equal(schemaPlan(db).current,3);
    assert.equal(orgStream(policy),undefined);
    writeFileSync(path("org-shared-catalog.json"),'{"items":[]}');
    upgradeOrganisation(home);
    upgradeOrganisation(home);
    for (const spec of controls) for (const stream of spec.streams) {
      writeFileSync(path(stream),"stale");
      assert.ok(appendOrg(path(stream),'{"seq":2,"kind":"second"}'));
      assert.deepEqual(db.lines(stream).map(line=>JSON.parse(line).kind),["initial","second"]);
      assert.equal(readFileSync(path(stream),"utf8"),"stale");
    }
    writeFileSync(path("org-connectors.json"),'{"items":[{"id":"stale"}]}');
    assert.deepEqual(new OrgConnectorStore(home).listAll(),[]);
    assert.deepEqual(new UsageLog(path("usage.jsonl")).since(1).map(r=>r.seq),[2]);
    assert.deepEqual(Array.from(auditRecords(path("network-events.jsonl"),"rotated")).slice(0,305),network);
    const active = () => lastActiveByPrincipal({home,usage:path("usage.jsonl")},[{id:"member",identities:[]}]).get("member");
    assert.equal(active(),undefined);
    assert.ok(appendOrg(path("usage.jsonl"),'{"seq":3,"principal":"member","at":"2026-12-27T00:00:00Z"}'));
    assert.equal(active(),"2026-12-27T00:00:00Z");
    const history = new ConfigVersions(id=>path("agents/"+id));
    assert.equal(history.latest("a")?.n,3);
    history.saved("a",{title:"Teacher"},"Alex",{before:{title:"Guide"}});
    assert.equal(new ConfigVersions(id=>path("agents/"+id)).latest("b"),undefined);
    assert.equal(appendOrg(path("turns.jsonl"),"{}"),false);
    const usage = new UsageLog(path("usage.jsonl"));
    const call = { agentId:"a", agentName:"A", provider:"test", model:"test", inputTokens:1, outputTokens:2, cacheReadTokens:0, cacheWriteTokens:0, round:0 };
    assert.equal(usage.record({...call,call:"original"}).seq,1);
    assert.equal(usage.record({...call,call:"new"}).seq,4);
    assert.equal(readFileSync(path("usage.jsonl"),"utf8"),"stale");
    assert.deepEqual(usage.since(3).map(r=>r.call),["new"]);
    const exported = [];
    for await (const line of streamLines(ledgerSources(policy))) exported.push(line);
    assert.deepEqual(exported,[previous,...db.lines("policy.jsonl")]);
    snapshotOrganisation(home,copy);
    writeFileSync(join(copy,"organisation-db.required"),config.installation);
    const restored = databaseAt(copy)!;
    try {
      assert.deepEqual(Array.from(auditRecords(join(copy,"policy.jsonl"),"monthly")),exported);
      for (const spec of controls) for (const stream of spec.streams) assert.deepEqual(restored.lines(stream),db.lines(stream));
      assert.equal(restored.document("org-connectors.json"),'{"items":[]}');
      const versions = new ConfigVersions(id=>join(copy,"agents",id)).list("a");
      assert.deepEqual(versions.map(v=>[v.n,v.config.title,v.config.standing?.SOUL]),[
        [3,undefined,"old"],[4,"Guide","old"],[5,"Teacher","old"]
      ]);
    } finally { restored.close(); }
  } finally { db.close(); }
});

test("a failed admin write cannot publish a member submission, even after a later successful write", () => {
  const home = tempDir("org-policy-");
  migrateOrganisation(home,{backend:"sqlite"});
  const db = databaseAt(home)!;
  try {
    const store = new OrgSharedCatalogStore(home);
    const submit = () => {
      const result = store.submit({kind:"skill",name:"sample"},{principalId:"member",name:"Member",admin:false});
      assert.ok(result.ok);
      return result.item.status;
    };
    assert.equal(submit(),"pending_review");
    db.query("PRAGMA query_only=ON");
    assert.throws(()=>store.setAllowDirectMemberShare(true));
    const connectors = new OrgConnectorStore(home);
    assert.throws(()=>connectors.upsert({name:"sample",enabled:true,mode:"shared_template",visibility:{kind:"all_members"}}));
    db.query("PRAGMA query_only=OFF");
    assert.deepEqual(connectors.listAll(),[]);
    assert.equal(submit(),"pending_review");
    assert.equal(new OrgSharedCatalogStore(home).policy().allowDirectMemberShare,false);
    store.setAllowDirectMemberShare(true);
    assert.equal(submit(),"published");
  } finally { db.close(); }
});

test("usage adoption rejects broken cursors, allows gaps and keeps unknown dates in budgets", () => {
  const home = tempDir("org-usage-"), file = join(home,"usage.jsonl");
  for (const rows of [[{seq:0}],[{seq:11},{seq:11}],[{seq:11},{seq:4}],[{seq:1,cacheWriteTokens:-1}]]) {
    writeFileSync(file,rows.map(row=>JSON.stringify(row)).join("\n"));
    assert.throws(()=>migrateOrganisation(home,{backend:"sqlite"}),/org_usage/);
    assert.equal(databaseAt(home),undefined);
  }
  const rows = ["2020-01-01T00:00:00Z","2026-01-01T08:00:00+08:00","invalid","2026-01-01T00:00:01Z"].map((at,i)=>({
    at,seq:i*2+1,principal:i===3?"other":"one",agentId:"a",inputTokens:1,outputTokens:2,cacheReadTokens:3,cacheWriteTokens:4,
  }));
  writeFileSync(file,rows.map(row=>JSON.stringify(row)).join("\n"));
  migrateOrganisation(home,{backend:"sqlite"});
  const db = databaseAt(home)!;
  try {
    const log = new UsageLog(file);
    const since = Date.parse("2026-01-01T00:00:00Z");
    assert.equal(log.spentSincePrincipal(since,"one"),20);
    assert.equal(log.spentSincePrincipal(since+1,"one"),10);
    assert.equal(log.spentSinceAgent(since,"a"),30);
    assert.deepEqual(log.windowRows(since,"one").map(r=>r.seq),[3,5]);
  } finally { db.close(); }
});
