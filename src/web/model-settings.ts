import { sharedChoices, sharedChoice } from "../host/shared-models.ts";
import { fallbackNames, MAX_FALLBACKS } from "../host/provider-fallback.ts";
import { chinaModels, directory } from "./model-directory.ts";
import { knownContextWindow } from "../host/context-window.ts";
import { policyForModel } from "../host/compaction.ts";
import { budgetKeys, savedBudgets, validBudget } from "../host/model-budget.ts";
export { directory };

export async function refreshChinaModels(live: ProviderProfile, config: AgentboxConfig) {
  const ids = await chinaModels(modelProbeProfile("minimax", live, config));
  if (ids) return { official: true, refreshed: Date.now(), models: { minimax: ids } };
  return directory.refresh();
}
import { lockedConfigEnv, configCredentialSource, type AgentboxConfig } from "../config.ts";
import { completedRegionalMigrations } from "../config-migrations.ts";
import {
  appliedProviderSettings, effectiveModelDefaults, isVisionSetting, providerSettingsKey, resolveProviderSettings,
  snapshotLegacyProviderSettings, sparseProviderEntry, visionToEnv,
  type ModelDefaultSettings, type ProviderSavedSettings,
} from "../config-provider-settings.ts";
import { bindLegacyAgents, agentSlotName, slotOptions, customModelSlots, customSlotName, DEFAULT_CUSTOM_MODEL_SLOT, type CustomModelSlot, MIN_COMPACT_AT_TOKENS } from "../config-custom-models.ts";
import { deepseekModel } from "../host/deepseek.ts";
import { OpenAIWireError } from "../host/openai-wire.ts";
import { WireProbeError } from "../host/wire-probe.ts";
import { defaultUserAgent, providerForChoice, providerForCustomSlot, providerNames, resolveProviderPreset, userAgentProblem, type ProviderProfile } from "../host/provider.ts";
import { SEARCH_PROVIDERS } from "../host/web.ts";
import { apiError, type ApiError } from "./api-error.ts";

/**
 * The variables a model save writes for the settings that are not the provider, model or key: vision, the summary
 * model, and the User-Agent every model request sends (INV-2325). The provider resolver and provider.ts read them;
 * the page offers them as settings, stored in the file's env block under their own names only. A User-Agent that is
 * not one line of printable ASCII of at most 200 characters is refused, and nothing is written.
 */
export function parseWireSetting(value: unknown): { wire: "anthropic" | "openai" | null | undefined } | { refused: ApiError } {
  if (value === undefined) return { wire: undefined };
  if (value === null) return { wire: null };
  if (typeof value !== "string") return { refused: apiError("wire-unknown", { wire: String(value) }) };
  const normalized = value.trim().toLowerCase();
  if (normalized === "") return { wire: null };
  if (normalized === "anthropic" || normalized === "openai") return { wire: normalized };
  return { refused: apiError("wire-unknown", { wire: value }) };
}

export function sameProviderRuntime(live: ProviderProfile, next: ProviderProfile): boolean {
  return (
    live.label === next.label && live.model === next.model && live.baseUrl === next.baseUrl &&
    live.nonStrictTools === next.nonStrictTools && live.auth === next.auth && live.contextWindow === next.contextWindow && live.compactAtTokens === next.compactAtTokens && live.promptCaching === next.promptCaching &&
    live.adaptiveThinking === next.adaptiveThinking && live.thinkingOff === next.thinkingOff && live.effort === next.effort && live.keyEnv === next.keyEnv && live.vision === next.vision && live.maxTokens === next.maxTokens &&
    (live.wire ?? "anthropic") === (next.wire ?? "anthropic")
  );
}

export function modelSettingsEnv(body: { vision?: unknown; summaryModel?: unknown; userAgent?: unknown }): { env: Record<string, string | null> } | { refused: ApiError } {
  const text = (value: unknown) => (typeof value === "string" && value.trim() !== "" ? value.trim() : null);
  const env: Record<string, string | null> = {};
  if (body.vision === "on" || body.vision === "off" || body.vision === "auto") env.AGENTBOX_VISION = body.vision === "on" ? "1" : body.vision === "off" ? "0" : null;
  if (body.summaryModel !== undefined) env.AGENTBOX_SUMMARY_MODEL = text(body.summaryModel);
  if (body.userAgent !== undefined) {
    const userAgent = text(body.userAgent), problem = userAgent === null ? undefined : userAgentProblem(userAgent);
    if (problem !== undefined) return { refused: apiError(`user-agent-${problem}`) };
    env.AGENTBOX_USER_AGENT = userAgent;
  }
  return { env };
}

