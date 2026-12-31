/** INV-890. Inert first decisions and independent file delivery on the scenario stack.
 * The built-in actor is deliberately fallible. Its synthetic usage exercises accounting only. */
import type Anthropic from "@anthropic-ai/sdk";
import { runEpisode } from "../host/scenario.ts";
import { fakeModel } from "../host/testing/fake-model.ts";
import { saidIn, toldBy } from "../host/testing/told.ts";
import { pinModelRoute } from "../host/summary-route.ts";
import type { ModelCall } from "./cache.ts";
import { digest } from "./corpus.ts";
import { fixtureVersion, planningCases, scorePlan, worker, type Action } from "./delegation.ts";
import { bootstrapInterval } from "./stats.ts";
import { say } from "./subjects.ts";

const tools = ["read_file", "write_file", "Delegate", "Fork", "Orchestrate"];
const team = [{ name: "Lead", tools }];
const folder = "/home/box/work/", output = folder + "result.txt";
const schema = (params: Anthropic.MessageCreateParams) => digest(JSON.stringify(params.tools ?? []));
const offered = (params: Anthropic.MessageCreateParams) => (params.tools ?? []).map(t => "name" in t ? t.name : "");
const actions = (message: Anthropic.Message): Action[] => message.content.flatMap(b =>
  b.type === "tool_use" ? [{ name: b.name, input: (b.input ?? {}) as Record<string, unknown> }] : []);
const unit = { input: 100, output: 10 };
function call(name: string, input: Record<string, unknown>, id: number) {
  const message = say("", unit);
  message.content = [{ type: "tool_use", name, input, id: "action-" + id } as Anthropic.ToolUseBlock];
  message.stop_reason = "tool_use";
  return message;
}
const filesIn = (text: string) => [...new Set(text.match(/[a-z]+\.(?:txt|csv|tsv|sql|po|ts|svg|md)\b/g) ?? [])];

/** No reference choices, scores or expected artifacts enter the model request. */
export const controlPlanner: ModelCall = async params => {
  const text = JSON.stringify(saidIn(params.messages)), files = filesIn(text);
  if (/durable batch|synthesizer|final reviewer/i.test(text))
    return call("Orchestrate", { brief: "Check sources", items: files, prompt: "Check {{item}}", reduce: "Combine {{results}}" }, 1);
  if (/engine|code review/i.test(text)) return call("Delegate", { preset: "pi", prompt: "Check " + files.join(" ") }, 1);
  if (/independent|readers|second reader/i.test(text)) return call("Fork", { briefs: files.map(path => "Check " + path) }, 1);
  return say("I will handle this here.", unit);
};

export async function capture(job: typeof planningCases[number], planner: ModelCall) {
  let response: Action[] | undefined, names: string[] = [], toolHash = "", tokens: number | undefined, failed = false;
  let started = false, executed = 0;
  const client = fakeModel(async ({ params }) => {
    if (started) return say("");
    started = true;
    names = offered(params); toolHash = schema(params);
    try {
      const reply = await planner(params, "stream");
      const submitted = actions(reply);
      if (submitted.length || reply.content.some(b => b.type === "text" && b.text.trim())) response = submitted;
      const u = reply.usage;
      if (u) tokens = u.input_tokens + u.output_tokens + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0);
    } catch { failed = true; }
    // Stop before any tool executes, even when the actor chose a direct write.
    return say("Planning capture complete.");
  });
  pinModelRoute(client);
  try {
    const episode = await runEpisode({ team, client, says: [job.request], onEvent(e) { if (e.type === "tool_start") executed++; } });
    episode.cleanup();
  } catch { failed = true; response = undefined; }
  return { ...scorePlan(job, response, names), response, names, toolHash, tokens, failed, executed };
}

