/**
 * Delegations, from their state model (INV-3482).
 *
 * A delegation is open from the message that asks until one of three things: its result has been kept, its member's turn
 * failed or was cut short, or its request ended. Nothing else ends it and nothing ends it twice. The tests below walk that
 * model — what may happen to a request (focus moves away, it is taken up again, the process restarts) against what may
 * happen to each delegation (returned, failed, receipt replayed) — and check three invariants at every step:
 *
 *   1. moving the focus, or taking the request up again, settles nothing;
 *   2. a receipt settles the delegations it names and no other;
 *   3. a receipt for a delegation already settled changes nothing, whatever was asked since.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { WorkAttention, type WorkStamp } from "./work-attention.ts";
import { AgentBus } from "./bus.ts";
import { Inbox } from "./inbox.ts";
import { adopt, awaitingOf } from "./delegations.ts";
import type { InboundMessage } from "./admitted-message.ts";
import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";

useTempDirCleanup();

const person = (id: string, over: Partial<InboundMessage> = {}): InboundMessage =>
  ({ id, admissionKind: "person" as const, fromId: "user", fromName: "Mia", principalId: "p", text: "Collect the quotes", priority: false, receivedAt: new Date().toISOString(), ...over });
const another = (id: string) => person(id, { workRelation: "new", steerable: false });
const state = (focus: WorkAttention, id: string) => Object.fromEntries((focus.byId(id)?.delegations ?? []).map(item => [item.id, item.settled?.why ?? "open"]));
const derived = (focus: WorkAttention) => { for (const work of focus.all()) assert.deepEqual(work.awaiting, awaitingOf(work), "the list is what the records say, always"); };

/** Ada's request asks Bo twice (d1, d2); its turn ends waiting. Bo keeps the stamp of each ask (`bo1`, `bo2`), whatever becomes of the request: each names its delegation. */
function asked(path?: string) {
  const focus = new WorkAttention(path);
  const first = focus.begin("ada", "main", [person("m1")])!;
  const bo1 = focus.link(first, "ada", "bo", true, "d1")!, bo2 = focus.link(first, "ada", "bo", true, "d2")!;
  focus.settle(first, "waiting", "waiting for related work", "dependency");
  return { focus, first, bo1, bo2 };
}
let serial = 0;
/** The focus moves to another request, if the first has it. */
const away = (focus: WorkAttention, first: WorkStamp) => { if (focus.get("ada", "main")?.id === first.id) focus.begin("ada", "main", [another("n" + ++serial)]); };
/** The other request ends and the first is taken up again, at a new generation, if it was set aside. */
const back = (focus: WorkAttention, first: WorkStamp) => {
  const current = focus.get("ada", "main")!;
  if (current.id === first.id) return;
  focus.settle(current, "answered", "done");
  assert.ok(focus.resumePlan(focus.byId(first.id)!));
};
/** Bo's result for one delegation is kept, then settled: what the bus does. Whether there was anything to return. */
const returns = (focus: WorkAttention, first: WorkStamp, id: string, why: "returned" | "failed" = "returned"): boolean => {
  const found = focus.returning(first, "bo", "ada", [id]);
  if (found) focus.settled({ ...found.settles, why }, "kept:" + id);
  return (found?.settles.delegations.length ?? 0) > 0;
};

function permutations<T>(items: T[]): T[][] {
  return items.length <= 1 ? [items] : items.flatMap((item, index) => permutations([...items.slice(0, index), ...items.slice(index + 1)]).map(rest => [item, ...rest]));
}

