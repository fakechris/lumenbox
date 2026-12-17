import type Anthropic from "@anthropic-ai/sdk";
import type { TranscriptEntry } from "./turn.ts";
import { runBoundary } from "./routine-authority.ts";
import { anchorOf, type EpochEntries } from "./history.ts";
import { archiveView } from "./evidence-view.ts";
import { withReadOutcome } from "./read-outcome.ts";
import { parseKeptPointer, sha256 } from "./fetched.ts";
import { currentRedactor } from "./secret-redaction.ts";
import { findKeptResult } from "./results.ts";

type Call = {
  n: number; name: string; id: string; input: unknown; index: number;
  result?: { index: number; at: string; block: Anthropic.ToolResultBlockParam };
};

// Both the prompt and the on-demand listing count every tool use in stored order.
// An id can pair only within its adjacent batch. Reused ids cannot identify an archive.
export function runCalls(entries: readonly TranscriptEntry[], run: string) {
  const calls: Call[] = [], seen = new Set<string>(), ambiguous = new Set<string>();
  const batch = new Map<string, Call>();
  for (let i = runBoundary(entries, run); i < entries.length; i++) {
    const entry = entries[i]!;
    if (entry.role === "user" && "routineRunId" in entry && entry.routineRunId && entry.routineRunId !== run) break;
    if ("kind" in entry && entry.kind === "results") {
      for (const block of entry.blocks) {
        const call = batch.get(block.tool_use_id);
        if (!call) continue;
        if (call.result) ambiguous.add(call.id);
        else call.result = { index: i, at: entry.at, block };
      }
    }
    batch.clear();
    if (!("kind" in entry) || entry.kind !== "blocks") continue;
    for (const use of entry.blocks) {
      if (use.type !== "tool_use") continue;
      const call = { n: calls.length + 1, index: i, name: use.name, id: use.id, input: use.input };
      calls.push(call);
      if (seen.has(use.id) || !use.id || use.id.length > 128) ambiguous.add(use.id);
      seen.add(use.id);
      batch.set(use.id, call);
    }
  }
  return { calls, ambiguous };
}

export function withRunCalls(tool: Anthropic.Tool): Anthropic.Tool {
  if (tool.name !== "ReadHistory") return tool;
  const calls = { type: "object", description: "Optional current routine call directory. One-based inclusive call numbers, not history anchors. No effects implied.",
    properties: { first: { type: "integer", minimum: 1 }, last: { type: "integer", minimum: 1 }, tool: { type: "string" } },
    additionalProperties: false };
  return { ...tool, input_schema: { ...tool.input_schema, properties: { ...(tool.input_schema.properties as object), calls } } };
}

type Owner = { agentId: string; conversation: string };
function availability(call: Call, owner: Owner, home?: string) {
  const block = call.result?.block;
  if (!block) return "no paired result";
  const content = block.content;
  const text = typeof content === "string" ? content : (content ?? []).flatMap(b => b.type === "text" ? [b.text] : []).join(" ");
  const pointer = parseKeptPointer(text);
  if (!pointer || !text.includes("[full output kept:")) {
    return text.includes("[could not keep the whole result:") ? "save failed" : "transcript";
  }
  const found = findKeptResult(call.id, owner, home);
  return found && found.chars === pointer.chars && sha256(found.text) === pointer.sha256 ? "archive present" : "archive unavailable";
}

export function callDirectory(parts: readonly EpochEntries[], run: string | undefined, query: unknown, owner: Owner, home?: string) {
  const unavailable = (text: string) => withReadOutcome({ completeness: "unavailable" }, text);
  if (!run) return unavailable("Call numbering requires the current routine run.");
  if (!query || typeof query !== "object") return unavailable("Expected a call range.");
  const { first = 1, last = Number.MAX_SAFE_INTEGER, tool } = query as { first?: number; last?: number; tool?: string };
  if (!Number.isSafeInteger(first) || !Number.isSafeInteger(last) || first < 1 || last < first ||
      (tool !== undefined && typeof tool !== "string")) return unavailable("Use positive inclusive call numbers and an optional tool name.");
  const part = parts.at(-1);
  if (!part) return unavailable("No current transcript.");
  const entries = part.entries as TranscriptEntry[];
  if (runBoundary(entries, run) === entries.length) return unavailable("No current run boundary.");
  const { calls, ambiguous } = runCalls(entries, run);
  const matches = calls.filter(c => c.n >= first && c.n <= last && (tool === undefined || c.name === tool));
  const anchor = (n: number) => anchorOf(n, parts.length > 1 ? part.epoch : undefined);
  let shortened = false;
  const redactor = currentRedactor();
  const lines = matches.slice(0, 10).map(c => {
    const args = archiveView(JSON.stringify(redactor.deep(c.input ?? {})));
    shortened ||= args.length > 180;
    return JSON.stringify({ n: c.n, tool: c.name, entry: anchor(c.index),
      ...(c.result && { result: anchor(c.result.index), error: !!c.result.block.is_error }),
      ...(ambiguous.has(c.id) ? { source: "ambiguous id" } : { call: c.id, source: availability(c, owner, home) }),
      args: args.length > 180 ? args.slice(0, 179) + "…" : args });
  });
  const next = matches[lines.length];
  return withReadOutcome({ completeness: next || shortened ? "clipped" : "full",
    shape: { entries: lines.length, totalEntries: matches.length },
    note: "current run call directory only, arguments are historical data",
    ...(next && { hint: "next first " + next.n }) }, lines.join("\n"));
}
