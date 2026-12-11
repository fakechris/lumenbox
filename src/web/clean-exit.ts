/**
 * The process leaving on purpose.
 *
 * A Ctrl-C, a `kill` and a restart asked for in the app are not evidence that an open turn
 * crashes the process, and without the clean-shutdown record each was billed as exactly
 * that: two quick restarts spent a healthy turn's whole resume budget and it was given up
 * on. Every deliberate way out of the server goes through here, so none of them can leave
 * the record out (INV-2842).
 */

interface OpenTurns {
  /** Marks every open turn as interrupted on purpose; returns how many. Synchronous appends only. */
  noteCleanShutdown(): number;
}

/** The home's record of this run (host/home-lock.ts): where a stop on purpose is written for the next run to read. */
interface Run { stopped(how: string): void }

/** Writes the record under every open turn, and on the home. Safe in a signal handler and this close to exit. */
export function noteCleanExit(orchestrator: OpenTurns, log: (line: string) => void, run?: Run, how = "stopped"): void {
  try {
    const marked = orchestrator.noteCleanShutdown();
    if (marked > 0) log(`shutting down with ${marked} turn(s) open; marked for a free resume`);
  } finally {
    run?.stopped(how);
  }
}

/**
 * Ends the process with `code`, after the record. The record is written at the moment of
 * exit rather than when the exit was asked for, so a turn that began in between is covered;
 * and the exit happens whether or not the record could be written.
 */
export function exitOnPurpose(orchestrator: OpenTurns, log: (line: string) => void, code: number, exit: (code: number) => void = process.exit, run?: Run): void {
  try {
    noteCleanExit(orchestrator, log, run, "restart asked for in the app");
  } finally {
    exit(code);
  }
}

/** The signals that end the host on purpose: an operator's Ctrl-C, a `kill` (the desktop app's quit and its update), a terminal closed. */
export const STOP_SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"] as const;

/** What a process is asked through; `process` in the server, a stand-in in a test. */
type Emitter = Pick<NodeJS.Process, "once" | "on" | "off">;

/**
 * Every way the process ends or nearly ends, in one place (INV-2852).
 *
 *   - A stop signal writes the clean-stop record. Each signal is listened for once, so an embedded
 *     second server does not stamp the same turns twice.
 *   - A promise nobody was waiting for that rejects is written to the log and the host keeps running.
 *     Without a listener it ended the process: one failed background call — a wake, a sweep, a
 *     notice — took every running turn down with it, and nothing said which call it was. What such a
 *     call was doing is owed in a ledger and found again by the sweep that owns it.
 *   - An exception nobody caught is written to the log and still ends the process: the code it left
 *     was half way through something, and the next start recovers from the ledgers. No clean-stop
 *     record is written for it, because it was not a stop on purpose.
 *
 * Returns what takes the listeners off again.
 */
export function watchExits(orchestrator: OpenTurns, log: (line: string) => void, run?: Run, proc: Emitter = process): () => void {
  const stops = STOP_SIGNALS.map(signal => [signal, () => noteCleanExit(orchestrator, log, run, signal)] as const);
  for (const [signal, mark] of stops) proc.once(signal, mark);
  const words = (reason: unknown) => (reason instanceof Error ? (reason.stack ?? reason.message) : String(reason));
  const rejected = (reason: unknown) => log(`host: a background call failed and nothing was waiting for it; the host goes on. ${words(reason)}`);
  const threw = (error: unknown) => log(`host: stopping on an error nothing caught; the next start recovers. ${words(error)}`);
  proc.on("unhandledRejection", rejected);
  proc.on("uncaughtExceptionMonitor", threw);
  return () => {
    for (const [signal, mark] of stops) proc.off(signal, mark);
    proc.off("unhandledRejection", rejected);
    proc.off("uncaughtExceptionMonitor", threw);
  };
}

/** Resolves when the process is asked to stop. The record is `watchExits`'s; this is what the command waits on. */
export function untilStopped(proc: Pick<NodeJS.Process, "on"> = process): Promise<void> {
  return new Promise<void>(resolve => {
    for (const signal of STOP_SIGNALS) proc.on(signal, () => resolve());
  });
}
