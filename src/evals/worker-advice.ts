/** Offline decision boundary for a single worker producing a tabular export.
 * The observer receives selected facts only. It cannot call the worker's tools.
 */
export type Format = "csv" | "json";
export type Evidence = Readonly<{
  tool: "read_file" | "write_file";
  proposed: Format;
  requested: Format;
  test: "none" | "failed" | "passed";
}>;
type Target = Readonly<{ worker: string; version: number; instruction: number; authorized: boolean }>;
type Observer = (facts: Evidence, signal: AbortSignal) => Promise<Format | undefined>;
type Trigger = "shadow" | "first" | "failures" | "final";
type Suggestion = Target & { format: Format; evidence: Evidence; expires: number };

export class WorkerAdvice {
  private issued?: Suggestion;
  private used = false;
  private failures = 0;
  private lastVersion = -1;
  private readonly scope: Target;
  private cancelled = false;
  private readonly controller = new AbortController();
  outcome = "silent";
  waitMs = 0;

  constructor(
    private readonly current: () => Target,
    private readonly observe: Observer,
    private readonly spend: () => boolean,
    private readonly trigger: Trigger = "shadow",
    private readonly ttlMs = 100,
  ) {
    this.scope = { ...current() };
    if (!Number.isSafeInteger(ttlMs) || ttlMs < 1 || ttlMs > 2147483647) throw Error("invalid advice deadline");
  }

  invalidate() {
    this.cancelled = true;
    this.controller.abort();
  }

  private matches(target: Target) {
    const now = this.current();
    return this.scope.authorized && this.scope.worker === now.worker && this.scope.instruction === now.instruction &&
      !this.cancelled && target.authorized && now.authorized && now.worker === target.worker &&
      now.instruction === target.instruction && now.version === target.version;
  }

  usable(note: Suggestion) {
    return note === this.issued && this.matches(note) && performance.now() < note.expires;
  }

  async consider(target: Target, event: Evidence, final = false): Promise<Suggestion | undefined> {
    if (this.used || !this.matches(target)) return;
    const { tool, proposed, requested, test } = event;
    if (this.trigger === "shadow") { this.outcome = "observed"; return; }
    if (this.trigger === "failures") {
      if (tool !== "write_file" || target.version <= this.lastVersion) return;
      this.failures = test === "failed" ? (this.lastVersion === target.version - 1 ? this.failures + 1 : 1) : 0;
      this.lastVersion = target.version;
      if (this.failures < 2) return;
    }
    if (this.trigger === "first" && tool !== "read_file") return;
    if ((this.trigger === "final") !== final) return;
    this.used = true;
    if (!this.spend()) { this.outcome = "budget"; return; }
    const evidence = Object.freeze({ tool, proposed, requested, test });
    const snapshot = { ...target };
    const start = performance.now();
    const expires = start + this.ttlMs;
    const { signal } = this.controller;
    const abort = new Promise<undefined>(resolve => signal.addEventListener("abort", () => resolve(undefined), { once: true }));
    const timer = setTimeout(() => this.controller.abort(), this.ttlMs);
    try {
      const format = await Promise.race([abort, this.observe(evidence, signal)]);
      if (!this.matches(snapshot)) this.outcome = "stale";
      else if (signal.aborted || performance.now() >= expires) this.outcome = "timeout";
      else if (format !== "csv" && format !== "json") this.outcome = "abstained";
      else {
        this.outcome = "suggested";
        this.issued = Object.freeze({ ...snapshot, format, evidence, expires });
        return this.issued;
      }
    } catch {
      this.outcome = "unavailable";
    } finally {
      clearTimeout(timer);
      this.waitMs = performance.now() - start;
      this.controller.abort();
    }
  }
}
