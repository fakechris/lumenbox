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

/**
 * When a regional global preset is in use — as the default or a fallback — and only the old China
 * variable is set, a saved key is copied to the new global name in the file, once; the old name
 * stays, since the China preset may use it. A key exported in the shell is aliased for this
 * process only and never written to disk. A global key, when set anywhere, always wins.
 */
export function migrateRegionalGlobalKeys(
  config: AgentboxConfig,
  env: NodeJS.ProcessEnv,
  isFromConfig: (key: string) => boolean,
  save: (changes: Record<string, string>) => void,
  log: (line: string) => void
): AgentboxConfig {
  const inUse = [env.AGENTBOX_PROVIDER ?? config.provider, ...(config.fallbackProviders ?? [])]
    .filter((name): name is string => typeof name === "string")
    .map(name => name.toLowerCase());
  let next = config;
  for (const { provider, label, cnKey, globalKey } of REGIONAL_KEY_SPLITS) {
    if (!inUse.includes(provider)) continue;
    if (env[globalKey] || next.env?.[globalKey]) continue;
    const saved = env[cnKey] === undefined || isFromConfig(cnKey) ? next.env?.[cnKey] : undefined;
    if (saved) {
      save({ [globalKey]: saved });
      log(`config: ${label} now reads ${globalKey}; copied the saved ${cnKey} to it`);
      next = { ...next, env: { ...next.env, [globalKey]: saved } };
      continue;
    }
    if (env[cnKey]) {
      env[globalKey] = env[cnKey];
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
  return migrateRegionalGlobalKeys(config, env, key => key === MINIMAX_CN_KEY && cnFromConfig, save, log);
}
