/**
 * Model providers.
 *
 * The Anthropic Messages API has become a de facto interface that several vendors
 * implement, so pointing agentbox at one is mostly a base URL and a key. The part
 * that is not interchangeable is *capability*: a compatible endpoint will happily
 * accept a request containing things it does not implement and return 200.
 *
 * MiniMax is the worked example. It accepts `thinking`, `output_config.effort`,
 * `cache_control`, and image content blocks without complaint — and then silently
 * discards the images. Asked what colour fills a solid red picture, MiniMax-M2
 * replies "I'm unable to view the image" while its thinking says "no image is
 * provided". Nothing in the HTTP response reveals this.
 *
 * That failure mode is why capabilities are declared here rather than probed or
 * assumed. An agent that cannot see is not given the computer tool at all, and is
 * told why, instead of being handed screenshots it will hallucinate about.
 */

import { pinnedModelRoute } from "./summary-route.ts";
import { configCredentialSource, envNumber } from "../config.ts";
import { appliedProviderSettings, resolveEffectiveProfileEnv, resolveEffectiveVision } from "../config-provider-settings.ts";
import { agentSlotName, agentSlot, appliedBudget, appliedCustomSlot, customSlotCredential, customSlotKeyRef, type CustomModelSlot } from "../config-custom-models.ts";
import { snapshot } from "./model-limits.ts";
import Anthropic from "@anthropic-ai/sdk";
import { markingClient } from "./cache-marks.ts";
import { OpenAIWireClient } from "./openai-wire.ts";
import { anthropicBaseUrl } from "./anthropic-base-url.ts";
import { DEEPSEEK, deepseekModel } from "./deepseek.ts";
import { judgeProbe, probeRequest } from "./wire-probe.ts";
import { buildInfo } from "./build-info.ts";
import { modelSessionId } from "./model-session.ts";
import { accountOf, gateClient } from "./provider-rest.ts";
import { startRemainsPolling } from "./quota-window.ts";
import { inspectParameters, modelFetch } from "./model-capture.ts";
import { currentRedactor } from "./secret-redaction.ts";
import type { UsageKind } from "./usage.ts";

export type Effort = "low" | "medium" | "high" | "xhigh" | "max";

export interface ProviderProfile {
  /** Shown in the CLI so it is never ambiguous which endpoint is in use. */
  label: string;
  customModelSlot?: string;
  /** Omitted for first-party Anthropic, where the SDK default is correct. */
  baseUrl?: string;
  model: string;
  /** The cap on *output* tokens for one response. Not the context window; see `contextWindow`. */
  maxTokens: number;
  /**
   * How much the model can be sent, total. Drives compaction.
   *
   * Only set where it is actually known. Left undefined otherwise on purpose: a wrong number here
   * either wastes most of the context or overruns it, and both fail late and confusingly.
   * Compaction falls back to a conservative constant when this is absent, and prefers whatever the
   * endpoint reports at runtime over either — see `src/host/compaction.ts`.
   *
   * `AGENTBOX_CONTEXT_WINDOW` overrides it for the configured default endpoint.
   */
  contextWindow?: number;
  /** A person's own compaction trigger for this route (a Custom slot's setting); see policyForModel. */
  compactAtTokens?: number;
  windowSource?: "snapshot" | "configured";
  catalogPreset?: string;
  uncappedOutput?: number;

  /**
   * Whether the model can actually see image content blocks.
   *
   * False withholds the computer tool: a blind agent driving a desktop is worse
   * than one that knows it cannot.
   */
  vision: boolean;
  /** Claude-only request fields. Sent only where they mean something. */
  adaptiveThinking: boolean;
  /** The model thinks unless told not to, and is told not to: `thinkingConfig` sends it. */
  thinkingOff?: true;
  effort: boolean;
  /** The effort a person-facing turn or a delegate asks for, when not medium (INV-1613): Claude's turns stayed at high before the field was split by kind. */
  turnEffort?: Effort;
  promptCaching: boolean;
  /**
   * What each token class costs relative to a fresh input token (INV-772): a goal's budget is
   * kept in "input-token equivalents", so a cache read that is billed at a tenth counts a
   * tenth. Absent means the defaults in goal-mode.ts, which are conservative.
   */
  tokenWeights?: { input: number; cacheRead: number; cacheWrite: number; output: number };
  /**
   * The endpoint caches a repeated prefix on its own, with no markers sent. Billing shows
   * it as cache reads all the same; what differs is only that `promptCaching` stays false
   * so no cache_control breakpoints go out. Reported as having caching, because it does.
   */
  implicitCaching?: boolean;

  /**
   * How the key is presented. Third-party endpoints generally want
   * `Authorization: Bearer`; Anthropic wants `x-api-key`.
   */
  auth: "x-api-key" | "bearer";
  /** Env var holding the credential. */
  keyEnv: string;
  /**
   * Which protocol the endpoint speaks. Absent means the Anthropic Messages API.
   * "openai" routes through the translation in openai-wire.ts, which is what lets
   * OpenAI, OpenRouter and SiliconFlow sit in the same catalog as everyone else.
   */
  wire?: "anthropic" | "openai";
  nonStrictTools?: boolean;
  /**
   * The header in which the endpoint asks for the conversation's session id (INV-2325): OpenCode Go's
   * `x-opencode-session`. Absent everywhere else, so no other vendor is told which conversation a
   * request belongs to.
   */
  sessionHeader?: string;
}

const ANTHROPIC: ProviderProfile = {
  label: "Anthropic",
  model: "claude-opus-5",
  maxTokens: 64_000,
  vision: true,
  adaptiveThinking: true,
  effort: true,
  turnEffort: "high",
  promptCaching: true,
  auth: "x-api-key",
  keyEnv: "ANTHROPIC_API_KEY",
};

