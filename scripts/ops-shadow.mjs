#!/usr/bin/env node
/**
 * Use a NEW private directory per experiment. A trusted owner supplies scrubbed
 * inputs and later independent findings, never files written by the evaluated agent.
 * node --experimental-transform-types scripts/ops-shadow.mjs DIR PRESET
 *   plan.json = {baseline,candidate,limit:1..50,until:UTC milliseconds}
 * Add --watch DIGEST for bounded polling, --once DIGEST for one pass.
 *   N.input.json = {id,at,input} (one stable work item per slot, N starts at 1).
 *   Publish by atomic rename. Do not replace files. Stop with Ctrl-C.
 *   N.pair.json stores both choices. Take prediction from the printed row.
 *   N.outcome.json = {prediction,at,expected,evidence} after independent review.
 *   Use UTC milliseconds, a local evidence reference, and expected = urgent,
 *   human, investigate or clear. Without an outcome a prediction stays pending.
 * Add --report DIGEST for a local report even after expiry. No provider call.
 * Owner inputs are trusted attestations, not authenticated receipts. Keep the
 * directory, including claims, across restarts. Never retry incomplete slots.
 */
import { realpathSync, statSync } from "node:fs";
import { setTimeout as wait } from "node:timers/promises";
import { observe, outputLimit, shadowPlan } from "../src/evals/ops-shadow.ts";
import { createClient, resolveProviderPreset } from "../src/host/provider.ts";

async function main(args) {
  const [path, preset, mode, approved] = args;
  if (args.length !== 2 && !(args.length === 4 && ["--once", "--watch", "--report"].includes(mode))) throw new Error();
  const dir = realpathSync(path);
  const stat = statSync(dir);
  if (!stat.isDirectory() || (stat.mode & 0o077) || stat.uid !== process.getuid?.()) throw new Error();
  const profile = resolveProviderPreset(preset);
  const baseUrl = profile?.baseUrl ?? (preset === "anthropic" ? "https://api.anthropic.com" : undefined);
  if (!profile?.catalogPreset || !baseUrl) throw new Error();
  const route = [preset, baseUrl, profile.model].join("/");
  const plan = shadowPlan(dir, route, profile.model);
  const { digest, data: { limit, until } } = plan;
  if (!mode) {
    console.log(JSON.stringify({ dir, route, digest, until, maxCalls: limit * 2, maxOutputTokens: limit * 2 * outputLimit,
      sends: "Both instructions and future item inputs in this directory to this provider on --watch or --once. No tools." }));
    return;
  }
  if (digest !== approved) throw new Error();
  const client = mode === "--report" ? undefined : createClient({ ...profile, baseUrl });
  const ask = client && (async prompt => {
    const reply = await client.messages.create({
      model: profile.model, max_tokens: outputLimit, messages: [{ role: "user", content: prompt }],
    }, { maxRetries: 0, timeout: 90000 });
    const usage = reply.usage;
    const tokens = usage.input_tokens + usage.output_tokens + (usage.cache_creation_input_tokens ?? 0) + (usage.cache_read_input_tokens ?? 0);
    return { text: reply.content.filter(block => block.type === "text").map(block => block.text).join(""), tokens, model: reply.model };
  });
  let previous;
  for (;;) {
    const report = await observe(plan, approved, ask);
    const line = JSON.stringify(report);
    if (line !== previous) console.log(line);
    previous = line;
    if (mode !== "--watch" || !report.remaining || Date.now() >= until) {
      if (report.rows.some(row => row.status === "incomplete")) process.exitCode = 1;
      return;
    }
    await wait(Math.min(10000, until - Date.now()));
  }
}
main(process.argv.slice(2)).catch(() => {
  console.error("Check the private directory (0700), plan, provider and approved digest. See scripts/ops-shadow.mjs for file formats.");
  process.exitCode = 2;
});
