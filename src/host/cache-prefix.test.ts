import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";
import { PrefixHistory } from "./cache-prefix.ts";
import { ModelCalls } from "./model-calls.ts";
import { captureStream, modelFetch } from "./model-capture.ts";
import { OpenAIWireClient, toOpenAIRequest } from "./openai-wire.ts";
import { toolsFingerprintOf } from "./turn-review-input.ts";

useTempDirCleanup();
const scope = { agentId: "a", conversation: "main", turnId: "t", workId: "w", executionId: "e",
  attempt: 1, round: 0, continuation: 0, model: "example", provider: "test" };
const a = { name: "private-tool", input_schema: { type: "object" as const, properties: {} } };
const b = { ...a, name: "other" };
const messages = [{ role: "user" as const, content: "private-body" }];
function request(tools = [a, b]) {
  return JSON.stringify(toOpenAIRequest({ messages, tools, model: scope.model, max_tokens: 10, system: "private-system" }));
}

test("canonical fingerprints can match while tool and schema field orders differ on the wire", () => {
  const history = new PrefixHistory();
  const send = (body: string) => {
    const p = history.start(scope);
    p.observe("endpoint", body);
    const r = p.complete();
    return r?.state === "compared" ? r.changes : r?.state;
  };
  const reordered = { ...a, input_schema: { properties: {}, type: "object" as const } };
  assert.equal(toolsFingerprintOf([a, b]), toolsFingerprintOf([b, reordered]));
  assert.equal(send(request()), "first");
  assert.deepEqual(send(request([b, a])), ["toolOrder"]);
  assert.deepEqual(send(request([b, reordered])), ["keyOrder"]);
  assert.deepEqual(send(request([{ ...a, input_schema: { type: "object", properties: { x: {} } } }])), ["toolSet", "toolDefinition"]);
  assert.deepEqual(send(JSON.stringify({ ...JSON.parse(request([a])), tool_choice: "none" })), ["toolDefinition", "choice"]);
});

test("messages exclude leading system blocks and distinguish append from replay with a missing tail", () => {
  const history = new PrefixHistory();
  const send = (system: string, contents: string[]) => {
    const p = history.start(scope);
    p.observe("url", JSON.stringify({ system, messages: contents.map(content => ({ role: "user", content })) }));
    const r = p.complete();
    return r?.state === "compared" ? [r.changes, r.common, r.before, r.after] : [];
  };
  send("a", ["old", "request + context"]);
  assert.deepEqual(send("a", ["old", "request + context", "tool"]), [["append"], 2, 2, 3]);
  assert.deepEqual(send("b", ["old", "request"]), [["system", "history"], 1, 3, 2]);
  assert.deepEqual(send("b", ["old", "request"]), [[], 2, 2, 2]);
  send("b", ["old", "request\n\n<host_context>\nfixture</host_context>"]);
  assert.deepEqual(send("b", ["old", "request", "new"]), [["history", "tailRemoved"], 1, 2, 3]);
});

test("late calls, changed routes and unobservable requests never silently substitute another baseline", () => {
  const history = new PrefixHistory();
  const start = (body: unknown, endpoint = "url") => {
    const p = history.start(scope);
    p.observe(endpoint, body);
    return p;
  };
  const slow = start(request([b]));
  start(request()).complete();
  slow.complete();
  const r = start(request()).complete();
  assert.deepEqual(r?.state === "compared" && r.changes, []);
  assert.equal(start(request(), "different").complete()?.state, "route");
  for (const bad of ["{", "x".repeat(2_000_001), undefined]) {
    assert.equal(start(bad).complete()?.state, "unavailable");
    assert.equal(start(request()).complete()?.state, "first");
  }
});

test("fetch without recording stores only counts and categories across successful calls", async t => {
  t.mock.method(globalThis, "fetch", async () => new Response("ok"));
  const path = join(tempDir("prefix-"), "calls");
  const log = new ModelCalls(path);
  const send = async (body: string, identity = scope, status: "completed" | "failed" = "completed") => {
    const c = log.start(identity);
    await captureStream(undefined, async () => {
      await Promise.resolve();
      await modelFetch("https://private-url.invalid", { method: "POST", body });
    }, c.observe);
    c.end({ status });
  };
  await send(request());
  await send(request([a]), scope, "failed");
  await send(request([a]), { ...scope, conversation: "another" });
  await send(request([a]), { ...scope, agentId: "other" });
  await send(request([b, a]), { ...scope, turnId: "next" });
  const rows = new ModelCalls(path).read("a", "main", undefined).calls;
  assert.equal(rows[0]?.result?.prefix?.state, "first");
  assert.equal(rows[1]?.result?.prefix, undefined);
  const r = rows[2]?.result?.prefix;
  assert.ok(r?.state === "compared");
  assert.equal(r.sameTurn, false);
  assert.equal(r.commonTools, 0);
  assert.deepEqual(r.changes, ["toolOrder"]);
  assert.equal(rows[2]?.result?.cacheRead, undefined);
  assert.doesNotMatch(readFileSync(path, "utf8"), /private-|[a-zA-Z0-9+/]{43}=/);
});

test("a compatible stream exposes its final tools but does not invent usage for an unknown provider", async t => {
  t.mock.method(globalThis, "fetch", async () => new Response(
    'data: {"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\n' +
    'data: {"choices":[],"usage":{"prompt_tokens":100,"completion_tokens":1}}\n\ndata: [DONE]\n\n',
    { headers: { "content-type": "text/event-stream" } }
  ));
  const wire = new OpenAIWireClient({ baseURL: "https://example.invalid/v1" });
  const history = new PrefixHistory();
  const send = async (tools: typeof a[]) => {
    const probe = history.start(scope);
    const stream = captureStream(undefined, () => wire.messages.stream({ model: scope.model, max_tokens: 10, messages, tools }), probe.observe);
    const response = await stream.finalMessage();
    assert.equal(response.usage.cache_read_input_tokens, null);
    return probe.complete();
  };
  assert.equal((await send([a, b]))?.state, "first");
  const next = await send([b]);
  assert.ok(next?.state === "compared");
  assert.deepEqual(next.changes, ["toolSet"]);
  assert.equal(next.removed, 1);
});
