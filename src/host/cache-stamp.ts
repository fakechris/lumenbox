import { randomUUID } from "node:crypto";
import { buildInfo, type BuildInfo } from "./build-info.ts";
import type { PrefixReport } from "./cache-prefix.ts";

// Bump when the host changes cache policy, independently of the release number.
export const CACHE_POLICY = "context-delta-v1";
export type CacheStamp = BuildInfo & { deployment: string; policy: string };
const processId = randomUUID();
export function cacheStamp(env: Record<string, string | undefined>): CacheStamp {
  const name = env.AGENTBOX_DEPLOYMENT_ID?.trim();
  return { ...buildInfo(), deployment: name && /^[A-Za-z0-9._-]{1,80}$/.test(name) ? name : "boot-" + processId, policy: CACHE_POLICY };
}
export function prefixLabel(p?: PrefixReport) {
  if (p?.state !== "compared") return p?.state ?? "unknown";
  const changes: string[] = [...p.changes];
  if (p.annotationAt) changes.push("annotation");
  if (p.message?.shorterResult) changes.push("shorterResult");
  return (p.sameTurn ? "within/" : "across/") + (changes.sort().join("+") || "unchanged");
}

// Keep low-cardinality observations through compaction without retaining prompt content.
export function observation(p: PrefixReport | undefined, reductions?: readonly { outcome: string }[]) {
  const gap = p?.state === "compared" ? p.gapMs : undefined;
  return {
    prefixChange: prefixLabel(p),
    ...(gap === undefined ? {} : { prefixGap: gap < 60_000 ? "<1m" : gap < 300_000 ? "1–5m" : gap < 3600_000 ? "5–60m" : "≥1h" }),
    ...(reductions && { contextReduction: [...new Set(reductions.map(x => x.outcome))].sort().join("+") || "none" }),
  };
}
