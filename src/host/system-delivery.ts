/**
 * What a ledger does with the answer `bus.deliverSystem` gives (INV-2850).
 *
 * A result for work that is no longer the conversation's current work is kept on the inbox record
 * and dropped. The bus used to hand back that dropped note's sequence number, which every caller
 * read as "delivered". It now says `superseded`, and the readers here say so too: the ledger row
 * still closes, as before, but its note and the log name what happened instead of "late" or
 * nothing. Whether such a row should stay open until the work has the conversation again is the
 * ledgers' own rule and is not decided here.
 */
import type { Delivery } from "../agents/turn-outcome.ts";
import type { AgentRegistry } from "../agents/registry.ts";
import { type CommitHow, forkTag, type PendingWork } from "./pending-work.ts";

export const SUPERSEDED_WHY = "its result reached nobody: the work it was for is no longer the conversation's current work";

/** Whether the bus has dealt with the note, so the caller's row may close. Says in the log when it reached nobody. */
export function told(delivery: Delivery, about: string, log: (line: string) => void = line => console.error(`[deliver] ${line}`)): boolean {
  if (delivery.how === "superseded") log(`${about}: ${SUPERSEDED_WHY}`);
  return true;
}

/** The note a pending-work row is closed with: why, when its result reached nobody. */
export function closeNote(delivery: Delivery): { why?: string } {
  return delivery.how === "superseded" ? { why: SUPERSEDED_WHY } : {};
}

/**
 * A fork's report handed to whoever started it (INV-3529): a second thing after the fork ending, and recorded apart from it.
 *
 * How the fork ended is on its own record before this is called, and what it found is in its own conversation; neither is
 * rewritten by what happens here. When the note cannot be kept — the inbox refuses the write — the fork is not marked
 * failed, is not run again, and nothing retries by itself. The host says so once, in the conversation the report was for:
 * which fork, that it ended and how, that its report was not delivered and why, and where what it found still is. The
 * person reads that line there, and the agent reads it at its next turn. Three things are kept apart for whoever reads:
 * a fork that did not finish (its own report says so), one that finished and whose report was not delivered (this line),
 * and one nobody knows the end of (what a restart says of a record still open). Only when that line cannot be written
 * either does the record stay open, for the next start to say what became of it.
 */
export function handOver(
  host: { registry: Pick<AgentRegistry, "appendTranscript">; pendingWork?: PendingWork | undefined },
  fork: { id: string | undefined; agentId: string; parent: string; child: string; status: string },
  deliver: () => Delivery,
  log: (line: string) => void = line => console.error(`[deliver] ${line}`),
): void {
  const how: CommitHow = fork.status === "failed" ? "failed" : "late";
  let delivery: Delivery;
  try { delivery = deliver(); }
  catch (error) {
    const detail = (error instanceof Error ? error.message : String(error)).slice(0, 200), name = fork.id ?? fork.child;
    log(`fork ${name} ended (${fork.status}) and its report was not delivered: ${detail}`);
    try {
      host.registry.appendTranscript(fork.agentId, { role: "assistant", host: true, at: new Date().toISOString(), text: undeliveredText(fork, detail) }, fork.parent);
    } catch { return; }
    if (fork.id !== undefined) host.pendingWork?.commit([{ id: fork.id, how, why: `${UNDELIVERED_WHY}: ${detail}` }]);
    return;
  }
  if (fork.id !== undefined) host.pendingWork?.commit([{ id: fork.id, how, ...closeNote(delivery) }]);
}

export const UNDELIVERED_WHY = "it ended, and its report could not be delivered";

export function undeliveredText(fork: { id: string | undefined; child: string; status: string }, detail: string): string {
  const tag = fork.id !== undefined ? `${forkTag(fork.id)} ` : "";
  const ended = fork.status === "done" ? "finished" : fork.status === "failed" ? "ended without finishing" : `ended (${fork.status})`;
  return `${tag}This fork ${ended}, but its report could not be delivered: ${detail}. What it wrote is still in its own conversation (${fork.child}). ` +
    "It was not run again, and nothing will retry by itself.";
}
