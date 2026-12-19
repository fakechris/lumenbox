import { guardedFetch } from "../egress/outbound.ts";
import { modelNames } from "../host/model-directory.ts";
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
