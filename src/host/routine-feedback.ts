/** Late transport evidence for scheduled reports. The journal remains the
 * source of truth. A review declaration acknowledges a check, never a send. */
import type { PolicyStamp } from "./routine-authority.ts";
import type { RunRecord } from "./routine-runs.ts";
import type { RevisionKey } from "./routine-revisions.ts";

type Update = { run: string; id: string; status: "delivered" | "not-delivered" };
type Send = { transport: string; digest: string; destination: string; status: string; conflict?: boolean };
type Window = { policy?: PolicyStamp; sends: Map<string, Send>; finished?: boolean };
const safeRun = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const safeDigest = /^[a-f0-9]{64}$/;

function matches(a: PolicyStamp | undefined, b: PolicyStamp) {
  return !!a && a.host === b.host && a.generation === b.generation && a.tools === b.tools && a.routes === b.routes;
}

/** Freeze at admission. Arrival order in the journal matters, including when
 * a receipt and finish share a timestamp. Never interpolate external fields. */
export function receiptReview(records: readonly RunRecord[], scope: RevisionKey, version: string, conversation: string) {
  const windows = new Map<string, Window>();
  const pending = new Map<string, Update>();
  for (const row of records) {
    const run = row.run;
    if (row.slug !== scope.key || row.agent !== scope.agent || !run || row.alertIds?.length) continue;
    if (row.event === "started") {
      if (row.trigger === "window" && !row.manual && !row.source?.resumedFrom && row.retry === undefined &&
        row.conversation === conversation && row.definition === scope.base && safeRun.test(run) &&
        (row.process?.amendment ?? scope.base) === version) windows.set(run, { sends: new Map() });
      continue;
    }
    const entry = windows.get(run);
    if (!entry) continue;
    if (row.event === "finished") {
      entry.finished = true;
      entry.policy = row.authority;
      if ((row.result === "done" || row.result === "noop") && Array.isArray(row.reviewedReceipts)) {
        for (const id of row.reviewedReceipts) {
          const prior = pending.get(id);
          if (prior && row.authority && matches(windows.get(prior.run)?.policy, row.authority)) pending.delete(id);
        }
      }
      continue;
    }
    const receipt = row.receipt;
    if (row.event !== "receipt" || !receipt || receipt.kind !== "send" || receipt.action !== "deliver_report" ||
      receipt.attempt !== run || !safeDigest.test(receipt.id)) continue;
    const { id, transport, digest, destination, status } = receipt;
    const previous = entry.sends.get(id);
    if (!previous) {
      if (!entry.finished && (status === "pending" || status === "queued") && transport && digest && destination)
        entry.sends.set(id, { transport, digest, destination, status });
      continue;
    }
    if (previous.conflict) continue;
    const terminal = previous.status === "delivered" || previous.status === "not-delivered";
    if (previous.transport !== transport || previous.digest !== digest || previous.destination !== destination ||
      (terminal && previous.status !== status)) {
      previous.conflict = true;
      pending.delete(id);
      continue;
    }
    if (terminal) continue;
    previous.status = status;
    if (entry.finished && (status === "delivered" || status === "not-delivered")) pending.set(id, { run, id, status });
  }
  const updates = [...pending.values()].map(item => ({ item, policy: windows.get(item.run)?.policy }));
  return (stamp: PolicyStamp): Update[] => updates.filter(u => matches(u.policy, stamp)).slice(0, 4).map(u => u.item);
}