export function searchSettingsEnv(body: Record<string, unknown>): { env: Record<string, string | null> } | { refused: ApiError } {
  const { searchProvider, searchKey } = body;
  if (searchProvider === undefined && searchKey === undefined) return { env: {} };
  const chosen = typeof searchProvider === "string" ? searchProvider : "";
  const key = searchKey === null ? null : typeof searchKey === "string" && searchKey.trim() !== "" ? searchKey.trim() : undefined;
  // A blank key keeps the named provider's credential. No provider clears the stored keys.
  if (chosen === "") return key !== undefined ? { refused: apiError("search-needs-provider") }
    : { env: Object.fromEntries(SEARCH_PROVIDERS.map(provider => [provider.keyEnv, null])) };
  const provider = SEARCH_PROVIDERS.find(candidate => candidate.name === chosen);
  if (!provider) return { refused: apiError("search-provider-unknown", { provider: chosen, known: SEARCH_PROVIDERS.map(p => p.name).join(", ") }) };
  return { env: key === undefined ? {} : { [provider.keyEnv]: key } };
}

/** What Settings shows of the User-Agent: the saved one, if any, and LumenBox's own for the placeholder. */
export function userAgentSettings(env: Record<string, string> | undefined): { userAgent: string | null; userAgentDefault: string } {
  return { userAgent: env?.AGENTBOX_USER_AGENT ?? null, userAgentDefault: defaultUserAgent() };
}

export function modelPresets(active: ProviderProfile) {
  return providerNames().map(name => {
    const choice = name === "custom" && active.customModelSlot ? active : providerForChoice(name, active), { label, model, keyEnv } = choice;
    const keySource = configCredentialSource(keyEnv) ??
      (keyEnv === "ANTHROPIC_API_KEY" ? configCredentialSource("ANTHROPIC_AUTH_TOKEN") : null);
    return { name, label, model, keyEnv, keySource, keyPresent: keySource !== null, defaultModel: resolveProviderPreset(name)?.model, models: directory.suggestions(name), ...(name === "custom" ? customWire(choice) : {}) };
  });
}

/**
 * The custom provider's wire protocol in effect and what decided it (INV-2963): the saved setting, the
 * AGENTBOX_WIRE variable of the shell that started LumenBox (which wins over a saved one), or the
 * default, the Anthropic Messages API, when neither names a protocol.
 */
export function customWire(profile: ProviderProfile): { wire: "anthropic" | "openai"; wireSource: "saved" | "environment" | "default" } {
  const source = profile.customModelSlot ? "saved" : profile.wire === undefined ? null : configCredentialSource("AGENTBOX_WIRE");
  return { wire: profile.wire ?? "anthropic", wireSource: source ?? "default" };
}

function configuredCustomSlots(config: AgentboxConfig) {
  return customModelSlots(config, resolveProviderPreset("custom")?.baseUrl);
}

export function savedModelSettings(config: AgentboxConfig, effectiveProvider: string | null, launchProvider: string | undefined) {
  const { provider, customModelSlot } = config;
  const slot = (provider === "custom" || provider === "compatible") && customModelSlot !== DEFAULT_CUSTOM_MODEL_SLOT
    ? config.customModelSlots?.find(value => value.name === customModelSlot) : undefined;
  const { model, baseUrl, wire } = slot ?? config;
  const modelOverridesProvider = provider ?? (launchProvider?.toLowerCase() || (config.baseUrl || config.env?.AGENTBOX_BASE_URL ? "custom" : effectiveProvider));
  return { provider: provider ?? null, modelOverridesProvider, model: model ?? null, baseUrl: baseUrl ?? null, wire: wire ?? null, customModelSlot: customModelSlot ?? null };
}

