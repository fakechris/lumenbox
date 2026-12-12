import type { InterruptedBy } from "./turn-outcome.ts";

export const SEND_NOW = "send_now";
export const PERSON_STOP = "person_stop";

/** Who asked a running turn to end, and the word they gave. `user_work`: a person's work is moving and this errand gives way. */
export interface InterruptRequest { by: InterruptedBy | "user_work"; reason: string }
const PRIORITY_MESSAGE = "priority_message";

export class TurnInterrupt {
  private readonly lifetime = new AbortController();
  private step = new AbortController();
  readonly signal = this.lifetime.signal;
  pending: "steer" | "yield" | undefined;
  /** The first request to end this turn: what its outcome is read from (INV-2850). */
  request: InterruptRequest | undefined;

  constructor() {
    turns.set(this.signal, this);
  }

  abort(sendNow?: "steer" | "yield", reason?: typeof PERSON_STOP): void {
    if (sendNow === undefined) { this.pending = undefined; this.lifetime.abort(reason); }
    else if (this.pending !== "yield") this.pending = sendNow;
    this.step.abort(sendNow === undefined ? reason : SEND_NOW);
  }

  preempt(): void { this.lifetime.abort(PRIORITY_MESSAGE); }

  get canSendNow(): boolean {
    return !this.signal.aborted || (this.signal.reason === PRIORITY_MESSAGE && !this.step.signal.aborted);
  }

  get stepSignal(): AbortSignal {
    return this.step.signal;
  }

  clear(): void {
    this.pending = undefined;
    this.step = new AbortController();
  }
}

const turns = new WeakMap<AbortSignal, TurnInterrupt>();

export function stepInterrupt(turn: AbortSignal) {
  const active = turns.get(turn);
  return {
    get pending() { return active?.pending; },
    get stepSignal() { return active?.stepSignal ?? turn; },
    get request() { return active?.request; },
    clear() { active?.clear(); },
  };
}
