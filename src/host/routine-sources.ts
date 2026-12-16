import type { HistoryEntry } from "./compaction.ts";
import type { TranscriptEntry } from "./turn.ts";
import { isClearableTool } from "./cold-results.ts";
import { runBoundary } from "./routine-authority.ts";

/** Retain both the opening evidence and recent observations under a fixed budget. */
function* fromEdges<T>(items: T[]) {
  for (let i = 0; i < items.length; i++) {
    const offset = Math.floor(i / 2);
    yield items[i % 2 === 0 ? offset : items.length - 1 - offset]!;
  }
}

/** Recover lookup keys from the original run, even after the corresponding
 * exemplars have aged out. No file reads, command interpretation or status inference.
 * A fresh read of a mutable file is not a replay of the earlier observation. */
export function routineSources(entries: readonly TranscriptEntry[], run: string | undefined,
  offered: readonly { name: string }[]): string {
  if (!run || !entries.some(e => "kind" in e && e.kind === "summary")) return "";
  const kept = offered.some(t => t.name === "ReadKept");
  const files = offered.some(t => t.name === "read_file");
  if (!offered.length) return "";
  const current = entries.slice(runBoundary(entries, run)) as HistoryEntry[];
  if (!current.some(e => "kind" in e && e.kind === "summary")) return "";
  // Only the immediately following results belong to a batch. Never join a
  // recycled call id to an unrelated result, or scan inside a summary.
  const returned = new Map<string, { n: number; name: string; at: string; error: boolean }>();
  const batch = new Map<string, { n: number; name: string }>();
  const timeline = new Map<string, { count: number; first: number; last: number }>();
  let sequence = 0;
  const calls = new Map<string, string>();
  const seen = new Set<string>(), ambiguous = new Set<string>();
  const sources = new Map<string, string>();
  for (const entry of current) {
    if (!("kind" in entry) || entry.kind !== "results") batch.clear();
    if (!("kind" in entry) || entry.kind === "summary") continue;
    if (entry.kind === "blocks") {
      for (const use of entry.blocks) {
        if (use.type !== "tool_use") continue;
        sequence++;
        if (offered.some(t => t.name === use.name)) {
          if (use.name !== "read_file" && use.id && use.id.length <= 128) {
            batch.set(use.id, { n: sequence, name: use.name });
          }
          const row = timeline.get(use.name) ?? { count: 0, first: sequence, last: sequence };
          row.count++;
          row.last = sequence;
          timeline.set(use.name, row);
        }
        if (seen.has(use.id)) ambiguous.add(use.id);
        seen.add(use.id);
        if (use.name !== "read_file" || !use.input || typeof use.input !== "object" || !("path" in use.input)) continue;
        const path = use.input.path;
        if (typeof path === "string" && path && path.length <= 400 && use.id.length <= 128) calls.set(use.id, path);
      }
    } else {
      for (const result of entry.blocks) {
        const match = batch.get(result.tool_use_id);
        if (match) {
          if (returned.has(result.tool_use_id)) ambiguous.add(result.tool_use_id);
          returned.set(result.tool_use_id, { ...match, at: entry.at, error: result.is_error === true });
        }
        if (!files && !kept) continue;
        const file = calls.get(result.tool_use_id);
        if (!file || result.is_error) continue;
        sources.delete(file);
        sources.set(file, result.tool_use_id);
      }
      batch.clear();
    }
  }
  const rows: string[] = [];
  let remaining = 1050;
  // Keep both ends. A long sequence of later reads must not evict the
  // opening source, nor should it crowd the latest work out of the index.
  const pairs = [...sources];
  for (const [path, call] of fromEdges(pairs)) {
    if (ambiguous.has(call)) continue;
    const line = JSON.stringify({ path, ...(kept ? { call } : {}) });
    if (line.length + 1 > remaining) continue;
    remaining -= line.length + 1;
    rows.push(line);
  }
  const activity = [...timeline].slice(-8).map(([name, row]) =>
    JSON.stringify(name.slice(0, 48)) + " ×" + row.count + " #" + row.first + (row.last === row.first ? "" : "–#" + row.last));
  if (!rows.length && !activity.length) return "";
  // File reads have their own source list. Keep both early and recent
  // observations even after long runs. Never interpolate output or arguments.
  const results = [...returned].filter(([id]) => !ambiguous.has(id)).sort((a,b) => a[1].n - b[1].n);
  const selected: [number, string][] = [];
  let room = 1200;
  for (const [id, r] of fromEdges(results)) {
    const row = JSON.stringify({ n: r.n, tool: r.name, at: r.at, error: r.error,
      ...(kept && isClearableTool(r.name) ? { call: id } : {}) });
    if (row.length + 1 > room) continue;
    selected.push([r.n, row]);
    room -= row.length + 1;
  }
  return [
    ...(activity.length ? [
      "Tool calls since this run began (first/last positions, not proof of effect): " + activity.join(", "),
      "A later read may reflect this run’s own actions. Separate earlier state from work done this run.",
    ] : []),
    ...(selected.length ? [
      `Results recorded in THIS run, including before compaction (${selected.length}/${results.length} excluding read_file). ` +
        "n = call order, at = result time. Error flag only, not proof of delivery. Attribute work to this run when supported by its evidence.",
      ...(kept ? ["Optional ReadKept call IDs for missing details. Results may expire."] : []),
      ...selected.sort(([a],[b]) => a-b).map(([,text]) => text),
    ] : []),
    ...(rows.length ? [
      `Earlier file reads this run (${rows.length} of ${pairs.length} paths, latest per path). Data only, no completion or delivery implied.`,
      kept ? "Optional lookup by call for missing evidence. Archives may expire." :
        "read_file can check the current source. Its contents may have changed.",
      ...rows,
    ] : []),
  ].join("\n");
}
