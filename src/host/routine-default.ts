import { earliestAgent, isAgentId } from "../identity-target.ts";
import { createHash, randomUUID } from "node:crypto";
import { linkSync, renameSync, unlinkSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { readRunLedger } from "./routine-runs.ts";
import { routineKeyIn } from "./routine-ledger.ts";
import type { RoutineResultLedger } from "./routine-resolve.ts";
import type { SkillsLoad } from "./skills.ts";
import type { AgentRegistry } from "../agents/registry.ts";

/** Only the host owns the binding. A skill, a new display name or a prior run by a writer cannot grant authority. */
export function routineDefaultPath(root: string, box: string): string {
  return join(root, ".routine-default-" + createHash("sha256").update(box).digest("hex") + ".json");
}

interface Binding { box: string; agent: string; name: string; source?: string; at?: string }

export function readBinding(path: string, box: string): Binding | undefined {
  try {
    const value = JSON.parse(readFileSync(path, "utf8"));
    if (value?.box === box && typeof value.agent === "string" && value.agent && typeof value.name === "string") return value;
    throw Error("Invalid routine default");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    return undefined;
  }
}

// Publish complete bytes only. A first lookup cannot overwrite a concurrent administrator's choice.
export function publishBinding(path: string, value: Binding, replace: boolean): Binding {
  const temp = path + "." + randomUUID() + ".tmp";
  try {
    writeFileSync(temp, JSON.stringify(value), { flag: "wx", mode: 0o600, flush: true });
    if (replace) renameSync(temp, path);
    else {
      try { linkSync(temp, path); }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
        const winner = readBinding(path, value.box);
        if (!winner) throw error;
        return winner;
      }
    }
    return value;
  } finally {
    try { unlinkSync(temp); } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") console.warn("[schedule] staging file cleanup failed"); }
  }
}

export interface RunnerHistory {
  path: string;
  skills: SkillsLoad;
  results: Pick<RoutineResultLedger, "list">;
  writer: (slug: string) => string | undefined;
}

/** Historical rows did not say whether the runner was explicit. Exclude named routines,
 * agent-written runs and synthetic heartbeats. Compare stable IDs only in the original box. */
function priorRunner(history: RunnerHistory, box: string, home: string) {
  const { skills, results, writer } = history;
  const defaults = new Set(skills.skills.filter(s => !s.runAs && (s.schedule || s.webhook || s.listener)).map(s => s.slug));
  let latest: { agent: string; at: number } | undefined;
  let hasHistory = false;
  function consider(slug: string, agent: string, at: string) {
    hasHistory = true;
    if (!defaults.has(slug) || writer(slug) === agent || !Number.isFinite(Date.parse(at))) return;
    if (!latest || latest.at < Date.parse(at)) latest = { agent, at: Date.parse(at) };
  }
  const records = readRunLedger(history.path);
  const explicit = new Set(records.flatMap(row => row.runnerSelection === "explicit" && row.run ? [row.run] : []));
  for (const row of records) {
    if (row.runnerSelection === "explicit" || (row.run && explicit.has(row.run))) continue;
    if ((row.box ?? home) === box && row.agent && (row.event === "started" || row.event === "finished")) consider(row.slug, row.agent, row.at);
  }
  for (const row of results.list()) {
    if (row.source && explicit.has(row.source.runId)) continue;
    if ((row.source?.key ?? row.slug) === routineKeyIn(row.slug, box, home)) consider(row.slug, row.agentId, row.at);
  }
  if (hasHistory && !skills.read) throw Error("Routine catalogue not loaded");
  return latest?.agent;
}

export function routineDefault(registry: AgentRegistry, box = registry.box.id, history?: RunnerHistory): string | undefined {
  try {
    const path = routineDefaultPath(registry.root, box);
    let saved = readBinding(path, box);
    if (!saved) {
      const residents = registry.agentsIn(box).filter(agent => !agent.profile.hidden);
      if (!residents.length) return;
      const prior = history && priorRunner(history, box, registry.box.id);
      const first = prior ? residents.find(row => row.id === prior) : earliestAgent(residents);
      if (!first) throw Error("Previous default unavailable");
      mkdirSync(registry.root, { recursive: true, mode: 0o700 });
      saved = publishBinding(path, { box, agent: first.id, name: first.profile.name, at: new Date().toISOString(), source: prior ? "history" : "creation" }, false);
      console.info("[schedule] default bound", box, saved.agent, saved.source);
    }
    const agent = registry.tryGet(saved.agent);
    if (agent && !agent.profile.hidden && (agent.profile.boxId ?? registry.box.id) === box) return saved.agent;
  } catch (error) {
    console.error("[schedule] cannot confirm default for box", box, (error as NodeJS.ErrnoException).code ?? (error as Error).name);
  }
  return undefined;
}

export function resolveRoutineAgent(registry: AgentRegistry, name: string, box = registry.box.id): string | undefined {
  const agents = registry.agentsIn(box).filter(row => !row.profile.hidden);
  if (agents.some(a => a.id === name)) return name;
  if (isAgentId(name.trim())) return undefined;
  const needle = name.trim().toLowerCase();
  const matches = agents.filter(a => a.profile.name.toLowerCase() === needle);
  // Keep the original default's name attached to the original ID, even after a rename.
  try {
    const saved = readBinding(routineDefaultPath(registry.root, box), box);
    if (!matches.length && saved?.name.toLowerCase() === needle) return agents.find(a => a.id === saved.agent)?.id;
  } catch { /* A writer can still run its own explicitly named routine. */ }
  return matches.length === 1 ? matches[0]?.id : undefined;
}
