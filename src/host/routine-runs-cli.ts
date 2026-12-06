/**
 * `agentbox routines runs <slug>` (INV-1665): the list the routines page expands, read from the
 * same ledger the scheduler writes. Read straight from the file rather than asked of a running
 * server, so it answers while the orchestrator is down — which is when somebody asks why a
 * routine did not run. The next five times need the routine's schedule, which lives in the box;
 * the page shows them.
 *
 * A routine is its slug in a box (INV-2756, INV-2784): the bare slug is the installation's own box's, as everywhere;
 * `--box <id>`, or the key `slug@box` the API's routine id uses, is another box's routine of the slug. Lines are keyed
 * the way the scheduler keys them, so two boxes' runs and pauses are never mixed, and the own box's list says which other
 * boxes have a routine of the slug.
 */

import { AgentRegistry } from "../agents/registry.ts";
import { routineKey, routineKeyIn } from "./routine-ledger.ts";
import { formatRuns, readRunLedger, RoutineHolds, runsOf } from "./routine-runs.ts";
import { scheduleLogPath } from "./schedule.ts";

/** `--box` by id or name, and the installation's own box, whose routines are their bare slug: read only when a box is named. */
const boxesHere = (): BoxesHere => {
  const registry = new AgentRegistry();
  return { home: registry.box.id, idOf: name => registry.boxByName(name)?.id };
};
export type BoxesHere = { home: string; idOf: (name: string) => string | undefined };

export function cmdRoutines(args: readonly string[], out: (line: string) => void, err: (line: string) => void, path = scheduleLogPath(), boxes: () => BoxesHere = boxesHere): number {
  const [sub, slug, ...rest] = args;
  const boxAt = rest.indexOf("--box"), box = boxAt >= 0 ? rest[boxAt + 1] : undefined;
  if (sub !== "runs" || slug === undefined || slug === "" || (boxAt >= 0 && (box === undefined || box === "" || box.startsWith("--")))) {
    err("Usage: agentbox routines runs <slug> [--box <id>] [--limit N]");
    return 1;
  }
  const limitAt = rest.indexOf("--limit");
  const limit = limitAt >= 0 ? Math.max(1, Number(rest[limitAt + 1]) || 20) : 20;
  const records = readRunLedger(path).map(record => ({ ...record, slug: routineKey(record.slug, record.box) }));
  const here = box !== undefined ? boxes() : undefined;
  const key = here !== undefined ? routineKeyIn(slug, here.idOf(box!) ?? box, here.home) : slug;
  const holds = new RoutineHolds();
  for (const record of records) holds.replay(record);
  for (const line of formatRuns(key, runsOf(records, key, { limit }), holds.holdOf(key))) out(line);
  if (box === undefined && !slug.includes("@")) {
    const others = new Set(readRunLedger(path).flatMap(record => (record.slug === slug && record.box !== undefined ? [record.box] : [])));
    for (const other of others) out(`  another box has a routine "${slug}": agentbox routines runs ${slug} --box ${other}`);
  }
  return 0;
}