/** What a connection test calls: the choice with what is typed on the page over it, sent as saving it would send it. */
export function modelProbeProfile(name: string, live: ProviderProfile, config: AgentboxConfig, typed: { model?: unknown; baseUrl?: unknown } = {}): ProviderProfile {
  const text = (value: unknown) => (typeof value === "string" && value.trim() !== "" ? value.trim() : undefined);
  const choice = providerForChoice(name, live), profile = { ...choice };
  // An inactive preset owns only its saved proxy, not the running provider's environment overrides.
  const saved = choice !== live && name !== "custom" && name === config.provider?.toLowerCase() ? config.baseUrl ?? config.env?.AGENTBOX_BASE_URL : undefined;
  const baseUrl = text(typed.baseUrl) ?? saved;
  if (baseUrl) profile.baseUrl = baseUrl;
  // A name follows the address it goes to, so the remembered one is read again once that is known.
  const model = text(typed.model) ?? (profile.baseUrl !== choice.baseUrl ? appliedProviderSettings(name)?.model : undefined);
  if (model) profile.model = deepseekModel(profile, model);
  return profile;
}

export function fallbackPresets(active: ProviderProfile, config: AgentboxConfig) {
  const presets = modelPresets(active).filter(p => p.name !== "custom").map(({ name, label, model, keyPresent, keySource }) =>
    ({ name, label, model, hasKey: keyPresent, keySource }));
  const slots = visibleCustomSlots(config);
  const alias = agentSlotName("custom", config);
  for (const slot of slots) {
    const row = { label: "Custom / " + slot.name, model: slot.model ?? "", hasKey: slot.keyPresent, keySource: slot.keySource };
    presets.push({ ...row, name: "custom:" + slot.name });
    for (const name of ["custom", "compatible"]) {
      if (slot.name === alias && config.fallbackProviders?.includes(name)) presets.push({ ...row, name });
    }
  }
  return presets;
}

export function visibleCustomSlots(config: AgentboxConfig) {
  return configuredCustomSlots(config).map(({ name, model, baseUrl, wire, key, ...options }) => {
    const legacy = name === DEFAULT_CUSTOM_MODEL_SLOT ? resolveProviderPreset("custom")! : undefined;
    const keySource = legacy ? configCredentialSource(legacy.keyEnv) : key ? "saved" : null;
    return {
      ...slotOptions(options), name, model, baseUrl, wire: wire ?? legacy?.wire,
      keySource, keyPresent: keySource !== null,
      wireSource: legacy && (!wire || customWire(legacy).wireSource === "environment") ? customWire(legacy).wireSource : wire ? "saved" : "default",
    };
  });
}

function customSlotEdit(body: Record<string, unknown>, config: AgentboxConfig): { refused: ApiError } | { slot: CustomModelSlot; slots: CustomModelSlot[] } {
  const slots = configuredCustomSlots(config);
  const requested = body.customModelSlot === undefined ? config.customModelSlot ?? DEFAULT_CUSTOM_MODEL_SLOT : customSlotName(body.customModelSlot);
  if (!requested) return { refused: apiError("custom-slot-name") } as const;
  const existing = slots.find(slot => slot.name.toLowerCase() === requested.toLowerCase());
  const creating = body.createCustomModelSlot === true;
  if (creating && existing) return { refused: apiError("custom-slot-exists") } as const;
  if (!creating && !existing) return { refused: apiError("custom-slot-unknown") } as const;
  const wire = parseWireSetting(body.wire);
  if ("refused" in wire) return wire;
  if (budgetKeys.some(k => k !== "compactAtTokens" && body[k] != null && !validBudget(k, body[k])))
    return { refused: apiError("model-limit-invalid") } as const;
  const compactAt = body.compactAtTokens;
  if (compactAt != null && !validBudget("compactAtTokens", compactAt))
    return { refused: apiError("custom-compact-at-small", { min: MIN_COMPACT_AT_TOKENS }) } as const;
  const field = (value: unknown, previous?: string) => value === undefined ? previous : typeof value === "string" ? value.trim() || undefined : undefined;
  const legacyRequest = body.customModelSlot === undefined && existing?.name !== DEFAULT_CUSTOM_MODEL_SLOT;
  const slot: CustomModelSlot = {
    ...((existing?.name ?? requested) !== DEFAULT_CUSTOM_MODEL_SLOT ? slotOptions({ ...existing, ...body,
      vision: body.vision === undefined ? existing?.vision : body.vision === "on" || body.vision === true }) :
      slotOptions(Object.fromEntries(budgetKeys.map(k => [k, k in body ? body[k] : existing?.[k]])))),
    name: existing?.name ?? requested,
    model: field(legacyRequest && body.model === null ? undefined : body.model, existing?.model),
    baseUrl: field(legacyRequest && body.baseUrl === null ? undefined : body.baseUrl, existing?.baseUrl),
    wire: wire.wire === undefined ? existing?.wire : wire.wire ?? undefined,
    key: field(body.key, existing?.key),
  };
  const sameRoute = existing && existing.baseUrl === slot.baseUrl && existing.model === slot.model && existing.wire === slot.wire;
  if (slot.wire === "openai" && (body.nonStrictTools ?? (sameRoute && existing.nonStrictTools)) === true) slot.nonStrictTools = true;
  else delete slot.nonStrictTools;
  // A temporary environment endpoint must never become a saved destination.
  if (slot.nonStrictTools && (!slot.baseUrl || !slot.model)) return { refused: apiError("custom-tool-route") } as const;
  if (slot.name !== DEFAULT_CUSTOM_MODEL_SLOT) {
    const url = slot.baseUrl ? URL.parse(slot.baseUrl) : null;
    if (!slot.model || !slot.key || !url || !["http:", "https:"].includes(url.protocol) || url.username || url.password)
      return { refused: apiError("custom-slot-required") } as const;
  }
  return { slot, slots: existing ? slots.map(value => value === existing ? slot : value) : [...slots, slot] } as const;
}

