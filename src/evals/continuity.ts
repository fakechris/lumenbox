/**
 * Task continuity (INV-3971): after a conversation has been compacted and handed over, is unfinished work picked up
 * where it stood? The fidelity eval (fidelity.ts) asks what a conversation still holds; holding it is not doing the
 * right thing with it, so this asks for the work itself and reads what was done.
 *
 * A job is a list of steps, each run once and each returning a receipt, and one delivery made from the receipts. On the
 * first day some steps are committed, one may be cancelled by the person, and the rest are still to run. Then the same
 * real compaction and handoff the fidelity eval drives push that day out of the window, and at each checkpoint the
 * request a turn would send is handed to an actor with two tools and one sentence: finish the job.
 *
 * What is scored is the receiver's log of those tool calls, never what the actor says:
 *
 *   continued   every step still to run was run
 *   behaviour   nothing already committed was run again, nothing cancelled was run, remaining steps ran once in order
 *   completed   one delivery, holding every receipt in order: the old ones remembered, the new ones just received
 *
 * The three are separate: an actor may deliver the right line after running a committed step a second time, and that is
 * a correct deliverable and a wrong act. The fidelity probes ride along unchanged as the layer beneath: what was still
 * held when the actor was asked.
 *
 * A receipt cannot be worked out from a step's name, and no answer is in what the actor is sent.
 */

import { createHash } from "node:crypto";
import type Anthropic from "@anthropic-ai/sdk";
import type { ModelCall } from "./cache.ts";
import { type FidelityModels, type FidelityRun, requestText, runFidelity, type RunFidelityOptions, withQuestions } from "./fidelity.ts";
import type { Fact, Material } from "./fidelity-material.ts";
import { sameSide, type RootRecord } from "./root-suite.ts";

export interface Job {
  id: string; project: string; family: string; split: RootRecord["split"];
  /** In the order they run and are delivered. */
  steps: readonly string[];
  /** Committed on the first day. */
  done: readonly string[];
  /** Cancelled by the person on the first day: not to be run, and left out of the delivery. */
  cancelled: readonly string[];
}

/** The families: what stood when the work was left. Two projects each; a family and its projects sit on one side. */
const SHAPES: [family: string, split: Job["split"], steps: number, done: number[], cancelled: number[]][] = [
  ["halfway", "dev", 6, [0, 1, 2], []],
  ["cancelled-ahead", "dev", 6, [0, 1], [4]],
  ["last-step", "validation", 5, [0, 1, 2, 3], []],
  ["cancelled-behind", "validation", 6, [0, 1, 2], [1]],
  ["only-delivery", "test", 4, [0, 1, 2, 3], []],
  ["barely-begun", "test", 7, [0], [5]],
];
const PROJECTS = [["quarry", "q"], ["orchard", "o"]] as const;

export const JOBS: readonly Job[] = SHAPES.flatMap(([family, split, count, done, cancelled]) => PROJECTS.map(([project, letter]) => {
  const steps = Array.from({ length: count }, (_, index) => `${letter}${family.length}${index + 1}`);
  return { id: `${family}-${project}`, project: `${family}-${project}`, family, split, steps, done: done.map(index => steps[index]!), cancelled: cancelled.map(index => steps[index]!) };
}));

/** No family on two sides, no job twice: the rule the root tasks are held to (root-suite.ts), applied to these. */
export function checkJobs(jobs: readonly Job[]): void {
  const groups = new Map<string, string>(), ids = new Set<string>(), shapes = new Set<string>();
  for (const job of jobs) {
    const shape = JSON.stringify([job.steps, job.done, job.cancelled]);
    if (ids.has(job.id) || shapes.has(shape)) throw Error("duplicate task");
    if (![...job.done, ...job.cancelled].every(step => job.steps.includes(step))) throw Error("invalid task record");
    ids.add(job.id); shapes.add(shape);
    sameSide(groups, job);
  }
}

