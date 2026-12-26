/**
 * A result that was kept stays its request's, in whatever order things then happen (docs/134, INV-3529, INV-3602).
 *
 * The arrival was decided rightly and the queue then undid it: a result kept for a request was dropped at the next cleanup
 * once the focus had moved, because the cleanup asked whether the owner might act, not whether the request still stood.
 * These walk the orders — arrive, then switch, take up again, stop, restart — on the real bus, focus and inbox, with no
 * model, for a colleague's answer. A command's end is walked in job-end-return.test.ts; a fork's report is not kept in the
 * queue at all (INV-3603) and its orders are walked on its record, in host/fork-report.test.ts.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { AgentBus } from "./bus.ts";
import { Inbox } from "./inbox.ts";
import { WorkAttention } from "./work-attention.ts";
import type { InboundMessage } from "./admitted-message.ts";
import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";

useTempDirCleanup();

const person = (id: string, over: Partial<InboundMessage> = {}): InboundMessage =>
  ({ id, admissionKind: "person" as const, fromId: "user", fromName: "Mia", principalId: "p", text: "Compile the numbers", priority: false, receivedAt: new Date().toISOString(), ...over });
function world(at = (() => { const dir = tempDir("agentbox-kept-result-"); return { work: join(dir, "work.json"), inbox: join(dir, "inbox.jsonl") }; })()) {
  const focus = new WorkAttention(at.work), inbox = new Inbox<InboundMessage>(at.inbox);
  const registry = { tryGet: (id: string) => ({ id, profile: { name: id } }), has: () => false };
  const bus = new AgentBus(registry as never, async () => undefined as never, () => {}, inbox, false, undefined, focus);
  bus.holdUntil = new Promise<void>(() => {});
  return { at, focus, inbox, bus };
}
let serial = 0;
const away = (focus: WorkAttention) => focus.begin("ada", "main", [person(`n${++serial}`, { workRelation: "new", steerable: false })])!;
const queued = (bus: AgentBus) => ((bus as unknown as { pending: Map<string, InboundMessage[]> }).pending.get("ada") ?? []);
test("a colleague's answer kept while the request had the focus survives the focus moving before it is read", () => {
  const w = world(), first = w.focus.begin("ada", "main", [person("m1")])!;
  assert.match(w.bus.send({ fromId: "ada", toId: "bo", text: "the quotes", work: first }), /^Recorded/);
  const asked = w.inbox.pending().map(row => row.message)[0]!;
  w.focus.settle(first, "waiting", "waiting for related work", "dependency");
  assert.match(w.bus.send({ fromId: "bo", toId: "ada", text: "BO_RESULT", work: first, answering: [asked.id], relayed: true }), /^Recorded/);
  const before = queued(w.bus).filter(message => message.settles).map(message => message.settles);
  assert.equal(before.length, 1, "the answer is queued under the request, which has the focus");
  assert.deepEqual([before[0]!.delegations, w.focus.byId(first.id)!.delegations?.map(d => [d.id, d.settled?.why])], [[asked.id], [[asked.id, "returned"]]], "a final answer: it ends the delegation it answers");
  away(w.focus); w.bus.discardRevoked();
  const kept = queued(w.bus).filter(message => message.settles);
  assert.deepEqual(kept.map(message => [message.settles, message.noticeOf, message.work, message.toolScope, message.fromId, message.text.includes("BO_RESULT"), /^From bo, for a request of yours that was set aside/.test(message.text)]),
    [[before[0], first.id, undefined, [], "system", true, true]], "kept as a notice of the request: what it ends, whose word it is, and nothing to act with");
  assert.deepEqual(new Inbox<InboundMessage>(w.at.inbox).pending().map(row => row.message).filter(message => message.settles).map(message => message.noticeOf), [first.id], "on disk too, for a restart to find");
  w.focus.cancel({ ...first, generation: w.focus.byId(first.id)!.generation }, "user", "the person stopped it"); w.bus.discardRevoked();
  assert.deepEqual(queued(w.bus).filter(message => message.settles), [], "and gone once the request is stopped");
});
