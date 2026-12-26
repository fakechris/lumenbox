/** Join by the provider call's id, never by time or adjacency between unrelated conversations. */
export async function comparisons(files, lines, first) {
  const wanted = new Set(first.map(row => row.call).filter(Boolean));
  const found = new Map();
  if (!wanted.size) return found;
  for (const file of ["usage.jsonl.calls.jsonl.previous", "usage.jsonl.calls.jsonl"]) {
    if (!files.includes(file)) continue;
    for await (const row of lines(file)) {
      if (!wanted.has(row?.id)) continue;
      const data = found.get(row.id) ?? {};
      if (row.result?.prefix) data.prefix = row.result.prefix;
      if (row.context) {
        data.reduced = [...new Set((row.context.reductions ?? []).map(r => r.outcome)
          .filter(k => ["summary", "trim", "images"].includes(k)))];
        data.messages = row.context.messages;
      }
      found.set(row.id, data);
    }
  }
  return found;
}

// Categories describe observations on a single call. Report combinations, so counts add up.
export function describe(data) {
  const p = data?.prefix;
  const notes = [...(data?.reduced ?? [])];
  if (data?.messages === 1) notes.push("single-message");
  const comparison = p?.state === "compared";
  const detail = [];
  if (!comparison) notes.push(p?.state ?? "no-detail");
  else {
    notes.push(p.sameTurn ? "within-turn" : "across-turns");
    if (p.systemBlock) detail.push("system block #" + p.systemBlock);
    if (p.annotationAt) detail.push("annotation/wrapping #" + p.annotationAt);
    const changes = p.changes ?? [];
    notes.push(...(changes.length ? changes : [p.annotationAt ? "annotation/wrapping-only" : "unchanged"]));
    if (changes.some(c => ["toolSet", "toolOrder", "toolDefinition", "keyOrder"].includes(c)))
      detail.push("tool #" + (p.commonTools + 1) + " (+" + p.added + "/-" + p.removed + ")");
    if (changes.includes("history")) {
      const m = p.message;
      detail.push("message #" + (p.common + 1) + (m?.block ? " block #" + m.block : ""));
      if (m) notes.push(m.from === m.to ? m.from : m.from + "→" + m.to);
      if (m?.shorterResult) notes.push("shorter-result");
    }
    detail.push("gap " + p.gapMs + "ms");
  }
  return { label: notes.join("+"), detail: detail.join(", ") };
}
