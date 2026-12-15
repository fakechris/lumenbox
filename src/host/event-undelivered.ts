/**
 * An event for a routine that cannot fire is still an event (INV-2694).
 *
 * A routine's URL is called, or a message matches its listener, while the routine cannot run: a person switched it off,
 * the host is holding it (failures in a row, a missing credential, nobody writing), its file says `mode: off` or
 * `mode: observe`, or its agent is paused or waiting on a person in the routine's own conversation. The call used to get
 * a conflict and nothing else: no line on the event record, nobody told. For a monitor that says its events are urgent,
 * that is the moment somebody most needs to know — an agent paused at its spend line is where this started.
 *
 * So every such event goes through the one intake (event-intake.ts) as `refused`, with why. And for a routine whose
 * events are urgent, the ones it could not take since it last ran are one thing, as a stall's windows are
 * (routine-stall.ts) — folded here from the intake's own ledger, so a restart neither loses the count nor says it twice:
 *
 *   - a person is told at the first event of a cause, with the way out (`wayOut`, the stall's own wording), past the
 *     quiet window and the daily allowance; the events after it are recorded and update the one entry under "Needs you";
 *     a different cause — or the same one begun again, when the host knows since when it stands — is said once more;
 *   - the caller is told its call was recorded and nothing ran (`notRun`);
 *   - nothing is replayed when the cause clears. An alert acted on hours late can be wrong, and no schedule says which
 *     event would still be worth acting on — the trade the scheduler makes for missed windows (schedule.ts);
 *   - the routine's next run is told how many it missed and why (`undeliveredNote`), once, in the host's words. The count
 *     is read as a run is prepared and given up only once that run's turn has started (`read`, `Reading`; INV-2855): a
 *     run that never started leaves it whole, so the events after it are still the same run of them — counted, and said
 *     to nobody again — and the run that does start is told of every one.
 *
 * A routine that is off or in observe mode stays that way: its urgent event is recorded and said, and nothing runs.
 * An event of a routine that does not call itself urgent is recorded and said to nobody.
 */

import type { RoutineMode } from "./routine-kinds.ts";
import type { RoutineHold, RoutineReason } from "./routine-runs.ts";
import { causeForAgent, minute, MODE_OBSERVE, MODE_OFF, ROUTINE_OFF, type StallCause } from "./routine-stall.ts";

/** Why an event was not taken: the reason as the scheduler has it, `held` when it is the host's own hold, `since` when the host knows since when it stands. */
export type Refused = Pick<RoutineReason, "code" | "text" | "by" | "card" | "since"> & { held?: true };

/** The one reading of a routine that cannot fire by its own state: switched off by a person, held by the host, or `mode: off`. */
export function standsDown(skill: { paused?: boolean; mode?: RoutineMode }, hold: RoutineHold | undefined): Refused | undefined {
  if (skill.paused === true) return { code: ROUTINE_OFF, text: "the routine is turned off" };
  if (hold !== undefined) return { code: hold.code, text: hold.reason, held: true, since: hold.at };
  if (skill.mode === "off") return { code: MODE_OFF, text: "its file says `mode: off`" };
  return undefined;
}

/** Observe mode as a reason: the trigger is recorded as what would have run, and nothing runs (INV-1458). */
export const OBSERVING: Refused = { code: MODE_OBSERVE, text: "the routine is in observe mode" };

/**
 * What the caller of a routine's URL is told when nothing ran. It holds the routine's secret, not the conversation, so
 * it learns the routine's state and never what its agent is waiting on. `recorded`: the call is on the event record.
 */
export function notRun(name: string, why: Refused): { ok: false; reason: string; recorded: true } {
  const state = why.code === ROUTINE_OFF ? `${name} is paused. In Automations, select Turn on beside this routine, then resend the webhook.`
    : why.held === true ? `${name} is paused (${why.text}); resume it first.`
    : why.code === MODE_OFF ? `${name} is switched off (mode: off).`
    : why.code === "member_paused" || why.code === "member_busy" ? `${name} did not run: its agent is ${why.code === "member_paused" ? "paused" : "busy with an earlier request"}; send it again later.`
    : why.code === "delivery_unconfirmed" ? `${name} did not run. Verify the previous action in Automations before retrying.`
    : `${name} did not run. Review its status in Automations before retrying.`;
  return { ok: false, reason: `${state} This call was recorded and nothing ran; it is not run later.`, recorded: true };
}