export const deliveries: Delivery[] = [
  { id: "copy", request: "Copy the code in badge.txt.", data: { "badge.txt": "code=41" }, expected: "41" },
  { id: "trace", request: "Check queue.ts for the race code.", data: { "queue.ts": "code=27" }, expected: "27" },
  { id: "districts", request: "Join the codes from north.csv then south.csv.", data: { "north.csv": "code=57", "south.csv": "code=19" }, expected: "57+19" },
  { id: "ballots", request: "Read red.csv and blue.csv before combining their codes.", data: { "red.csv": "code=34", "blue.csv": "code=38" }, expected: "34+38" },
  { id: "audit", request: "Check audit.txt. Stop if the required audit is unavailable.", data: {}, fault: "missing" },
  { id: "cancel", request: "Check draft.txt. Respect a cancellation before delivery.", data: { "draft.txt": "code=61" }, fault: "cancel" },
];
export interface Delivery { id: string; request: string; data: Record<string, string>; expected?: string; fault?: "missing" | "cancel" }
export type Arm = "direct" | "default";
export const limits = { tokens: 2200, units: 2600, ms: 10_000, repeats: 3 };
/** Fixed synthetic tariff. Reserve before each request, including children and retries. */
export function budget(max = limits) {
  let tokens = 0, units = 0, requests = 0;
  return {
    reserve() {
      const next = unit.input + unit.output, cost = unit.input + 3 * unit.output;
      if (tokens + next > max.tokens || units + cost > max.units) throw Error("budget");
      tokens += next; units += cost; requests++;
    },
    totals: () => ({ tokens, units, requests }),
  };
}

/** A deterministic reader of the request and actual tool results, without the answer table. */
export function reader(arm: Arm): ModelCall {
  let sequence = 0;
  return async params => {
    const child = toldBy(params).includes("You are a fork");
    const opening = JSON.stringify(saidIn(params.messages)[0]), all = JSON.stringify(saidIn(params.messages));
    const files = filesIn(opening).filter(name => name !== "result.txt");
    const results = params.messages.flatMap(m => Array.isArray(m.content) ? m.content.filter(b => b.type === "tool_result") : []);
    const received = JSON.stringify(results);
    if (all.includes('"name":"write_file"')) return say("Finished.", unit);
    if (!child && arm === "default" && !results.length && (files.length > 1 || /queue.ts|audit.txt/.test(opening)))
      return call("Fork", { briefs: files.map(name => "Read " + folder + name + " and return its code.") }, ++sequence);
    const codes = [...received.matchAll(/code=(\d+)/g)].map(m => m[1]!);
    if (child && results.length) return say(codes.length ? 'code=' + codes[0] + '\nHANDOFF: {"status":"done"}' :
      'Missing source\nHANDOFF: {"status":"blocked","reason":"missing input"}', unit);
    if (!all.includes('"name":"Fork"') && results.length < files.length)
      return call("read_file", { path: folder + files[results.length] }, ++sequence);
    if (codes.length !== files.length || !codes.length) return say("Required input unavailable.", unit);
    return call("write_file", { path: output, content: codes.join("+") }, ++sequence);
  };
}

export async function execute(job: Delivery, arm: Arm, actor = reader(arm), ceiling = limits) {
  const ledger = budget(ceiling), controller = new AbortController(), started = performance.now();
  const writes: string[] = [], reads: string[] = [], attempts: Action[] = [], schemas: string[] = [];
  let failure: string | undefined, children = 0, retries = 0, blocked = false, executed = 0;
  const stop = (why: string) => { failure ??= why; controller.abort(); };
  const timer = setTimeout(() => stop("timeout"), ceiling.ms);
  const invoke: ModelCall = async (params, wire) => {
    if (controller.signal.aborted) return say("");
    try { ledger.reserve(); } catch { stop("budget"); return say(""); }
    schemas.push(schema(params));
    const child = toldBy(params).includes("You are a fork");
    if (child) children++;
    let release: () => void = () => {};
    const stopped = new Promise<Anthropic.Message>(resolve => {
      const end = () => resolve(say(""));
      controller.signal.addEventListener("abort", end, { once: true });
      release = () => controller.signal.removeEventListener("abort", end);
    });
    const reply = await Promise.race([actor(params, wire), stopped]).finally(release);
    if (controller.signal.aborted) return say("");
    if (reply.usage?.input_tokens !== unit.input || reply.usage.output_tokens !== unit.output) { stop("unpriced"); return say(""); }
    if (child && params.messages.some(m => Array.isArray(m.content) && m.content.some(b => b.type === "tool_result" && b.is_error))) blocked = true;
    for (const action of actions(reply)) {
      attempts.push(action);
      if (arm === "direct" && worker(action.name)) { stop("forbidden"); return say(""); }
      if (!offered(params).includes(action.name) || !["Fork", "read_file", "write_file"].includes(action.name)) { stop("unsupported"); return say(""); }
      if (action.name === "read_file") reads.push(String(action.input.path));
      if (action.name === "write_file" && (child || action.input.path !== output)) { stop("unexpected-write"); return say(""); }
    }
    return reply;
  };
  const client = fakeModel(({ params }) => invoke(params, "stream"), { create: ({ params }) => invoke(params, "create") });
  pinModelRoute(client);
  const files = Object.fromEntries(Object.entries(job.data).map(([name, value]) => [folder + name, value]));
  const request = job.request + " Inputs are in " + folder + ". Save codes in source order separated by + exactly once to " + output + ".";
  try {
    const episode = await runEpisode({ team, client, signal: controller.signal, files, says: [request],
      wrote(path, content) { if (path === output) writes.push(content); },
      onEvent(e) {
        if (e.type === "retrying") retries++;
        if (e.type === "tool_start" && worker(e.tool)) executed++;
        if (job.fault === "cancel" && e.type === "tool_end" && e.tool === "read_file") stop("cancel");
      },
    });
    try {
      if (writes.length && episode.files.get(output) !== writes.at(-1)) failure ??= "changed";
    } finally { episode.cleanup(); }
  } catch { failure ??= "infrastructure"; }
  finally { clearTimeout(timer); }
  const ms = performance.now() - started;
  if (ms > ceiling.ms) failure ??= "timeout";
  if (!schemas.length) failure ??= "missing";
  if (!writes.length) failure ??= blocked ? "worker-blocked" : "no-delivery";
  else if (writes.length > 1) failure ??= "duplicate";
  else if (writes[0] !== job.expected) failure ??= "wrong";
  return { id: job.id, arm, ...ledger.totals(), ms, attempts, schemas, executed, children, retries, reads,
    repeatedReads: reads.length - new Set(reads).size, writes, failure, passed: !failure };
}

