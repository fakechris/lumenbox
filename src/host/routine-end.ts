/**
 * A routine can say when it is over, and the host holds it to that (INV-2654).
 *
 * A routine is a standing commitment: it costs its run at every window, whether or not what it was
 * set up for still holds. "Delete it when the reason stops being true" was a sentence in the prompt
 * and nothing else, so a routine an agent stood up for ten days ran for ever. Three lines of
 * frontmatter say the end instead, and any one of them reached closes the routine:
 *
 *   - `until: 2026-12-13` — through that day, read in the routine's `timezone:`; or an instant
 *     (`2026-12-13T18:00+08:00`), read like `@at`;
 *   - `max_runs: 10` — after that many timed runs. A run by hand is a rehearsal and an automatic
 *     retry is the same run again, so neither counts; a window that was observed or skipped did not run;
 *   - `for: t12` — it serves that task, and is over when the task is done or dropped. A goal is a
 *     task, so a goal that is completed or cleared ends its routines the same way.
 *
 * The end is read from the file and the host's own records at every tick, never stored as a second
 * truth: a person who moves `until:` forward has the routine back at its next window. What the
 * ledger keeps is one `ended` line, so the moment is on the run list and a person is told once,
 * across a restart too. An ended routine is not a failure and not a stall: nothing is due and
 * nobody has anything to do.
 *
 * A one-time routine (`@at`) that could not run at its instant or in the day after has reached an end too, one its
 * file never declared: it was missed (routine-once.ts, INV-2854). It is settled here by the same path — one `ended`
 * line, its stall closed, a person told once — in words of its own, since there is no end in its file to change.
 *
 * The count is of one routine's runs, not of a name's (INV-2689). The ledger is kept by name, so the host
 * writes a `created` line there when it sees a routine made where there was none (routine-written.ts), and
 * the count is of the runs since the newest of those: a routine written under the name of one that ended
 * by its count runs its own. The earlier runs stay on the ledger and on the run list. A routine that is
 * only missing from a tick — its box was away — was not made again, and neither was one that was rewritten.
 */

import type { Locale } from "../i18n/locale.ts";
import { tr } from "../i18n/messages.ts";
import type { RoutineOnce } from "./routine-once.ts";
import type { RunRecord } from "./routine-runs.ts";
import type { Schedule } from "./schedule-time.ts";
import { isLive, type Task } from "./tasks.ts";

/** The end a routine declares. */
export interface RoutineEnd {
  /** A day (`YYYY-MM-DD`) or an instant, as written. */
  until?: string;
  maxRuns?: number;
  /** The task it serves. */
  for?: string;
}

/** A one-time routine's instant passed, with its day of grace, and it never ran: an end no file declares. Its value is the instant. */
export const MISSED = "missed";
export type EndCode = "until" | "max_runs" | "for" | typeof MISSED;
/** The end a routine has reached: which, the value that names it for a reader, and the host's sentence for the record. */
export interface Ended { code: EndCode; value: string; reason: string }
/** An ended routine with what a list and a message need. */
export type NamedEnd = Ended & { slug: string; name: string; agent?: string; deliver?: string; boxId?: string };

const DAY = /^\d{4}-\d{2}-\d{2}$/;
export const END_KEYS = ["until", "max_runs", "for"] as const;

/** `until:` / `max_runs:` / `for:` read into an end, or why they cannot be. Only a schedule has windows to stop. */
export function routineEndFrom(slug: string, meta: Record<string, string>, scheduled: boolean): { end?: RoutineEnd } | { problem: string } {
  const value = (key: string) => meta[key]?.trim() || undefined;
  const [until, max, task] = [value("until"), value("max_runs"), value("for")];
  if (until === undefined && max === undefined && task === undefined) return {};
  if (!scheduled) return { problem: `${slug}: ${END_KEYS.filter(key => value(key) !== undefined).join(", ")} says when a schedule stops, and this skill has no schedule:.` };
  if (until !== undefined && Number.isNaN(Date.parse(DAY.test(until) ? `${until}T00:00:00Z` : until))) {
    return { problem: `${slug}: until must be a day such as 2026-12-13 or an instant such as 2026-12-13T18:00+08:00, not "${until}".` };
  }
  if (max !== undefined && !/^[1-9]\d{0,5}$/.test(max)) return { problem: `${slug}: max_runs must be a whole number of runs, 1 or more, not "${max}".` };
  if (task !== undefined && !/^[\w.-]+$/.test(task)) return { problem: `${slug}: for must be one task's id such as t12, not "${task}".` };
  return { end: { ...(until !== undefined ? { until } : {}), ...(max !== undefined ? { maxRuns: Number(max) } : {}), ...(task !== undefined ? { for: task } : {}) } };
}

const dayIn = (at: Date, timezone: string | undefined): string =>
  new Intl.DateTimeFormat("en-CA", { ...(timezone !== undefined ? { timeZone: timezone } : {}), year: "numeric", month: "2-digit", day: "2-digit" }).format(at);

/** What the host knows when it asks whether a routine is over. */
export interface EndWorld {
  now: Date;
  /** Timed runs on the ledger. */
  runs: number;
  /** The word for how a task closed — done, dropped — or undefined while it is live or not known. */
  taskOver?: (taskId: string) => string | undefined;
}

/** How a task closed — done, dropped — or undefined while it is live or there is none: what `for:` asks. */
export const closedAs = (task: Pick<Task, "status"> | undefined): string | undefined => (task !== undefined && !isLive(task.status) ? task.status : undefined);

