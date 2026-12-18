import { isRoutineSuccess } from "./run-result.ts";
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
  private readonly active = new Map<string, { run: string; deadline?: string; sent?: true; taken?: DeferredWindow; later?: string }>();
  private readonly waitForDue = new WeakSet<DeferredWindow>();
  // A pending snapshot may be held across asynchronous preflight. Keep only its
  // first successor, and journal that boundary on admission for restart replay.
  private readonly successor = new WeakMap<DeferredWindow, string>();

  admission(window?: DeferredWindow) {
    const bufferedFrom = window && this.successor.get(window);
    return bufferedFrom ? { bufferedFrom } : {};
  }

  quiet(key: string, window?: DeferredWindow) {
    if (window && !this.ready(window)) return false;
    const pending = this.pending.get(key);
    return window && window.binding === pending?.binding ? { deferredWindow: window, ...this.admission(window) }
      : pending ? { bufferedFrom: pending.first } : {};
  }

  private settle(key: string, pending: DeferredWindow, taken?: DeferredWindow, later?: string) {
    if (later) this.pending.set(key, { ...pending, first: later, count: pending.count - (taken?.count ?? 0) });
    else this.pending.delete(key);
  }

  ready(window: DeferredWindow) { return !this.waitForDue.has(window); }

  note(row: RunRecord) {
    const key = row.slug;
    if (row.event === "created") {
      this.samples.delete(key);
      this.active.delete(key);
      this.pending.delete(key);
    }
    const pending = this.pending.get(key), active = this.active.get(key);
    if (row.event === "ended") this.pending.delete(key);
    if (row.event === "unchanged" && !active && pending && this.ready(pending)) {
      this.settle(key, pending, row.deferredWindow, row.bufferedFrom);
    }
    if (row.event === "started" && row.run) {
      // Before the explicit snapshot, timerFacts recorded the first trigger in receivedAt.
      const admitted = row.deferredWindow ? row.deferredWindow.binding === pending?.binding : row.receivedAt === pending?.first;
      const taken = admitted && row.trigger === "window" && !row.manual && !row.retry ? row.deferredWindow ?? pending : undefined;
      this.active.set(key, { run: row.run, deadline: row.nextWindow, taken, later: row.bufferedFrom });
    }
    if (row.event === "skipped" && row.deferredWindow) {
      const next = row.deferredWindow;
      if (active?.taken?.binding === next.binding) active.later ??= next.last;
      // Older writers restarted the count at one after launch, even when that launch failed.
      const merged = pending?.binding === next.binding && next.first !== pending.first
        ? { ...pending, last: next.last, count: pending.count + 1 } : next;
      if (pending?.binding === next.binding) {
        this.successor.set(pending, next.last);
        if (!this.ready(pending)) this.waitForDue.add(merged);
      }
      this.pending.set(key, merged);
    }
    if (active && active.run === row.run && row.receipt?.kind === "send" && row.receipt.status === "delivered") active.sent = true;
    if (row.event === "finished" && active && active.run === row.run) {
      this.active.delete(key);
      const taken = active.taken;
      if (taken && pending?.binding === taken.binding) {
        // SchedulerDeps.run may still resolve void. A finished row without a result
        // shows that execution ended, but cannot acknowledge these triggers.
        if (row.code !== "interrupted" && (isRoutineSuccess(row.result) || (row.result === "blocked" && row.declaredBlocked))) {
          this.settle(key, pending, taken, active.later);
        } else {
          // Keep the whole range, without launching a failed catch-up again on every tick.
          this.waitForDue.add(pending);
        }
      }
      if (!active.deadline || row.code === "interrupted") return;
      const samples = this.samples.get(key) ?? [];
      samples.push(Date.parse(row.at) > Date.parse(active.deadline));
      this.samples.set(key, samples.slice(-20));
    }
  }
  delivered(key: string, run: string) {
    const active = this.active.get(key);
    return active?.run === run && !!active.sent;
  }
  // A listener or webhook can read the number buffered for the same skill.
  // Only owed() can release a window, after checking the full schedule binding.
  countFor(key: string, agent: string, skill: Pick<Scheduled, "boxId" | "path">) {
    const pending = this.pending.get(key);
    const taken = this.active.get(key)?.taken;
    if (!pending || !sameSource(pending.binding, skill, agent)) return 0;
    return pending.count - (taken?.binding === pending.binding ? taken.count : 0);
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

// Irregular calendar schedules have no single period to compare against.
function period(schedule: Scheduled["schedule"]) {
  const { everyMs, minutes, hours, daysOfMonth, daysOfWeek, months } = schedule;
  if (everyMs || hours || daysOfMonth || daysOfWeek || months) return everyMs;
  if (!minutes) return 60_000;
  const step = 60 / minutes.length;
  return minutes.every((minute, i) => minute === minutes[0]! + i * step) ? step * 60_000 : undefined;
}

export function timerFacts(skill: Scheduled, at: Date, owed?: DeferredWindow, due = true) {
  const next = skill.schedule.at === undefined ? nextFire(skill.schedule, at, at, skill.timezone)?.toISOString() : undefined;
  const horizon = !due && owed ? Date.parse(owed.last) : at.getTime();
  const cutoff = new Date(skill.schedule.everyMs ? horizon : Math.floor(horizon / 60000) * 60000).toISOString();
  const window = next ? { cutoff, start: at.getTime(), interval: period(skill.schedule), compactions: 0 } : undefined;
  const range = owed ? " Coalesced overlapping triggers: " + owed.count + " (" + owed.first + " through " + owed.last + "). Use confirmed progress to determine remaining work." : "";
  return {
    window,
    started: { ...(owed ? { deferredWindow: owed } : {}), receivedAt: owed?.first ?? at.toISOString(), ...(next ? { nextWindow: next } : {}) },
    note: next ? "\n\n[host] Window check " + at.toISOString() + ". Fixed cutoff for this run " + cutoff + ". Next scheduled window " + next + "." + range : range,
  };
}
