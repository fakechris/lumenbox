import { earliestAgent, isAgentId } from "../identity-target.ts";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { AgentRegistry } from "../agents/registry.ts";

/** Only the host owns the binding. A skill, a new display name or a prior run by a writer cannot grant authority. */
export function routineDefaultPath(root: string, box: string): string {
  return join(root, ".routine-default-" + createHash("sha256").update(box).digest("hex") + ".json");
}

function binding(registry: AgentRegistry, box: string) {
  const path = routineDefaultPath(registry.root, box);
  try {
    const value = JSON.parse(readFileSync(path, "utf8"));
    if (value?.box === box && typeof value.agent === "string" && typeof value.name === "string") return value as { agent: string; name: string };
    throw Error("Invalid routine default");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  // Bootstrap once from immutable residency metadata, never the display order.
  const first = earliestAgent(registry.agentsIn(box).filter(agent => !agent.profile.hidden));
  if (!first) return;
  const value = { box, agent: first.id, name: first.profile.name };
  mkdirSync(registry.root, { recursive: true, mode: 0o700 });
  writeFileSync(path, JSON.stringify(value), { flag: "wx", mode: 0o600, flush: true });
  return value;
}

export function routineDefault(registry: AgentRegistry, box = registry.box.id): string | undefined {
  try {
    const saved = binding(registry, box);
    if (saved && registry.tryGet(saved.agent) && registry.boxOf(saved.agent).id === box) return saved.agent;
  } catch (error) {
    console.error("[schedule] cannot confirm default for box", box, (error as NodeJS.ErrnoException).code ?? "invalid binding");
  }
  return undefined;
}

export function resolveRoutineAgent(registry: AgentRegistry, name: string, box = registry.box.id): string | undefined {
  const agents = registry.agentsIn(box);
  if (agents.some(a => a.id === name)) return name;
  if (isAgentId(name.trim())) return undefined;
  const needle = name.trim().toLowerCase();
  const matches = agents.filter(a => a.profile.name.toLowerCase() === needle);
  // Keep the original default's name attached to the original ID, even after a rename.
  try {
    const saved = binding(registry, box);
    if (!matches.length && saved?.name.toLowerCase() === needle) return agents.find(a => a.id === saved.agent)?.id;
  } catch { return undefined; }
  return matches.length === 1 ? matches[0]?.id : undefined;
}
