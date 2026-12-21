import assert from "node:assert/strict";
import test from "node:test";
import { captureReply, captureStream, inspectParameters, ModelCaptures } from "./model-capture.ts";
import { setRedactionSource } from "./secret-redaction.ts";
import { ModelCalls } from "./model-calls.ts";
import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";
import { join } from "node:path";
import { readFileSync } from "node:fs";

useTempDirCleanup();
const msg = { fromId: "user", principalId: "p", id: "m" };
test("capture is scoped to the admission, principal and call; expired and unauthorized views contain no text", () => {
  let now = 0;
  const store = new ModelCaptures(() => now);
  assert.equal(store.take("a", "main", [msg]), undefined);
  store.arm("a", "main", "p", "m");
  assert.equal(store.take("a", "other", [msg]), undefined);
  assert.equal(store.take("b", "main", [msg]), undefined);
  assert.equal(store.take("a", "main", [{ ...msg, principalId: "other" }]), undefined);
  const take = store.take("a", "main", [msg])!;
  assert.equal(store.take("a", "main", [msg]), undefined);
  captureReply(take("id"), "answer");
  assert.equal(store.read("id", "admin"), undefined);
  assert.equal(store.read("id", "p")?.response?.text, "answer");
  now += 600_000;
  assert.equal(store.read("id", "p"), undefined);
  assert.equal(take("new"), undefined);
  store.arm("a", "main", "p", "m");
  assert.equal(store.take("a", "main", [msg, msg]), undefined);
});

test("capture selects text without mutating the call, leaking private blocks or persisting messages", () => {
  const path = join(tempDir("call-"), "index");
  const log = new ModelCalls(path);
  log.captures.arm("a", "main", "p", "m");
  const first = log.start({ turnId: "t", agentId: "a", conversation: "main", workId: "w", executionId: "e",
    model: "model", provider: "example", round: 0, continuation: 0, attempt: 1 });
  const view = log.captures.take("a", "main", [msg])!(first.id)!;
  const params = { system: "context-only-sentinel", messages: [{ role: "user", content: [
    { type: "text", text: "held-private-value" }, { type: "image", source: "excluded" }, { type: "tool_result", content: "excluded" },
  ] }], headers: { authorization: "excluded" } };
  setRedactionSource(() => [{ name: "DEMO", value: "held-private-value" }]);
  try {
    assert.equal(captureStream(view, () => { inspectParameters(params); return params; }), params);
    captureReply(view, [{ type: "thinking", thinking: "excluded" }, { type: "text", text: "x".repeat(40_000) }]);
    first.end({ status: "completed" });
    assert.equal(view.response?.truncated, true);
    assert.match(view.assembled!.text, /context-only-sentinel/);
    assert.doesNotMatch(JSON.stringify(view), /held-private-value|excluded/);
    assert.doesNotMatch(readFileSync(path, "utf8"), /context-only-sentinel/);
    assert.doesNotMatch(JSON.stringify(log.read("a", "main", "t")), /context-only-sentinel/);
    assert.match(JSON.stringify(log.read("a", "main", "t", { principal: "p" })), /context-only-sentinel/);
    assert.doesNotMatch(JSON.stringify(log.read("a", "main", "t", { principal: "other" })), /context-only-sentinel/);
  } finally { setRedactionSource(undefined); }
});

test("only the requester sees queue expiry and capacity eviction, without retaining content", () => {
  let now = 1;
  const store = new ModelCaptures(() => now);
  store.arm("a", "main", "p", "m");
  now += 600_000;
  assert.equal(store.take("a", "main", [msg])!("late"), undefined);
  assert.equal(store.reason("late", "p"), "expired");
  assert.equal(store.reason("late", "someone"), undefined);
  store.arm("a", "main", "p", "m");
  const take = store.take("a", "main", [msg])!;
  for (let i = 0; i < 33; i++) take(String(i));
  assert.equal(store.reason("0", "p"), "evicted");
  assert.equal(store.reason("0", "someone"), undefined);
  assert.equal(store.reason("1", "p"), undefined);
});
