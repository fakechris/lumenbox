import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { writeFileSync } from "node:fs";
import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";
import { aggregate, insights } from "../host/cache-insights.ts";
import { prefixLabel } from "../host/cache-stamp.ts";
import { sumUsage } from "../host/usage-history.ts";
import { UsageLog, type UsageRecord } from "../host/usage.ts";
import { cacheReport } from "./cache-insights-route.ts";
import { isAdminReport, usageFeed } from "./admin-reports.ts";
useTempDirCleanup();
const at = "2026-11-10T00:00:00.000Z";
const row = (over: Partial<UsageRecord> = {}): UsageRecord => ({ at, seq: 1, agentId: "a", agentName: "A", turnId: "turn",
  conversation: "main", model: "m", provider: "example", kind: "turn", inputTokens: 10, cacheWriteTokens: 10,
  cacheReadTokens: 80, outputTokens: 100, round: 0, ...over });
const snapshot = (rows: UsageRecord[]) => ({ rows, sums: [], cut: false, damaged: false });
const build = { version: "1", commit: "abcdef1" };
test("old builds join by turn only, continuation zero does not become an opener after filtering", async () => {
  const home = tempDir("insights-");
  writeFileSync(join(home,"turns.2026-11.jsonl"), JSON.stringify({ id:"turn", event:"begin", at, build })+"\n");
  const later = new Date(Date.parse(at)+1000).toISOString();
  const result = await insights(home, snapshot([row(),row({ at:later }),row({ kind:"select", turnId:"other", at:later })]), { from: Date.parse(later) });
  const b = result.builds.find(r => r.key !== "unknown")!;
  assert.equal(b.inferred, 1);
  assert.equal(b.parts.find(p => p.key === "phase:later")?.calls, 1);
  assert.equal(result.builds.find(r => r.key === "unknown")?.calls, 1);
  assert.equal(aggregate(snapshot([row()]),new Map(),{to:Date.parse(at)}).builds.length,0);
});
test("summarized calls retain weighted coverage, phase, deployment, policy and disjoint prefix groups", () => {
  const buildStamp = { ...build, deployment:"demo", policy:"v1" };
  const first = row({buildStamp, requestPhase:"first", prefixChange:"across/system"});
  const later = row({buildStamp, requestPhase:"later", prefixChange:"within/append",cacheReadTokens:180});
  const rows = [first, later, later, row({buildStamp, metering:"cache_unknown", cacheReadTokens:0, inputTokens:490, kind:"select"})];
  for (const s of [snapshot(rows),{ ...snapshot([]), sums:sumUsage(rows) }]) {
    const r = aggregate(s,new Map([["turn",{at, build:{version:"wrong",commit:"wrong"}}]])).builds[0]!;
    assert.equal(r.key,"1 @ abcdef1"); assert.equal(r.calls,4); assert.equal(r.inferred,0);
    assert.equal(r.hit,440/500); assert.equal(r.coverage,0.5); assert.equal(r.miss,60);
    for (const key of ["policy:v1","deployment:demo","phase:later","prefix:within/append"]) assert.ok(r.parts.some(p=>p.key===key));
    assert.equal(r.parts.filter(p=>p.key.startsWith("prefix:")).reduce((a,b)=>a+b.miss,0),60);
  }
  assert.equal(prefixLabel({state:"compared",changes:["history","system"],sameTurn:false,gapMs:10,common:1,commonTools:0,before:2,after:3,removed:0,added:0}),"across/history+system");
});
test("a real ledger stamps helpers and main calls, separates rollback boots and keeps unknowns out", () => {
  const log = new UsageLog(join(tempDir("insights-"),"usage.jsonl"));
  const record = log.record(row({ kind:"select",metering:"cache_unknown",cacheReadTokens:0 }));
  assert.ok(record.buildStamp?.policy);
  assert.equal(record.requestPhase,"helper");
  const other = row({buildStamp:{...record.buildStamp!,deployment:"next"}});
  const result = aggregate(snapshot([record,other]),new Map(),{deployment:record.buildStamp!.deployment});
  assert.equal(result.builds[0]?.hit,null);
  assert.equal(result.builds[0]?.calls,1);
});
test("admin routing and agent visibility also guard examples, model labels and routines", async () => {
  assert.ok(isAdminReport("GET /api/cache-insights"));
  const home = tempDir("insights-");
  const r = await cacheReport(new URLSearchParams(), {everything:()=>snapshot([row(),row({agentId:"hidden",model:"hidden",conversation:"routine/hidden"})])},
    {personId:"admin",known:true},{ agent:id=>id==="a" },{},home);
  assert.equal(r.status,200);
  assert.doesNotMatch(JSON.stringify(r.body),/hidden/);
});

