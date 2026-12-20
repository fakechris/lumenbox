import { effectiveProviderFor, providerNames, resolveProviderPreset, type ProviderProfile } from "./provider.ts";
import { sharedChoices, sharedRuntime } from "./shared-models.ts";
import { PRESET_MODELS } from "./preset-models.ts";

// A queued message keeps a model name and its directory, never a URL, a client or credentials.
export function chatModels(profile: ProviderProfile, admin = true) {
  const source = profile.catalogPreset ?? providerNames().find(name => {
    const preset = resolveProviderPreset(name);
    return preset?.catalogPreset && preset.label === profile.label && preset.keyEnv === profile.keyEnv;
  });
  const local = admin && source ? (PRESET_MODELS[source] ?? []).map(model => ({ model, id: JSON.stringify([source, model]) })) : [];
  return local.concat(sharedChoices().map(row => ({ id: row.id, model: row.provider + " · " + row.model })));
}

export function selectedRuntime(profile: ProviderProfile, selection?: string) {
  if (selection === undefined) return profile;
  if (selection.startsWith("shared:")) return sharedRuntime(selection, profile);
  const choice = chatModels(profile).find(row => row.id === selection);
  if (!choice) throw new Error("The selected conversation model is no longer available.");
  return effectiveProviderFor({ model: choice.model }, profile);
}
