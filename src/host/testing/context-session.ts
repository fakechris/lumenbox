/**
 * Rows of a made-up conversation, as the model-call index holds them (INV-3406): history that grows until it is
 * compacted, a failure, a change of model, slow, failed, refused and unfinished tools, an answered approval, and
 * rows from before the split was recorded.
 */
export function contextSession(owner: { agentId: string; conversation: string }, count: number, start = Date.parse("2026-01-05T09:00:00Z")): string {
  const rows: object[] = [];
  let at = start, history = 4_000, turn = 0;
  for (let n = 0; n < count; n++) {
    if (n % 7 === 0) { turn += 1; at += 60_000; }
    const id = `call-${n}`, compact = history > 60_000, failed = n % 23 === 11, old = n < 3, model = n > count * 0.7 ? "example-large" : "example-small";
    const before = history;
    if (compact) history = 14_000;
    const images = n % 5 === 0 ? 1_600 : 0, summary = n > 20 ? 1_200 : 0, person = 600 + turn * 40, host = 300, assistant = Math.round(history * 0.2);
    const estimated = Math.max(history, images + summary + person + host + assistant + 100);
    const parts = { person, host, assistant, results: estimated - images - summary - person - host - assistant, images, summary };
    const nothing = { body: 0, index: 0 };
    rows.push({ ...owner, id, at, turnId: `turn-${turn}`, executionId: `run-${turn}`, workId: "work", continuation: 0, round: n % 7, attempt: 1, provider: "example", model,
      ...(old ? {} : { cause: turn % 3 === 0 ? { kind: "job", id: "job-1" } : { kind: "person", id: `m-${turn}` } }),
      context: { estimates: { instructions: 6_000, tools: 9_000, history: estimated }, trigger: 60_000, messages: n, personal: nothing, shared: nothing,
        ...(old ? {} : { parts, compared: Math.round(estimated * 1.1), triggerSource: "setting", window: 128_000, windowSource: "reported" }),
        reductions: compact ? [{ outcome: "summary", covers: 40, tokensBefore: before, tokensAfter: history }] : [] } });
    const ms = 2_000 + (n * 7919) % 9_000, input = Math.round((estimated + 15_000) * 1.1);
    rows.push({ id, result: failed ? { status: "failed", failure: "transient", durationMs: ms }
      : { status: "completed", stop: "tool_use", durationMs: ms, output: 200, input: compact ? input : Math.round(input * 0.1), cacheRead: compact ? 0 : Math.round(input * 0.9), cacheWrite: 0 } });
    at += ms;
    if (failed) continue;
    const use = `use-${n}`, name = ["bash", "read_file", "browser_act"][n % 3], slow = n === count - 6 ? 95_000 : 300 + (n * 104_729) % 4_000;
    rows.push({ id, tool: { use, name, at } });
    if (n === 9) continue; // the host went down under it
    const waiting = n === 16;
    rows.push({ id, tool: { use, ms: slow, chars: 1_200 + n * 13, images: images ? 1 : 0, status: waiting ? "waiting" : n % 17 === 4 ? "failed" : n % 29 === 6 ? "refused" : "ok", ...(waiting ? { approval: "ask" } : {}) } });
    if (waiting) rows.push({ approval: "ask", answer: { how: "allowed", waitedMs: 180_000 } });
    at += slow;
    history = estimated + 2_600;
  }
  return `${rows.map(row => JSON.stringify(row)).join("\n")}\n`;
}

/** One background job waking the same conversation about once a minute while the account is out of usage. */
export function wakeStorm(owner: { agentId: string; conversation: string }, count: number, start = Date.parse("2026-01-05T09:00:00Z")): string {
  const nothing = { body: 0, index: 0 };
  return `${Array.from({ length: count }, (_, n) => [
    { ...owner, id: `wake-${n}`, at: start + n * 60_000, turnId: `turn-${n}`, executionId: `run-${n}`, workId: "work", continuation: 0, round: 0, attempt: 1, provider: "example", model: "example-small",
      cause: { kind: "job", id: "job-1" }, context: { estimates: { instructions: 6_000, tools: 9_000, history: 4_000 }, trigger: 60_000, triggerSource: "default", messages: 4, personal: nothing, shared: nothing, reductions: [] } },
    { id: `wake-${n}`, result: { status: "failed", failure: "usage_limit", durationMs: 400 } },
  ]).flat().map(row => JSON.stringify(row)).join("\n")}\n`;
}
