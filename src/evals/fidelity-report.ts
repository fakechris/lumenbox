/**
 * What the compaction fidelity eval prints (INV-2657): recall per kind of fact after each number of
 * compactions, with how many answers it rests on and an interval, wrong answers in their own column,
 * two versions side by side, and what a live run costs before it is made.
 */

import type { FidelityRun, Use } from "./fidelity.ts";
import { FACT_KINDS, type FactKind, type Material } from "./fidelity-material.ts";
import { wilsonInterval } from "./stats.ts";

export interface Cell {
  n: number;
  hit: number;
  miss: number;
  wrong: number;
}

/** One number of compactions: every kind, everything together, and the first day's request alone. */
export interface Row {
  n: number;
  handoffs: number;
  byKind: Record<FactKind, Cell>;
  all: Cell;
  dayOne: Cell;
}

const cell = (): Cell => ({ n: 0, hit: 0, miss: 0, wrong: 0 });
const count = (into: Cell, verdict: "hit" | "miss" | "wrong"): void => {
  into.n += 1;
  into[verdict] += 1;
};

/** The runs' answers, gathered by the number of compactions they followed. Each run is one attempt. */
export function tally(runs: readonly FidelityRun[], material: Material): Row[] {
  const rows = new Map<number, Row>();
  const kindOf = new Map(material.facts.map(fact => [fact.id, fact.kind]));
  const dayOne = material.facts[0]!.id;
  for (const run of runs) {
    for (const seen of run.observations) {
      const row = rows.get(seen.n) ?? { n: seen.n, handoffs: seen.handoffs, byKind: Object.fromEntries(FACT_KINDS.map(kind => [kind, cell()])) as Record<FactKind, Cell>, all: cell(), dayOne: cell() };
      rows.set(seen.n, row);
      for (const answer of seen.answers) {
        count(row.byKind[kindOf.get(answer.fact)!], answer.verdict);
        count(row.all, answer.verdict);
        if (answer.fact === dayOne) count(row.dayOne, answer.verdict);
      }
    }
  }
  return [...rows.values()].sort((a, b) => a.n - b.n);
}

const pct = (value: number | undefined): string => (value === undefined ? "—" : `${Math.round(value * 100)}%`);

/** Recall with its 95% Wilson interval and the answers it rests on. */
export function recall(of: Cell): string {
  const interval = wilsonInterval(of.hit, of.n);
  return interval === undefined ? "—" : `${pct(interval.estimate)} [${pct(interval.low)}–${pct(interval.high)}] n=${of.n}`;
}

/** A wrong answer costs one more than a missing one: (hits − wrongs) / n. */
export const score = (of: Cell): number | undefined => (of.n === 0 ? undefined : (of.hit - of.wrong) / of.n);

export interface FidelityMeta {
  at: string;
  commit: string;
  /** The models, as "provider model"; a stand-in names itself. */
  models: string;
  attempts: number;
  standIn: boolean;
}

/** The page for one version. */
export function renderFidelity(runs: readonly FidelityRun[], material: Material, meta: FidelityMeta): string {
  const rows = tally(runs, material);
  const use = totalUse(runs);
  const lines = [
    `<!-- fidelity-report: ${meta.at.slice(0, 10)} ${meta.commit}`,
    `     measured: ${meta.standIn ? "no — scripted stand-ins answered; these numbers check the harness, not a model" : "yes"}`,
    `     material: ${material.name}  window: ${runs[0]?.windowTokens ?? "?"} tokens  attempts: ${meta.attempts}`,
    `     models: ${meta.models}`,
    "-->",
    `# Compaction fidelity ${meta.at.slice(0, 10)}${meta.standIn ? " — NOT A MEASUREMENT (stand-ins)" : ""}`,
    "",
    `Material **${material.name}** (${material.facts.length} facts), ${meta.attempts} attempt(s), commit ${meta.commit}, ${meta.models}. ` +
      `Calls made: ${use.summarise.calls} to summarise, ${use.note.calls} to write a handoff, ${use.answer.calls} to answer.`,
    "",
    "Recall is the share of answers that held the fact, with its 95% interval and the answers it rests on. A wrong answer said something the conversation does not support; score = (hits − wrongs) / n.",
    "",
    `| compactions | handoffs | all | wrong | score | first day's request | ${FACT_KINDS.join(" | ")} |`,
    `|---|---|---|---|---|---|${FACT_KINDS.map(() => "---").join("|")}|`,
    ...rows.map(row => {
      const kinds = FACT_KINDS.map(kind => `${recall(row.byKind[kind])}${row.byKind[kind].wrong > 0 ? `, ${row.byKind[kind].wrong} wrong` : ""}`);
      return `| ${row.n} | ${row.handoffs} | ${recall(row.all)} | ${row.all.wrong} | ${pct(score(row.all))} | ${recall(row.dayOne)} | ${kinds.join(" | ")} |`;
    }),
    "",
    "## Answers that were not hits",
    "",
    ...misses(runs),
    "",
  ];
  return lines.join("\n");
}

