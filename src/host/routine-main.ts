import { MAIN_CONVERSATION, type AgentRegistry } from "../agents/registry.ts";
import type { InstallationMode } from "./installation.ts";
import { hostTokens } from "../config.ts";
import { outboundRedactor } from "./redact-outbound.ts";
import type { DeliveryOutcome } from "./routine-resolve.ts";
import type { HostSink } from "./turn-events.ts";

type MainRegistry = Pick<AgentRegistry, "tryGet" | "boxOf" | "appendTranscript">;

export function mainReportAgent(registry: MainRegistry, agentId: string, mode: InstallationMode, owner: string | undefined, personOf?: (id: string) => string | undefined) {
  const agent = registry.tryGet(agentId);
  if (!agent) return undefined;
  const { members, id } = registry.boxOf(agentId);
  if (agent.profile.boxId && agent.profile.boxId !== id) return undefined;
  if (mode === "single-machine") return agent;
  if (!owner || members === "everyone" || members.length !== 1 || members[0] !== owner) return undefined;
  const stored = agent.profile.ownerUserId;
  return !stored || (personOf ? personOf(stored) : stored) === owner ? agent : undefined;
}

/** Like a goal notice, only the final report belongs in main. A page event is
 * a refresh hint. The durable append is the delivery, not a person's read. */
export function deliverMainReport(registry: MainRegistry, agentId: string, text: string, options: {
  mode: InstallationMode;
  owner: string | undefined;
  personOf?: (id: string) => string | undefined;
  secrets: Parameters<typeof outboundRedactor>[0];
  notify: HostSink | undefined;
  log: (line: string) => void;
}): DeliveryOutcome {
  const agent = mainReportAgent(registry, agentId, options.mode, options.owner, options.personOf);
  if (!agent) return { delivered: false, notSent: true, why: "The agent’s owner must be the only member of this sandbox to receive reports in main." };
  const at = new Date().toISOString(), conversation = MAIN_CONVERSATION;
  const body = outboundRedactor([...(options.secrets ?? []), ...hostTokens()])(text);
  registry.appendTranscript(agentId, { role: "assistant", host: true, text: body, at }, conversation);
  try {
    options.notify?.({ type: "told", conversation, scope: "conversation", agentId, agentName: agent.profile.name, text: body, at });
  } catch {
    options.log("Main report saved. Live refresh unavailable.");
  }
  return { delivered: true };
}