export function customSlotSave(body: Record<string, unknown>, config: AgentboxConfig, agents: readonly { profile: { provider?: string; fallbackProviders?: readonly string[] } }[] = []) {
  if (body.deleteCustomModelSlot !== undefined) {
    const slot = config.customModelSlots?.find(s => s.name === body.deleteCustomModelSlot);
    if (!slot || slot.name === DEFAULT_CUSTOM_MODEL_SLOT) return { refused: apiError("custom-slot-unknown") } as const;
    const uses = (name: string) => agentSlotName(name, config)?.toLowerCase() === slot.name.toLowerCase();
    const referenced = sharedChoices(config.sharedModels ?? []).some(row => uses(row.provider)) || config.fallbackProviders?.some(uses) || agents.some(({ profile }) =>
      uses(profile.provider ?? "") || profile.fallbackProviders?.some(uses));
    const selected = config.customModelSlot === slot.name;
    if (referenced || (selected && (config.provider === "custom" || config.provider === "compatible"))) return { refused: apiError("custom-slot-in-use") } as const;
    return { legacyKey: false, changes: { ...(selected ? { customModelSlot: null } : {}), customModelSlots: bindLegacyAgents(config.customModelSlots!.filter(s => s !== slot), config) } } as const;
  }
  const provider = typeof body.provider === "string" ? body.provider.toLowerCase() : body.provider === null ? null : config.provider;
  const custom = provider === "custom" || provider === "compatible" || (provider === undefined && config.baseUrl !== undefined);
  if (!custom || (body.customModelSlot === undefined && !config.customModelSlots)) {
    const slots = !custom && body.provider !== undefined ? configuredCustomSlots(config) : [];
    const changes: Pick<AgentboxConfig, "customModelSlot" | "customModelSlots" | "modelBudgets"> = {};
    if (slots.some(slot => slot.baseUrl || slot.wire || slot.model)) changes.customModelSlots = bindLegacyAgents(slots, config);
    if (!custom && provider && budgetKeys.some(k => k in body)) {
      if (budgetKeys.some(k => body[k] != null && !validBudget(k, body[k]))) return { refused: apiError("model-limit-invalid") } as const;
      const model = (typeof body.model === "string" && body.model.trim()) || resolveProviderPreset(provider)?.model;
      if (model) {
        const rows = config.modelBudgets ?? [];
        const same = (row: typeof rows[number]) => row.provider === provider && row.model === model;
        changes.modelBudgets = [...rows.filter(row => !same(row)), ...savedBudgets([{ ...rows.find(same), ...body, provider, model }])];
      }
    }
    return { legacyKey: true, changes } as const;
  }
  if (body.customModelSlot === undefined && !["provider", "model", "baseUrl", "wire", "key"].some(field => field in body))
    return { legacyKey: true, changes: {} } as const;
  const edit = customSlotEdit(body, config);
  if ("refused" in edit) return edit;
  const legacyKey = edit.slot.name === DEFAULT_CUSTOM_MODEL_SLOT;
  const { model, baseUrl, wire } = legacyKey ? edit.slot : { model: null, baseUrl: null, wire: null };
  // The legacy key stays under its original environment variable; named slots never read it.
  const slots = edit.slots.map(slot => slot.name === DEFAULT_CUSTOM_MODEL_SLOT ? { ...slot, key: undefined } : slot);
  return { legacyKey, changes: {
    customModelSlot: edit.slot.name, customModelSlots: bindLegacyAgents(slots, config), model: model ?? null, baseUrl: baseUrl ?? null, wire: wire ?? null,
  } } as const;
}

