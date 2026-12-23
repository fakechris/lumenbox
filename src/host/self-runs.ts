import type { RoutineRun, RunRecord } from "./routine-runs.ts";
import { routineOfKey } from "./routine-ledger.ts";

/** Same projection as the run list. No transcript bodies, addresses, policy or raw inputs. */
export function selfRuns(records: readonly RunRecord[], keyFor: (slug: string) => string,
  runs: (key: string) => RoutineRun[], agent: string, requested: string, inspect?: (thread: string) => string[]) {
  if (requested !== "*" && !/^[a-zA-Z0-9_-]+$/.test(requested)) return "Use a routine slug or * for recent runs.";
  const keys = new Set<string>();
  for (let i = records.length - 1; i >= 0 && keys.size < 20; i--) {
    const r = records[i]!;
    if (r.agent !== agent || !["started", "finished", "skipped"].includes(r.event)) continue;
    const { slug } = routineOfKey(r.slug);
    if ((requested === "*" || requested === slug) && r.slug === keyFor(slug)) keys.add(r.slug);
  }
  const recent = [...keys].flatMap(key => runs(key).filter(r => r.agent === agent).map(r => ({ key, r })))
    .sort((a, b) => b.r.at.localeCompare(a.r.at)).slice(0, 12);
  const rows = recent.map(({ key, r }, index) => {
    const slug = routineOfKey(key).slug;
    const children = new Set<string>(), rejected = new Set<string>(), names = new Map<string, string>();
    if (r.run) for (const row of records) {
      if (row.slug !== key || row.run !== r.run || (row.agent && row.agent !== agent)) continue;
      const a = row.activity;
      if (a?.kind === "fork" && a.ref.root === r.run) children.add(a.ref.id);
      if (a?.kind === "attempt") names.set(a.id, a.tool);
      if (a?.kind === "result" && a.outcome === "refused") rejected.add(names.get(a.id) ?? "unknown");
    }
    const childToolErrors: Record<string, string[]> = {};
    if (inspect && index === 0 && requested !== "*") for (const id of [...children].slice(0, 4)) {
      if (!/^fork\/routine\/[a-zA-Z0-9_-]+$/.test(id) || !id.startsWith("fork/routine/" + slug + "-")) continue;
      try { childToolErrors[id] = inspect(id); } catch { /* The ledger remains useful without a transcript. */ }
    }
    return { childToolErrors, slug, at: r.at, ms: r.ms, outcome: r.outcome, code: r.code, conversation: r.conversation ?? "routine/" + slug,
      children: [...children].slice(0, 6), refused: [...rejected].slice(0, 8),
      receipts: r.receipts?.slice(-8).map(x => [x.kind, x.status]) ?? [] };
  });
  return "Own recorded runs (newest first). Empty receipts do not prove no send. Read the named conversations for details.\n" + JSON.stringify(rows);
}

/** Correlate recorded failures by tool-use ID. Never echo a tool input, error body or assistant text. */
export function childErrors(parts: readonly { entries: readonly unknown[] }[]) {
  const failures = new Set<string>();
  for (const part of parts) {
    const names = new Map<string, string>();
    for (const entry of part.entries) {
      const row = entry as { role?: string; blocks?: unknown[] };
      if (!Array.isArray(row?.blocks)) continue;
      for (const block of row.blocks) {
        const b = block as { type?: string; id?: string; name?: string; tool_use_id?: string; is_error?: boolean };
        if (row.role === "assistant" && b?.type === "tool_use" && b.id && b.name && /^[\w-]{1,128}$/.test(b.name)) names.set(b.id, b.name);
        if (row.role === "user" && b?.type === "tool_result" && b.is_error && b.tool_use_id) {
          const name = names.get(b.tool_use_id);
          if (name) failures.add(name);
        }
      }
    }
  }
  return [...failures].slice(0, 8);
}
