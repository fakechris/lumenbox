/**
 * The start gate: a host is `recovering` until it has dealt with what the last process left, and
 * `open` from then on (INV-2852).
 *
 * A start used to be a chain of awaits with the doors opened along the way. A chat message that
 * arrived while the box was still connecting ran a turn at once, on a host that had not yet read
 * its inbox or its turn ledger; the recovery that followed found that live turn open in the ledger
 * and continued it as if the last process had left it — two turns and two answers for one message.
 *
 * The gate makes "has recovery finished" a value. Every door that starts work asks it:
 *
 *   - a door that already holds the request (a chat message a vendor has handed over) keeps it with
 *     `admit` and runs it when the gate opens, in the order it arrived;
 *   - a loop that would come round again anyway (a timer, the scheduler) looks at `isOpen` and
 *     leaves this round alone;
 *   - the message bus runs no turn before `opened` resolves, so whatever was admitted meanwhile —
 *     by a door nobody thought of — stays queued rather than running against unrecovered state.
 *
 * It opens once, with the conclusion of the recovery, and never closes: a process recovers once.
 */

export type StartPhase = "recovering" | "open";

export class StartGate<Conclusion = void> {
  private phase_: StartPhase = "recovering";
  private waiting = 0;
  private release!: (conclusion: Conclusion) => void;
  private abandon!: (error: unknown) => void;

  /** Resolves with the recovery's conclusion when the gate opens: the signal every wait here is a wait for. */
  readonly opened: Promise<Conclusion> = new Promise<Conclusion>((resolve, reject) => {
    this.release = resolve;
    this.abandon = reject;
  });

  constructor() {
    // A start that fails is reported by whoever ran the recovery; the gate's own promise must not
    // also end the process as an unhandled rejection when nothing happened to be waiting at it.
    this.opened.catch(() => {});
  }

  get phase(): StartPhase { return this.phase_; }
  isOpen(): boolean { return this.phase_ === "open"; }
  /** How many requests are being kept for the gate to open. */
  get held(): number { return this.waiting; }

  /** Opens the gate. Once: a second conclusion would mean two recoveries ran in one process. */
  open(conclusion: Conclusion): void {
    if (this.phase_ === "open") throw new Error("The start gate is already open: a process recovers once.");
    this.phase_ = "open";
    this.release(conclusion);
  }

  /** The recovery failed: everything kept at the gate is refused with the reason instead of waiting for ever. */
  fail(error: unknown): void {
    if (this.phase_ === "open") return;
    this.abandon(error);
  }

  /**
   * Runs `run` once the gate is open — at once when it already is. Requests kept here run in the
   * order they arrived: each waits on the same promise, and a promise calls its waiters in order.
   */
  async admit<T>(run: () => T | Promise<T>): Promise<T> {
    if (this.phase_ === "open") return run();
    this.waiting += 1;
    try {
      await this.opened;
    } finally {
      this.waiting -= 1;
    }
    return run();
  }

  /** A round of a repeating loop that is skipped until the gate is open; the loop's next round does the work. */
  round<Args extends unknown[]>(run: (...args: Args) => void): (...args: Args) => void {
    return (...args) => {
      if (this.phase_ === "open") run(...args);
    };
  }
}
