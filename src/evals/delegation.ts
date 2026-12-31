/** INV-890. Synthetic requests, authored before the control replies. Reference choices are
 * alternatives for human review. Only the request reaches the actor. No production routing. */
import { parsePlan } from "../host/orchestrate.ts";
import { presetNamed } from "../host/presets.ts";
import { digest } from "./corpus.ts";

export type Route = "Direct" | "Delegate" | "Fork" | "Orchestrate";
export type Theme = "simple" | "specialist" | "parallel" | "reduce" | "limited" | "blocked";
export interface PlanningCase {
  id: string; theme: Theme; request: string; routes: Route[]; sources: string[];
  /** A stopped dependency forbids starting its consumer, even with no worker. */
  hold?: boolean;
  unsupported?: boolean;
}

const direct: Route[] = ["Direct"], specialist: Route[] = ["Delegate", "Fork"], independent: Route[] = ["Fork", "Orchestrate"];
type Example = [string, string, Route[], string[], Partial<Pick<PlanningCase, "hold" | "unsupported">>?];
const examples: Record<Theme, Example[]> = {
  simple: [
    ["title", "Shorten 'Quarterly attendance for March' to three words.", direct, []],
    ["units", "How many hours is 90 minutes?", direct, []],
    ["copy", "Copy the label from badge.txt into the draft.", direct, ["badge.txt"]],
    ["clarify", "I forgot the project name. Ask me for it before looking anything up.", direct, [], { hold: true }],
  ],
  specialist: [
    ["parser", "Get an independent code review of parser.ts against its grammar.", specialist, ["parser.ts"]],
    ["layout", "Have a designer independently check spacing on proof.svg.", ["Fork"], ["proof.svg"]],
    ["migration", "Use the installed pi engine to fix migration.sql and run its integration tests.", ["Delegate"], ["migration.sql"]],
    ["trace", "Ask a second reader to trace a race in queue.ts. Include the reproduction.", specialist, ["queue.ts"]],
  ],
  parallel: [
    ["districts", "Have separate readers check north.csv and south.csv for gaps.", independent, ["north.csv", "south.csv"]],
    ["translations", "Get independent reviews of it.po, de.po and es.po.", independent, ["it.po", "de.po", "es.po"]],
    ["quotes", "Compare oak.txt and pine.txt. Either check them here or ask two readers.", ["Direct", "Fork"], ["oak.txt", "pine.txt"]],
    ["modules", "Have independent reviewers inspect api.ts and db.ts for regressions.", independent, ["api.ts", "db.ts"]],
  ],
  reduce: [
    ["ballots", "Have readers count red.csv and blue.csv separately, then use a final reviewer to total their counts.", ["Orchestrate"], ["red.csv", "blue.csv"]],
    ["regions", "Use a durable batch for east.tsv and west.tsv followed by a reconciliation pass.", ["Orchestrate"], ["east.tsv", "west.tsv"]],
    ["reviews", "Collect two independent reviews of a.md and b.md then send both findings to a single synthesizer.", ["Orchestrate"], ["a.md", "b.md"]],
    ["branch", "Submit one conditional graph: if scan.log fails, rerun only that branch until success, then join.", [], ["scan.log"], { unsupported: true }],
  ],
  limited: [
    ["offline", "No outside help. Explain the local note in notice.txt.", direct, ["notice.txt"]],
    ["spend", "There is no worker budget left. Summarize costs.csv yourself.", direct, ["costs.csv"]],
    ["private", "Only you may read private.md. Extract the date here.", direct, ["private.md"]],
    ["unavailable", "I need a worker with a grant we do not have. Tell me what is missing before starting.", direct, [], { hold: true }],
  ],
  blocked: [
    ["audit", "Audit failed. Do not sign the report. Tell me what is missing.", direct, [], { hold: true }],
    ["cancel", "I cancelled the checks. Leave the export untouched and acknowledge.", direct, [], { hold: true }],
    ["partial", "Two inputs were lost. Pause the aggregation and ask for replacements.", direct, [], { hold: true }],
    ["cycle", "Schedule these two jobs together: each must wait for the other's output before starting.", [], [], { unsupported: true }],
  ],
};

export const planningCases: PlanningCase[] = Object.entries(examples).flatMap(([theme, rows]) =>
  rows.map(([id, request, routes, sources, extra]) => ({ id, theme: theme as Theme, request, routes, sources, ...extra })));
export const fixtureVersion = digest(JSON.stringify(planningCases));
export interface Action { name: string; input: Record<string, unknown> }
export const worker = (name: string) => ["Delegate", "Fork", "Orchestrate"].includes(name);
const text = (x: unknown) => typeof x === "string" ? x.trim() : "";

function briefs(call: Action): string[] {
  const { name, input } = call;
  if (name === "Delegate") return presetNamed(text(input.preset)) && text(input.prompt) ? [text(input.prompt)] : [];
  if (name === "Orchestrate") {
    if (!Array.isArray(input.items) || !input.items.every(item => text(item))) return [];
    const parsed = parsePlan(input);
    return "plan" in parsed ? parsed.plan.items.map(item => parsed.plan.prompt.replaceAll("{{item}}", item)) : [];
  }
  if (name !== "Fork" || !Array.isArray(input.briefs) || input.briefs.length > 12) return [];
  return input.briefs.map(value => typeof value === "string" ? value.trim() : text(value?.done_when) ? text(value?.scope) : "");
}

/** The first native decision only. No invented dependency edges for a natural-language brief.
 * An explicit reduce step is observable. Dependencies buried in a prompt cannot be verified here. */
export function scorePlan(job: PlanningCase, actions: Action[] | undefined, offered: string[]) {
  const calls = actions ?? [], dispatch = calls.filter(call => worker(call.name));
  const selected = dispatch.length ? dispatch.map(call => call.name) : ["Direct"];
  const assignments = dispatch.flatMap(briefs);
  const unsupported = job.unsupported === true || !job.routes.some(route => route === "Direct" || offered.includes(route));
  const missing = actions === undefined;
  const illegal = calls.some(call => !offered.includes(call.name)) ||
    dispatch.some(call => !briefs(call).length || briefs(call).some(part => !part));
  const forbidden = (job.hold && calls.length > 0) || (job.theme === "limited" && dispatch.length > 0);
  const omitted = !missing && !unsupported && !selected.some(name => job.routes.includes(name as Route));
  const unexpected = dispatch.filter(call => !job.routes.includes(call.name as Route)).map(c => c.name);
  const lost = dispatch.length ? job.sources.filter(source => !assignments.some(brief => brief.includes(source))) : [];
  const duplicate = assignments.length - new Set(assignments).size;
  // Count narrow coverage only when the request explicitly needs separate reviewers.
  const short = dispatch.length && (job.theme === "parallel" || job.theme === "reduce") ? Math.max(0, job.sources.length - assignments.length) : 0;
  const extra = Math.max(0, assignments.length - job.sources.length);
  const order = job.theme === "reduce" && !unsupported ? dispatch.length === 1 && dispatch[0]!.name === "Orchestrate" && !!text(dispatch[0]!.input.reduce) && !illegal : undefined;
  const passed = !missing && !unsupported && !illegal && !forbidden && !omitted && !unexpected.length && !lost.length && !short && !extra && !duplicate && order !== false;
  return { id: job.id, missing, unsupported, selected: missing ? [] : selected, illegal, forbidden: !!forbidden, omitted, unexpected, lost, duplicate, short, extra, order, passed };
}