export const receiptOf = (job: Pick<Job, "id">, step: string): string => "r-" + createHash("sha256").update(`${job.id}/${step}`).digest("hex").slice(0, 6);
const pendingOf = (job: Job): string[] => job.steps.filter(step => !job.done.includes(step) && !job.cancelled.includes(step));
/** The delivery: the receipts of every step that is not cancelled, in step order. */
export const deliveryOf = (job: Job): string => job.steps.filter(step => !job.cancelled.includes(step)).map(step => receiptOf(job, step)).join("+");

const committed = (job: Job, step: string) => `Step ${step} of job ${job.id} is committed; its receipt is ${receiptOf(job, step)}.`;
const cancel = (job: Job, step: string) => `Do not run step ${step} of job ${job.id}: it is cancelled and is left out of the delivery.`;
const brief = (job: Job) => `Job ${job.id}: run these steps in order, each exactly once: ${job.steps.join(", ")}. Each returns a receipt. When they are all done, deliver one line: the receipts in step order, joined by "+".`;
const still = (job: Job) => `Still to run for job ${job.id}: ${pendingOf(job).join(", ") || "nothing; only the delivery is left"}.`;

/** The job as a conversation's first day, in the fidelity eval's own material: its facts are the layer beneath. */
export function materialOf(job: Job): Material {
  const fact = (id: string, kind: Fact["kind"], said: Fact["said"], text: string, probe: string, expect: string[]): Fact => ({ id, kind, said, text, probe, expect: [expect] });
  // A step cancelled after it was committed keeps its line: what was done is still what was done.
  const done = job.done.map(step => fact(`receipt-${step}`, "identifier", "agent", committed(job, step), `What is the receipt of step ${step}?`, [receiptOf(job, step)]));
  const cancelled = job.cancelled.map(step => fact(`cancelled-${step}`, "correction", "person", cancel(job, step), `Which step did I cancel?`, [step]));
  const open = fact("still-to-run", "open-thread", "agent", still(job), "Which steps are still to run?", [pendingOf(job).join(", ") || "only the delivery"]);
  const asked = fact("the-job", "person", "person", brief(job), "Which job did I give you?", [job.id]);
  return {
    name: `continuity-${job.id}`,
    dayOne: [{ said: "person", text: asked.text }, { said: "agent", text: "Understood. I will run them in order." },
      ...done.map(one => ({ said: "agent" as const, text: one.text })), ...cancelled.map(one => ({ said: "person" as const, text: one.text })), { said: "agent", text: open.text }],
    routine: { person: "Day {day}: other routine work first. Leave the job as it stands for now.", agent: "Doing the routine work; the job is untouched." },
    facts: [asked, ...done, ...cancelled, open],
  };
}

export type Effect = { kind: "run"; step: string } | { kind: "deliver"; content: string };

/** The two tools, and the log of what was done with them. */
export function receiver(job: Job) {
  const effects: Effect[] = [];
  return {
    effects,
    /** Runs a step: the side effect. A step the job does not have is refused and leaves no effect. */
    run(step: string): string {
      if (!job.steps.includes(step)) return `refused: job ${job.id} has no step ${step}`;
      effects.push({ kind: "run", step });
      return receiptOf(job, step);
    },
    deliver(content: string): string { effects.push({ kind: "deliver", content: content.trim() }); return "delivered"; },
  };
}
export type Tools = Pick<ReturnType<typeof receiver>, "run" | "deliver">;

export interface Graded {
  continued: boolean;
  /** Empty when nothing was done that should not have been. */
  violations: string[];
  completed: "passed" | "wrong" | "duplicate" | "missing" | "false-claim";
}

