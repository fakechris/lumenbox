/** Limits for the optional, single-replica trial. No limits on the private listener change. */
export const pilotHttp = {
  headersTimeout: 10_000,
  requestTimeout: 120_000,
  connectionsCheckingInterval: 5_000,
  keepAliveTimeout: 5_000,
  maxHeaderSize: 16 * 1024,
};

const minute = 60_000;

/** Keep the ten-minute sign-in state store below its ceiling even if nobody finishes.
 * Reserve independent callback capacity so a burst of starts cannot strand existing logins. */
export class PilotCapacity {
  private starts: { address: string; at: number }[] = [];
  private callbacks = new Map<string, number>();
  private active = 0;

  constructor(private readonly clock: () => number = Date.now) {}

  start(address: string): boolean {
    const now = this.clock();
    this.starts = this.starts.filter(entry => entry.at > now - minute);
    if (this.starts.length >= 90 || this.starts.filter(entry => entry.address === address).length >= 24) return false;
    this.starts.push({ address, at: now });
    return true;
  }

  async callback(address: string, run: () => Promise<void>): Promise<boolean> {
    const count = this.callbacks.get(address) ?? 0;
    if (this.active >= 8 || count >= 3) return false;
    this.callbacks.set(address, count + 1);
    this.active++;
    try {
      await run();
      return true;
    } finally {
      this.active--;
      const remaining = this.callbacks.get(address)! - 1;
      if (remaining) this.callbacks.set(address, remaining);
      else this.callbacks.delete(address);
    }
  }
}
