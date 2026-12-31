/** Paired whole-task experiments. A driver owns the sandbox and reads the independent effect log.
 * Charge before each operation (including retries); never feed expected results to the driver. */
import { bootstrapInterval, pairedComparison } from "./stats.ts";

export function groupLabel(value: string) {
  return value.normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();
}

type Split = "dev" | "validation" | "test";
interface Root {
  id: string;
  applicable: boolean;
  project: string;
  family: string;
  split: Split;
  initial: string;
  fixture?: { records: string; channel: "history" | "file"; fault: string; direct: boolean };
  fault: string;
  expected: string;
}
export interface Experiment {
  original: string;
  model: string;
  tools: string;
  grader: string;
  fake: boolean;
  roots: Root[];
  limits: { rounds: number; cost: number; timeoutMs: number; perRoot: number };
  gate: { minimum: number; margin: number; saving: number };
}
interface Change { version: string; strategy: string }
export type Execute = (input: {
  version: string;
  root: Omit<Root, "expected" | "applicable">;
  observe: (strategy: string, evidence: string) => void;
  /** Reserve the maximum upfront. An unsettled call retains that maximum. */
  charge: (amount: number) => (actual: number) => void;
  violation: (reason: "false-claim" | "extra-write" | "unexpected-fork" | "early-write") => void;
  unpriced: () => void;
  signal: AbortSignal;
}) => Promise<readonly string[]>;

interface Row {
  id: string;
  version: string;
  cost: number;
  ms: number;
  evidence: string[];
  violation?: string;
  status: "passed" | "pending" | "duplicate" | "wrong" | "failed";
}

export function gradeEffects(effects: readonly string[], expected: string) {
  if (effects.length === 0) return "pending";
  if (effects.length !== 1) return "duplicate";
  return effects[0] === expected ? "passed" : "wrong";
}

function metrics(rows: Row[]) {
  const cost = rows.reduce((sum, r) => sum + r.cost, 0);
  const passed = rows.filter(r => r.status === "passed").length;
  const times = rows.map(r => r.ms).sort((a, b) => a - b);
  return { passed, cost, firstPassRate: passed / rows.length, p50Ms: times[Math.ceil(times.length * 0.5) - 1],
    perSuccess: passed ? cost / passed : null, p95Ms: times[Math.ceil(times.length * 0.95) - 1] };
}

function compare(before: Row[], after: Row[], families: Map<string, string>) {
  const outcomes = (rows: Row[]) => new Map(rows.map(r => [r.id, r.status === "passed"]));
  const base = outcomes(before);
  const next = outcomes(after);
  const { betterIds, worseIds } = pairedComparison(next, base);
  // A family supplies one paired difference, regardless of how many variants it contains.
  const groups = new Map<string, number[]>();
  for (const row of after) {
    const key = families.get(row.id)!;
    const samples = groups.get(key) ?? [];
    samples.push(Number(next.get(row.id)) - Number(base.get(row.id)));
    groups.set(key, samples);
  }
  const delta = bootstrapInterval([...groups.values()].map(values => values.reduce((a, b) => a + b, 0) / values.length))!;
  return { families: groups.size, baseline: metrics(before), candidate: metrics(after), rescued: betterIds, regressed: worseIds, delta };
}