test("every order of: focus away, taken up again, d1 returned, d2 failed, d1's receipt replayed", () => {
  const events = ["away", "back", "d1", "d2", "replay"] as const;
  for (const order of permutations([...events])) {
    const { focus, first, bo1, bo2 } = asked(), said = order.join(" → ");
    let d1 = "open", d2 = "open";
    for (const event of order) {
      if (event === "away") away(focus, first);
      if (event === "back") back(focus, first);
      if (event === "d1") { assert.equal(returns(focus, first, "d1"), d1 === "open", said + ": an open delegation is returned wherever the focus is and whatever the generation, and only an open one"); if (d1 === "open") d1 = "returned"; }
      if (event === "d2") { assert.equal(returns(focus, first, "d2", "failed"), true, said); d2 = "failed"; }
      if (event === "replay") focus.settled({ request: first.id, delegations: ["d1"], why: "failed" }, "replayed");
      if (event === "replay" && d1 === "open") d1 = "failed"; // a receipt met for the first time is a receipt
      assert.deepEqual(state(focus, first.id), { d1, d2 }, said + ", after " + event);
      assert.deepEqual([focus.valid(bo1, "bo"), focus.valid(bo2, "bo"), focus.valid(first, "bo")], [d1 === "open", d2 === "open", false], said + ": Bo stands on each ask while that one is open, never on the other, and never on having taken part");
      derived(focus);
    }
    assert.deepEqual([focus.byId(first.id)?.awaiting, focus.byId(first.id)?.status], [[], "waiting"], said + ": nothing owed at the end, and the request is still the owner's to finish");
    assert.equal(returns(focus, first, "d1") || returns(focus, first, "d2"), false, said + ": and nothing is returned twice");
  }
});

test("two results come back in the other order: each settles its own delegation, and the member is awaited until both have", () => {
  const { focus, first } = asked();
  assert.equal(returns(focus, first, "d2"), true);
  assert.deepEqual([state(focus, first.id), focus.byId(first.id)?.awaiting], [{ d1: "open", d2: "returned" }, ["bo"]]);
  assert.equal(returns(focus, first, "d2"), false, "the same result again is no result");
  assert.equal(returns(focus, first, "d1"), true);
  assert.deepEqual([state(focus, first.id), focus.byId(first.id)?.awaiting, focus.byId(first.id)?.delegations?.map(item => item.settled?.ref)], [{ d1: "returned", d2: "returned" }, [], ["kept:d1", "kept:d2"]]);
});

test("which delegation an answer settles is said by name, never guessed", () => {
  const { focus, first } = asked();
  assert.deepEqual(focus.returning(first, "bo", "ada")?.settles.delegations, [], "none is named: what Bo says is the request's to keep and read, and settles neither");
  assert.deepEqual(focus.returning(first, "bo", "ada", ["something else"])?.settles.delegations, [], "a name that is no delegation of this request is no name");
  assert.equal(focus.returning(first, "dee", "ada"), undefined, "and somebody the request never brought in returns nothing to it at all");
  assert.deepEqual(focus.returning(first, "bo", "ada", ["d2"])?.settles.delegations, ["d2"]);
  assert.deepEqual(focus.returning(first, "bo", "ada", ["d1", "d2"])?.settles.delegations, ["d1", "d2"], "one turn that read both answers both");
  returns(focus, first, "d1");
  assert.deepEqual(focus.returning(first, "bo", "ada")?.settles.delegations, [], "one left open is not thereby the one an unnamed answer is for");
  assert.deepEqual(focus.returning(first, "bo", "ada", ["d1"])?.settles.delegations, [], "and a name already settled is not a way to the other one");
});

test("taken up again before the colleague finishes: the generation changes, the delegation stands, and gives nothing new", () => {
  const { focus, first, bo1 } = asked();
  away(focus, first); back(focus, first);
  const now = focus.get("ada", "main")!;
  assert.ok(now.id === first.id && now.generation > first.generation);
  assert.deepEqual([focus.valid(bo1, "bo"), focus.member(first, "ada"), focus.valid(first, "ada")], [true, true, false], "Bo goes on under the stamp it was asked with; the owner acts at the generation the request is at now");
  assert.deepEqual([focus.link(bo1, "bo", "dee"), focus.byId(first.id)?.peers], [undefined, ["bo"]], "an open delegation from before the request was taken up again brings nobody in");
  focus.hold(first, "job"); assert.deepEqual(focus.byId(first.id)?.holds ?? [], [], "and starts nothing");
  const found = focus.returning(first, "bo", "ada", ["d1"])!;
  assert.deepEqual([found.aside, found.work.generation], [false, now.generation], "its result reaches the request as it is now, as an ordinary result of the work in hand");
  returns(focus, first, "d1"); returns(focus, first, "d2");
  assert.equal(focus.valid(bo1, "bo"), false, "with nothing left to finish, the old stamp is only an old stamp");
  assert.deepEqual([focus.valid(now, "bo"), focus.valid({ ...now, delegation: "d1" }, "bo"), focus.member(now, "bo")], [false, false, true], "and having taken part gives Bo nothing at the request's new generation: it is on the record, not at the controls");
});

