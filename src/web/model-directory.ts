import { guardedFetch } from "../egress/outbound.ts";
import { credentialFor, resolveProviderPreset, type ProviderProfile } from "../host/provider.ts";
import { modelNames, validModelId } from "../host/model-directory.ts";
import { PRESET_MODELS } from "../host/preset-models.ts";

/** Only an explicit admin refresh contacts the public directory. No endpoint, key, model or other installation data goes with it. */
export function modelDirectory(fetch = guardedFetch, clock = Date.now) {
  let latest: Record<string, readonly string[]> = {};
  let pending: Promise<boolean> | undefined;
  let refreshed = 0;
  async function update() {
    try {
      const reply = await fetch("https://models.dev/api.json", { method: "GET", timeoutMs: 30_000, maxBytes: 16_000_000, noRedirects: true });
      if (reply.status !== 200) return false;
      const rows = modelNames(JSON.parse(reply.text()));
      if (!Object.keys(rows).length) return false;
      latest = rows;
      refreshed = clock();
      return true;
    } catch { return false; }
  }
  return {
    suggestions(name: string) { return latest[name] ?? PRESET_MODELS[name] ?? []; },
    async refresh() {
      if (refreshed && clock() - refreshed < 300_000) return { refreshed, models: latest };
      pending ??= update().finally(() => { pending = undefined; });
      return { refreshed: await pending ? refreshed : null, models: latest };
    },
  };
}

export const directory = modelDirectory();

// Only the China preset's own credential and fixed origin. Never follow a redirect or a relay override.
// This reply belongs to the requesting admin. Do not cache it in the directory shared with members.
export async function chinaModels(profile: ProviderProfile, fetch = guardedFetch, credential = credentialFor) {
  const preset = resolveProviderPreset("minimax")!;
  if (profile.catalogPreset !== "minimax" || profile.baseUrl !== preset.baseUrl || profile.keyEnv !== preset.keyEnv) return;
  const key = credential(preset.keyEnv);
  if (!key) return;
  try {
    const reply = await fetch(preset.baseUrl + "/v1/models?limit=100", {
      method: "GET", headers: { "X-Api-Key": key, "anthropic-version": "2023-06-01" },
      noRedirects: true, timeoutMs: 6000, maxBytes: 256_000,
    });
    if (reply.status !== 200) return;
    const page = JSON.parse(reply.text());
    if (!Array.isArray(page?.data) || page.has_more) return;
    const ids = new Set<string>();
    for (const row of page.data) {
      if (row?.type === "model" && validModelId(row.id) && !row.id.includes(key)) ids.add(row.id);
    }
    if (ids.size) return [...ids];
  } catch { /* Fall back without putting any part of a provider error on the page. */ }
}
