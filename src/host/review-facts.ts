/** Read-only projections. Supply the authorized scheduler slice or a single installation snapshot.
 * No text, filenames, addresses or business-specific vocabulary in transport facts. */
import type { RunRecord } from "./routine-runs.ts";
import type { RoutineResultRecord } from "./routine-resolve.ts";
import type { RoutineOrigin } from "./routine-process.ts";
import type { RoutineRevisions } from "./routine-revisions.ts";

export function activityFacts(rows: readonly RunRecord[]) {
  const called = new Set<string>(), returned = new Set<string>(), jobs = new Set<string>(), forks = new Set<string>();
  for (const row of rows) {
    const a = row.activity;
    if (row.event !== "execution" || !a) continue;
    if (a.kind === "attempt") called.add(a.id);
    if (a.kind === "result") returned.add(a.id);
    if (a.kind === "job") jobs.add(a.ref.id);
    if (a.kind === "fork") forks.add(a.ref.id);
  }
  return { attempts: called.size, paired: [...called].filter(id => returned.has(id)).length,
    unmatchedResults: [...returned].filter(id => !called.has(id)).length, jobs: jobs.size, forks: forks.size };
}

export type Progress = {
  artifact: string; object: string; version: string; observed: number; summary: string;
};
type Decisions = ReturnType<RoutineRevisions["history"]>;

export function outcomeFacts(source: RoutineOrigin, agent: string, slug: string,
  results: readonly RoutineResultRecord[], decisions: Decisions, version: string | undefined,
  progress: readonly Progress[] = [], cutoff = Infinity) {
  const latest = new Map<string, RoutineResultRecord>();
  for (const r of results) {
    if (r.slug === slug && r.agentId === agent && r.source?.runId === source.runId &&
      r.source.key === source.key && r.source.messageId === source.messageId &&
      r.source.inputDigest === source.inputDigest && Date.parse(r.at) <= cutoff) latest.set(r.id, r);
  }
  const reports = [...latest.values()].map(r => {
    const file = r.reportFile;
    const links = file?.status === "saved" && /^[a-f0-9]{64}$/.test(file.sha256)
      ? progress.filter(p => p.artifact === file.sha256 && p.observed <= cutoff) : [];
    const objects = new Set(links.map(p => p.object));
    return {
      target: r.deliver === "main" ? "main" : r.deliver ? "channel" : "local",
      statusOnly: !!r.ownerStatus,
      textStatus: r.delivered === true ? "delivered" : r.queued ? "queued" : r.deliveryError ? "failed" :
        r.silent || r.verdict === "silent" ? "silent" : "unconfirmed",
      attachment: file?.status ?? "unrecorded",
      // Content equality proves which artifact was saved. Current progress can be newer.
      observations: objects.size === 1 ? links.map(({ object, version, observed, summary }) => ({ object, version, observed, summary })) : [],
      ambiguousArtifact: objects.size > 1,
    };
  });
  // Only the exact approved revision that ran. Never infer authority from a later decision.
  const d = decisions.find(x => x.agent === agent && x.key === source.key && x.base === source.definition &&
    x.id === version && Date.parse(x.at) <= cutoff);
  const guidance = d ? { id: d.id, at: d.at, replaces: d.parent, restored: d.restored } : undefined;
  return { reports, guidance };
}
