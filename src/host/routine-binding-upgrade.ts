/**
 * The first runner records, for routines that existed before routines had them (INV-3421).
 *
 * Done once per sandbox, when its routines have been read. A routine whose file names an agent
 * gets the agent that was actually running it: the one its file names, when that agent is the
 * sandbox's default, was the writer the host had on record, or is the agent of its last run; or,
 * when the name no longer resolves, the agent of its last run. A routine that was being refused
 * gets no record and stays refused, with the same way out. A file naming nobody needs none.
 */
import type { AgentRegistry } from "../agents/registry.ts";
import { join } from "node:path";
import { agentboxHome } from "../config.ts";
import { agentSaved, ROUTINE_RUNNERS_FILE, RoutineRunners } from "./routine-binding.ts";
import { scheduleLogPath } from "./schedule.ts";
import { resolveRoutineAgent, routineDefault } from "./routine-default.ts";
import { readRunLedger } from "./routine-runs.ts";
import { legacyWriters } from "./skill-provenance.ts";
import { parseSkillFile, type SkillsLoad } from "./skills.ts";
import { heartbeatAgentOf } from "./standing.ts";

export interface UpgradeWorld {
  /** Every routine in the sandbox, as its file reads today. */
  routines: readonly { slug: string; runAs?: string }[];
  defaultAgent: string | undefined;
  resolveAgent: (nameOrId: string) => string | undefined;
  /** The agent of this routine's last recorded run in this sandbox. */
  lastRan: (slug: string) => string | undefined;
  /** The writer the host had on record for it. */
  wrote: (slug: string) => string | undefined;
  inBox: (agentId: string) => boolean;
}

export function upgradeRunners(runners: RoutineRunners, box: string, world: UpgradeWorld): void {
  if (runners.upgraded(box)) return;
  for (const routine of world.routines) {
    if (routine.runAs === undefined || runners.get(box, routine.slug) !== undefined) continue;
    const named = world.resolveAgent(routine.runAs) ?? (world.inBox(routine.runAs) ? routine.runAs : undefined);
    const ran = world.lastRan(routine.slug);
    const runner = named !== undefined
      ? (named === world.defaultAgent || world.wrote(routine.slug) === named || ran === named ? named : undefined)
      : (ran !== undefined && world.inBox(ran) ? ran : undefined);
    if (runner !== undefined) runners.set(box, routine.slug, runner, { kind: "host", id: "upgrade" }, "upgrade");
  }
  runners.markUpgraded(box);
}

/** The host's side of the runner records: what the scheduler reads, and what an agent's save writes. */
type RunnerHost = { registry: AgentRegistry; skillsFor: (box: string) => { current(): SkillsLoad } };
type RunnerOptions = { routineRunners?: RoutineRunners | null; skillProvenance?: unknown };
const made = new WeakMap<RunnerHost, ReturnType<typeof makeRunnerRecords>>();

/** One per host, made on first use: by then the host's registry and options are in place. */
export function runnerRecords(host: RunnerHost, options: RunnerOptions): ReturnType<typeof makeRunnerRecords> {
  let records = made.get(host);
  if (records === undefined) { records = makeRunnerRecords(host, options); made.set(host, records); }
  return records;
}

function makeRunnerRecords(host: RunnerHost, options: RunnerOptions) {
  const kept = options.skillProvenance !== null, runLedgerPath = scheduleLogPath();
  const provenancePath = kept ? join(agentboxHome(), "skill-provenance.jsonl") : null;
  const records = options.routineRunners ?? new RoutineRunners(options.routineRunners === null ? null : join(agentboxHome(), ROUTINE_RUNNERS_FILE));
  const { registry } = host;
  const boxOf = (id: string) => registry.has(id) ? registry.boxOf(id).id : undefined;
  let wroteMemo: ReturnType<typeof legacyWriters> | undefined;
  /** The writer ledger as it was read before runner records existed. */
  const wrote = (slug: string, box: string) => { wroteMemo ??= legacyWriters(provenancePath, boxOf); return wroteMemo(slug, box); };
  /** The records, with this sandbox's older routines given theirs first, once its routines have been read. */
  const runnersIn = (box: string): RoutineRunners => {
    const runners = records, loaded = host.skillsFor(box).current();
    if (runners.upgraded(box) || !loaded.read) return runners;
    const last = new Map<string, string>();
    for (const row of readRunLedger(runLedgerPath)) if (row.event === "started" && row.agent && (row.box ?? registry.box.id) === box) last.set(row.slug, row.agent);
    upgradeRunners(runners, box, {
      routines: loaded.skills.filter(skill => skill.schedule !== undefined || skill.webhook === true || skill.listener !== undefined),
      defaultAgent: routineDefault(registry, box), resolveAgent: name => resolveRoutineAgent(registry, name, box),
      lastRan: slug => last.get(slug), wrote: slug => wrote(slug, box), inBox: id => boxOf(id) === box,
    });
    return runners;
  };
  return {
    runners: records, wrote, runnersIn,
    deps: {
      boundRunner: (slug: string, box: string = registry.box.id) => runnersIn(box).get(box, slug)?.runner,
      heartbeatOf: (slug: string, box: string = registry.box.id) => { const id = heartbeatAgentOf(slug); return id !== undefined && boxOf(id) === box ? id : undefined; },
      canRun: (id: string, box: string = registry.box.id) => boxOf(id) === box && registry.tryGet(id)?.profile.hidden !== true,
    },
    saved(saved: { slug: string; agentId: string; agentName: string; content: string; born: boolean }): void {
      const box = boxOf(saved.agentId), meta = parseSkillFile(saved.content).meta;
      if (box === undefined || (meta.schedule === undefined && meta.trigger === undefined)) return;
      agentSaved(runnersIn(box), { box, slug: saved.slug, agentId: saved.agentId, agentName: saved.agentName, asks: meta.agent, born: saved.born });
    },
  };
}

export type RunnerRecords = ReturnType<typeof runnerRecords>;

/** The scheduler's three questions, asked of records that are made on first use. */
export function runnerDeps(get: () => RunnerRecords): RunnerRecords["deps"] {
  return {
    boundRunner: (slug, box) => get().deps.boundRunner(slug, box),
    heartbeatOf: (slug, box) => get().deps.heartbeatOf(slug, box),
    canRun: (id, box) => get().deps.canRun(id, box),
  };
}