/** Installation variables belong to the original endpoint. A named slot stores the complete tuple. */
export function slotEnv(env: Record<string, string | null>, legacy: boolean, key: string | null | undefined, name: string | undefined, active: ProviderProfile) {
  if (!legacy) { delete env.AGENTBOX_VISION; return; }
  if (key === undefined || key === null) return;
  const profile = name === "custom" || name === "compatible" ? resolveProviderPreset("custom")! : name ? providerForChoice(name, active) : active;
  env[profile.keyEnv] = key;
}

export function customSlotTest(body: Record<string, unknown>, config: AgentboxConfig) {
  const edit = customSlotEdit(body, config);
  if ("refused" in edit) return edit;
  const { slot } = edit;
  if (slot.name !== DEFAULT_CUSTOM_MODEL_SLOT) return { profile: providerForCustomSlot(slot), key: slot.key };
  const profile = resolveProviderPreset("custom")!;
  return { profile: { ...profile, nonStrictTools: slot.nonStrictTools,
    model: slot.model ?? profile.model, baseUrl: slot.baseUrl ?? profile.baseUrl, wire: slot.wire ?? profile.wire }, key: slot.key };
}

export function modelTestError(provider: string, error: unknown, key?: string) {
  const other = provider.endsWith("-global") ? provider.slice(0, -7) : provider + "-global";
  if (typeof error === "object" && error !== null && "status" in error && error.status === 401) {
    const alternate = resolveProviderPreset(other);
    if (alternate && resolveProviderPreset(provider)) return apiError("model-test-region", { provider: alternate.label });
  }
  if (error instanceof OpenAIWireError && error.parameterError) {
    return apiError("model-test-parameter");
  }
  // The plain request worked and the tool call did not prove the protocol (INV-2963).
  if (error instanceof WireProbeError) return apiError(error.reason === "wire-mismatch" ? "model-test-wire-mismatch" : "model-test-no-tool-call");
  const message = error instanceof Error ? error.message : String(error);
  return { error: key ? message.replaceAll(key, "[redacted]") : message };
}


export function modelDetails(live: ProviderProfile, config: AgentboxConfig, effectiveProvider: string | null, configured: boolean, desktop: boolean, summaryModel?: string) {
  const policy = policyForModel(live);
  return {
    desktop, modelBudgets: config.modelBudgets ?? [],
    modelDefaults: effectiveModelDefaults(config),
    providerSettings: config.providerSettings ?? {},
    // What is in force right now, and which of the file's variables the shell overrides
    // (INV-1268): a saved model that the page cannot make effective says so.
    effective: {
      provider: effectiveProvider,
      customModelSlot: live.customModelSlot ?? (live.label === resolveProviderPreset("custom")!.label ? "default" : null),
      configured,
      label: live.label,
      model: live.model,
      wire: live.wire ?? "anthropic",
      vision: live.vision,
      summaryModel: summaryModel ?? null,
      contextWindow: knownContextWindow(live) ?? null, maxTokens: live.maxTokens,
      compactAtTokens: policy.triggerTokens, maxEntries: policy.maxEntries,
      locked: lockedConfigEnv(config),
    },
    settings: {
      vision: config.env?.AGENTBOX_VISION === "1" ? "on" : config.env?.AGENTBOX_VISION === "0" ? "off" : "auto",
      summaryModel: config.env?.AGENTBOX_SUMMARY_MODEL ?? null, ...userAgentSettings(config.env), // INV-2325
    },
  };
}

