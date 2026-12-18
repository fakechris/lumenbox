import { routineKeyIn, routineOfKey } from "../host/routine-ledger.ts";
import type { RoutineResultRecord } from "../host/routine-resolve.ts";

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

/** Join only on the key captured by the scheduler. Unscoped history remains in the results ledger. */
export function scheduleRows<T extends { slug: string; boxId?: string | undefined; runnerId?: string | undefined }>(
  schedules: readonly T[], results: readonly RoutineResultRecord[], access: Access
) {
  const latest = new Map<string, RoutineResultRecord>();
  for (const entry of results) {
    if (entry.source && !latest.has(entry.source.key) && visibleResult(entry, access)) latest.set(entry.source.key, entry);
  }
  return schedules.filter(entry => access.mayReadBox(entry.boxId ?? access.home)).map(({ runnerId, ...entry }) => {
    const last = latest.get(routineKeyIn(entry.slug, entry.boxId, access.home));
    const row = runnerId !== undefined && access.mayReadAgent(runnerId) ? { ...entry, runnerId } : entry;
    return last === undefined ? row : { ...row, lastResult: {
      at: last.at, verdict: last.verdict, reason: last.reason, text: last.text.slice(0, 600),
      ...(last.result !== undefined ? { result: last.result } : {}), ...(last.source ? { run: last.source.runId } : {}), // the run it is of (INV-3277)
    } };
  });
}

export function selectedHook<T extends { slug: string; boxId: string }>(
  hooks: readonly T[], slug: string, box: unknown, allowed: (id: string) => boolean
) {
  const rows = hooks.filter(row => row.slug === slug && (box === undefined || row.boxId === box) && allowed(row.boxId));
  return rows.length === 1 ? rows[0] : undefined;
}
