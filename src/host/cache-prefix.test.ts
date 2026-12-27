import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";
import { PrefixHistory } from "./cache-prefix.ts";
import { ModelCalls } from "./model-calls.ts";
import { captureStream, modelFetch } from "./model-capture.ts";
import { OpenAIWireClient, toOpenAIRequest } from "./openai-wire.ts";
import { toolsFingerprintOf } from "./tool-fingerprint.ts";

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

test("across turns a moved cache annotation does not hide the first changed block", () => {
  const h = new PrefixHistory();
  const compare = (before: unknown[], after: unknown[]) => {
    const send = (turnId: string, messages: unknown[]) => {
      const p = h.start({ ...scope, turnId });
      p.observe("url", JSON.stringify({ messages }));
      return p.complete();
    };
    send("prior", before);
    const r = send("next", after);
    assert.ok(r?.state === "compared" && !r.sameTurn);
    assert.doesNotMatch(JSON.stringify(r), /private-|[a-zA-Z0-9+/]{43}=/);
    return r;
  };
  const block = { type: "text", text: "private-body", cache_control: { type: "ephemeral" } };
  const marked = { role: "user", content: [block] };
  const result = (content: string) => ({ type: "tool_result", tool_use_id: "private-id", content });
  const earlier = result("private-first");
  const batch = (text: string) => ({ role: "user", content: [earlier, { ...result(text), tool_use_id: "private-second" }] });
  const diff = compare([marked, batch("private-long-result")], [...messages, batch("short")]);
  assert.equal(diff.annotationAt, 1);
  assert.equal(diff.common, 1);
  assert.deepEqual(diff.message, { index: 2, block: 2, from: "toolResult", to: "toolResult", shorterResult: true });
  assert.deepEqual(compare([marked], [...messages, batch("new")]).changes, ["append"]);
  const moved = compare([marked], messages);
  assert.deepEqual(moved.changes, []);
  assert.equal(moved.annotationAt, 1);
  const host = { ...marked, content: [{ ...block, text: block.text + "\n\n<host_context>\nprivate-info</host_context>" }] };
  assert.deepEqual(compare([host], messages).changes, ["history", "tailRemoved"]);
  const amended = { role: "user", content: host.content[0]!.text.replace("private-info", "updated") };
  assert.deepEqual(compare([host], [amended]).changes, ["history", "contextChanged"]);
  assert.deepEqual(compare([host], [{ ...amended, content: amended.content + "more" }]).changes, ["history"]);
  const tool = (n: number) => ({ type: "tool_use", input: { cache_control: n } });
  const reply = (...content: unknown[]) => ({ role: "assistant", content });
  assert.equal(compare([reply(tool(1))], [reply(tool(2))]).message?.from, "toolCall");
  const thinking = { type: "thinking", thinking: "private-thinking" };
  assert.deepEqual(compare([reply(thinking, block)], [reply(block)]).message,
    { index: 1, block: 1, from: "thinking", to: "assistant" });
  const output = (id: string, content: string) => ({ role: "tool", tool_call_id: id, content });
  assert.equal(compare([output("a", "long")], [output("a", "x")]).message?.shorterResult, true);
  assert.equal(compare([output("a", "long")], [output("b", "x")]).message?.shorterResult, undefined);
  assert.equal(compare(messages, []).message?.to, "end");
});

test("system comparison identifies the first changed instruction on both wire formats", () => {
  for (const native of [true, false]) {
    const history = new PrefixHistory();
    const send = (text: string) => {
      const probe = history.start({ ...scope, turnId: text });
      const system = ["one", text].map(text => ({ type: "text", text }));
      const leading = system.map(b => ({ role: "developer", content: b.text }));
      probe.observe("url", JSON.stringify(native ? { system, messages } : { messages: [...leading, ...messages] }));
      return probe.complete();
    };
    send("old");
    const report = send("new");
    assert.ok(report?.state === "compared");
    assert.deepEqual(report.changes, ["system"]);
    assert.equal(report.systemBlock, 2);
  }
});

test("a completed call exposes only categorical cache observations for the usage ledger", () => {
  const calls = new ModelCalls(join(tempDir("cache-observation-"), "calls.jsonl"));
  const first = calls.start(scope);
  first.observe?.("endpoint", request());
  first.end({ status: "completed" });
  assert.equal(first.cacheObservation.prefixChange, "first");
  const next = calls.start({ ...scope, turnId: "next" });
  next.observe?.("endpoint", request([b,a]));
  next.end({ status: "completed" });
  assert.match(next.cacheObservation.prefixChange, /^across\/.*toolOrder/);
  assert.equal(next.cacheObservation.prefixGap, "<1m");
  assert.doesNotMatch(JSON.stringify(next.cacheObservation), /private-|endpoint/);
});
