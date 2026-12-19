import { readJsonObject, writeSnapshot } from "./snapshot-file.ts";
import type { AgentboxConfig } from "./config.ts";

export const DEFAULT_CUSTOM_MODEL_SLOT = "default";
/**
 * The lowest compaction trigger a slot may save. After a cut the history holds the summary (at most a few hundred
 * words), the person's words and tool examples kept beside it (at most 4,000 tokens) and a tail of 30% of the trigger:
 * about 11,000 tokens at this bound, so the next turn does not compact again at once, and a cut point always exists.
 */
export const MIN_COMPACT_AT_TOKENS = 20_000;
const KEY_PREFIX = "custom-slot:";

export interface CustomModelSlot {
  name: string;
  model?: string;
  baseUrl?: string;
  wire?: "anthropic" | "openai";
  key?: string;
  legacyAgents?: boolean;
  allowWorkers?: boolean;
  nonStrictTools?: boolean;
  auth?: "bearer" | "x-api-key";
  maxTokens?: number;
  contextWindow?: number;
  /** Compact this slot's conversations once they reach this many tokens, instead of 65% of the window. */
  compactAtTokens?: number;
  promptCaching?: boolean;
  adaptiveThinking?: boolean;
  vision?: boolean;
  effort?: boolean;
}

export function customSlotName(value: unknown): string | undefined {
  if (typeof value !== "string") return;
  const name = value.trim();
  if (name && name.length <= 64 && !/[\p{Cc}\p{Cf}]/u.test(name)) return name;
}

export function slotOptions(raw: Partial<Record<keyof CustomModelSlot, unknown>>) {
  const result: CustomModelSlot = { name: "" };
  if (raw.nonStrictTools === true) result.nonStrictTools = true;
  if (raw.auth === "x-api-key" || raw.auth === "bearer") result.auth = raw.auth;
  for (const key of ["allowWorkers", "vision", "effort", "promptCaching", "adaptiveThinking"] as const)
    if (typeof raw[key] === "boolean") result[key] = raw[key];
  for (const key of ["contextWindow", "compactAtTokens", "maxTokens"] as const) {
    const n = raw[key];
    if (typeof n === "number" && Number.isSafeInteger(n) && n >= (key === "compactAtTokens" ? MIN_COMPACT_AT_TOKENS : 1)) result[key] = n;
  }
  const { name: _, ...options } = result;
  return options;
}

export function savedCustomSlots(value: unknown): CustomModelSlot[] | undefined {
  if (!Array.isArray(value)) return;
  const slots = new Map<string, CustomModelSlot>();
  for (const raw of value) {
    const name = customSlotName(raw?.name);
    if (!name || slots.has(name.toLowerCase())) continue;
    const { model, baseUrl, wire, key } = raw;
    slots.set(name.toLowerCase(), {
      ...slotOptions(raw), ...(raw.legacyAgents === true ? { legacyAgents: true } : {}), name, ...(typeof model === "string" ? { model } : {}), ...(typeof baseUrl === "string" ? { baseUrl } : {}),
      ...(wire === "openai" || wire === "anthropic" ? { wire } : {}), ...(typeof key === "string" ? { key } : {}),
    });
  }
  return [...slots.values()];
}

export function customModelSlots(config: AgentboxConfig, effectiveBaseUrl?: string): CustomModelSlot[] {
  const { provider, model, baseUrl, wire } = config;
  const legacy = provider === "custom" || provider === "compatible" || baseUrl !== undefined || wire !== undefined ||
    (provider === undefined && effectiveBaseUrl !== undefined);
  const defaultSlot = { name: DEFAULT_CUSTOM_MODEL_SLOT, model: legacy ? model : undefined, baseUrl: baseUrl ?? (legacy ? config.env?.AGENTBOX_BASE_URL : undefined), wire };
  const slots = config.customModelSlots ?? [];
  return slots.some(slot => slot.name === DEFAULT_CUSTOM_MODEL_SLOT) ? slots : [defaultSlot, ...slots];
}

