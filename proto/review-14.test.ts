// PROTOTYPE (INV-3508). The eight checks of the independent review of 83b7095b, as the reviewer wrote them.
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
test('control: owner reads a normal return',()=>{
 const h=host();begun(h);ask(h);const bo=take(h,'bo');const r=answer(h,'bo','ada',bo);
 assert.ok(h.bus.drain('ada','main').some(x=>x.id===r.message.id));
});
test('Bo is still waiting for Cy: when Cy answers, Bo can read it',()=>{
 const h=host();begun(h);ask(h);const bo=take(h,'bo');
 assert.match(h.bus.send({fromId:'bo',toId:'cy',work:bo.work,text:'check price'}),/^Recorded/);
 const cy=take(h,'cy'),r=answer(h,'cy','bo',cy);
 const got=h.bus.drain('bo','main');
 console.log('chain', {boStillActive:h.focus.valid(bo.work,'bo'),resultHasDelegation:!!r.message.work?.delegation,remaining:h.focus.byId('m1').awaiting,received:got.length,pending:h.inbox.isPending(r.seq)});
 assert.ok(got.some(x=>x.id===r.message.id));
});
test('a result saved before completion remains readable as information after completion',()=>{
 const h=host(),s=begun(h);ask(h);const bo=take(h,'bo'),r=answer(h,'bo','ada',bo);
 h.focus.settle(s,'answered');assert.ok(h.inbox.isPending(r.seq));
 const read=h.bus.drain('ada','main');
 console.log('after completion',read.length,h.inbox.isPending(r.seq));
 assert.ok(read.some(m=>m.id===r.message.id && (!m.work||m.informational)));
});
test('the missing delegation of an old system continuation cannot borrow another open delegation',()=>{
 const h=host(),s=begun(h);ask(h);const bo=take(h,'bo');
 const conv=peerWorkConversation([bo],'main');h.focus.execution(bo.work,'bo',conv);
 answer(h,'bo','ada',bo);assert.equal(h.focus.valid(bo.work,'bo'),false);
 assert.match(ask(h,'new ask'),/^Recorded/);const next=h.inbox.pending().find(x=>x.agentId==='bo');
 const g=host(h.dir);
 g.bus.deliverSystem('bo','continuation of first job',conv,s.id);
 const m=g.inbox.pending().find(x=>x.agentId==='bo'&&x.message.fromId==='system')?.message;
 console.log('borrowed',m?.work?.delegation===next.message.id,!!m?.work&&g.focus.valid(m.work,'bo'));
 assert.ok(!m?.work||!g.focus.valid(m.work,'bo'));
});
test('revising a pending message to remove old optional fields removes them on retry',()=>{
 const h=host(); const set=h.bus.pending.set.bind(h.bus.pending);let first=true;
 h.bus.pending.set=(k,v)=>{if(first){first=false;throw Error('injected')}return set(k,v)};
 h.bus.admit('ada',{...person('x'),wordOf:'old'});
 const [row]=h.inbox.pending();assert.equal(row.message.wordOf,'old');
 const {wordOf,...updated}=row.message;h.inbox.revise(row.seq,'ada',updated,row.at);settleOwed();
 assert.equal(h.inbox.pending()[0].message.wordOf,undefined);assert.equal(h.bus.pending.get('ada')[0].wordOf,undefined);
});
test('replayed no-op settlements of ended work should not pin every ended request',()=>{
 const h=host(),stamps=[];
 for(let i=0;i<128;i++){
  const conv='c'+i,s=h.focus.begin('ada',conv,[{...person('p'+i),conversation:conv}]);
  stamps.push(s);h.focus.settle(s,'answered')
 }
 const g=host(h.dir);
 for(const stamp of stamps)g.focus.settle(stamp,'answered');
 console.log('after no-op settlements',g.focus.resident());
 assert.ok(g.focus.resident().requests<=64);
});
test('queue re-read count with 100 admissions',()=>{
 const h=host();let calls=0;const read=h.inbox.waiting.bind(h.inbox);
 h.inbox.waiting=(seq)=>{calls++;return read(seq)};
 for(let i=0;i<100;i++)h.bus.admit('ada',person('q'+i));
 console.log('waiting reads',calls);
 assert.equal(h.inbox.pending().length,100);
});
test('failFork after cold recovery cannot attach a D1 partial result to D2',async()=>{
 const {failFork}=await import('../src/host/fork-recovery.ts');
 const h=host(),s=begun(h);ask(h);const bo=take(h,'bo');
 const parent=peerWorkConversation([bo],'main');h.focus.execution(bo.work,'bo',parent);
 const fork={id:'fork-d1',agentId:'bo',child:'child',parent,brief:'first ask',workId:s.id};
 answer(h,'bo','ada',bo);assert.match(ask(h,'second ask'),/^Recorded/);
 const next=h.inbox.pending().find(x=>x.agentId==='bo');
 const g=host(h.dir);
 const told=failFork({bus:g.bus,registry:{...registry,readTranscript:()=>[]}} as never,fork as never,'test');
 const m=g.inbox.pending().find(x=>x.message.forkReceipt===fork.id)?.message;
 console.log('failFork', {told,borrowed:m?.work?.delegation===next.message.id,valid:!!m?.work&&g.focus.valid(m.work,'bo')});
 assert.ok(!m?.work||!g.focus.valid(m.work,'bo'));
});
