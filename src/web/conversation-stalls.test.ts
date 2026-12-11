import { test } from "node:test";
import assert from "node:assert/strict";
import { ConversationStalls, flightSnapshot } from "./conversation-stalls.ts";
import { pageStore } from "./page-store.ts";

test("a conversation no turn could start in is kept until one does, and the page's store reads the same events the same way", () => {
  const stalls = new ConversationStalls(), store = pageStore.storeNew();
  const events = [
    { type: "turn_failed", agentId: "ada", conversation: "main", scope: "conversation", messageIds: ["m1"], error: "no key", waiting: 1 },
    { type: "turn_failed", agentId: "ada", conversation: "feishu-oc_room", scope: "conversation", messageIds: ["m2", "m3"], error: "ledger", waiting: 0 },
    { type: "turn_failed", agentId: "ada", scope: "agent", error: "no desktop", waiting: 0 },
    { type: "turn_failed", agentId: "bob", conversation: "main", turnId: "t0", error: "the model gave up", waiting: 0 },
    { type: "turn_started", agentId: "ada", conversation: "main", turnId: "t1", executionId: "x1", inboundCount: 1 },
  ];
  events.forEach((event, index) => { stalls.event(event); pageStore.storeApply(store, event, `e1:${index + 1}`); });
  assert.deepEqual(stalls.list(), [{ agentId: "ada", conversation: "feishu-oc_room", messageIds: ["m2", "m3"], error: "ledger" }], "only the failure of no turn, with the messages it was about, and only until a turn starts there");
  assert.deepEqual(Object.values(store.flight.stalled).map(({ agentId, conversation, messageIds, error }) => ({ agentId, conversation, messageIds, error })), stalls.list());
});

test("a reader is told only of the agents they may read, with the position it is true at", () => {
  const stalls = new ConversationStalls();
  stalls.event({ type: "turn_failed", agentId: "bob", conversation: "main", scope: "conversation", error: "no key" });
  const turns = [{ turnId: "t1", agentId: "ada", conversation: "main", executionId: "x1", controller: {}, principalId: "p1" }, { turnId: "t2", agentId: "bob", conversation: "main", executionId: "x2" }];
  assert.deepEqual(flightSnapshot("e1:7", turns, stalls, id => id === "ada"),
    { cursor: "e1:7", turns: [{ turnId: "t1", agentId: "ada", conversation: "main", executionId: "x1" }], stalled: [] }, "and nothing of a turn but what names it");
});
