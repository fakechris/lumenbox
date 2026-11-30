/**
 * A routine that needed a command on this computer (INV-2394, decision 4; prototype I1).
 *
 * A scheduled routine does not run commands on this computer: nobody is there to see the card.
 * `local_run` refuses it (local-access.ts, `routine`) and notes here which command the turn wanted,
 * so the routine's run record says so in plain words — not "done" because the agent wrapped up
 * politely — and the person can run it now in the conversation (I2). Held in memory until the run's
 * record is written, a few at most.
 */

const wanted = new Map<string, string>();
const KEEP = 200;

/** The command a routine's turn was refused. */
export function noteRoutineRefusal(turnId: string, command: string): void {
  if (wanted.size >= KEEP) wanted.delete(wanted.keys().next().value!);
  if (!wanted.has(turnId)) wanted.set(turnId, command);
}

/** The first command any of these turns was refused, taken off the list. */
export function takeRoutineRefusal(turnIds: Iterable<string>): string | undefined {
  for (const id of turnIds) {
    const command = wanted.get(id);
    if (command === undefined) continue;
    for (const other of turnIds) wanted.delete(other);
    return command;
  }
  return undefined;
}

/** The run record's line: what it needed, why it could not, what the person can do. */
export function routineRefusalReason(command: string): string {
  return `needs a command on this computer: \`${command.slice(0, 200)}\`. Routines do not run commands on this computer: nobody is there to confirm them. Run it now in the conversation, or have the routine do it in the sandbox.`;
}
