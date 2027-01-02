/**
 * A routine that keeps not running is one thing somebody sees (INV-2646).
 *
 * A window that comes due and does not run is a line on the run list with why (routine-runs.ts).
 * That is right for one window and useless for forty: an agent paused at its spend line for four
 * hours left forty-one such lines and nobody was told anything, and an afternoon of "its chat is
 * waiting on an earlier request" could only be read out of the ledger on the server.
 *
 * So the windows a routine did not run since it last started are one **stall**: since when, how
 * many, why the latest one was skipped and what is in the way. It is folded from the same ledger
 * lines the run list is — nothing is stored twice, and a restart lands where the process left off.
 * A run starting ends it.
 *
 * Three readers, and each gets the same facts:
 *
 *   - the exception list and "Needs you" keep it as one entry that updates in place (exceptions.ts,
 *     attention.ts), worded here so the two cannot say it differently;
 *   - a person is told once per cause, not once per window (`tellNow`, `explainStall`): when what is
 *     in the way changes, so does the way out, and that is said once more;
 *   - the routine's own next run is told what it missed (`skippedNote`), in the host's words: the
 *     agent cannot find this out from inside its box.
 *
 * The host having been down is counted — a stall's count that left those windows out would be
 * wrong — but it is nobody's to fix and names no way out, so it tells no one and never replaces the
 * cause that was standing before it.
 */

import type { Locale } from "../i18n/locale.ts";
import { tr } from "../i18n/messages.ts";
import type { Urgency } from "./event-urgency.ts";
import { CHECK_UNTRIED } from "./routine-check.ts";
import { MISSED_WAY } from "./routine-end.ts";
import { IDLE_OWNER } from "./routine-idle.ts";
import type { RunRecord } from "./routine-runs.ts";
import { nextFire, type Schedule } from "./schedule-time.ts";

/** A skip that stands for the windows that passed while the host was not running. */
export const HOST_DOWN = "host_down";
const OVERLAP = "overlap_in_flight";
/** The agent its file names may not run it, or there is none to run it (routine-runner.ts). */
export const RUNNER_UNAVAILABLE = "runner_unavailable";
/**
 * What stands in the way of an event and never of a window (event-undelivered.ts, INV-2694): the routine is switched off,
 * or its file says `mode: off` or `mode: observe`. A window of such a routine is not due; a call to its URL still arrives.
 */
export const ROUTINE_OFF = "routine_off", MODE_OFF = "mode_off", MODE_OBSERVE = "mode_observe";
/** Windows counted one by one for a cron schedule before the count says "at least". */
export const MISSED_WINDOWS_CAP = 500;

/** One reason's share of a stall: how many windows, and the latest of what stood in the way. */
export interface StallCause {
  windows: number;
  reason: string;
  card?: { id: string; title?: string };
  by?: string;
}

export interface RoutineStall {
  slug: string;
  /** The first window that did not run, and the latest. */
  since: string;
  at: string;
  /** Windows that did not run since the routine last started. */
  count: number;
  /** Why the latest one did not: the cause a person can act on. */
  code: string;
  reason: string;
  card?: { id: string; title?: string };
  by?: string;
  agent?: string;
  /** Each reason's windows, so a stall that changed cause still says how many each took. */
  causes: Record<string, StallCause>;
  /** Skips in a row for the current cause. */
  streak: number;
}

/** A stall with what its routine is called, where it reports, and whether the host paused the routine for it: what a list and a message need. */
export type NamedStall = RoutineStall & { name: string; deliver?: string; escalate?: string; boxId?: string; held?: true; urgency?: Urgency };
/** The part of a stall an entry keeps, whole, so a page can say it in its own language. */
export type StallFacts = Pick<NamedStall, "name" | "code" | "count" | "since" | "reason" | "card" | "by" | "held">;

/**
 * Every routine's stall, folded from the run ledger's lines — replayed at start and live after, by
 * the same rule, so a restart in the middle of a stall neither loses its count nor tells anybody twice.
 */
export class RoutineStalls {
  private readonly open = new Map<string, RoutineStall>();
  private readonly windowAt = new Map<string, Date>();
  /** The newest line of any routine: the host was running then. */
  aliveAt: Date | undefined;

