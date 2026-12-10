import { test } from "node:test";
import assert from "node:assert/strict";
import { PersonWaits } from "../host/person-waits.ts";
import { type Handover, handBack, handOverFor } from "./handover-requests.ts";

const registry = { tryGet: () => undefined, boxOf: () => { throw new Error("no box"); }, box: { id: "box" } } as never;

function world() {
  const waits = new PersonWaits<Handover>(null);
  const events: { id: string; conversation?: string }[] = [], delivered: { agentId: string; text: string; conversation: string }[] = [];
  const handOver = handOverFor({ waits, registry, broadcast: event => events.push(event) });
  const back = (agentId: string, handoverId: unknown, note?: string) =>
    handBack(waits, { agentId, handoverId, by: "user:chris", note }, (agent, text, conversation) => delivered.push({ agentId: agent, text, conversation }));
  const ask = (conversation: string) => { handOver({ agentId: "ada", agentName: "Ada", instruction: "sign in", reason: "auth", conversation }); return events.at(-1)!.id; };
  return { waits, events, delivered, back, ask };
}

test("INV-2590: a late hand-back for a handover that already ended cannot complete the same agent's new one", () => {
  const w = world();
  const previous = w.ask("old-turn");
  assert.equal(w.back("ada", previous), "returned");
  const current = w.ask("new-turn");

  assert.equal(w.back("ada", previous), "changed");
  assert.deepEqual(w.waits.list().map(handover => handover.id), [current], "the new handover stays pending");
  assert.equal(w.delivered.length, 1, "the stale response does not wake the agent again");
  assert.equal(w.back("ada", current), "returned");
  assert.deepEqual(w.delivered.map(told => told.conversation), ["old-turn", "new-turn"], "each is delivered once, where it was asked");
  assert.equal(w.back("ada", current), "missing", "a duplicate is inert");
  assert.equal(w.delivered.length, 2);
});

test("two handovers by one agent are two waits: neither replaces the other, and each is handed back by its own id (INV-2849)", () => {
  const w = world();
  const first = w.ask("topic-a"), second = w.ask("topic-b");
  assert.notEqual(first, second);
  assert.deepEqual(w.events.map(event => [event.id, event.conversation]), [[first, "topic-a"], [second, "topic-b"]], "the page is told which conversation each was asked in");
  assert.deepEqual(w.waits.list().map(handover => handover.id), [first, second]);
  assert.equal(w.back("ada", undefined), "changed", "with two waiting, a hand-back that names neither hands back neither");
  assert.equal(w.back("ada", first, "done, it asked for a code"), "returned");
  assert.deepEqual(w.waits.list().map(handover => handover.id), [second], "the other one still waits");
  assert.match(w.delivered[0]!.text, /handed the desktop back to you.*They said: done, it asked for a code/);
  assert.equal(w.delivered[0]!.conversation, "topic-a");
  assert.equal(w.back("vic", second), "missing", "another agent's id hands back nothing");
});
