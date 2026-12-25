/**
 * A routine's run history and the failure pause, from the page (INV-1665).
 *
 * `GET /api/schedules/runs?slug=&boxId=` is read like `/api/schedules`: a run is no more secret than that
 * the routine exists, except that a run by an agent this caller may not read is left out, and a routine in a box they
 * may not enter is not there. The reading is routine-runs-read.ts's, which `GET /api/v1/routines/{id}/runs` is built
 * from too (INV-2711). Changing K — how many failures in a row pause a routine — is a driver's call, like pausing
 * one by hand. Resuming goes through `POST /api/schedules/resume`, the "Turn on" button's route, so a routine
 * has one way back on whoever stopped it.
 *
 * `POST /api/schedules/check` tries a routine's own check (routine-check.ts, INV-2653): it runs the routine's
 * script in its box, so it is a driver's call like "Run now", and answers with what the script said both times.
 */

import type { Scheduler } from "../host/schedule.ts";
import { routineReview, type reviewDeps } from "./routine-review.ts";
import { apiError } from "./api-error.ts";
import { type RunLook, routineRunsFor } from "./routine-runs-read.ts";
import { sliceRun } from "./routine-run-process.ts";
import type { TranscriptEpochs } from "../agents/transcript-bounded.ts";

export { runLookup } from "./routine-runs-read.ts";

