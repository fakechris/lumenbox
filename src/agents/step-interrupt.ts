export const SEND_NOW = "send_now";

export class TurnInterrupt {
  private readonly lifetime = new AbortController();
  private step = new AbortController();
  readonly signal = this.lifetime.signal;
  pending: "steer" | "yield" | undefined;

  constructor() {
    turns.set(this.signal, this);
  }

  abort(sendNow?: "steer" | "yield"): void {
    if (sendNow === undefined) this.lifetime.abort();
    else if (this.pending !== "yield") this.pending = sendNow;
    this.step.abort(sendNow === undefined ? undefined : SEND_NOW);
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
    clear() { active?.clear(); },
  };
}
