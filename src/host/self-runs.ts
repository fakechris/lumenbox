import { runsOf, type RoutineRun, type RunRecord } from "./routine-runs.ts";
import { routineOfKey } from "./routine-ledger.ts";

import { runPage, turnPage, type OwnRuns, type Turns } from "./own-evidence.ts";

export function ownReader(records: readonly RunRecord[], agent: string, box: string, keyFor: (slug: string) => string,
  running: (key: string) => boolean, inspect: (id: string) => string[], source: string | (() => string), turns?: Turns): OwnRuns {
  return (selector, from = 0, work, sources) => {
    const availability = typeof source === "string" ? source : source();
    if (selector === "@") return turnPage(agent, box, from, turns, undefined, work, sources);
    const match = /^([a-zA-Z0-9_-]+)\/[a-zA-Z0-9_-]+(?:\/turns)?$/.exec(selector);
    if (match) return runPage(records, agent, box, keyFor(match[1]!), selector, from, availability, turns);
    // Starts, finishes and holds change the routine across runners. Fold them before
    // selecting owned runs. A receipt from another runner can never add evidence.
    const history = records.filter(r => r.event !== "receipt" || !r.agent || r.agent === agent);
    return selfRuns(history, keyFor, key => runsOf(history, key, { limit: records.length, running: running(key), review: true }),
      agent, selector, inspect, from, availability);
  };
}

/** Same projection as the run list. No transcript bodies, addresses, policy or raw inputs. */
export function selfRuns(records: readonly RunRecord[], keyFor: (slug: string) => string,
  runs: (key: string) => RoutineRun[], agent: string, requested: string, inspect?: (thread: string) => string[], from = 0, availability = "retained") {
  if (requested !== "*" && !/^[a-zA-Z0-9_-]+$/.test(requested)) return "Use a routine slug or * for recent runs.";
  const keys = new Set<string>();
  for (let i = records.length - 1; i >= 0 && keys.size < 20; i--) {
    const r = records[i]!;
    // Include windows without a turn. Only a line naming this agent can establish ownership.
    if (r.agent !== agent || !["started", "finished", "skipped", "unchanged", "observed", "held", "ended"].includes(r.event)) continue;
    const { slug } = routineOfKey(r.slug);
    if ((requested === "*" || requested === slug) && r.slug === keyFor(slug)) keys.add(r.slug);
  }
  const all = [...keys].flatMap(key => [...runs(key).filter(r => r.agent === agent), ...holdsOf(records, key, agent)].map(r => ({ key, r })))
    .sort((a, b) => b.r.at.localeCompare(a.r.at));
  const recent = all.slice(from, from + 12);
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
    let failedReads = 0;
    const childToolErrors: Record<string, string[]> = {};
    if (inspect && from === 0 && index === 0 && requested !== "*") for (const id of [...children].slice(0, 4)) {
      if (!/^fork\/routine\/[a-zA-Z0-9_-]+$/.test(id) || !id.startsWith("fork/routine/" + slug + "-")) continue;
      try { childToolErrors[id] = inspect(id); } catch { failedReads++; }
    }
    if (r.outcome === "unchanged") return { slug, at: r.at, outcome: r.outcome };
    if (r.outcome === "observed" || r.outcome === "ended") return { slug, at: r.at, outcome: r.outcome, ...(r.code !== undefined ? { code: r.code } : {}) };
    if (r.outcome === "held") return { slug, at: r.at, outcome: r.outcome, code: r.code, by: r.by, ...(r.resumedAt !== undefined ? { resumedAt: r.resumedAt } : {}) };
    return { childToolErrors, slug, run: r.run, check: r.check, main: r.followup?.main, attachment: r.followup?.attachment,
      childrenTotal: children.size, refusedTotal: rejected.size, childReadFailures: failedReads || undefined, at: r.at, ms: r.ms, outcome: r.outcome, code: r.code, conversation: r.conversation ?? "routine/" + slug,
      children: [...children].slice(0, 6), refused: [...rejected].slice(0, 8),
      effect: r.effect, retry: r.retry, retrying: r.retrying, ...receiptHistory(r.receipts) };
  });
  const more = all.length > from + 12 ? " nextFrom=" + (from + 12) : "";
  const scope = requested === "*" ? " Up to 20 recent routines. Query a slug for its history." : "";
  return `Own recorded runs (newest first). Source: ${availability} schedule records.${scope}${more} Detail: runs=slug/run. No visible record is inconclusive. ` +
    "Empty receipts do not prove no send. Read the named conversations for details. " +
    "unchanged: check found nothing new, no turn started. earlierReceipts counts older events by kind and status, not outstanding deliveries. " +
    "sendStatuses: latest status per transport in order first recorded in this run, not business IDs. omittedSendEvents are unlinked or beyond the first eight transports. " +
    "observed: it came due in `mode: observe` and nothing ran. held: paused until a person resumes it (resumedAt when one did). ended: it is over and will not run again.\n" + JSON.stringify(rows);
}

/** A retry or a human review can add another event for the same delivery. Keep the tail in order. */
function receiptHistory(events: RoutineRun["receipts"] = []) {
  const receipts = events.slice(-8).map(x => [x.kind, x.status]);
  if (!events.length) return { receipts };
  const counts = new Map<string, [string, string, number]>();
  let other = 0;
  for (let i = 0; i < events.length - 8; i++) {
    const { kind, status } = events[i]!;
    const key = kind + ":" + status;
    const entry = counts.get(key);
    if (entry) entry[2]++;
    else if (counts.size < 8) counts.set(key, [kind, status, 1]);
    else other++;
  }
  // The transport is the host's correlation key. Never return it or pair a result by proximity.
  const sends = new Map<string, string>();
  let omittedSendEvents = 0;
  for (const event of events) {
    if (event.kind !== "send") continue;
    const key = event.transport;
    if (key && (sends.size < 8 || sends.has(key))) sends.set(key, event.status);
    else omittedSendEvents++;
  }
  return { receipts, earlierReceipts: counts.size ? [...counts.values()] : undefined, omittedReceiptEvents: other || undefined,
    sendStatuses: sends.size ? [...sends.values()] : undefined, omittedSendEvents: omittedSendEvents || undefined };
}

type Held = { at: string; outcome: "held"; code: string; by: "host" | "person"; resumedAt?: string } & Partial<Pick<RoutineRun, "ms" | "run" | "conversation" | "receipts">>;

/**
 * The holds of one routine that name this agent, each with when it was lifted if it was. The code and who placed it, never the
 * sentence: a hold's reason can quote a failure or a card. The run list does not carry holds, so they are read from the ledger here.
 */
function holdsOf(records: readonly RunRecord[], key: string, agent: string): Held[] {
  const held: Held[] = [];
  let open: Held | undefined;
  for (const record of records) {
    if (record.slug !== key) continue;
    if (record.event === "resumed") { if (open !== undefined) open.resumedAt = record.at; open = undefined; }
    if (record.event !== "held") continue;
    open = record.agent === agent ? { at: record.at, outcome: "held", code: record.code ?? "held", by: record.by === undefined || record.by === "host" ? "host" : "person" } : undefined;
    if (open !== undefined) held.push(open);
  }
  return held;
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
