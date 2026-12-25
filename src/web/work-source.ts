/**
 * What the records of runs, requests and tasks say a work id is, and whether a reader may read it there (INV-3567).
 *
 * Whose a piece of work is comes from its own record: the request's owner and its task, or the agent of the routine's run.
 * Somebody who helped with it says nothing about that, so a colleague one may read never opens somebody else's work.
 */

import type { Orchestrator } from "../host/orchestrator.ts";
import { readRunLedger } from "../host/routine-runs.ts";
import { scheduleLogPath } from "../host/schedule.ts";
import type { Task } from "../host/tasks.ts";
import type { Reach } from "./reach.ts";

export interface WorkSource {
  origin: "request" | "routine" | "event";
  /** The scheduler's key, for a run. */
  routine?: string;
  /** The task's, for a request that is one. Only for a reader who may read it. */
  title?: string;
  /** Absent when the record does not say whose it is. */
  mayRead?: boolean;
}

/** Answers for one read: what it looks up is read once and kept. Undefined when no record has the id. */
export function workSources(host: Pick<Orchestrator, "bus" | "tasks">, reader: Pick<Reach, "agent" | "task">): (id: string) => WorkSource | undefined {
  let runs: Map<string, { routine: string; event: boolean; agent?: string }> | undefined, tasks: Map<string, Task> | undefined;
  const readRuns = () => {
    const found: NonNullable<typeof runs> = new Map();
    for (const row of readRunLedger(scheduleLogPath())) {
      if (row.run === undefined) continue;
      const held = found.get(row.run), agent = row.agent ?? held?.agent; // the run's lines name each other; not every one names its agent
      found.set(row.run, { routine: row.slug, event: held?.event === true || row.trigger === "event", ...(agent !== undefined ? { agent } : {}) });
    }
    return found;
  };
  return id => {
    runs ??= readRuns();
    const run = runs.get(id);
    if (run) return { origin: run.event ? "event" : "routine", routine: run.routine, ...(run.agent !== undefined ? { mayRead: reader.agent(run.agent) } : {}) };
    tasks ??= new Map((host.tasks?.list() ?? []).flatMap(task => (task.workRoot ? [[task.workRoot.state.id, task] as const] : [])));
    const request = host.bus.workAttention?.byId(id), task = tasks.get(id);
    if (!request && !task) return undefined;
    return { origin: "request", mayRead: (!request || reader.agent(request.owner)) && (!task || reader.task(task)), ...(task ? { title: task.title } : {}) };
  };
}