/** Absence is a partial update. An empty list restores inheritance. Refuse unusable input before any profile write. */
function agentFallbacks(body: Record<string, unknown>, live: ProviderProfile, previous?: string) {
  const raw = body.fallbackProviders;
  if (raw === undefined) return {};
  if (raw === null || (Array.isArray(raw) && !raw.length)) return { fallbackProviders: [] };
  if (!Array.isArray(raw) || raw.some(value => typeof value !== "string")) return { refused: apiError("fallback-names") };
  const names = raw.map(name => name.trim());
  const provider = typeof body.provider === "string" ? body.provider : previous;
  const invalid = () => ({ refused: apiError("agent-fallback-order") });
  if (names.length > MAX_FALLBACKS || names.some(name => !name)) return invalid();
  const slots = new Set(names.map(name => {
    const slot = agentSlotName(name);
    return (slot === undefined ? name : "custom:" + slot).toLowerCase();
  }));
  if (slots.size !== names.length) return invalid();
  try {
    const primary = provider ? providerForChoice(provider, live) : live;
    for (const name of names) {
      if (sharedChoice(name)) continue;
      if (!providerNames().includes(name) && !name.startsWith("custom:")) return invalid();
      providerForChoice(name, live);
    }
    if (fallbackNames(names, undefined, primary).length !== names.length) return invalid();
  } catch { return invalid(); }
  return { fallbackProviders: names };
}

/** Empty provider and model strings remove the override in the registry. Missing fields stay untouched. */
export function agentModelSettings(body: Record<string, unknown>, live: ProviderProfile, admin: boolean, previous?: {provider?:string; model?:string}) {
  if (!admin) {
    if (body.fallbackProviders !== undefined || (typeof body.provider === "string" && body.provider !== (previous?.provider ?? "")) ||
      (typeof body.model === "string" && body.model !== (previous?.model ?? ""))) return { status: 403, refused: apiError("agent-model-admin") };
    return {};
  }
  const fallback = agentFallbacks(body, live, previous?.provider);
  if (fallback.refused) return { status: 400, refused: fallback.refused };
  return {
    ...fallback,
    ...(typeof body.provider === "string" ? { provider: body.provider } : {}),
    ...(typeof body.model === "string" ? { model: body.model } : {}),
  };
}

export interface ProviderSettingsSaveResult {
  modelDefaults?: ModelDefaultSettings | null;
  providerSettings?: Record<string, ProviderSavedSettings> | null;
  activeModel?: string | null;
  env: Record<string, string | null>;
}

function parseDefaultsPatch(
  raw: unknown,
  current: ModelDefaultSettings | undefined
): { value: ModelDefaultSettings | null } | { refused: ApiError } {
  if (raw === null) return { value: null };
  if (typeof raw !== "object" || Array.isArray(raw)) return { refused: apiError("model-defaults-invalid") };
  const body = raw as Record<string, unknown>;
  const next: ModelDefaultSettings = { ...(current ?? {}) };
  if (body.vision !== undefined) {
    if (!isVisionSetting(body.vision)) return { refused: apiError("model-defaults-invalid") };
    if (body.vision === "auto") delete next.vision;
    else next.vision = body.vision;
  }
  if (body.summaryModel !== undefined) {
    const val = typeof body.summaryModel === "string" ? body.summaryModel.trim() : "";
    if (val) next.summaryModel = val;
    else delete next.summaryModel;
  }
  if (body.userAgent !== undefined) {
    const val = typeof body.userAgent === "string" ? body.userAgent.trim() : "";
    if (val) {
      const problem = userAgentProblem(val);
      if (problem !== undefined) return { refused: apiError(`user-agent-${problem}`) };
      next.userAgent = val;
    } else {
      delete next.userAgent;
    }
  }
  return { value: Object.keys(next).length > 0 ? next : null };
}

/**
 * Computes sparse `modelDefaults` and `providerSettings` updates plus the active top-level `model`
 * and `env` variables (`AGENTBOX_VISION`, `AGENTBOX_SUMMARY_MODEL`, `AGENTBOX_USER_AGENT`) for a
 * `POST /api/config` request. Non-model saves return an empty patch; unchanged env keys stay omitted.
 */
