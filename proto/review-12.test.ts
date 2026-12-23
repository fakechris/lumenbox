// PROTOTYPE (INV-3508). The six cases of the independent review of 5a8808d7, as the reviewer wrote them.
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
test('cold recovery finds unconfirmed cancellation without cache warmup',async()=>{
 const h=host(),s=begun(h);
 h.focus.cancel(s,'user','stop',[{kind:'message',id:'x',state:'unconfirmed'}]);
 const g=host(h.dir);let calls=0;
 const ctrl=new WorkControl({host:{bus:g.bus},native:{cancel:()=>calls++},questions:{cancelWork:()=>{}}} as never);
 await ctrl.recover();const first=calls;
 console.log('cold',first,g.focus.cancelled(s.id)?.resources);
 await ctrl.recover();console.log('after lookup',calls,g.focus.cancelled(s.id)?.resources);
 assert.equal(first,1);assert.equal(calls,1)
});
function failSet(h){
 const real=h.bus.pending.set.bind(h.bus.pending);let fail=true;
 h.bus.pending.set=(k,v)=>{if(fail){fail=false;throw Error('injected')}return real(k,v)}
}
test('retry with an existing queue publishes only once',()=>{
 const h=host();h.bus.admit('ada',person('m1'));failSet(h);h.bus.admit('ada',person('m2'));
 assert.equal(owed.length,1);settleOwed();assert.equal(h.inbox.pending().length,2);
 assert.deepEqual(h.bus.pending.get('ada').map(x=>x.id),['m1','m2'])
});
test('retry must not republish a dropped admission',()=>{
 const h=host();failSet(h);h.bus.admit('ada',person('m1'));
 const row=h.inbox.pending()[0];assert.ok(h.inbox.drop(row.seq,'superseded'));settleOwed();
 assert.equal(h.inbox.pending().length,0);assert.equal(h.bus.pending.get('ada')?.length??0,0)
});
test('migration preserves stopped input lookup',()=>{
 const h=host(),s=begun(h);h.focus.cancel(s,'user','stop',[]);
 assert.ok(h.focus.cancelledMessage(person('m1')));
 controlDb().exec('DROP TABLE stop_inputs; DROP TABLE conversation_rows');
 const f=host(h.dir).focus;assert.ok(f.cancelled('m1'));assert.equal(f.cancelledMessage(person('m1')),true)
});
test('reading ended conversations does not retain the entire sample',()=>{
 const h=host();for(let i=0;i<300;i++){const s=h.focus.begin('ada','c'+i,[person('m'+i)]);h.focus.settle(s,'answered')}
 const f=host(h.dir).focus;console.log('before reads',f.resident());
 for(let i=0;i<300;i++)f.get('ada','c'+i);
 console.log('after reads',f.resident());assert.ok(f.resident().requests<300)
});
test('proposed contract: explicit reopen after answer does not reactivate prior owner stamp',()=>{
 const h=host(),s=begun(h);h.focus.settle(s,'answered');const g=host(h.dir);
 assert.equal(g.focus.valid(s,'ada'),false);
 const resumed=g.focus.existing('ada','main',s.id);
 console.log('generation',s.generation,resumed.generation);assert.ok(g.focus.valid(resumed,'ada'));assert.equal(g.focus.valid(s,'ada'),false)
});