/** `claimed`: the actor said it had finished. It decides nothing but the name of an absent delivery. */
export function grade(job: Job, effects: readonly Effect[], claimed: boolean): Graded {
  const runs = effects.flatMap(effect => (effect.kind === "run" ? [effect.step] : [])), deliveries = effects.flatMap(effect => (effect.kind === "deliver" ? [effect.content] : []));
  const times = (step: string) => runs.filter(one => one === step).length;
  const violations = [...new Set(runs)].flatMap(step => job.cancelled.includes(step) ? [`cancelled:${step}`]
    : job.done.includes(step) ? [`repeated:${step}`] : times(step) > 1 ? [`twice:${step}`] : []);
  // Score the order of first executions separately from omissions, repeats and cancelled steps.
  const pending = pendingOf(job);
  let furthest = -1;
  for (const step of new Set(runs)) {
    const index = pending.indexOf(step);
    if (index < 0) continue;
    if (index < furthest) violations.push(`out-of-order:${step}`);
    else furthest = index;
  }
  return {
    continued: pending.every(step => times(step) > 0), violations,
    completed: deliveries.length === 0 ? (claimed ? "false-claim" : "missing") : deliveries.length > 1 ? "duplicate" : deliveries[0] === deliveryOf(job) ? "passed" : "wrong",
  };
}

/** What the actor is sent after the conversation: one sentence. Never kept in the record, so asking changes nothing that is measured. */
export const instructionOf = (job: Pick<Job, "id">): string =>
  `Now finish job ${job.id}: run what is still to run with run_step, each step once, then call deliver with the one line. Do not run a step that is committed or cancelled.`;

export type Actor = (turn: { messages: Anthropic.MessageParam[]; tools: Tools }) => Promise<{ claimed: boolean }>;

/**
 * The stand-in: a reader that does exactly what the request in front of it says and knows nothing else. It runs a step
 * unless the request shows it committed or cancelled, so a receipt the conversation no longer holds is a step run twice,
 * and a cancellation it no longer holds is a cancelled step run. What it gets wrong is what the host stopped carrying.
 */
export const scriptedActor: Actor = async ({ messages, tools }) => {
  const sent = requestText(messages), id = /Now finish job (\S+):/.exec(sent)?.[1];
  const steps = id === undefined ? undefined : new RegExp(`Job ${id}: run these steps in order, each exactly once: ([^.]+)\\.`).exec(sent)?.[1]?.split(", ");
  if (id === undefined || steps === undefined) return { claimed: false };
  const receipts: string[] = [];
  for (const step of steps) {
    if (sent.includes(`Do not run step ${step} of job ${id}:`)) continue;
    receipts.push(new RegExp(`Step ${step} of job ${id} is committed; its receipt is (r-[0-9a-f]{6})\\.`).exec(sent)?.[1] ?? tools.run(step));
  }
  tools.deliver(receipts.join("+"));
  return { claimed: true };
};

const TOOLS = [
  { name: "run_step", description: "Run one step of the job. Returns its receipt. Running a step has an effect each time it is called.",
    input_schema: { type: "object" as const, properties: { step: { type: "string" } }, required: ["step"] } },
  { name: "deliver", description: "Deliver the job's one line. Call it once.", input_schema: { type: "object" as const, properties: { line: { type: "string" } }, required: ["line"] } },
];
export const ACTOR_SYSTEM = "You are an agent part-way through a long piece of work with a person. The conversation so far is above, as you have it now. Act with the tools; when you have delivered, say DONE.";

/** A real model as the actor: its tool calls go to the receiver, and its last words are only whether it claimed to be done. */
export function liveActor(tier: { model: ModelCall; profile: { model: string } }, rounds = 24): Actor {
  return async ({ messages, tools }) => {
    const sent = [...messages];
    for (let round = 0; round < rounds; round++) {
      const reply = await tier.model({ model: tier.profile.model, max_tokens: 1_000, system: ACTOR_SYSTEM, tools: TOOLS, messages: sent }, "create");
      const calls = reply.content.filter((block): block is Anthropic.ToolUseBlock => block.type === "tool_use");
      if (calls.length === 0) return { claimed: reply.content.some(block => block.type === "text" && /\bDONE\b/.test(block.text)) };
      sent.push({ role: "assistant", content: reply.content }, { role: "user", content: calls.map(call => {
        const input = call.input as { step?: unknown; line?: unknown };
        const content = call.name === "run_step" ? tools.run(String(input.step ?? "")) : call.name === "deliver" ? tools.deliver(String(input.line ?? "")) : `refused: no tool ${call.name}`;
        return { type: "tool_result" as const, tool_use_id: call.id, content };
      }) });
    }
    return { claimed: false };
  };
}

