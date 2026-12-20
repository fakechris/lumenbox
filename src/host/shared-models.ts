import { loadConfig } from "../config.ts";
import { validModelId } from "./model-directory.ts";
import { effectiveProviderFor, providerNames, resolveProviderPreset, type ProviderProfile } from "./provider.ts";

// Keep legacy preset names distinct. The stored reference never carries a URL, key or wire options.
export function sharedChoice(id: unknown) {
  if (typeof id !== "string" || !id.startsWith("shared:")) return;
  try {
    const [provider, model] = JSON.parse(id.slice(7));
    if (typeof provider !== "string" || !validModelId(model) || id !== "shared:" + JSON.stringify([provider, model])) return;
    if (!providerNames().includes(provider) && !provider.startsWith("custom:")) return;
    if (provider === "custom" || provider === "compatible" || provider === "custom:") return;
    return { id, provider, model };
  } catch { return; }
}

export function sharedChoices(ids = loadConfig().sharedModels ?? []) {
  return ids.flatMap(id => {
    const row = sharedChoice(id);
    return row ? [row] : [];
  });
}

export function sharedRuntime(id: string, active: ProviderProfile = resolveProviderPreset("custom")!) {
  const choice = sharedChoices().find(row => row.id === id);
  if (!choice) throw new Error("This model is no longer shared. Choose another model.");
  return effectiveProviderFor(choice, active);
}
