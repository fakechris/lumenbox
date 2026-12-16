import { serviceLaunch, ServiceNotStarted } from "./box-service.ts";
import { cleanupBox } from "./work-executor.ts";
import type { BoxClient } from "../box/client.ts";
import type { ToolContext } from "./tools.ts";
import type { ExecutionOwner } from "./routine-execution.ts";
import type { RunRecord } from "./routine-runs.ts";

export type ProcessScope = { agent: string; id: string };
export type ScopeBox = Pick<BoxClient, "executionScope">;

export async function revoke(scopes: readonly ProcessScope[], boxFor: (agent: string) => ScopeBox | undefined) {
  const results = await Promise.all(scopes.map(async ({ agent, id }) => {
    try {
      const receipt = await boxFor(agent)?.executionScope("close", id);
      if (receipt?.confirmed !== true) return false;
      // A close receipt is scoped to the mechanism the Box observed. It cannot
      // resolve an uncertain job or an uncertain external effect.
      const basis = receipt.confirmationBasis;
      if (basis === "process-group" || basis === "group-and-pipe")
        console.warn(`[routine] scope ${id} closed (${basis}). Detached processes outside this evidence are unverified.`);
      return true;
    }
    catch { return false; }
  }));
  return results.every(Boolean);
}

export class RoutineResources {
  private closing = false;
  // Keep the originating client with the actual launch receipt, never look it up
  // by job id alone. A replacement Box must not discharge an earlier attempt.
  private readonly launched = new WeakMap<object, BoxClient>();
  private readonly pending = new Map<string, import("../protocol/index.ts").JobStartedResult>();
  awaitExit(id: string, job: import("../protocol/index.ts").JobStartedResult) {
    if (!this.closing && this.launched.has(job)) this.pending.set(id, job);
  }

  private async collectExits() {
    const queries = new Map<BoxClient, ReturnType<BoxClient["jobs"]>>();
    let timer: number | NodeJS.Timeout | undefined;
    const deadline = new Promise<undefined>(resolve => { timer = setTimeout(resolve, 1500); });
    try {
      await Promise.all([...this.pending].map(async ([id, job]) => {
        try {
          const box = this.launched.get(job)!;
          const query = queries.get(box) ?? box.jobs();
          queries.set(box, query);
          const exits = await Promise.race([query, deadline]);
          const matches = exits?.jobs.filter(row => row.job_id === job.job_id);
          const row = matches?.length === 1 ? matches[0] : undefined;
          if (!row || !Number.isSafeInteger(job.pid) || job.pid <= 0 || row.exitUnknown || row.pid !== job.pid || row.log_path !== job.log_path || row.running !== false ||
              row.interrupted || !Number.isInteger(row.exit_code) || row.exit_code! < 0) return;
          this.owner.activity?.({ kind: "result", id, outcome: row.exit_code === 0 ? "ok" : "failed" });
        } catch { /* No trustworthy, durable receipt. The attempt remains pending. */ }
      }));
    } finally { clearTimeout(timer); this.pending.clear(); }
  }
  private leases = new Map<ScopeBox, Promise<ProcessScope>>();
  private readonly desktopLeases = new Map<AbortSignal | ScopeBox, Map<ScopeBox, Promise<ProcessScope>>>();
  private cleanups = new Set<() => void>();
  constructor(private readonly owner: ExecutionOwner, private readonly allowed: () => boolean) {}

  get active() { return !this.closing && this.allowed(); }

  private async open(box: ScopeBox, agent: string, signal?: AbortSignal) {
    const { id } = await box.executionScope("open").catch(() => {
      throw new Error("Cannot establish process isolation. Check the sandbox connection and update the sandbox before retrying.");
    });
    if (!id) throw new Error("Update the sandbox to run commands with execution isolation.");
    const scope = { agent, id };
    try {
      if (!this.active) throw new Error("Execution ended before process launch.");
      this.owner.activity!({ kind: "scope", scope });
    } catch (error) {
      await revoke([scope], () => box);
      throw error;
    }
    const timer = setInterval(() => {
      if (!this.active) { clearInterval(timer); void revoke([scope], () => box); return; }
      void box.executionScope("renew", id).then(result => { if (!result.confirmed && !signal?.aborted) this.closing = true; }, () => { if (!signal?.aborted) this.closing = true; });
    }, 15_000);
    const abort = () => { clearInterval(timer); void revoke([scope], () => box); };
    if (signal?.aborted) abort();
    else signal?.addEventListener("abort", abort, { once: true });
    this.cleanups.add(() => { clearInterval(timer); signal?.removeEventListener("abort", abort); });
    timer.unref();
    return scope;
  }

