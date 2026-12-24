/**
 * One reading of what a provider says a call used (INV-3556), for the host's own calls and for a delegated engine's
 * through the relay. Two questions are kept apart: what the provider reported, which is always kept, and whether the
 * bill for it is understood, which is `metering`. A cache nobody can price yet is still a cache that was reported.
 *
 * Measured on gpt-6.3-astra, 2026-12-24, whole and streamed alike: `cached_tokens` and `cache_write_tokens` are both
 * inside `prompt_tokens` (5592 = 5589 written + 3). The Responses API has the same under `input_tokens_details`, and
 * its stream carries usage in the last event's `response`.
 */

import type Anthropic from "@anthropic-ai/sdk";
import { isTokenCount as valid, meteredTokens, type MeteredTokens, type ReportedUsage, type UsageMetering } from "./usage.ts";

type Raw = Record<string, unknown>;
const record = (value: unknown): Raw | undefined => (typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Raw) : undefined);

/** Whose documentation says what the cache counts mean and cost. Any other address speaking the protocol is taken at its word, unpriced. */
export function officialOpenAIAddress(baseUrl: string | undefined): boolean {
  try { return new URL(baseUrl ?? "").hostname === "api.openai.com"; } catch { return false; }
}

/** OpenAI usage, Chat Completions or Responses, in the Anthropic shape the host works in: fresh input apart from cache. */
export function openAIUsage(usage: unknown, official: boolean): Anthropic.Usage {
  const raw = record(usage) ?? {}, details = record(raw.prompt_tokens_details) ?? record(raw.input_tokens_details);
  const prompt = raw.prompt_tokens ?? raw.input_tokens, output = raw.completion_tokens ?? raw.output_tokens;
  const read = details?.cached_tokens ?? undefined, write = details?.cache_write_tokens ?? undefined;
  const cached = (valid(read) ? read : 0) + (valid(write) ? write : 0), said = read !== undefined || write !== undefined;
  // Elsewhere the cache is known to be inside the prompt only when the provider's own total leaves no room for it outside.
  const inside = official || (valid(prompt) && valid(output) && raw.total_tokens === prompt + output);
  let metering: UsageMetering;
  if (prompt === undefined || output === undefined) metering = "missing";
  else if (!valid(prompt) || !valid(output) || (read !== undefined && !valid(read)) || (write !== undefined && !valid(write)) || cached > prompt) metering = "invalid";
  else if (read === undefined && (official || !said)) metering = "cache_unknown";
  else metering = official ? "complete" : "cache_unverified";
  const split = said && inside && metering !== "missing" && metering !== "invalid";
  const reported: ReportedUsage = { ...(valid(prompt) ? { input: prompt } : {}), ...(valid(read) ? { cacheRead: read } : {}), ...(valid(write) ? { cacheWrite: write } : {}) };
  return {
    input_tokens: valid(prompt) ? prompt - (split ? cached : 0) : 0,
    output_tokens: valid(output) ? output : 0,
    cache_read_input_tokens: split ? read ?? null : null,
    // A model that is not charged for writes has no such field on the official API: with the read there, that is none written.
    cache_creation_input_tokens: split ? write ?? (metering === "complete" ? 0 : null) : null,
    metering,
    ...(said ? { reported } : {}),
  } as unknown as Anthropic.Usage;
}

/** Fields by the name a provider gave them. No prototype: a field called `__proto__` is one more unknown field, not every object's parent. */
const fields = (): Raw => Object.create(null) as Raw;

/** The larger of each count: a stream says its usage in parts, and some providers repeat it as it grows. */
function merge(into: Raw, from: Raw): void {
  for (const [key, value] of Object.entries(from)) {
    const inner = record(value);
    if (inner) {
      const held = record(into[key]) ?? fields();
      into[key] = held;
      merge(held, inner);
    }
    else if (typeof value === "number") into[key] = typeof into[key] === "number" ? Math.max(into[key] as number, value) : value;
  }
}

/** Token counts out of whatever a provider answered an engine: Anthropic, Chat Completions or Responses, whole or streamed. */
export function countUsage(body: string, official = false): MeteredTokens {
  const raw = fields();
  for (const line of body.split("\n")) {
    let event: Raw | undefined;
    try { event = record(JSON.parse(line.startsWith("data:") ? line.slice(5) : line)); } catch { continue; }
    for (const usage of [event?.usage, record(event?.message)?.usage, record(event?.response)?.usage]) merge(raw, record(usage) ?? {});
  }
  if ("prompt_tokens" in raw || "input_tokens_details" in raw || "total_tokens" in raw) return meteredTokens(openAIUsage(raw, official));
  return meteredTokens(Object.keys(raw).length === 0 ? undefined : raw);
}
