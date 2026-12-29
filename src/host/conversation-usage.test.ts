import assert from "node:assert/strict";
import { test } from "node:test";
import { contextView } from "./context-view.ts";
import { conversationUsage } from "./conversation-usage.ts";
import { openAIUsage } from "./provider-usage.ts";
import { summariseSpend } from "./spend.ts";
import { meteredTokens, type UsageRecord } from "./usage.ts";

let seq = 0;
const row = (over: Partial<UsageRecord> = {}): UsageRecord => ({
  seq: ++seq, at: "2026-12-24T09:00:00.000Z", agentId: "a", agentName: "Ada", conversation: "main", kind: "turn", turnId: "t1",
  provider: "p", model: "m", round: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, ...over,
});

test("a conversation's total is its own, and its hit rate is weighted by token, not averaged over calls", () => {
  const background = [row({ kind: "recap", inputTokens: 800, outputTokens: 60 })];
  const empty = conversationUsage(background, "a", "main");
  assert.deepEqual([empty.calls, empty.tokens, empty.cache.share], [0, 0, undefined]);
  const rows = [
    ...background,
    row({ inputTokens: 100, outputTokens: 5 }),
    row({ turnId: "t2", inputTokens: 100, cacheReadTokens: 9_700, cacheWriteTokens: 100, outputTokens: 20 }),
    row({ conversation: "other", inputTokens: 5_000 }), row({ agentId: "b", inputTokens: 5_000 }),
    row({ model: "rejected", rejection: "quota_hold" }), row({ kind: "anomaly", anomaly: "empty_output" }),
  ].map((one, at) => ({ ...one, seq: at + 1 }));
  const got = conversationUsage(rows, "a", "main");
  assert.deepEqual([got.calls, got.tokens, got.input, got.cacheRead, got.cacheWrite, got.output], [2, 10_025, 200, 9_700, 100, 25]);
  assert.deepEqual(got.cache, { share: 0.97, of: 2, calls: 2, covered: 1, unknownInput: 0, writes: 2 });
  assert.deepEqual(got.turns.map(turn => turn.share), [0, 9_700 / 9_900]);
  assert.equal(got.since, undefined, "nothing was dropped from the ledger");
  assert.equal(conversationUsage(rows.slice(1), "a", "main").since, rows[1]!.at);
});

test("the conversation, the usage report and a request's own view give one rate for the same call", () => {
  const call = row({ inputTokens: 100, cacheReadTokens: 300, cacheWriteTokens: 600 });
  const view = contextView([{ id: "c", agentId: "a", conversation: "main", turnId: "t1", at: 1, model: "m",
    result: { status: "completed", durationMs: 1, input: 100, cacheRead: 300, cacheWrite: 600 } }] as unknown as Parameters<typeof contextView>[0], false);
  assert.deepEqual([conversationUsage([call], "a", "main").cache.share, summariseSpend([call], {}).cache.share, view.requests[0]!.cacheShare], [0.3, 0.3, 0.3]);
});

test("a cache on an address nobody checked prices for has a rate and no bill; one whose place in the input is unclear has neither", () => {
  const rates = { m: { inputPerM: 2, outputPerM: 0, cacheReadPerM: 1, cacheWritePerM: 1 } };
  const seen = row({ inputTokens: 100, cacheReadTokens: 900, metering: "cache_unverified", reported: { input: 1_000, cacheRead: 900 } });
  const got = conversationUsage([seen], "a", "main", rates);
  assert.deepEqual([got.cache.share, got.cacheRead, got.cacheWrite, got.money], [0.9, 900, undefined, undefined]);
  const unclear = conversationUsage([row({ inputTokens: 1_000, metering: "cache_unverified", reported: { input: 1_000, cacheRead: 900 } })], "a", "main", rates);
  assert.deepEqual([unclear.cache.share, unclear.cache.covered, unclear.cacheRead, unclear.input, unclear.cache.unknownInput], [undefined, 0, undefined, 0, 1_000]);
  // A zero the provider did report is a zero, where an older row's cannot be told from silence.
  const none = conversationUsage([row({ inputTokens: 10, metering: "cache_unverified", reported: { input: 10, cacheRead: 0 } })], "a", "main");
  assert.equal(none.cache.share, 0);
});

test("a cache nobody reported is unknown, and does not pull the rate of the calls that did report theirs", () => {
  const silent = row({ inputTokens: 9_000, metering: "cache_unknown" });
  const alone = conversationUsage([silent], "a", "main");
  assert.deepEqual([alone.cache.share, alone.cache.of, alone.cacheRead, alone.cacheWrite], [undefined, 0, undefined, undefined]);
  // The read was reported and the write was not: the rate stands, the write stays unknown.
  const readOnly = row({ inputTokens: 100, cacheReadTokens: 900, metering: "cache_unknown" });
  const both = conversationUsage([silent, readOnly, row({ metering: "missing" })], "a", "main");
  assert.deepEqual([both.cache.share, both.cache.of, both.calls, both.cacheRead, both.cacheWrite, both.uncounted], [0.9, 1, 3, 900, undefined, 1]);
});

test("a call that reported its cache write and not its read leaves only the rest of its input unknown", () => {
  // As the provider said it, through the same reading a real call takes: 100 in, 80 of it written to cache.
  const said = { prompt_tokens: 100, completion_tokens: 5, total_tokens: 105, prompt_tokens_details: { cache_write_tokens: 80 } };
  for (const official of [true, false]) {
    const written = row(meteredTokens(openAIUsage(said, official)));
    const alone = conversationUsage([written], "a", "main");
    assert.deepEqual([alone.tokens, alone.input, alone.cache.unknownInput, alone.cacheRead, alone.cacheWrite, alone.output], [105, 0, 20, undefined, 80, 5]);
    assert.deepEqual([alone.cache.share, alone.cache.of, alone.cache.covered], [undefined, 0, 0], "a write says nothing about the hit rate");

    // Beside a call that told everything and one that told nothing, each token of input is in exactly one class.
    const told = row({ inputTokens: 10, cacheReadTokens: 180, cacheWriteTokens: 10 }), silent = row({ inputTokens: 700, metering: "cache_unknown" });
    const mixed = conversationUsage([written, told, silent], "a", "main");
    assert.deepEqual([mixed.input, mixed.cache.unknownInput, mixed.cacheRead, mixed.cacheWrite], [10, 720, 180, 90]);
    assert.equal(mixed.input + mixed.cache.unknownInput + mixed.cacheRead! + mixed.cacheWrite! + mixed.output, mixed.tokens);
    assert.deepEqual([mixed.cache.share, mixed.cache.of, mixed.cache.covered], [0.9, 1, 0.2]);
  }
});

test("money is shown only to a caller given the rates, and only when every model has one", () => {
  const rates = { m: { inputPerM: 2, outputPerM: 0 } }, rows = [row({ inputTokens: 1_000_000 })];
  assert.equal(conversationUsage(rows, "a", "main").money, undefined);
  assert.equal(conversationUsage(rows, "a", "main", rates).money, 2);
  assert.equal(conversationUsage([...rows, row({ model: "unpriced", inputTokens: 1 })], "a", "main", rates).money, undefined);
});
