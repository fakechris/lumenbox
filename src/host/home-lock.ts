/**
 * One host runs on a home at a time, and the next one can read how the last one stopped (INV-2852).
 *
 * Every store under a home keeps its own copy in memory and treats it as the authority: two
 * processes on one home each hand out the same next task id, and the first to compact a ledger
 * rewrites it without the other's lines. Nothing stopped a second process from starting — a
 * terminal chat beside the running app built a whole host over the live files.
 *
 * So a process that runs a host takes `HOST.lock` first. The file names its holder; a holder that
 * is alive is not displaced — the second process is told who holds the home and stops. A file
 * whose holder is gone is taken over, and what it says is the one record of how the last run
 * ended: marked `stopped` by a run that left on purpose, left unmarked by one that died. The
 * recovery reads that as part of what the last run left.
 *
 * The SQLite reservation guards the whole run. PID and heartbeat checks are for older hosts
 * that wrote only the JSON record. A stale heartbeat cannot evict a writer holding a reservation.
 */
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { reserveWriter } from "../process-lock.ts";
import { join } from "node:path";

export const HOME_LOCK_FILE = "HOST.lock";

/** How the run before this one ended: `none` when no run held the home before. */
export type LastStop = "none" | "stopped" | "died";

interface LockRecord {
  reserved?: true;
  pid: number;
  at: string;
  /** When the holder's process started, in the system's own words; absent where it cannot be asked. */
  started?: string;
  /** The holder's last heartbeat, kept only where `started` is not available. */
  beat?: string;
  boot?: string;
  stopped?: { at: string; how: string };
}

/** A holder without a start time refreshes its heartbeat this often, and is taken for gone after this long without one. */
export const HEARTBEAT_MS = 20_000, HEARTBEAT_STALE_MS = 90_000;

/** A live process holds the home. Not a crash and not a damaged home: start again when it has stopped. */
export class HomeHeldError extends Error {
  constructor(readonly home: string, readonly holder: number) {
    super(`Another LumenBox process (pid ${holder}) is running on ${home}. Stop it first, or use the app that is already open; nothing was changed by this one.`);
    this.name = "HomeHeldError";
  }
}

export interface HomeHold {
  /** How the run that held the home before this one ended. */
  last: LastStop;
  /** Writes down which run of the host this is: the id its turn ledger stamps on what it begins. */
  name(boot: string | undefined): void;
  /** This run is leaving on purpose. Synchronous, and safe to call more than once and from a signal handler. */
  stopped(how: string): void;
}

export interface HomeLockOptions {
  pid?: number;
  /** Whether a process is still there; EPERM counts as there. */
  alive?: (pid: number) => boolean;
  /** When a process started, as the system says it; undefined when it cannot be asked or the process is gone. */
  startOf?: (pid: number) => string | undefined;
  now?: () => Date;
}

/**
 * `ps -o lstart=`: the start time of one process, to the second, on macOS and Linux. In the C locale, so two runs under
 * different language settings read the same words. Not on Windows, which has no `ps`: the heartbeat stands in there.
 */
export function processStart(pid: number): string | undefined {
  if (process.platform === "win32") return undefined;
  try {
    const out = execFileSync("ps", ["-o", "lstart=", "-p", String(pid)], { encoding: "utf8", env: { PATH: "/usr/bin:/bin:/usr/sbin:/sbin", LC_ALL: "C", LANG: "C" }, stdio: ["ignore", "pipe", "ignore"], timeout: 5_000 }).trim();
    return out === "" ? undefined : out;
  } catch {
    return undefined;
  }
}

function there(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

function read(path: string): LockRecord | undefined {
  try {
    const row = JSON.parse(readFileSync(path, "utf8")) as LockRecord;
    return typeof row?.pid === "number" ? row : undefined;
  } catch {
    return undefined; // gone, or half written by a process that died writing it: nobody holds it
  }
}

/** Takes the home for this process, or throws `HomeHeldError` naming the live process that has it. */
export function holdHome(home: string, options: HomeLockOptions = {}): HomeHold {
  const path = join(home, HOME_LOCK_FILE), pid = options.pid ?? process.pid, alive = options.alive ?? there, now = options.now ?? (() => new Date());
  const startOf = options.startOf ?? processStart, started = startOf(pid);
  let mine: LockRecord = { reserved: true, pid, at: now().toISOString(), ...(started !== undefined ? { started } : { beat: now().toISOString() }) };
  /** Whether the process the record names is the one that wrote it, and still there. */
  const holds = (held: LockRecord): boolean => {
    if (!alive(held.pid)) return false;
    if (held.started !== undefined) { const seen = startOf(held.pid); return seen === undefined || seen === held.started; } // cannot be asked now: obeyed, not displaced
    return held.beat === undefined || now().getTime() - Date.parse(held.beat) < HEARTBEAT_STALE_MS;
  };
  const release = reserveWriter(path, () => new HomeHeldError(home, read(path)?.pid ?? 0));
  let last: LastStop;
  try {
    const held = read(path);
    if (held && !held.reserved && held.pid !== pid && !held.stopped && holds(held)) throw new HomeHeldError(home, held.pid);
    last = !held ? "none" : held.stopped || (!held.reserved && held.pid === pid) ? "stopped" : "died";
    writeFileSync(path, JSON.stringify(mine) + "\n", { mode: 0o600 });
  } catch (error) {
    release();
    throw error;
  }
  let closed = false;
  // Over the file it already holds, in place: each record is longer than the one before it, and a stop must create nothing —
  // it runs in a signal handler, often while whoever stopped the process is already removing the home.
  const write = () => {
    try {
      writeFileSync(path, `${JSON.stringify(mine)}\n`, { flag: "r+" });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  };
  // Only a holder the system cannot vouch for keeps a heartbeat; it does not keep the process alive.
  const beating = started === undefined ? setInterval(() => { if (read(path)?.pid === pid) { mine = { ...mine, beat: now().toISOString() }; write(); } }, HEARTBEAT_MS) : undefined;
  beating?.unref();
  return {
    last,
    name: boot => { if (!closed && boot !== undefined && read(path)?.pid === pid) { mine = { ...mine, boot }; write(); } },
    stopped: how => {
      // Only its own record: a process that lost the home to another must not mark that one as stopped.
      if (beating !== undefined) clearInterval(beating);
      if (closed) return;
      closed = true;
      mine = { ...mine, stopped: { at: now().toISOString(), how } };
      try { if (read(path)?.pid === pid) write(); } finally { release(); }
    },
  };
}

/**
 * For a command that runs a host until it ends (a terminal chat): the home is held for the life of the process and
 * marked stopped however it leaves. Such a command resumes nothing itself; the mark is for the host that starts next.
 */
export function holdHomeToExit(home: string, proc: Pick<NodeJS.Process, "once"> = process): HomeHold {
  const hold = holdHome(home);
  proc.once("exit", () => hold.stopped("exit"));
  return hold;
}
