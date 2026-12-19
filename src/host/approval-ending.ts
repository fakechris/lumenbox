/**
 * How an approval ends, and the one place that says so (INV-2849).
 *
 * An approval used to end in six places that each told whoever they knew about. A person's click
 * went through the page's answer path, which broadcast it; the hour's expiry, a fork's or an
 * engine's wait giving up, and a stopped work called the gate directly and broadcast nothing, so a
 * card stayed on the page for something that no longer waited. A waiter learned the answer by
 * asking the gate the question again: a second approval appearing was read as "refused", so the
 * second of two waiters heard "refused" when the person had allowed it, and every refusal left a
 * ghost card behind. And every ending that was not "allowed" was written "refused", so an hour
 * of nobody looking was told to the agent as a person saying no.
 *
 * Here an ending is a value — allowed, refused, expired, or withdrawn with its owner — and the
 * gate hands each one to `ApprovalSettlements.settle`, once. That keeps the ending by approval id,
 * releases everyone waiting on that id with it, and then tells the listeners: the host's parked
 * turns and harness waits, the page's broadcast, an Outbox draft. Nobody else announces an ending,
 * and nobody works one out.
 */

import { Notifier } from "./notifier.ts";
import type { PendingApproval } from "./policy.ts";
import type { PolicyEvent } from "./policy-events.ts";

/** Why an approval was taken back before anyone answered: what it was for is no longer going to happen. */
export type Withdrawal =
  /** The turn waiting on it was stopped. */
  | "turn-stopped"
  /** The work it was asked for was cancelled. */
  | "work-cancelled"
  | "work-closed"
  /** The agent that asked was removed. */
  | "agent-removed"
  /** The wait itself failed, or the call it was for is not being made. */
  | "wait-failed"
  /** The agent that asked took its own request back, or asked again in its place. */
  | "asker-withdrew";

export type ApprovalEnding =
  | { how: "allowed"; by: string; scope: "once" | "session" | "always" }
  /** Somebody said no: a person through a door, named as the gate names them. */
  | { how: "refused"; by: string; reason?: string }
  /** Nobody answered in the time it could wait. `by` is whose clock ran out: the host's hour, or a waiter's own limit. */
  | { how: "expired"; by: string; reason?: string }
  | { how: "withdrawn"; why: Withdrawal; by: string; reason?: string };

/** Every ending but "allowed": what `PolicyGate.end` takes. */
export type Unallowed = Exclude<ApprovalEnding, { how: "allowed" }>;

export interface ApprovalSettlement {
  approval: PendingApproval;
  ending: ApprovalEnding;
}

/** The `default` of a switch over a closed union: an ending added later does not compile until every switch decides what it does. */
export function unreachable(value: never): never {
  throw new Error(`not handled: ${JSON.stringify(value)}`);
}

/** The policy record's line for an ending that is not "allowed". A grant's line depends on its scope and is the gate's. */
export function endedRow(at: string, id: string, ending: Unallowed): PolicyEvent {
  const reason = ending.reason ? { reason: ending.reason } : {};
  switch (ending.how) {
    case "refused":
      return { at, kind: "approval-denied", id, by: ending.by, ...reason };
    case "expired":
      return { at, kind: "approval-expired", id, by: ending.by, ...reason };
    case "withdrawn":
      return { at, kind: "approval-withdrawn", id, by: ending.by, why: ending.why, ...reason };
    default:
      return unreachable(ending);
  }
}

const WITHDRAWN_BECAUSE: Record<Withdrawal, string> = {
  "turn-stopped": "the turn waiting on it was stopped",
  "work-closed": "the work it was for has ended",
  "work-cancelled": "the work it was for was cancelled",
  "agent-removed": "the agent that asked was removed",
  "wait-failed": "the call it was for is not being made",
  "asker-withdrew": "the agent that asked took it back",
};

/**
 * What came of a request nobody allowed, as a clause that follows "you asked …;": who refused, or that
 * nobody did. The words every line told to an agent or written on a task takes its ending from, so an
 * expiry is never worded as a person's refusal.
 */
