// PROTOTYPE (INV-3508). The three counterexamples of the independent review of a9c7fb55. The first and third as written;
// the second in three, because a member with a job still held now keeps its standing and the reviewer's fixture cannot run a turn.
// PROTOTYPE (INV-3508). The real bus and work attention on rows: what is left in the store, in memory, in the queue and in
// the events when an operation fails at each of four places — a write, the COMMIT, after the COMMIT, part way through saying so.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AgentBus } from "../src/agents/bus.ts";
import { WorkAttention } from "../src/agents/work-attention.ts";
import type { InboundMessage } from "../src/agents/admitted-message.ts";
import { afterCommit, closeControlStore, controlDb, failAfterWrites, openControlStore, stats, transaction } from "../src/host/control-store.ts";
import { openControlRows, RowInbox, RowRoots } from "../src/host/control-rows.ts";

const registry = { tryGet: (id: string) => ({ id, profile: { name: id } }), has: () => false };
function host(dir = mkdtempSync(join(tmpdir(), "real-"))) {
  closeControlStore(); openControlStore(join(dir, "control.db"), []); openControlRows();
  const build = () => {
    const events: string[] = [], roots = new RowRoots(), focus = new WorkAttention(undefined, undefined, roots), inbox = new RowInbox<InboundMessage>();
    const bus = new AgentBus(registry as never, async () => undefined as never, event => events.push(event.type), inbox, false, undefined, focus);
    bus.holdUntil = new Promise<void>(() => {});
    return { events, roots, focus, inbox, bus };
  };
  return { dir, build, ...build() };
}
const person = (id: string): InboundMessage => ({ id, admissionKind: "person", fromId: "user", fromName: "Mia", principalId: "p", text: "Collect the quotes", priority: false, receivedAt: new Date().toISOString(), conversation: "main" });
const begun = (h: ReturnType<typeof host>) => h.focus.begin("ada", "main", [person("m1")])!;
const shape = (focus: WorkAttention) => { const w = focus.byId("m1")!; return { status: w.status, peers: w.peers, awaiting: w.awaiting, delegations: (w.delegations ?? []).map(d => `${d.to}:${d.settled?.why ?? "open"}`) }; };
/** The request as the store has it, read without starting anything on it. */
const stored = () => { const row = controlDb()!.prepare("SELECT record FROM work_rows WHERE id = 'm1'").get() as { record: string }; const w = JSON.parse(row.record); return { status: w.status, peers: w.peers, awaiting: w.awaiting, delegations: (w.delegations ?? []).map((d: { to: string; settled?: { why: string } }) => `${d.to}:${d.settled?.why ?? "open"}`) }; };
const ask = (h: ReturnType<typeof host>, text = "the quotes") => h.bus.send({ fromId: "ada", toId: "bo", text, work: h.focus.get("ada", "main")! });
/** A COMMIT that really fails: a deferred reference that nothing satisfies, inside the same transaction. */
function failingCommit<T>(run: () => T): T {
  controlDb()!.exec("PRAGMA foreign_keys = ON; CREATE TABLE IF NOT EXISTS probe (id TEXT REFERENCES work_rows(id) DEFERRABLE INITIALLY DEFERRED)");
  try { return transaction(() => { controlDb()!.exec("INSERT INTO probe VALUES ('nobody')"); return run(); }); }
  finally { controlDb()!.exec("PRAGMA foreign_keys = OFF"); }
}
function unchanged(h: ReturnType<typeof host>, what: string) {
  assert.deepEqual(h.events.filter(type => type === "message_sent"), [], `${what}: nothing was said to have been sent`);
  assert.equal(h.inbox.pending().filter(row => row.agentId === "bo").length, 0, `${what}: nothing is queued for bo`);
  assert.deepEqual(shape(h.focus), { status: "running", peers: [], awaiting: [], delegations: [] }, `${what}: the request in memory is as it was`);
  assert.deepEqual(stored(), shape(h.focus), `${what}: the store holds what memory holds`);
}
function retried(h: ReturnType<typeof host>, what: string) {
  assert.match(ask(h), /^Recorded/, `${what}: the same ask goes through when tried again`);
  h.focus.settle(h.focus.get("ada", "main")!, "waiting", "waiting for related work", "dependency");
  assert.deepEqual(shape(h.focus), { status: "waiting", peers: ["bo"], awaiting: ["bo"], delegations: ["bo:open"] });
  assert.equal(h.inbox.pending().filter(row => row.agentId === "bo").length, 1);
  assert.deepEqual(stored(), shape(h.focus), `${what}: and the store agrees`);
}