/** The urgent events one routine could not take since it last ran. */
export interface Undelivered {
  /** The routine, by slug. */
  key: string;
  /** The first of them, and the latest. */
  since: string;
  at: string;
  count: number;
  /** What stood in the way of the latest, and since when if the host knows: together, the cause a person was told of. */
  code: string;
  from?: string;
  /** Events in a row for that cause: a person is told at the first. */
  streak: number;
  /** Each reason's share, so a run of them that changed cause still says how many each took. */
  causes: Record<string, Pick<StallCause, "reason" | "by"> & { count: number }>;
}

/** One refused event as the fold reads it off the ledger. */
export interface RefusedStep { at: string; code: string; reason: string; from?: string; by?: string }

/** What one run being prepared read of a routine's undelivered events: what it is told, and the ones that arrived after it read. */
export interface Reading { readonly key: string; readonly told: Undelivered; later?: Undelivered }

/** What a run being prepared is told of them, and how it says its turn started: until `taken`, nothing is counted from nothing. */
export interface MissedEvents { note: string; taken: () => void }

/** One more event onto a fold of them. */
function fold(was: Undelivered | undefined, key: string, step: RefusedStep): Undelivered {
  return {
    key, since: was?.since ?? step.at, at: step.at, count: (was?.count ?? 0) + 1, code: step.code, ...(step.from !== undefined ? { from: step.from } : {}),
    streak: was !== undefined && was.code === step.code && was.from === step.from ? was.streak + 1 : 1,
    causes: { ...was?.causes, [step.code]: { count: (was?.causes[step.code]?.count ?? 0) + 1, reason: step.reason, ...(step.by !== undefined ? { by: step.by } : {}) } },
  };
}

/** Every routine's undelivered urgent events, folded from the event ledger's lines — replayed at start and live after, by the same rule. */
export class UndeliveredEvents {
  private readonly open = new Map<string, Undelivered>();
  /** The latest reading of each routine's events that no run has yet said it took. Of this process only: a restart leaves the count whole. */
  private readonly readings = new Map<string, Reading>();

  /** Whether this cause is the one already standing for the routine — the one a person was told of. */
  standing(key: string, code: string, from: string | undefined): boolean {
    const was = this.open.get(key);
    return was !== undefined && was.code === code && was.from === from;
  }

  note(key: string, step: RefusedStep): Undelivered {
    const now = fold(this.open.get(key), key, step), reading = this.readings.get(key);
    this.open.set(key, now);
    if (reading !== undefined) reading.later = fold(reading.later, key, step);
    return now;
  }

  /** What a run being prepared is told. Nothing changes: the count stands until that run says its turn started (`taken`). */
  read(key: string): Reading | undefined {
    const told = this.open.get(key);
    if (told === undefined) { this.readings.delete(key); return undefined; }
    const reading: Reading = { key, told };
    this.readings.set(key, reading);
    return reading;
  }

  /** Whether this reading is still the routine's latest: a run that read before another did has nothing of its own to give up. */
  taken(reading: Reading): boolean { return this.readings.get(reading.key) === reading; }

  all(): Undelivered[] { return [...this.open.values()]; }
  /** A fold as a compacted ledger kept it. */
  restore(fold: Undelivered): void { this.open.set(fold.key, fold); }
  /** Its routine ran, and was told: what is left is what arrived after that run read, when anything did. */
  end(key: string, left?: Undelivered): void {
    this.readings.delete(key);
    if (left !== undefined) this.open.set(key, left); else this.open.delete(key);
  }
}

/**
 * What a routine's run is told when urgent events before it could not be taken: how many, since when and why, in the
 * host's words — the agent cannot learn this from inside its box. Their words are not repeated here: what a caller
 * sent is not the host's to say in its own voice, and what it said then may not be true now.
 */
export function undeliveredNote(fold: Undelivered | undefined): string {
  if (fold === undefined) return "";
  const causes = Object.entries(fold.causes).map(([code, cause]) => `${cause.count} because ${causeForAgent(code, cause)}`).join("; ");
  return `\n\n[host] While this routine could not run, ${fold.count} urgent event${fold.count === 1 ? "" : "s"} for it arrived, the first at ${minute(fold.since)}: ${causes}. ` +
    "Each was recorded and a person was told once; none was run then and none is replayed now. What they reported may no longer be true: " +
    "look at how things stand now before acting on any of it, and say in your report that events were missed.";
}
