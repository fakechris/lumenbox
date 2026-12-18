import { calibratedTokens, knownContextWindow, noteContextWindow, policyForModel } from "./compaction.ts";
import type { ProviderProfile } from "./provider.ts";

type Route = Pick<ProviderProfile, "model" | "label" | "baseUrl" | "contextWindow" | "windowSource" | "compactAtTokens" | "maxTokens">;
type Size = { total: number; floor: number };
const wire = (p: Route) => p.label + "|" + (p.baseUrl ?? "");

/** Per live turn, never persisted. Restored bytes already survived this fold.
 * Count them for capacity, but don't schedule another fold for those same bytes. */
export class RefreshPressure {
  private prior?: { route: Route; window?: number | undefined; trigger: number; restored: number; floor: number };
  private observed = "";
  constructor(private readonly log: (record: object) => void) {}

  observe(p: Route, usage: unknown) {
    const u = usage as { max_tokens?: number; context_window?: number };
    const valid = (n?: number) => Number.isSafeInteger(n) && (n ?? 0) > 0;
    const reported = valid(u.max_tokens) ? u.max_tokens : valid(u.context_window) ? u.context_window : undefined;
    noteContextWindow(p, reported);
    const window = knownContextWindow(p) ?? null;
    const source = reported ? (reported === u.max_tokens ? "usage.max_tokens" : "usage.context_window") :
      knownContextWindow({ ...p, contextWindow: undefined }) ? "usage.cached" :
      p.contextWindow != null ? p.windowSource ?? "profile" : "unreported";
    const info = { model: p.model, provider: p.label, source, window, trigger: policyForModel(p).triggerTokens };
    const signature = JSON.stringify(info);
    if (signature !== this.observed) this.log({ phase: "window", ...info });
    this.observed = signature;
  }

  refreshed(p: Route, size: Size, restored: number, reason: string) {
    this.prior = { route: p, window: knownContextWindow(p), trigger: policyForModel(p).triggerTokens, restored, floor: size.floor };
    this.log({ phase: "refresh", reason, model: p.model, restored, ...size, calibrated: calibratedTokens(wire(p), size.total) });
  }

  reset(reason: string) { delete this.prior; this.log({ phase: "relief", reason }); }

  needed(p: Route, size: Size, entries: number) {
    const { triggerTokens: trigger, maxEntries } = policyForModel(p);
    const window = knownContextWindow(p);
    const previous = this.prior;
    const adjusted = (n: number) => calibratedTokens(wire(p), n);
    const total = adjusted(size.total);
    const history = total - adjusted(size.floor);
    if (history <= trigger) return false;
    const restored = previous && previous.route === p && previous.trigger === trigger &&
      previous.window === window && previous.floor === size.floor && entries < maxEntries &&
      (window === undefined || Math.max(size.total, total) + p.maxTokens < window) ? previous.restored : 0;
    const refresh = adjusted(size.total - restored) - adjusted(size.floor) > trigger;
    this.log({ phase: "pressure", model: p.model, trigger, history, restored, refresh, ...size, calibrated: total });
    return refresh;
  }
}
