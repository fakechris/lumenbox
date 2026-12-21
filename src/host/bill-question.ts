import { chargeGuest } from "./guest-turn.ts";
import type { UsageLog } from "./usage.ts";
import type { SpendLimits } from "./spend-limits.ts";

// A guest review belongs to the guest's door, never to a concurrent member turn.
export function billQuestion(
  deps: { usage: UsageLog; spend?: SpendLimits },
  record: Parameters<UsageLog["recordAside"]>[0],
  guest?: { turnId: string; door: string; conversation: string },
) {
  if (!guest) return deps.usage.recordAside(record);
  const verdict = chargeGuest(deps, { ...record, ...guest, round: 0, reason: "answer review" });
  if (verdict?.kind === "hit_day") void verdict.enforce().catch(() => {});
}
