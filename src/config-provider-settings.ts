/**
 * Sparse per-provider saved model settings with a shared global default fallback (INV-3358).
 *
 * Kept out of config.ts, which sits at its line limit, and kept free of runtime imports from
 * host/ or web/ so config.ts never participates in a circular module graph.
 */

import type { AgentboxConfig } from "./config.ts";

export type VisionSetting = "auto" | "on" | "off";

export interface ModelDefaultSettings {
  vision?: VisionSetting;
  summaryModel?: string;
  userAgent?: string;
}

export interface ProviderSavedSettings {
  model?: string;
  vision?: VisionSetting;
  summaryModel?: string;
  userAgent?: string;
}

export interface ResolvedModelDefaults {
  vision: VisionSetting;
  summaryModel: string | null;
  userAgent: string | null;
}

export interface ResolvedProviderSettings extends ResolvedModelDefaults {
  model: string | null;
}

export function isVisionSetting(value: unknown): value is VisionSetting {
  return value === "auto" || value === "on" || value === "off";
}

export function envVision(env: Record<string, string> | undefined): VisionSetting {
  return env?.AGENTBOX_VISION === "1" ? "on" : env?.AGENTBOX_VISION === "0" ? "off" : "auto";
}

export function visionToEnv(vision: VisionSetting): "1" | "0" | null {
  return vision === "on" ? "1" : vision === "off" ? "0" : null;
}

export function providerSettingsKey(provider: string | null | undefined, customSlot?: string | null): string | undefined {
  if (!provider || typeof provider !== "string") return undefined;
  const p = provider.trim().toLowerCase();
  if (!p) return undefined;
  if (p === "custom" || p === "compatible") return `custom:${customSlot?.trim() || "default"}`;
  return p;
}

export function savedModelDefaults(value: unknown): ModelDefaultSettings | undefined {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return undefined;
  const raw = value as Record<string, unknown>;
  const out: ModelDefaultSettings = {};
  if (raw.vision === "on" || raw.vision === "off") out.vision = raw.vision;
  if (typeof raw.summaryModel === "string" && raw.summaryModel.trim() !== "") out.summaryModel = raw.summaryModel.trim();
  if (typeof raw.userAgent === "string" && raw.userAgent.trim() !== "") out.userAgent = raw.userAgent.trim();
  return Object.keys(out).length > 0 ? out : undefined;
}

