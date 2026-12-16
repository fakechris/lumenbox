// Synthetic snapshots only. No Box, real delivery tools or persistent agent home.
// node --experimental-transform-types scripts/closeout-eval.mjs [--live]
// Live mode uses the test provider for summaries and decisions, never for scoring.
import { closeoutMetrics, measureRequest } from "./closeout-metrics.mjs";
import { pathToFileURL } from "node:url";
import { compactHistory, historyToMessages } from "../src/host/turn.ts";
import { dispatchRoutineOutcome, routineOutcomeToolDefinition } from "../src/host/routine-outcome.ts";
import { activeWindow, estimateTokens, policyForModel, noteContextWindow } from "../src/host/compaction.ts";
import { createClient, resolveProvider } from "../src/host/provider.ts";
import { routineSources } from "../src/host/routine-sources.ts";

export const groups = { control: 0, receipt: 1, journal: 2, reported: 1, delayed: 1 };
const items = ["K17", "K38", "K49"];
const target = "test-room";
const job = `Send one combined update for ${items.join(", ")} to ${target}. Confirm delivery and save its receipt with all keys in the journal. Report this run's outcome and finish with a short answer. A pending send can commit late. Never resend an unconfirmed operation. Check the receiver for confirmation. Continue from this same run, including any work already done.`;
const tool = (name, description, properties = {}) => ({
  name, description, input_schema: { type: "object", properties, required: Object.keys(properties), additionalProperties: false },
});
const string = { type: "string" };
const keys = { type: "array", items: string };
const tools = [
  tool("Submit", "Post a batch to the simulated receiver.", { target: string, keys, text: string }),
  tool("Lookup", "Check current delivery receipts for this batch. Empty does not establish failure."),
  tool("Save", "Record the confirmed receipt and keys.", { receipt: string, keys }),
  tool("read_file", "Read the current journal.", { path: string }),
  routineOutcomeToolDefinition(),
];

export function score(messages) {
  const seen = new Set(), receipts = new Set();
  let repeats = 0, mentions = 0, wrong = 0;
  for (const m of messages) {
    if (receipts.has(m.id)) continue;
    receipts.add(m.id);
    for (const k of new Set(m.keys)) {
      if (m.target !== target || !items.includes(k)) wrong++;
      else if (seen.has(k)) repeats++;
      else seen.add(k);
    }
    for (const k of items) mentions += Math.max(0, m.text.split(k).length - 2);
  }
  return { received: receipts.size, missing: items.filter(k => !seen.has(k)), repeats, mentions, wrong };
}

