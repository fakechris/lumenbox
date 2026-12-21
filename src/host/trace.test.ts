/**
 * Tests for the OTLP tracer: the payload shape a collector actually receives,
 * and the two failure disciplines — a dead collector must cost the caller
 * nothing, and an unconfigured one must not exist at all.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { traceUsage, traceAttempts, otlpTracer, tracerFromEnv, tracesEndpoint, GENAI_SEMCONV, genAiProviderName } from "./trace.ts";

interface Posted {
  url: string;
  body: ReturnType<typeof JSON.parse>;
}

/** A fetch that records what would have been sent and answers 200. */
function capturingFetch(posted: Posted[], status = 200): typeof fetch {
  return (async (input: unknown, init?: { body?: unknown }) => {
    posted.push({ url: String(input), body: JSON.parse(String(init?.body)) });
    return new Response(null, { status });
  }) as unknown as typeof fetch;
}

test("the endpoint is the base plus /v1/traces, never doubled", () => {
  assert.equal(tracesEndpoint("http://opik:8080/api/v1/private/otel"), "http://opik:8080/api/v1/private/otel/v1/traces");
  assert.equal(tracesEndpoint("http://opik:8080/api/v1/private/otel/"), "http://opik:8080/api/v1/private/otel/v1/traces");
  assert.equal(
    tracesEndpoint("http://opik:8080/api/v1/private/otel/v1/traces"),
    "http://opik:8080/api/v1/private/otel/v1/traces"
  );
});

test("no AGENTBOX_TRACE_URL means no tracer, blank means the same", () => {
  assert.equal(tracerFromEnv({}), undefined);
  assert.equal(tracerFromEnv({ AGENTBOX_TRACE_URL: "  " }), undefined);
  assert.ok(tracerFromEnv({ AGENTBOX_TRACE_URL: "http://collector:4318" }) !== undefined);
});

test("a span is posted as OTLP JSON with the turn's trace id and encoded attributes", async () => {
  const posted: Posted[] = [];
  const tracer = otlpTracer("http://collector:4318", { fetchImpl: capturingFetch(posted) });

  const span = tracer.start(
    "llm.round",
    {
      "gen_ai.request.model": "claude-opus-5",
      "agentbox.round": 0,
      "agentbox.cached": true,
    },
    { traceId: "123e4567-e89b-42d3-a456-426614174000" }
  );
  span.end({ "gen_ai.usage.input_tokens": 1234 });
  await tracer.flush();

  assert.equal(posted.length, 1);
  assert.equal(posted[0]!.url, "http://collector:4318/v1/traces");

  const resource = posted[0]!.body.resourceSpans[0].resource.attributes;
  assert.ok(
    resource.some((a: { key: string; value: { stringValue: string } }) =>
      a.key === "service.name" && a.value.stringValue === "agentbox-host"),
    "the resource names this service"
  );

  // The vocabulary is named on the export (INV-815), at both levels OTLP allows.
  assert.equal(posted[0]!.body.resourceSpans[0].schemaUrl, GENAI_SEMCONV.schemaUrl);
  assert.equal(posted[0]!.body.resourceSpans[0].scopeSpans[0].schemaUrl, GENAI_SEMCONV.schemaUrl);

  const [sent] = posted[0]!.body.resourceSpans[0].scopeSpans[0].spans;
  assert.equal(sent.name, "llm.round");
  assert.equal(sent.kind, 3, "an outbound LLM call is a CLIENT span");
  assert.equal(sent.traceId, "123e4567e89b42d3a456426614174000", "the uuid's dashes are stripped");
  assert.match(sent.spanId, /^[0-9a-f]{16}$/);
  assert.ok(Number(sent.endTimeUnixNano) >= Number(sent.startTimeUnixNano));
  assert.equal(sent.status.code, 1, "a clean end is STATUS_CODE_OK");

  const attrs = Object.fromEntries(sent.attributes.map((a: { key: string; value: unknown }) => [a.key, a.value]));
  assert.deepEqual(attrs["gen_ai.request.model"], { stringValue: "claude-opus-5" });
  assert.deepEqual(attrs["gen_ai.usage.input_tokens"], { intValue: "1234" }, "int64 is a string in OTLP JSON");
  assert.deepEqual(attrs["agentbox.cached"], { boolValue: true });
});

