// PROTOTYPE (INV-3508). The eleven cases of the independent review of 8fcd874f, as the reviewer wrote them.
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

import { ControlStore } from './b2-store.ts';
test("a restart cannot turn set-aside work into a new delegation authority",()=>{
 const h=host(),s=begun(h);
 h.focus.settle(s,'waiting','set aside','focus');
 const m=h.focus.begin('ada','main',[{...person('m2'),workRelation:'new',steerable:false}]);
 h.focus.settle(m,'answered');
 assert.equal(h.focus.valid(s,'ada'),false);
 const g=h.build();
 const allowed=g.focus.valid(s,'ada');
 const sent=g.bus.send({fromId:'ada',toId:'bo',text:'quotes',work:s});
 assert.deepEqual([allowed,sent.startsWith('Recorded'),g.inbox.pending().length],[false,false,0]);
});
test("a successful explicit resume after cold load must actually be executable",()=>{
 const h=host(),s=begun(h);h.focus.settle(s,'answered');
 const g=h.build(),r=g.focus.existing('ada','main','m1');
 assert.deepEqual([stored().status,g.focus.get('ada','main')?.id,g.focus.valid(r,'ada')],['running','m1',true]);
});
test("new work after cold load advances the conversation generation",()=>{
 const h=host(),s=begun(h);h.focus.settle(s,'answered');
 const g=h.build(),previous=g.focus.generation('ada','main');
 assert.ok(g.focus.begin('ada','main',[person('m2')]).generation>previous);
});
for(const n of [1,2,3])test('a caught inner failure cannot leave a partial ask '+n,()=>{
 const h=host();begun(h);let caught=false;
 try{transaction(()=>{failAfterWrites(stats.appends()+n);try{ask(h)}catch{caught=true}finally{failAfterWrites(0)}})}catch{}
 assert.ok(caught);unchanged(h,'after outer transaction');
});
test('repeat suppression works inside one transaction too',()=>{
 const h=host();begun(h);transaction(()=>{ask(h);ask(h)});
 assert.equal(h.inbox.pending().length,1);
});
test('independent admission listeners still run if the first throws',()=>{
 const h=host();let notified=0;
 h.bus.admit('ada',person('m2'),()=>notified++,()=>{throw Error('listener')});
 assert.equal(notified,1);
});
test('closed conversations are not all resident',()=>{
 const h=host();for(let i=0;i<200;i++){
 const s=h.focus.begin('ada','c'+i,[person('m'+i)]);h.focus.settle(s,'answered')}
 assert.ok(h.focus.all().length<200);
});
test('stop after result before read keeps the fact of settlement',()=>{
 const t=new ControlStore(':memory:');t.person('ada','main','m','p','msg');t.ask('m','ada','bo','a','msg');t.answer('a','bo','r','msg');t.stop('m');
 assert.deepEqual(t.violations(),[]);
});
test('late content after archive is reclaimable',()=>{
 const t=new ControlStore(':memory:');t.person('ada','main','m','p','msg');t.ask('m','ada','bo','a','msg');t.stop('m');
 assert.equal(t.archive(Date.now()+1,10),1);t.answer('a','bo','r','msg');t.archive(Date.now()+1,10);
 assert.equal(t.db.prepare('select count(*) as n from inbox').get().n,0);
});
