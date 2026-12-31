/** Limits for the optional, single-replica trial. No limits on the private listener change. */
export const pilotHttp = {
  headersTimeout: 10_000,
  requestTimeout: 120_000,
  connectionsCheckingInterval: 5_000,
  keepAliveTimeout: 5_000,
  maxHeaderSize: 16 * 1024,
};

const minute = 60_000;

// The proxy supplies a validated IP. Group IPv6 privacy addresses by /64,
// but keep IPv4-mapped clients in the same bucket as their IPv4 address.
function sourceKey(address: string): string {
  if (!address.includes(":")) return address;
  const ip = new URL("http://[" + address + "]").hostname.slice(1, -1);
  if (ip.startsWith("::ffff:") && ip.split(":").length === 5) {
    const n = ip.split(":").slice(-2).map(word => parseInt(word, 16));
    return n.flatMap(word => [word >> 8, word & 255]).join(".");
  }
  const [left, right] = ip.split("::");
  const head = left ? left.split(":") : [];
  const tail = right ? right.split(":") : [];
  return [...head, ...Array(8 - head.length - tail.length).fill("0"), ...tail].slice(0, 4).join(":");
}

/** Keep the ten-minute sign-in state store below its ceiling even if nobody finishes.
 * Reserve independent callback capacity so a burst of starts cannot strand existing logins. */
export class PilotCapacity {
  private starts: { address: string; at: number }[] = [];
  private callbacks = new Map<string, number>();
  private active = 0;

  constructor(private readonly clock: () => number = Date.now) {}

  start(address: string): boolean {
    address = sourceKey(address);
    const now = this.clock();
    this.starts = this.starts.filter(entry => entry.at > now - minute);
    if (this.starts.length >= 90 || this.starts.filter(entry => entry.address === address).length >= 24) return false;
    this.starts.push({ address, at: now });
    return true;
  }

  async callback(address: string, run: () => Promise<void>): Promise<boolean> {
    address = sourceKey(address);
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
