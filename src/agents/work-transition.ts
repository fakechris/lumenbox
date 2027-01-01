/** Which facts a lost execution may change on the request that owned it. */
import { adopt, closeDelegations, dropHolds } from "./delegations.ts";
import type { CurrentWork, WorkStamp, WorkWait } from "./work-attention.ts";

const INTERRUPTED = "execution interrupted";

/** A legacy wait without a kind can still depend on a process-local hold. */
function waitingOnDependency(work: CurrentWork): boolean {
  return work.status === "waiting" && (work.wait === undefined || work.wait === "dependency");
}

/** Losing the messenger ends its delegation. Only a dependent wait or the
 * generic interruption recorded on boot can take the more precise reason. */
export function mayReportLostNotice(work: CurrentWork): boolean {
  return waitingOnDependency(work) ||
    (work.status === "waiting" && work.wait === "interrupted" && work.reason === INTERRUPTED);
}

export function afterRestart(row: CurrentWork): CurrentWork {
  const next = adopt(structuredClone(row));
  const dropped = dropHolds(next);
  if (next.status === "running" || (dropped && waitingOnDependency(next)))
    transition(next, "waiting", INTERRUPTED, "interrupted");
  return next;
}

/** Apply only after the writer has established custody. Cancellation has its own durable revocation. */
export function transition(work: CurrentWork, status: CurrentWork["status"], reason?: string, wait?: WorkWait, onDrain?: CurrentWork["onDrain"]): void {
  work.status = status;
  work.reason = reason;
  work.wait = status === "waiting" ? wait : undefined;
  // Losing contact with a dependency affects availability, not whether the request was answered.
  work.onDrain = work.wait === "dependency" || work.wait === "capability" ? onDrain ?? work.onDrain : undefined;
  if (status === "answered") closeDelegations(work, "request-ended", new Date().toISOString());
}

export class ReadingTurns {
  // A background reader borrows the existing disposition. Opening or losing
  // that turn cannot erase the answer recorded on the request, even on restart.
  private readonly readers = new WeakMap<WorkStamp, Pick<CurrentWork, "wait" | "reason" | "onDrain">>();

  // With no disposition on drain the incoming result still owes the
  // original answer. Its turn must own crash recovery like any first reply.
  preserves(work: CurrentWork): boolean {
    return work.status === "waiting" && (work.wait !== "dependency" || work.onDrain !== undefined);
  }

  open(stamp: WorkStamp, { wait, reason, onDrain }: CurrentWork): WorkStamp {
    this.readers.set(stamp, { wait, reason, onDrain });
    return stamp;
  }

  close(stamp: WorkStamp): boolean {
    return this.readers.delete(stamp);
  }

  maySettle(stamp: WorkStamp, current: CurrentWork): boolean {
    const prior = this.readers.get(stamp);
    if (!prior) return current.status === "running";
    this.close(stamp);
    if (current.status !== "waiting" || current.onDrain !== prior.onDrain) return false;
    // Regaining the job box restores the same dependency without changing its disposition.
    if (prior.wait === "capability" && current.wait === "dependency" && !current.unavailable?.length) return true;
    return current.wait === prior.wait && current.reason === prior.reason;
  }
}