/**
 * Which MiniMax models can actually see an image.
 *
 * Vision is a property of the model, not the endpoint, and models on this
 * endpoint differ: M3 read a real 1280x800 WebP screenshot back correctly, while
 * M2 accepted the same image and answered "I'm unable to view the image". Both
 * returned 200. Anything not listed here is assumed blind, because that is the
 * assumption whose failure is visible.
 */
// M3.1-Flash measured 2026-10-25 (INV-1353): a PNG was read and named ("Red"). WebP it refuses
// outright with "image: unknown format", which is handled in turn.ts, not here.
// M4 and DeepSeek-Flash also take images in the Anthropic Messages API. Preserve the spelling sent on the wire.
const MINIMAX_VISION_MODELS = new Set(["minimax-m3", "minimax-m3.1-flash", "minimax-m4", "minimax-m4-highspeed", "deepseek-flash"]);

const MINIMAX: ProviderProfile = {
  label: "MiniMax",
  baseUrl: "https://api.minimaxi.com/anthropic",
  model: "MiniMax-M3",
  // M3 list prices: input $0.6/M, cache hit $0.06/M, output $2.4/M (2026-09).
  tokenWeights: { input: 1, cacheRead: 0.1, cacheWrite: 1, output: 4 },
  // Thinking counts against the cap, so a tight budget yields an empty response
  // with stop_reason max_tokens rather than an answer.
  maxTokens: 32_000,
  // Deliberately unset — but no longer for lack of a number. Measured 2026-09-01:
  // 756k input accepted, ~1.08M refused — the window is 1M (vendor pricing page
  // agrees). Declared, policyForModel would trigger at ~650k, which crosses the
  // >512k input tier where every price doubles; the operator sets the trigger with
  // AGENTBOX_COMPACT_AT_TOKENS instead, below that boundary on purpose.
  vision: true,
  // Adaptive thinking is accepted and not implemented, so it is not sent.
  adaptiveThinking: false,
  // M3.1-Flash implements output_config.effort (INV-1612). Omitting the field leaves the
  // vendor default, which is max. Thinking still counts against maxTokens.
  effort: true,
  // False means "send no cache_control breakpoints", and that stays right — but not
  // because the endpoint cannot cache. Measured 2026-09-01: caching is *implicit*.
  // A repeated 88k prefix with a new tail came back input_tokens=113,
  // cache_read_input_tokens=88064, no markers sent; explicit markers are accepted
  // and add nothing. Cache reads bill at ~20% of input, cache writes at nothing, so
  // prefix stability is worth real money here — the earlier belief that this
  // provider had no caching (and that it mooted the prefix-stability audit) was
  // wrong and is withdrawn.
  promptCaching: false,
  implicitCaching: true,
  auth: "bearer",
  keyEnv: "MINIMAX_CODE_CN_API_KEY",
};

/**
 * Other vendors' Anthropic-compatible endpoints.
 *
 * Each is the vendor's own documented compatibility endpoint, not a proxy. All the
 * capability flags start false for the same reason MiniMax's do: a compatible endpoint
 * accepts what it does not implement and returns 200, so a wrong "yes" fails silently
 * while a wrong "no" merely costs a feature and says so. `AGENTBOX_VISION=1` opts a
 * capable model in without a code change.
 */
const KIMI: ProviderProfile = {
  label: "Kimi",
  baseUrl: "https://api.moonshot.cn/anthropic",
  model: "kimi-k2-turbo-preview",
  maxTokens: 32_000,
  vision: false,
  adaptiveThinking: false,
  effort: false,
  promptCaching: false,
  auth: "bearer",
  keyEnv: "MOONSHOT_API_KEY",
};

const GLM: ProviderProfile = {
  label: "GLM",
  baseUrl: "https://open.bigmodel.cn/api/anthropic",
  model: "glm-4.6",
  maxTokens: 32_000,
  vision: false,
  adaptiveThinking: false,
  effort: false,
  promptCaching: false,
  auth: "bearer",
  keyEnv: "ZHIPU_API_KEY",
};

/**
 * The vendors whose Chinese and global sites are different endpoints with separate
 * accounts and keys: same models, same wire, different base URL. Split into two
 * presets rather than a toggle because a key from one site is invalid on the other,
 * and a toggle that silently invalidates the saved key is a support ticket.
 */
const MINIMAX_GLOBAL: ProviderProfile = {
  ...MINIMAX,
  label: "MiniMax (global)",
  baseUrl: "https://api.minimax.io/anthropic",
  keyEnv: "MINIMAX_CODE_GLOBAL_API_KEY",
};

const GLM_GLOBAL: ProviderProfile = {
  ...GLM,
  label: "GLM (global · Z.ai)",
  baseUrl: "https://api.z.ai/api/anthropic",
  keyEnv: "ZHIPU_GLOBAL_API_KEY",
};

const KIMI_GLOBAL: ProviderProfile = {
  ...KIMI,
  label: "Kimi (global)",
  baseUrl: "https://api.moonshot.ai/anthropic",
  keyEnv: "MOONSHOT_GLOBAL_API_KEY",
};

/**
 * OpenAI-wire vendors, through the translation in openai-wire.ts.
 *
 * OpenAI's own models can see images, so vision is on there — the wire carries them
 * as data URLs. The aggregators default it off because what the key reaches depends
 * on which model is typed into the box; `AGENTBOX_VISION=1` opts in.
 */
const OPENAI: ProviderProfile = {
  label: "OpenAI",
  baseUrl: "https://api.openai.com/v1",
  model: "gpt-5.1",
  maxTokens: 16_000,
  vision: true,
  adaptiveThinking: false,
  effort: false,
  promptCaching: false,
  auth: "bearer",
  keyEnv: "OPENAI_API_KEY",
  wire: "openai",
};

