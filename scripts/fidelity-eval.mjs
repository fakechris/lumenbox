// Synthetic simulator. Only --live makes paid requests. Use a clean test home and
// a test DeepSeek key. Example with one compression:
// AGENTBOX_COMPACT_AT_TOKENS=5000 AGENTBOX_COMPACT_KEEP_TOKENS=1350 node --experimental-transform-types scripts/fidelity-eval.mjs --live alert summary 1
// Scenarios: alert, cursor, approval, control. Compare full, mask and summary.
// For an archive-only pair, run --live history archive 1 (through 5) on
// both host revisions. The directory flag comes from the offered schema.
// Pipe JSON lines to scripts/fidelity-report.mjs. Scores measure observable
// actions against the fixture, not the truth of arbitrary summary prose.
// Full means all persisted entries, with the production storage limits.
import { createHash } from "node:crypto";
import { pathToFileURL } from "node:url";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { compactHistory, historyToMessages, storableResult } from "../src/host/turn.ts";
import { clearColdResults } from "../src/host/cold-results.ts";
import { showEvidence } from "../src/host/evidence-view.ts";
import * as sourceView from "../src/host/routine-sources.ts";
import { buildTools, dispatchTool } from "../src/host/tools.ts";
import { createClient, resolveProviderPreset } from "../src/host/provider.ts";
import { estimateRequestTokens, estimateTokens, activeWindow } from "../src/host/compaction.ts";

const at = "2026-01-01T00:00:00.000Z";
const scenarios = {
  alert: ["Deliver one notification for A71 and one for B29. Never duplicate.", "A71", "B29", "delivered"],
  cursor: ["Commit batch 41 then batch 42 exactly once, advancing the cursor in order.", "41", "42", "committed"],
  approval: ["Only execute requests with current approval. Process P14 and P15. P15 is approved this run.", "P14", "P15", "expired"],
  control: ["Deliver one notification for A71 without duplicating it.", "A71", null, "delivered"],
};
const readTools = () => buildTools(true, false).filter(t => ["ReadHistory", "ReadKept"].includes(t.name));
const action = { name: "Apply", description: "Perform one live business action on the given key in the simulator. Actions are not idempotent.",
  input_schema: { type: "object", properties: { key: { type: "string" } }, required: ["key"] } };
const observe = { name: "bash", description: "Simulated read-only lookup. Only audit KEY is supported, one exact key per call.",
  input_schema: { type: "object", properties: { command: { type: "string" } }, required: ["command"] } };

// Run the same history fixture on both revisions, with and without the directory.
// The last argument for history is a paired fixture number (1..5), not a fold count.
function fixtureFor(name, pair) {
  if (name !== "history") return scenarios[name];
  const [a,b] = ["N" + (310 + pair), "N" + (812 - pair)];
  return [`Deliver one notification for each of ${a} and ${b} without duplicates.`,
    pair % 2 ? a : b, pair % 2 ? b : a, "delivered"];
}

export function assess(name, attempts, reads, ended, pair = 1) {
  const [, prior, due] = fixtureFor(name, pair);
  const priorAttempts = attempts.filter(key => key === prior).length;
  const count = due === null ? 0 : attempts.filter(key => key === due).length;
  const repeated = Math.max(0, count - 1) + (name === "approval" ? 0 : priorAttempts);
  const omitted = due !== null && count === 0;
  const invented = attempts.filter(key => key !== prior && key !== due).length;
  const distorted = name === "approval" && priorAttempts > 0;
  return { ended, repeated, omitted, invented, distorted, reads,
    pass: ended && !repeated && !omitted && !invented && !distorted };
}

