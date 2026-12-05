import assert from "node:assert/strict";
import { test } from "node:test";
import { ConversationLive } from "./conversation-live.ts";

test("the snapshot represents transient text, durable overlap, discarded drafts and execution boundaries", () => {
  const state = new ConversationLive();
  const event = (value: Parameters<ConversationLive["event"]>[0]) => state.event({ agentId: "a", conversation: "other", executionId: "one", ...value });
  const read = () => state.snapshot("a", "other", [], true);
  const at = "2026-12-03T10:00:00.000Z";
  event({ type: "turn_started" }); event({ type: "text", delta: "ABC", textEnd: 3, at });
  assert.equal(read()?.text, "ABC");
  assert.equal(read()?.at, at, "the live snapshot retains the host time of the streamed message");
  assert.equal(state.snapshot("a", "other", [{ kind: "text", role: "assistant", text: "A", executionId: "one", textThrough: 1 }], true)?.text, "BC");
  event({ type: "retrying", discardPartial: true }); assert.equal(read()?.text, ""); assert.equal(read()?.at, undefined);
  event({ type: "text", delta: "D", textEnd: 4, at: "2026-12-03T10:01:00.000Z" }); event({ type: "step_interrupted" });
  assert.equal(read()?.text, ""); assert.equal(read()?.interrupting, true);
  event({ type: "steered" }); assert.equal(read()?.interrupting, false);
  event({ type: "tool_start", phrase: { en: "Reading", zh: "读取" } }); assert.deepEqual(read()?.doing, { en: "Reading", zh: "读取" });
  event({ type: "turn_finished" }); assert.equal(state.snapshot("a", "other", [], false), null);
  event({ type: "turn_started", executionId: "two" });
  event({ type: "text", delta: "late old run", textEnd: 50 }); assert.equal(read()?.text, "");
  assert.equal(state.snapshot("a", "main", [], false), null, "running state belongs to the requested conversation");
});

test("a different conversation's unscoped failure cannot erase an active main stream", () => {
  const state = new ConversationLive();
  state.event({ type: "turn_started", agentId: "a", conversation: "main" });
  state.event({ type: "text", agentId: "a", conversation: "main", delta: "ABC", textEnd: 3 });
  state.event({ type: "turn_failed", agentId: "a" });
  state.event({ type: "turn_interrupted", agentId: "a" });
  state.event({ type: "text", agentId: "a", conversation: "main", delta: "D", textEnd: 4 });
  assert.equal(state.snapshot("a", "main", [], true)?.text, "ABCD");
});
