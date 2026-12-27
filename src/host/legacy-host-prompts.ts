/**
 * Host prompts that were written before the `host` stamp existed, recognised by their opening
 * words so a record nobody rewrites still reads right. Each is the exact text the host writes
 * (`progress.ts` continuationPrompt, `turn.ts` last round and Stop hook, and the rest below), so a person who
 * happens to type these words is not mistaken for the host.
 */
import type { HistoryEntry } from "./compaction.ts";

export const LEGACY_HOST_PROMPTS: readonly RegExp[] = [
  /^You have used \d+ tool rounds, which is the limit for one turn/,
  /^\[last round\] You have one response left in this turn/,
  /^\[Stop hook\] /,
  // The audit request (audit.ts), which was queued as a person's message until 2026-11-04.
  /^Audit task t\d+: ".*", which .+ claims is done\./,
  // The job notice (job-watch.ts) and the note about a message that arrived mid-answer (turn.ts).
  /^\[A command you started earlier [^\]\n]+: job-[\w-]+\]/,
  /^\[\d+ commands you started earlier ended within a few seconds of each other; all of them follow\.\]/,
  /^\[newer message\] /,
];

/**
 * How the prompt that opens a routine's run begins: a timer's or a heartbeat's (`schedule.ts` triggerPrompt), a matched
 * message's (listenerPrompt) and a webhook's (`webhooks.ts` webhookPrompt). The host writes every word of one, and a
 * conversation whose routine fires every ten minutes always has one in its tail: read as what was asked, it kept the
 * person's request from being pinned and was summarised as "the user said" (INV-2637).
 *
 * Recognised by its words, in records old and new, and not by the `host` stamp: the stamp also says "this text gives no
 * task", and a routine's prompt is what starts the work its person set up (`model-text.ts` entryChannel).
 */
export const ROUTINE_TRIGGERS: readonly RegExp[] = [
  /^\[scheduled\] This turn was (?:started by a timer, not by a person|started manually|retried automatically)\./,
  /^\[listener\] This turn was started because a message matched the \*\*/,
  /^\[webhook\] This turn was started by something calling this routine's URL, not by a person\./,
];

/** The entry that opened a routine's run. Never a turn a person opened, whatever its first words are. */
export function isRoutineTrigger(entry: HistoryEntry): boolean {
  return !("kind" in entry) && entry.role === "user" && entry.host !== true && entry.fromPerson !== true && ROUTINE_TRIGGERS.some(pattern => pattern.test(entry.text));
}

/** Written by the host to the model, as opposed to said by a person or a teammate. */
export function isHostAuthored(entry: HistoryEntry): boolean {
  if ("kind" in entry) return false;
  if (entry.host === true) return true;
  if (entry.role === "user" && entry.fromPerson && entry.personRanges?.length) return false;
  return entry.role === "user" && (LEGACY_HOST_PROMPTS.some(pattern => pattern.test(entry.text)) || isRoutineTrigger(entry));
}
