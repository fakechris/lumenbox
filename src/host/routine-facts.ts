import type { Draft } from "./outbox-drafts.ts";
import type { RoutineIncidents } from "./routine-incidents.ts";
import type { RoutineExecutions } from "./routine-execution.ts";
import type { Scheduled, Hooked, Listening } from "./routine-kinds.ts";
import type { RoutineOverlap } from "./routine-overlap.ts";
import type { RoutinePushes } from "./routine-push.ts";
import type { Run } from "./routine-runs-live.ts";
import type { SchedulerDeps } from "./schedule-deps.ts";

/** Projection only. The live execution, incident journal and Outbox own all transitions. */
export type ReadFacts = (agent: string, box: string | undefined) => string | undefined;
type Sources = {
  executions: Pick<RoutineExecutions, "open">;
  incidents: Pick<RoutineIncidents, "waiting">;
  pushes: Pick<RoutinePushes, "countFor">;
  overlap: Pick<RoutineOverlap, "countFor" | "delivered">;
  deps: Pick<SchedulerDeps, "homeBox" | "routineDrafts" | "now">;
};

// Push and window ledger bindings share the [box, path] source tuple. Only
// windows store the agent in the tuple; pushes carry it directly on the row.
// Admission always checks the complete binding, independently of these counts.
export function sameSource(binding: string, skill: Pick<Scheduled, "boxId" | "path">, windowAgent?: string) {
  try {
    const source = JSON.parse(binding);
    return Array.isArray(source) && source[0] === (skill.boxId ?? null) && source[1] === skill.path &&
      (windowAgent === undefined || source[2] === windowAgent);
  } catch { return false; }
}

// Never interpolate payloads, destinations, tool names, free-form details or external IDs.
// Only UUIDs from the execution ledger, receipt digests and Outbox handles are displayable.
const id = (raw: string | undefined) =>
  typeof raw === "string" && /^(?:[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}|[a-f0-9]{64}|ob-[a-f0-9]{8})$/.test(raw) ? raw : "?";

const count = (n: number | undefined) => n === undefined ? 0 : Number.isSafeInteger(n) && n >= 0 ? n : "?";

function group<T>(label: string, rows: T[], show: (row: T) => string) {
  return label + "=" + rows.length + (rows.length ? " [" + rows.slice(-3).map(show).join(", ") + (rows.length > 3 ? ", …" : "") + "]" : "");
}

function drafts(read: SchedulerDeps["routineDrafts"], agent: string, slug: string, box: string) {
  try {
    if (read) {
      const local = read().filter(d => d.agentId === agent && d.routine?.slug === slug && d.routine.boxId === box);
      const handle = (d: Draft) => id(d.id);
      return "Outbox: " + [
        group("awaiting approval", local.filter(d => d.status === "waiting"), handle),
        group("delivery unconfirmed", local.filter(d => d.status === "approved" && (!d.delivery || d.delivery.uncertain)), handle),
      ].join("; ");
    }
  } catch { /* Failure to inspect the Outbox is not proof of an empty queue. */ }
  return "Outbox unavailable";
}

export function bindFacts(run: Run, skill: Scheduled | Listening | Hooked, agent: string, sources: Sources): ReadFacts {
  const { executions, incidents, pushes, overlap, deps } = sources;
  const { key, id: runId } = run;
  const box = skill.boxId ?? deps.homeBox?.();
  return (reader, currentBox) => {
    const active = executions.open.get(key);
    if (!box || box !== currentBox || reader !== agent || run.routineSlug !== skill.slug ||
        run.state !== "taken" || active?.run !== runId || active.agent !== agent || !run.resources?.active) return;
    const pending = incidents.waiting(key, true).filter(item => item.agent === agent);
    const effects = pending.filter(item => item.receipt.kind === "effect");
    const sends = pending.filter(item => item.receipt.kind === "send");
    const buffered = overlap.countFor(key, agent, skill);
    const window = run.window, elapsed = window && Math.max(0, (deps.now?.().getTime() ?? Date.now()) - window.start);
    const duration = window && elapsed !== undefined ? Math.floor(elapsed / 1000) + "s" +
      (window.interval ? " (" + (elapsed / window.interval).toFixed(1) + " periods)" : "") : "";
    return [
      "## Current host records",
      "Run " + id(runId) + ". Queued pushes=" + pushes.countFor(key, agent, skill) +
        ". Windows: coalesced into this run=" + count(run.coalesced) + "; buffered=" + count(buffered),
      ...(window ? [
        "Fixed cutoff for this run " + window.cutoff + ". Elapsed " + duration + ". History compactions=" + count(window.compactions) +
        ". Host-channel receipt recorded=" + (overlap.delivered(key, runId) ? "yes" : "no") +
        ". CLI sends are outside this record. Outcome declared=" + (run.declared ? "yes" : "no") + ".",
        ...(buffered ? ["Later triggers are recorded. The scheduler will check them together after this run, subject to normal admission."] : []),
      ] : []),
      group("Open attempts in this run", active.pendingEffects ?? [], attempt => id(attempt.id)),
      group("Unverified effects (run/attempt/receipt)", effects, item => [item.run, item.receipt.detail, item.receipt.id].map(id).join("/")),
      group("Open sends (status/run/receipt)", sends, item => (item.receipt.status === "queued" ? "queued/" : "pending/") + [item.run, item.receipt.id].map(id).join("/")),
      drafts(deps.routineDrafts, agent, skill.slug, box),
      "Snapshot only. Open attempts may still be running. Host records cannot establish external CLI delivery. Verify uncertain effects before retrying.",
    ].join("\n");
  };
}