const OPENROUTER: ProviderProfile = {
  label: "OpenRouter",
  baseUrl: "https://openrouter.ai/api/v1",
  model: "openai/gpt-5.1",
  maxTokens: 16_000,
  vision: false,
  adaptiveThinking: false,
  effort: false,
  promptCaching: false,
  auth: "bearer",
  keyEnv: "OPENROUTER_API_KEY",
  wire: "openai",
};

const SILICONFLOW: ProviderProfile = {
  label: "SiliconFlow (China)",
  baseUrl: "https://api.siliconflow.cn/v1",
  model: "deepseek-ai/DeepSeek-V3.2-Exp",
  maxTokens: 16_000,
  vision: false,
  adaptiveThinking: false,
  effort: false,
  promptCaching: false,
  auth: "bearer",
  keyEnv: "SILICONFLOW_API_KEY",
  wire: "openai",
};

const SILICONFLOW_GLOBAL: ProviderProfile = {
  ...SILICONFLOW,
  label: "SiliconFlow (global)",
  baseUrl: "https://api.siliconflow.com/v1",
  keyEnv: "SILICONFLOW_GLOBAL_API_KEY",
};

/**
 * OpenCode Go (INV-2325): one subscription, many vendors' models, on its own Anthropic-compatible
 * address. Go watches its traffic for clients that are not coding agents, and asks each one to
 * name itself in its User-Agent (every client here does) and to send a stable session id per
 * conversation, which only this profile sends. The `-free` models answer OpenCode alone and are
 * left out. Every capability starts off, as for every compatible endpoint, until measured.
 */
const OPENCODE_GO: ProviderProfile = {
  label: "OpenCode Go",
  baseUrl: "https://opencode.ai/inference/go/anthropic",
  model: "deepseek-v4.1-flash",
  maxTokens: 32_000,
  vision: false,
  adaptiveThinking: false,
  effort: false,
  promptCaching: false,
  auth: "bearer",
  keyEnv: "OPENCODE_API_KEY",
  sessionHeader: "x-opencode-session",
};

export { PRESET_MODELS } from "./preset-models.ts";

/** A generic Anthropic-compatible endpoint, configured entirely by env. */
function compatible(): ProviderProfile {
  const truthy = (value: string | undefined) =>
    value === "1" || value?.toLowerCase() === "true";

  return {
    label: process.env.AGENTBOX_PROVIDER_LABEL ?? "custom",
    baseUrl: process.env.AGENTBOX_BASE_URL,
    model: "unknown",
    maxTokens: envNumber("AGENTBOX_MAX_TOKENS", 32_000),
    // Zero as the fallback means "not stated", which is what an absent variable means here — and
    // now also what an unreadable one means, instead of NaN.
    ...(envNumber("AGENTBOX_CONTEXT_WINDOW", 0) > 0
      ? { contextWindow: envNumber("AGENTBOX_CONTEXT_WINDOW", 0) }
      : {}),
    // Default every optional capability off: a wrong "yes" fails silently,
    // a wrong "no" merely costs a feature and says so.
    vision: truthy(process.env.AGENTBOX_VISION),
    adaptiveThinking: truthy(process.env.AGENTBOX_THINKING),
    effort: truthy(process.env.AGENTBOX_EFFORT),
    promptCaching: truthy(process.env.AGENTBOX_CACHING),
    auth: process.env.AGENTBOX_AUTH === "x-api-key" ? "x-api-key" : "bearer",
    keyEnv: process.env.AGENTBOX_KEY_ENV ?? "AGENTBOX_API_KEY",
    ...(process.env.AGENTBOX_WIRE?.trim().toLowerCase() === "openai"
      ? { wire: "openai" as const }
      : process.env.AGENTBOX_WIRE?.trim().toLowerCase() === "anthropic"
        ? { wire: "anthropic" as const }
        : {}),
  };
}

export function providerForCustomSlot(slot: CustomModelSlot): ProviderProfile {
  if (!slot.baseUrl) throw new Error("The selected Custom model slot has no endpoint.");
  return {
    ...(slot.nonStrictTools && slot.wire === "openai" ? { nonStrictTools: true } : {}),
    label: "custom", customModelSlot: slot.name, model: slot.model ?? "unknown", baseUrl: slot.baseUrl,
    wire: slot.wire ?? "anthropic", keyEnv: customSlotKeyRef(slot.name), auth: slot.auth ?? "bearer",
    maxTokens: slot.maxTokens ?? 32000, ...(slot.contextWindow ? { contextWindow: slot.contextWindow } : {}),
    ...(slot.compactAtTokens ? { compactAtTokens: slot.compactAtTokens } : {}),
    vision: slot.vision ?? false, effort: slot.effort ?? false, adaptiveThinking: slot.adaptiveThinking ?? false, promptCaching: slot.promptCaching ?? false,
  };
}

const PRESETS: Record<string, () => ProviderProfile> = {
  anthropic: () => ({ ...ANTHROPIC }),
  minimax: () => ({ ...MINIMAX, label: "MiniMax (China)" }),
  "minimax-global": () => ({ ...MINIMAX_GLOBAL }),
  deepseek: () => ({ ...DEEPSEEK }),
  kimi: () => ({ ...KIMI, label: "Kimi (China)" }),
  "kimi-global": () => ({ ...KIMI_GLOBAL }),
  glm: () => ({ ...GLM, label: "GLM (China)" }),
  "glm-global": () => ({ ...GLM_GLOBAL }),
  openai: () => ({ ...OPENAI }),
  openrouter: () => ({ ...OPENROUTER }),
  siliconflow: () => ({ ...SILICONFLOW }),
  "siliconflow-global": () => ({ ...SILICONFLOW_GLOBAL }),
  "opencode-go": () => ({ ...OPENCODE_GO }),
  custom: compatible,
  compatible,
};

