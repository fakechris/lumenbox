import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";
import { auditRecords } from "./ledger-store.ts";
import { appendOrg, orgStream, databaseAt, marker, OrgDatabase } from "./org-db.ts";
import { snapshotOrganisation, upgradeOrganisation } from "./org-migrate.ts";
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
    writeFileSync(join(agent,"config-versions.jsonl"),'{"kind":"version","n":3}');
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
    assert.equal(new ConfigVersions(id=>path("agents/"+id)).latest("a")?.n,3);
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
      assert.equal(new ConfigVersions(id=>join(copy,"agents",id)).latest("a")?.n,3);
    } finally { restored.close(); }
  } finally { db.close(); }
});