import {WorkControl} from '../src/host/work-control.ts';
import {owed,settleOwed} from '../src/host/control-store.ts';
import {peerWorkConversation} from '../src/agents/work-attention.ts';
function take(h,agent){
 const [m]=h.bus.drain(agent,'main');assert.ok(m,agent+' reads request');h.inbox.start([m.admission]);return m;
}
function answer(h,fromId,toId,m){
 const ack=h.bus.send({fromId,toId,text:'answer '+m.id,work:m.work,answering:[m.id]});
 assert.match(ack,/^Recorded/);
 const result=h.inbox.pending().find(x=>x.agentId===toId&&x.message.fromId===fromId);
 if (!result) console.log("chain record",JSON.stringify(controlDb().prepare("select agent,state,why,message from inbox_rows order by seq").all().map(x=>[x.agent,x.state,x.why,JSON.parse(x.message).fromId,!!JSON.parse(x.message).work?.delegation])),shape(h.focus));
 assert.ok(result);return result;
}
import {createJobWatch} from '../src/host/job-watch-host.ts';
import {JobWatch} from '../src/host/job-watch.ts';
import {sameJobWork} from '../src/agents/job-receipt.ts';
test('same request with two delegations does not pool unrelated job receipts',async()=>{
 const h=host();begun(h);ask(h);const d1=take(h,'bo');ask(h,'second');const d2=take(h,'bo');
 assert.notEqual(d1.work.delegation,d2.work.delegation);
 const calls=[], index=[d1,d2].map(x=>x.work.delegation);
 const w=new JobWatch({mergeMs:2,box:()=>undefined,log:()=>{},wake:async(a,c,t,work,receipts)=>{calls.push([index.indexOf(work.delegation),receipts.map(r=>r.jobId)])}});
 const alive=setTimeout(()=>{},1000);
 try{await Promise.all([d1,d2].map((m,i)=>w.hold({agentId:'bo',conversation:'shared',work:m.work,jobId:'j'+i},'end'+i)))}finally{clearTimeout(alive)}
 console.log('merged',JSON.stringify(calls),'sameJobWork',sameJobWork(d1.work,d2.work));
 assert.deepEqual(calls,[[0,['j0']],[1,['j1']]]);
});
function wakeCase(prepare){
 const h=host();const s=begun(h);ask(h);const bo=take(h,'bo');
 const conversation=peerWorkConversation([bo],'main');h.focus.execution(bo.work,'bo',conversation);
 prepare(h,bo,s);
 const job={jobId:'pending-job',agentId:'bo',conversation,work:bo.work};
 const commits=[],dropped=[],ledger={onSettled:()=>{},open:()=>[{id:'owed',kind:'job-wake',agentId:'bo',data:{jobId:job.jobId}}],commit:rows=>commits.push(...rows),dropped:(id,why)=>dropped.push([id,why])};
 // The fixture runs no turns (it holds every one back): the job watch's own call returns, any other waits as before.
 const real=h.bus.runExclusive.bind(h.bus);let first=true;h.bus.runExclusive=(...args)=>first?(first=false,Promise.resolve()):real(...args);
 const w=createJobWatch({bus:h.bus,registry:{withContext:async(a,c,f)=>f()},pendingWork:ledger} as never,()=>undefined,()=>false,()=>{});
 return {h,bo,job,w,commits,dropped,before:h.inbox.pending().length};
}
test('a job still held when its member reports: that report is progress, the delegation stays, and the job result is delivered under it',async()=>{
 const c=wakeCase((h,bo)=>{h.focus.hold(bo.work,'pending-job');answer(h,'bo','ada',bo);});
 assert.equal(c.h.focus.valid(c.bo.work,'bo'),true);
 c.h.focus.release(c.bo.work,'pending-job');
 try{await c.w.deliver(c.job,[{job:c.job,note:'final job result'}]);}finally{c.w.stop?.();}
 const added=c.h.inbox.pending().slice(c.before);
 assert.equal(added.length,1);assert.equal(added[0].message.work.delegation,c.bo.work.delegation);
 assert.deepEqual(c.commits,[{id:'owed',how:'done'}]);
});
test('the member already gave its answer: the job result is kept to be read under the request, and only then recorded as told',async()=>{
 const c=wakeCase((h,bo)=>{answer(h,'bo','ada',bo);});
 assert.equal(c.h.focus.valid(c.bo.work,'bo'),false);
 try{await c.w.deliver(c.job,[{job:c.job,note:'final job result'}]);}finally{c.w.stop?.();}
 const added=c.h.inbox.pending().slice(c.before);
 assert.equal(added.length,1);assert.ok(!added[0].message.work&&added[0].message.noticeOf==='m1'&&added[0].message.toolScope.length===0);
 assert.deepEqual(c.commits,[{id:'owed',how:'done'}]);
});
test('the request was stopped: nothing is kept for the member, and the ledger does not say it was told',async()=>{
 const c=wakeCase((h,bo,s)=>{transaction(()=>h.bus.closeStopped(h.focus.cancel(s,'user','stopped')));});
 try{await c.w.deliver(c.job,[{job:c.job,note:'final job result'}]);}finally{c.w.stop?.();}
 assert.equal(c.h.inbox.pending().length-c.before,0);
 assert.deepEqual(c.commits,[]);assert.deepEqual(c.dropped,[['owed','cancelled']]);
});
test('one answer should not grant one parent execution authority over two parent delegations',()=>{
 const h=host();begun(h);ask(h);const b1=take(h,'bo');ask(h,'second');const b2=take(h,'bo');
 const asks=[b1,b2].map((b,i)=>{h.bus.send({fromId:'bo',toId:'cy',work:b.work,text:'sub '+i});return take(h,'cy')});
 h.bus.send({fromId:'cy',toId:'bo',work:asks[0].work,text:'combined',answering:asks.map(a=>a.id)});
 const rows=h.inbox.pending().filter(x=>x.agentId==='bo');
 console.log('mixed parents',rows.map(r=>[r.message.settles?.delegations.length,h.focus.valid(r.message.work,'bo')]));
 assert.ok(!rows.some(r=>r.message.settles?.delegations.length>1&&r.message.work&&h.focus.valid(r.message.work,'bo')));
});

// The job watch keeps timers of its own: once every test has reported, the file ends.
test.after(() => { setTimeout(() => process.exit(), 200); });