export async function routineRunsRoute(
  route: string,
  url: URL,
  scheduler: Scheduler,
  deps: {
    review?: () => ReturnType<typeof reviewDeps>;
    readJson: () => Promise<Record<string, unknown>>;
    refused: () => boolean;
    by?: () => string | undefined;
    operator?: () => boolean;
    owner?: (agent: string) => string | undefined;
    /** Every stretch of a conversation as it is on disk, and those entries as the page draws a thread (INV-3256). */
    stretches?: (agentId: string, conversation: string) => TranscriptEpochs;
    display?: (entries: readonly unknown[], agentId: string, conversation: string) => unknown[];
  } & RunLook
): Promise<{ status: number; body: unknown } | undefined> {
  const mayConfirm = (agent: string, by: string) => {
    const owner = deps.owner?.(agent);
    return deps.mayReadAgent(agent) && (owner ? owner === by : deps.operator?.() === true);
  };
  if (route === "GET /api/schedules/runs") {
    const limit = Math.max(1, Math.min(100, Number(url.searchParams.get("limit") ?? 20) || 20));
    const boxId = url.searchParams.get("boxId") || undefined; // the row's box: two boxes may each have a routine of the slug (INV-2756)
    const slug = url.searchParams.get("slug") ?? "", read = await routineRunsFor(scheduler, slug, limit, deps, boxId);
    // A routine in a box this caller may not enter is not there, as `/api/schedules` does not list it (INV-2787).
    if (!read) return { status: 404, body: apiError("routine-unknown", { slug }) };
    const by = deps.by?.();
    const waiting = by ? scheduler.incidents.waiting(scheduler.keyOf({ slug, boxId: boxId ?? read.boxId })).filter(row => {
      const agent = deps.agentOf(row.agent, boxId ?? read.boxId)?.id;
      return agent && mayConfirm(agent, by);
    }).map(row => deps.owner?.(deps.agentOf(row.agent, boxId ?? read.boxId)!.id) ? row : { ...row, operational: true }) : [];
    const isolation = by && deps.operator?.() ? scheduler.isolationPending(scheduler.keyOf({ slug, boxId: boxId ?? read.boxId })) : undefined;
    const agent = isolation?.agent && deps.agentOf(isolation.agent, boxId ?? read.boxId)?.id;
    if (agent && isolation && deps.mayReadAgent(agent)) Object.assign(read, { isolationRun: isolation.run });
    return { status: 200, body: waiting.length ? { ...read, waiting } : read };
  }
  if (route === "GET /api/schedules/runs/process" && deps.stretches && deps.display) {
    // Read through the same reading as the run list: a run of an agent, or in a box, this caller may not read is not there.
    const boxId = url.searchParams.get("boxId") || undefined, slug = url.searchParams.get("slug") ?? "", id = url.searchParams.get("run") ?? "";
    const read = await routineRunsFor(scheduler, slug, 100, deps, boxId), at = read?.runs.findIndex(run => run.run !== undefined && run.run === id) ?? -1;
    if (!read || at < 0) return { status: 404, body: apiError("routine-run-unknown", { slug }) };
    const run = read.runs[at]!, next = read.runs.slice(0, at).reverse().find(later => later.conversation === run.conversation && later.agentId === run.agentId);
    // A run from before routines had a conversation of their own happened in somebody's chat: it is read there, not here.
    if (run.agentId === undefined || run.own !== true || run.conversation === undefined) return { status: 200, body: { run, entries: [], coverage: "none", elsewhere: true } };
    const slice = sliceRun(deps.stretches(run.agentId, run.conversation), { id, startedAt: run.at }, next?.at);
    return { status: 200, body: { run, ...(slice.brief !== undefined ? { brief: slice.brief } : {}), entries: deps.display(slice.entries, run.agentId, run.conversation),
      coverage: slice.coverage, ...(slice.inferred ? { inferred: true } : {}) } };
  }
  if (route === "POST /api/schedules/review" && deps.review) {
    if (deps.refused()) return { status: 0, body: null };
    const body = await deps.readJson().catch(() => undefined);
    if (!body || typeof body !== "object" || Array.isArray(body)) return { status: 400, body: apiError("body-invalid") };
    return routineReview(scheduler, body, deps.review());
  }
  if (route === "POST /api/schedules/receipt") {
    if (deps.refused()) return { status: 0, body: null };
    const body = await deps.readJson(), by = deps.by?.();
    const boxId = typeof body.boxId === "string" && body.boxId ? body.boxId : undefined;
    if (!by || !deps.mayReadBox(boxId)) return { status: 403, body: apiError("box-not-yours") };
    const key = scheduler.keyOf({ slug: String(body.slug ?? ""), boxId });
    if ("leaveUnknown" in body) {
      const closed = scheduler.incidents.leaveUnknown(key, body.leaveUnknown, by, agent => {
        const member = deps.agentOf(agent, boxId);
        return !!member && mayConfirm(member.id, by);
      });
      return closed ? { status: 200, body: { ok: true } } : { status: 409, body: apiError("routine-receipt-unavailable") };
    }
    if (body.verifiedStopped === true) {
      const pending = scheduler.isolationPending(key), agent = pending?.agent && deps.agentOf(pending.agent, boxId)?.id;
      if (!deps.operator?.() || !agent || !deps.mayReadAgent(agent)) return { status: 403, body: apiError("box-not-yours") };
      return scheduler.attestIsolation(key, String(body.run), by) ? { status: 200, body: { ok: true } } : { status: 409, body: apiError("routine-receipt-unavailable") };
    }
    const confirmed = typeof body.delivered === "boolean" && scheduler.incidents.confirm(key, String(body.run), String(body.id), body.delivered, by, agent => {
      const id = deps.agentOf(agent, boxId)?.id;
      return !!id && mayConfirm(id, by);
    });
    return confirmed ? { status: 200, body: { ok: true } } : { status: 409, body: apiError("routine-receipt-unavailable") };
  }
  if (route === "POST /api/schedules/check") {
    if (deps.refused()) return { status: 0, body: null };
    const body = await deps.readJson(), slug = String(body.slug ?? ""), boxId = typeof body.boxId === "string" && body.boxId !== "" ? body.boxId : undefined;
    const entry = (await scheduler.status()).find(row => row.slug === slug && row.check !== undefined && (boxId === undefined || scheduler.keyOf(row) === scheduler.keyOf({ slug, boxId })));
    // The script runs as the routine's agent and its answer comes back: only for a caller who may read that agent.
    if (!entry) return { status: 409, body: apiError("routine-unknown", { slug }) };
    const runner = scheduler.runnerDecision({ slug, ...(entry.agent !== undefined ? { runAs: entry.agent } : {}), ...(entry.boxId !== undefined ? { boxId: entry.boxId } : {}) }).agent;
    if (!deps.mayReadBox(entry.boxId) || (runner !== undefined && !deps.mayReadAgent(deps.agentOf(runner, entry.boxId)?.id ?? runner))) return { status: 403, body: apiError("routine-check-forbidden") };
    const tried = await scheduler.checks.try(slug, boxId ?? entry.boxId);
    return tried.ok ? { status: 200, body: tried } : { status: 409, body: { error: tried.reason } };
  }
  if (route === "POST /api/schedules/rerun-missed") {
    if (deps.refused()) return { status: 0, body: null };
    const body = await deps.readJson(), slug = String(body.slug ?? ""), boxId = typeof body.boxId === "string" && body.boxId !== "" ? body.boxId : undefined;
    const entry = (await scheduler.status({ includeListeners: true })).find(row => row.slug === slug && (boxId === undefined || scheduler.keyOf(row) === scheduler.keyOf({ slug, boxId })));
    if (entry === undefined) return { status: 404, body: apiError("routine-unknown", { slug }) };
    if (typeof body.since !== "string" || typeof body.count !== "number") return { status: 400, body: apiError("routine-window-required") };
    {
      const runner = scheduler.runnerDecision({ slug, ...(entry.agent !== undefined ? { runAs: entry.agent } : {}), ...(entry.boxId !== undefined ? { boxId: entry.boxId } : {}) }).agent;
      if (!deps.mayReadBox(entry.boxId) || (runner !== undefined && !deps.mayReadAgent(deps.agentOf(runner, entry.boxId)?.id ?? runner))) {
        return { status: 403, body: apiError("box-not-yours") };
      }
    }
    const reran = await scheduler.rerunMissed(slug, boxId ?? entry.boxId, { since: body.since, count: body.count });
    return reran.ok ? { status: 200, body: { ok: true } } : { status: 400, body: { error: reran.reason } };
  }
  if (route === "GET /api/schedules/pause-after") return { status: 200, body: { pauseAfter: scheduler.holds.pauseAfter } };
  if (route !== "POST /api/schedules/pause-after") return undefined;
  if (deps.refused()) return { status: 0, body: null };
  const body = await deps.readJson();
  try {
    scheduler.setPauseAfter(Number(body.pauseAfter));
  } catch (error) {
    return { status: 400, body: { error: error instanceof Error ? error.message : String(error) } };
  }
  return { status: 200, body: { pauseAfter: scheduler.holds.pauseAfter } };
}
