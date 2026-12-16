import { sameSource } from "./routine-facts.ts";
import type { Scheduled } from "./routine-kinds.ts";
import type { RunRecord } from "./routine-runs.ts";
import { nextFire } from "./schedule-time.ts";

export interface DeferredWindow { binding: string; first: string; last: string; count: number }

function binding(skill: Scheduled, agent: string) {
  return JSON.stringify([skill.boxId, skill.path, agent, skill.schedule.source, skill.timezone, skill.deliver]);
}

/** Project the single outstanding wake from the existing ledger. Never interpret old
 * skip codes as requests to replay work. A wake does not advance a business cursor. */
export class RoutineOverlap {
  private readonly pending = new Map<string, DeferredWindow>();
  private readonly samples = new Map<string, boolean[]>();
  private readonly active = new Map<string, { run: string; deadline: string }>();

  note(row: RunRecord) {
    const key = row.slug;
    if (row.event === "created") {
      this.samples.delete(key);
      this.active.delete(key);
      this.pending.delete(key);
    }
    if (row.event === "skipped" && row.deferredWindow) this.pending.set(key, row.deferredWindow);
    if ((row.event === "started" && row.trigger === "window" && !row.manual && !row.retry) ||
        row.event === "unchanged" || row.event === "ended") this.pending.delete(key);
    if (row.event === "started" && row.run && row.nextWindow) this.active.set(key, { run: row.run, deadline: row.nextWindow });
    const active = this.active.get(key);
    if (row.event === "finished" && active && active.run === row.run) {
      this.active.delete(key);
      if (row.code === "interrupted") return;
      const samples = this.samples.get(key) ?? [];
      samples.push(Date.parse(row.at) > Date.parse(active.deadline));
      this.samples.set(key, samples.slice(-20));
    }
  }
  // A listener or webhook can read the number buffered for the same skill.
  // Only owed() can release a window, after checking the full schedule binding.
  countFor(key: string, agent: string, skill: Pick<Scheduled, "boxId" | "path">) {
    const pending = this.pending.get(key);
    return pending && sameSource(pending.binding, skill, agent) ? pending.count : 0;
  }
  owed(skill: Scheduled, key: string, agent?: string) {
    const pending = this.pending.get(key);
    return agent && skill.overlap !== "skip" && skill.mode !== "observe" && pending?.binding === binding(skill, agent) ? pending : undefined;
  }
  defer(skill: Scheduled, key: string, at: Date, agent?: string) {
    if (!agent || skill.schedule.at !== undefined || skill.overlap === "skip" || skill.mode === "observe") return {};
    const old = this.owed(skill, key, agent), last = at.toISOString();
    return { deferredWindow: { binding: binding(skill, agent), first: old?.first ?? last, last, count: (old?.count ?? 0) + 1 } };
  }
  status(skill: Scheduled, key: string, agent?: string) {
    const samples = this.samples.get(key), pending = this.owed(skill, key, agent);
    return {
      ...(pending ? { bufferedWindows: pending.count } : {}),
      ...(samples?.length ? { windowTiming: { completed: samples.length, over: samples.filter(Boolean).length } } : {}),
    };
  }
}

export function timerFacts(skill: Scheduled, at: Date, owed?: DeferredWindow) {
  const next = skill.schedule.at === undefined ? nextFire(skill.schedule, at, at, skill.timezone)?.toISOString() : undefined;
  const range = owed ? " Coalesced overlapping triggers: " + owed.count + " (" + owed.first + " through " + owed.last + "). Use confirmed progress to determine remaining work." : "";
  return { started: { receivedAt: owed?.first ?? at.toISOString(), ...(next ? { nextWindow: next } : {}) }, note: next ? "\n\n[host] Window check " + at.toISOString() + ". Next scheduled window " + next + "." + range : range };
}