export function customSlotKeyRef(name: string): string {
  return KEY_PREFIX + name.toLowerCase();
}

let applied: AgentboxConfig | undefined;

export function appliedBudget(provider: string, model: string) {
  return applied?.modelBudgets?.find(row => row.provider === provider && row.model === model);
}

export function applyCustomModelSlots(config?: AgentboxConfig): void {
  applied = config;
}

/** Explicit data destinations. Neither a fallback nor the selected default grants this role. */
export function workerSlots() {
  return applied?.customModelSlots?.filter(s => s.allowWorkers === true && s.name !== DEFAULT_CUSTOM_MODEL_SLOT && s.model && s.baseUrl && s.key) ?? [];
}

export function appliedCustomSlot(): CustomModelSlot | undefined {
  if (!applied || (applied.provider !== "custom" && applied.provider !== "compatible") || !applied.customModelSlot || applied.customModelSlot === DEFAULT_CUSTOM_MODEL_SLOT) return;
  return applied.customModelSlots?.find(slot => slot.name === applied?.customModelSlot);
}

/** Bare "custom" on old agents is a stable alias for the slot active before migration. */
export function agentSlotName(provider: string, config = applied) {
  const name = provider.toLowerCase();
  if (name.startsWith("custom:")) return provider.slice(7).trim();
  if (name !== "custom" && name !== "compatible") return undefined;
  return config?.customModelSlots?.find(s => s.legacyAgents)?.name ?? ((config?.provider === "custom" || config?.provider === "compatible") && config.customModelSlot || DEFAULT_CUSTOM_MODEL_SLOT);
}

/** Migrate the old alias atomically with the first settings change, even when switching to a built-in preset. */
export function bindLegacyAgents(slots: CustomModelSlot[], config: AgentboxConfig) {
  const selected = agentSlotName("custom", config);
  const name = slots.some(slot => slot.name === selected) ? selected : DEFAULT_CUSTOM_MODEL_SLOT;
  return slots.map(({ legacyAgents: _, ...slot }) => slot.name === name ? { ...slot, legacyAgents: true } : slot);
}

export function agentSlot(name: string) {
  if (!applied) return;
  if (name === DEFAULT_CUSTOM_MODEL_SLOT) return customModelSlots(applied).find(slot => slot.name === name);
  return applied.customModelSlots?.find(slot => slot.name.toLowerCase() === name.toLowerCase());
}

export function customSlotCredential(ref: string): string | undefined {
  return applied?.customModelSlots?.find(slot => customSlotKeyRef(slot.name) === ref)?.key;
}

/** Freeze the pre-upgrade selection before an agent can run. Never write a probe or stale snapshot to disk. */
export function pinLegacyCustom(config: AgentboxConfig, configPath: () => string) {
  if (!config.customModelSlots?.length || config.customModelSlots.some(slot => slot.legacyAgents)) return;
  const slots: CustomModelSlot[] = bindLegacyAgents(customModelSlots(config), config);
  const path = configPath(), raw = readJsonObject(path);
  if (typeof raw !== "string" && Array.isArray(raw.customModelSlots) &&
      raw.customModelSlot === config.customModelSlot && raw.provider === config.provider &&
      JSON.stringify(savedCustomSlots(raw.customModelSlots)) === JSON.stringify(config.customModelSlots)) {
    const pinned = slots.find(slot => slot.legacyAgents)!;
    // Keep unrecognised slot fields, including settings from a newer client.
    let found = false;
    for (const slot of raw.customModelSlots) {
      if (slot?.name === pinned.name) { slot.legacyAgents = true; found = true; break; }
    }
    if (!found) raw.customModelSlots.unshift(pinned);
    writeSnapshot(path, JSON.stringify(raw, null, 2) + "\n", 0o600);
  }
  config.customModelSlots = slots;
}
