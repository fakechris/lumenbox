import { randomUUID } from "node:crypto";
import type { AgentRegistry } from "../agents/registry.ts";
import { agentboxHome } from "../config.ts";
import { administrationLedger, recorded, type AdminAct, type WriteAdminAct } from "./admin-ledger.ts";

/** A request is durable before the write. Only a successful mutation receives a completion. */
export function beginAgentChange(write: WriteAdminAct, event: AdminAct) {
  const requestId = randomUUID();
  write({ ...event, requestId, phase: "requested" });
  return () => {
    if (!recorded(write, { ...event, requestId, phase: "completed" })) console.error("Agent audit completion unavailable", requestId);
  };
}

export function createByAgent(registry: AgentRegistry, by: string, input: Parameters<AgentRegistry["create"]>[0]) {
  let complete: (() => void) | undefined;
  const result = registry.create({ ...input, beside: by }, (agentId, box) => {
    complete = beginAgentChange(administrationLedger(agentboxHome()), { by, door: "agent", agentId, box, act: "agent.create" });
  });
  complete?.();
  return result;
}

export function updateByAgent(registry: AgentRegistry, by: string, agentId: string, changes: Parameters<AgentRegistry["update"]>[1]) {
  const complete = beginAgentChange(administrationLedger(agentboxHome()), {
    by, door: "agent", agentId, box: registry.boxOf(agentId).id, act: "agent.update",
    operation: Object.entries(changes).filter(([, v]) => v !== undefined).map(([k]) => k).join(","),
  });
  const result = registry.update(agentId, changes);
  complete();
  return result;
}