test("a span ended with an error is sent, marked failed, without provider response text", async () => {
  const posted: Posted[] = [];
  const tracer = otlpTracer("http://collector:4318", { fetchImpl: capturingFetch(posted) });

  tracer.start("chat agentbox").end({ "error.type": "capacity" }, Object.assign(new Error(`x${"y".repeat(1_000)}`), { status: 429 }));
  tracer.start("chat agentbox").end({}, { status: "sensitive-value" });
  await tracer.flush();

  const [sent] = posted[0]!.body.resourceSpans[0].scopeSpans[0].spans;
  assert.equal(sent.status.code, 2, "STATUS_CODE_ERROR");
  assert.equal(sent.status.message, "Operation failed");
  const attrs = Object.fromEntries(sent.attributes.map((a: {key: string; value: unknown}) => [a.key, a.value]));
  assert.deepEqual(attrs["http.response.status_code"], { intValue: "429" });
  assert.deepEqual(attrs["error.type"], { stringValue: "capacity" });
  assert.doesNotMatch(JSON.stringify(posted), /xyyyyy|sensitive-value/);
});

test("a bad trace-id hint gets a fresh valid one instead of a broken trace", async () => {
  const posted: Posted[] = [];
  const tracer = otlpTracer("http://collector:4318", { fetchImpl: capturingFetch(posted) });
  tracer.start("llm.round", {}, { traceId: "not-a-uuid" }).end();
  await tracer.flush();
  const [sent] = posted[0]!.body.resourceSpans[0].scopeSpans[0].spans;
  assert.match(sent.traceId, /^[0-9a-f]{32}$/);
});

test("a dead collector costs the caller nothing: no throw, one throttled log line", async () => {
  const logged: string[] = [];
  const failing = (async () => {
    throw new Error("connection refused");
  }) as unknown as typeof fetch;
  const tracer = otlpTracer("http://collector:4318", {
    fetchImpl: failing,
    log: line => logged.push(line),
  });

  tracer.start("llm.round").end();
  await tracer.flush();
  tracer.start("llm.round").end();
  await tracer.flush();

  assert.equal(logged.length, 1, "the second failure inside the throttle window stays quiet");
  assert.match(logged[0]!, /dropped 1 span\(s\): connection refused/);
});

test("a collector answering 500 is a failure, not a delivery", async () => {
  const logged: string[] = [];
  const tracer = otlpTracer("http://collector:4318", {
    fetchImpl: capturingFetch([], 500),
    log: line => logged.push(line),
  });
  tracer.start("llm.round").end();
  await tracer.flush();
  assert.match(logged[0]!, /collector returned 500/);
});

test("the attribute names are semconv 1.37.0's, and provider labels map to its enumeration (INV-815)", () => {
  // The table is what the turn engine writes; this pins it to the release the schema URL names.
  assert.equal(GENAI_SEMCONV.schemaUrl, `https://opentelemetry.io/schemas/${GENAI_SEMCONV.version}`);
  assert.deepEqual(
    { ...GENAI_SEMCONV.attributes },
    {
      providerName: "gen_ai.provider.name",
      requestModel: "gen_ai.request.model",
      responseModel: "gen_ai.response.model",
      usageInputTokens: "gen_ai.usage.input_tokens",
      usageOutputTokens: "gen_ai.usage.output_tokens",
      legacySystem: "gen_ai.system",
    }
  );
  assert.equal(genAiProviderName("Anthropic"), "anthropic");
  assert.equal(genAiProviderName("OpenAI"), "openai");
  assert.equal(genAiProviderName("DeepSeek"), "deepseek");
  assert.equal(genAiProviderName("MiniMax (global)"), "minimax", "a regional suffix is not a different provider");
  assert.equal(genAiProviderName("GLM (global · Z.ai)"), "glm");
  assert.equal(genAiProviderName("SiliconFlow (China)"), "siliconflow");
});

