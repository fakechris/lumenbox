import { effectiveProviderFor, providerNames, resolveProviderPreset, type ProviderProfile } from "./provider.ts";
import { PRESET_MODELS } from "./preset-models.ts";

// A queued message keeps a model name and its directory, never a URL, a client or credentials.
export function chatModels(profile: ProviderProfile) {
  const source = profile.catalogPreset ?? providerNames().find(name => {
    const preset = resolveProviderPreset(name);
    return preset?.catalogPreset && preset.label === profile.label && preset.keyEnv === profile.keyEnv;
  });
  return source ? (PRESET_MODELS[source] ?? []).map(model => ({ model, id: JSON.stringify([source, model]) })) : [];
}

export function selectedRuntime(profile: ProviderProfile, selection?: string) {
  if (selection === undefined) return profile;
  const choice = chatModels(profile).find(row => row.id === selection);
  if (!choice) throw new Error("The selected conversation model is no longer available.");
  return effectiveProviderFor({ model: choice.model }, profile);
}
