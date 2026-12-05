/**
 * How much an event may take (INV-2643): the one word every source of events uses, and its one reading.
 *
 * Apart from the intake (event-intake.ts) so that what only names an urgency — a skill's file, a routine as the
 * scheduler sees it, a stall — does not load the intake to do so.
 */

/** `normal` waits its turn like anything else; `urgent` takes the agent's attention and the person's. */
export type Urgency = "normal" | "urgent";

/** The one reading of an urgency somebody wrote down (a routine's `urgency:` line). Undefined for anything else. */
export function urgencyOf(raw: unknown): Urgency | undefined {
  const text = typeof raw === "string" ? raw.trim().toLowerCase() : "";
  return text === "urgent" || text === "normal" ? text : undefined;
}

/** A run of a routine that an urgent event cut off: not a failure of the routine, and it runs at its next window. */
export const SUPERSEDED = "superseded_by_urgent";
