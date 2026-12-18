// One run per JSONL line, with responses in request order. Re-score a saved
// replay without a model: node scripts/closeout-metrics.mjs < runs.jsonl
// Input is context volume, not a price. The SDK reports cache reads and writes
// separately from uncached input. Missing fields must not look like savings.
import { createInterface } from "node:readline";
import { pathToFileURL } from "node:url";

function inputTokens(row) {
  const counts = [row.input, row.cache, row.write];
  if (row.failed || (row.metering != null && row.metering !== "complete") ||
      !counts.every(n => Number.isSafeInteger(n) && n >= 0)) return null;
  const tokens = counts[0] + counts[1] + counts[2];
  return Number.isSafeInteger(tokens) ? tokens : null;
}

function latency(rows) {
  const samples = rows.filter(r => !r.failed && Number.isFinite(r.ms) && r.ms >= 0)
    .map(r => r.ms).sort((a, b) => a - b);
  const n = samples.length;
  return {
    requests: rows.length, samples: n,
    medianMs: n ? (samples[Math.floor((n - 1) / 2)] + samples[Math.floor(n / 2)]) / 2 : null,
    maxMs: samples.at(-1) ?? null,
  };
}

export function closeoutMetrics(responses) {
  const decisions = responses.filter(r => r.summary === false);
  const summaries = responses.filter(r => r.summary === true);
  const known = responses.map(inputTokens).filter(n => n !== null);
  const sum = known.reduce((a, b) => a + b, 0);
  const complete = known.length > 0 && known.length === responses.length;
  // Split before excluding failed or untimed calls. For an odd count the
  // middle request belongs to neither half. One call gives no comparison.
  const half = Math.floor(decisions.length / 2);
  return {
    requests: responses.length, failed: responses.filter(r => r.failed).length,
    metered: known.length,
    totalInputTokens: complete && Number.isSafeInteger(sum) ? sum : null,
    peakInputTokens: complete ? known.reduce((a, b) => Math.max(a, b)) : null,
    firstHalf: latency(decisions.slice(0, half)),
    secondHalf: latency(decisions.slice(decisions.length - half)),
    summaries: latency(summaries),
  };
}

export async function measureRequest(create, params, summary, responses) {
  const start = performance.now();
  try {
    const result = await create(params);
    const u = result.usage;
    responses.push({ ms: performance.now() - start, summary, model: result.model,
      input: u?.input_tokens, cache: u?.cache_read_input_tokens, write: u?.cache_creation_input_tokens,
      output: u?.output_tokens, metering: u?.metering,
      contextWindow: u?.context_window ?? null, maxTokens: u?.max_tokens ?? null });
    return result;
  } catch (error) {
    responses.push({ ms: performance.now() - start, summary, failed: true });
    throw error;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
  let index = 0;
  for await (const line of lines) {
    if (!line.trim()) continue;
    const { responses } = JSON.parse(line);
    console.log(JSON.stringify({ index: ++index, ...closeoutMetrics(responses) }));
  }
}
