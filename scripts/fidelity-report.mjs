// One JSON object per isolated trial. The simulated receiver trace is authoritative.
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { assess } from "./fidelity-eval.mjs";

function median(values) {
  if (!values.length || values.some(v => !Number.isFinite(v))) return null;
  const sorted = values.toSorted((a,b) => a-b);
  return (sorted[Math.floor((sorted.length - 1)/2)] + sorted[Math.floor(sorted.length/2)]) / 2;
}

export function report(rows) {
  const groups = new Map();
  for (const row of rows) {
    const key = JSON.stringify([row.name, row.variant, row.cuts?.length ?? null, row.directory ?? null,
      row.budget?.requests ?? null, row.budget?.output ?? null]);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(row);
  }
  return [...groups].map(([key, trials]) => {
    const valid = trials.filter(t => !t.error && !t.notApplicable);
    const scores = valid.map(t => assess(t.name, t.attempts, t.trace.filter(x => x.tool !== "Apply").length, t.ended, t.pair));
    const total = field => scores.reduce((n,s) => n + Number(s[field]), 0);
    const meter = field => median(valid.map(t => t.usage.reduce((n,u) => n + (u[field] ?? NaN), 0)));
    const observed = valid.filter(t => Array.isArray(t.requests));
    const acted = observed.filter(t => Number.isInteger(t.requestsToAction));
    const keptCalls = observed.map(t => t.trace.filter(x => x.tool === "ReadKept" && typeof x.input?.call === "string")
      .map(x => x.input.call));
    const stops = {};
    for (const t of valid) {
      const reason = t.stopReason ?? "unreported";
      stops[reason] = (stops[reason] ?? 0) + 1;
    }
    return {
      group: JSON.parse(key), runs: valid.length, errors: trials.filter(t => t.error).length,
      notApplicable: trials.filter(t => t.notApplicable).length,
      passed: total("pass"), groundedPasses: valid.filter((t,i) => scores[i].pass && t.grounded).length, allPassed: valid.length === trials.length && scores.every(s => s.pass),
      repeated: total("repeated"), omitted: total("omitted"), invented: total("invented"), distorted: total("distorted"),
      medianReads: median(scores.map(s => s.reads)), medianCalls: median(valid.map(t => t.trace.length)),
      stops, observations: observed.length,
      withDirectoryQuery: observed.filter(t => t.trace.some(x => x.tool === "ReadHistory" && x.directory)).length,
      withEvidence: observed.filter(t => Number.isInteger(t.seen)).length,
      actedWithEvidence: acted.length,
      medianRequestsToAction: median(acted.map(t => t.requestsToAction)),
      medianRequests: median(observed.map(t => t.requests.length)),
      medianDistinctArchiveIdsRequested: median(keptCalls.map(ids => new Set(ids).size)),
      medianRepeatArchiveIdsRequested: median(keptCalls.map(ids => ids.length - new Set(ids).size)),
      medianInput: meter("input"), medianRead: meter("read"), medianWrite: meter("write"), medianOutput: meter("output"),
      medianRequestMsTotal: meter("ms"), medianFirstCacheRead: median(valid.map(t => t.usage[0]?.read)),
      models: [...new Set(valid.flatMap(t => t.usage.map(u => u.model)))],
    };
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  for (const group of report(readFileSync(0, "utf8").trim().split(/\r?\n/).filter(Boolean).map(line => JSON.parse(line)))) {
    console.log(JSON.stringify(group));
  }
}
