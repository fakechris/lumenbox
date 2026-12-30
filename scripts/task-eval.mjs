// Owner-side, offline comparison for repeatable tasks (docs/100). Never load evaluated code.
// The owner controls the task file, the receiver and the published pins outside the worker.
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { replay } from "./outcome-replay.mjs";

function requireFact(condition, reason) {
  if (!condition) throw new Error(reason);
}
const id = x => typeof x === "string" && /^[A-Za-z0-9_.-]{1,100}$/.test(x);
const hash = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const measures = ["missing", "duplicates", "wrong", "unexpected", "falseClose"];
const costs = ["calls", "tokens", "ms", "cost"];
const planId = task => hash(["task-eval-v1", task]);

function index(items) {
  requireFact(Array.isArray(items) && items.length > 0, "Missing workload set");
  const map = new Map();
  for (const x of items) {
    requireFact(id(x?.workload) && !map.has(x.workload), "Invalid or duplicate workload");
    map.set(x.workload, x);
  }
  return map;
}

// Only these explicit fields may enter the shadow workspace. Never spread a task or expected effect.
export function inputs(task) {
  requireFact(id(task?.task) && id(task.environment) && id(task.currency), "Specify task, fixed environment and currency");
  const items = [...index(task.cases).values()].map(c => {
    requireFact(Object.hasOwn(c, "input") && c.complete === true && Array.isArray(c.expected), "Incomplete case");
    const identities = new Set();
    for (const e of c.expected) {
      const key = JSON.stringify([e?.id, e?.version]);
      requireFact(typeof e?.id === "string" && e.id.trim() && typeof e.version === "string" && e.version.trim() &&
        Object.hasOwn(e, "value") && !identities.has(key), "Invalid expected effect");
      identities.add(key);
    }
    return { workload: c.workload, input: c.input, inputId: hash([task.task, task.environment, c.workload, c.input]) };
  });
  return { task: task.task, environment: task.environment, items };
}

export function score(task, journal) {
  const bundle = inputs(task);
  requireFact(journal?.task === task.task && journal.environment === task.environment && journal.currency === task.currency &&
    id(journal.revision) && id(journal.capture), "Unmatched task, environment or capture");
  const observed = index(journal.cases);
  requireFact(observed.size === bundle.items.length, "Workload coverage differs");
  const totals = { calls: 0, tokens: 0, ms: 0, cost: 0 };
  const cases = task.cases.map((c, i) => {
    const record = observed.get(c.workload);
    requireFact(record?.inputId === bundle.items[i].inputId, "Missing workload or changed input");
    const result = replay(c, record);
    for (const key of costs) {
      if (result.totals[key] === null || totals[key] === null) totals[key] = null;
      else {
        totals[key] += result.totals[key];
        requireFact(["calls", "tokens"].includes(key) ? Number.isSafeInteger(totals[key]) : Number.isFinite(totals[key]), "Metric overflow");
      }
    }
    const { missing, duplicates, wrong, unexpected } = result.rounds.at(-1);
    return { workload: c.workload, expected: result.expected, missing, duplicates, wrong, unexpected,
      falseClose: result.falseClose, accepted: result.accepted, attempts: result.rounds.length, totals: result.totals };
  });
  return { plan: planId(task), pin: hash([planId(task), journal]), capture: journal.capture, revision: journal.revision,
    passed: cases.filter(c => c.accepted).length, total: cases.length, currency: task.currency, totals, cases };
}

export function compare(task, reference, pin, trial, follow = false) {
  const before = score(task, reference);
  requireFact(before.pin === pin, "Reference or acceptance criteria changed");
  const after = score(task, trial);
  requireFact(before.capture !== after.capture, "Need a separate capture");
  requireFact((before.revision === after.revision) === follow, "Use a new revision for a comparison and the adopted revision for a recheck");
  const regressions = [], improvements = [];
  for (const [i, next] of after.cases.entries()) {
    const previous = before.cases[i];
    for (const key of measures) {
      if (next[key] !== previous[key]) (next[key] > previous[key] ? regressions : improvements).push({ workload: next.workload, key });
    }
  }
  const delta = Object.fromEntries(costs.map(k => [k, before.totals[k] === null || after.totals[k] === null ? null : after.totals[k] - before.totals[k]]));
  const verdict = regressions.length ? "regressed" : after.passed !== after.total ? "incomplete" : improvements.length ? "improved" : "matched";
  return { verdict, regressions, improvements, delta, before, after };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const [mode, source, ...args] = process.argv.slice(2);
    const read = file => JSON.parse(readFileSync(file, "utf8"));
    const task = read(source);
    const bundle = inputs(task);
    let report;
    if (mode === "prepare" && args.length === 1) {
      writeFileSync(args[0], `${JSON.stringify(bundle)}\n`, { flag: "wx", mode: 0o600 });
      report = { plan: planId(task), cases: bundle.items.length };
    } else if (mode === "baseline" && args.length === 2) {
      requireFact(args[0] === planId(task), "Changed task");
      report = score(task, read(args[1]));
    } else if (["compare", "follow"].includes(mode) && args.length === 3) {
      report = compare(task, read(args[0]), args[1], read(args[2]), mode === "follow");
      if (report.after.passed !== report.after.total) process.exitCode = 1;
    } else throw new Error("Invalid arguments");
    console.log(JSON.stringify(report));
  } catch {
    console.error("Cannot evaluate. Check the task, pins, complete receiver records and command arguments (docs/100).");
    process.exitCode = 2;
  }
}