  /** One ledger line. Returns the stall it ended, when a run started (or was observed) after skipped windows. */
  note(record: RunRecord): RoutineStall | undefined {
    const at = new Date(record.at);
    if (this.aliveAt === undefined || at > this.aliveAt) this.aliveAt = at;
    // A trial of a routine's check (routine-check.ts) is not a window either.
    if (record.event === "held" || record.event === "resumed" || record.event === "pause-after" || record.event === "tried") return undefined;
    this.windowAt.set(record.slug, at);
    const was = this.open.get(record.slug);
    if (record.event !== "skipped") {
      this.open.delete(record.slug);
      return was;
    }
    const code = record.code ?? OVERLAP, windows = record.windows ?? 1;
    const cause: StallCause = {
      windows: (was?.causes[code]?.windows ?? 0) + windows,
      reason: record.reason ?? "",
      ...(record.card !== undefined ? { card: { id: record.card, ...(record.cardTitle !== undefined ? { title: record.cardTitle } : {}) } } : {}),
      ...(record.by !== undefined ? { by: record.by } : {}),
    };
    // The host having been down is not a new cause: what stood in the way before it still names the stall.
    const named = code === HOST_DOWN && was !== undefined ? { code: was.code, ...was.causes[was.code]!, streak: was.streak } : { code, ...cause, streak: was?.code === code ? was.streak + 1 : 1 };
    const agent = record.agent ?? was?.agent;
    this.open.set(record.slug, {
      slug: record.slug, since: was?.since ?? record.since ?? record.at, at: record.at, count: (was?.count ?? 0) + windows,
      code: named.code, reason: named.reason, streak: named.streak,
      ...(named.card !== undefined ? { card: named.card } : {}), ...(named.by !== undefined ? { by: named.by } : {}), ...(agent !== undefined ? { agent } : {}),
      causes: { ...was?.causes, [code]: cause },
    });
    return undefined;
  }

  of(slug: string): RoutineStall | undefined {
    return this.open.get(slug);
  }

  /** The routines with windows not run since they last started. */
  slugs(): string[] {
    return [...this.open.keys()];
  }

  /** When a window of this routine was last accounted for — run, skipped or observed. */
  lastWindow(slug: string): Date | undefined {
    return this.windowAt.get(slug);
  }
}

/**
 * Whether a stall is listed: from its first window — an agent that is paused, or a chat waiting on
 * an answer, stays that way until a person acts — except one window lost to the routine's own
 * previous run, which is a slow run and not a stall until it happens twice running.
 */
export const stallListed = (stall: Pick<RoutineStall, "code" | "count">): boolean => stall.count > 1 || stall.code !== OVERLAP;

/** A skipped window, a decision and an interruption are different facts.
 * An idle hold lifts automatically. Repeated overlaps affect coverage, but
 * require no response unless the routine is actually held. */
export function routineAttention(code: string | undefined, held: boolean, count = 1) {
  if (code === IDLE_OWNER || code === HOST_DOWN) return "record";
  if (code === OVERLAP && !held) return stallListed({ code, count }) ? "information" : "record";
  return "decision";
}

export function tellNow(stall: NamedStall): boolean {
  const route = routineAttention(stall.code, !!stall.held, stall.count);
  if (route === "record") return false;
  if (route === "information" && stall.urgency !== "urgent" && !stall.escalate) return false;
  return stall.streak === (stall.code === OVERLAP ? 2 : 1);
}

/**
 * The windows of a schedule that passed while the host was not running: after the routine's last
 * accounted window and after the last moment the host is known to have been up, before now. The
 * newest window of an `@every` schedule is not among them — that one runs now, late. Nothing here
 * is replayed (schedule.ts says why); this is the count, so the record is true.
 */
export function missedWindows(schedule: Schedule, last: Date | undefined, alive: Date | undefined, now: Date, timezone?: string): { count: number; since: Date; capped?: true } | undefined {
  if (last === undefined || schedule.at !== undefined) return undefined;
  const up = alive !== undefined && alive > last ? alive : last;
  if (schedule.everyMs !== undefined) {
    const passed = Math.floor((up.getTime() - last.getTime()) / schedule.everyMs);
    const count = Math.floor((now.getTime() - last.getTime()) / schedule.everyMs) - 1 - passed;
    return count > 0 ? { count, since: new Date(last.getTime() + (passed + 1) * schedule.everyMs) } : undefined;
  }
  const thisMinute = Math.floor(now.getTime() / 60_000) * 60_000;
  let count = 0, since: Date | undefined;
  for (let at = nextFire(schedule, up, up, timezone); at !== undefined && at.getTime() < thisMinute; at = nextFire(schedule, at, at, timezone)) {
    since ??= at;
    count += 1;
    if (count >= MISSED_WINDOWS_CAP) return { count, since, capped: true };
  }
  return since === undefined ? undefined : { count, since };
}

/** The skip that stands for those windows. */
export function hostDown(gap: { count: number; since: Date; capped?: true }): { code: string; text: string; windows: number; since: string } {
  const n = `${gap.capped === true ? "at least " : ""}${gap.count} window${gap.count === 1 ? "" : "s"}`;
  return { code: HOST_DOWN, text: `the host was not running: ${n} passed since ${minute(gap.since.toISOString())} and ${gap.count === 1 ? "was" : "were"} not run`, windows: gap.count, since: gap.since.toISOString() };
}