test("old archived prefix details are joined by call id and never copied to member usage", async () => {
  const home = tempDir("insights-");
  const records = [{ id:"c",context:{reductions:[{outcome:"summary"}]} }, { id:"c",result:{prefix:{
    state:"compared", sameTurn:false, changes:["history"], gapMs:74000, message:{ shorterResult:true },
  }} }];
  writeFileSync(join(home,"usage.jsonl.calls.jsonl.previous"),records.map(r=>JSON.stringify(r)).join("\n"));
  const result = await insights(home,snapshot([row({call:"c"}),row({call:"separate",turnId:"two"})]));
  const labels = result.builds[0]!.parts.map(b=>b.key);
  for(const name of ["opening:comparable","opening:uncompared","reduction:summary","gap:1–5m","prefix:across/history+shorterResult"]) {
    assert.ok(labels.includes(name),name);
  }
  const masked = usageFeed(row({buildStamp:{...build,deployment:"private",policy:"private"},requestPhase:"first",prefixChange:"private",prefixGap:"private",contextReduction:"private"}));
  assert.doesNotMatch(JSON.stringify(masked),/private|requestPhase/);
  assert.equal(masked.cacheReadTokens,80);
});

test("fork inherits the routine key, matched cohorts separate size bands, interval filters keep the first observed timestamp", () => {
  const source = {root:"work",role:"main" as const,routine:"sample"};
  const child = row({at:"2026-11-11T00:00:00.000Z",source:{root:"work",role:"fork"},turnId:"child",conversation:"fork/child"});
  const entries = [row({source}),child,{...child,round:1,inputTokens:16000}];
  const b = aggregate(snapshot(entries), new Map(), {routine:"sample",from:Date.parse(child.at)}).builds[0]!;
  assert.equal(b.firstSeen,Date.parse(at));
  assert.equal(b.calls,2);
  assert.equal(b.parts.find(p=>p.key==="scope:fork")?.calls,2);
  assert.equal(b.parts.filter(p=>p.key.startsWith("cohort:")).length,2);
});

test("compaction groups by original call size and never invents a legacy size or write", () => {
  const small = row({ inputTokens: 4920, cacheWriteTokens: 0, requestPhase: "later", metering: "cache_unknown", reported: { cacheRead: 80 } });
  const sums = sumUsage([small, small, { ...small, inputTokens: 9000 }]);
  assert.equal(sums.length, 2);
  const report = () => aggregate({ ...snapshot([]), sums }, new Map()).builds[0]!;
  assert.equal(report().parts.find(p => p.key.endsWith("<8k"))?.calls, 2);
  assert.equal(report().writeCalls, 0);
  assert.equal(report().knownCalls, 3);
  delete sums[0]!.inputBand;
  assert.equal(report().parts.filter(p => p.key.startsWith("cohort:")).length, 1);
  assert.equal(report().calls, 3);
});

test("a rotated start and its result join across a custom call ledger", async () => {
  const home = tempDir("insights-"), ledger = join(home, "custom.jsonl");
  writeFileSync(ledger + ".calls.jsonl.previous", JSON.stringify({ id:"split", context:{ reductions:[{outcome:"trim"}] } }));
  writeFileSync(ledger + ".calls.jsonl", JSON.stringify({ id:"split", result:{ prefix:{ state:"first" } } }));
  const r = await insights(home, snapshot([row({call:"split"})]), {}, ledger);
  const labels = r.builds[0]!.parts.map(b => b.key);
  assert.ok(labels.includes("prefix:first") && labels.includes("reduction:trim"));
});

test("opening triggers reconcile across rotation, missing links and partial metering", async () => {
  const home = tempDir("insights-");
  const rows = ["person","job","schedule","host","job","person","unsupported"].map((kind,i) =>
    row({ call:String(i), turnId:kind+i, conversation:i===3?"fork/example":"main", requestPhase:"first", prefixChange:"first",
      ...(i===4 && {metering:"cache_unknown",cacheReadTokens:0}) }));
  const starts = rows.map((r,i) => ({ id:r.call, agentId:i===5?"other":r.agentId, conversation:r.conversation,
    turnId:r.turnId, cause:{kind:r.turnId!.slice(0,-1),id:"private-id"} }));
  const file = join(home,"usage.jsonl.calls.jsonl");
  writeFileSync(file+".previous", starts.slice(0,4).map(x=>JSON.stringify(x)).join("\n"));
  writeFileSync(file, starts.slice(4).map(x=>JSON.stringify(x)).join("\n"));
  const report = await insights(home,snapshot([...rows,row({requestPhase:"later"}),row({kind:"select"}),row({turnId:"old"})]));
  const b = report.builds[0]!, parts = b.parts.filter(p=>p.key.startsWith("cause:"));
  assert.deepEqual(Object.fromEntries(parts.map(p=>[p.key,p.calls])), {
    "cause:person":1,"cause:job":2,"cause:schedule":1,"cause:fork":1,"cause:later":1,"cause:helper":1,"cause:unknown":3,
  });
  for (const k of ["calls","input","known","read","miss"] as const) assert.equal(parts.reduce((n,p)=>n+p[k],0),b[k]);
  const job = parts.find(p=>p.key==="cause:job")!;
  assert.equal(job.knownCalls,1);
  assert.equal(job.coverage,100/120);
  assert.doesNotMatch(JSON.stringify(report),/private-id|cause:unsupported|cause:other/);
});
