import type { AgentboxConfig } from "../config.ts";
import type { AgentRegistry } from "../agents/registry.ts";
import type { Vault } from "./vault.ts";
import { involuteStateReader } from "./org-knowledge-staleness.ts";

/** Installation evidence has no requesting agent. Never borrow a different agent's credential on failure. */
export function organisationReader(config: Pick<AgentboxConfig, "involute" | "involuteEvidenceAgentId">,
  registry: Pick<AgentRegistry, "tryGet">, vault: Pick<Vault, "resolve">, enabled: (id: string) => boolean,
  call: (url: string, token: string, tool: string, args: Record<string, unknown>) => Promise<unknown>,
  log: (text: string) => void) {
  const { involute, involuteEvidenceAgentId: chosen } = config;
  if (!involute?.agents.length) return;
  const matching = involute.agents.filter(entry => chosen === undefined || entry.agentId === chosen);
  const [reader] = matching;
  if (matching.length !== 1 || !reader) {
    log("Involute evidence checks paused. Set involuteEvidenceAgentId to one configured agent ID.");
    return;
  }
  return involuteStateReader(async (tool, args) => {
    const agent = registry.tryGet(reader.agentId);
    if (!agent || !enabled(agent.id)) throw Error("Involute evidence reader unavailable");
    const token = vault.resolve(reader.secretId, { agentId: agent.id, agentName: agent.profile.name, scopeGrants: true });
    if (token === undefined) throw Error("Involute evidence credential unavailable");
    return call(involute.url, token, tool, args);
  });
}
