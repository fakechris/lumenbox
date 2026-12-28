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

test("batches join by execution and round through rotation, never by proximity", async () => {
  const home = tempDir("insights-"), file = join(home, "usage.jsonl.calls.jsonl");
  const source = { role: "main" as const, root: "sample-root" };
  const opening = row({ call:"a", source, requestPhase:"first", prefixChange:"across/history+toolSet", prefixGap:"<1m", contextReduction:"summary" });
  const later = row({ call:"b", round:1, requestPhase:"later", source:{...source, role:"fork"}, inputTokens:70 });
  const helper = row({ kind:"select", call:"aside", requestPhase:"helper", source });
  const start = { agentId:"a", conversation:"main", turnId:"turn", model:"m", provider:"example", executionId:"run", attempt:1, continuation:0 };
  const write = (name: string, entries: unknown[]) => writeFileSync(name, entries.map(e=>JSON.stringify(e)).join("\n"));
  const starts = [{...start,id:"a",round:0},{id:"a",result:{status:"completed",stop:"tool_use"}},
    ...["WebSearch","WebFetch","WebFetch"].map((name,i)=>({id:"a",tool:{use:String(i),name}}))];
  const ends = [10,20,30].map((chars,i)=>({id:"a",tool:{use:String(i),status:"ok",chars}}));
  const next = {...start,id:"b",round:1};
  write(file+".previous", starts);
  write(file,[next,...ends]);
  const rows = [opening, helper, later];
  const rates = { m:{ inputPerM:1, outputPerM:2, cacheReadPerM:0.1, cacheWritePerM:1 } };
  const b = (await insights(home,snapshot(rows),{ rates })).builds[0]!;
  const get = (key:string) => b.parts.find(p=>p.key===key)!;
  const mix = get("batch:tools/WebFetch + WebSearch");
  assert.deepEqual([mix.calls,mix.toolCalls,mix.resultChars,mix.miss],[1,3,60,80]);
  assert.equal(get("openingChange:across/history+toolSet · <1m · summary").hit,0.8);
  const root = get("root:1");
  assert.deepEqual([root.calls,root.input,root.output,root.sampleCount,root.p50,root.p95],[3,360,300,3,20,80]);
  assert.ok(Math.abs(root.cost-0.000744)<1e-10);
  assert.doesNotMatch(JSON.stringify(b),/sample-root/);
  for (const dim of ["root:", "batch:"]) for (const k of ["calls","input","read","miss","output"] as const)
    assert.equal(b.parts.filter(p=>p.key.startsWith(dim)).reduce((sum,p)=>sum+p[k],0),b[k]);
  for (const mismatch of [{attempt:2},{executionId:"new"},{continuation:1},{agentId:"hidden"},{conversation:"other"},{model:"other"}]) {
    write(file,[{...next,...mismatch},...ends]);
    const group = (await insights(home,snapshot(rows),{phase:"later"})).builds[0]!;
    assert.equal(group.parts.find(p=>p.key==="batch:unknown")?.calls,1);
    assert.doesNotMatch(JSON.stringify(group),/WebFetch/);
  }
  for (const events of [ends.slice(1), [...ends,ends[0]], [...ends,{...start,id:"a",round:0}]]) {
    write(file,[next,...events]);
    assert.ok((await insights(home,snapshot(rows))).builds[0]!.parts.some(p=>p.key==="batch:unknown"));
  }
  write(file+".previous", [starts[0],{id:"a",result:{status:"completed",stop:"end_turn"}}]);
  write(file,[next]);
  assert.ok((await insights(home,snapshot(rows))).builds[0]!.parts.some(p=>p.key==="batch:noTools"));
});

test("percentiles exclude rollups and missing reads while task and batch totals retain them", () => {
  const rows = Array.from({length:20},(_,i)=>row({inputTokens:i,cacheWriteTokens:0,requestPhase:"later"}));
  const unknown = row({ requestPhase:"later", metering:"cache_unknown",cacheReadTokens:0,inputTokens:500 });
  const b = aggregate({...snapshot([...rows,unknown]),sums:sumUsage(rows)},new Map()).builds[0]!;
  for (const key of ["root:unknown","batch:unknown"]) {
    const p = b.parts.find(r=>r.key===key)!;
    assert.deepEqual([p.calls,p.knownCalls,p.sampleCount,p.p50,p.p95,p.unpriced],[41,40,20,9,18,41]);
    assert.equal(p.input,b.input);
  }
});

test("discarded attempts cannot masquerade as the preceding response when attempt numbers restart", async () => {
  const home = tempDir("insights-");
  const start = { agentId:"a", conversation:"main", turnId:"turn", model:"m", provider:"example", executionId:"run", continuation:0 };
  const entries = [{...start, id:"discarded", round:0, attempt:1}, {id:"discarded", result:{status:"completed", stop:"end_turn"}},
    {...start, id:"producer", round:0, attempt:2}, {id:"producer", result:{status:"completed", stop:"tool_use"}},
    {id:"producer",tool:{use:"use",name:"WebFetch"}},{id:"producer",tool:{use:"use",status:"ok",chars:123}},
    {...start, id:"next", round:1, attempt:1}];
  const file = join(home,"usage.jsonl.calls.jsonl");
  writeFileSync(file, entries.map(e=>JSON.stringify(e)).join("\n"));
  writeFileSync(file+".previous", '{"tool":broken}');
  const rows = ["discarded","producer","next"].map((call,i)=>row({ call, round:i===2?1:0, prefixChange:"within/append",
    requestPhase:"later", source:{role:"main", root:"a", ...(i===2 && {origin:"shared", works:["a","b"]})} }));
  const report = await insights(home,snapshot(rows));
  assert.equal(report.damaged,false,"the older unrelated file was not needed");
  const b = report.builds[0]!;
  assert.ok(!b.parts.some(p=>p.key==="batch:noTools"));
  assert.equal(b.parts.find(p=>p.key==="batch:unknown")?.calls,3);
  assert.equal(b.parts.find(p=>p.key==="root:1")?.calls,2);
  assert.equal(b.parts.find(p=>p.key==="root:unknown")?.calls,1);
  assert.equal(b.unlinked,1);
});
