/**
 * DeepSeek's own endpoint: the preset, and the names it used to answer to.
 *
 * DeepSeek announced on 2026-04-24 that `deepseek-chat` and `deepseek-reasoner` would stop on
 * 2026-07-24. They were the non-thinking and the thinking mode of one model, now `deepseek-flash`.
 * LumenBox offered both names in its list, so a saved choice may still hold either.
 */

import { anthropicBaseUrl } from "./anthropic-base-url.ts";
import type { ProviderProfile } from "./provider.ts";

const FLASH = "deepseek-flash";
const RETIRED: Readonly<Record<string, { thinks: boolean }>> = {
  "deepseek-chat": { thinks: false },
  "deepseek-reasoner": { thinks: true },
};

export const DEEPSEEK: ProviderProfile = {
  label: "DeepSeek",
  baseUrl: "https://api.deepseek.com/anthropic",
  model: FLASH,
  maxTokens: 8_000,
  // `deepseek-flash` thinks unless told not to. Thinking counts against the output cap, and the
  // endpoint asks for it back on later requests, where a stored turn no longer has it. Off keeps
  // what the default was under its old name.
  thinkingOff: true,
  vision: false,
  adaptiveThinking: false,
  effort: false,
  promptCaching: false,
  auth: "bearer",
  keyEnv: "DEEPSEEK_API_KEY",
};

/**
 * The name to send for a chosen model, with the profile's thinking set to match. Other presets pass
 * through, and so does DeepSeek behind another address: what a proxy calls its models is its own.
 */
export function deepseekModel(profile: ProviderProfile, chosen: string, endpoint = profile.baseUrl): string {
  if (profile.label !== DEEPSEEK.label) return chosen;
  // Compared as the client will call it: a trailing slash or `/v1` is still DeepSeek.
  const own = endpoint !== undefined && anthropicBaseUrl(endpoint) === DEEPSEEK.baseUrl;
  const retired = own && Object.hasOwn(RETIRED, chosen) ? RETIRED[chosen] : undefined;
  const model = retired ? FLASH : chosen;
  if (model === FLASH && !retired?.thinks) profile.thinkingOff = true;
  else delete profile.thinkingOff;
  return model;
}