export function providerSettingsSave(
  body: Record<string, unknown>,
  before: AgentboxConfig,
  opts: { customSlot?: string; legacyKey: boolean; deletedCustomSlot?: string }
): ProviderSettingsSaveResult | { refused: ApiError } {
  const env: Record<string, string | null> = {};
  const setEnvIfChanged = (key: string, nextVal: string | null, explicit: boolean) => {
    const prevVal = before.env?.[key] ?? null;
    if (explicit || nextVal !== prevVal) env[key] = nextVal;
  };
  let nextDefaults = before.modelDefaults;
  let defaultsChanged = false;
  if (body.modelDefaults !== undefined) {
    const parsed = parseDefaultsPatch(body.modelDefaults, before.modelDefaults);
    if ("refused" in parsed) return parsed;
    nextDefaults = parsed.value ?? undefined;
    defaultsChanged = true;
  }

  const hasProviderFields =
    body.provider !== undefined || body.model !== undefined || body.vision !== undefined ||
    body.summaryModel !== undefined || body.userAgent !== undefined || opts.customSlot !== undefined;

  if (opts.deletedCustomSlot) {
    const map = { ...(before.providerSettings ?? {}) };
    const delKey = providerSettingsKey("custom", opts.deletedCustomSlot);
    if (delKey && Object.hasOwn(map, delKey)) {
      delete map[delKey];
      return { providerSettings: Object.keys(map).length > 0 ? map : null, env };
    }
    return { env };
  }

  if (!hasProviderFields && !defaultsChanged) return { env };

  let userAgentPatch: string | null | undefined;
  if (body.userAgent !== undefined) {
    const val = typeof body.userAgent === "string" && body.userAgent.trim() !== "" ? body.userAgent.trim() : null;
    if (val !== null) {
      const problem = userAgentProblem(val);
      if (problem !== undefined) return { refused: apiError(`user-agent-${problem}`) };
    }
    userAgentPatch = val;
  }

  const defaults = effectiveModelDefaults({ modelDefaults: nextDefaults });
  const map = snapshotLegacyProviderSettings(before);
  const prevKey = providerSettingsKey(before.provider, before.customModelSlot);
  const rawProvider = typeof body.provider === "string" ? body.provider.toLowerCase() : body.provider === null ? null : before.provider?.toLowerCase() ?? null;
  const isCustom = rawProvider === "custom" || rawProvider === "compatible";
  const targetSlot = isCustom ? (opts.customSlot ?? before.customModelSlot ?? "default") : undefined;
  const targetKey = providerSettingsKey(rawProvider, targetSlot);
  const isNamedCustom = isCustom && !opts.legacyKey;
  const switching = targetKey !== prevKey;

  let activeModel: string | null | undefined;
  if (targetKey && hasProviderFields) {
    const existing = map[targetKey] ?? {};
    const mergedModel = isCustom
      ? undefined
      : body.model !== undefined
        ? (typeof body.model === "string" && body.model.trim() !== "" ? body.model.trim() : null)
        : existing.model;
    const mergedVision = isNamedCustom
      ? undefined
      : isVisionSetting(body.vision)
        ? body.vision
        : existing.vision ?? defaults.vision;
    const mergedSummary =
      body.summaryModel !== undefined
        ? (typeof body.summaryModel === "string" ? body.summaryModel.trim() : "")
        : existing.summaryModel !== undefined
          ? existing.summaryModel
          : (defaults.summaryModel ?? "");
    const mergedUa =
      userAgentPatch !== undefined
        ? (userAgentPatch ?? "")
        : existing.userAgent !== undefined
          ? existing.userAgent
          : (defaults.userAgent ?? "");

    const nextEntry = sparseProviderEntry(
      { model: mergedModel, vision: mergedVision, summaryModel: mergedSummary, userAgent: mergedUa },
      defaults,
      { skipModel: isCustom, skipVision: isNamedCustom }
    );
    if (nextEntry) map[targetKey] = nextEntry;
    else delete map[targetKey];

    const resolved = resolveProviderSettings({ modelDefaults: nextDefaults, providerSettings: map }, targetKey);
    if (!isCustom && (body.model !== undefined || switching)) activeModel = resolved.model;
    if (!isNamedCustom && (body.vision !== undefined || switching || defaultsChanged)) {
      setEnvIfChanged("AGENTBOX_VISION", visionToEnv(resolved.vision), body.vision !== undefined);
    }
    if (body.summaryModel !== undefined || switching || defaultsChanged) {
      setEnvIfChanged("AGENTBOX_SUMMARY_MODEL", resolved.summaryModel, body.summaryModel !== undefined);
    }
    if (userAgentPatch !== undefined || switching || defaultsChanged) {
      setEnvIfChanged("AGENTBOX_USER_AGENT", resolved.userAgent, userAgentPatch !== undefined);
    }
  } else if (hasProviderFields) {
    if (isVisionSetting(body.vision)) env.AGENTBOX_VISION = visionToEnv(body.vision);
    if (body.summaryModel !== undefined) env.AGENTBOX_SUMMARY_MODEL = typeof body.summaryModel === "string" && body.summaryModel.trim() !== "" ? body.summaryModel.trim() : null;
    if (userAgentPatch !== undefined) env.AGENTBOX_USER_AGENT = userAgentPatch;
  } else if (defaultsChanged) {
    const activeNamedCustom = prevKey?.startsWith("custom:") && prevKey !== "custom:default";
    const resolved = resolveProviderSettings({ modelDefaults: nextDefaults, providerSettings: map }, prevKey);
    if (!activeNamedCustom) setEnvIfChanged("AGENTBOX_VISION", visionToEnv(resolved.vision), false);
    setEnvIfChanged("AGENTBOX_SUMMARY_MODEL", resolved.summaryModel, false);
    setEnvIfChanged("AGENTBOX_USER_AGENT", resolved.userAgent, false);
  }

  return {
    ...(defaultsChanged ? { modelDefaults: nextDefaults ?? null } : {}),
    providerSettings: Object.keys(map).length > 0 ? map : null,
    ...(activeModel !== undefined ? { activeModel } : {}),
    env,
  };
}