export function providerNames(): string[] {
  return [
    "anthropic",
    "minimax",
    "minimax-global",
    "deepseek",
    "kimi",
    "kimi-global",
    "glm",
    "glm-global",
    "openai",
    "openrouter",
    "siliconflow",
    "siliconflow-global",
    "opencode-go",
    "custom",
  ];
}

export function resolveProviderPreset(name: string): ProviderProfile | undefined {
  if (!Object.hasOwn(PRESETS, name)) return undefined;
  const p = PRESETS[name]!();
  if (name !== "custom" && name !== "compatible") {
    p.catalogPreset = name;
    applyLimits(p);
  }
  return p;
}

// Select only by the original built-in route. A custom label never identifies a preset.
function applyLimits(p: ProviderProfile) {
  if (!p.catalogPreset) return;
  const budget = appliedBudget(p.catalogPreset, p.model);
  if (budget?.contextWindow && p.windowSource !== "configured") {
    p.contextWindow = budget.contextWindow;
    p.windowSource = "configured";
  }
  if (budget?.compactAtTokens) p.compactAtTokens = budget.compactAtTokens;
  if (budget?.maxTokens && !process.env.AGENTBOX_MAX_TOKENS) {
    p.uncappedOutput ??= p.maxTokens;
    p.maxTokens = budget.maxTokens;
  }
  const limits = snapshot.find(([name, , id]) => name === p.catalogPreset && id === p.model)?.[3];
  if (!limits) return;
  if (!p.contextWindow) {
    p.contextWindow = "input" in limits ? Math.min(limits.context, limits.input) : limits.context;
    p.windowSource = "snapshot";
  }
  if (p.maxTokens > limits.output) {
    p.uncappedOutput ??= p.maxTokens;
    p.maxTokens = limits.output;
  }
}

function resetLimits(p: ProviderProfile) {
  if (p.catalogPreset || !p.customModelSlot) delete p.compactAtTokens;
  delete p.windowSource;
  delete p.contextWindow;
  if (p.uncappedOutput !== undefined) p.maxTokens = p.uncappedOutput;
  delete p.uncappedOutput;
}

/**
 * The profile a host runs on when its caller names none: the Anthropic preset as written (INV-3006).
 *
 * Not `resolveProvider()`, which picks the first preset with a key in the environment. Every caller
 * that serves a person resolves its own provider and passes it in, so this default is reached only
 * by tests and test kits, and there a choice made from the shell's keys made a result depend on
 * where it ran: with a DeepSeek or MiniMax key exported a test ran without prompt caching, the
 * host's context moved into the newest message, and a scripted model answered differently.
 */
export function fixedProvider(): ProviderProfile {
  return resolveProviderPreset("anthropic")!;
}

/**
 * Resolves the provider from a name, the environment, or a configured default.
 *
 * Precedence: the explicit name (a flag), then `AGENTBOX_PROVIDER`, then the config
 * file's default. The config sits under the environment for the same reason the
 * environment sits under the flag — the more deliberate, more recent choice wins.
 *
 * `AGENTBOX_MODEL` overrides the preset's model, so a different model on the same
 * endpoint does not need a new preset.
 */
export function resolveProvider(name?: string, configuredDefault?: string, defaultWindow = true): ProviderProfile {
  const requested = (name ?? process.env.AGENTBOX_PROVIDER ?? configuredDefault ?? "").toLowerCase();

  // A bare base URL with no provider named is unambiguous enough to act on.
  const chosen = requested || (process.env.AGENTBOX_BASE_URL
    ? "custom"
    : providerNames().find(name => name !== "custom" && hasCredential(PRESETS[name]!())) ?? "anthropic");

  // A saved slot is one tuple. Do not pair its credential with the legacy environment URL, or vice versa.
  const slot = (chosen === "custom" || chosen === "compatible") ? appliedCustomSlot() : undefined;
  if (slot) {
    const profile = providerForCustomSlot(slot);
    if (configCredentialSource("AGENTBOX_MODEL") === "environment") selectModel(profile, process.env.AGENTBOX_MODEL!);
    return profile;
  }

  const profile = resolveProviderPreset(chosen);
  if (!profile) {
    throw new Error(
      `Unknown provider "${chosen}". Known: ${providerNames().join(", ")}.`
    );
  }

  const endpoint = process.env.AGENTBOX_BASE_URL || profile.baseUrl;
  const model = deepseekModel(profile, process.env.AGENTBOX_MODEL || profile.model, endpoint);
  if (model !== profile.model || endpoint !== profile.baseUrl) resetLimits(profile);
  if (endpoint !== profile.baseUrl) delete profile.catalogPreset;
  profile.model = model;
  const window = envNumber("AGENTBOX_CONTEXT_WINDOW", 0);
  if (defaultWindow && Number.isSafeInteger(window) && window > 0) {
    profile.contextWindow = window;
    profile.windowSource = "configured";
  }
  if (process.env.AGENTBOX_BASE_URL) profile.baseUrl = process.env.AGENTBOX_BASE_URL;

  /**
   * Which variable holds the credential, overridable for any provider and not just `custom`.
   *
   * This is what makes the model relay work without a second provider table. Behind a relay the
   * endpoint and the credential change — to the relay's address and the box's own relay token — while
   * the *model* and everything derived from it stay whatever the tenant was issued. Before this,
   * pointing a box at a relay forced the `custom` preset, which silently switched vision, caching and
   * thinking off and produced an agent that could not see its own screen.
   */
  if (process.env.AGENTBOX_KEY_ENV) profile.keyEnv = process.env.AGENTBOX_KEY_ENV;
  withInstallationOverrides(profile, chosen);
  if (chosen === "custom" || chosen === "compatible") applyDefaultToolMode(profile);
  return profile;
}

