/** What the box can say about itself for its health report: the container's memory use and the image's own contract. */

import { readFileSync } from "node:fs";

export function containerMemory(): { memory_bytes?: number } {
  try {
    const bytes = Number(readFileSync("/sys/fs/cgroup/memory.current", "utf8").trim());
    return Number.isSafeInteger(bytes) && bytes >= 0 ? { memory_bytes: bytes } : {};
  } catch { return {}; }
}

/** The image's own statement of what it carries; read once, absent on older images. */
let contractCache: { contract: number; engines: Record<string, string>; onRequest?: string[]; builtAt?: string } | null | undefined;
export function imageContract(): { contract: number; engines: Record<string, string>; onRequest?: string[]; builtAt?: string } | undefined {
  if (contractCache === undefined) {
    try {
      contractCache = JSON.parse(readFileSync("/etc/lumenbox/contract.json", "utf8")) as typeof contractCache;
    } catch {
      contractCache = null;
    }
  }
  return contractCache ?? undefined;
}