/** Validates and assembles the model-side save payload for POST /api/config. */
export function prepareModelConfigSave(
  body: Record<string, unknown>,
  before: AgentboxConfig,
  active: ProviderProfile,
  agents: readonly { profile: { provider?: string; fallbackProviders?: readonly string[] } }[]
): { envChange: Record<string, string | null>; patch: Record<string, unknown> } | { refused: ApiError } {
  const field = (value: unknown): string | null | undefined =>
    value === null ? null : typeof value === "string" && value.trim() !== "" ? value.trim() : undefined;
  const wireChange = parseWireSetting(body.wire);
  if ("refused" in wireChange) return wireChange;
  const search = searchSettingsEnv(body);
  if ("refused" in search) return search;
  const slot = customSlotSave(body, before, agents);
  if ("refused" in slot && slot.refused !== undefined) return { refused: slot.refused };
  const prov = providerSettingsSave(body, before, {
    customSlot: slot.changes.customModelSlot ?? undefined,
    legacyKey: slot.legacyKey,
    deletedCustomSlot: typeof body.deleteCustomModelSlot === "string" ? body.deleteCustomModelSlot : undefined,
  });
  if ("refused" in prov) return prov;
  const envChange = { ...prov.env, ...search.env };
  const providerValue = body.provider;
  slotEnv(envChange, slot.legacyKey, field(body.key), typeof providerValue === "string" ? providerValue.toLowerCase() : before.provider, active);
  const migrations = completedRegionalMigrations(envChange, before.migrations);
  return {
    envChange,
    patch: {
      provider: providerValue === null ? null : field(providerValue)?.toLowerCase(),
      model: prov.activeModel !== undefined ? prov.activeModel : (body.model === null ? null : field(body.model)),
      baseUrl: body.baseUrl === null ? null : field(body.baseUrl),
      ...(wireChange.wire !== undefined ? { wire: wireChange.wire } : {}),
      ...slot.changes,
      ...(prov.modelDefaults !== undefined ? { modelDefaults: prov.modelDefaults } : {}),
      ...(prov.providerSettings !== undefined ? { providerSettings: prov.providerSettings } : {}),
      ...(migrations !== undefined ? { migrations } : {}),
      ...(Object.keys(envChange).length > 0 ? { env: envChange } : {}),
    },
  };
}
