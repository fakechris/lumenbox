import { sameRequest } from "./delivery-evidence.ts";
import type { CurrentWork } from "../agents/work-attention.ts";
import type { TurnLedger } from "./resume.ts";
import type { RunRecord } from "./routine-runs.ts";
import type { ToolContext } from "./tools.ts";

import type { OutboxDrafts } from "./outbox-drafts.ts";

export type DraftReads = Pick<OutboxDrafts, "newId" | "record" | "waitingRoutine"> & Partial<Pick<OutboxDrafts, "list">>;
export type OwnRuns = ((selector: string, from?: number, work?: CurrentWork, sources?: WorkSources) => string) & {
  reviews?: (slug: string | undefined, from: number) => Promise<string>;
};
type WorkSources = Pick<ToolContext, "tasks" | "jobWatch" | "outbox">;
export type Turns = Pick<TurnLedger, "executionRecords">;
const limit = 16;
const absent = "No visible retained record for this reference. This does not establish that nothing happened.";
const page = (events: object[], from: number, source: string, availability: string, info: object) =>
  JSON.stringify({ source, availability, ...info, from, total: events.length,
    ...(events.length > from + limit ? { nextFrom: from + limit } : {}), events: events.slice(from, from + limit) });

export async function ownHistory(context: ToolContext, input: Record<string, unknown>): Promise<{ text: string; isError?: boolean }> {
  if (!context.ownRuns || context.side || context.audit || input.agent !== undefined)
    return { text: "Only your own run history is available in a regular turn.", isError: true };
  const from = input.from ?? 0;
  if (typeof from !== "number" || !Number.isSafeInteger(from) || from < 0)
    return { text: "Use a non-negative integer for from.", isError: true };
  try {
    const selector = String(input.runs);
    const services = /^:services(?:\/([A-Za-z0-9_.-]+))?$/.exec(selector);
    if (services) {
      const unavailable = () => ({ text: "Service review records unavailable. Retry the read.", isError: true });
      return context.ownRuns.reviews?.(services[1], from).then(text => ({ text }), unavailable) ?? unavailable();
    }
    const work = selector === "@" && context.work ? context.bus.workAttention?.byId(context.work.id) : undefined;
    return { text: context.ownRuns(selector, from, work, context) };
  } catch {
    return { text: "Run history read failed. No conclusion about delivery. Retry the read.", isError: true };
  }
}

/** Never join by agent name, timing, text or conversation alone. The run must have an owned start. */
export function runPage(records: readonly RunRecord[], agent: string, box: string, key: string, selector: string,
  from: number, availability: string, turns?: Turns) {
  const [, run, view] = selector.split("/");
  const mine = records.filter(r => r.slug === key && r.run === run && (!r.agent || r.agent === agent));
  if (!mine.some(r => r.event === "started" && r.agent === agent)) return availability + ". " + absent;
  if (view === "turns") return turnPage(agent, box, from, turns, run!);
  const events: object[] = [];
  const sends = new Map<string, number>();
  for (const row of mine) {
    const { event, at, activity: a, receipt: r } = row;
    if (event === "started") events.push({ event, at, retryOf: row.retryOf, check: row.check });
    if (event === "finished") events.push({ event, at, result: row.result, code: row.code, effect: row.effect,
      main: row.followup?.main, attachment: row.followup?.attachment });
    if (event === "execution" && a) {
      if (a.kind === "attempt") events.push({ at, kind: a.kind, id: a.id, tool: a.tool });
      if (a.kind === "result") events.push({ at, kind: a.kind, id: a.id, outcome: a.outcome, delivery: a.delivery });
      if ((a.kind === "job" || a.kind === "fork") && a.ref.root === run)
        events.push({ at, kind: a.kind, id: a.ref.id, parent: a.ref.parent });
    }
    if (event === "receipt" && r) {
      const ref = r.kind === "send" ? r.transport : undefined;
      if (ref && !sends.has(ref)) sends.set(ref, sends.size + 1);
      events.push({ at, event, kind: r.kind, status: r.status, send: ref ? sends.get(ref) : undefined,
        effectAttempt: r.kind === "effect" && r.detail && /^[a-f0-9-]{36}$/.test(r.detail) ? r.detail : undefined });
    }
  }
  return page(events, from, "routine ledger", availability, { run, turns: selector + "/turns",
    scope: "main is the main conversation delivery status, attachment is a separate file outcome. Recorded events only. send links one transport within this run, not a business ID. Missing receipts do not prove non-delivery." });
}

