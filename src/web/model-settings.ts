import { configCredentialSource } from "../config.ts";
import { OpenAIWireError } from "../host/openai-wire.ts";
import { WireProbeError } from "../host/wire-probe.ts";
import { defaultUserAgent, PRESET_MODELS, providerForChoice, providerNames, resolveProviderPreset, userAgentProblem, type ProviderProfile } from "../host/provider.ts";
import { SEARCH_PROVIDERS } from "../host/web.ts";
import { apiError, type ApiError } from "./api-error.ts";

/**
 * The variables a model save writes for the settings that are not the provider, model or key: vision, the summary
 * model, and the User-Agent every model request sends (INV-2325). The provider resolver and provider.ts read them;
 * the page offers them as settings, stored in the file's env block under their own names only. A User-Agent that is
 * not one line of printable ASCII of at most 200 characters is refused, and nothing is written.
 */
export function parseWireSetting(value: unknown): { wire: "anthropic" | "openai" | null | undefined } | { refused: ApiError } {
  if (value === undefined) return { wire: undefined };
  if (value === null) return { wire: null };
  if (typeof value !== "string") return { refused: apiError("wire-unknown", { wire: String(value) }) };
  const normalized = value.trim().toLowerCase();
  if (normalized === "") return { wire: null };
  if (normalized === "anthropic" || normalized === "openai") return { wire: normalized };
  return { refused: apiError("wire-unknown", { wire: value }) };
}

export function sameProviderRuntime(live: ProviderProfile, next: ProviderProfile): boolean {
  return (
    live.label === next.label && live.model === next.model && live.baseUrl === next.baseUrl &&
    live.keyEnv === next.keyEnv && live.vision === next.vision && live.maxTokens === next.maxTokens &&
    (live.wire ?? "anthropic") === (next.wire ?? "anthropic")
  );
}

export function modelSettingsEnv(body: { vision?: unknown; summaryModel?: unknown; userAgent?: unknown }): { env: Record<string, string | null> } | { refused: ApiError } {
  const text = (value: unknown) => (typeof value === "string" && value.trim() !== "" ? value.trim() : null);
  const env: Record<string, string | null> = {};
  if (body.vision === "on" || body.vision === "off" || body.vision === "auto") env.AGENTBOX_VISION = body.vision === "on" ? "1" : body.vision === "off" ? "0" : null;
  if (body.summaryModel !== undefined) env.AGENTBOX_SUMMARY_MODEL = text(body.summaryModel);
  if (body.userAgent !== undefined) {
    const userAgent = text(body.userAgent), problem = userAgent === null ? undefined : userAgentProblem(userAgent);
    if (problem !== undefined) return { refused: apiError(`user-agent-${problem}`) };
    env.AGENTBOX_USER_AGENT = userAgent;
  }
  return { env };
}

export function searchSettingsEnv(body: Record<string, unknown>): { env: Record<string, string | null> } | { refused: ApiError } {
  const { searchProvider, searchKey } = body;
  if (searchProvider === undefined && searchKey === undefined) return { env: {} };
  const chosen = typeof searchProvider === "string" ? searchProvider : "";
  const key = searchKey === null ? null : typeof searchKey === "string" && searchKey.trim() !== "" ? searchKey.trim() : undefined;
  // A blank key keeps the named provider's credential. No provider clears the stored keys.
  if (chosen === "") return key !== undefined ? { refused: apiError("search-needs-provider") }
    : { env: Object.fromEntries(SEARCH_PROVIDERS.map(provider => [provider.keyEnv, null])) };
  const provider = SEARCH_PROVIDERS.find(candidate => candidate.name === chosen);
  if (!provider) return { refused: apiError("search-provider-unknown", { provider: chosen, known: SEARCH_PROVIDERS.map(p => p.name).join(", ") }) };
  return { env: key === undefined ? {} : { [provider.keyEnv]: key } };
}

/** What Settings shows of the User-Agent: the saved one, if any, and LumenBox's own for the placeholder. */
export function userAgentSettings(env: Record<string, string> | undefined): { userAgent: string | null; userAgentDefault: string } {
  return { userAgent: env?.AGENTBOX_USER_AGENT ?? null, userAgentDefault: defaultUserAgent() };
}

export function modelPresets(active: ProviderProfile) {
  return providerNames().map(name => {
    const choice = providerForChoice(name, active), { label, model, keyEnv } = choice;
    const keySource = configCredentialSource(keyEnv) ??
      (keyEnv === "ANTHROPIC_API_KEY" ? configCredentialSource("ANTHROPIC_AUTH_TOKEN") : null);
    return { name, label, model, keyEnv, keySource, keyPresent: keySource !== null, models: PRESET_MODELS[name] ?? [], ...(name === "custom" ? customWire(choice) : {}) };
  });
}

/**
 * The custom provider's wire protocol in effect and what decided it (INV-2963): the saved setting, the
 * AGENTBOX_WIRE variable of the shell that started LumenBox (which wins over a saved one), or the
 * default, the Anthropic Messages API, when neither names a protocol.
 */
export function customWire(profile: ProviderProfile): { wire: "anthropic" | "openai"; wireSource: "saved" | "environment" | "default" } {
  const source = profile.wire === undefined ? null : configCredentialSource("AGENTBOX_WIRE");
  return { wire: profile.wire ?? "anthropic", wireSource: source ?? "default" };
}

export function modelTestError(provider: string, error: unknown) {
  const other = provider.endsWith("-global") ? provider.slice(0, -7) : provider + "-global";
  if (typeof error === "object" && error !== null && "status" in error && error.status === 401) {
    const alternate = resolveProviderPreset(other);
    if (alternate && resolveProviderPreset(provider)) return apiError("model-test-region", { provider: alternate.label });
  }
  if (error instanceof OpenAIWireError && error.parameterError) {
    return apiError("model-test-parameter");
  }
  // The plain request worked and the tool call did not prove the protocol (INV-2963).
  if (error instanceof WireProbeError) return apiError(error.reason === "wire-mismatch" ? "model-test-wire-mismatch" : "model-test-no-tool-call");
  return { error: error instanceof Error ? error.message : String(error) };
}