  /** Recheck at the Box request, including after file reads and credential resolution. */
  bind(context: ToolContext, expired: () => boolean, stillAllowed?: () => Promise<boolean>): ToolContext {
    const box = context.box;
    if (!box) return context;
    const client = cleanupBox(box);
    const check = () => {
      if (!this.active || expired() || context.signal?.aborted || context.policy?.isStopped(context.agent.id)) throw new Error("Routine execution stopped.");
    };
    return { ...context, box: new Proxy(box, {
      get: (target, name, receiver) => {
        const method = Reflect.get(target, name);
        if (typeof method !== "function") return method;
        if (name === "browser" || name === "computer") {
          return async (input: unknown, options = {}) => {
            check();
            // A fork can be cancelled without stopping the parent or a sibling.
            const key = context.signal ?? client;
            const group = this.desktopLeases.get(key) ?? new Map<ScopeBox, Promise<ProcessScope>>();
            this.desktopLeases.set(key, group);
            let lease = group.get(client);
            if (!lease) {
              lease = this.open(client, context.agent.id, context.signal);
              group.set(client, lease);
            }
            const { id: executionScope } = await lease;
            check();
            return name === "browser"
              ? method.call(receiver, { ...input as object, executionScope })
              : method.call(receiver, input, { ...options, executionScope });
          };
        }
        if (name === "exec" || name === "startJob") {
          return async (command: string, options = {}) => {
            const service = name === "startJob" && serviceLaunch(options);
            if (service) {
              try {
                check();
                if (stillAllowed && !await stillAllowed() || !await service()) throw new ServiceNotStarted();
                check();
              } catch { throw new ServiceNotStarted("Launch permission changed before handoff. No service started."); }
              return method.call(receiver, command, options);
            }
            check();
            const lease = this.leases.get(client) ?? this.open(client, context.agent.id);
            this.leases.set(client, lease);
            const { id } = await lease;
            if (context.verifyPrivate) await context.verifyPrivate();
            if (stillAllowed && !await stillAllowed()) throw new Error("Launch permission changed before dispatch.");
            check();
            const result = await method.call(receiver, command, { ...options, scope: id });
            const job = name === "startJob" ? result : result?.still_running;
            if (job) this.launched.set(job, client);
            return result;
          };
        }
        if (name === "writeFile" && context.verifyPrivate) return async (...args: unknown[]) => {
          check();
          await context.verifyPrivate!();
          check();
          return method.apply(receiver, args);
        };
        // Preserve the receiver so internal calls (e.g. computer -> await health -> post)
        // also cross this check after asynchronous preparation.
        return (...args: unknown[]) => { check(); return method.apply(receiver, args); };
      }
    }) };
  }

  async close() {
    const canCollect = this.active;
    this.closing = true;
    // Observe before revocation. Killing a running job cannot prove its effect.
    if (canCollect && this.pending.size) await this.collectExits();
    for (const clean of this.cleanups) clean();
    this.cleanups.clear();
    const leases = [this.leases, ...this.desktopLeases.values()].flatMap(group => [...group]);
    const stopped = await Promise.all(leases.map(async ([box, opening]) => {
      const scope = await opening.catch(() => undefined);
      return !scope || revoke([scope], () => box);
    }));
    return stopped.every(Boolean);
  }
}

export async function retireProcesses(row: RunRecord, boxFor?: (agent: string) => ScopeBox | undefined) {
  // New starts always journal an explicit empty set before the first lease.
  // A legacy run with a verifiable owner needs an operator attestation.
  if (row.scopes === undefined && row.run && row.agent) return false;
  return !row.scopes?.length || (!!boxFor && await revoke(row.scopes, boxFor));
}