export function turnPage(agent: string, box: string, from: number, turns: Turns | undefined, run?: string, work?: CurrentWork, sources?: WorkSources) {
  if (!run && (!work || work.owner !== agent || work.isolated)) return absent + " This request does not include scheduled history. Use runs=* or runs=<routine slug>.";
  const events: object[] = [];
  if (work) for (const d of work.delegations ?? []) {
    if (d.request === work.id && d.from === agent)
      events.push({ kind: "delegation", id: d.id, turn: d.by?.turnId, at: d.at, settled: d.settled?.why, settledAt: d.settled?.at });
  }
  const ids = new Set<string>();
  let availability = "unavailable";
  if (turns) try {
    const source = turns.executionRecords();
    availability = source.partial ? "partial" : "retained";
    for (const r of source.records) {
      if (r.event !== "begin" || r.agentId !== agent || r.boxId !== box ||
          (run ? r.routineRunId !== run : r.workId !== work!.id)) continue;
      ids.add(r.id);
      events.push({ kind: "turn", turn: r.id, execution: r.executionId, at: r.at, attempt: r.attempt, task: r.taskBinding?.taskId });
    }
    for (const r of source.records) {
      if (!ids.has(r.id)) continue;
      if (r.event === "end") events.push({ kind: "end", turn: r.id, at: r.at, outcome: r.outcome?.how,
        retainedEvidence: r.evidence?.length });
      if (r.event === "step" && r.agentId === agent && r.boxId === box && r.phase === "end")
        events.push({ kind: "step", turn: r.id, at: r.at, tool: r.tool, outcome: r.outcome, error: r.isError });
    }
  } catch { availability = "read_failed"; }
  const coverage = work ? workLinks(events, work, ids, sources) : undefined;
  return page(events, from, "own turns and outgoing delegations", availability, { run, work: work?.id, status: work?.status, coverage,
    ...(work ? { scheduledHistory: "Separate from this request. Use runs=* or runs=<routine slug>." } : {}),
    scope: "Explicit links only. Retained evidence counts are not proof of delivery. Missing links are unknown." });
}

// The caller supplies only the current request. No arbitrary task, draft or job lookup.
function workLinks(events: object[], work: CurrentWork, turns: Set<string>, sources?: WorkSources) {
  const coverage = { jobs: "unavailable", drafts: "unavailable", files: "unavailable" };
  if (sources?.jobWatch) try {
    for (const job of sources.jobWatch.watchedJobs(work.id)) {
      if (job.agentId === work.owner && job.work?.owner === work.owner && job.work.epoch === work.epoch)
        events.push({ kind: "watchedJob", id: job.jobId });
    }
    coverage.jobs = "watched only";
  } catch { coverage.jobs = "read_failed"; }
  if (sources?.outbox?.list) try {
    for (const draft of sources.outbox.list()) {
      if (draft.agentId !== work.owner || draft.work?.id !== work.id || draft.work.owner !== work.owner ||
          draft.work.epoch !== work.epoch || draft.conversation !== work.conversation) continue;
      events.push({ kind: "draft", id: draft.id, at: draft.createdAt, approval: draft.status,
        delivered: draft.delivery?.delivered, uncertain: draft.delivery?.uncertain });
    }
    coverage.drafts = "linked drafts only";
  } catch { coverage.drafts = "read_failed"; }
  if (work.taskId && sources?.tasks) try {
    const task = sources.tasks.get(work.taskId);
    if (task?.assigneeId === work.owner && task.workRoot?.state.id === work.id && task.workRoot.state.epoch === work.epoch) {
      for (const file of task.deliverables ?? []) {
        if (file.by === work.owner && ((file.run && turns.has(file.run)) || (file.request && sameRequest(task, file))))
          events.push({ kind: "file", task: task.id, id: file.id, turn: file.run, at: file.at, size: file.size });
      }
      coverage.files = "request-linked task snapshots only";
    }
  } catch { coverage.files = "read_failed"; }
  return coverage;
}
