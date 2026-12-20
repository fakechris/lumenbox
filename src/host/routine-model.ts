import { loadConfig } from "../config.ts";
import { chatModels } from "./chat-model.ts";
import type { ProviderProfile } from "./provider.ts";

export const bindingKey = (key: string, agent: string) => JSON.stringify([key, agent]);

/** Resolve only for the scheduler's Run, never for an interactive message to its conversation. */
export function routineModel(key: string, agent: string, current: () => ProviderProfile) {
  const selected = loadConfig().routineModels?.[bindingKey(key, agent)];
  if (selected === undefined) return;
  if (!chatModels(current()).some(row => row.id === selected)) {
    throw new Error("The routine model is no longer available. Select a model or restore the agent default in Automations.");
  }
  return selected;
}
