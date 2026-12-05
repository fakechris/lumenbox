/** `agentbox providers`: each provider this build knows, whether its key is set here, and what it is. */

import { describeProvider, providerNames, resolveProvider } from "./provider.ts";

export function cmdProviders(env: Readonly<Record<string, string | undefined>>, out: (line: string) => void, style: { bold(text: string): string; dim(text: string): string }): number {
  for (const name of providerNames()) {
    const profile = resolveProvider(name);
    const key = env[profile.keyEnv] ? "key set" : `needs ${profile.keyEnv}`;
    out(`${style.bold(name)}  ${style.dim(key)}`);
    out(style.dim(`  ${describeProvider(profile)}`));
  }
  return 0;
}