test("a delegation asked again after the first was settled is not paid by the first one's receipt, before or after a restart", () => {
  const dir = tempDir("agentbox-delegations-"), path = join(dir, "work.json");
  const { focus, first } = asked(path);
  returns(focus, first, "d1"); returns(focus, first, "d2");
  away(focus, first); back(focus, first);
  focus.link(focus.get("ada", "main")!, "ada", "bo", true, "d3");
  for (const attention of [focus, new WorkAttention(path)]) {
    attention.settled({ request: first.id, delegations: ["d1", "d2"], why: "returned" }, "replayed");
    assert.deepEqual([state(attention, first.id), attention.byId(first.id)?.awaiting], [{ d1: "returned", d2: "returned", d3: "open" }, ["bo"]]);
    assert.equal(attention.byId(first.id)?.delegations?.[0]?.settled?.ref, "kept:d1", "settled as it was settled");
  }
});

test("the request ends: what it still had out is closed with it, and a result that comes after settles nothing", () => {
  for (const end of ["answered", "cancelled"] as const) {
    const { focus, first } = asked();
    returns(focus, first, "d1");
    if (end === "answered") focus.settle(first, "answered"); else focus.cancel(first, "p", "not needed");
    assert.deepEqual(state(focus, first.id), { d1: "returned", d2: end === "answered" ? "request-ended" : "request-cancelled" });
    assert.deepEqual([returns(focus, first, "d2"), focus.valid(first, "bo"), focus.byId(first.id)?.awaiting], [false, false, []]);
    derived(focus);
  }
});

test("upgrade: a record that carries only names — each is recorded as a delegation whose end was not seen, and nothing waits for it any more", () => {
  const path = join(tempDir("agentbox-delegations-"), "work.json");
  const old = { id: "m1", owner: "ada", conversation: "main", generation: 1, epoch: 0, isolated: true, status: "waiting", wait: "dependency", messages: ["m1"], peers: ["bo", "cy"], awaiting: ["bo", "cy"] };
  const quiet = { ...old, id: "m0", generation: 0, status: "answered", wait: undefined, awaiting: [] };
  writeFileSync(path, JSON.stringify({ schema: 1, records: [quiet, old], cancellations: [] }));
  const focus = new WorkAttention(path), first = focus.byId("m1")!;
  assert.deepEqual([first.awaiting, first.delegations?.map(item => [item.from, item.to, item.settled?.why]), first.status, first.wait], [[], [["ada", "bo", "interrupted"], ["ada", "cy", "interrupted"]], "waiting", "dependency"],
    "kept as what happened, never as returned; the request waits on nothing, so the rule for that hands it back to its owner");
  assert.deepEqual(Object.keys(focus.byId("m0")!).filter(key => key === "delegations" || key === "holds"), [], "a record that owed nothing is left as it was written");
  assert.deepEqual(focus.returning(first, "bo", "ada", ["anything"])?.settles.delegations, [], "what Bo says later is kept and read, and answers nothing");
  // Asked again after the upgrade: a record of its own, answered by its own name.
  focus.link(first, "ada", "bo", true, "q1");
  focus.settled(focus.returning(first, "bo", "ada", ["q1"])!.settles, "kept");
  const reread = new WorkAttention(path).byId("m1")!;
  assert.deepEqual(reread.delegations?.map(item => [item.id, item.settled?.why]), [["m1:bo", "interrupted"], ["m1:cy", "interrupted"], ["q1", "returned"]], "the history stays beside it, once: reading the record again converts nothing");
});

test("the list cannot be written past the records: a record handed over with another list is read by its delegations", () => {
  const { focus, first } = asked();
  focus.project({ ...focus.byId(first.id)!, awaiting: [] }, true, false);
  assert.deepEqual(focus.byId(first.id)?.awaiting, ["bo"]);
  assert.deepEqual(adopt({ id: "x", owner: "ada", awaiting: ["cy"], delegations: [] }).awaiting, [], "and one that says it asked nobody awaits nobody");
  assert.throws(() => focus.project({ ...focus.byId(first.id)!, delegations: [{ id: "d9", request: "another request", from: "ada", to: "bo" }] }), /invalid/, "a delegation belongs to the request that holds it");
});

