/**
 * The host's own retry of a routine's run (INV-1741), apart from the scheduler that takes it (schedule.ts `launch`):
 * how many, how far apart, and which failures earn one.
 */

import type { Locale } from "../i18n/locale.ts";
import { tr } from "../i18n/messages.ts";
import type { Urgency } from "./event-urgency.ts";
import type { NoticeTaken } from "./exceptions.ts";
import type { RoutineHold } from "./routine-runs.ts";

/**
 * A routine run that failed on a passing cause — a rate limit, the network, a timeout — is tried
 * again by the host, at most this many times, 1, 2 then 4 minutes apart (INV-1741). Anything else
 * is not: a run the agent's own turn failed is the agent's to judge, and the next window comes.
 */
export const ROUTINE_RETRIES = 3;
export function routineRetryDelayMs(retry: number): number {
  return 60_000 * 2 ** Math.max(0, retry - 1);
}
/** Only a structured model failure can authorize a new attempt. The
 * human-readable reason, including model-reported errors, is never parsed. */
export function passingFailure(category: string | undefined): boolean {
  return category === "rate_limit" || category === "network" || category === "timeout";
}

/** A routine run that started and failed (after any automatic retries were spent), with whether the host paused it. */
export interface NamedFailure {
  slug: string;
  name: string;
  agent?: string;
  deliver?: string;
  /** Dedicated escalation channel (internal ops chatKey, "owner", or "admins"), separate from business deliver (INV-2960). */
  escalate?: string;
  boxId?: string;
  reason: string;
  held?: RoutineHold;
  urgency?: Urgency;
  /** A routine its failures never pause (K = 0, INV-2816): said once per failure window, from the exception episode. */
  continuing?: true;
  /** And it waits longer between windows while it fails (an organisation's, routine-backoff.ts, INV-3003): its words say so. */
  backsOff?: true;
}

export function buildNamedFailure(
  skill: { slug: string; name: string; boxId?: string; urgency?: Urgency; escalate?: string },
  agent: string,
  reason: string | undefined,
  deliver: string | undefined,
  hold: RoutineHold | undefined
): NamedFailure {
  return {
    slug: skill.slug,
    name: skill.name,
    agent,
    reason: hold?.reason ?? reason ?? "the run failed",
    ...(deliver !== undefined ? { deliver } : {}),
    ...(skill.escalate !== undefined ? { escalate: skill.escalate } : {}),
    ...(skill.boxId !== undefined ? { boxId: skill.boxId } : {}),
    ...(hold !== undefined ? { held: hold } : {}),
    ...(skill.urgency !== undefined ? { urgency: skill.urgency } : {}),
  };
}

/**
 * Says a routine's failure: that the host paused it, that its failure window opened, or — for a routine whose file says its
 * events are urgent — that a run failed. Which of those is said at all, and as what, is the caller's (routine-notices.ts).
 * Delivered to the routine's escalation chat, or its agent's owner / admins when it has none; never to its business chat.
 * Returns each place that took it, as it was then — a chat, or one person, and `digest` where it was kept for the day's
 * digest rather than sent — across both sends of an urgent one; none when a refusal or no door took it anywhere.
 */
export async function explainFailure(
  deps: {
    escalationChat?: string;
    toChat: (chatKey: string, text: string, agentId?: string) => Promise<{ delivered: boolean; digest?: true; why?: string }>;
    toPeople: (agentId: string | undefined, text: (locale: Locale) => string) => Promise<{ delivered: boolean; why?: string; took?: NoticeTaken[] }>;
    raised?: (text: string) => void;
    localeOf: (chatKey: string) => Locale;
    onPage?: (text: (locale: Locale) => string) => void;
    log: (line: string) => void;
  },
  failure: NamedFailure
): Promise<NoticeTaken[]> {
  const key = failure.held !== undefined ? "routine.failed.held" : failure.continuing ? (failure.backsOff ? "routine.failed.continuing" : "routine.failed.unpaused") : "routine.failed";
  const text = (locale: Locale): string => tr(key, locale, { routine: failure.name, reason: failure.reason });
  deps.onPage?.(text);
  // Decouple failure escalation from business deliver (INV-2960): route to explicit escalate chat or owner/admins, never business deliver.
  const escalateChat = deps.escalationChat;
  const sent = await (escalateChat !== undefined ? deps.toChat(escalateChat, text(deps.localeOf(escalateChat)), failure.agent) : deps.toPeople(failure.agent, text))
    .catch((error: unknown) => ({ delivered: false, why: error instanceof Error ? error.message : String(error) }));
  const took = taken(sent, escalateChat);
  if (failure.urgency === "urgent" && escalateChat !== undefined) {
    took.push(...taken(await deps.toPeople(failure.agent, text).catch((error: unknown) => ({ delivered: false, why: String(error) })), undefined));
  }
  if (took.length === 0) deps.log(`${failure.name}: failed (${failure.reason}), and nobody took the notice (${sent.why ?? "no reason given"})`);
  if (failure.urgency === "urgent") deps.raised?.(text("en"));
  return took;
}

/** What one send says it took: its chat (kept for the digest, or sent), or the people a person-send names. */
function taken(sent: { delivered: boolean; digest?: true; took?: NoticeTaken[] }, chat: string | undefined): NoticeTaken[] {
  if (chat === undefined) return [...(sent.took ?? [])];
  return sent.digest ? [{ chat, digest: true }] : sent.delivered ? [{ chat }] : [];
}

/**
 * A routine ran well again after a failure window that was said (INV-3003, INV-2816): its words, with how many runs failed and
 * since when. Where they go — each place its window's notice was taken — is the caller's.
 */
export function recoveryText(recovered: { name: string; failures: number; since?: string }): (locale: Locale) => string {
  return locale => tr("routine.recovered", locale, { routine: recovered.name, failures: String(recovered.failures), since: recovered.since?.slice(0, 16).replace("T", " ") ?? "?" });
}