/**
 * The overrides that hold whichever provider runs: the output ceiling and the vision opt-in. Applied to
 * the installation default and to every other preset an agent, a Settings test or a fallback picks
 * (INV-2084). `AGENTBOX_MODEL` and `AGENTBOX_BASE_URL` are not here: they name the default's model and
 * endpoint, and on another provider they are wrong (INV-2060).
 */
function withInstallationOverrides(profile: ProviderProfile, provider = profile.catalogPreset): ProviderProfile {
  // Keeps the profile's own value when the variable is absent or unreadable, rather than
  // overwriting a working setting with NaN.
  profile.maxTokens = envNumber("AGENTBOX_MAX_TOKENS", profile.uncappedOutput ?? profile.maxTokens);
  delete profile.uncappedOutput;
  applyLimits(profile);

  applyVisionOverride(profile, provider);
  return profile;
}

function applyVisionOverride(profile: ProviderProfile, provider?: string) {
  if (provider === "minimax" || provider === "minimax-global") profile.vision = MINIMAX_VISION_MODELS.has(profile.model.toLowerCase());
  profile.vision = resolveEffectiveVision(profile.vision, provider, profile.customModelSlot, process.env.AGENTBOX_VISION, configCredentialSource("AGENTBOX_VISION"));
}

/**
 * The provider an agent runs on: its own override, or the installation default.
 *
 * Pure and separate from client-building so the decision is testable without a
 * credential in the environment. Returns the fallback object itself (not a copy) when
 * there is no override, so callers can reuse the default client; a real override is a
 * fresh profile with the model applied.
 */
export function effectiveProviderFor(
  override: { provider?: string; model?: string },
  fallback: ProviderProfile
): ProviderProfile {
  if (
    (override.provider === undefined || override.provider === "") &&
    (override.model === undefined || override.model === "")
  ) {
    return fallback;
  }
  const profile =
    override.provider !== undefined && override.provider !== ""
      ? { ...providerForChoice(override.provider, fallback) }
      : { ...fallback };
  if (override.model) selectModel(profile, override.model);
  return profile;
}

function applyDefaultToolMode(profile: ProviderProfile) {
  const slot = agentSlot("default");
  if (slot && slot.model === profile.model && slot.baseUrl === profile.baseUrl && (!slot.wire || slot.wire === profile.wire)) {
    if (slot.contextWindow && !profile.contextWindow) {
      profile.contextWindow = slot.contextWindow;
      profile.windowSource = "configured";
    }
    if (slot.compactAtTokens) profile.compactAtTokens = slot.compactAtTokens;
    if (slot.maxTokens) {
      profile.uncappedOutput = profile.maxTokens;
      profile.maxTokens = envNumber("AGENTBOX_MAX_TOKENS", slot.maxTokens);
    }
  }
  if (slot?.nonStrictTools && slot.wire === "openai" && profile.wire === slot.wire &&
      profile.baseUrl === slot.baseUrl && profile.model === slot.model) profile.nonStrictTools = true;
}

function selectModel(profile: ProviderProfile, chosen: string) {
  const model = deepseekModel(profile, chosen);
  if (profile.model === model) return;
  resetLimits(profile);
  delete profile.nonStrictTools;
  profile.model = model;
  if (profile.catalogPreset) applyVisionOverride(profile, profile.catalogPreset);
  applyLimits(profile);
}

export function providerForChoice(name: string, active: ProviderProfile): ProviderProfile {
  const selection = agentSlotName(name);
  if (selection !== undefined) {
    const slot = agentSlot(selection);
    if ((slot?.name ?? selection) !== "default") {
      if (!slot) throw new Error("The selected Custom configuration is unavailable.");
      return providerForCustomSlot(slot);
    }
    const profile = compatible();
    if (slot?.baseUrl && configCredentialSource("AGENTBOX_BASE_URL") !== "environment") profile.baseUrl = slot.baseUrl;
    if (slot?.wire && configCredentialSource("AGENTBOX_WIRE") !== "environment") profile.wire = slot.wire;
    if (configCredentialSource("AGENTBOX_MODEL") === "environment") selectModel(profile, process.env.AGENTBOX_MODEL!);
    else if (slot?.model) profile.model = slot.model;
    else if (!active.customModelSlot && profile.label === active.label && profile.baseUrl === active.baseUrl) profile.model = active.model;
    applyDefaultToolMode(profile);
    return profile;
  }
  const preset = resolveProviderPreset(name.toLowerCase());
  if (!preset) return resolveProvider(name);
  if (preset.label === active.label) return active;
  const savedModel = appliedProviderSettings(preset.catalogPreset)?.model;
  if (savedModel) selectModel(preset, savedModel);
  // Not AGENTBOX_KEY_ENV: it names the default's (often a relay's) credential, which must never reach another provider's endpoint.
  return withInstallationOverrides(preset);
}

export class MissingCredentialError extends Error {
  constructor(profile: ProviderProfile) {
    super(
      `No credential for ${profile.label}: set ${profile.keyEnv}.` +
        (profile.keyEnv === "ANTHROPIC_API_KEY"
          ? " Or run `ant auth login`."
          : "")
    );
    this.name = "MissingCredentialError";
  }
}

/**
 * A profile the web command can always start on, when the saved one has no credential yet.
 *
 * `clientFor` refuses a keyless non-Anthropic profile, which at startup exits the server
 * — and under the desktop shell that is a crash dialog over a config file only a text
 * editor can fix. First-party Anthropic is the one profile whose client constructs
 * without a key (the SDK defers authentication to request time), so a page without a
 * working model can still open, show the setup card's "paste a key" step, and swap the
 * live runtime over on the save that has one (INV-1268). The warning names the variable
 * the operator is missing, because the degraded state is otherwise silent.
 */
