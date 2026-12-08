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

/** Writes the record under every open turn. Safe in a signal handler and this close to exit. */
export function noteCleanExit(orchestrator: OpenTurns, log: (line: string) => void): void {
  const marked = orchestrator.noteCleanShutdown();
  if (marked > 0) log(`shutting down with ${marked} turn(s) open; marked for a free resume`);
}

/**
 * Ends the process with `code`, after the record. The record is written at the moment of
 * exit rather than when the exit was asked for, so a turn that began in between is covered;
 * and the exit happens whether or not the record could be written.
 */
export function exitOnPurpose(orchestrator: OpenTurns, log: (line: string) => void, code: number, exit: (code: number) => void = process.exit): void {
  try {
    noteCleanExit(orchestrator, log);
  } finally {
    exit(code);
  }
}
