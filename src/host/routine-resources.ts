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
  private timers = new Set<NodeJS.Timeout>();
  constructor(private readonly owner: ExecutionOwner, private readonly allowed: () => boolean) {}

  get active() { return !this.closing && this.allowed(); }

  private async open(box: ScopeBox, agent: string) {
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
      void box.executionScope("renew", id).then(result => { if (!result.confirmed) this.closing = true; }, () => { this.closing = true; });
    }, 15_000);
    this.timers.add(timer);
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
        if (name === "exec" || name === "startJob") {
          return async (command: string, options = {}) => {
            check();
            const lease = this.leases.get(target) ?? this.open(target, context.agent.id);
            this.leases.set(target, lease);
            const { id } = await lease;
            if (stillAllowed && !await stillAllowed()) throw new Error("Launch permission changed before dispatch.");
            check();
            return method.call(receiver, command, { ...options, scope: id });
          };
        }
        // Preserve the receiver so internal calls (e.g. computer -> await health -> post)
        // also cross this check after asynchronous preparation.
        return (...args: unknown[]) => { check(); return method.apply(receiver, args); };
      }
    }) };
  }

  async close() {
    this.closing = true;
    for (const timer of this.timers) clearInterval(timer);
    const stopped = await Promise.all([...this.leases].map(async ([box, opening]) => {
      const scope = await opening.catch(() => undefined);
      return !scope || revoke([scope], () => box);
    }));
    return stopped.every(Boolean);
  }
}

export async function retireProcesses(row: RunRecord, boxFor?: (agent: string) => ScopeBox | undefined) {
  return !row.scopes?.length || (!!boxFor && await revoke(row.scopes, boxFor));
}
