import { runRoutine as execute, type RoutineRunHost, type RoutineRunInput } from "./routine-run.ts";
import type { Run } from "./routine-runs-live.ts";

// Scenarios use the real scheduler but assemble turns without an Orchestrator.
const live = new WeakMap<object, Map<string, Run>>();
export const scenarioRunOf = (bus: object, conversation: string) => live.get(bus)?.get(conversation);

export async function runRoutine(host: RoutineRunHost, input: RoutineRunInput) {
  const run = input.run;
  if (!run?.conversation) return execute(host, input);
  const runs = live.get(host.bus) ?? new Map<string, Run>();
  live.set(host.bus, runs);
  runs.set(run.conversation, run);
  try {
    return await execute(host, input);
  } finally {
    if (runs.get(run.conversation) === run) runs.delete(run.conversation);
  }
}