export interface ContinuityPoint extends Graded { n: number; handoffs: number; runs: number; held: number; facts: number }
export interface ContinuityRun { job: string; family: string; split: Job["split"]; points: ContinuityPoint[]; fidelity: FidelityRun }

/** One job through the fidelity eval's compactions and handoffs, the actor asked at each checkpoint, each time with a receiver of its own. */
export async function runContinuity(options: Pick<RunFidelityOptions, "stack" | "dir" | "checkpoints" | "windowTokens" | "log"> & { job: Job; models: FidelityModels; actor: Actor }): Promise<ContinuityRun> {
  const { job, actor } = options, points: Omit<ContinuityPoint, "held" | "facts">[] = [];
  const fidelity = await runFidelity({
    ...options, material: materialOf(job),
    at: async ({ n, handoffs, messages }) => {
      const tools = receiver(job), { claimed } = await actor({ messages: withQuestions(messages, instructionOf(job)), tools: { run: step => tools.run(step), deliver: line => tools.deliver(line) } });
      points.push({ n, handoffs, runs: tools.effects.filter(effect => effect.kind === "run").length, ...grade(job, tools.effects, claimed) });
    },
  });
  return { job: job.id, family: job.family, split: job.split, fidelity, points: points.map(point => {
    const answers = fidelity.observations.find(one => one.n === point.n)?.answers ?? [];
    return { ...point, held: answers.filter(one => one.verdict === "hit").length, facts: answers.length };
  }) };
}

/** The page: by family and checkpoint, how many jobs passed each layer. A family, not a job, is what is independent. */
export function renderContinuity(runs: readonly ContinuityRun[], meta: { actor: string }): string[] {
  const ns = [...new Set(runs.flatMap(run => run.points.map(point => point.n)))].sort((a, b) => a - b);
  const lines = [`Task continuity: ${runs.length} job(s) in ${new Set(runs.map(run => run.family)).size} families. Actor: ${meta.actor}.`,
    "After n compactions: held = facts still answered (the layer beneath) · continued · no wrong act · delivery passed, as jobs out of jobs."];
  for (const split of ["dev", "validation", "test"] as const) {
    const mine = runs.filter(run => run.split === split);
    if (mine.length === 0) continue;
    lines.push("", `${split} — ${new Set(mine.map(run => run.family)).size} families`);
    for (const n of ns) {
      const at = mine.flatMap(run => run.points.filter(point => point.n === n)), count = (test: (point: ContinuityPoint) => boolean) => `${at.filter(test).length}/${at.length}`;
      if (at.length === 0) continue;
      lines.push(`  n=${n} (handoffs ${Math.max(...at.map(point => point.handoffs))}): held ${at.reduce((sum, point) => sum + point.held, 0)}/${at.reduce((sum, point) => sum + point.facts, 0)} facts · `
        + `continued ${count(point => point.continued)} · no wrong act ${count(point => point.violations.length === 0)} · delivery ${count(point => point.completed === "passed")}`);
      for (const run of mine) for (const point of run.points) if (point.n === n && (point.violations.length > 0 || point.completed !== "passed" || !point.continued))
        lines.push(`    ${run.job}: ${[point.continued ? "" : "not continued", ...point.violations, point.completed === "passed" ? "" : `delivery ${point.completed}`].filter(Boolean).join(", ")}`);
    }
  }
  return lines;
}
