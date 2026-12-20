/**
 * The installation's fallback providers, set and seen by a person (INV-1578).
 *
 * - GET  /api/provider/fallbacks — the list, every preset with whether it has a key (a fallback
 *   without one is left out of a turn), and the last day's fallback spend by provider.
 * - POST /api/provider/fallbacks — { names: string[] }: at most three presets, in order. Admin only.
 * An agent's own list (its profile's `fallbackProviders`) wins over this one.
 */
import type { WriteAdminAct } from "../host/admin-ledger.ts";
import { unrecorded } from "./admin-act.ts";
import type { UsageRecord } from "../host/usage.ts";
import { sharedChoices, sharedChoice } from "../host/shared-models.ts";
import { loadConfig, saveConfig } from "../config.ts";
import { apiError } from "./api-error.ts";

export const backupSettings = {
  shared: () => loadConfig().sharedModels ?? [],
  names: () => loadConfig().fallbackProviders ?? [],
  save: (fallbackProviders: string[], sharedModels?: string[]) => { saveConfig({ fallbackProviders, sharedModels }); },
};

export interface FallbackRouteDeps {
  refusedAdmin: () => boolean;
  record: WriteAdminAct;
  readJson: () => Promise<Record<string, unknown>>;
  shared?: () => string[];
  names: () => string[];
  save: (names: string[], sharedModels?: string[]) => void;
  presets: () => { name: string; label: string; model: string; hasKey: boolean }[];
  usage: () => UsageRecord[];
  now?: () => number;
}

export async function fallbackRoute(route: string, deps: FallbackRouteDeps): Promise<{ status: number; body: unknown } | undefined> {
  if (route !== "GET /api/provider/fallbacks" && route !== "POST /api/provider/fallbacks") return undefined;
  if (deps.refusedAdmin()) return { status: 0, body: null };
  if (route === "POST /api/provider/fallbacks") {
    const body = await deps.readJson(), raw = body.names;
    if (!Array.isArray(raw)) return { status: 400, body: apiError("fallback-names") };
    const known = new Set(deps.presets().map(preset => preset.name));
    const requested = body.sharedModels;
    if (requested !== undefined && (!Array.isArray(requested) || requested.length > 32 || new Set(requested).size !== requested.length ||
      requested.some(id => !known.has(sharedChoice(id)?.provider ?? "")))) return { status: 400, body: apiError("model-choice-gone") };
    const shared = sharedChoices((requested as string[] | undefined) ?? deps.shared?.() ?? []);
    for (const row of shared) known.add(row.id);
    const names = raw.map(String).map(name => name.trim()).filter(Boolean);
    const unknown = names.filter(name => !known.has(name));
    if (unknown.length > 0) return { status: 400, body: apiError("fallback-unknown", { names: unknown.join(", ") }) };
    const refused = unrecorded(deps.record, { act: "model.fallbacks", after: JSON.stringify({ names: names.slice(0, 3), shared: shared.map(row => row.id) }) }); if (refused) return refused;
    deps.save(names.slice(0, 3), requested as string[] | undefined);
  }
  const since = (deps.now?.() ?? Date.now()) - 24 * 3_600_000;
  const spend = new Map<string, { provider: string; standingInFor: string; rounds: number; inputTokens: number; outputTokens: number }>();
  for (const row of deps.usage()) {
    if (row.fallbackFor === undefined || Date.parse(row.at) < since) continue;
    const key = `${row.provider}\0${row.fallbackFor}`;
    const entry = spend.get(key) ?? { provider: row.provider, standingInFor: row.fallbackFor, rounds: 0, inputTokens: 0, outputTokens: 0 };
    entry.rounds++; entry.inputTokens += row.inputTokens; entry.outputTokens += row.outputTokens;
    spend.set(key, entry);
  }
  return { status: 200, body: { sharedModels: sharedChoices(deps.shared?.() ?? []), names: deps.names(), presets: deps.presets(), lastDay: [...spend.values()] } };
}
