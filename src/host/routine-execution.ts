/** The schedule ledger owns routine execution. Its other consumers only project a decision.
 * A boot is one lifetime under the home lock. No timeouts or leases between local workers.
 */
import { followScope } from "./derived-execution.ts";
import { randomUUID } from "node:crypto";
import type { RunRecord } from "./routine-runs.ts";
import type { PolicyStamp } from "./routine-authority.ts";

export interface ExecutionRef {
  root: string;
  boot: string;
  id: string;
  parent?: string;
}
export type Activity =
  | { kind: "usage"; tokens: number }
  | { kind: "scope"; scope: import("./routine-resources.ts").ProcessScope }
  | { kind: "policy"; stamp: PolicyStamp }
  | { kind: "attempt"; tool: string; id: string }
  | { kind: "result"; id: string; outcome: import("../protocol/index.ts").Outcome; delivery?: import("../protocol/index.ts").Delivery }
  | { kind: "fork" | "job"; ref: ExecutionRef };
export interface ExecutionOwner {
  resources?: import("./routine-resources.ts").RoutineResources;
  execution?: ExecutionRef;
  activity?: (event: Activity) => void;
}
type Extra = Omit<RunRecord, "slug" | "at" | "event">;
type Decision = "active" | "interrupted" | "finished" | "unknown";

// The home lock excludes other processes. A replacement scheduler in this process
// also invalidates callbacks still held by its predecessor.
const owners = new Map<string, string>();

export class RoutineExecutions {
  private path?: string;
  own(path?: string) {
    if (!path) return;
    this.path = path;
    owners.set(path, this.boot);
  }
  get current() { return !this.path || owners.get(this.path) === this.boot; }
  readonly boot = randomUUID();
  private readonly running = new Map<string, RunRecord>();
  get open(): ReadonlyMap<string, RunRecord> { return this.running; }
  private readonly byId = new Map<string, RunRecord>();

  decision(id: string | undefined): Decision {
    const record = id && this.byId.get(id);
    if (!record) return "unknown";
    if (record.event === "finished") return record.code === "interrupted" ? "interrupted" : "finished";
    // A scope alone cannot reconstruct the original wake, delivery ownership or process isolation.
    // No generic replay of an inherited run, even if no tool attempt was recorded.
    return this.current && record.boot === this.boot ? "active" : "interrupted";
  }

  /** Capture consumption before cleanup. Neither the legacy estimate nor
   * checkpoint I/O may prevent resource revocation. */
  usage(run: ExecutionOwner & { id: string; state: string }, actual: number | undefined, estimate: () => number | undefined,
    log: (message: string) => void): number | undefined {
    let tokens = actual;
    try {
      tokens ??= estimate();
      if (tokens !== undefined && run.state !== "ended") run.activity?.({ kind: "usage", tokens });
    } catch (error) {
      log(`Usage checkpoint failed for ${run.id} (${tokens ?? "unknown"} tokens): ${String(error)}`);
    }
    return tokens;
  }

  result(id: string) { return this.byId.get(id); }

  /** Fold only committed facts. Late finishes and receipts never consume another window. */
  note(row: RunRecord): void {
    const key = row.slug;
    if (row.event === "started") {
      if (row.run && this.byId.has(row.run)) return;
      this.running.set(key, row);
      if (row.run) this.byId.set(row.run, row);
      return;
    }
    const start = this.open.get(key);
    if (!start || row.run !== start.run) return;
    if (row.event === "execution") {
      if (start.boot !== row.boot) return;
      const activity = row.activity;
      let pendingEffects = start.pendingEffects;
      if (activity?.kind === "attempt") pendingEffects = [...(pendingEffects ?? []), { id: activity.id, tool: activity.tool }];
      // The desktop can confirm delivery while the business postcondition stays unknown.
      // Do not replay verified input or turn its unknown postcondition into a success.
      if (activity?.kind === "result" && (activity.outcome !== "unknown" || activity.delivery === "delivered_verified")) pendingEffects = pendingEffects?.filter(a => a.id !== activity.id);
      const updated = { ...start, pendingEffects, ...(activity?.kind === "usage" ? { tokens: activity.tokens } : {}),
        ...(activity?.kind === "scope" ? { scopes: [...(start.scopes ?? []), activity.scope] } : {}),
        ...(row.activity?.kind === "policy" ? { authority: row.activity.stamp } : {}) };
      this.running.set(key, updated);
      if (row.run) this.byId.set(row.run, updated);
    }
    if (row.event === "finished" && row.retry === undefined) {
      this.running.delete(key);
      if (row.run) {
        this.byId.delete(row.run);
        this.byId.set(row.run, row);
        if (this.byId.size > 20_000) {
          for (const [id, entry] of this.byId) {
            if (entry.event === "finished") this.byId.delete(id);
            if (this.byId.size <= 10_000) break;
          }
        }
      }
    }
  }

  /** One synchronous compare-and-append under the single host lock. The caller folds the durable
   * line before this returns. Recovery exclusively owns the interruption of prior boots. */
  write(key: string, event: RunRecord["event"], extra: Extra, commit: (extra: Extra) => void): boolean {
    if (!this.current) return false;
    const current = this.open.get(key);
    if (event === "started") {
      if (current || !extra.run || this.byId.has(extra.run)) return false;
      commit({ ...extra, scopes: [], boot: this.boot, execution: { id: extra.run, root: extra.run, boot: this.boot } });
    } else if (event === "execution" || (event === "finished" && extra.retry === undefined)) {
      if (!current || current.run !== extra.run || current.boot !== extra.boot) return false;
      const recovery = current.boot !== this.boot;
      if (recovery && (event !== "finished" || extra.code !== "interrupted")) return false;
      commit({ ...(event === "finished" && current.tokens !== undefined ? { tokens: current.tokens } : {}), ...extra, boot: this.boot, ...(current.execution ? { execution: current.execution } : {}),
        ...(recovery || extra.code === "interrupted" ? { recovered: true, ...(current.authority ? { authority: current.authority } : {}) } : {}),
        ...(event === "finished" && (current.pendingEffects?.length || !current.execution)
          ? { effect: "unknown" as const, pendingEffects: current.pendingEffects } : {}) });
    } else commit(extra);
    return true;
  }
}

type Context = import("./tools.ts").ToolContext;
export function routineOwner(context: Pick<Context, "routineParent" | "routineOriginOf" | "routineRunOf" | "routineRunId" | "conversation">) {
  const parent = context.routineParent;
  const run = parent ? context.routineOriginOf?.(parent.conversation) : context.routineRunOf?.(context.conversation ?? "");
  const id = parent?.runId ?? context.routineRunId;
  return id && run?.execution && run.execution.root !== id ? undefined : run;
}

export function childExecution(context: Context, kind: "job" | "fork", id: string) {
  const run = routineOwner(context);
  if (!run?.execution) {
    if (context.routineParent || context.routineRunId) throw new Error("No active routine execution for this child.");
    return { owner: "ordinary" as const, scope: followScope(context) };
  }
  const ref = { ...run.execution, parent: context.turnId ?? run.execution.id, id };
  run.activity?.({ kind, ref });
  return { execution: ref, scope: followScope(context) };
}