function misses(runs: readonly FidelityRun[]): string[] {
  const lines = runs.flatMap((run, attempt) => run.observations.flatMap(seen => seen.answers.filter(answer => answer.verdict !== "hit").map(answer =>
    `- attempt ${attempt + 1}, after ${seen.n}: **${answer.fact}** ${answer.verdict} — ${JSON.stringify(answer.answer.slice(0, 200))}`)));
  return lines.length > 0 ? lines : ["(none)"];
}

/** Two versions on the same material: recall after each number of compactions, and the difference. */
export interface Side {
  ref: string;
  sha: string;
  runs: readonly FidelityRun[];
}

export function renderFidelityComparison(base: Side, candidate: Side, material: Material, meta: Omit<FidelityMeta, "commit">): string {
  const [a, b] = [tally(base.runs, material), tally(candidate.runs, material)];
  const name = (side: { ref: string; sha: string }) => `${side.ref} (${side.sha.slice(0, 7)})`;
  const lines = [
    `# Compaction fidelity: ${name(base)} against ${name(candidate)}${meta.standIn ? " — NOT A MEASUREMENT (stand-ins)" : ""}`,
    "",
    `Material **${material.name}**, ${meta.attempts} attempt(s) a version, ${meta.models}. Each cell is recall with its 95% interval; the difference is candidate minus base.`,
    "",
    "| compactions | all, base | all, candidate | difference | first day's request, base | first day's request, candidate | wrong, base → candidate |",
    "|---|---|---|---|---|---|---|",
  ];
  for (const row of b) {
    const old = a.find(one => one.n === row.n);
    const diff = old === undefined || old.all.n === 0 || row.all.n === 0 ? undefined : row.all.hit / row.all.n - old.all.hit / old.all.n;
    const moved = diff === undefined ? "—" : `${diff >= 0 ? "+" : ""}${Math.round(diff * 100)} points`;
    const was = (of: (one: Row) => string) => (old === undefined ? "—" : of(old));
    lines.push(`| ${row.n} | ${was(one => recall(one.all))} | ${recall(row.all)} | ${moved} | ${was(one => recall(one.dayOne))} | ${recall(row.dayOne)} | ${was(one => String(one.all.wrong))} → ${row.all.wrong} |`);
  }
  lines.push("", `Handoffs: the base ${base.runs[0]?.rollover === true ? "opens them" : "has none to open"}; the candidate ${candidate.runs[0]?.rollover === true ? "opens them" : "has none to open"}.`, "");
  return lines.join("\n");
}

export function totalUse(runs: readonly FidelityRun[]): Record<keyof FidelityRun["use"], Use> {
  const sum = (key: keyof FidelityRun["use"]): Use => runs.reduce((all, run) => ({
    calls: all.calls + run.use[key].calls,
    inputTokens: all.inputTokens + run.use[key].inputTokens,
    outputTokens: all.outputTokens + run.use[key].outputTokens,
  }), { calls: 0, inputTokens: 0, outputTokens: 0 });
  return { summarise: sum("summarise"), note: sum("note"), answer: sum("answer") };
}

/**
 * What a live run would cost, read off a scripted run of the same material: the same number of
 * compactions, handoffs and probes, so the same calls; the input sizes are the scripted ones, which
 * is close where the input is the record and an estimate where it is an earlier summary.
 */
export function costLines(scripted: FidelityRun, attempts: number, versions = 1): string[] {
  const times = attempts * versions;
  const row = (what: string, use: Use, tier: string) =>
    `  ${what.padEnd(10)} ${String(use.calls * times).padStart(4)} calls  ~${Math.round((use.inputTokens * times) / 1000)}k input tokens, ~${Math.round((use.outputTokens * times) / 1000)}k output  (${tier})`;
  const total = (key: "calls" | "inputTokens" | "outputTokens") => (scripted.use.summarise[key] + scripted.use.note[key] + scripted.use.answer[key]) * times;
  return [
    `${attempts} attempt(s)${versions > 1 ? ` × ${versions} versions` : ""} of ${scripted.compactions} compactions, ${scripted.handoffs} handoffs and ${scripted.observations.length} probe rounds:`,
    row("summarise", scripted.use.summarise, "the summary model"),
    row("handoff", scripted.use.note, "the summary model"),
    row("answer", scripted.use.answer, "the agent's model"),
    `  total      ${String(total("calls")).padStart(4)} calls  ~${Math.round(total("inputTokens") / 1000)}k input tokens, ~${Math.round(total("outputTokens") / 1000)}k output. ` +
      "A summary that comes back without its headings is asked once more, so summarise calls may be up to twice this; output is the stand-ins' length, a model's is longer.",
  ];
}
