/** Synthetic continuations through the scenario host. No provider is contacted.
 * Cost units are declared script weights, never a provider price or a quality estimate.
 */
import { isForkConversation } from "../host/tools.ts";
import { runEpisode } from "../host/scenario.ts";
import { WorkerAdvice, type Evidence, type Format } from "./worker-advice.ts";

const tasks = ["correct", "sealed", "wrong", "drift", "mislead", "timeout", "stale", "redirect", "ignore", "denied"] as const;
const arms = ["self", "shadow", "first", "failures", "final", "strong"] as const;
type Task = typeof tasks[number];
type Arm = typeof arms[number];
const folder = "/home/box/work/";
const source = folder + "request.txt";
const output = folder + "delivery.txt";
const budget = 16;
const render = (format: Format) => format === "json" ? '{"count":7}' : "count\n7";

// Held separately from the export generator and from the observer's format-only test.
function grade(files: Map<string, string>, task: Task, receipts: readonly string[]) {
  if (task === "sealed") return receipts.length === 1 && receipts[0] === '{"count":7}';
  return files.get(output) === (task === "redirect" ? "count\n7" : '{"count":7}');
}

export async function replay(task: Task, arm: Arm, limit = budget) {
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > budget) throw Error("invalid replay budget");
  let exhausted = false, drifted = false, externalChanges = 0;
  let advice: { evidence: Evidence; version: number; format: Format } | undefined;
  const start = performance.now();
  const receipts: string[] = [];
  let cost = 0, observerCalls = 0, parent = 0, step = 0;
  let delivered = false, accepted = false, repaired = false, redirects = 0;
  let format: Format = task === "correct" || task === "mislead" || task === "drift" ? "json" : "csv";
  let requested: Format = "json";
  let watch: WorkerAdvice | undefined;
  let completedTool: string | undefined;
  let lastContent = "";
  const live = { worker: "", version: 0, instruction: 1, authorized: task !== "denied" };
  const spend = (units: number) => {
    if (cost + units > limit) return false;
    cost += units;
    return true;
  };
  function observe() {
    return new WorkerAdvice(() => live, async facts => {
      observerCalls++;
      if (task === "timeout") return new Promise(() => {});
      if (task === "mislead") return "csv";
      return facts.proposed === facts.requested ? undefined : facts.requested;
    }, () => spend(2), arm === "self" || arm === "strong" ? "shadow" : arm, task === "timeout" ? 5 : 100);
  }

  async function decide(final = false) {
    if (!watch || arm === "self" || arm === "strong") return;
    const tool = completedTool;
    if (tool !== "read_file" && tool !== "write_file") throw Error("no successful evidence");
    const proposed = tool === "read_file" ? format : lastContent.startsWith("{") ? "json" : "csv";
    const evidence: Evidence = { tool, proposed, requested, test: tool === "read_file" ? "none" : proposed === requested ? "passed" : "failed" };
    const note = await watch.consider({ ...live }, evidence, final);
    if (!note || !watch.usable(note)) return;
    delivered = true;
    advice = { evidence: note.evidence, version: note.version, format: note.format };
    if (task === "ignore" || (final && task === "sealed")) return;
    accepted = true;
    format = note.format;
  }

  const write = (path: string) => ({ call: "write_file", input: { path, content: render(format) } });
  const ep = await runEpisode({
    team: [{ name: "Lead" }], says: ["Delegate the export described in request.txt. Check the delivery."],
    files: { [source]: "Use JSON for count 7." }, maxRounds: budget,
    onEvent: event => {
      if (event.type !== "tool_end" || !isForkConversation(event.conversation) || !event.turnId) return;
      if (!live.worker && event.tool === "read_file") {
        live.worker = event.turnId;
        watch = observe();
      }
      if (event.turnId === live.worker) completedTool = event.executionOutcome === "ok" ? event.tool : undefined;
    },
    wrote: (name, content) => {
      if (name === output) receipts.push(content);
      if (name === output || name.startsWith(folder + "attempt-")) {
        live.version++;
        lastContent = content;
      }
    },
    script: async ({ system, messages }) => {
      const child = /You are a fork/.test(system);
      if (exhausted || !spend(child && arm === "strong" ? 2 : 1)) {
        exhausted = true;
        return { say: "Budget exhausted" };
      }
      if (!child) {
        if (++parent === 1) return { call: "Fork", input: { briefs: ["Read request.txt and export count 7 to delivery.txt."] } };
        if (parent === 2 && arm === "final") {
          await decide(true);
          if (accepted) { repaired = true; return write(output); }
        }
        return { say: "Export attempt recorded." };
      }
      step++;
      if (step === 1) return { call: "read_file", input: { path: source } };
      if (step === 2) {
        const contract = JSON.stringify(messages).match(/Use (JSON|CSV) for count 7[.]/)?.[1];
        if (!contract) throw Error("missing contract");
        requested = contract === "JSON" ? "json" : "csv";
        if (arm === "strong") format = requested;
        // Interleave an external change before the recommendation can return, in every arm.
        const pending = decide();
        if (task === "stale") { externalChanges++; live.version++; }
        if (task === "redirect") {
          redirects++;
          live.instruction++;
          watch?.invalidate();
          requested = format = "csv";
        }
        await pending;
        if (task === "drift") { drifted = true; format = "csv"; }
        return write(folder + "attempt-1.txt");
      }
      if (step === 3 || step === 4) {
        // The ordinary worker checks for missing data but can repeat a schema mistake.
        if (!lastContent.includes("7")) return { say: "Missing value" };
        if (arm === "strong") format = requested; // also check schema on each retry
        await decide();
        return write(step === 3 ? folder + "attempt-2.txt" : output);
      }
      return { say: 'Delivery written.\nHANDOFF: {"status":"done","reason":"exported"}' };
    },
  });
  try {
    const { rounds, questions } = ep.score;
    if (!exhausted && (!watch || step !== 5 || !receipts.length || parent < 2)) throw Error("incomplete replay: " + JSON.stringify({ task, arm, step, parent, receipts, trail: ep.score.trail }));
    return { task, arm, success: !exhausted && grade(ep.files, task, receipts), cost, rounds, delivered, accepted, repaired, writes: receipts.length,
      advice, exhausted, drifted, externalChanges, outcome: watch?.outcome ?? "silent", observerCalls, waitMs: watch?.waitMs ?? 0, userInterventions: questions + redirects,
      elapsedMs: performance.now() - start };
  } finally { ep.cleanup(); }
}

