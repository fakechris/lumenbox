import type { UsageRecord } from "./usage.ts";

export type Batch = { names: string; calls: number; chars: number };
type Start = Pick<UsageRecord, "agentId" | "conversation" | "turnId" | "model" | "provider" | "round"> &
  { executionId: string; attempt: number; continuation: number };
type Entry = Partial<Start> & { id: string; purpose?: string; engine?: string; result?: { status?: string; stop?: string };
  tool?: { use: string; name?: string; status?: string; chars?: number } };
type Detail = { start?: Start; complete?: boolean; ended?: boolean; badStart?: boolean; invalid?: boolean; tools: Map<string, { name?: string; chars?: number }> };

function key(s: Start, round: number) {
  return JSON.stringify([s.agentId, s.conversation, s.turnId, s.executionId, s.continuation, s.provider, s.model, round]);
}

// The index may rotate between start, result and tool events. Do not use
// timestamps or arrival order to infer which call produced a result.
export function batchIndex(rows: UsageRecord[]) {
  const owners = new Map<string, UsageRecord | null>(), details = new Map<string, Detail>();
  const turns = new Set(rows.filter(r => r.kind === "turn" && r.call && r.round > 0).map(r => r.turnId));
  for (const r of rows) {
    if (!r.call || !r.turnId || !turns.has(r.turnId) || r.kind !== "turn") continue;
    owners.set(r.call, owners.has(r.call) ? null : r);
  }
  // Read whole files newest first. Events can follow their start in a newer
  // file, never precede it in an older one. Keep checking duplicates to EOF.
  const pending = new Set(owners.keys());
  function observe(e: Entry) {
    const owner = owners.get(e.id);
    if (!owner) return;
    let d = details.get(e.id);
    if (!d) { d = { tools: new Map() }; details.set(e.id, d); }
    if (e.agentId !== undefined) {
      pending.delete(e.id);
      if (d.start || e.purpose || e.engine || !e.executionId || !e.conversation ||
          !Number.isSafeInteger(e.attempt) || !Number.isSafeInteger(e.continuation) || !Number.isSafeInteger(e.round) ||
          e.turnId !== owner.turnId || e.agentId !== owner.agentId || e.conversation !== owner.conversation ||
          e.model !== owner.model || e.provider !== owner.provider || e.round !== owner.round) d.badStart = true;
      else d.start = { agentId: e.agentId, conversation: e.conversation, turnId: e.turnId, executionId: e.executionId,
        attempt: e.attempt!, continuation: e.continuation!, round: e.round, model: e.model, provider: e.provider };
    }
    if (e.result) {
      if (d.complete !== undefined) d.invalid = true;
      d.complete = e.result.status === "completed";
      d.ended = e.result.stop === "end_turn";
    }
    const t = e.tool;
    if (!t) return;
    const tool = d.tools.get(t.use) ?? {};
    if (!t.use) d.invalid = true;
    if (t.name !== undefined) {
      if (tool.name || typeof t.name !== "string" || !/^[a-zA-Z0-9_.-]{1,128}$/.test(t.name)) d.invalid = true;
      else tool.name = t.name;
    }
    if (t.status !== undefined) {
      if (tool.chars !== undefined || !Number.isSafeInteger(t.chars) || t.chars! < 0) d.invalid = true;
      else tool.chars = t.chars!;
    }
    d.tools.set(t.use, tool);
  }
  function finish() {
    // Attempt counters restart at each round. A repeated round is ambiguous,
    // even when one of its attempts has the same number as the next call.
    const rounds = new Map<string, Detail | null>(), batches = new Map<string, Batch>();
    for (const d of details.values()) {
      if (!d.start) continue;
      const k = key(d.start, d.start.round);
      rounds.set(k, rounds.has(k) ? null : d);
    }
    for (const [id, d] of details) {
      const s = d.start;
      if (!s || d.badStart || s.attempt !== 1 || s.round <= 0 || rounds.get(key(s, s.round)) !== d) continue;
      const prev = rounds.get(key(s, s.round - 1));
      if (!prev?.complete || prev.badStart || prev.invalid || (!prev.tools.size && !prev.ended)) continue;
      const names = new Set<string>();
      let chars = 0;
      for (const t of prev.tools.values()) {
        if (!t.name || t.chars === undefined) { chars = -1; break; }
        names.add(t.name);
        chars += t.chars;
      }
      if (chars >= 0) batches.set(id, { names: [...names].sort().join(" + "), calls: prev.tools.size, chars });
    }
    return batches;
  }
  return { needed: () => pending.size > 0, observe, finish };
}
