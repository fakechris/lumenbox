#!/usr/bin/env node
/**
 * PRESET may include a pinned model, for example minimax:MiniMax-M3.1-Flash.
 * node --experimental-transform-types scripts/skill-trial.mjs INPUT PRESET [--run DIGEST NEW_REPORT]
 * For reviewed operational traces put --work before INPUT. Supply {method,records}.
 * Each record has id, family, split, request, at (decision time in UTC ms),
 * observed:{action,reads}, sources:[{name,at,value}] available by decision time,
 * review:{at,evidence,action,required} from a later independent review or null.
 * reads and required list source names. Actions: urgent, human, investigate, clear.
 * The owner attests to the history and grouping. Keep independent families aside,
 * including an unseen error and a working control. No automatic installation.
 *
 * No flag plans locally. --run sends SKILL.md and task inputs to the named model,
 * including expected batches for development only. Use approved, scrubbed data.
 * Other files are fingerprinted only. No tools, publication or delivery.
 *
 * INPUT is one private JSON snapshot. Include the complete text tree under files.
 * Each example has id, family, split ("dev" or "holdout"), input and expected,
 * e.g. [{"to":"shelf","items":["book"]}], [] for no action, null if unknown.
 * Keep related examples in one split. A review result is a local suggestion only.
 * To reconstruct the candidate append two LF, the instruction and one LF to SKILL.md.
 */
import { readFileSync } from "node:fs";
import { open } from "node:fs/promises";
import { maxOutputTokens, planTrial, runTrial } from "../src/evals/skill-trial.ts";
import { learnFromWork, learningPlan, learningTokens } from "../src/evals/ops-learning.ts";
import { evalProvider } from "./lib/eval-provider.mjs";
import { createClient } from "../src/host/provider.ts";

async function main(args) {
  const work = args[0] === "--work";
  if (work) args.shift();
  const [input, preset, flag, approved, report] = args;
  if (args.length !== 2 && !(args.length === 5 && flag === "--run" && report)) {
    throw new Error("Usage: skill-trial.mjs INPUT PRESET [--run DIGEST NEW_REPORT]");
  }
  const { profile, baseUrl, route } = evalProvider(preset);
  let data;
  try {
    data = JSON.parse(readFileSync(input, "utf8"));
  } catch {
    throw new Error("Cannot read the trial JSON.");
  }
  const plan = work ? learningPlan(data, route, profile.model) : planTrial(data, route);
  const maxTokens = work ? learningTokens : maxOutputTokens;
  if (!flag) {
    console.log(JSON.stringify({ provider: route, digest: plan.digest, baseline: plan.baseline,
      examples: (work ? plan.data.records : plan.data.examples).length, maxCalls: plan.maxCalls, maxOutputTokens: plan.maxCalls * maxTokens,
      sends: work ? "Method, requests, selected source contents, source names and development targets on --run" : "SKILL.md, task inputs and development answers to this model only on --run" }));
    return;
  }
  if (approved !== plan.digest) throw new Error("Review a new plan before running.");
  const client = createClient({ ...profile, baseUrl });
  const file = await open(report, "wx", 0o600);
  try {
    const execute = work ? learnFromWork : runTrial;
    const result = await execute(plan, approved, async prompt => {
      const reply = await client.messages.create({
        model: profile.model, max_tokens: maxTokens, messages: [{ role: "user", content: prompt }],
      }, { maxRetries: 0, timeout: 90000 });
      if (preset.includes(":") && reply.model !== profile.model) throw new Error("Unexpected evaluation model");
      const usage = reply.usage;
      const tokens = usage.input_tokens + usage.output_tokens + (usage.cache_creation_input_tokens ?? 0) + (usage.cache_read_input_tokens ?? 0);
      return { model: reply.model, tokens, text: reply.content.map(p => p.type === "text" ? p.text : "").join("") };
    });
    await file.writeFile(`${JSON.stringify(result, null, 2)}\n`);
    console.log(JSON.stringify({ verdict: result.verdict, calls: result.calls, tokens: result.tokens }));
    if (["reject", "incomplete", "invalid-proposal", "unstable", "unresolved", "insufficient-controls"].includes(result.verdict)) process.exitCode = 1;
  } finally {
    await file.close();
  }
}

main(process.argv.slice(2)).catch(error => {
  console.error(error.name === "ZodError" ? "Invalid trial record. Check the input schema." : error.message);
  process.exitCode = 2;
});