export function unallowedWords(ending: Unallowed): string {
  switch (ending.how) {
    case "refused":
      return "the person declined";
    case "expired":
      return "nobody answered in time, so it expired (nobody refused it)";
    case "withdrawn":
      return `it was withdrawn before anyone answered, because ${WITHDRAWN_BECAUSE[ending.why]}`;
    default:
      return unreachable(ending);
  }
}

/** One caller blocked on one approval. Handed back to the gate with the repeated call when the approval was allowed. */
export interface ApprovalWait {
  readonly approvalId: string;
  /** Resolves with how the approval ended, for this approval id and no other. Never rejects. */
  readonly ended: Promise<ApprovalEnding>;
  /** Stops waiting. A wait that was left is not released and can redeem nothing. */
  leave(): void;
}

interface Waiting extends ApprovalWait {
  fingerprint: string;
  release(ending: ApprovalEnding): void;
  /** Set when the approval was allowed and this waiter's call has not been let through yet. */
  owed: boolean;
}

/** How many endings are remembered for a waiter that starts after its approval ended. Recent ones only: the record is the ledger. */
const KEEP = 2_000;

export class ApprovalSettlements {
  private readonly told: Notifier<ApprovalSettlement>;
  private readonly endings = new Map<string, ApprovalEnding>();
  private readonly waiting = new Map<string, Set<Waiting>>();

  constructor(log: (line: string) => void) {
    this.told = new Notifier<ApprovalSettlement>(error => log(`approval settlement: a listener failed: ${error instanceof Error ? error.message : String(error)}`));
  }

  /** Subscribes to every ending, of every approval; the function returned unsubscribes. A listener's failure reaches nobody else. */
  on(listener: (settlement: ApprovalSettlement) => unknown): () => void {
    return this.told.on(listener);
  }

  /** How an approval ended, when it ended in this process. */
  endingOf(approvalId: string): ApprovalEnding | undefined {
    return this.endings.get(approvalId);
  }

  private keep(approvalId: string, ending: ApprovalEnding): void {
    this.endings.delete(approvalId);
    this.endings.set(approvalId, ending);
    if (this.endings.size > KEEP) this.endings.delete(this.endings.keys().next().value!);
  }

  /**
   * The approval ended. Called by the gate alone, after the ending is on the record: the ending is kept,
   * everyone waiting on this approval is released with it, and then the listeners are told.
   */
  settle(settlement: ApprovalSettlement): void {
    const { approval, ending } = settlement;
    this.keep(approval.id, ending);
    const waiters = this.waiting.get(approval.id);
    this.waiting.delete(approval.id);
    for (const waiter of waiters ?? []) {
      waiter.owed = ending.how === "allowed";
      waiter.release(ending);
    }
    this.told.notify(settlement);
  }

  /** Waits on one approval. One that has already ended resolves at once, with how. */
  wait(approval: Pick<PendingApproval, "id" | "fingerprint">): ApprovalWait {
    let release!: (ending: ApprovalEnding) => void;
    const ended = new Promise<ApprovalEnding>(resolve => {
      release = resolve;
    });
    const waiter: Waiting = {
      approvalId: approval.id,
      fingerprint: approval.fingerprint,
      ended,
      owed: false,
      release,
      leave: () => {
        waiter.owed = false;
        this.waiting.get(approval.id)?.delete(waiter);
      },
    };
    const already = this.endings.get(approval.id);
    if (already !== undefined) {
      waiter.owed = already.how === "allowed";
      release(already);
      return waiter;
    }
    const others = this.waiting.get(approval.id) ?? new Set<Waiting>();
    others.add(waiter);
    this.waiting.set(approval.id, others);
    return waiter;
  }

  /**
   * A waiter repeats its call after its approval was allowed: the approval's id when this wait is owed that
   * call, once. Each waiter on an allowed approval is owed its own, so the second of two is let through as
   * the first was, instead of finding the grant used and being asked about again.
   */
  redeem(wait: ApprovalWait, fingerprint: string): string | undefined {
    const waiter = wait as Waiting;
    if (waiter.owed !== true || waiter.fingerprint !== fingerprint) return undefined;
    waiter.owed = false;
    return waiter.approvalId;
  }
}
