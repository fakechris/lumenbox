/**
 * A child process a test starts and cannot leave behind (INV-2852).
 *
 * A test that times out does not run the rest of its body, and a runner whose test left a long-running child holding a
 * pipe never finishes. So every child is registered here when it is started: it is killed by its pid in the test's
 * `after` hook, which runs on a timeout too, and again when this process exits for any reason. Its stdin is a pipe this
 * process holds, so a child written to exit when that closes (web/testing/exit-host.ts) goes with it even if neither hook ran.
 */
import { spawn, type ChildProcess } from "node:child_process";

const started = new Set<ChildProcess>();
let watching = false;

const stop = (child: ChildProcess) => {
  started.delete(child);
  if (child.exitCode === null && child.signalCode === null && child.pid !== undefined) {
    try { process.kill(child.pid, "SIGKILL"); } catch { /* gone already */ }
  }
  // Nothing of it keeps this process's event loop alive either.
  child.stdin?.destroy(); child.stdout?.destroy(); child.stderr?.destroy();
  child.unref();
};

/** Starts `script` under Node with `args`; `t.after` and this process's exit both end it. */
export function childHost(t: { after(fn: () => void | Promise<void>): void }, script: string, args: string[]): ChildProcess {
  const child = spawn(process.execPath, ["--experimental-transform-types", "--no-warnings", script, ...args], { stdio: ["pipe", "pipe", "pipe"] });
  started.add(child);
  if (!watching) {
    watching = true;
    process.once("exit", () => { for (const left of [...started]) stop(left); });
  }
  child.once("close", () => started.delete(child));
  t.after(() => stop(child));
  return child;
}
