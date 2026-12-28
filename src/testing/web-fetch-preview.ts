// Offline comparison only. Never change what the live turn sends or keeps.
import { archiveView } from "../host/evidence-view.ts";
import { parseReadOutcome, withReadOutcome } from "../host/read-outcome.ts";
import { findKeptResult } from "../host/results.ts";
import { sha256 } from "../host/fetched.ts";

type Item = { name: string; call: string; text: string; full?: boolean };
type Scope = { agentId: string; conversation: string; home: string; readKept: boolean };

// The budget applies only to eligible pages. Neither an archive marker nor
// possession of a call ID is proof that the missing text can be read back.
export function previewBatch(items: Item[], scope: Scope, budget: number): string[] {
  const original = items.map(item => archiveView(item.text));
  if (!scope.readKept || !Number.isSafeInteger(budget) || budget <= 0) return original;
  const eligible = items.map((item, i) => {
    if (item.full || item.name !== "WebFetch" || parseReadOutcome(item.text)?.completeness !== "full") return false;
    const saved = findKeptResult(item.call, scope, scope.home);
    return saved?.tool === item.name && saved.sha256 === sha256(saved.text) && archiveView(saved.text) === original[i];
  });
  const share = Math.floor(budget / Math.max(1, eligible.filter(Boolean).length));
  return original.map((text, i) => {
    if (!eligible[i] || text.length <= share) return text;
    const source = text.indexOf("\nSource: ");
    const end = text.indexOf("\n", source + 1);
    const start = text.indexOf("\n") + 1;
    if (source < start || end < 0) return text;
    const header = withReadOutcome({
      completeness: "clipped",
      hint: `Preview only. ReadKept call ${JSON.stringify(items[i]!.call)} for more. Range offsets refer to the original result (${text.length} chars).`,
    }, "");
    const stop = start + share - header.length;
    // When even the source would be cut, keep the original instead.
    if (stop <= end) return text;
    const excerpt = text.slice(start, stop).replace(/[\uD800-\uDBFF]$/, "");
    return header + excerpt;
  });
}
