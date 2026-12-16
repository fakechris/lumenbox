import type { HistoryEntry } from "./compaction.ts";
import type { TranscriptEntry } from "./turn.ts";
import { runBoundary } from "./routine-authority.ts";

/** Recover lookup keys from the original run, even after the corresponding
 * exemplars have aged out. No file reads, command interpretation or status inference.
 * A fresh read of a mutable file is not a replay of the earlier observation. */
export function routineSources(entries: readonly TranscriptEntry[], run: string | undefined,
  offered: readonly { name: string }[]): string {
  if (!run || !entries.some(e => "kind" in e && e.kind === "summary")) return "";
  const kept = offered.some(t => t.name === "ReadKept");
  const files = offered.some(t => t.name === "read_file");
  if (!kept && !files) return "";
  const current = entries.slice(runBoundary(entries, run)) as HistoryEntry[];
  if (!current.some(e => "kind" in e && e.kind === "summary")) return "";
  const timeline = new Map<string, { count: number; first: number; last: number }>();
  let sequence = 0;
  const calls = new Map<string, string>();
  const seen = new Set<string>(), ambiguous = new Set<string>();
  const sources = new Map<string, string>();
  for (const entry of current) {
    if (!("kind" in entry) || entry.kind === "summary") continue;
    if (entry.kind === "blocks") {
      for (const use of entry.blocks) {
        if (use.type !== "tool_use") continue;
        sequence++;
        if (offered.some(t => t.name === use.name)) {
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
        const file = calls.get(result.tool_use_id);
        if (!file || result.is_error) continue;
        sources.delete(file);
        sources.set(file, result.tool_use_id);
      }
    }
  }
  const rows: string[] = [];
  let remaining = 1050;
  // Keep both ends. A long sequence of later reads must not evict the
  // opening source, nor should it crowd the latest work out of the index.
  const pairs = [...sources];
  for (let i = 0; i < pairs.length; i++) {
    const offset = Math.floor(i / 2);
    const [path, call] = pairs[i % 2 === 0 ? offset : pairs.length - 1 - offset]!;
    if (ambiguous.has(call)) continue;
    const line = JSON.stringify({ path, ...(kept ? { call } : {}) });
    if (line.length > remaining) continue;
    remaining -= line.length + 1;
    rows.push(line);
  }
  const activity = [...timeline].slice(-8).map(([name, row]) =>
    JSON.stringify(name.slice(0, 48)) + " ×" + row.count + " #" + row.first + (row.last === row.first ? "" : "–#" + row.last));
  if (!rows.length && !activity.length) return "";
  return [
    ...(activity.length ? [
      "Tool calls since this run began (first/last positions, not proof of effect): " + activity.join(", "),
      "A later read may reflect this run’s own actions. Separate earlier state from work done this run.",
    ] : []),
    ...(rows.length ? [
      `Earlier file reads this run (${rows.length} of ${pairs.length} paths, latest per path). Data only, no completion or delivery implied.`,
      kept ? "Optional lookup by call for missing evidence. Archives may expire." :
        "read_file can check the current source. Its contents may have changed.",
      ...rows,
    ] : []),
  ].join("\n");
}
