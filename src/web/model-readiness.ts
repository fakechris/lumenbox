import { chatModels, selectedRuntime } from "../host/chat-model.ts";
import type { AgentRegistry } from "../agents/registry.ts";
import { effectiveProviderFor, type ProviderProfile } from "../host/provider.ts";
import { modelConfigured } from "../host/model-readiness.ts";

export async function modelReady(registry: AgentRegistry, provider: ProviderProfile, agentId: string, pick?: unknown): Promise<boolean | "model-choice-gone"> {
  const current = effectiveProviderFor(registry.get(agentId).profile, provider);
  if (pick !== undefined && !chatModels(current).some(row => row.id === pick)) return "model-choice-gone";
  return modelConfigured(selectedRuntime(current, pick as string | undefined));
}

export async function modelReadinessRoute(
  route: string,
  url: URL,
  registry: AgentRegistry,
  provider: ProviderProfile,
  refused: (agentId: string) => boolean,
  send: (body: { configured: boolean; model?: string; choices?: ReturnType<typeof chatModels> }) => void,
  choose: boolean,
): Promise<boolean> {
  if (route !== "GET /api/model-readiness") return false;
  const id = url.searchParams.get("agent") ?? "";
  if (!refused(id)) {
    const current = effectiveProviderFor(registry.get(id).profile, provider);
    send({ configured: await modelConfigured(current), model: current.model, choices: chatModels(current, choose) });
  }
  return true;
}
