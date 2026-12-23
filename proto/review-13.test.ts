// PROTOTYPE (INV-3508). The six cases of the independent review of f31332b0, as the reviewer wrote them.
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
import {WorkRecords} from '../src/agents/work-records.ts';
function failSet(h){
 const real=h.bus.pending.set.bind(h.bus.pending);let fail=true;
 h.bus.pending.set=(k,v)=>{if(fail){fail=false;throw Error('injected')}return real(k,v)}
}
test('answer retires pending delegation in durable inbox',()=>{
 const h=host(),s=begun(h);ask(h);
 const old=h.inbox.pending()[0];assert.ok(old);
 h.focus.settle(s,'answered');
 const g=host(h.dir);assert.equal(g.focus.byId(s.id).delegations[0].settled.why,'request-ended');
 assert.equal(g.inbox.isPending(old.seq),false)
});
test('a later delegation to Bo does not revalidate the stamp from the completed request',()=>{
 const h=host(),s=begun(h);ask(h);
 const old=h.inbox.pending()[0];h.inbox.start([old.seq]);
 h.focus.settle(s,'answered');
 const g=host(h.dir);const resumed=g.focus.existing('ada','main',s.id);
 assert.ok(resumed.generation>s.generation);assert.equal(g.focus.valid(old.message.work,'bo'),false);
 assert.match(ask(g,'next work'),/^Recorded/);
 assert.equal(g.focus.asked(old.message.work,old.message.id,'bo'),false);
 assert.equal(g.focus.valid(old.message.work,'bo'),false);
});
test('after returning the only result a member cannot delegate again on that authority',()=>{
 const h=host();begun(h);ask(h);
 const old=h.inbox.pending()[0];h.inbox.start([old.seq]);
 h.bus.send({ fromId:'bo',toId:'ada',text:'done',work:old.message.work,answering:[old.message.id] });
 assert.equal(h.focus.byId('m1').awaiting.length,0);
 const reply=h.bus.send({fromId:'bo',toId:'cy',text:'another ask',work:old.message.work});
 console.log('onward',reply);
 assert.equal(h.inbox.pending().filter(r=>r.agentId==='cy').length,0);
});
test('retry after another admission preserves durable order',()=>{
 const h=host();failSet(h);h.bus.admit('ada',person('m1'));h.bus.admit('ada',person('m2'));settleOwed();
 assert.deepEqual(h.bus.pending.get('ada').map(m=>m.id),h.inbox.pending().map(x=>x.message.id));
});
test('retry after revision publishes the actual persisted body',()=>{
 const h=host();failSet(h);h.bus.admit('ada',person('m1'));const row=h.inbox.pending()[0];
 h.inbox.revise(row.seq,'ada',{...row.message,text:'new'},row.at);settleOwed();
 assert.equal(h.bus.pending.get('ada')[0].text,h.inbox.pending()[0].message.text);
});
test('WorkRecords writable reference survives 65 intervening reads or explicitly refuses write',()=>{
 const rows=new WorkRecords(id=>({id,status:'answered'}));const target=rows.get('first');
 for(let n=0;n<65;n++)rows.get('other'+n);
 target.status='running';
 assert.deepEqual(rows.changed().map(r=>r.id),['first']);
});
