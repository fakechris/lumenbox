/**
 * A task's mandate: who may have it done, and on what footing (INV-1457).
 *
 * The policy answers "may this tool call run"; nothing answered "may this work go on". A task
 * recorded who asked for it, and every later wake — a /continue, a /recover, a goal
 * continuation — took that record as authority without asking whether it still held: the
 * requester may have lost the driver role since, the person may have said stop and meant the
 * work, not the turn.
 *
 * So a task carries a mandate it was granted with, immutable in its grant, and every wake
 * checks it against the world as it is now. A check that fails does not cancel anything that
 * runs; it marks the task stale, writes the audit row, and asks a person. A stop withdraws
 * it, and a withdrawn mandate never comes back: new work needs a new task.
 *
 * The operator's rules are not part of it (INV-3431). The gate applies them, as they are now, to each action a turn takes;
 * a mandate that also lapsed when the rule set changed stopped work an unrelated rule never touched, and only the work whose
 * door happened to record the rule set. A record that kept `rulesHash`, or went stale for that reason alone, reads as valid.
 *
 * `explicit` is a person's own request; `inferred` is work an agent proposed. The strength decides nothing in the host:
 * it is told to a reader of the task's record (mcp-record.ts).
 *
 * `mandate.stale` is read in this file only (architecture-guard.test.ts). Everybody else asks one of two questions here:
 * `mandateState` — does anything stand in the way of work going on under it — and `mandateHeld` — must a person be asked.
 */

import { withChange } from "./task-history.ts";
import type { Task } from "./tasks.ts";

export type MandateStrength = "explicit" | "inferred";

export type StaleReason = "requester-cannot-drive";
const REASONS: readonly string[] = ["requester-cannot-drive"];
/** Why the mandate is stale as it is on file, by the reasons there still are: one kept for a reason there no longer is stands in nobody's way. */
const staleOf = (mandate: Mandate | undefined): NonNullable<Mandate["stale"]> | undefined => {
  const reasons = (mandate?.stale?.reasons ?? []).filter(reason => REASONS.includes(reason));
  return mandate?.stale !== undefined && reasons.length > 0 ? { at: mandate.stale.at, reasons } : undefined;
};

export interface Mandate {
  /** The principal whose authority this is. */
  by: string;
  strength: MandateStrength;
  grantedAt: string;
  /** Set by a failed revalidation; cleared when a person re-authorises. */
  stale?: { at: string; reasons: StaleReason[] };
  /** Set by a person's stop; final. */
  withdrawn?: { at: string; by: string; reason: string };
}

/** The world a mandate is checked against, as the host sees it now. */
export interface MandateWorld {
  /** Whether this principal may command work at all (the door's driver gate). */
  mayDrive: (principalId: string) => boolean;
}

export type Revalidation = { ok: true } | { ok: false; reasons: StaleReason[] };

/** The mandate a new task gets, from how it was asked for. */
export function grantMandate(input: { by: string; proposedBy?: string; now: Date }): Mandate {
  return {
    by: input.by,
    strength: input.proposedBy !== undefined ? "inferred" : "explicit",
    grantedAt: input.now.toISOString(),
  };
}

/**
 * Whether the mandate still holds, and why not.
 */
export function revalidateMandate(mandate: Mandate, world: MandateWorld): Revalidation {
  const reasons: StaleReason[] = [];
  if (!world.mayDrive(mandate.by)) reasons.push("requester-cannot-drive");
  return reasons.length === 0 ? { ok: true } : { ok: false, reasons };
}

const REASON_TEXT: Record<StaleReason, string> = {
  "requester-cannot-drive": "the person who asked for it can no longer command work here",
};

export function describeStale(reasons: readonly StaleReason[]): string {
  return reasons.map(reason => REASON_TEXT[reason]).join("; ");
}

/**
 * How the mandate stands, as the board stored it: reading never revalidates (that writes). Anything but `valid` stands in
 * the way of work going on under it by itself; a task from before mandates stands as valid, as it is read everywhere.
 */
export function mandateState(mandate: Mandate | undefined): { state: "valid" | "withdrawn" } | { state: "stale"; reasons: StaleReason[] } {
  if (mandate?.withdrawn !== undefined) return { state: "withdrawn" };
  const stale = staleOf(mandate);
  return stale !== undefined ? { state: "stale", reasons: stale.reasons } : { state: "valid" };
}

/**
 * Why the task's mandate has to be renewed before the work goes on, or undefined when nobody need be asked: it holds, it
 * was withdrawn, or the request was already answered, so nothing continues under it (INV-3415). Whatever the person says
 * next on answered work opens a new turn, and that is checked again.
 */
export function mandateHeld(task: Pick<Task, "mandate"> & Partial<Pick<Task, "pursuit">>): NonNullable<Mandate["stale"]> | undefined {
  return task.mandate?.withdrawn !== undefined || task.pursuit?.status === "complete" ? undefined : staleOf(task.mandate);
}

export interface RevalidationResult { status: "ok" | "stale" | "withdrawn" | "unknown"; reasons?: StaleReason[] }

/** The task's mandate as on file, or the one a pre-mandate task is read with: the requester's explicit word. */
const mandateOf = (task: Task): Mandate => task.mandate ?? grantMandate({ by: task.requester, now: new Date(task.createdAt) });

/**
 * A wake's check of a task's mandate (INV-1457), as a new task record when something changed.
 * A failed check marks the task stale and says why; a later check that passes clears it. A withdrawn
 * mandate is final. A task from before mandates gets its mandate written on its first check.
 */
export function applyRevalidation(task: Task, principalId: string, world: MandateWorld, now: Date): { result: RevalidationResult; task?: Task } {
  const mandate = mandateOf(task);
  if (mandate.withdrawn !== undefined) return { result: { status: "withdrawn" } };
  const at = now.toISOString();
  const check = revalidateMandate(mandate, world);
  const renewed = (note: string): Task => ({
    ...task,
    mandate: { ...mandate, stale: undefined },
    updatedAt: at,
    // A mandate renewed is bookkeeping under their name, not their answer to anything the task asks (INV-2831).
    history: withChange(task.history, { at, by: principalId, origin: "system", note }),
  });
  if (check.ok) {
    if (mandate.stale !== undefined) return { result: { status: "ok" }, task: renewed("re-authorised") };
    return { result: { status: "ok" }, ...(task.mandate === undefined ? { task: { ...task, mandate } } : {}) };
  }
  const result: RevalidationResult = { status: "stale", reasons: check.reasons };
  if (mandate.stale !== undefined && mandate.stale.reasons.join() === check.reasons.join()) return { result };
  const history = withChange(task.history, { at, by: "host", origin: "system", note: `mandate stale: ${check.reasons.join(", ")}` });
  return { result, task: { ...task, mandate: { ...mandate, stale: { at, reasons: check.reasons } }, updatedAt: at, history } };
}

/** The task with its mandate withdrawn by a person's stop, or undefined when it already was. */
export function applyWithdrawal(task: Task | undefined, by: string, reason: string, now: Date): Task | undefined {
  if (task === undefined) return undefined;
  const mandate = mandateOf(task);
  if (mandate.withdrawn !== undefined) return undefined;
  return { ...task, mandate: { ...mandate, withdrawn: { at: now.toISOString(), by, reason } } };
}
