import type { AgentboxConfig } from "./config.ts";

export const DEFAULT_CUSTOM_MODEL_SLOT = "default";
const KEY_PREFIX = "custom-slot:";

export interface CustomModelSlot {
  name: string;
  model?: string;
  baseUrl?: string;
  wire?: "anthropic" | "openai";
  key?: string;
}

export function customSlotName(value: unknown): string | undefined {
  if (typeof value !== "string") return;
  const name = value.trim();
  if (name && name.length <= 64 && !/[\p{Cc}\p{Cf}]/u.test(name)) return name;
}

export function savedCustomSlots(value: unknown): CustomModelSlot[] | undefined {
  if (!Array.isArray(value)) return;
  const slots = new Map<string, CustomModelSlot>();
  for (const raw of value) {
    const name = customSlotName(raw?.name);
    if (!name || slots.has(name.toLowerCase())) continue;
    const { model, baseUrl, wire, key } = raw;
    slots.set(name.toLowerCase(), {
      name, ...(typeof model === "string" ? { model } : {}), ...(typeof baseUrl === "string" ? { baseUrl } : {}),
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

export function applyCustomModelSlots(config?: AgentboxConfig): void {
  applied = config;
}

export function appliedCustomSlot(): CustomModelSlot | undefined {
  if (applied?.provider !== "custom" || !applied.customModelSlot || applied.customModelSlot === DEFAULT_CUSTOM_MODEL_SLOT) return;
  return applied.customModelSlots?.find(slot => slot.name === applied?.customModelSlot);
}

export function customSlotCredential(ref: string): string | undefined {
  return applied?.customModelSlots?.find(slot => customSlotKeyRef(slot.name) === ref)?.key;
}
