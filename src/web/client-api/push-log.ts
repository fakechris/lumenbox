/**
 * What became of a device's recent wakes (INV-2706): sent, or not and why, for `GET /devices/self/push/diagnostics`.
 *
 * Kept in memory, a few per device and only for a while: it answers "why did my phone not ring last night", not what
 * happened in March, and a restart starts it again. An entry is the change's `seq`, its kind, when and the outcome — never
 * the words of what it was about, never the push token, never the gateway's address or its free-text message.
 */

import type { PushTicket } from "../../push-gateway/gateway-server.ts";

/** What became of one wake for one device. */
export const PUSH_OUTCOMES = [
  "sent", "level", "quiet-hours", "daily-allowance", "not-registered", "push-off", "device-not-registered", "gateway-refused", "gateway-unreachable",
] as const;
export type PushOutcome = (typeof PUSH_OUTCOMES)[number];
/** The gateway's codes for a wake it took and could not deliver, other than `DeviceNotRegistered` (gateway-server.ts `PushTicketErrorCode`). */
export const GATEWAY_REFUSALS = ["InvalidCredentials", "MessageTooBig", "MessageRateExceeded", "MismatchSenderId"] as const;

export interface PushEntry {
  at: string;
  seq?: number;
  /** A notification kind (`approval`, `work`, `test`…), never its words. */
  kind?: string;
  outcome: PushOutcome;
  /** For `gateway-refused`: the gateway's code, when it is one of `GATEWAY_REFUSALS`. */
  gatewayError?: string;
}

/** The most entries kept for one device, and for how long. */
export const PUSH_LOG_ENTRIES = 20;
export const PUSH_LOG_DAYS = 7;

/** What a gateway ticket for this device says became of the wake. */
export function outcomeOfTicket(ticket: PushTicket): Pick<PushEntry, "outcome" | "gatewayError"> {
  if (ticket.status === "ok") return { outcome: "sent" };
  const code = ticket.details?.error;
  if (code === "DeviceNotRegistered") return { outcome: "device-not-registered" };
  return { outcome: "gateway-refused", ...(code !== undefined && (GATEWAY_REFUSALS as readonly string[]).includes(code) ? { gatewayError: code } : {}) };
}

export class PushLog {
  private readonly byDevice = new Map<string, PushEntry[]>();

  constructor(private readonly now: () => Date = () => new Date()) {}

  record(deviceId: string, entry: Omit<PushEntry, "at">): PushEntry {
    const horizon = this.now().getTime() - PUSH_LOG_DAYS * 86_400_000;
    // Whoever has nothing recent is forgotten as anyone is recorded: an ended device does not linger here.
    for (const [id, entries] of this.byDevice) if (Date.parse(entries.at(-1)!.at) < horizon) this.byDevice.delete(id);
    const kept = this.byDevice.get(deviceId) ?? [], line = { at: this.now().toISOString(), ...entry };
    kept.push(line);
    this.byDevice.set(deviceId, kept.filter(one => Date.parse(one.at) >= horizon).slice(-PUSH_LOG_ENTRIES));
    return line;
  }

  /** This device's entries, newest first. */
  of(deviceId: string): PushEntry[] {
    const horizon = this.now().getTime() - PUSH_LOG_DAYS * 86_400_000;
    return (this.byDevice.get(deviceId) ?? []).filter(line => Date.parse(line.at) >= horizon).reverse();
  }
}
