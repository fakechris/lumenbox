import type { HealthResult } from "./index.ts";

type Peer = Pick<HealthResult, "protocol" | "protocolMin" | "capabilities">;
export const BOX_PROTOCOL_HEADER = "x-lumenbox-protocol";

export function offeredCapabilities(desktop: boolean): string[] {
  return ["exec", "jobs", "fs.upload-part", ...(desktop ? ["desktop.write"] : [])];
}

export function acceptsProtocol(value: string | string[] | undefined, min: number, max: number): boolean {
  if (value === undefined) return true; // Pre-negotiation clients
  return typeof value === "string" && /^[1-9][0-9]*$/.test(value) && Number(value) >= min && Number(value) <= max;
}

/** Also embedded in the settings page. Keep this pure and pass the live host range explicitly.
 * Legacy peers without a lower bound retain the historical minimum-only rule (INV-2834). */
export function boxCompatibility(peer: Peer | undefined, min: number, max: number) {
  const high = peer?.protocol;
  const low = peer?.protocolMin;
  if (min > max || !Number.isSafeInteger(min) || !Number.isSafeInteger(max)) return "unknown";
  const missing = peer?.capabilities !== undefined && (!Array.isArray(peer.capabilities) ||
    !peer.capabilities.includes("exec") || !peer.capabilities.includes("jobs"));
  if (high === undefined || !Number.isSafeInteger(high)) return missing ? "upgrade-box" : "unknown";
  if (high < min) return "upgrade-box";
  if (low !== undefined) {
    if (!Number.isSafeInteger(low) || low < 1 || low > high) return "unknown";
    if (low > max) return "upgrade-app";
  }
  // A missing list is a legacy peer. Only a declared list is exhaustive.
  return missing ? "upgrade-box" : "compatible";
}

export function selectedProtocol(peer: Peer, min: number, max: number): number | undefined {
  return boxCompatibility(peer, min, max) === "compatible" ? Math.min(max, peer.protocol!) : undefined;
}
