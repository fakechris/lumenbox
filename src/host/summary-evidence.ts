import { archiveView } from "./evidence-view.ts";
import type { HistoryEntry } from "./compaction.ts";

type Result = Extract<HistoryEntry, { kind: "results" }>["blocks"][number];

/** A truncation is a gap in evidence. Preserve the source and both ends, including
 * any existing spool pointer, without asserting the call is still readable. */
export function excerpt(text: string, id: string, limit = 1200): string {
  if (text.length <= limit) return text;
  const gap = `\n[… clipped, call ${id.slice(0, 128)}, ${text.length} chars …]\n`;
  const head = Math.ceil((limit - gap.length) * 2 / 3);
  return text.slice(0, head) + gap + text.slice(head + gap.length - limit);
}

function output(block: Result): string {
  const content = block.content;
  if (typeof content === "string") return content;
  return (content ?? []).flatMap(part => part.type === "text" ? [part.text] : []).join(" ");
}

/** Share the old aggregate allowance. Spend spare room from short results on
 * longer ones, smallest first. No change to the summary provider's input ceiling. */
export function resultExcerpts(entries: readonly HistoryEntry[]): (block: Result) => string {
  const outputs = entries.flatMap(e => "kind" in e && e.kind === "results" ? e.blocks.map(output) : []);
  let remaining = outputs.length * 1200;
  let count = outputs.length;
  let limit = 1200;
  for (const length of outputs.map(t => t.length).sort((a,b) => a-b)) {
    limit = Math.min(8192, Math.floor(remaining / count));
    if (length >= limit) break;
    remaining -= length;
    count--;
  }
  return block => `result${block.is_error ? " (error)" : ""}: ${excerpt(archiveView(output(block)), block.tool_use_id, limit)}`;
}
