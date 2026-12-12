import type { Orchestrator } from "../host/orchestrator.ts";
import { apiError } from "./api-error.ts";

export function stopTurnRoute({ registry, bus }: Pick<Orchestrator, "registry" | "bus">, agent: string, body: Record<string, unknown>) {
  if (!registry.has(agent)) return { status: 404, body: apiError("agent-unknown", { agent }) };
  const { conversation, turnId, executionId } = body;
  const stopped = typeof conversation === "string" && typeof turnId === "string" && typeof executionId === "string" &&
    bus.flight.stopTurn(agent, conversation, turnId, executionId);
  return stopped ? { status: 202, body: { stopped: agent } } : { status: 409, body: apiError("turn-stop-stale") };
}