// ── on the bus: the message that asks names the delegation; the message that carries its end settles it, after it is kept ────
function busOver(focus: WorkAttention, inboxPath: string) {
  const registry = { tryGet: (id: string) => ({ id, profile: { name: id } }), has: () => false };
  const inbox = new Inbox<InboundMessage>(inboxPath);
  const bus = new AgentBus(registry as never, async () => undefined as never, () => {}, inbox, false, undefined, focus);
  bus.holdUntil = new Promise<void>(() => {});
  return { inbox, bus };
}
const paths = () => { const dir = tempDir("agentbox-delegations-"); return { work: join(dir, "work.json"), inbox: join(dir, "inbox.jsonl") }; };

test("on the bus: asked twice, answered by name in the other order, across a focus change, a resume and a restart", () => {
  const at = paths(), focus = new WorkAttention(at.work), { bus, inbox } = busOver(focus, at.inbox);
  const first = focus.begin("ada", "main", [person("m1")])!;
  assert.match(bus.send({ fromId: "ada", toId: "bo", text: "the quotes", work: first }), /^Recorded/);
  assert.match(bus.send({ fromId: "ada", toId: "bo", text: "the prices", work: first }), /^Recorded/);
  const [quotes, prices] = inbox.pending().map(row => row.message);
  assert.deepEqual(focus.byId(first.id)?.delegations?.map(item => [item.id, item.from, item.to, item.settled]), [[quotes!.id, "ada", "bo", undefined], [prices!.id, "ada", "bo", undefined]], "the delegation is named by the message that asks");
  focus.settle(first, "waiting", "waiting for related work", "dependency");
  away(focus, first);
  assert.equal(focus.eligible("bo", "peer", prices!), true, "what was asked before the focus moved is still Bo's to start");
  assert.match(bus.send({ fromId: "bo", toId: "ada", text: "prices are in", work: first, answering: [prices!.id] }), /^Recorded/);
  assert.deepEqual(state(focus, first.id), { [quotes!.id]: "open", [prices!.id]: "returned" });
  back(focus, first);
  assert.equal(focus.eligible("bo", "peer", quotes!), true, "and after the request was taken up again");
  assert.match(bus.send({ fromId: "bo", toId: "ada", text: "quotes are in", work: first, answering: [quotes!.id] }), /^Recorded/, "under the stamp Bo was asked with, a generation ago");
  const results = inbox.pending().map(row => row.message).filter(message => message.settles);
  assert.deepEqual(results.map(message => [message.settles!.delegations, message.noticeOf, message.work?.generation, message.fromId]),
    [[[prices!.id], first.id, undefined, "system"], [[quotes!.id], undefined, focus.get("ada", "main")!.generation, "bo"]], "set aside it was kept as a notice of the request; taken up again it is the result of the work in hand");
  assert.equal(focus.eligible("ada", "main", results[1]!), true, "which the owner reads in the request's own turn");
  assert.match(bus.send({ fromId: "bo", toId: "ada", text: "quotes again", work: first, answering: [quotes!.id] }), /^Recorded/, "a second answer to a settled delegation is kept and read");
  assert.deepEqual(inbox.pending().at(-1)?.message.settles?.delegations, [], "and settles nothing");
  // Asked a third time; then everything in the inbox is met again at a restart.
  assert.match(bus.send({ fromId: "ada", toId: "bo", text: "the totals", work: focus.get("ada", "main")! }), /^Recorded/);
  const restarted = new WorkAttention(at.work), open = restarted.byId(first.id)!.delegations!.filter(item => !item.settled);
  busOver(restarted, at.inbox).bus.recover();
  assert.deepEqual([open.length, restarted.byId(first.id)?.delegations?.filter(item => !item.settled).map(item => item.id), restarted.byId(first.id)?.awaiting], [1, [open[0]!.id], ["bo"]], "the old receipts settle nothing new");
});