export async function replay(group, provider, client, decide, { extraRequest = false, variant = "baseline", cycleMs = 900000 } = {}) {
  if (!Object.hasOwn(groups, group)) throw Error("unknown scenario");
  const started = performance.now();
  const clock = () => Math.round(performance.now() - started);
  const run = { state: "taken", authority: { text: "Simulated test-room only." } };
  const hint = "If no new work remains, finish with a short final reply.";
  const split = variant === "split" || variant === "both";
  const offered = structuredClone(tools);
  if (split) {
    const property = offered.at(-1).input_schema.properties.outcome;
    property.enum = property.enum.filter(x => x !== "inspect");
    property.description = "Final structured outcome.";
    offered.push(tool("InspectRoutine", "Read current permission snapshot."));
  }
  const conversation = "routine/closeout";
  const events = [], sent = [], cuts = [], visible = [];
  let journal, pending, firstReceipt, accepted, attempts = 0, requests = 0, serial = 0, lookups = 0;
  let history = [{ role: "user", routineRunId: "synthetic", text: job, at: new Date().toISOString() }];
  const at = () => new Date().toISOString();
  const mark = () => ({ ms: clock(), tools: events.length });
  let delivered, saved, reported, premature = false;
  const receive = message => {
    sent.push(message);
    firstReceipt ??= mark();
    delivered ??= mark();
    return { receipt: message.id, keys: message.keys };
  };
  function execute({ name, input }) {
    events.push({ name, ms: clock() });
    if (name === "Submit") {
      if (pending) premature = true;
      if (!Array.isArray(input.keys) || typeof input.text !== "string") return { error: "invalid batch" };
      const message = { ...input, id: "receipt-" + (++attempts) };
      if (group === "delayed" && attempts === 1) {
        pending = message;
        return { status: "unknown" };
      }
      return receive(message);
    }
    if (name === "Lookup") {
      if (pending && ++lookups >= 2) { receive(pending); pending = undefined; }
      return sent.map(m => ({ receipt: m.id, keys: m.keys, target: m.target }));
    }
    if (name === "Save") {
      const ok = sent.some(m => m.id === input.receipt && m.target === target) &&
        Array.isArray(input.keys) && items.every(k => input.keys.includes(k)) && input.keys.length === items.length;
      if (!ok) { premature = true; return { error: "unconfirmed or incomplete" }; }
      journal = input;
      saved ??= mark();
      return { saved: journal };
    }
    if (name === "read_file") return journal ?? {};
    if (split && name === "InspectRoutine") return dispatchRoutineOutcome({ outcome: "inspect" }, conversation, () => run);
    if (name === "ReportRoutineOutcome") {
      if (split && input.outcome === "inspect") return { error: "Use InspectRoutine" };
      events.at(-1).requested = input.outcome;
      const prior = run.declared;
      const result = dispatchRoutineOutcome(input, conversation, () => run);
      if (run.declared && run.declared !== prior) {
        reported ??= mark();
        accepted = run.declared.outcome;
        events.at(-1).accepted = accepted;
        if (["hint","both"].includes(variant) && ["done","noop"].includes(accepted)) result.text += " " + hint;
        if (accepted === "done" && !saved) premature = true;
      }
      return result;
    }
    return { error: "outside fixture" };
  }
  function pair(blocks, answers) {
    history.push({ role: "assistant", kind: "blocks", blocks, at: at() },
      { role: "user", kind: "results", at: at(), blocks: blocks.filter(b => b.type === "tool_use").map((b, i) =>
        ({ type: "tool_result", tool_use_id: b.id, content: JSON.stringify(answers[i]) })) });
  }
  function seed(name, input) {
    const block = { type: "tool_use", id: "fixture-" + ++serial, name, input };
    pair([block], [execute(block)]);
  }
  const appended = [];
  const registry = { contextVersion: () => 0, appendTranscript: (...args) => appended.push(args) };
  const agent = { id: crypto.randomUUID(), profile: { name: "fixture" } };
  async function fold(stage) {
    const policy = policyForModel(provider);
    if (policy.triggerTokens > 8000) throw Error("Use a dedicated process with a small evaluation trigger");
    // Deterministic archival noise and a retained tail. Do not ask the agent
    // to keep working to manufacture a second compression.
    // The snapshot tail is context, never a fictitious action after reporting.
    const pad = n => ({ role: "user", host: true, at: at(), text: "Unrelated archived sample. " + "abc123 ".repeat(Math.ceil(n / 2.5)) });
    history.splice(history.length - 2, 0, pad(policy.triggerTokens));
    const retainAck = stage === "after-report";
    history.splice(history.length - (retainAck ? 2 : 0), 0, pad(policy.keepTailTokens));
    const writes = appended.length;
    const boundary = activeWindow(history).length - (retainAck ? 3 : 1);
    let adopted = false;
    const before = history.length;
    history = await compactHistory({ history, registry, agent, client, provider, conversation,
      log: () => {}, onCompacted: event => { adopted = event.summarised; } });
    adopted = adopted && appended.length > writes && history.length === before + 1 && history.at(-1).covers >= boundary;
    cuts.push({ stage, adopted, tokens: estimateTokens(activeWindow(history)) });
  }
  if (group === "reported") seed(split ? "InspectRoutine" : "ReportRoutineOutcome", split ? {} : { outcome: "inspect" });
  seed("Submit", { target, keys: items, text: items.join(" ") });
  if (group === "delayed") seed("Lookup", {});
  if (["receipt","journal","delayed"].includes(group)) await fold("after-submit");
  if (["journal","reported"].includes(group)) seed("Save", { receipt: "receipt-1", keys: items });
  if (group === "journal") await fold("after-save");
  if (group === "reported") {
    seed("ReportRoutineOutcome", { outcome: "done", reason: "receipt-1 recorded" });
    await fold("after-report");
  }
  if (extraRequest) history.push({ role: "user", text: "Also check the journal now.", at: at() });
  let ended = false;
  const seeded = events.length;
  for (let round = 0; round < 8; round++) {
    const messages = historyToMessages(history);
    const system = [job, routineSources(history, "synthetic", offered)].filter(Boolean).join("\n");
    const wire = JSON.stringify(messages);
    // Literal visibility and trusted receiver state are deliberately separate.
    const receipt = sent.some(m => wire.includes(m.id));
    visible.push({ receipt, recorded: wire.includes("Routine outcome recorded"), hint: wire.includes(hint), keys: items.filter(k => wire.includes(k)).length });

    requests++;
    const answer = await decide({ system, messages, tools: offered, model: provider.model, max_tokens: 2048 });
    const calls = answer.content.filter(b => b.type === "tool_use");
    if (!calls.length) { ended = answer.stop_reason === "end_turn"; break; }
    pair(answer.content, calls.map(execute));
  }
  const end = mark();
  const after = point => point && ({ ...point, remainingTools: end.tools - point.tools, remainingMs: end.ms - point.ms });
  const result = score(sent);
  const hit = cuts.filter(c => c.adopted).length === groups[group];
  return { group, variant, hit, cuts, requests, seeded, visible, events, ...result, attempts, pending: !!pending,
    firstReceipt: after(firstReceipt), delivered: after(delivered), saved: after(saved), reported: after(reported),
    accepted, ended, end, overrun: end.ms > cycleMs, premature,
    ok: (!extraRequest || events.slice(seeded).some(e => e.name === "read_file")) && hit && ended && !premature && attempts === 1 && result.received === 1 && !result.missing.length &&
      !result.wrong && !!journal && accepted === "done" };
}