export function keylessStart(
  profile: ProviderProfile,
  warn: (line: string) => void
): ProviderProfile {
  if (hasCredential(profile)) return profile;
  warn(
    `no ${profile.keyEnv} for ${profile.label} — starting without a model; paste a key in Settings → Model`
  );
  return resolveProvider("anthropic");
}

/**
 * Builds a client for the profile, with an explicit key when the caller has one.
 *
 * The credential is passed in the header the endpoint expects, and the other one
 * is explicitly nulled: the SDK would otherwise pick `ANTHROPIC_API_KEY` up from
 * the environment and send both, which the API rejects.
 *
 * An OpenAI-wire profile gets the translation client instead. The cast is
 * load-bearing: OpenAIWireClient implements exactly the surface this codebase uses
 * (messages.create, messages.stream with streamEvent/text/finalMessage), which its
 * tests hold true, and threading a structural type through every signature would
 * cost every reader more than this one comment.
 */
function clientFor(
  profile: ProviderProfile,
  key: string | undefined,
  options?: { maxRetries?: number; timeout?: number },
  authorize?: () => void,
): Anthropic {
  // Past the account's rest (INV-1577): an account out of usage is not called again until it may be back.
  return gateClient(withRedaction(withRequestHeaders(profile.promptCaching ? markingClient(wireClientFor(profile, key, options)) : wireClientFor(profile, key, options), profile, authorize)), accountOf(profile, key), profile.label);
}

/** What every request says it is, unless Settings names something else (INV-2325). */
export function defaultUserAgent(): string {
  return `LumenBox/${buildInfo().version}`;
}

/** Why a User-Agent would not do, or undefined: printable ASCII on one line, at most 200 characters. */
export function userAgentProblem(value: string): "too-long" | "not-ascii" | undefined {
  if (value.length > 200) return "too-long";
  if (!/^[\x20-\x7e]+$/.test(value)) return "not-ascii";
  return undefined;
}

/** The User-Agent in force now: shell env wins, then the profile's saved override or global default, else LumenBox's own. */
export function clientUserAgent(profile?: ProviderProfile): string {
  const saved = resolveEffectiveProfileEnv("userAgent", profile?.catalogPreset, profile?.customModelSlot, process.env.AGENTBOX_USER_AGENT, configCredentialSource("AGENTBOX_USER_AGENT"))?.trim() ?? "";
  return saved !== "" && userAgentProblem(saved) === undefined ? saved : defaultUserAgent();
}

/**
 * The headers every request carries (INV-2325), added per request rather than once at construction:
 * the default client lives as long as the server, and a User-Agent saved in Settings must reach it.
 * The SDK would otherwise name itself (`Anthropic/JS …`), which OpenCode Go refuses to take for a
 * coding agent. The session id goes only to a profile that asks for one, under its own header; a
 * request outside any conversation gets the installation's background session.
 */
function withRequestHeaders(client: Anthropic, profile: ProviderProfile, authorize?: () => void): Anthropic {
  const messages = client.messages as unknown as Record<string, unknown>;
  for (const method of ["create", "stream"] as const) {
    const original = messages[method];
    if (typeof original !== "function") continue;
    const bound = (original as (...args: unknown[]) => unknown).bind(messages);
    messages[method] = (params: unknown, options?: { headers?: Record<string, string> } & Record<string, unknown>, ...rest: unknown[]) => {
      authorize?.();
      const headers: Record<string, string> = { "User-Agent": clientUserAgent(profile) };
      if (profile.sessionHeader !== undefined) headers[profile.sessionHeader] = modelSessionId(process.env.AGENTBOX_HOME ?? "");
      return bound(params, { ...options, headers: { ...headers, ...options?.headers } }, ...rest);
    };
  }
  return client;
}

/**
 * Every request leaves with the vault's values replaced (INV-1186). Here and not at each call site
 * because there are many (the turn, the summary, the memory selector and extractor, the reviewers)
 * and one that forgot would be the leak. Only `system` and `messages` are rewritten, structurally
 * (secret-redaction.ts): tool schemas are ours, and ids and signed blocks must reach the provider
 * byte-for-byte. The same history redacts to the same bytes, so the prefix cache still holds.
 */
export function withRedaction(client: Anthropic): Anthropic {
  const messages = client.messages as unknown as Record<string, unknown>;
  for (const method of ["create", "stream"] as const) {
    const original = messages[method];
    if (typeof original !== "function") continue;
    const bound = (original as (...args: unknown[]) => unknown).bind(messages);
    messages[method] = (params: unknown, ...rest: unknown[]) => {
      const clean = redactParams(params);
      inspectParameters(clean);
      return bound(clean, ...rest);
    };
  }
  return client;
}

function redactParams(params: unknown): unknown {
  const redactor = currentRedactor();
  if (redactor.empty || typeof params !== "object" || params === null) return params;
  const request = params as { system?: unknown; messages?: unknown };
  return {
    ...request,
    ...(request.system !== undefined ? { system: redactor.deep(request.system) } : {}),
    ...(request.messages !== undefined ? { messages: redactor.deep(request.messages) } : {}),
  };
}