export const minute = (iso: string): string => `${iso.slice(0, 16).replace("T", " ")}Z`;
const windowsOf = (count: number): string => `${count} window${count === 1 ? "" : "s"}`;
const cardOf = (card: { id: string; title?: string }): string => (card.title !== undefined && card.title !== "" ? `${card.id} "${card.title.slice(0, 80)}"` : card.id);

const sentence = (text: string): string => `${text.slice(0, 1).toUpperCase()}${text.slice(1).replace(/[.。]\s*$/, "")}.`;

/**
 * What ends a stall, by its cause: the sentence a person can act on. `who` is the routine's agent, by name. `next` is what
 * the routine then does: a stalled one runs at its next window, one an event could not reach takes the next event.
 */
export function wayOut(stall: Pick<StallFacts, "code" | "reason" | "card" | "by" | "held">, who: string, next = "runs at its next window"): string {
  if (stall.code === IDLE_OWNER) return `${sentence(stall.reason)} Turning it on in Automations resumes it too, and \`when_idle: run\` in its file keeps it running with nobody writing.`;
  if (stall.held === true) return `${sentence(stall.reason)} Fix the cause, then turn the routine on again in Automations.`;
  if (stall.code === "member_paused") return `${who} is paused${stall.by !== undefined ? ` by ${stall.by}` : ""}. Resume ${who} and it ${next}.`;
  if (stall.code === "member_busy") return `${who} is waiting on ${stall.card !== undefined ? cardOf(stall.card) : "an earlier request"} in the routine's chat. Answer it or stop it, and the routine ${next}.`;
  if (stall.code === ROUTINE_OFF) return `It is turned off. Turn it on in Automations and it ${next}.`;
  if (stall.code === MODE_OFF) return `Its file says \`mode: off\`. Set \`mode: auto\` there and it ${next}.`;
  if (stall.code === MODE_OBSERVE) return `It is in observe mode, which records what it would do and runs nothing. Set \`mode: auto\` in its file and it ${next}.`;
  if (stall.code === OVERLAP) return "Its previous run has not finished. Stop that run if it is stuck; it runs again at the first window after it ends.";
  if (stall.code === HOST_DOWN) return "The host was not running. Nothing to do: it runs at its next window.";
  if (stall.code === RUNNER_UNAVAILABLE) return "No agent may run it: a routine runs as the default agent or as the agent that wrote it. Have the agent it names save the routine again, or pause it in Automations.";
  return sentence(stall.reason);
}

/**
 * Whether what ends the stall is done in Automations, on the routine itself: turning it on, trying its check. The causes whose
 * way out names it (INV-2871). Its agent's chat is where a person already is, and ends none of them.
 */
export const endsInAutomations = (stall: Pick<StallFacts, "code" | "held">): boolean =>
  stall.held === true || stall.code === IDLE_OWNER || stall.code === OVERLAP || stall.code === ROUTINE_OFF || stall.code === CHECK_UNTRIED || stall.code === RUNNER_UNAVAILABLE;

/** The stall as a list words it — the exception list's line and the item under "Needs you" — so both say one thing. */
export function stallWords(stall: StallFacts, who: string): { title: string; detail: string } {
  return { title: `Routine ${stall.name}${stall.code === OVERLAP ? "" : " is not running"}: ${windowsOf(stall.count)} skipped since ${minute(stall.since)}`, detail: wayOut(stall, who) };
}

/** What a closed entry says: how long the routine did not run, how many windows that was, and what had been in the way last. */
export function stallClosed(stall: StallFacts, who: string, until: string): string {
  const was = stall.code === "member_paused" ? `${who} was paused${stall.by !== undefined ? ` by ${stall.by}` : ""}`
    : stall.code === "member_busy" ? `${who} was waiting on ${stall.card !== undefined ? cardOf(stall.card) : "an earlier request"}`
    : stall.code === OVERLAP ? "its previous run had not finished" : stall.code === HOST_DOWN ? "the host was not running" : stall.reason;
  return `Routine ${stall.name} did not run for ${stoppedFor(stall.since, until)}: ${windowsOf(stall.count)} skipped since ${minute(stall.since)} (${was}). It is running again.`;
}

/**
 * What the entry of a one-time routine's stall says once its day of grace is over (routine-once.ts, INV-2854): it was
 * missed, so what it said until then — that it runs once the cause is gone — is replaced by what is true.
 */
export function stallMissed(stall: StallFacts): string {
  return `Routine ${stall.name} did not run: every try since ${minute(stall.since)} was skipped (${sentence(stall.reason).slice(0, -1)}), and the day it had to run in is over. It was missed and will not run. ${MISSED_WAY}.`;
}

