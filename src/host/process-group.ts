/**
 * Stopping a program this process started, with everything that program started (INV-2626).
 *
 * `child.kill()` signals one process. A stdio MCP server is rarely one process: under the host
 * sandbox the child is the sandbox's launcher, which starts the server (and on Linux the bridges to
 * the egress proxy) below it; an `npx` server is a shell, npm and then the server. Signalling only
 * the first leaves the rest running whenever the first does not take them with it — and they keep
 * the pipes this process reads open, so a process that has finished everything else does not exit.
 * Measured on Linux: a launcher signalled while it was still building its namespace died, and the
 * half it had already forked went on to start the server, which nothing ever stopped.
 *
 * So the child is started as the leader of its own process group (`detached: true` at spawn), and
 * stopping it signals the group: SIGTERM, then SIGKILL for whatever is left when the grace period
 * ends. SIGKILL is not optional politeness: the first process of a process namespace ignores a
 * SIGTERM from outside it, and killing that process is what ends everything inside.
 *
 * A group of its own is also out of reach of the terminal's Ctrl-C, which used to end these
 * programs along with the host. So a group that is still there when this process exits is killed
 * then (`ownGroup`): a host that leaves without stopping its servers does not leave them behind.
 */

import type { ChildProcess } from "node:child_process";

/** How long a group gets after SIGTERM before SIGKILL. */
export const STOP_GRACE_MS = 500;
/** How long after SIGKILL the group is still watched before the wait is given up. */
const KILLED_WAIT_MS = 2_000;
const POLL_MS = 20;

/** Groups this process started and has not yet seen end. */
const owned = new Set<number>();
let sweepInstalled = false;

/** Records that `child` (spawned with `detached: true`) leads a group this process must not outlive. */
export function ownGroup(child: ChildProcess): void {
  const pid = child.pid;
  if (process.platform === "win32" || pid === undefined || !Number.isInteger(pid) || pid <= 1) return;
  owned.add(pid);
  if (sweepInstalled) return;
  sweepInstalled = true;
  // Synchronous, as an exit handler must be: there is no grace period left to give.
  process.on("exit", () => {
    for (const leader of owned) {
      try {
        process.kill(-leader, "SIGKILL");
      } catch {
        // Gone already.
      }
    }
  });
}

/** Whether any process is left in the group `pid` leads. */
export function groupAlive(pid: number): boolean {
  try {
    process.kill(-pid, 0);
    return true;
  } catch (error) {
    // EPERM: something is there that this process may not signal. Only "no such process" is absence.
    return (error as NodeJS.ErrnoException).code !== "ESRCH";
  }
}

/**
 * Stops `child` and its process group, and resolves once none of it is left: `true`, or `false`
 * when something survived SIGKILL for two seconds (a zombie nobody reaps, a process of another
 * user). The child must have been spawned with `detached: true`, so that it leads a group of its
 * own; where there are no process groups (Windows) only the child is signalled.
 *
 * The wait is on a referenced timer on purpose: a caller that is itself about to exit stays up
 * for the grace period at most, and does not leave before the SIGKILL has been sent.
 */
export function stopProcessGroup(child: ChildProcess, graceMs = STOP_GRACE_MS): Promise<boolean> {
  const pid = child.pid;
  // Never spawned: there is nothing to stop.
  if (pid === undefined) return Promise.resolve(true);
  // A group is signalled by its negated leader, and -1 is "every process this user may signal":
  // a pid that is not plainly a child of ours is signalled alone, never as a group.
  if (process.platform === "win32" || !Number.isInteger(pid) || pid <= 1) {
    child.kill();
    return Promise.resolve(child.exitCode !== null || child.signalCode !== null);
  }
  const signal = (name: NodeJS.Signals): void => {
    try {
      process.kill(-pid, name);
    } catch {
      // Gone already, which is what was wanted; anything else shows as still alive below.
    }
  };
  signal("SIGTERM");
  return new Promise(resolve => {
    const started = Date.now();
    let killed = false;
    // Either way the group is no longer this process's to end at exit: its number may be given to another.
    const done = (gone: boolean): void => {
      owned.delete(pid);
      resolve(gone);
    };
    const check = (): void => {
      const waited = Date.now() - started;
      if (!groupAlive(pid)) done(true);
      else if (killed && waited >= graceMs + KILLED_WAIT_MS) done(false);
      else {
        if (!killed && waited >= graceMs) {
          killed = true;
          signal("SIGKILL");
        }
        setTimeout(check, POLL_MS);
      }
    };
    check();
  });
}