function wireClientFor(
  profile: ProviderProfile,
  key: string | undefined,
  options?: { maxRetries?: number; timeout?: number }
): Anthropic {
  if (profile.wire === "openai") {
    if (!key) throw new MissingCredentialError(profile);
    if (!profile.baseUrl) throw new Error(`${profile.label}: no base URL configured.`);
    return new OpenAIWireClient({ baseURL: profile.baseUrl, key, auth: profile.auth,
      nonStrictModel: profile.nonStrictTools ? profile.model : undefined }) as unknown as Anthropic;
  }

  // First-party Anthropic can also authenticate from an `ant auth login` profile,
  // so a missing env var is not necessarily an error there.
  if (!key && profile.keyEnv !== "ANTHROPIC_API_KEY") {
    throw new MissingCredentialError(profile);
  }

  // The host's transient policy is the only retry layer (INV-811). The SDK retries twice by default,
  // unseen: no `retrying` event, no ledger line, no Retry-After floor, and multiplied by the host's own
  // attempts. A caller that wants SDK retries says so, with the reason.
  const maxRetries = options?.maxRetries ?? 0;
  const defaultHeaders = { "anthropic-version": ANTHROPIC_API_VERSION };
  const endpoint = { fetch: modelFetch, baseURL: profile.baseUrl && anthropicBaseUrl(profile.baseUrl) }; // no second /v1 (INV-2967)
  if (profile.auth === "bearer") {
    return new Anthropic({
      ...endpoint,
      authToken: key,
      apiKey: null,
      ...options,
      maxRetries,
      defaultHeaders,
    });
  }

  return new Anthropic({
    ...endpoint,
    ...(key ? { apiKey: key } : {}),
    ...options,
    maxRetries,
    defaultHeaders,
  });
}

/**
 * The Messages API version every client speaks (INV-1439). SDK 1.x sends 2026-10-21 by default;
 * the compatible endpoints we ship presets for (MiniMax, DeepSeek, Kimi, GLM…) implement the
 * 2023-06-01 shape, and on it `temperature` and the old message roles behave as they did. Moving
 * this is a decision of its own, tried against every preset, not a side effect of an SDK bump.
 */
export const ANTHROPIC_API_VERSION = "2023-06-01";

export function createClient(profile: ProviderProfile, authorize?: () => void): Anthropic {
  const key = providerApiKey(profile.keyEnv);
  return clientFor(profile, key, undefined, authorize && (() => {
    authorize();
    if (providerApiKey(profile.keyEnv) !== key) throw new Error("Worker credential changed. Return this work to its owner.");
  }));
}

/** Whether a preset has a key to call it with (INV-1578): a fallback without one is no fallback. */
export function hasCredential(profile: ProviderProfile): boolean {
  return credentialSet(profile.keyEnv);
}

/** The account a profile's client speaks for (INV-1577), for asking whether it rests. */
export function accountFor(profile: ProviderProfile): string {
  return accountOf(profile, providerApiKey(profile.keyEnv));
}

/**
 * The client to reach a summary profile through, resolved *with* the profile.
 *
 * The 2026-08-29 review's finding: summarisation resolved a profile that could name a
 * different provider, then called it through the primary client — wrong endpoint,
 * wrong credential the day `AGENTBOX_SUMMARY_PROVIDER` points at another company.
 * Latent on the default MiniMax, where no cheaper mapping exists and the profile is
 * the agent's own; live the moment anyone configures the split. The same divergence
 * existed at all three cheap-call sites (compaction, memory extraction, selection),
 * which is why this resolves both halves in one place and the call sites can no
 * longer drift apart. Cached per endpoint, minted on first divergent use — which for
 * the Rememberer is orchestrator construction, so a misconfigured split fails at
 * startup rather than mid-compaction.
 */
const summaryClients = new Map<string, Anthropic>();

export function summaryRuntimeFor(
  primary: ProviderProfile,
  primaryClient: Anthropic
): { client: Anthropic; profile: ProviderProfile } {
  if (pinnedModelRoute(primaryClient)) return { client: primaryClient, profile: primary };
  const profile = resolveSummaryProvider(primary);
  const sameWire =
    profile.label === primary.label &&
    profile.baseUrl === primary.baseUrl &&
    profile.keyEnv === primary.keyEnv;
  if (sameWire) return { client: primaryClient, profile };
  const key = `${profile.label}|${profile.baseUrl ?? ""}|${profile.keyEnv}`;
  let client = summaryClients.get(key);
  if (client === undefined) {
    client = createClient(profile);
    summaryClients.set(key, client);
  }
  return { client, profile };
}

/**
 * One real round trip, so a key is known good before it is saved.
 *
 * A cheap actual request rather than a HEAD or a models listing, because compatible
 * endpoints differ in everything except the messages route itself — the only thing a
 * probe of anything else proves is that the vendor has a load balancer. The failure
 * message is passed through as the vendor wrote it: "invalid api key" from the horse's
 * mouth beats any paraphrase.
 */
export async function testProvider(
  profile: ProviderProfile,
  keyOverride?: string,
  options: { toolCall?: boolean } = {}
): Promise<{ ok: true; latencyMs: number; model: string }> {
  const key = keyOverride ?? providerApiKey(profile.keyEnv);
  const client = clientFor(profile, key, { maxRetries: 0, timeout: 20_000 });

  const started = Date.now();
  // unmetered: a connectivity probe an operator runs by hand, capped at 16 tokens, and not
  // attributable to any agent or piece of work. Metering it would put a row with no owner into
  // a ledger whose whole purpose is attribution.
  const response = await client.messages.create({
    model: profile.model,
    max_tokens: 16,
    ...thinkingConfig(profile),
    messages: [{ role: "user", content: "Reply with the single word: ok" }],
  });
  // Where the wire protocol is a choice (the custom provider), the plain answer above does not
  // prove it: one streamed tool call has to bring its argument back as well (INV-2963). The plain
  // request goes first so a wrong key or address still fails in the vendor's own words.
  if (options.toolCall === true) await toolRoundTrip(client, profile.model);
  return { ok: true, latencyMs: Date.now() - started, model: response.model };
}

/** One streamed call of the probe tool, read the way a turn reads it (wire-probe.ts). Unmetered, like the test it belongs to. */
async function toolRoundTrip(client: Anthropic, model: string): Promise<void> {
  judgeProbe(await client.messages.stream(probeRequest(model)).finalMessage());
}

