// node --experimental-transform-types scripts/cache-insights.mjs [--home DIR] [--since ISO] [--until ISO] [--model NAME] [--provider NAME] [--phase first|later|helper] [--scope main|routine|fork] [--deployment ID] [--routine KEY] [--json]
import { parseArgs } from "node:util";
import { agentboxHome } from "../src/config.ts";
import { join } from "node:path";
import { UsageLog, usageLogPath } from "../src/host/usage.ts";
import { insights } from "../src/host/cache-insights.ts";
const str = { type: "string" };
const { values: v } = parseArgs({ options: { home: str, since: str, until: str, model: str, provider: str, phase: str, scope: str, deployment: str, routine: str, json: { type: "boolean" } } });
const path = v.home ? join(v.home, "usage.jsonl") : usageLogPath();
const from = v.since ? Date.parse(v.since) : -Infinity, to = v.until ? Date.parse(v.until) : Infinity;
if (!(from < to)) throw Error("Expected --since earlier than --until");
const result = await insights(v.home ?? agentboxHome(), new UsageLog(path, console.warn).everything(), { from, to,
  model: v.model, provider: v.provider, phase: v.phase, scope: v.scope, deployment: v.deployment, routine: v.routine }, path);
if (v.json) console.log(JSON.stringify(result));
else {
  const pct = n => n === null ? "?" : (n * 100).toFixed(2) + "%";
  for (const b of result.builds) {
    console.log(b.key, new Date(b.start).toISOString(), new Date(b.end).toISOString());
    for (const r of [b, ...b.parts]) console.log(r.key, r.calls, "calls", r.inferred, "inferred from turn", r.input, "input", r.knownCalls ? r.read + "/" + r.known : "?", pct(r.hit), "coverage", pct(r.coverage), "miss", r.knownCalls ? r.miss : "?");
  }
  console.log("Invalid dates", result.invalidDates, "quarter-hour calls", result.coarse, "cut", result.cut, "damaged", result.damaged);
}
