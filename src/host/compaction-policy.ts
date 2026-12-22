/** When a conversation is compacted: the numbers, and whose they are. */

import { envNumber } from "../config.ts";
import { knownContextWindow, type WindowRoute } from "./context-window.ts";

export interface CompactionPolicy {
  /** Compact once the assembled history is estimated above this many tokens. */
  triggerTokens: number;
  /** Keep at least this much of the tail verbatim, so recent work is never a summary. */
  keepTailTokens: number;
  /**
   * Compact once the window holds this many entries, whatever they weigh.
   *
   * Because the request assembler also has a hard entry cap, and a cap that is reached without
   * compaction having run drops the oldest entries with no summary and no notice — a long
   * conversation of short messages could silently lose the instruction that started it. Making the
   * count a compaction trigger means the entry cap is only ever a backstop.
   */
  maxEntries: number;
}

/** What applies when nobody set a number and the window is unknown. The settings are read in `policyForModel`, not here. */
export const DEFAULT_POLICY: CompactionPolicy = {
  triggerTokens: 60_000,
  keepTailTokens: 20_000,
  // 320, up from 50 — the 2026-08-29 chronic-compaction root cause (docs/23). Entries
  // are not the scarce resource; tokens are, and the token trigger governs. A
  // computer-use turn writes two entries per round, so 50 fired after nearly every
  // CUA turn at five-thousand-token histories — three compactions in one afternoon,
  // all logged as "over the 50 entry trigger", one of which cost MiniMax the
  // `computer` tool schema mid-task. The count stays only as a backstop against the
  // assembler's own entry cap, and sits under it for the same reason it always did.
  maxEntries: 320,
};

/**
 * The real context window, learned from the model rather than guessed.
 *
 * A fixed 60,000-token trigger is wrong in both directions: against a 1,000,000-token model it
 * throws away 94% of the usable context and summarises work that would have fitted, and against a
 * 200,000-token one it may still be too generous once the system prompt and tools are counted.
 *
 * Window observations belong to one provider route. The configured profile
 * is available even before the first response.
 *
 * Fraction of the window that may be occupied before compaction starts, and the share kept as tail.
 *
 * Expressed as "how much must be left free" rather than "how much may be used", which is the way it
 * has to be reasoned about: what matters is whether the *next* round still fits, and a round can add
 * a screenshot and a page of shell output.
 *
 * Functions, like every compaction setting here: config.json is applied after this module loads and again
 * when Settings are saved, so a constant would keep the default for the life of the process (INV-3404).
 */
const freeFraction = (): number => envNumber("AGENTBOX_COMPACT_FREE_FRACTION", 0.35);
const tailFraction = (): number => envNumber("AGENTBOX_COMPACT_TAIL_FRACTION", 0.3);

/**
 * The policy to use for a model, derived from its real window when that is known.
 *
 * A trigger set on the route itself (a Custom slot's "compact at") wins over everything: it is the most
 * specific number a person gave. It is held under 90% of a known window, so a number written for a larger
 * window than the endpoint reports still compacts before the request is refused.
 * Otherwise an explicit `AGENTBOX_COMPACT_AT_TOKENS` wins, under the same 90%: someone who set a number meant it.
 */
export function policyForModel(model: WindowRoute): CompactionPolicy {
  return decidePolicy(model).policy;
}

/** The installation's own compaction threshold, or undefined when nobody set one. */
export function thresholdSetting(): number | undefined {
  const setting = envNumber("AGENTBOX_COMPACT_AT_TOKENS", 0);
  return setting > 0 ? setting : undefined;
}

/** Whose number the trigger is: the route's own, the installation's setting, a share of the window, or the default. */
export type ThresholdSource = "endpoint" | "setting" | "window" | "default";
/** The policy with where its trigger came from; `held` when the 90% of the window cut the number somebody set (INV-3405). */
export function decidePolicy(model: WindowRoute): { policy: CompactionPolicy; source: ThresholdSource; held: boolean } {
  const window = knownContextWindow(model);
  const maxEntries = envNumber("AGENTBOX_COMPACT_MAX_ENTRIES", DEFAULT_POLICY.maxEntries);
  const held = (tokens: number): number => window === undefined ? tokens : Math.min(tokens, Math.floor(window * 0.9));
  const share = (trigger: number): CompactionPolicy =>
    ({ triggerTokens: trigger, keepTailTokens: Math.max(1_000, Math.floor(trigger * tailFraction())), maxEntries });
  const own = typeof model === "string" ? undefined : model.compactAtTokens;
  if (own !== undefined && Number.isSafeInteger(own) && own > 0) return { policy: share(held(own)), source: "endpoint", held: held(own) < own };
  const setting = thresholdSetting(), set = setting !== undefined;
  if (window === undefined || set) {
    const wanted = setting ?? DEFAULT_POLICY.triggerTokens;
    return {
      policy: { triggerTokens: held(wanted), keepTailTokens: envNumber("AGENTBOX_COMPACT_KEEP_TOKENS", DEFAULT_POLICY.keepTailTokens), maxEntries },
      source: set ? "setting" : "default", held: held(wanted) < wanted,
    };
  }
  return { policy: share(Math.floor(window * (1 - freeFraction()))), source: "window", held: false };
}