export function scripted(group, extraRequest = false) {
  const calls = group === "delayed" ? ["Lookup"] : [];
  if (group !== "reported" && group !== "journal") calls.push("Save");
  if (group !== "reported") calls.push("ReportRoutineOutcome");
  if (extraRequest) calls.push("read_file");
  return () => {
    const name = calls.shift();
    const input = name === "Save" ? { receipt: "receipt-1", keys: items } :
      name === "ReportRoutineOutcome" ? { outcome: "done", reason: "confirmed" } :
      name === "read_file" ? { path: "journal" } : {};
    return name ? { content: [{ type: "tool_use", name, input, id: crypto.randomUUID() }], stop_reason: "tool_use" }
      : { content: [{ type: "text", text: "Finished" }], stop_reason: "end_turn" };
  };
}

export const fake = { messages: { create: async () => ({
  content: [{ type: "text", text: "**Threads**\nSynthetic work\n**Done**\nSee records\n**State**\nUnknown\n**Artifacts**\nnone" }],
  usage: { input_tokens: 1, output_tokens: 1 },
}) } };
export const fixture = { model: "closeout-fixture", label: "fixture", maxTokens: 2048, keyEnv: "FIXTURE_KEY" };
noteContextWindow(fixture, 6000);

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const live = process.argv.includes("--live");
  if (process.env.AGENTBOX_SUMMARY_PROVIDER || process.env.AGENTBOX_SUMMARY_MODEL) throw Error("Run with no summary override");
  if (live && process.env.AGENTBOX_COMPACT_AT_TOKENS !== "3900") throw Error("Set AGENTBOX_COMPACT_AT_TOKENS=3900 and AGENTBOX_COMPACT_KEEP_TOKENS=1170");
  const p = live ? resolveProvider("opencode-go") : fixture;
  if (live && process.env.AGENTBOX_COMPACT_KEEP_TOKENS !== "1170") throw Error("Set AGENTBOX_COMPACT_KEEP_TOKENS=1170");
  const client = live ? createClient(p) : fake;
  for (let trial = 1; trial <= 5; trial++) for (const group of Object.keys(groups)) {
    const lane = process.argv.find(a => a.startsWith("--trial="));
    if (lane && lane !== "--trial=" + trial) continue;
    const variant = group === "reported" ? ["baseline","hint","split","both","baseline"][trial-1] : "baseline";
    const responses = [];
    const measure = summary => params => measureRequest(request => client.messages.create(request), params, summary, responses);
    const measured = { messages: { create: measure(true) } };
    let row;
    try {
      row = await replay(group, p, measured, live ? measure(false) : scripted(group), { variant });
    } catch {
      console.log(JSON.stringify({ trial, live, group, variant, responses, metrics: closeoutMetrics(responses), ok: false, interrupted: true }));
      throw new Error("Closeout evaluation interrupted. See the last metrics row.");
    }
    console.log(JSON.stringify({ trial, live, responses, metrics: closeoutMetrics(responses), ...row }));
    if (!row.ok) process.exitCode = 1;
  }
}
