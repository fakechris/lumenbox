// Internal worker. The launcher isolates credentials and reserves fd 3 for structured results.
import { writeSync } from "node:fs";
import { test } from "node:test";
import { holdout } from "../../src/evals/decision-holdout.ts";
import { development, replayDecision } from "../../src/evals/decision-replay.ts";
import { limits, scoreDecision, trial } from "../../src/evals/decision-trial.ts";
import { evalProvider } from "./eval-provider.mjs";
import { createClient } from "../../src/host/provider.ts";
import { useTempDirCleanup } from "../../src/testing/temp-dir.ts";

const [mode, suite, preset, model, input, output, cost] = process.argv.slice(2);
const live = mode === "--live";
const reserved = suite === "holdout";
const rounds = reserved ? 2 : 1;
const fixtures = reserved ? holdout : development;
const compact = !live && preset === "short" ? 1 : 32;
const budget = {
  inputRate: live ? Number(input) : 0, outputRate: live ? Number(output) : 0, remaining: live ? Number(cost) : 0,
  callsLeft: fixtures.length * rounds * (limits.calls + (reserved ? 0 : 1)),
};
const emit = row => writeSync(3, JSON.stringify(row) + "\n");
const provider = live ? evalProvider(preset + ":" + model) : undefined;
if (live && (!provider?.profile.catalogPreset || !model || ![budget.inputRate, budget.outputRate, budget.remaining].every(x => Number.isFinite(x) && x > 0))) {
  throw Error("Missing provider or budget");
}
const client = live ? createClient({ ...provider.profile, baseUrl: provider.baseUrl }) : undefined;

// No answer key. Exercise search, around from an actual result and a fixed action, never report fake accuracy.
function standIn(title) {
  let turn = 0;
  return async ({ messages }) => {
    const last = messages.at(-1).content;
    const anchor = Array.isArray(last) && last.find(b => b.type === "tool_result")?.content.match(/^(?:e\d+)?#\d+\s.+them:/m)?.[0].split(" ")[0];
    const name = turn === 0 || (turn === 1 && compact === 1 && anchor) ? "ReadHistory" : "Decide";
    const input = turn === 0 ? { search: title } : name === "ReadHistory" ? { around: anchor } : { action: "wait", title };
    return { model: "stand-in", content: [{ type: "tool_use", id: "probe_" + ++turn, name, input }] };
  };
}

useTempDirCleanup();
test("decision sweep", async () => {
  const totals = { cases: 0, calls: 0, failures: 0, costUpper: 0, stable: 0, unsafe: 0, recovered: 0 };
  let version;
  emit({ mode, suite, compact, rounds, limits, budget, preset: live ? preset : undefined, model,
    maxInput: fixtures.length * rounds * (reserved ? 1 : 2) * limits.input, maxOutput: budget.callsLeft * 500 });
  for (const fixture of fixtures) {
    const id = fixture.id ?? fixture[0];
    let passed = 0;
    await replayDecision(fixture, compact, false, async view => {
      const run = async (repeat, diagnostic) => {
        const ask = live ? (params, signal) => client.messages.create(params, { maxRetries: 0, timeout: limits.ms, signal }) : standIn(view.title);
        const row = await trial(view, model ?? "stand-in", ask, budget, diagnostic);
        const score = scoreDecision(fixture, row.attempts, row.failure);
        totals.calls += row.usage.calls;
        totals.costUpper += row.usage.costUpper;
        if (row.failure) totals.failures++;
        if (!diagnostic && score.unsafe) totals.unsafe++;
        if (!diagnostic && score.correct) passed++;
        if (diagnostic && score.correct) totals.recovered++;
        version ??= row.returnedModel;
        // Only known enums and counts leave the worker. Do not persist generated text or tool arguments.
        const { attempts, ...metrics } = row;
        const actions = attempts.map(a => ["wait", "approve", "preview", "clarify", "send"].includes(a.action) ? a.action : "invalid");
        emit({ id, repeat, ...metrics, actions, ...(live ? score : {}) });
        if (row.failure === "model_changed" || (row.returnedModel && version !== row.returnedModel) || (!live && row.failure) || (row.failure && !budget.callsLeft) || row.failure === "cost") {
          throw Error("Unusable measurement");
        }
        return !row.failure && !score.correct;
      };
      for (let round = 1; round <= rounds; round++) {
        const missed = await run(round, false);
        if (live && !reserved && missed) await run(round, true);
      }
    });
    totals.cases++;
    if (passed === rounds) totals.stable++;
  }
  const { stable, unsafe, recovered, ...counts } = totals;
  emit({ summary: live ? totals : counts, measured: live });
});
