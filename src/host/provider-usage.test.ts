import assert from "node:assert/strict";
import { test } from "node:test";
import type Anthropic from "@anthropic-ai/sdk";
import { weightedCost } from "./goal-mode.ts";
import { OpenAIWireClient } from "./openai-wire.ts";
import { countUsage } from "./provider-usage.ts";
import { priceOf } from "./spend.ts";
import { meteredTokens, type MeteredTokens } from "./usage.ts";

// What gpt-6.3-astra answered on 2026-12-24 to one long prefix sent twice, whole and streamed alike; ids and text left out.
const none = { reasoning_tokens: 0, audio_tokens: 0, accepted_prediction_tokens: 0, rejected_prediction_tokens: 0 };
const chat = (cached_tokens: number, cache_write_tokens: number) => ({ prompt_tokens: 5592, completion_tokens: 4, total_tokens: 5596,
  prompt_tokens_details: { cached_tokens, cache_write_tokens, audio_tokens: 0 }, completion_tokens_details: none });
const COLD = chat(0, 5589), WARM = chat(5589, 0);
/** The Responses API's fields as it sent them; the counts are the chat call's, since that run reported no cache. */
const RESPONSES = { input_tokens: 5592, input_tokens_details: { cache_write_tokens: 0, cache_write_tokens_details: { ttl_12h_tokens: 0, ttl_30m_tokens: 0 }, cached_tokens: 5589 },
  output_tokens: 4, output_tokens_details: { reasoning_tokens: 0 }, total_tokens: 5596 };
const sse = (...events: object[]) => events.map(event => `data: ${JSON.stringify(event)}\n\n`).join("") + "data: [DONE]\n\n";
const whole = (usage: object) => JSON.stringify({ object: "chat.completion", choices: [{ message: { content: "OK" }, finish_reason: "stop" }], usage });
const streamed = (usage: object) => sse({ choices: [{ delta: { content: "OK" }, finish_reason: "stop" }], usage: null }, { choices: [], usage });

async function direct(baseURL: string, usage: object, stream: boolean): Promise<MeteredTokens> {
  const original = globalThis.fetch;
  globalThis.fetch = async () => new Response(stream ? streamed(usage) : whole(usage), { headers: { "content-type": stream ? "text/event-stream" : "application/json" } });
  try {
    const wire = new OpenAIWireClient({ baseURL }), params = { model: "gpt-6.3-astra", max_tokens: 10, messages: [{ role: "user", content: "hi" }] } as Anthropic.MessageCreateParamsNonStreaming;
    return meteredTokens((stream ? await wire.messages.stream(params).finalMessage() : await wire.messages.create(params)).usage);
  } finally { globalThis.fetch = original; }
}

const OFFICIAL = "https://api.openai.com/v1", GATEWAY = "https://gateway.example/v1";
const cold = { inputTokens: 3, outputTokens: 4, cacheReadTokens: 0, cacheWriteTokens: 5589, reported: { input: 5592, cacheRead: 0, cacheWrite: 5589 } };
const warm = { inputTokens: 3, outputTokens: 4, cacheReadTokens: 5589, cacheWriteTokens: 0, reported: { input: 5592, cacheRead: 5589, cacheWrite: 0 } };

for (const [where, address, metering] of [["official", OFFICIAL, "complete"], ["compatible", GATEWAY, "cache_unverified"]] as const) {
  test(`the host's own calls and a delegated engine's give one account of the same answer (${where} address)`, async () => {
    for (const [usage, expected] of [[COLD, cold], [WARM, warm]] as const) {
      for (const stream of [false, true]) {
        assert.deepEqual(await direct(address, usage, stream), { ...expected, metering });
        assert.deepEqual(countUsage(stream ? streamed(usage) : whole(usage), where === "official"), { ...expected, metering });
      }
    }
    for (const body of [JSON.stringify({ object: "response", usage: RESPONSES }), sse({ type: "response.created", response: { usage: null } }, { type: "response.completed", response: { usage: RESPONSES } })]) {
      assert.deepEqual(countUsage(body, where === "official"), { ...warm, metering });
    }
  });
}

