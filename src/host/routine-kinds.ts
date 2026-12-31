/**
 * The three things that start a routine, as the runner sees them: a schedule, a message, a call to
 * its own URL. Each is just enough of a skill for the scheduler, which keeps it unaware of how
 * skills are stored; `routinesOf` is the one reading of a box's skills into them.
 */

import { heartbeatAgentOf } from "./standing.ts";
import { runInNewContext } from "node:vm";
import { createHash } from "node:crypto";
import type { Refused } from "./event-undelivered.ts";
import type { Urgency } from "./event-urgency.ts";
import type { RoutineEnd } from "./routine-end.ts";
import type { DeliverWhen } from "./routine-resolve.ts";
import type { Schedule } from "./schedule-time.ts";
import type { Skill } from "./skills.ts";

/** How a routine is allowed to act (INV-1458): off = never runs; observe = the trigger is recorded as "would run", nothing runs; auto = runs. A trigger of either is on the event record, refused (INV-2694). */
export type RoutineMode = "off" | "observe" | "auto";

/** Just enough of a skill for the runner. Keeps this module unaware of how skills are stored. */
export interface Scheduled {
  slug: string;
  process?: import("./routine-process.ts").RoutineProcess;
  name: string;
  path: string;
  schedule: Schedule;
  runAs?: string;
  mode?: RoutineMode;
  /** IANA zone the times are read in. Absent means the host's own clock. */
  timezone?: string;
  /**
   * Where the run reports to, as a chatKey.
   *
   * Absent means the work happens and the chat hears nothing — right for a tidy-up,
   * wrong for a morning brief, and the difference was invisible before this existed: a
   * scheduled skill wrote into the main conversation, which no chat reads.
   */
  deliver?: string;
  /** Whether every run reaches that chat, or only one that changed something (INV-776). */
  deliverWhen?: DeliverWhen;
  /** Where failures/stalls escalate (owner/admins/internal chatKey), separate from business `deliver` (INV-2960). */
  escalate?: string;
  /** The agent that wrote it, when one did. Provenance, not permission — see skills.ts. */
  authoredBy?: string;
  /** Why it exists, in the author's words. */
  because?: string;
  /** Off until a person turns it on. Skipped by the tick, refused by runNow, shown in status. */
  paused?: boolean;
  /** Runs however long nobody has written to its box (INV-741); absent, it pauses with the rest, except on an organisation (INV-3001); `pause` always holds. */
  whenIdle?: "run" | "pause";
  overlap?: "coalesce" | "skip";
  /** Which box the file lives in (docs/30); the run goes to an agent of that box. */
  boxId?: string;
  /** The tools the skill says it needs (INV-691); an unattended run is narrowed to them. */
  allowedTools?: readonly string[];
  hostOutbound?: boolean;
  /** When it is over, if its file says (routine-end.ts, INV-2654). */
  end?: RoutineEnd;
  /** `urgent`: what it finds, and that it stopped running, take attention (event-intake.ts, INV-2643). */
  urgency?: Urgency;
  /** The script asked before each timed window whether anything changed (routine-check.ts, INV-2653). */
  check?: string;
  reviewEvery?: number;
  handling?: "read-only" | "act";
}

/** A skill that fires on a matching message. Same runner rules as a schedule. */
/** A routine that fires when its own URL is called (webhooks.ts). */
export interface Hooked {
  slug: string;
  process?: import("./routine-process.ts").RoutineProcess;
  mode?: RoutineMode;
  name: string;
  path: string;
  runAs?: string;
  deliver?: string;
  deliverWhen?: DeliverWhen;
  escalate?: string;
  paused?: boolean;
  boxId?: string;
  authoredBy?: string;
  because?: string;
  /** The tools the skill says it needs (INV-691); an unattended run is narrowed to them. */
  allowedTools?: readonly string[];
  hostOutbound?: boolean;
  /** `urgent`: a call to it takes attention (event-intake.ts, INV-2643). */
  urgency?: Urgency;
}

export interface Listening {
  slug: string;
  process?: import("./routine-process.ts").RoutineProcess;
  name: string;
  path: string;
  match: string;
  chat?: string;
  runAs?: string;
  mode?: RoutineMode;
  paused?: boolean;
  boxId?: string;
  /** The tools the skill says it needs (INV-691); an unattended run is narrowed to them. */
  allowedTools?: readonly string[];
  hostOutbound?: boolean;
  /** `urgent`: a message it matches takes attention (event-intake.ts, INV-2643). */
  urgency?: Urgency;
}