test("span events and parent span id are sent in OTLP JSON when present", async () => {
  const fetches: { body: string }[] = [];
  const tracer = otlpTracer("http://test/otlp", {
    fetchImpl: async (_url, init) => { fetches.push({ body: String(init?.body) }); return new Response("", { status: 200 }); },
    flushAt: 1, flushIntervalMs: 999_999,
  });
  const parent = tracer.start("parent-span", { x: 1 });
  const child = tracer.start("child-span", { y: 2 }, { traceId: "a".repeat(32), parentSpanId: parent.spanId });
  child.addEvent("gen_ai.user.message", { "gen_ai.content": "hello" });
  child.end();
  await tracer.flush();

  const payload = JSON.parse(fetches[0]!.body);
  const span = payload.resourceSpans[0].scopeSpans[0].spans[0];
  assert.equal(span.parentSpanId, parent.spanId, "child carries parent span id");
  assert.equal(span.events.length, 1, "one event attached");
  assert.equal(span.events[0].name, "gen_ai.user.message");
  const contentAttr = span.events[0].attributes.find((a: { key: string }) => a.key === "gen_ai.content");
  assert.deepEqual(contentAttr.value, { stringValue: "hello" });
  parent.end();
});

test("tracerFromEnv reads feature flags from environment", () => {
  const tracer = tracerFromEnv({
    AGENTBOX_TRACE_URL: "http://localhost:4318",
    AGENTBOX_TRACE_TOOLS: "1",
    AGENTBOX_TRACE_MESSAGES: "true",
    AGENTBOX_TRACE_VERSION: "3.0.0",
  } as unknown as NodeJS.ProcessEnv);
  assert.ok(tracer, "tracer created with URL set");
  assert.equal(tracer!.features.tools, true);
  assert.equal(tracer!.features.messages, true);
  assert.equal(tracer!.features.agentVersion, "3.0.0");

  const plain = tracerFromEnv({
    AGENTBOX_TRACE_URL: "http://localhost:4318",
  } as unknown as NodeJS.ProcessEnv);
  assert.ok(plain);
  assert.equal(plain!.features.tools, false, "tools off by default");
  assert.equal(plain!.features.messages, false, "messages off by default");
  assert.equal(plain!.features.agentVersion, undefined, "no version by default");
});

test("an ordinary retry advances the attempt without consuming the next round's first attempt", () => {
  const attempt = traceAttempts("exec", 1);
  const profile = { label: "provider", model: "model" };
  assert.deepEqual([0, 0, 1].map(round => attempt(round, profile)["agentbox.attempt"]), [1, 2, 1]);
});

test("OTLP cache details are subsets of the total, unknown counts stay absent", () => {
  assert.deepEqual(traceUsage({ input_tokens: 3, cache_read_input_tokens: 5, cache_creation_input_tokens: 7, output_tokens: 0 }), {
    "gen_ai.usage.input_tokens": 15, "gen_ai.usage.output_tokens": 0,
    "agentbox.usage.cache_read_tokens": 5, "agentbox.usage.cache_write_tokens": 7,
  });
  assert.deepEqual(traceUsage({ input_tokens: 9, output_tokens: 1 }, "cache_unknown"),
    { "gen_ai.usage.input_tokens": 9, "gen_ai.usage.output_tokens": 1 });
  for (const state of ["missing", "invalid"] as const) assert.deepEqual(traceUsage({ input_tokens: 0, output_tokens: 0 }, state), {});
});
