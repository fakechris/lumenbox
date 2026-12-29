import type { AgentRecord, AgentRegistry } from "../agents/registry.ts";

/** The name of the box an agent lives in, for the spend ledger; undefined when the roster cannot say. */
export function boxNameOf(registry: AgentRegistry, agentId: string): string | undefined {
  try {
    return registry.boxOf(agentId).name;
  } catch {
    return undefined;
  }
}

export function teammatesOf(registry: AgentRegistry, agentId: string): AgentRecord[] {
  if (typeof (registry as { teammatesOf?: unknown }).teammatesOf !== "function") return registry.list();
  try {
    const self = registry.tryGet(agentId);
    return [...(self !== undefined ? [self] : []), ...registry.teammatesOf(agentId)];
  } catch {
    return registry.list();
  }
}
