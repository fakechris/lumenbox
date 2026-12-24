// PROTOTYPE (INV-3508). The four orders of the independent review of 4fe73fd6, as the reviewer wrote them.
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
for (const mode of ['not-ready','queued-unread','consumed','restart']) test('job outcome '+mode,async()=>{
 let h=host();begun(h);ask(h);const bo=take(h,'bo');
 h.focus.hold(bo.work,'j');
 const msg=text=>h.bus.send({fromId:'bo',toId:'ada',text,work:bo.work,answering:[bo.id]});
 msg('progress one');assert.ok(h.focus.valid(bo.work,'bo'));
 let wakes=0;
 if(mode==='restart')h=host(h.dir);
 else {
 const w=new JobWatch({mergeMs:1,box:()=>undefined,log:console.log,ready:async()=>mode!=='not-ready',released:j=>h.focus.release(j.work,j.jobId),wake:async(a,c,t,work)=>{
 ++wakes;
 h.bus.sendFromUser(a,t,{conversation:c,work,execution:{kind:'derived',source:'job',id:work.id},steerable:false,lane:'background',synthetic:true,origin:'host:jobs',jobBatch:{work,receipts:[{jobId:'j',note:'receipt'}]}});return 'told';
 }});
 const alive=setTimeout(()=>{},2000);
 try{await w.hold({jobId:'j',agentId:'bo',conversation:'main',work:bo.work},'receipt')}finally{clearTimeout(alive)}
 assert.equal(wakes,mode==='not-ready'?0:1);
 if(wakes)assert.ok(h.inbox.pending().some(x=>x.agentId==='bo'));
 if(mode==='consumed'){const result=take(h,'bo');assert.equal(result.work.delegation,bo.work.delegation)}
 }
 assert.ok(h.focus.valid(bo.work,'bo'));
 console.log(mode,msg('progress two'),stored(),h.inbox.pending().map(x=>x.agentId));
 assert.equal(h.focus.valid(bo.work,'bo'),mode!=='consumed');
});
