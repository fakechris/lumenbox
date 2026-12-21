/**
 * One-time repairs to a config file written by an earlier version, applied as the config is
 * applied to the environment. Kept out of config.ts, which is at its size limit; the environment
 * is a parameter, handed in by config.ts.
 */

import type { AgentboxConfig } from "./config.ts";

export const MINIMAX_CN_KEY = "MINIMAX_CODE_CN_API_KEY";

export interface RegionalKeySplit {
  provider: string;
  label: string;
  cnKey: string;
  globalKey: string;
}

/**
 * China vs global presets whose keys were historically saved under one shared variable name.
 * Splitting them prevents saving a key for one region from overwriting the other (INV-2079, INV-3358).
 */
export const REGIONAL_KEY_SPLITS: readonly RegionalKeySplit[] = [
  { provider: "minimax-global", label: "MiniMax (global)", cnKey: MINIMAX_CN_KEY, globalKey: "MINIMAX_CODE_GLOBAL_API_KEY" },
  { provider: "glm-global", label: "GLM (global · Z.ai)", cnKey: "ZHIPU_API_KEY", globalKey: "ZHIPU_GLOBAL_API_KEY" },
  { provider: "kimi-global", label: "Kimi (global)", cnKey: "MOONSHOT_API_KEY", globalKey: "MOONSHOT_GLOBAL_API_KEY" },
  { provider: "siliconflow-global", label: "SiliconFlow (global)", cnKey: "SILICONFLOW_API_KEY", globalKey: "SILICONFLOW_GLOBAL_API_KEY" },
];

export function regionalMigrationId(provider: string): string {
  return `regional-key:${provider.toLowerCase()}`;
}

/** Returns migration IDs completed when an admin explicitly saves any split global key. */
export function completedRegionalMigrations(
  envChange: Record<string, string | null>,
  existing: readonly string[] | undefined
): string[] | undefined {
  const added = REGIONAL_KEY_SPLITS
    .filter(({ globalKey }) => typeof envChange[globalKey] === "string" && envChange[globalKey] !== "")
    .map(({ provider }) => regionalMigrationId(provider))
    .filter(id => !(existing ?? []).includes(id));
  return added.length > 0 ? [...(existing ?? []), ...added] : undefined;
}

/**
 * When a regional global preset is in use — as the default or a fallback — and only the old China
 * variable is set, a saved key is copied to the new global name in the file, once (recorded in
 * `config.migrations` so deleting the global key later never re-copies the China key). A key
 * exported in the shell is aliased in-process only and tracked via `markAliased` so an explicit
 * saved global key can replace it without being treated as a shell-locked override.
 */
export function migrateRegionalGlobalKeys(
  config: AgentboxConfig,
  env: NodeJS.ProcessEnv,
  isFromConfig: (key: string) => boolean,
  save: (changes: { env: Record<string, string>; migrations: string[] }) => void,
  log: (line: string) => void,
  markAliased?: (key: string) => void
): AgentboxConfig {
  const inUse = [env.AGENTBOX_PROVIDER ?? config.provider, ...(config.fallbackProviders ?? [])]
    .filter((name): name is string => typeof name === "string")
    .map(name => name.toLowerCase());
  let next = config;
  for (const { provider, label, cnKey, globalKey } of REGIONAL_KEY_SPLITS) {
    const id = regionalMigrationId(provider);
    if (!inUse.includes(provider) || next.migrations?.includes(id)) continue;
    if (env[globalKey] || next.env?.[globalKey]) continue;
    const saved = env[cnKey] === undefined || isFromConfig(cnKey) ? next.env?.[cnKey] : undefined;
    if (saved) {
      const migrations = [...new Set([...(next.migrations ?? []), id])];
      save({ env: { [globalKey]: saved }, migrations });
      log(`config: ${label} now reads ${globalKey}; copied the saved ${cnKey} to it`);
      next = { ...next, migrations, env: { ...next.env, [globalKey]: saved } };
      continue;
    }
    if (env[cnKey]) {
      env[globalKey] = env[cnKey];
      markAliased?.(globalKey);
      log(`${label} now reads ${globalKey}; using ${cnKey} from the environment until it is set`);
    }
  }
  return next;
}

/** Back-compat wrapper kept for existing callers/tests (INV-2079). */
export function migrateMinimaxGlobalKey(
  config: AgentboxConfig,
  env: NodeJS.ProcessEnv,
  cnFromConfig: boolean,
  save: (changes: Record<string, string>) => void,
  log: (line: string) => void
): AgentboxConfig {
  return migrateRegionalGlobalKeys(config, env, key => key === MINIMAX_CN_KEY && cnFromConfig, ({ env: patch }) => save(patch), log);
}