export function savedProviderSettings(value: unknown): Record<string, ProviderSavedSettings> | undefined {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return undefined;
  const out: Record<string, ProviderSavedSettings> = {};
  for (const [rawKey, rawEntry] of Object.entries(value as Record<string, unknown>)) {
    const key = rawKey.trim();
    if (!key || key.length > 80 || rawEntry === null || typeof rawEntry !== "object" || Array.isArray(rawEntry)) continue;
    const normKey = key.toLowerCase().startsWith("custom:") ? `custom:${key.slice(7).trim() || "default"}` : key.toLowerCase();
    const raw = rawEntry as Record<string, unknown>;
    const entry: ProviderSavedSettings = {};
    if (typeof raw.model === "string" && raw.model.trim() !== "") entry.model = raw.model.trim();
    if (isVisionSetting(raw.vision)) entry.vision = raw.vision;
    if (typeof raw.summaryModel === "string") entry.summaryModel = raw.summaryModel.trim();
    if (typeof raw.userAgent === "string") entry.userAgent = raw.userAgent.trim();
    if (Object.keys(entry).length > 0) out[normKey] = entry;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

export function effectiveModelDefaults(config: Pick<AgentboxConfig, "modelDefaults">): ResolvedModelDefaults {
  return {
    vision: config.modelDefaults?.vision ?? "auto",
    summaryModel: config.modelDefaults?.summaryModel ?? null,
    userAgent: config.modelDefaults?.userAgent ?? null,
  };
}

export function resolveProviderSettings(
  config: Pick<AgentboxConfig, "modelDefaults" | "providerSettings">,
  key: string | undefined
): ResolvedProviderSettings {
  const defaults = effectiveModelDefaults(config);
  const entry = key ? config.providerSettings?.[key] : undefined;
  return {
    model: entry?.model ?? null,
    vision: entry?.vision ?? defaults.vision,
    summaryModel: entry?.summaryModel !== undefined ? (entry.summaryModel || null) : defaults.summaryModel,
    userAgent: entry?.userAgent !== undefined ? (entry.userAgent || null) : defaults.userAgent,
  };
}

let appliedSettings: Pick<AgentboxConfig, "modelDefaults" | "providerSettings"> | undefined;

export function applyProviderSettings(config?: AgentboxConfig): void {
  if (!config || (!config.provider && !config.modelDefaults && !config.providerSettings)) {
    appliedSettings = undefined;
    return;
  }
  const providerSettings = snapshotLegacyProviderSettings(config);
  appliedSettings = {
    ...(config.modelDefaults ? { modelDefaults: config.modelDefaults } : {}),
    ...(Object.keys(providerSettings).length > 0 ? { providerSettings } : {}),
  };
}

export function hasAppliedProviderSettings(): boolean {
  return appliedSettings !== undefined;
}

export function appliedProviderSettings(provider: string | undefined, customSlot?: string): ResolvedProviderSettings | undefined {
  if (!appliedSettings || !provider) return undefined;
  return resolveProviderSettings(appliedSettings, providerSettingsKey(provider, customSlot));
}

export function resolveEffectiveVision(
  baseVision: boolean,
  provider: string | undefined,
  customSlot: string | undefined,
  envValue: string | undefined,
  envSource: "saved" | "environment" | null
): boolean {
  const saved = provider && appliedSettings && envSource !== "environment" ? appliedProviderSettings(provider, customSlot) : undefined;
  if (saved) return saved.vision === "on" ? true : saved.vision === "off" ? false : baseVision;
  return envValue === "1" ? true : envValue === "0" ? false : baseVision;
}

export function resolveEffectiveProfileEnv(
  field: "userAgent" | "summaryModel",
  provider: string | undefined,
  customSlot: string | undefined,
  envValue: string | undefined,
  envSource: "saved" | "environment" | null
): string | undefined {
  const key = provider ?? (customSlot ? "custom" : undefined);
  if (envSource === "environment" || !key || !appliedSettings) return envValue;
  return appliedProviderSettings(key, customSlot)?.[field] ?? undefined;
}

export function sparseProviderEntry(
  candidate: { model?: string | null; vision?: VisionSetting; summaryModel?: string | null; userAgent?: string | null },
  defaults: ResolvedModelDefaults,
  opts: { skipModel?: boolean; skipVision?: boolean } = {}
): ProviderSavedSettings | undefined {
  const out: ProviderSavedSettings = {};
  if (!opts.skipModel && typeof candidate.model === "string" && candidate.model.trim() !== "") out.model = candidate.model.trim();
  if (!opts.skipVision && candidate.vision !== undefined && candidate.vision !== defaults.vision) out.vision = candidate.vision;
  if (candidate.summaryModel !== undefined) {
    const val = (candidate.summaryModel ?? "").trim();
    if (val !== (defaults.summaryModel ?? "")) out.summaryModel = val;
  }
  if (candidate.userAgent !== undefined) {
    const val = (candidate.userAgent ?? "").trim();
    if (val !== (defaults.userAgent ?? "")) out.userAgent = val;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

/** Preserves an active pre-upgrade provider's top-level model/env overrides before switching away. */
export function snapshotLegacyProviderSettings(config: AgentboxConfig): Record<string, ProviderSavedSettings> {
  const map: Record<string, ProviderSavedSettings> = {};
  for (const [k, v] of Object.entries(config.providerSettings ?? {})) map[k] = { ...v };
  const prevKey = providerSettingsKey(config.provider, config.customModelSlot);
  if (!prevKey || Object.hasOwn(map, prevKey)) return map;
  const isCustom = prevKey.startsWith("custom:");
  const isNamedCustom = isCustom && prevKey !== "custom:default";
  const defaults = effectiveModelDefaults(config);
  const entry = sparseProviderEntry(
    {
      model: isCustom ? undefined : config.model,
      vision: isNamedCustom ? undefined : envVision(config.env),
      summaryModel: config.env?.AGENTBOX_SUMMARY_MODEL ?? "",
      userAgent: config.env?.AGENTBOX_USER_AGENT ?? "",
    },
    defaults,
    { skipModel: isCustom, skipVision: isNamedCustom }
  );
  if (entry) map[prevKey] = entry;
  return map;
}
