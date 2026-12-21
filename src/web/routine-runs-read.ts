import { agentTargetByName } from "../identity-target.ts";
/**
 * A routine's runs as a caller reads them (INV-1665, INV-2711): the one reading the page's `GET /api/schedules/runs`
 * (routine-runs-routes.ts) answers with and `GET /api/v1/routines/{id}/runs` (client-api/ledgers.ts) is built from.
 */

import { conversationIdFor } from "../agents/registry.ts";
import { executionReadBudget, type TranscriptEpochs, type TranscriptReadBudget } from "../agents/transcript-bounded.ts";
import { toDisplayEntries } from "./transcript.ts";
import type { Scheduler } from "../host/schedule.ts";
import { DONE_MEANS, type RoutineHold, type RoutineRun } from "../host/routine-runs.ts";
import { type RoutineStall, stallListed, wayOut } from "../host/routine-stall.ts";

/** The scheduler lists timers before event triggers. Keep the timer as the primary row for a shared id. */
export function distinctRoutines<T>(rows: readonly T[], key: (row: T) => string): T[] {
  const seen = new Set<string>();
  return rows.filter(row => {
    const id = key(row);
    if (seen.has(id)) return false;
    seen.add(id);
    return true;
  });
}

/** How a run's record is read for a caller: the agent it names, whether the caller may read that agent, and where a chat's runs landed. */
export interface RunLook {
  /** The agent a run's record names, as an id and a name the page can link to. */
  agentOf: (nameOrId: string, boxId?: string) => { id: string; name: string } | undefined;
  mayReadAgent: (agentId: string) => boolean;
  /** Whether the caller may enter a box; undefined is the installation's own. A routine in a box they may not enter has no runs to them. */
  mayReadBox: (boxId: string | undefined) => boolean;
  /** The conversation a chatKey's runs landed in, for a run from before a routine had its own (INV-2641); `own` marks a run in the routine's. */
  conversationOf: (chatKey: string) => string;
}

/** The registry's half of `RunLook`: an agent by id or by name, and a chat's conversation. */
export function runLookup(registry: {
  agentsIn?(id: string): readonly { id: string; profile: { name: string } }[];
  tryGet(id: string): { id: string; profile: { name: string } } | undefined; list(): readonly { id: string; profile: { name: string } }[];
  readContextTranscriptsByEpoch?(agentId: string, conversation: string, budget: TranscriptReadBudget): TranscriptEpochs;
}) {
  const agentOf = (nameOrId: string, boxId?: string) => {
    const direct = registry.tryGet(nameOrId);
    const roster = boxId && registry.agentsIn ? registry.agentsIn(boxId) : undefined;
    // Legacy records can name a resident of another box. Keep its ID for the caller's read check.
    const agent = direct ?? (roster && agentTargetByName(roster, nameOrId)) ?? agentTargetByName(registry.list(), nameOrId);
    return agent === undefined ? undefined : { id: agent.id, name: agent.profile.name };
  };
  // One run's own entries (routine-run-process.ts): every stretch of the routine's conversation, drawn as a thread is.
  const stretches = (agentId: string, conversation: string): TranscriptEpochs => registry.readContextTranscriptsByEpoch?.(agentId, conversation, executionReadBudget()) ?? [];
  const display = (entries: readonly unknown[]) => toDisplayEntries(entries, registry.list().map(record => ({ id: record.id, name: record.profile.name })));
  return { agentOf, conversationOf: conversationIdFor, stretches, display };
}

export type ReadRun = RoutineRun & { agentId?: string; agentName?: string; own?: boolean };
/** The windows a routine has not run since it last started (INV-2646): how many, since when, what is in the way, and what ends it. */
export type ReadStall = Pick<RoutineStall, "count" | "since" | "at" | "code" | "reason" | "card" | "by"> & { wayOut: string; held?: true; agentId?: string };

/**
 * One routine's runs as a caller may read them, with its upcoming windows, its hold and its stall: what the page's
 * `GET /api/schedules/runs` answers and `GET /api/v1/routines/{id}/runs` is built from (INV-2711), so the two cannot differ.
 * A run by an agent the caller may not read is left out, and so is a stall of one. A routine is its slug in its box
 * (INV-2756): another box's routine of the slug has runs, a pause and a stall of its own. Which one: `boxId`, else the one
 * routine of the slug in a box the caller may enter; two of it unasked, or none (a removed routine's history), read the
 * installation's own box's. So, unasked, a routine out of reach is as one that is not there (INV-2787); undefined when
 * the box read is one the caller may not enter: its runs, pause and failures are not read at all.
 */
export async function routineRunsFor(scheduler: Scheduler, slug: string, limit: number, look: RunLook, boxId?: string) {
  const listed = await scheduler.status({ includeListeners: true }), asked = scheduler.keyOf({ slug, boxId });
  const matches = listed.filter(entry => entry.slug === slug && (boxId === undefined ? look.mayReadBox(entry.boxId) : scheduler.keyOf(entry) === asked));
  // A timer and a webhook on one routine share a single run history.
  const of = distinctRoutines(matches, entry => scheduler.keyOf(entry));
  const key = scheduler.keyOf(of.length === 1 ? of[0]! : { slug, boxId });
  const scope = boxId ?? (of.length === 1 ? of[0]!.boxId : undefined);
  if (!look.mayReadBox(scope)) return undefined;
  const runs: ReadRun[] = scheduler.runs(key, limit).flatMap(run => {
    const agent = run.agent === undefined ? undefined : look.agentOf(run.agent, scope);
    if (agent !== undefined && !look.mayReadAgent(agent.id)) return [];
    if (agent === undefined) return [run];
    const where = run.conversation !== undefined ? { conversation: run.conversation, own: true } : { conversation: run.deliver !== undefined ? look.conversationOf(run.deliver) : "main" };
    return [{ ...run, agentId: agent.id, agentName: agent.name, ...where }];
  });
  const upcoming = listed.find(entry => scheduler.keyOf(entry) === key)?.upcoming ?? [];
  const hold: RoutineHold | null = scheduler.holds.holdOf(key) ?? null;
  const open = scheduler.stalls.of(key), agent = open?.agent === undefined ? undefined : look.agentOf(open.agent, scope);
  let stall: ReadStall | null = null;
  if (open !== undefined && stallListed(open) && (agent === undefined || look.mayReadAgent(agent.id))) {
    const { count, since, at, code, reason, card, by } = open, held = hold !== null ? { held: true as const } : {};
    stall = { count, since, at, code, reason, ...(card !== undefined ? { card } : {}), ...(by !== undefined ? { by } : {}), ...held, ...(agent !== undefined ? { agentId: agent.id } : {}),
      wayOut: wayOut({ code, reason, ...(card !== undefined ? { card } : {}), ...(by !== undefined ? { by } : {}), ...held }, agent?.name ?? "its agent") };
  }
  return { slug, ...(of.length === 1 && of[0]!.boxId !== undefined ? { boxId: of[0]!.boxId } : {}), runs, upcoming, hold, failures: scheduler.holds.streakOf(key), pauseAfter: scheduler.holds.pauseAfter, doneMeans: DONE_MEANS, stall };
}