test("on the bus: the process ends between keeping a result and settling its delegation, with the focus and without", () => {
  for (const setAside of [false, true]) {
    const at = paths(), focus = new WorkAttention(at.work), { bus, inbox } = busOver(focus, at.inbox);
    const first = focus.begin("ada", "main", [person("m1")])!;
    bus.send({ fromId: "ada", toId: "bo", text: "the quotes", work: first });
    focus.settle(first, "waiting", "waiting for related work", "dependency");
    if (setAside) away(focus, first);
    const settled = focus.settled.bind(focus);
    focus.settled = () => { throw new Error("the process ended here"); };
    assert.throws(() => bus.send({ fromId: "bo", toId: "ada", text: "quotes are in", work: first, answering: focus.byId(first.id)!.delegations!.map(item => item.id) }), /ended here/);
    focus.settled = settled;
    const restarted = new WorkAttention(at.work);
    assert.deepEqual([restarted.byId(first.id)?.awaiting, inbox.pending().filter(row => row.message.settles).length], [["bo"], 1], "kept, and still owed on the record");
    busOver(restarted, at.inbox).bus.recover();
    assert.deepEqual([restarted.byId(first.id)?.awaiting, restarted.byId(first.id)?.delegations?.[0]?.settled?.why], [[], "returned"], "the next start settles it from the result it finds");
  }
});

test("on the bus: a report that names no delegation — from work started under one long settled — is kept, and settles nothing asked since", () => {
  const at = paths(), focus = new WorkAttention(at.work), { bus, inbox } = busOver(focus, at.inbox);
  const first = focus.begin("ada", "main", [person("m1")])!;
  bus.send({ fromId: "ada", toId: "bo", text: "the quotes", work: first });
  const d1 = inbox.pending()[0]!.message.id;
  assert.match(bus.send({ fromId: "bo", toId: "ada", text: "quotes are in", work: first, answering: [d1] }), /^Recorded/);
  bus.send({ fromId: "ada", toId: "bo", text: "the prices", work: first });
  const d2 = inbox.pending().at(-1)!.message.id;
  for (const answering of [undefined, ["some fork's report"], [d1]])
    assert.match(bus.send({ fromId: "bo", toId: "ada", text: "something a fork of mine found" + String(answering), work: first, answering }), /^Recorded/, "kept, to be read and checked");
  const reread = new WorkAttention(at.work);
  busOver(reread, at.inbox).bus.recover();
  assert.deepEqual([state(focus, first.id), state(reread, first.id), reread.byId(first.id)?.awaiting], [{ [d1]: "returned", [d2]: "open" }, { [d1]: "returned", [d2]: "open" }, ["bo"]], "the only open delegation is not thereby the one it answers, now or after a restart");
  assert.match(bus.send({ fromId: "bo", toId: "ada", text: "prices are in", work: first, answering: [d2] }), /^Recorded/);
  assert.deepEqual(state(focus, first.id), { [d1]: "returned", [d2]: "returned" }, "and its own answer still settles it");
});

test("a fresh post-upgrade message cannot become the identity of a previously read legacy delegation", () => {
  const dir = tempDir("agentbox-delegations-"), path = join(dir, "work.json");
  writeFileSync(path, JSON.stringify({ schema: 1, cancellations: [], records: [{ id: "m1", owner: "ada", conversation: "main", generation: 1, epoch: 0, isolated: true, status: "waiting", wait: "dependency", messages: ["m1"], peers: ["bo"], awaiting: ["bo"] }] }));
  const focus = new WorkAttention(path), inbox = new Inbox<InboundMessage>(join(dir, "inbox.jsonl"));
  const registry = { tryGet: (id: string) => ({ id, profile: { name: id } }), has: () => false };
  const bus = new AgentBus(registry as never, async () => undefined as never, () => {}, inbox, false, undefined, focus);
  bus.holdUntil = new Promise<void>(() => {});
  bus.recover();
  const work = focus.byId("m1")!, old = work.delegations![0]!.id;
  assert.match(bus.send({fromId:"ada", toId:"bo", work, text:"New assignment"}), /^Recorded/);
  const id = inbox.pending().at(-1)!.message.id;
  assert.match(bus.send({fromId:"bo", toId:"ada", work, text:"New result", answering:[id], expectResult:false}), /^Recorded/);
  const rows = new WorkAttention(path).byId("m1")!.delegations!;
  assert.equal(rows.find(d => d.id === id)?.settled?.why, "returned");
  assert.ok(rows.some(d => d.id === old && d.settled?.why !== "returned"), "preserve legacy history separately");
});