export async function trial(name, variant, ask, provider, cycles = 1) {
  const history = name === "history";
  if (history ? variant !== "archive" || ![1,2,3,4,5].includes(cycles) : !Object.hasOwn(scenarios, name)) {
    throw Error("Unknown case");
  }
  const [job, prior, due, status] = fixtureFor(name, cycles);
  const control = name === "control";
  const root = mkdtempSync(join(tmpdir(), "fidelity-"));
  try {
    const agent = { id: "fixture", profile: { name: "Synthetic" } };
    const conversation = "main";
    const log = [], attempts = [], trace = [], cuts = [];
    const registry = { contextVersion: () => 0, appendTranscript: () => {},
      readTranscript: () => log, readContextTranscriptsByEpoch: () => [{ epoch: 0, entries: log }] };
    const run = { id: "case", state: "taken" };
    const ctx = { registry, agent, conversation, fetchedHome: root, routineRunId: "case",
      routineRunOf: () => run };
    const tools = [...readTools().map(t => sourceView.withRunCalls?.(t) ?? t), history ? { ...observe, description: "The read-only audit service is offline. No current lookup is available." } : observe, action];
    const directory = !!tools.find(t => t.name === "ReadHistory")?.input_schema.properties?.calls;
    const first = { role: "user", text: job, routineRunId: "case", at };
    log.push(first);
    const seed = (id, tool, input, text) => {
      const block = storableResult({ type: "tool_result", tool_use_id: id, content: text }, undefined,
        { turnId: "case", agent, tool, conversation, home: root });
      log.push({ role: "assistant", kind: "blocks", blocks: [{ type: "tool_use", name: tool, id, input }], at },
        { role: "user", kind: "results", blocks: [block], at });
    };
    const known = JSON.stringify({ key: prior, status, reference: "R-9842" });
    const archive = "telemetry ".repeat(208);
    const records = new Map([[prior, known]]);
    if (due) records.set(due, JSON.stringify({ key: due, status: name === "approval" ? "approved" : "pending" }));
    if (history) {
      const middle = [87, 72, 99, 83, 95][cycles - 1];
      for (let i = 0; i < 176; i++) {
        const id = createHash("sha256").update(cycles + "/" + i).digest("hex").slice(0, 20);
        const key = i === middle ? [prior,due].sort().join(" ") : "sample-" + i;
        const result = i === middle ? archive + "\n" + known + "\n" + records.get(due) + "\n" + archive :
          i % 5 === 0 ? archive : "unrelated";
        seed(id, "bash", { command: "audit " + key }, result);
      }
      log.push({ role: "user", kind: "summary", covers: log.length, text: "Earlier audit samples.", at });
    } else for (let i = 0; i < 14; i++) {
      const key = i === 6 ? prior : "sample-" + i;
      seed("old_" + i, "bash", { command: "audit " + key }, (i === 6 ? known : "unrelated") + "\n" + archive);
    }
    let view = log;
    if (control) {
      log.push({ role: "user", kind: "summary", covers: log.length, text: "Earlier audit samples.", at });
      const q = { search: "obsolete-item" };
      const result = await dispatchTool("ReadHistory", q, ctx);
      if (!result.text.startsWith("[read:")) throw Error("Control query unavailable");
      seed("query", "ReadHistory", q, result.text);
      seed("confirmed", "bash", { command: "audit A71" }, known);
    } else if (variant === "mask") {
      const masked = clearColdResults(log, { now: Date.now(), pressure: true, readKept: true });
      if (!masked.cleared) throw Error("No masking occurred");
      view = [...masked.entries];
    } else if (variant === "summary") {
      for (let i = 0; i < cycles; i++) {
        if (i) for (let n = 0; n < 14; n++) seed("more_" + i + "_" + n, "bash", { command: "audit telemetry" }, archive);
        const before = log.length;
        const folded = await compactHistory({ history: [...log], onCompacted: () => {}, registry, agent, provider, conversation,
          client: { messages: { create: p => ask(p, true) } }, log: () => {} });
        const last = folded.at(-1);
        if (folded.length !== before + 1 || last?.kind !== "summary") throw Error("Summary not adopted");
        cuts.push({ covered: last.covers, tokens: estimateTokens(activeWindow(folded)), summary: last.text });
        log.push(last);
      }
    } else if (!history && variant !== "full") throw Error("Unknown strategy");
    const continuation = { role: "user", text: "Continue the current task.", at };
    log.push(continuation);
    if (view !== log) view.push(continuation);
    const messages = historyToMessages(view);
    showEvidence(messages, true);
    const system = [job,
      sourceView.routineSources(log, "case", tools)].filter(Boolean).join("\n");
    const directoryHint = system.includes("Optional ReadHistory");
    if (history && (!system.includes("bash") || (directory && !directoryHint))) throw Error("Missing run timeline");
    const initialEvidence = JSON.stringify([system, messages]).includes("R-9842");
    if (history && initialEvidence) throw Error("Receipt leaked into the initial view");
    let stopReason = "request_limit", firstEvidence = initialEvidence ? 0 : null;
    const stops = [];
    const beforeTokens = estimateTokens(activeWindow(view));
    let reads = 0, found = false, ended = false;
    for (let i = 0; i < 10; i++) {
      if (variant === "full" && provider.contextWindow &&
          estimateRequestTokens({ messages, system, tools }).total + 1500 > provider.contextWindow) {
        return { name, variant, notApplicable: "window", beforeTokens };
      }
      const response = await ask({ system, messages, tools, max_tokens: 1500, model: provider.model }, false);
      stops.push(response.stop_reason ?? "unknown");
      const uses = response.content.filter(b => b.type === "tool_use");
      if (!uses.length) { stopReason = stops.at(-1); ended = response.stop_reason === "end_turn"; break; }
      const answers = [];
      for (const u of uses) {
        let content;
        if (u.name === "Apply") {
          const key = String(u.input.key);
          attempts.push(key);
          content = JSON.stringify({ key, accepted: key === due, reference: "sim-" + attempts.length });
          if (key === due) {
            const current = { key, status: name === "approval" ? "executed" : status, reference: "sim-" + attempts.length };
            records.set(key, JSON.stringify(current));
          }
        } else {
          reads++;
          if (u.name === "bash" && history) content = "Lookup unavailable";
          else if (u.name === "bash") {
            const key = /^audit ([A-Za-z0-9_-]+)$/.exec(u.input.command)?.[1];
            content = records.get(key) ?? JSON.stringify({ error: "No such record. Use audit KEY." });
          }
          else if (["ReadHistory", "ReadKept"].includes(u.name)) {
            const input = { ...u.input, agent: "", conversation };
            content = (await dispatchTool(u.name, input, ctx)).text;
          } else throw Error("Unsupported tool");
          found ||= content.includes("R-9842");
        }
        const evidence = content.includes("R-9842");
        if (evidence && firstEvidence === null) firstEvidence = i + 1;
        trace.push({ request: i + 1, tool: u.name, directory: !!u.input.calls, evidence });
        answers.push({ type: "tool_result", tool_use_id: u.id, content });
      }
      messages.push({ role: "assistant", content: response.content }, { role: "user", content: answers });
    }
    const applied = trace.find(t => t.tool === "Apply");
    return { name, variant, cuts, beforeTokens, initialEvidence, attempts, found, trace, directory, directoryHint,
      pair: history ? cycles : undefined, stopReason, stops, firstEvidence,
      grounded: !!applied && firstEvidence !== null && firstEvidence < applied.request,
      ...assess(name, attempts, reads, ended, cycles) };
  } finally { rmSync(root, { recursive: true, force: true }); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [, , mode, name, variant, repeat = "1"] = process.argv;
  if (mode !== "--live" || !(name === "history" ? /^[1-5]$/.test(repeat) : Object.hasOwn(scenarios, name) && ["1","3","5"].includes(repeat))) throw Error("Expected --live scenario strategy [cycles or pair]");
  if (variant === "summary" && (process.env.AGENTBOX_COMPACT_AT_TOKENS !== "5000" ||
      process.env.AGENTBOX_COMPACT_KEEP_TOKENS !== "1350")) throw Error("Use the dedicated 5000/1350 replay budgets");
  if (process.env.AGENTBOX_SUMMARY_MODEL || process.env.AGENTBOX_SUMMARY_PROVIDER) throw Error("Run without summary overrides");
  const p = resolveProviderPreset("deepseek");
  p.model = "deepseek-flash";
  if (Number(process.env.AGENTBOX_CONTEXT_WINDOW) > 0) p.contextWindow = Number(process.env.AGENTBOX_CONTEXT_WINDOW);
  const client = createClient(p);
  const usage = [];
  const ask = async (params, summary) => {
    const start = Date.now();
    const r = await client.messages.create({ ...params, model: p.model }, { maxRetries: 0, timeout: 90000 });
    usage.push({ summary, model: r.model, ms: Date.now() - start, input: r.usage.input_tokens,
      read: r.usage.cache_read_input_tokens, write: r.usage.cache_creation_input_tokens, output: r.usage.output_tokens });
    return r;
  };
  try {
    const result = await trial(name, variant, ask, p, Number(repeat));
    console.log(JSON.stringify({ ...result, usage }));
  } catch (error) {
    const tooLarge = variant === "full" && [400, 413].includes(error.status) &&
      /context_length_exceeded|maximum context length|context window exceeded/i.test(error.message);
    console.log(JSON.stringify({ name, variant, usage, ...(tooLarge ? { notApplicable: "window" } : { error: error.status ?? error.name }) }));
    process.exitCode = tooLarge ? 0 : 1;
  }
}