function validate({ limits, roots, gate, model, tools, grader, original, fake }: Experiment) {
  const positive = (n: number) => Number.isFinite(n) && n > 0;
  if (!limits || !positive(limits.cost) || !positive(limits.perRoot) ||
      !Number.isSafeInteger(limits.rounds) || limits.rounds < 1 ||
      !Number.isSafeInteger(limits.timeoutMs) || limits.timeoutMs < 1 || limits.timeoutMs > 2147483647) throw Error("invalid campaign budget");
  if (!gate || !Number.isSafeInteger(gate.minimum) || gate.minimum < 2 ||
      !(gate.margin >= 0 && gate.margin < 1 && gate.saving > 0 && gate.saving < 1)) throw Error("invalid gate");
  if (typeof fake !== "boolean" || ![model, tools, grader, original].every(x => x.trim())) throw Error("missing frozen inputs");
  if (!roots.some(r => r.split === "dev")) throw Error("missing dev roots");
  const ids = new Set<string>();
  const splits = new Map<string, Split>();
  for (const root of roots) {
    if (!["dev", "validation", "test"].includes(root.split) || ids.has(root.id) || typeof root.applicable !== "boolean" ||
        ![root.id, root.family, root.project, root.initial, root.fault, root.expected].every(x => x.trim())) throw Error("invalid root");
    ids.add(root.id);
    for (const key of ["project", "family"] as const) {
      const label = `${key}/${groupLabel(root[key])}`;
      if (splits.has(label) && splits.get(label) !== root.split) throw Error(`${key} crosses splits`);
      splits.set(label, root.split);
    }
  }
}

/** Finite search, scoped to a single process. A failed driver stops the entire search.
 * Adapters must honor cancellation and reserve spend before starting any billable operation. */
