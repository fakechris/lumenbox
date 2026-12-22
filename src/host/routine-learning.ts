/** Facts derived from the scheduler journal. A repeated outcome is a reason to
 * investigate, not evidence that a procedure is wrong or permission to retry. */
import { reviewNotice } from "./review-observation.ts";
import { receiptReview } from "./routine-feedback.ts";
import type { RoutineRun, RunRecord } from "./routine-runs.ts";
import { type RevisionKey, type RoutineRevisions, supplement } from "./routine-revisions.ts";
import { type RoutineProcess, routineSource } from "./routine-process.ts";
import type { RunToken } from "./routine-runs-live.ts";

export function sameRevision(run: RoutineRun, scope: RevisionKey, version: string) {
  return run.agent === scope.agent && run.source?.key === scope.key && !!run.source.triggerLength &&
    !!run.run && run.run === run.source.runId && (run.process?.definition ?? run.source.definition) === scope.base &&
    (!run.source.definition || run.source.definition === scope.base) && (run.process?.amendment ?? scope.base) === version;
}

export function failedRun(run: RoutineRun) {
  return ["blocked", "failed", "partial", "unreported", "interrupted"].includes(run.outcome);
}

export function latestSends(run: RoutineRun) {
  const sends = new Map<string, string>();
  for (const receipt of run.receipts ?? []) {
    if (receipt.kind === "send") sends.set(receipt.id, receipt.status);
  }
  return [...sends.values()];
}

function separate(a: RoutineRun, b: RoutineRun) {
  return a.run !== b.run && a.trigger === b.trigger && a.conversation === b.conversation &&
    a.authority?.generation === b.authority?.generation && a.authority?.host === b.authority?.host &&
    a.source?.messageId !== b.source?.messageId && a.source?.resumedFrom !== b.run &&
    b.source?.resumedFrom !== a.run && !a.alertIds?.some(id => b.alertIds?.includes(id));
}

/** A quiet run needs no send receipt. A known attempt with an uncertain result
 * cannot stand in for success. Absence of a tracked send proves no delivery. */
export function controlFor(failure: RoutineRun, other: RoutineRun) {
  return (other.outcome === "done" || other.outcome === "noop") && !other.source?.resumedFrom &&
    other.retry === undefined && other.effect !== "unknown" && latestSends(other).every(s => s === "delivered") &&
    separate(failure, other);
}

export function repeatNotice(runs: readonly RoutineRun[], scope: RevisionKey, version: string, trigger: string | undefined) {
  const recent: RoutineRun[] = [];
  for (const run of runs) {
    if (["skipped", "running", "unchanged", "observed"].includes(run.outcome)) continue;
    recent.push(run);
    if (recent.length === 2) break;
  }
  const [last, prior] = recent;
  if (!last || !prior || !trigger || last.trigger !== trigger || !failedRun(last) ||
      prior.outcome !== last.outcome || prior.code !== last.code || !separate(last, prior)) return "";
  if ([last, prior].some(r => !sameRevision(r, scope, version) || r.retry !== undefined || r.source?.resumedFrom)) return "";
  return "\n\n[repeat outcome] Two recent runs of this version ended " + last.outcome +
    ". Check whether the cause still applies before repeating the approach. Use current evidence and permissions. Do not replay past actions.";
}

/** Record the exact prompt that ran. The original trigger stops before the
 * historical context, learning hint and owner-approved supplement. */
export function prepareGuidance(run: RunToken, agent: string, prompt: string, triggerLength: number,
  definition: string | undefined, process: RoutineProcess | undefined, revisions: RoutineRevisions,
  needsSource: boolean, recent: () => RoutineRun[], records: readonly RunRecord[]) {
  if (definition) {
    const scope = { key: run.key, agent, base: definition };
    const amendment = process && revisions.history(scope).at(-1);
    if (!run.resumedFrom && run.trigger !== "retry") {
      const history = recent(), version = amendment?.id ?? definition;
      prompt += repeatNotice(history, scope, version, run.trigger);
      if (run.trigger === "window" && run.conversation && !run.alertIds?.length)
        prompt += reviewNotice(history, run.conversation, r => sameRevision(r, scope, version));
    }
    if (run.trigger === "window" && run.conversation && !run.resumedFrom && !run.alertIds?.length) {
      run.receiptReview = receiptReview(records, scope, amendment?.id ?? definition, run.conversation);
    }
    if (amendment) prompt += supplement(amendment.text);
    if (process) process = { ...process, definition, ...(amendment ? { amendment: amendment.id } :
      revisions.inactive(scope) ? { guidanceInactive: true } : {}) };
  }
  if (needsSource || process || run.trigger === "event") {
    run.source = { ...routineSource(run, prompt), triggerLength, ...(definition ? { definition } : {}),
      ...(run.resumedFrom ? { resumedFrom: run.resumedFrom } : {}) };
  }
  return { prompt, process };
}

/** The report observation survives an independent failure. Only matching declarations count. */
export function finishedReview(run: RunToken, result: RunRecord["result"]) {
  return {
    ...(run.followup ? { followup: run.followup } : {}),
    ...(run.declared?.reviewedReceipts && run.declared.outcome === result ? { reviewedReceipts: run.declared.reviewedReceipts } : {}),
    ...(result === "blocked" && run.declared?.outcome === "blocked" ? { declaredBlocked: true } : {}),
  };
}
