import { randomUUID } from "node:crypto";
import type { ChildProcess } from "node:child_process";
import { killTree, readProcessTable, treeOf } from "./process-tree.ts";

// The lease is local to this daemon boot. Closing first disallows new spawns,
// including requests already waiting for the display. Never signal a saved PID on restart.
type Scope = { children: Set<ChildProcess>; draining: Set<number>; timer?: NodeJS.Timeout; closed: boolean };
export class ExecutionScopes {
  private readonly scopes = new Map<string, Scope>();
  constructor(private readonly boot: string, private readonly lifetime = 60_000) {}

  routes(exec: (body: unknown) => Promise<unknown>) {
    return {
      "POST /jobs/scope": async ({ action, id }: { action: string; id: string }) => {
        if (action === "open") return { id: this.open() };
        if (action === "close") return { confirmed: await this.close(id) };
        if (action !== "renew") throw new Error("Invalid scope action");
        this.renew(id);
        return { confirmed: true };
      },
      "POST /exec/scoped": async (body: { scope: string }) => {
        if (!body.scope) throw new Error("Missing execution scope");
        return exec(body);
      },
    };
  }

  open() {
    const id = this.boot + "/" + randomUUID();
    this.scopes.set(id, { children: new Set(), draining: new Set(), closed: false });
    this.renew(id);
    return id;
  }

  private active(id: string) {
    const scope = this.scopes.get(id);
    if (!scope || scope.closed) throw new Error("Execution scope expired");
    return scope;
  }

  assertActive(id?: string) {
    if (id !== undefined) this.active(id);
  }

  renew(id: string) {
    const scope = this.active(id);
    clearTimeout(scope.timer);
    scope.timer = setTimeout(() => { void this.close(id); }, this.lifetime);
    scope.timer.unref();
  }

  // Called synchronously on the same stack as spawn; adoption by JobService keeps this child.
  tracker(id: string) {
    const scope = this.active(id);
    return (child: ChildProcess) => {
      if (!child.pid) return;
      scope.children.add(child);
      child.once("exit", () => {
        scope.children.delete(child);
        // A detached shell may finish before its background process group.
        const group = child.pid!;
        scope.draining.add(-group);
        try { process.kill(-group, "SIGKILL"); } catch { /* Only ESRCH during verification proves exit. */ }
      });
      if (scope.closed) killTree(child.pid);
    };
  }

  async close(id: string): Promise<boolean> {
    if (!id.startsWith(this.boot + "/")) return false;
    const scope = this.scopes.get(id);
    if (!scope) return true;
    scope.closed = true;
    clearTimeout(scope.timer);
    const table = readProcessTable();
    for (const child of scope.children) {
      if (!child.pid || child.exitCode !== null || child.signalCode !== null) continue;
      scope.draining.add(-child.pid);
      for (const pid of treeOf(child.pid, table).pids) scope.draining.add(pid);
      killTree(child.pid, table);
    }
    for (let i = 0; i < 100; i++) {
      for (const pid of scope.draining) {
        try { process.kill(pid, 0); } catch (error) {
          if ((error as NodeJS.ErrnoException).code === "ESRCH") scope.draining.delete(pid);
        }
      }
      if (!scope.children.size && !scope.draining.size) {
        this.scopes.delete(id);
        return true;
      }
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    return false;
  }
}
