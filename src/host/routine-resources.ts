import type { BoxClient } from "../box/client.ts";
import type { ToolContext } from "./tools.ts";
import type { ExecutionOwner } from "./routine-execution.ts";
import type { RunRecord } from "./routine-runs.ts";

export type ProcessScope = { agent: string; id: string };
export type ScopeBox = Pick<BoxClient, "executionScope">;

export async function revoke(scopes: readonly ProcessScope[], boxFor: (agent: string) => ScopeBox | undefined) {
  const results = await Promise.all(scopes.map(async ({ agent, id }) => {
    try { return (await boxFor(agent)?.executionScope("close", id))?.confirmed === true; }
    catch { return false; }
  }));
  return results.every(Boolean);
}

export class RoutineResources {
  private closing = false;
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
            const key = context.signal ?? target;
            const group = this.desktopLeases.get(key) ?? new Map<ScopeBox, Promise<ProcessScope>>();
            this.desktopLeases.set(key, group);
            let lease = group.get(target);
            if (!lease) {
              lease = this.open(target, context.agent.id, context.signal);
              group.set(target, lease);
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
            check();
            const lease = this.leases.get(target) ?? this.open(target, context.agent.id);
            this.leases.set(target, lease);
            const { id } = await lease;
            if (context.verifyPrivate) await context.verifyPrivate();
            if (stillAllowed && !await stillAllowed()) throw new Error("Launch permission changed before dispatch.");
            check();
            return method.call(receiver, command, { ...options, scope: id });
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
    this.closing = true;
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