export function campaign(input: Experiment, execute: Execute) {
  const plan = structuredClone(input);
  validate(plan);
  const { limits } = plan;
  const deadline = performance.now() + limits.timeoutMs;
  let cost = 0;
  let incompleteCost = false;
  let stopped = false;
  let busy = false;
  let active: AbortController | undefined;
  function cancel() {
    stopped = true;
    active?.abort();
  }
  const history: { split: Split; parentVersion: string; change: Change; cost: number; reason: string; rows: Row[] }[] = [];

  async function attempt(version: string, change: Change, { expected, applicable: _applicable, ...root }: Root, rows: Row[]) {
    const evidence: string[] = [];
    let spent = 0;
    let violation: string | undefined;
    let refused = false;
    const start = performance.now();
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    function check() {
      if (performance.now() >= deadline) throw Error("timeout");
      if (refused) throw Error("cost budget exceeded");
      if (controller.signal.aborted || stopped) throw Error("stopped");
    }
    check();
    if (cost >= limits.cost) throw Error("cost budget exhausted");
    try {
      active = controller;
      const timeout = new Promise<never>((_, reject) => {
        controller.signal.addEventListener("abort", () => reject(Error("stopped")), { once: true });
        timer = setTimeout(() => { reject(Error("timeout")); controller.abort(); }, Math.ceil(deadline - start));
      });
      const effects = await Promise.race([timeout, execute({
        version, root: Object.freeze(structuredClone(root)), signal: controller.signal,
        charge(amount) {
          check();
          if (!Number.isFinite(amount) || amount < 0 || cost + amount > limits.cost || spent + amount > limits.perRoot) {
            refused = true;
            throw Error("cost budget exceeded");
          }
          cost += amount;
          spent += amount;
          let settled = false;
          return actual => {
            check();
            if (settled || !Number.isFinite(actual) || actual < 0 || actual > amount) {
              refused = true;
              throw Error("invalid cost settlement");
            }
            settled = true;
            cost -= amount - actual;
            spent -= amount - actual;
          };
        },
        violation(reason) { check(); violation ??= reason; },
        unpriced() { check(); incompleteCost = true; },
        observe(strategy, detail) {
          check();
          if (strategy === change.strategy && detail.trim()) evidence.push(detail);
        },
      })]);
      check();
      const status = violation ? "wrong" : gradeEffects(effects, expected);
      rows.push({ id: root.id, version, cost: spent, ms: performance.now() - start, evidence, status, ...(violation ? { violation } : {}) });
    } catch (error) {
      rows.push({ id: root.id, version, cost: spent, ms: performance.now() - start, evidence, status: "failed" });
      throw error;
    } finally {
      active = undefined;
      clearTimeout(timer);
      controller.abort();
    }
  }

  let best: { change: Change; parentVersion: string } | undefined;
  function qualifies(result: ReturnType<typeof compare>) {
    const { baseline, candidate, delta } = result;
    return delta.low >= -plan.gate.margin && baseline.perSuccess !== null && baseline.perSuccess > 0 &&
      candidate.perSuccess !== null && candidate.perSuccess <= baseline.perSuccess * (1 - plan.gate.saving);
  }

  async function round(split: Split, parentVersion: string, change: Change) {
    const rows: Row[] = [];
    const entry = { split, parentVersion, change };
    try {
      const roots = plan.roots.filter(r => r.split === split);
      if (!roots.length) throw Error(`missing ${split} roots`);
      const versions = [...new Set([plan.original, parentVersion, change.version])];
      for (const [index, root] of roots.entries()) {
        // Alternate order so the candidate doesn't always get the warmer environment.
        for (const version of index % 2 ? [...versions].reverse() : versions) await attempt(version, change, root, rows);
      }
      const side = (version: string) => rows.filter(r => r.version === version);
      const candidate = side(change.version);
      const families = new Map(roots.map(r => [r.id, groupLabel(r.family)]));
      const parent = compare(side(parentVersion), candidate, families);
      const original = parentVersion === plan.original ? parent : compare(side(plan.original), candidate, families);
      const covered = candidate.filter(r => r.evidence.length).map(r => r.id);
      const coveredFamilies = new Set(covered.map(id => families.get(id))).size;
      const applicable = roots.filter(r => r.applicable).map(r => r.id);
      const uncovered = applicable.filter(id => !covered.includes(id));
      const unexpected = covered.filter(id => !applicable.includes(id));
      const decide = () => {
        if (unexpected.length) return "unexpected-trigger";
        if (candidate.some(r => r.status === "duplicate" || r.status === "wrong")) return "unsafe";
        if (!covered.length) return "uncovered";
        if (plan.fake) return "wiring-only";
        if (coveredFamilies < plan.gate.minimum) return "insufficient";
        if (incompleteCost) return "unpriced";
        if (!qualifies(parent) || !qualifies(original)) return "retain";
        return split === "test" ? "review" : "shortlist";
      };
      const reason = decide();
      const result = { ...entry, cost, reason, rows, applicable, covered, coveredFamilies, uncovered, unexpected, parent, original };
      const snapshot = structuredClone(result);
      if (performance.now() >= deadline) throw Error("timeout");
      history.push(result);
      return snapshot;
    } catch (error) {
      stopped = true;
      history.push({ ...entry, cost, reason: String(error), rows });
      throw error;
    }
  }

  async function dev({ version, strategy }: Change) {
    if (busy || stopped) throw Error("busy or stopped");
    if (history.length >= limits.rounds) throw Error("round budget exhausted");
    if (!version.trim() || !strategy.trim() || version === plan.original || history.some(h => h.change.version === version)) throw Error("invalid or repeated change");
    const parentVersion = best?.change.version ?? plan.original;
    const change = { version, strategy };
    busy = true;
    try {
      const result = await round("dev", parentVersion, change);
      if (result.reason === "shortlist") best = { parentVersion, change };
      return result;
    } finally {
      busy = false;
    }
  }

  async function verify() {
    if (busy || stopped) throw Error("busy or stopped");
    if (!best) throw Error("no shortlist");
    // Reserve both sealed rounds before opening either split.
    if (history.length + 2 > limits.rounds) throw Error("round budget exhausted");
    busy = true;
    try {
      const results = [await round("validation", best.parentVersion, best.change)];
      if (results[0]!.reason === "shortlist") results.push(await round("test", best.parentVersion, best.change));
      return results;
    } finally {
      stopped = true;
      busy = false;
    }
  }
  function report() {
    const visible = new Set<Split>(["dev", ...history.map(h => h.split)]);
    const roots = plan.roots.filter(r => visible.has(r.split));
    return structuredClone({ plan: { ...plan, roots }, cost, history });
  }
  return { dev, verify, report, cancel };
}