/** How long a stall lasted. */
export function stoppedFor(since: string, until: string): string {
  const minutes = Math.max(1, Math.round((Date.parse(until) - Date.parse(since)) / 60_000));
  const days = Math.floor(minutes / 1440), hours = Math.floor((minutes % 1440) / 60), rest = minutes % 60;
  return [days > 0 ? `${days} d` : "", hours > 0 ? `${hours} h` : "", rest > 0 && days === 0 ? `${rest} min` : ""].filter(part => part !== "").join(" ");
}

/** A cause as the routine's own agent is told it. */
export function causeForAgent(code: string, cause: Pick<StallCause, "reason" | "card" | "by">): string {
  if (code === ROUTINE_OFF) return "this routine was turned off";
  if (code === MODE_OFF) return "its file said `mode: off`";
  if (code === MODE_OBSERVE) return "it was in observe mode";
  if (code === "member_paused") return `you were paused${cause.by !== undefined ? ` by ${cause.by}` : ""}`;
  if (code === "member_busy") return `this chat was waiting on an earlier request${cause.card !== undefined ? ` (${cardOf(cause.card)})` : ""}`;
  if (code === OVERLAP) return "the previous run had not finished";
  if (code === HOST_DOWN) return "the host was not running";
  return cause.reason;
}

/**
 * What a routine's run is told when windows before it were skipped: how many, since when and why,
 * in the host's words. Empty when none were — a run that follows a run is told nothing.
 */
export function skippedNote(stall: RoutineStall | undefined): string {
  if (stall === undefined) return "";
  const causes = Object.entries(stall.causes).map(([code, cause]) => `${cause.windows} because ${causeForAgent(code, cause)}`).join("; ");
  return `\n\n[host] Since this routine last ran, ${windowsOf(stall.count)} of it ${stall.count === 1 ? "was" : "were"} skipped, the first at ${minute(stall.since)}: ${causes}. ` +
    (stall.causes[OVERLAP] ? "No separate run started at those triggers. Check confirmed coverage before repeating work." :
      "Nothing ran in that time. Do not report results for it, and if what you find now depends on what was missed, say so.");
}

/**
 * Tells a person, once, that a routine has stopped running and what ends it. To the chat the
 * routine reports to; with none, to the agent's own person, else the admins — as something that
 * needs a person (docs/101 §2), so it is counted against the agent's day and never held back.
 * Not retried when it does not land: the entry under "Needs you" is still there. The stall of a routine
 * whose file says `urgency: urgent` goes to both, and leads "Needs you" (exceptions.ts).
 */
export async function explainStall(
  deps: {
    /** A chat's door, as what needs a person. */
    escalationChat?: string;
    toChat: (chatKey: string, text: string, agentId?: string) => Promise<{ delivered: boolean; why?: string }>;
    /** The agent's person, or the admins, each in their own language; who was reached. */
    toPeople: (agentId: string | undefined, text: (locale: Locale) => string) => Promise<{ delivered: boolean; why?: string }>;
    /** An urgent routine's stall was said (INV-2643): the sentence, for the record of events. */
    raised?: (text: string) => void;
    localeOf: (chatKey: string) => Locale;
    /** The open page, which draws what waits again when the host says something: the same sentence, in its own language. */
    onPage?: (text: (locale: Locale) => string) => void;
    nameOf: (agentId: string) => string;
    log: (line: string) => void;
  },
  stall: NamedStall
): Promise<void> {
  const who = stall.agent !== undefined ? deps.nameOf(stall.agent) : "its agent";
  const text = (locale: Locale): string => {
    const key = stall.held === true ? "held" : stall.code === "member_paused" || stall.code === "member_busy" || stall.code === OVERLAP ? stall.code : "other";
    return tr(`routine.stalled.${key}`, locale, {
      routine: stall.name, agent: who, since: minute(stall.since), reason: stall.reason,
      by: stall.by !== undefined ? tr("routine.stalled.by", locale, { by: stall.by }) : "",
      card: stall.card !== undefined ? cardOf(stall.card) : tr("routine.stalled.earlier-request", locale),
    });
  };
  deps.onPage?.(text);
  // Decouple stall escalation from business deliver (INV-2960): route to explicit escalate chat or owner/admins, never business deliver.
  const escalateChat = deps.escalationChat;
  const sent = await (escalateChat !== undefined ? deps.toChat(escalateChat, text(deps.localeOf(escalateChat)), stall.agent) : deps.toPeople(stall.agent, text))
    .catch((error: unknown) => ({ delivered: false, why: error instanceof Error ? error.message : String(error) }));
  if (!sent.delivered) deps.log(`${stall.name}: not running (${stall.code}), and nobody was told (${sent.why ?? "no reason given"})`);
  if (stall.urgency !== "urgent") return;
  if (escalateChat !== undefined) await deps.toPeople(stall.agent, text).catch(() => undefined);
  deps.raised?.(text("en"));
}