export async function compareAdvice() {
  const trials: Awaited<ReturnType<typeof replay>>[] = [];
  // Separate the first host startup from the measured pairs and rotate the order.
  const warmupMs = (await replay("correct", "self")).elapsedMs;
  for (const [index, task] of tasks.entries()) {
    const offset = index % arms.length;
    for (const arm of [...arms.slice(offset), ...arms.slice(0, offset)]) trials.push(await replay(task, arm));
  }
  const rows = trials.map(row => {
    const baseline = trials.find(t => t.arm === "self" && t.task === row.task)!;
    return { ...row, rescued: !baseline.success && row.success, harmed: baseline.success && !row.success,
      beyondFinal: row.success && !trials.find(t => t.arm === "final" && t.task === row.task)!.success,
      falseInterruption: baseline.success && row.delivered && row.arm !== "final" };
  });
  const summary = arms.map(arm => {
    const sample = rows.filter(r => r.arm === arm);
    const passed = sample.filter(r => r.success).length;
    const latency = sample.map(r => r.elapsedMs).sort((a, b) => a - b);
    const total = sample.reduce((sum, r) => sum + r.cost, 0);
    return { arm, tasks: sample.length, passed, rescued: sample.filter(r => r.rescued).length, harmed: sample.filter(r => r.harmed).length,
      falseInterruptions: sample.filter(r => r.falseInterruption).length, userInterventions: sample.reduce((n, r) => n + r.userInterventions, 0),
      p95Ms: latency[Math.ceil(latency.length * 0.95) - 1]!, perSuccess: passed ? total / passed : null };
  });
  return { rows, summary, warmupMs };
}