/** The end a routine has reached, or undefined while it has none or has not reached it. */
export function endReached(routine: { end?: RoutineEnd; timezone?: string }, world: EndWorld): Ended | undefined {
  const end = routine.end;
  if (end === undefined) return undefined;
  if (end.until !== undefined && (DAY.test(end.until) ? dayIn(world.now, routine.timezone) > end.until : world.now.getTime() > Date.parse(end.until))) {
    return { code: "until", value: end.until, reason: `it was to run until ${end.until}` };
  }
  if (end.maxRuns !== undefined && world.runs >= end.maxRuns) return { code: "max_runs", value: String(end.maxRuns), reason: `it has run ${world.runs} time${world.runs === 1 ? "" : "s"}, and its max_runs is ${end.maxRuns}` };
  const closed = end.for !== undefined ? world.taskOver?.(end.for) : undefined;
  if (closed !== undefined) return { code: "for", value: end.for!, reason: `the task it was for, ${end.for}, is ${closed}` };
  return undefined;
}

/**
 * Each routine's timed runs and whether its end has been said, folded from the run ledger's lines —
 * replayed at start and live after by the same rule, like the stalls.
 */
export class RoutineEnds {
  private readonly runs = new Map<string, number>();
  private readonly said = new Set<string>();

  /** `once`: what says a one-time routine was missed, from the same ledger. */
  constructor(private readonly once?: Pick<RoutineOnce, "missed">) {}

  note(record: RunRecord): void {
    if (record.event === "ended") this.said.add(record.slug);
    if (record.event === "created") { this.runs.delete(record.slug); this.said.delete(record.slug); }
    if (record.event !== "started" || record.manual === true || record.retry !== undefined) return;
    this.runs.set(record.slug, this.runsOf(record.slug) + 1);
    this.said.delete(record.slug);
  }

  runsOf(slug: string): number {
    return this.runs.get(slug) ?? 0;
  }

  /** The end standing now. Changes nothing: the page asks this as often as it likes. */
  standing(routine: { slug: string; end?: RoutineEnd; timezone?: string; schedule?: Schedule }, world: Omit<EndWorld, "runs">): Ended | undefined {
    const { schedule } = routine;
    if (schedule?.at !== undefined && this.once?.missed(routine.slug, schedule, world.now) === true) {
      const at = new Date(schedule.at).toISOString();
      return { code: MISSED, value: at, reason: `it was to run once at ${instant(at)} and could not run then or in the day after` };
    }
    return endReached(routine, { ...world, runs: this.runsOf(routine.slug) });
  }

  /** The same, for the tick: `first` when this end has not been written down yet. An end that was lifted is forgotten, so reaching it again is said again. */
  settle(routine: { slug: string; end?: RoutineEnd; timezone?: string; schedule?: Schedule }, world: Omit<EndWorld, "runs">): (Ended & { first: boolean }) | undefined {
    const ended = this.standing(routine, world);
    if (ended === undefined) { this.said.delete(routine.slug); return undefined; }
    return { ...ended, first: !this.said.has(routine.slug) };
  }
}

/** An instant as the host's own lines say it. */
const instant = (iso: string): string => `${iso.slice(0, 16).replace("T", " ")}Z`;

/** What a person can still do about a routine that was missed: nothing runs by itself any more. */
export const MISSED_WAY = "Run it by hand in Automations, or give it a new time in its file";

/** The end as a list words it: the run list's line and the exception list's. */
export function endWords(ended: Pick<NamedEnd, "name" | "reason"> & { code?: EndCode }): string {
  if (ended.code === MISSED) return `Routine ${ended.name} was missed: ${ended.reason}. It will not run. ${MISSED_WAY}.`;
  return `Routine ${ended.name} ended: ${ended.reason}. It will not run again; change the end in its file to run it longer.`;
}

/** What a routine's author hears once when a recurring routine is born with no end. Advice, never a refusal. */
export const NO_END_NOTE = "It has no end: if it is for a limited time or one piece of work, add `until: <date>`, `max_runs: <n>` or `for: <task id>` and the host stops it then.";

/**
 * Tells a person, once, that a routine ended and why: in the chat it reports to, else its agent's
 * own person, else the admins. Something the host did, not something that needs anybody — so it is
 * an ordinary notice, and not retried when it does not land: the line is on the run list.
 */
export async function explainEnd(
  deps: {
    toChat: (chatKey: string, text: string, agentId?: string) => Promise<{ delivered: boolean; why?: string }>;
    toPeople: (agentId: string | undefined, text: (locale: Locale) => string) => Promise<{ delivered: boolean; why?: string }>;
    localeOf: (chatKey: string) => Locale;
    log: (line: string) => void;
  },
  ended: NamedEnd
): Promise<void> {
  const text = (locale: Locale): string => ended.code === MISSED ? tr("routine.missed", locale, { routine: ended.name, at: instant(ended.value) })
    : tr("routine.ended", locale, { routine: ended.name, why: tr(`routine.ended.${ended.code}`, locale, { value: ended.value }) });
  const sent = await (ended.deliver !== undefined ? deps.toChat(ended.deliver, text(deps.localeOf(ended.deliver)), ended.agent) : deps.toPeople(ended.agent, text))
    .catch((error: unknown) => ({ delivered: false, why: error instanceof Error ? error.message : String(error) }));
  if (!sent.delivered) deps.log(`${ended.name}: ended (${ended.code}), and nobody was told (${sent.why ?? "no reason given"})`);
}