/**
 * Something that happened to a routine, as the one intake takes it (event-intake.ts, INV-2643): its URL was called, a
 * message matched it, a scheduled run found something. `refused`: it could not be taken, and why — the routine was off or
 * held, or its agent could not (event-undelivered.ts). `carried`: its own report already took the words to `replyTo`.
 */
export interface RoutineEvent {
  runId?: string;
  source: "webhook" | "listener" | "routine";
  agent: string;
  skill: { slug: string; name: string; urgency?: Urgency };
  subject: string;
  replyTo?: string;
  refused?: Refused;
  carried?: true;
}

/** Same id from another room or for another routine is a different admission. */
export function listenerReceipt(key: string, chat: string, messageId?: string): string | undefined {
  return messageId ? createHash("sha256").update(JSON.stringify([key, chat, messageId])).digest("hex") : undefined;
}

/** Whether a message matches a listener's `match:` — a /regex/flags, or a phrase, case-insensitively. */
export function listenerMatches(match: string, text: string, failed?: () => void): boolean {
  const regex = /^\/(.*)\/([a-z]*)$/s.exec(match);
  if (regex !== null) {
    try {
      // Constant program. Only strings cross the boundary. A timed execution
      // bounds synchronous matching. The VM is not a sandbox for author code.
      return runInNewContext("new RegExp(pattern, flags).test(text)", { pattern: regex[1], flags: regex[2], text }, { timeout: 25 }) === true;
    } catch {
      failed?.();
      return false;
    }
  }
  return match.trim() !== "" && text.toLowerCase().includes(match.trim().toLowerCase());
}

const shared = (boxId: string, skill: Skill) => ({
  boxId,
  slug: skill.slug,
  ...(skill.process ? { process: skill.process } : {}),
  name: skill.name,
  path: skill.path,
  ...(skill.runAs !== undefined ? { runAs: skill.runAs } : {}),
  ...(skill.paused === true ? { paused: true } : {}),
  ...(skill.mode !== undefined ? { mode: skill.mode } : {}),
  ...(skill.outbound?.length ? { hostOutbound: true } : {}),
  ...(skill.allowedTools !== undefined ? { allowedTools: skill.allowedTools } : {}),
  ...(skill.urgency !== undefined ? { urgency: skill.urgency } : {}),
});
const reported = (skill: Skill) => ({
  ...(skill.deliver !== undefined ? { deliver: skill.deliver } : {}),
  ...(skill.deliverWhen !== undefined ? { deliverWhen: skill.deliverWhen } : {}),
  ...(skill.escalate !== undefined ? { escalate: skill.escalate } : {}),
  ...(skill.authoredBy !== undefined ? { authoredBy: skill.authoredBy } : {}),
  ...(skill.because !== undefined ? { because: skill.because } : {}),
});

/** One box's skills as the routines among them: a skill with a schedule, one that listens, one with a webhook. A skill may be more than one. */
export function routinesOf(boxId: string, all: readonly Skill[]): { scheduled: Scheduled[]; hooked: Hooked[]; listening: Listening[] } {
  // A heartbeat is the host's own descriptor (INV-3421): a folder named like one is not one, and is no routine.
  const skills = all.filter(skill => heartbeatAgentOf(skill.slug) === undefined);
  return {
    scheduled: skills.filter(skill => skill.schedule !== undefined).map(skill => ({
      ...shared(boxId, skill), ...reported(skill), schedule: skill.schedule!,
      ...(skill.timezone !== undefined ? { timezone: skill.timezone } : {}),
      ...(skill.overlap ? { overlap: skill.overlap } : {}),
      ...(skill.whenIdle !== undefined ? { whenIdle: skill.whenIdle } : {}),
      ...(skill.end !== undefined ? { end: skill.end } : {}),
      ...(skill.handling ? { handling: skill.handling } : {}),
      ...(skill.reviewEvery ? { reviewEvery: skill.reviewEvery } : {}),
      ...(skill.check !== undefined ? { check: skill.check } : {}),
    })),
    hooked: skills.filter(skill => skill.webhook === true).map(skill => ({ ...shared(boxId, skill), ...reported(skill) })),
    listening: skills.filter(skill => skill.listener !== undefined).map(skill => ({
      ...shared(boxId, skill), match: skill.listener!.match, ...(skill.listener!.chat !== undefined ? { chat: skill.listener!.chat } : {}),
    })),
  };
}