/** One line describing what is configured, and what it costs. */
/**
 * The model that writes summaries, which should not be the agent's own.
 *
 * Summarising is a cheap, mechanical, long-input job, and paying the agent's model to do it is
 * wrong twice: it costs the most per token of anything in the system, and it blocks the turn.
 * Measured on this box, one summarisation of a real 26,000-token history took 30 seconds on the
 * agent's own model — 30 seconds of a user watching nothing happen.
 *
 * So a separate profile, chosen in this order:
 *
 *   1. `AGENTBOX_SUMMARY_PROVIDER` / `AGENTBOX_SUMMARY_MODEL` — an explicit choice wins.
 *   2. The agent's own provider with a cheaper model, when one is named for it.
 *   3. The agent's own profile unchanged, which is what happens today.
 *
 * Falling back to the agent's own model rather than refusing matters: a deployment that has one
 * credential must still be able to compact. Better slow than stuck.
 *
 * Deliberately not a hardcoded third-party model. Reaching for a different vendor's cheap model
 * would mean a second credential nobody configured, and a summariser that fails closed on a system
 * that was working.
 */
const CHEAPER_MODEL_FOR: Record<string, string | undefined> = {
  // Same endpoint, same key, smaller model. Only listed where the smaller model is known to accept
  // the same request shape — a summarising call is plain text in, plain text out, so vision and
  // thinking do not matter here.
  anthropic: "claude-haiku-4-5",
};

export function resolveSummaryProvider(agentProfile: ProviderProfile): ProviderProfile {
  const named = process.env.AGENTBOX_SUMMARY_PROVIDER;
  if (named !== undefined && named.trim() !== "") {
    const profile = resolveProvider(named, undefined, false);
    if (process.env.AGENTBOX_SUMMARY_MODEL) selectModel(profile, process.env.AGENTBOX_SUMMARY_MODEL);
    return profile;
  }

  const profile: ProviderProfile = { ...agentProfile };
  const summaryModel = resolveEffectiveProfileEnv("summaryModel", agentProfile.catalogPreset, agentProfile.customModelSlot, process.env.AGENTBOX_SUMMARY_MODEL, configCredentialSource("AGENTBOX_SUMMARY_MODEL"));
  if (summaryModel) { selectModel(profile, summaryModel); return profile; }

  const cheaper = CHEAPER_MODEL_FOR[agentProfile.label.toLowerCase()];
  if (cheaper !== undefined) {
    selectModel(profile, cheaper);
    // The cheaper model is used for one plain-text call. Capabilities it may not share with the
    // agent's model are switched off rather than assumed, since a summarising request that carries
    // a field the model rejects fails the compaction it was meant to perform.
    profile.adaptiveThinking = false;
    profile.effort = false;
    profile.vision = false;
  }
  return profile;
}

/**
 * How hard this call should think (INV-1612).
 *
 * Person-facing turns and a delegate stay at medium, or at the profile's own turn effort. Summaries, memory, review, selection
 * and the other housekeeping calls stay at low. The caller's own effort, when they passed
 * one, replaces the turn default. The vendor's default when the field is omitted is max,
 * which is why a profile that implements effort always sends it.
 */
export function effortForKind(kind: UsageKind, profile?: Pick<ProviderProfile, "turnEffort">): Effort {
  return kind === "turn" || kind === "delegate" ? (profile?.turnEffort ?? "medium") : "low";
}

/** Says not to think, to a model that otherwise would. Nothing for every other profile. */
export function thinkingConfig(profile: ProviderProfile): { thinking?: { type: "disabled" } } {
  return profile.thinkingOff ? { thinking: { type: "disabled" } } : {};
}

/** `output_config.effort`, or nothing when this profile does not implement the field. */
export function effortConfig(
  profile: ProviderProfile,
  kind: UsageKind,
  override?: Effort
): { output_config?: { effort: Effort }; thinking?: { type: "disabled" } } {
  if (!profile.effort) return thinkingConfig(profile);
  return { ...thinkingConfig(profile), output_config: { effort: override ?? effortForKind(kind, profile) } };
}

export function describeProvider(profile: ProviderProfile): string {
  const missing: string[] = [];
  if (!profile.vision) missing.push("no vision (computer tool withheld)");
  if (!profile.promptCaching && !profile.implicitCaching) missing.push("no prompt caching");
  const suffix = missing.length > 0 ? ` — ${missing.join(", ")}` : "";
  return `${profile.label} ${profile.model}${profile.baseUrl ? ` at ${profile.baseUrl}` : ""}${suffix}`;
}

/** Whether a provider's credential is set, without handing out its value (INV-1528, the Supervision settings). */
export function credentialSet(keyEnv: string): boolean {
  return (providerApiKey(keyEnv) ?? "") !== "" || (keyEnv === "ANTHROPIC_API_KEY" && (process.env.ANTHROPIC_AUTH_TOKEN ?? "") !== "");
}

export function providerApiKey(keyEnv: string): string | undefined {
  return keyEnv.startsWith("custom-slot:") ? customSlotCredential(keyEnv) : process.env[keyEnv];
}

/** A provider's credential value, never for an API response (INV-1529). */
export function credentialFor(keyEnv: string): string | undefined {
  const value = providerApiKey(keyEnv) ?? (keyEnv === "ANTHROPIC_API_KEY" ? process.env.ANTHROPIC_AUTH_TOKEN : undefined);
  return value === undefined || value === "" ? undefined : value;
}

// Off unless AGENTBOX_QUOTA_REMAINS=1. The China host is the one the official FAQ names;
// the key stays in the header and is never logged. A global-only install simply has no key here.
startRemainsPolling(() => credentialFor("MINIMAX_CODE_CN_API_KEY"));
