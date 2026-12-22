import { routineKeyIn, routineOfKey } from "../host/routine-ledger.ts";
import type { RoutineResultRecord } from "../host/routine-resolve.ts";
import { type ApiError, apiError } from "./api-error.ts";

interface Access {
  home: string;
  mayReadBox: (id: string) => boolean;
  mayReadAgent: (id: string) => boolean;
}

export function visibleResults(url: URL, results: { list(options: { slug?: string }): readonly RoutineResultRecord[] }, access: Access) {
  const slug = url.searchParams.get("slug") ?? undefined;
  const run = url.searchParams.get("run"), boxId = url.searchParams.get("boxId") || undefined;
  const key = slug === undefined ? undefined : routineKeyIn(slug, boxId, access.home);
  const limit = Math.max(1, Math.min(200, Number(url.searchParams.get("limit") ?? 50) || 50));
  if (run !== null && (!run || !slug)) return { results: [] };
  return { results: results.list(slug === undefined ? {} : { slug }).filter(entry =>
    (run === null || (entry.source?.runId === run && entry.source.key === key)) && visibleResult(entry, access)).slice(0, limit) };
}

export function visibleResult(entry: RoutineResultRecord, access: Access): boolean {
  return access.mayReadAgent(entry.agentId) && (!entry.source || access.mayReadBox(routineOfKey(entry.source.key).boxId ?? access.home));
}

/** A late transport receipt supersedes the initial attempt. Resolution alone
 * (push_now) says nothing about whether that attempt reached anyone. */
function reportDelivery(last: RoutineResultRecord, receipt?: string) {
  if (receipt === "not-delivered" || receipt === "delivered" || receipt === "queued") return receipt;
  if (last.deliveryError !== undefined) return "unconfirmed";
  if (last.queued) return "queued";
  if (last.delivered) return "delivered";
  if (last.deliver && (last.verdict === "pending" || (last.verdict !== "silent" && last.delivered === false))) return "pending";
  return last.deliver && last.text && last.verdict === "silent" ? "withheld" : undefined;
}

/** Join only on the key captured by the scheduler. Unscoped history remains in the results ledger. */
export function scheduleRows<T extends { slug: string; boxId?: string | undefined; runnerId?: string | undefined }>(
  schedules: readonly T[], results: readonly RoutineResultRecord[], access: Access,
  history: readonly import("../host/routine-runs.ts").RunRecord[] = []
) {
  const latest = new Map<string, RoutineResultRecord>();
  const attempts = new Map<string, { count: number; at: string; run: string }>();
  const identity = (key: string, agent: string, run: string) => JSON.stringify([key, agent, run]);
  const endings = new Map<string, typeof history[number]>();
  const receipts = new Map<string, string>();
  for (const item of history) {
    if (!item.run || !item.agent) continue;
    if (item.event === "finished" && item.result) endings.set(item.slug, item);
    if (item.event === "receipt" && item.receipt?.kind === "send" && item.receipt.action === "deliver_report") {
      receipts.set(identity(item.slug, item.agent, item.run), item.receipt.status);
    }
  }
  for (const entry of results) {
    if (!entry.source || !visibleResult(entry, access)) continue;
    const { key, runId } = entry.source;
    if (!latest.has(key)) latest.set(key, entry);
    if (entry.ownerStatus || !entry.deliver || entry.verdict === "silent") continue;
    const status = reportDelivery(entry, receipts.get(identity(key, entry.agentId, runId)));
    if (!status || status === "delivered") continue;
    const pending = attempts.get(key);
    if (pending) pending.count++;
    else attempts.set(key, { count: 1, at: entry.at, run: runId });
  }
  return schedules.filter(entry => access.mayReadBox(entry.boxId ?? access.home)).map(({ runnerId, ...entry }) => {
    const key = routineKeyIn(entry.slug, entry.boxId, access.home);
    const last = latest.get(key), terminal = endings.get(key);
    const end = terminal?.agent && access.mayReadAgent(terminal.agent) ? terminal : undefined;
    const row = { ...entry, ...(runnerId !== undefined && access.mayReadAgent(runnerId) ? { runnerId } : {}),
      ...(attempts.has(key) ? { outstandingReports: attempts.get(key) } : {}) };
    // A run that stopped before resolution (e.g. needs input) has no result line.
    // Never pair its status with a different run's report.
    const same = end && last?.source?.runId === end.run && last?.agentId === end.agent;
    if (end && !same && (!last || end.at >= last.at)) {
      return { ...row, lastResult: { at: end.at, run: end.run, result: end.result } };
    }
    if (!last) return row;
    if (last.ownerStatus) return { ...row, lastResult: {
      at: last.at, run: last.source?.runId, result: same ? end.result : last.result,
      text: last.text, ownerStatus: last.delivered ? "saved" : "unconfirmed",
    } };
    const delivery = reportDelivery(last, last.source && receipts.get(identity(key, last.agentId, last.source.runId)));
    const execution = same ? end.result : last.result;
    const result = execution && execution !== "done" ? execution :
      delivery === "unconfirmed" || delivery === "not-delivered" ? "blocked" :
      delivery === "queued" || delivery === "pending" ? "partial" : execution;
    return { ...row, lastResult: {
      ...(last.text ? { reportTarget: !last.deliver ? "history" : last.deliver === "main" ? "main" : "channel" } : {}),
      at: last.at, verdict: last.verdict, reason: last.reason, text: last.text.slice(0, 600),
      ...(result !== undefined ? { result } : {}), ...(delivery ? { delivery, executionResult: last.result } : {}), ...(last.source ? { run: last.source.runId } : {}), // the run it is of (INV-3277)
    } };
  });
}

/**
 * A webhook record by the routine's identity — its box and slug (INV-2785). Without a box, the one of that slug among the
 * boxes the caller may read; two are refused saying a box is needed, never one of them guessed.
 */
export function selectedHook<T extends { slug: string; boxId: string }>(
  hooks: readonly T[], slug: string, box: unknown, allowed: (id: string) => boolean,
): { record: T } | { status: 404 | 409; body: ApiError } {
  const rows = hooks.filter(row => row.slug === slug && (box === undefined || box === "" || row.boxId === box) && allowed(row.boxId));
  if (rows.length === 1) return { record: rows[0]! };
  return rows.length > 1 ? { status: 409, body: apiError("routine-ambiguous", { slug }) } : { status: 404, body: apiError("webhook-unknown", { slug }) };
}
