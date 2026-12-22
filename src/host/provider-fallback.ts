/**
 * When the agent's provider is out of usage, the turn goes on with another one (INV-1578).
 *
 * On 2026-11-04 the installation's only provider ran out of its plan and every agent stopped where
 * it was. A person may name up to three fallback providers, from the ones already configured with a
 * key: for the installation (`fallbackProviders` in config.json), or for one agent (the same field
 * on its profile, which wins). When a model call answers `usage_limit` — or is refused without a
 * call because the account is resting (INV-1577) — the same round is sent to the next fallback that
 * is not resting itself and has not been tried in this turn. The turn's messages so far go with it,
 * so the fallback sees everything the turn already did. Each provider is tried at most once a turn.
 *
 * The switch is said in the chat (which provider and model answers now, and its price where one is
 * configured), spend is recorded under the provider that answered, and the next turn starts on the
 * agent's own provider again: back on it as soon as it answers.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import type Anthropic from "@anthropic-ai/sdk";
import { sharedChoice, sharedRuntime } from "./shared-models.ts";
import { agentSlotName } from "../config-custom-models.ts";
import { agentboxHome, loadConfig } from "../config.ts";
import { accountFor, createClient, providerForChoice, resolveProviderPreset, testProvider, type ProviderProfile } from "./provider.ts";
import { providerRests, type ProviderRests } from "./provider-rest.ts";
import { quotaHoldError } from "./quota-window.ts";
import type { Rates } from "./spend.ts";
import { classifyFailure } from "./transient.ts";

export const MAX_FALLBACKS = 3;

export interface Runtime {
  client: Anthropic;
  provider: ProviderProfile;
}

/** The names to fall back to: the agent's own list, else the installation's; at most three, never the primary. */
export function fallbackNames(agentList: readonly string[] | undefined, installationList: readonly string[] | undefined, primary: ProviderProfile): string[] {
  const names = (agentList !== undefined && agentList.length > 0 ? agentList : installationList ?? []).map(name => name.trim()).filter(Boolean);
  return [...new Set(names)].filter(name => {
    if (name.startsWith("shared:")) {
      try { return keyOf(sharedRuntime(name, primary)) !== keyOf(primary); } catch { return false; }
    }
    const slot = agentSlotName(name);
    if (slot === undefined) return resolveProviderPreset(name.toLowerCase())?.label !== primary.label;
    const current = primary.customModelSlot ?? (primary.label === resolveProviderPreset("custom")!.label ? "default" : undefined);
    return current === undefined || slot.toLowerCase() !== current.toLowerCase();
  }).slice(0, MAX_FALLBACKS);
}

/** Clients for fallback providers, built once each. A preset with no key is left out and said once. */
export class FallbackRuntimes {
  private readonly cache = new Map<string, Runtime | null>();
  constructor(private readonly log: (line: string) => void = line => console.error(line), private readonly build: (profile: ProviderProfile) => Anthropic = createClient) {}

  clear() { this.cache.clear(); }

  /** An agent's own list, else the installation's as it is now. */
  of(profile: { fallbackProviders?: string[] }, primary: ProviderProfile): Runtime[] {
    return this.for(fallbackNames(profile.fallbackProviders, loadConfig(() => {}).fallbackProviders, primary), primary);
  }

  for(names: readonly string[], primary?: ProviderProfile): Runtime[] {
    const runtimes: Runtime[] = [];
    for (const name of names) {
      // Re-check the administrator's list before every turn, even with a warm client cache.
      if (sharedChoice(name)) {
        try {
          const provider = sharedRuntime(name, primary);
          runtimes.push({ client: this.build(provider), provider });
        } catch { this.log("[fallback] A shared model is no longer available."); }
        continue;
      }
      if (!this.cache.has(name)) {
        try {
          const preset = name.toLowerCase();
          const fallbackActive = primary ?? { ...resolveProviderPreset("anthropic")!, label: "" };
          const provider = agentSlotName(name) !== undefined
            ? providerForChoice(name, resolveProviderPreset("custom")!)
            : providerForChoice(preset, fallbackActive);
          if (!provider) throw new Error(`Unknown provider "${name}".`);
          this.cache.set(name, { client: this.build(provider), provider });
        } catch (error) {
          this.log(`[fallback] ${name} is not usable as a fallback: ${error instanceof Error ? error.message : String(error)}`);
          this.cache.set(name, null);
        }
      }
      const runtime = this.cache.get(name);
      if (runtime) runtimes.push(runtime);
    }
    return runtimes;
  }
}

/** The next fallback to send this round to: not tried in this turn, not resting itself. */
export function nextFallback(fallbacks: readonly Runtime[], tried: ReadonlySet<string>, rests: ProviderRests = providerRests): Runtime | undefined {
  return fallbacks.find(runtime => !tried.has(keyOf(runtime.provider)) && !rests.resting(accountFor(runtime.provider)));
}

/**
 * Whether a turn begun now has a model to answer it (INV-3403): asked before a turn nobody is waiting at a screen for.
 *
 * A rest whose time is over proves nothing: one short call finds out, so that finding out does not cost a turn that
 * fails and stays in the conversation. It goes through the account's gate like any other, so it is the one call let
 * through, and its answer ends or extends the rest. A call that fails for another reason says nothing about usage:
 * the turn may begin and report it.
 */
export async function canAnswer(providers: readonly ProviderProfile[], rests: ProviderRests = providerRests,
  ask: (provider: ProviderProfile) => Promise<unknown> = provider => testProvider(provider), held: (label: string) => Error | undefined = quotaHoldError): Promise<boolean> {
  const open = providers.filter(provider => held(provider.label) === undefined);
  if (open.some(provider => rests.clear(accountFor(provider)))) return true;
  for (const provider of open) {
    if (rests.resting(accountFor(provider))) continue;
    try { await ask(provider); return true; }
    catch (error) { if (classifyFailure(error) !== "usage_limit") return true; }
  }
  return false;
}

export function keyOf(provider: ProviderProfile): string {
  return `${provider.label}\0${provider.model}\0${provider.baseUrl ?? ""}${provider.customModelSlot ? "\0" + provider.customModelSlot : ""}`;
}

/** The chat line for a switch: who answers now, and at what price where one is configured. */
export function switchLine(from: ProviderProfile, to: ProviderProfile, rates: Rates = configuredRates()): string {
  const rate = rates[to.model];
  const price = rate !== undefined ? `$${rate.inputPerM}/M in · $${rate.outputPerM}/M out` : "no price configured for it";
  return `${from.label} is out of usage; this turn continues on ${to.label} ${to.model} (${price}). The next turn tries ${from.label} again.`;
}

export function configuredRates(): Rates {
  try {
    return (JSON.parse(readFileSync(join(agentboxHome(), "config.json"), "utf8")) as { rates?: Rates }).rates ?? {};
  } catch {
    return {};
  }
}
