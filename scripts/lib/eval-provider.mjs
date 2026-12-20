import { snapshot } from "../../src/host/model-limits.ts";
import { effectiveProviderFor, resolveProviderPreset } from "../../src/host/provider.ts";

/** Pin an evaluation model without changing the user's provider or accepting a custom endpoint. */
export function evalProvider(spec) {
  const [preset, model, extra] = spec.split(":");
  const base = resolveProviderPreset(preset);
  if (!base?.catalogPreset || extra !== undefined) throw new Error("Expected a built-in preset or preset:model.");
  if (model !== undefined && !snapshot.some(([name, , id]) => name === preset && id === model)) {
    throw new Error("The requested model is not in this preset's local catalog.");
  }
  const profile = model ? effectiveProviderFor({ model }, base) : base;
  const baseUrl = base.baseUrl ?? (preset === "anthropic" ? "https://api.anthropic.com" : undefined);
  if (!baseUrl) throw new Error("A fixed provider URL is required.");
  return { profile, baseUrl, route: [preset, baseUrl, profile.model].join("/") };
}