test("a cache that is seen but not checked is not billed, and does not stretch a budget", () => {
  const rates = { m: { inputPerM: 8, outputPerM: 40, cacheReadPerM: 0.4, cacheWritePerM: 10 } };
  const paid = { ...cold, model: "m", metering: "complete" as const };
  assert.equal(priceOf(paid, rates)?.toFixed(6), ((3 * 8 + 5589 * 10 + 4 * 40) / 1e6).toFixed(6), "a write is charged as a write");
  assert.equal(priceOf({ ...paid, metering: "cache_unverified" }, rates), undefined);
  const weights = { input: 1, cacheRead: 0.1, cacheWrite: 1, output: 4 };
  assert.equal(weightedCost({ ...warm, metering: "cache_unverified" }, weights), 5592 + 16);
  assert.ok(weightedCost({ ...warm, metering: "complete" }, weights) < 1_000);
});

test("what an answer did not say, or said impossibly, is not filled in", () => {
  assert.deepEqual(countUsage("not json"), { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, metering: "missing" });
  assert.deepEqual(countUsage(sse({ usage: { prompt_tokens: 5, completion_tokens: 2, total_tokens: 7 } })),
    { inputTokens: 5, outputTokens: 2, cacheReadTokens: 0, cacheWriteTokens: 0, metering: "cache_unknown" });
  const impossible = countUsage(whole({ prompt_tokens: 5, completion_tokens: 2, total_tokens: 7, prompt_tokens_details: { cached_tokens: 6 } }), true);
  assert.deepEqual([impossible.inputTokens, impossible.cacheReadTokens, impossible.metering, impossible.reported?.cacheRead], [5, 0, "invalid", 6]);
  // The cache is beside the prompt or inside it: the total does not say inside, so the count is kept and nothing is split.
  const beside = countUsage(whole({ prompt_tokens: 10, completion_tokens: 4, total_tokens: 17, prompt_tokens_details: { cached_tokens: 3 } }));
  assert.deepEqual([beside.inputTokens, beside.cacheReadTokens, beside.metering, beside.reported?.cacheRead], [10, 0, "cache_unverified", 3]);
  // Anthropic's fields, in the two events its stream says them in; a write it never named stays unknown.
  const anthropic = sse({ type: "message_start", message: { usage: { input_tokens: 7, cache_read_input_tokens: 30, output_tokens: 1 } } }, { type: "message_delta", usage: { output_tokens: 9 } });
  assert.deepEqual(countUsage(anthropic), { inputTokens: 7, outputTokens: 9, cacheReadTokens: 30, cacheWriteTokens: 0, metering: "cache_unknown", reported: { cacheRead: 30 } });
});

test("a provider's field names stay inside its own answer", () => {
  const body = '{"usage":{"input_tokens":5,"output_tokens":2,"__proto__":{"cache_read_input_tokens":100},"constructor":{"prototype":{"cache_read_input_tokens":100}}}}';
  assert.deepEqual(countUsage(body), { inputTokens: 5, outputTokens: 2, cacheReadTokens: 0, cacheWriteTokens: 0, metering: "cache_unknown" });
  assert.equal(({} as Record<string, unknown>).cache_read_input_tokens, undefined, "no other object gained a field");
});

test("a count that cannot be one lowers no total and gets no price, whichever call it came from", () => {
  const usage = { input_tokens: -100, output_tokens: 10, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 };
  for (const counted of [countUsage(JSON.stringify({ usage })), meteredTokens(usage)]) {
    assert.deepEqual([counted.inputTokens, counted.outputTokens, counted.metering], [0, 10, "invalid"]);
    assert.equal(priceOf({ ...counted, model: "m" }, { m: { inputPerM: 1, outputPerM: 1 } }), undefined);
  }
});
