import { activityFacts, outcomeFacts, type Progress } from "./review-facts.ts";
import type { RoutineResultRecord } from "./routine-resolve.ts";
import { routineKeyIn } from "./routine-ledger.ts";
import { type Evidence, evidenceDigest, type ReviewScope } from "./review-evidence.ts";
import type { RunRecord } from "./routine-runs.ts";

type Extras = { results?: RoutineResultRecord[]; progress?: Progress[]; decisions?: Parameters<typeof outcomeFacts>[4] };

/** Metadata only. The caller supplies the authorized journal and resolves the installation's
 * own box before calling. Never fall back to names or join an orphaned receipt by time. */
export function reviewRun(
  scope: ReviewScope, records: readonly RunRecord[], run: string, cutoff: number, ownBox: string, extras: Extras = {},
): Evidence | undefined {
  if (!run.trim() || !Number.isSafeInteger(cutoff)) return;
  const rows = records.filter(r => r.run === run && r.slug === scope.routine &&
    (r.box ?? ownBox) === scope.box && Date.parse(r.at) <= cutoff);
  const starts = rows.filter(r => r.event === "started");
  const ends = rows.filter(r => r.event === "finished");
  const start = starts[0], end = ends[0];
  if (starts.length !== 1 || ends.length !== 1 || !start || !end ||
    start.agent !== scope.agent || end.agent !== scope.agent || rows.indexOf(start) >= rows.indexOf(end) ||
    Date.parse(start.at) > Date.parse(end.at)) return;
  // Keep late updates in arrival order. An unknown outcome never becomes a send permission.
  const receipts = [...new Map(rows.slice(rows.indexOf(start) + 1).flatMap(r => {
    const receipt = r.receipt;
    if (r.event !== "receipt" || !receipt?.id || (r.agent !== undefined && r.agent !== scope.agent) ||
        Date.parse(r.at) < Date.parse(start.at)) return [];
    const fingerprint = evidenceDigest(JSON.stringify([receipt.kind, receipt.id, receipt.attempt, receipt.digest, receipt.destination]));
    return [[fingerprint, { at: r.at, kind: receipt.kind, fingerprint, status: receipt.status }] as const];
  })).values()];
  const source = start.source;
  const related = source && source.runId === run && source.key === routineKeyIn(scope.routine, scope.box, ownBox)
    ? outcomeFacts(source, scope.agent, scope.routine, extras.results ?? [], extras.decisions ?? [],
      start.process?.amendment, extras.progress, cutoff) : undefined;
  const activity = activityFacts(rows.filter(r => !r.agent || r.agent === scope.agent));
  const body = JSON.stringify({
    started: start.at, finished: end.at, result: end.result, elapsedMs: end.ms, tokens: end.tokens,
    related, activity, windowObservation: end.followup, retried: start.retry !== undefined || !!start.retryOf, receipts,
  });
  return {
    scope, id: evidenceDigest(run), title: `Run ending ${end.at}`, digest: evidenceDigest(body),
    observed: receipts.reduce((t, r) => Math.max(t, Date.parse(r.at)), Date.parse(end.at)), read: () => body,
  };
}

/** A frozen installation snapshot. Select work by start time, including late receipts
 * from outside that window. A result's at is its creation time, not delivery time:
 * never use a newer snapshot to reconstruct an earlier decision. */
export type JournalSnapshot = Extras & {
  ownBox: string; from: number; through: number; captured: number; rows: RunRecord[];
};
export function journalEvidence(scope: ReviewScope, snapshot: JournalSnapshot): Evidence[] {
  const { ownBox, from, through, captured, rows } = snapshot;
  if (!ownBox || ![from, through, captured].every(Number.isSafeInteger) || from > through || through > captured)
    throw new Error("Invalid snapshot boundary");
  const groups = new Map<string, RunRecord[]>();
  for (const r of rows) {
    if (!r.run || r.slug !== scope.routine || (r.box ?? ownBox) !== scope.box) continue;
    const group = groups.get(r.run) ?? [];
    group.push(r);
    groups.set(r.run, group);
  }
  const results = new Map<string, RoutineResultRecord[]>();
  for (const r of snapshot.results ?? []) {
    if (!r.source) continue;
    const group = results.get(r.source.runId) ?? [];
    group.push(r);
    results.set(r.source.runId, group);
  }
  const items: Evidence[] = [];
  for (const [run, group] of groups) {
    if (!group.some(r => r.event === "started" && Date.parse(r.at) >= from && Date.parse(r.at) <= through)) continue;
    const item = reviewRun(scope, group, run, captured, ownBox, { ...snapshot, results: results.get(run) ?? [] });
    if (item) items.push(item);
  }
  return items;
}