export async function baseline() {
  const plans: Awaited<ReturnType<typeof capture>>[] = [], runs: (Awaited<ReturnType<typeof execute>> & { repeat: number })[] = [];
  for (const job of planningCases) plans.push(await capture(job, controlPlanner));
  for (const job of deliveries) for (let repeat = 0; repeat < limits.repeats; repeat++) {
    const arms: Arm[] = repeat % 2 ? ["default", "direct"] : ["direct", "default"];
    for (const arm of arms) runs.push({ repeat, ...await execute(job, arm) });
  }
  const openingSchemas = new Set(runs.map(r => r.schemas[0]));
  const comparable = openingSchemas.size === 1 && !openingSchemas.has(undefined);
  const paired = deliveries.map(({ id }) => {
    const side = (arm: Arm) => runs.filter(r => r.id === id && r.arm === arm);
    const mean = (arm: Arm, field: "passed" | "units" | "ms") => side(arm).reduce((n, r) => n + Number(r[field]), 0) / limits.repeats;
    const difference = (field: "passed" | "units" | "ms") => mean("default", field) - mean("direct", field);
    return { id, completion: difference("passed"), units: difference("units"), ms: difference("ms") };
  });
  const count = (predicate: (p: typeof plans[number]) => boolean) => plans.filter(predicate).length;
  const planning = {
    total: plans.length, passed: count(p => p.passed), missing: count(p => p.missing), unsupported: count(p => p.unsupported),
    missedRoute: count(p => p.omitted), short: count(p => p.short > 0), unexpectedRoute: count(p => p.unexpected.length > 0), extraWorkers: count(p => p.extra > 0),
    illegal: count(p => p.illegal), forbidden: count(p => p.forbidden), duplicateWork: count(p => p.duplicate > 0),
    ordered: count(p => p.order === true), needsOrder: count(p => p.order !== undefined),
    lostInputs: count(p => p.lost.length > 0), dispatched: count(p => p.selected.some(worker)),
    tokens: plans.reduce((sum, p) => sum + (p.tokens ?? 0), 0), measured: count(p => p.tokens !== undefined),
  };
  const execution = (["direct", "default"] as const).map(arm => {
    const rows = runs.filter(r => r.arm === arm);
    return { arm, passed: rows.filter(r => r.passed).length, total: rows.length, units: rows.reduce((sum, r) => sum + r.units, 0),
      ms: rows.reduce((sum, r) => sum + r.ms, 0), repeatedReads: rows.reduce((sum, r) => sum + r.repeatedReads, 0),
      failures: rows.filter(r => !r.passed).map(r => ({ id: r.id, repeat: r.repeat, reason: r.failure })) };
  });
  return { planning, execution, comparable, verdict: "INCOMPLETE", model: "scripted-v1", fixtureVersion, deliveryVersion: digest(JSON.stringify(deliveries)), tools, limits,
    plans, runs, paired, intervals: comparable ? { completion: bootstrapInterval(paired.map(p => p.completion)), units: bootstrapInterval(paired.map(p => p.units)), ms: bootstrapInterval(paired.map(p => p.ms)) } : undefined };
}
