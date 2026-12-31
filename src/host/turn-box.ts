import type { AgentRegistry } from "../agents/registry.ts";
import type { BoxClient } from "../box/client.ts";

/** A missing connection to a configured Box leaves its image unknown. Host execution has no image. */
export function turnImage(box: Pick<BoxClient, "imageBuild"> | undefined, kind?: "docker" | "attached" | "host"): string {
  if (kind === "host" || (!box && !kind)) return "none";
  return box?.imageBuild ?? "unknown";
}

/** The name of the box an agent lives in, for the spend ledger; undefined when the roster cannot say. */
export function boxNameOf(registry: AgentRegistry, agentId: string): string | undefined {
  try {
    return registry.boxOf(agentId).name;
  } catch {
    return undefined;
  }
}
