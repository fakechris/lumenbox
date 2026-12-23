/**
 * Settings that belong in a file rather than in an environment variable.
 *
 * ~/.agentbox/config.json, next to the token and the agent directories.
 *
 * Read defensively on purpose. This file is meant to be edited by hand, so a stray
 * comma or a value someone typed as a string must not stop the UI from starting: bad
 * input falls back to the default and says so. Unknown keys are ignored, so a config
 * written by a later version still loads.
 */

import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { migrateRegionalGlobalKeys } from "./config-migrations.ts";
import { applyProviderSettings, savedModelDefaults, savedProviderSettings, type ModelDefaultSettings, type ProviderSavedSettings } from "./config-provider-settings.ts";
import { savedBudgets, type ModelBudget } from "./host/model-budget.ts";
import { pinLegacyCustom, applyCustomModelSlots, customSlotCredential, customSlotName, savedCustomSlots, type CustomModelSlot } from "./config-custom-models.ts";
import { readInvolute } from "./config-involute.ts";
import { readJsonObject, setAside, writeSnapshot } from "./snapshot-file.ts";

export interface AgentboxConfig {
  /**
   * How many recent events the web UI keeps so a page opened later still shows what
   * happened. Not a record of the run — the transcripts on disk are that — so this is
   * bounded, and every event above the limit is dropped oldest-first.
   */
  activityLimit: number;
  /**
   * The default provider preset, for when neither `--provider` nor `AGENTBOX_PROVIDER`
   * says otherwise.
   *
   * This exists because the choice used to live only in the launch command, and a
   * restart that forgot the flag silently switched to a different company's model with
   * a credential that could not work. Which provider you use is decided once, which is
   * the definition of what belongs in this file.
   */
  provider?: string;
  /** Model override, applied exactly as `--model` is — only when nothing else set one. */
  model?: string;
  /**
   * The turn's own budget (INV-1354): model calls per turn before the work goes back to the
   * person, and how many times the identical tool call may run before it is replayed instead.
   */
  turnBudget?: { calls?: number; repeats?: number };
  turnCallWarning?: number;
  /** How far the host carries one request past a turn's budget unattended (INV-1823); read and bounded by long-request.ts. */
  longWork?: { continuations?: number; activeHours?: number };
  /** How much goes into one request before the host stops carrying it: one rough choice (long-request.ts). */
  effort?: "lean" | "standard" | "open";
  /** Minutes between two things a member tells the person in one turn (Tell, INV-1853). Absent means 2; 0 lifts the wait, not the three-a-turn limit. */
  tellGapMinutes?: number;
  /** Megabytes the kept files may take (docs/05 §2.7a, host/kept-limit.ts) before the copies sent longest ago go. Absent means `KEPT_FILES_LIMIT_MB`. */ keptFilesLimitMB?: number;
  quiet?: { minutes?: number; capMinutes?: number; urgent?: string[] }; // when a message nobody asked for may go into a conversation (INV-1928); read and bounded by quiet-delivery.ts
  /** Local hour (0–23) for unattended upgrades. Leave unset for any hour on a machine that may be asleep. */
  upgradeHour?: number;
  /** Base URL for the `custom` preset, applied only when `AGENTBOX_BASE_URL` is not set. */
  baseUrl?: string;
  /** Wire protocol for the `custom` preset (`anthropic` or `openai`), applied when `AGENTBOX_WIRE` is not set (INV-2959). */
  wire?: "anthropic" | "openai";
  customModelSlot?: string;
  customModelSlots?: CustomModelSlot[];
  modelBudgets?: ModelBudget[];
  modelDefaults?: ModelDefaultSettings;
  providerSettings?: Record<string, ProviderSavedSettings>;
  /** Completed one-time config migrations (INV-3358), so removed keys are never re-migrated. */
  migrations?: string[];
  /** Maximum single-member boxes per person; absent means no limit. */
  personalBoxQuota?: number;
  /** Overrides keyed by canonical principal id. */
  personBoxQuotas?: Record<string, number>;
  departmentBoxQuotas?: Record<string, number>;
  /** When an organisation makes a member's personal box (INV-2220; absent: at activation on a cluster). */ personalBoxAt?: "activation" | "first-use" | "never";
  /** The old form of `personalBoxAt` (deprecations.ts): true is "first-use", false is "never". */ autoPersonalBox?: boolean;
  /** A `lumenbox-template/1` file an activated member's agent is made from; absent: the built-in assistant (docs/109 §3). */ memberTemplate?: string;
  /**
   * The box image to pull when this machine has none, as a full tag or digest reference.
   *
   * Absent means the release default, pinned by digest on Docker
   * Hub. The point of the field is the registry part: on a network where Docker Hub is
   * slow or unreachable, the pull can point at a mirror instead. `AGENTBOX_IMAGE` always
   * wins when set, but an app launched from Finder has no shell to export it in — this
   * file is the entrance that launch path actually has.
   */
  boxImage?: string;
  /** How many of the engine's cores the box may use, e.g. "6" (INV-1552). Unset: half the engine's, at least 2. */
  boxCpus?: string;
  /** Package mirrors for new Docker sandboxes. Absent keeps the image defaults. */
  boxRegion?: "cn" | "global";
  /** IANA timezone for new Docker sandboxes. Defaults to Asia/Shanghai in cn, UTC otherwise. */
  boxTimezone?: string;
  /**
   * Environment variables applied at startup, under the real environment: a variable
   * already set in the shell always wins. This is where an API key lives when it is not
   * exported in a profile — the file is written 0600 and stays on this machine; nothing
   * from it is placed inside the box.
   */
  env?: Record<string, string>;
  /**
   * Who may drive the agents from a chat channel, as `channel:id` strings
   * (`telegram:123456`, `feishu:ou_abc`, `dingtalk:staff1`).
   *
   * Empty or absent means nobody: a bot handle is discoverable, and "anyone who
   * finds it owns your machine" is not a default anyone chose. An unauthorised
   * sender is told their own id, which is exactly what the owner needs to add here.
   */
  channelAllow?: string[];
  /**
   * Letting an agent run commands on this machine, outside the box.
   *
   * Off unless an operator turns it on, because it is the one door through the box's
   * wall — the way an agent reaches a USB device, an AppleScript, or a `pi`/`claude`
   * CLI on the host. Enabled, every host command still pauses for approval; `cwd` is
   * the directory those commands run under, and there is no default for it because a
   * default would be this code choosing what an agent may reach on someone's machine.
   */
  hostExec?: {
    enabled?: boolean;
    cwd?: string;
    timeoutMs?: number;
    maxOutputBytes?: number;
    /**
     * The OS sandbox around each host command (INV-1344): writes only under `cwd`, the temp
     * directory and `allowWrite`; network only through the egress relay. "on" unless an
     * operator writes "off" here — the same kind of decision as `enabled`.
     */
    sandbox?: "on" | "off";
    allowWrite?: string[];
  };
  /**
   * MCP servers whose tools the agents may use, by name.
   *
   * Operator-only, and in this file rather than in any UI an agent can reach: a stdio
   * server is a process on this machine with this machine's privileges — the same class
   * of decision as `hostExec`, and not one an agent should be able to make for itself.
   * An agent is a caller of these tools, never an installer of them.
   */
  mcpServers?: Record<
    string,
    {
      command?: string;
      args?: string[];
      env?: Record<string, string>;
      url?: string;
      headers?: Record<string, string>;
      /**
       * A host-level server (INV-439): it runs on this machine with this machine's
       * privileges, or reaches something the operator maintains (a local knowledge base, a
       * personal bot). Its tools are reviewed like a host command, and its writes go through
       * the policy gate; a rule (INV-427) can let the reads through.
       */
      host?: boolean;
      /**
       * `false` for a server the operator trusts not to carry somebody else's words, so an
       * exchange that used it may still be remembered from (INV-894). Absent means it may.
       */
      pollutesMemory?: boolean;
      /** The OS sandbox around the server process (INV-1344): on unless the operator writes "off". */
      sandbox?: "on" | "off";
      /** Directories the server may write besides its own work directory and the temp directory. */
      allowWrite?: string[];
    }
  >;
  /**
   * A connector door's package pinned to another version than the catalog's (INV-813), by
   * door slug: `{ "notion": "2.6.0" }`. Operator-only, like `mcpServers`.
   */
  connectorVersions?: Record<string, string>;
  /**
   * Skill directories beyond the box's own `/home/box/work/skills`, as paths inside the
   * box, searched in this order after it (R26). The box's own directory always wins a
   * slug collision — a skill you wrote beats one you installed — and a collision is
   * reported in the skills index rather than silently resolved. What this makes
   * consumable: the four-project skill format (a directory with SKILL.md, scripts/,
   * references/) cloned anywhere in the box, without copying it into the working set.
   */
  skillRoots?: string[];
  /** Up to three provider presets to go on with when the default is out of usage (INV-1578). */
  routineModels?: Record<string, string>;
  sharedModels?: string[];
  fallbackProviders?: string[];
  /**
   * Where our agents answer questions people put to them on a work item (INV-553, docs/54).
   *
   * `url` is the Involute MCP endpoint. Each entry pairs one of our agents with the actor
   * it is over there: the `handle` a person types after `@`, and the vault secret holding
   * **that agent's own credential** — not the installation's, because an answer posted
   * with a shared token is an answer from whoever holds it (INV-550).
   *
   * `askers` is the allowlist of Involute actor ids whose questions we take. Blunt on
   * purpose for the first version: mapping their actors onto this installation's
   * principals, and then to a role and a box, is docs/54 §3.6 and its own change.
   */
  involuteEvidenceAgentId?: string;
  involute?: {
    url: string;
    agents: { agentId: string; handle: string; secretId: string; successor?: string }[];
    /**
     * Transitional (INV-575). The roster decides now: an Involute actor is linked to a
     * person as the identity `involute:<actorId>` in Settings → People, and that person's
     * role and box membership answer the question. This list is consulted only for an
     * actor nobody has linked, so an installation that set it keeps working while its
     * admin moves the ids onto people.
     */
    askers?: string[];
    /** Seconds between inbox polls. Absent means 60. */
    pollSeconds?: number;
    /**
     * How many questions one agent takes at once before it turns the next one down in
     * words (INV-554). Absent means 8. Higher is not kinder: past this the honest answer
     * is "ask me later or ask somebody else", not a place in a queue that will miss its
     * deadline quietly.
     */
    capacity?: number;
  };
  /**
   * Chats that asked for a daily digest, chatKey → local hour (0–23). Written by the
   * chat itself ("早报 8点" / "digest at 8"); in the file so the schedule survives a
   * restart, which is the whole difference between a digest and a reply.
   */
  digests?: Record<string, number>;
  /**
   * What each box is: who can reach it, and therefore what it promises.
   *
   * Keyed by container name. **Absent means `shared`**, and that default is the honest
   * one: claiming a box is private without the machinery that would make it private is
   * the exact lie this field exists to remove. A box only becomes private when somebody
   * says so, having read what that means.
   *
   * `group` names who "shared" means, for the label. Free text: this installation has no
   * group directory yet, and inventing one to hold a display string would be a schema
   * ahead of its use.
   */
  boxes?: Record<string, { access: BoxAccess; group?: string }>;
  /**
   * Whether LumenBox should be registered as a system startup/login item to
   * launch automatically at boot/login.
   */
  startupItem?: boolean;
  /** Agents' writes to the team's shared memory wait for a person's approval (INV-1581); absent is off. */
  teamMemoryReview?: boolean;
  /** How many reviewers a claim in review is dispatched to (INV-1614); absent means 2. */
  reviewersPerClaim?: number;
}

/**
 * A box's class. See docs/18.
 *
 * `private` — one person's. Login state belongs here; everything inside it is trusted
 * with that person's data.
 * `shared` — a group's, a tenant's, or everyone's. It promises nothing about privacy
 * between the people who can reach it, and says so where they work. Nothing is forbidden
 * there; it is simply not private and never pretends to be.
 */
export type BoxAccess = "private" | "shared";

export const DEFAULT_CONFIG: AgentboxConfig = { activityLimit: 400 };

/** 2 GB: 80 files at the 25 MB a Tell may carry, about twenty months of a heavy user's delivered files (docs/108); measured use was 61 KB (INV-2769). */
export const KEPT_FILES_LIMIT_MB = 2048;

/** Above this, a page would spend its first seconds rendering history. */
const MAX_ACTIVITY_LIMIT = 20_000;

/** Where a team's overrides of the built-in prompt parts live (INV-1465); AGENTBOX_PROMPT_OVERRIDES moves it, tests point it at a temp dir. */
export function promptOverridesDir(): string {
  const named = process.env.AGENTBOX_PROMPT_OVERRIDES;
  return named !== undefined && named !== "" ? named : `${agentboxHome()}/prompt-overrides`;
}

export function embeddedHostEnabled() { return process.env.AGENTBOX_HOST_ENABLED === "1"; }

export function agentboxHome(): string {
  const named = process.env.AGENTBOX_HOME;
  if (named !== undefined && named !== "") return named;
  // Under test, the default is refused rather than returned.
  //
  // This machine runs a live installation out of ~/.agentbox — agents, channel
  // records, ledgers a person's conversations depend on — and a test that reaches the
  // default writes into it. That has happened here before (resume.ts carries the scar:
  // "how a sibling of this file wrote into a developer's home directory from a test
  // that had asked for no file at all"), and the damage is silent: a passing test that
  // appended to a real ledger. Mature harnesses treat this as fail-closed — Hermes
  // sandboxes HERMES_HOME at import time and deny-lists writes to the real database
  // (tests/conftest.py) — so this refuses, loudly, naming the fix.
  // A file run alone (`node --test one.test.ts`) skips the runner that sets AGENTBOX_TEST, so the process is also known by Node's own mark and by its name (INV-3484).
  if (process.env.AGENTBOX_TEST === "1" || process.env.NODE_TEST_CONTEXT !== undefined || /\.test\.[cm]?[jt]s$/.test(process.argv[1] ?? "")) {
    throw new Error(
      "agentboxHome() was called under test with no AGENTBOX_HOME set. Tests must not " +
        "touch the live installation at ~/.agentbox — pass a temp directory explicitly, " +
        "or set AGENTBOX_HOME for this test."
    );
  }
  return join(homedir(), ".agentbox");
}

export function configPath(): string {
  return process.env.AGENTBOX_CONFIG ?? join(agentboxHome(), "config.json");
}

/** `turnBudget: { calls, repeats }` — each optional, each a whole number within sane bounds. */
function readTurnBudget(value: unknown, warn: (message: string) => void): AgentboxConfig["turnBudget"] | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "object" || Array.isArray(value)) {
    warn("config: turnBudget must be an object, ignoring it");
    return undefined;
  }
  const raw = value as Record<string, unknown>;
  const out: NonNullable<AgentboxConfig["turnBudget"]> = {};
  if (raw.calls !== undefined) out.calls = raw.calls === 0 ? 0 : readInteger(raw.calls, 60, { min: 5, max: 400 }, "turnBudget.calls", warn);
  if (raw.repeats !== undefined) out.repeats = readInteger(raw.repeats, 3, { min: 1, max: 50 }, "turnBudget.repeats", warn);
  return Object.keys(out).length > 0 ? out : undefined;
}

function readInteger(
  value: unknown,
  fallback: number,
  bounds: { min: number; max: number },
  key: string,
  warn: (message: string) => void
): number {
  if (value === undefined) return fallback;

  const parsed = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(parsed) || !Number.isInteger(parsed)) {
    warn(`config: ${key} must be a whole number, using ${fallback}`);
    return fallback;
  }
  if (parsed < bounds.min || parsed > bounds.max) {
    const clamped = Math.min(Math.max(parsed, bounds.min), bounds.max);
    warn(`config: ${key} must be between ${bounds.min} and ${bounds.max}, using ${clamped}`);
    return clamped;
  }
  return parsed;
}

/** The config as written, with defaults for anything missing or unusable. */
/** An hour of the day, or nothing when it is not one. */
function readHour(value: unknown, onWarn: (message: string) => void): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0 || value > 23) {
    // Ignored rather than defaulted: a mistyped hour silently becoming midnight would
    // schedule the interruption at the one time nobody chose.
    onWarn("config: upgradeHour must be a whole number from 0 to 23, ignoring it");
    return undefined;
  }
  return value;
}

export function loadConfig(onWarn: (message: string) => void = () => {}): AgentboxConfig {
  const path = configPath();
  if (!existsSync(path)) return { ...DEFAULT_CONFIG };

  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    onWarn(`config: ${path} is not valid JSON (${detail}), using defaults`);
    return { ...DEFAULT_CONFIG };
  }

  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    onWarn(`config: ${path} should contain an object, using defaults`);
    return { ...DEFAULT_CONFIG };
  }

  const raw = parsed as Record<string, unknown>;
  // Read once and held: the spread idiom below calls its reader twice, which is harmless
  // for a silent parse and not for one that warns — a single malformed box would be
  // reported to the user twice.
  const boxes = readBoxes(raw.boxes, onWarn);
  const connectorVersions = readConnectorVersions(raw.connectorVersions, onWarn);
  const { boxRegion, boxTimezone } = raw;
  if (boxRegion !== undefined && !isBoxRegion(boxRegion)) onWarn('config: boxRegion must be "cn" or "global", ignoring it');
  if (boxTimezone !== undefined && !isBoxTimezone(boxTimezone)) onWarn("config: boxTimezone must be an IANA timezone, ignoring it");
  const wireRaw = typeof raw.wire === "string" ? raw.wire.trim().toLowerCase() : undefined;
  const customModelSlot = customSlotName(raw.customModelSlot), customModelSlots = savedCustomSlots(raw.customModelSlots);
  if (raw.wire !== undefined && wireRaw !== "anthropic" && wireRaw !== "openai") onWarn('config: wire must be "anthropic" or "openai", ignoring it');
  return {
    activityLimit: readInteger(raw.activityLimit, DEFAULT_CONFIG.activityLimit, { min: 1, max: MAX_ACTIVITY_LIMIT }, "activityLimit", onWarn),
    ...(raw.tellGapMinutes !== undefined ? { tellGapMinutes: readInteger(raw.tellGapMinutes, 2, { min: 0, max: 720 }, "tellGapMinutes", onWarn) } : {}),
    ...(raw.keptFilesLimitMB !== undefined ? { keptFilesLimitMB: readInteger(raw.keptFilesLimitMB, KEPT_FILES_LIMIT_MB, { min: 1, max: 16_777_216 }, "keptFilesLimitMB", onWarn) } : {}),
    ...(typeof raw.quiet === "object" && raw.quiet !== null && !Array.isArray(raw.quiet) ? { quiet: raw.quiet as NonNullable<AgentboxConfig["quiet"]> } : {}),
    ...(raw.turnCallWarning !== undefined ? { turnCallWarning: readInteger(raw.turnCallWarning, 60, { min: 1, max: 100000 }, "turnCallWarning", onWarn) } : {}),
    ...(readTurnBudget(raw.turnBudget, onWarn) !== undefined ? { turnBudget: readTurnBudget(raw.turnBudget, onWarn) } : {}),
    ...(typeof raw.longWork === "object" && raw.longWork !== null && !Array.isArray(raw.longWork) ? { longWork: raw.longWork as NonNullable<AgentboxConfig["longWork"]> } : {}),
    ...(raw.effort === "lean" || raw.effort === "standard" || raw.effort === "open" ? { effort: raw.effort } : {}),
    ...(readHour(raw.upgradeHour, onWarn) !== undefined ? { upgradeHour: readHour(raw.upgradeHour, onWarn) } : {}),
    ...(readString(raw.provider, "provider", onWarn) !== undefined ? { provider: readString(raw.provider, "provider", onWarn) } : {}),
    ...(readString(raw.model, "model", onWarn) !== undefined ? { model: readString(raw.model, "model", onWarn) } : {}),
    ...(readString(raw.baseUrl, "baseUrl", onWarn) !== undefined ? { baseUrl: readString(raw.baseUrl, "baseUrl", onWarn) } : {}),
    ...(wireRaw === "anthropic" || wireRaw === "openai" ? { wire: wireRaw as "anthropic" | "openai" } : {}),
    ...(Array.isArray(raw.modelBudgets) ? { modelBudgets: savedBudgets(raw.modelBudgets) } : {}),
    ...(savedModelDefaults(raw.modelDefaults) ? { modelDefaults: savedModelDefaults(raw.modelDefaults) } : {}),
    ...(savedProviderSettings(raw.providerSettings) ? { providerSettings: savedProviderSettings(raw.providerSettings) } : {}),
    ...(readStringList(raw.migrations, "migrations", onWarn) !== undefined ? { migrations: readStringList(raw.migrations, "migrations", onWarn) } : {}),
    ...(customModelSlot && customModelSlots ? { customModelSlot, customModelSlots } : customModelSlots ? { customModelSlots } : {}),
    ...(readString(raw.boxImage, "boxImage", onWarn) !== undefined ? { boxImage: readString(raw.boxImage, "boxImage", onWarn) } : {}),
    ...(validCpus(readString(raw.boxCpus, "boxCpus", onWarn)) !== undefined ? { boxCpus: validCpus(readString(raw.boxCpus, "boxCpus", onWarn))! } : {}),
    ...(readEnvMap(raw.env, onWarn) !== undefined ? { env: readEnvMap(raw.env, onWarn) } : {}),
    ...(readStringList(raw.channelAllow, "channelAllow", onWarn) !== undefined ? { channelAllow: readStringList(raw.channelAllow, "channelAllow", onWarn) } : {}),
    ...(readHostExec(raw.hostExec, onWarn) !== undefined ? { hostExec: readHostExec(raw.hostExec, onWarn) } : {}),
    ...(boxes !== undefined ? { boxes } : {}),
    ...(readDigests(raw.digests, onWarn) !== undefined ? { digests: readDigests(raw.digests, onWarn) } : {}),
    ...(connectorVersions !== undefined ? { connectorVersions } : {}),
    ...(readMcpServers(raw.mcpServers, onWarn) !== undefined ? { mcpServers: readMcpServers(raw.mcpServers, onWarn) } : {}),
    ...(raw.routineModels && typeof raw.routineModels === "object" && !Array.isArray(raw.routineModels)
      ? { routineModels: Object.fromEntries(Object.entries(raw.routineModels).filter((row): row is [string, string] => typeof row[1] === "string")) } : {}),
    sharedModels: readStringList(raw.sharedModels, "sharedModels", onWarn),
    ...(readStringList(raw.fallbackProviders, "fallbackProviders", onWarn) !== undefined
      ? { fallbackProviders: readStringList(raw.fallbackProviders, "fallbackProviders", onWarn)!.slice(0, 3) }
      : {}),
    ...(readStringList(raw.skillRoots, "skillRoots", onWarn) !== undefined
      ? { skillRoots: readStringList(raw.skillRoots, "skillRoots", onWarn) }
      : {}),
    ...(raw.personalBoxQuota !== undefined ? { personalBoxQuota: readQuota(raw.personalBoxQuota, "personalBoxQuota", onWarn) } : {}),
    ...(raw.personBoxQuotas !== undefined ? { personBoxQuotas: readQuotaMap(raw.personBoxQuotas, "personBoxQuotas", onWarn) } : {}),
    ...(raw.departmentBoxQuotas !== undefined ? { departmentBoxQuotas: readQuotaMap(raw.departmentBoxQuotas, "departmentBoxQuotas", onWarn) } : {}),
    ...Object.fromEntries((["startupItem", "teamMemoryReview", "autoPersonalBox"] as const).filter(key => typeof raw[key] === "boolean").map(key => [key, raw[key]])),
    ...(["activation", "first-use", "never"].includes(raw.personalBoxAt as string) ? { personalBoxAt: raw.personalBoxAt as NonNullable<AgentboxConfig["personalBoxAt"]> } : {}),
    ...(readString(raw.memberTemplate, "memberTemplate", onWarn) !== undefined ? { memberTemplate: readString(raw.memberTemplate, "memberTemplate", onWarn) } : {}),
    ...(typeof raw.reviewersPerClaim === "number" && raw.reviewersPerClaim >= 1 ? { reviewersPerClaim: Math.floor(raw.reviewersPerClaim) } : {}),
    ...(raw.involuteEvidenceAgentId === undefined ? {} : { involuteEvidenceAgentId: typeof raw.involuteEvidenceAgentId === "string" ? raw.involuteEvidenceAgentId.trim() : "" }),
    ...(readInvolute(raw.involute, onWarn) !== undefined ? { involute: readInvolute(raw.involute, onWarn) } : {}),
    ...(isBoxRegion(boxRegion) ? { boxRegion } : {}),
    ...(isBoxTimezone(boxTimezone) ? { boxTimezone: boxTimezone.trim() } : {}),
  };
}

export function isBoxRegion(value: unknown): value is NonNullable<AgentboxConfig["boxRegion"]> {
  return value === "cn" || value === "global";
}

export function isBoxTimezone(value: unknown): value is string {
  if (typeof value !== "string" || !/^[A-Za-z][A-Za-z0-9_+-]*(\/[A-Za-z0-9_+-]+)*$/.test(value.trim())) return false;
  try { new Intl.DateTimeFormat("en", { timeZone: value.trim() }); return true; } catch { return false; }
}

export function boxRegionSettings(config = loadConfig(), env = process.env) {
  const boxRegion = isBoxRegion(env.AGENTBOX_BOX_REGION) ? env.AGENTBOX_BOX_REGION : config.boxRegion;
  const boxTimezone = isBoxTimezone(env.AGENTBOX_BOX_TIMEZONE) ? env.AGENTBOX_BOX_TIMEZONE.trim() : config.boxTimezone;
  return { boxRegion, boxTimezone };
}

export function boxRegionArgs(): string[] {
  const { boxRegion, boxTimezone } = boxRegionSettings();
  const timezone = boxTimezone ?? (boxRegion === "cn" ? "Asia/Shanghai" : boxRegion === "global" ? "UTC" : undefined);
  return [...(boxRegion ? ["--env", `BOX_REGION=${boxRegion}`] : []), ...(timezone ? ["--env", `BOX_TIMEZONE=${timezone}`] : [])];
}

export function isPersonalBoxQuota(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 99;
}

function readQuota(value: unknown, name: string, warn: (message: string) => void): number | undefined {
  if (value === undefined) return undefined;
  if (!isPersonalBoxQuota(value)) {
    warn(`config: ${name} must be a whole number 0–99; refusing new allocations with quota 0`);
    return 0;
  }
  return value;
}

/** A quota map: every value a quota, every key kept as written (it names a person). */
function readQuotaMap(
  value: unknown,
  name: string,
  warn: (message: string) => void
): Record<string, number> | undefined {
  if (value === undefined) return undefined;
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`config: ${name} must be an object of principal id to whole number; repair it before allocating boxes`);
  }
  const out: Record<string, number> = Object.create(null);
  for (const [key, raw] of Object.entries(value as Record<string, unknown>)) {
    const quota = readQuota(raw, `${name}.${key}`, warn);
    if (quota !== undefined) out[key] = quota;
  }
  return out;
}

function readConnectorVersions(value: unknown, warn: (message: string) => void): Record<string, string> | undefined {
  if (value === undefined) return undefined;
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    warn("config: connectorVersions must be an object of door slug to version, ignoring it");
    return undefined;
  }
  const versions: Record<string, string> = {};
  for (const [slug, version] of Object.entries(value as Record<string, unknown>)) {
    // A version, not a range: a range is the unpinned state this key exists to end.
    if (typeof version !== "string" || !/^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/.test(version)) {
      warn(`config: connectorVersions.${slug} must be an exact version such as 1.2.3, ignoring it`);
      continue;
    }
    versions[slug] = version;
  }
  return Object.keys(versions).length > 0 ? versions : undefined;
}

function readMcpServers(
  value: unknown,
  warn: (message: string) => void
): AgentboxConfig["mcpServers"] {
  if (value === undefined) return undefined;
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    warn("config: mcpServers must be an object of name to {command, args}, ignoring it");
    return undefined;
  }
  const servers: NonNullable<AgentboxConfig["mcpServers"]> = {};
  for (const [name, raw] of Object.entries(value as Record<string, unknown>)) {
    if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
      warn(`config: mcpServers.${name} must be an object, ignoring it`);
      continue;
    }
    const entry = raw as Record<string, unknown>;
    if (typeof entry.command !== "string" || entry.command === "") {
      warn(`config: mcpServers.${name} needs a command, ignoring it`);
      continue;
    }
    // The name travels into tool names, where a separator or a space would make the
    // routing ambiguous — refused here rather than producing an uncallable tool.
    if (!/^[A-Za-z0-9-]+$/.test(name)) {
      warn(`config: mcpServers.${name} — a server name may only be letters, digits and -`);
      continue;
    }
    const args = Array.isArray(entry.args)
      ? entry.args.filter((value): value is string => typeof value === "string")
      : undefined;
    const env =
      entry.env !== null && typeof entry.env === "object" && !Array.isArray(entry.env)
        ? Object.fromEntries(
            Object.entries(entry.env as Record<string, unknown>).filter(
              (pair): pair is [string, string] => typeof pair[1] === "string"
            )
          )
        : undefined;
    const allowWrite = readStringList(entry.allowWrite, `mcpServers.${name}.allowWrite`, warn);
    servers[name] = {
      command: entry.command,
      ...(args !== undefined && args.length > 0 ? { args } : {}),
      ...(env !== undefined && Object.keys(env).length > 0 ? { env } : {}),
      ...(entry.pollutesMemory === false ? { pollutesMemory: false } : {}),
      ...(entry.sandbox === "off" ? { sandbox: "off" as const } : {}),
      ...(allowWrite !== undefined ? { allowWrite } : {}),
    };
  }
  return Object.keys(servers).length > 0 ? servers : undefined;
}

function readBoxes(
  value: unknown,
  warn: (message: string) => void
): Record<string, { access: BoxAccess; group?: string }> | undefined {
  if (value === undefined) return undefined;
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    warn("config: boxes must be an object of container name to { access }, ignoring it");
    return undefined;
  }
  const boxes: Record<string, { access: BoxAccess; group?: string }> = {};
  for (const [name, raw] of Object.entries(value as Record<string, unknown>)) {
    const entry = raw as { access?: unknown; group?: unknown };
    // Unreadable means shared, not ignored: dropping the entry would leave the box
    // labelled by its default, which is the same answer, said without the warning.
    if (entry?.access !== "private" && entry?.access !== "shared") {
      warn(`config: boxes["${name}"].access must be "private" or "shared"; treating it as shared`);
      boxes[name] = { access: "shared" };
      continue;
    }
    boxes[name] = {
      access: entry.access,
      ...(typeof entry.group === "string" && entry.group.trim() !== ""
        ? { group: entry.group.trim() }
        : {}),
    };
  }
  return Object.keys(boxes).length > 0 ? boxes : undefined;
}

function readDigests(
  value: unknown,
  warn: (message: string) => void
): Record<string, number> | undefined {
  if (value === undefined) return undefined;
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    warn("config: digests must be an object of chatKey to hour, ignoring it");
    return undefined;
  }
  const digests: Record<string, number> = {};
  for (const [key, hour] of Object.entries(value as Record<string, unknown>)) {
    if (typeof hour === "number" && Number.isInteger(hour) && hour >= 0 && hour <= 23) {
      digests[key] = hour;
    } else {
      warn(`config: digests["${key}"] must be an hour 0-23, ignoring it`);
    }
  }
  return Object.keys(digests).length > 0 ? digests : undefined;
}

function readHostExec(
  value: unknown,
  warn: (message: string) => void
): AgentboxConfig["hostExec"] | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "object" || Array.isArray(value)) {
    warn("config: hostExec must be an object, ignoring it");
    return undefined;
  }
  const raw = value as Record<string, unknown>;
  const result: NonNullable<AgentboxConfig["hostExec"]> = {};
  if (typeof raw.enabled === "boolean") result.enabled = raw.enabled;
  if (typeof raw.cwd === "string" && raw.cwd.trim() !== "") result.cwd = raw.cwd.trim();
  if (typeof raw.timeoutMs === "number" && Number.isFinite(raw.timeoutMs)) {
    result.timeoutMs = raw.timeoutMs;
  }
  if (typeof raw.maxOutputBytes === "number" && Number.isFinite(raw.maxOutputBytes)) {
    result.maxOutputBytes = raw.maxOutputBytes;
  }
  if (raw.sandbox === "off" || raw.sandbox === "on") result.sandbox = raw.sandbox;
  const allowWrite = readStringList(raw.allowWrite, "hostExec.allowWrite", warn);
  if (allowWrite !== undefined) result.allowWrite = allowWrite;
  return Object.keys(result).length > 0 ? result : undefined;
}

/**
 * The egress relay host processes should speak to (INV-1344), from the same two variables the
 * box is handed (box/docker.ts). Absent means host processes get no network at all.
 */
/** The box's CPU ceiling somebody chose (INV-1552): AGENTBOX_CPUS, then the boxCpus setting; undefined means the default. */
/** A CPU ceiling Docker accepts and the limits page allows: finite, from 0.5 to 1024 cores (INV-1552). */
export function validCpus(raw: unknown): string | undefined {
  if (typeof raw !== "number" && !(typeof raw === "string" && /^\s*\d+(\.\d+)?\s*$/.test(raw))) return undefined;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0.5 && n <= 1024 ? String(n) : undefined;
}

export function boxCpusFromEnvironment(env: NodeJS.ProcessEnv = process.env): string | undefined { return env.AGENTBOX_CPUS?.trim() || undefined; }

export function chosenBoxCpus(env: NodeJS.ProcessEnv = process.env): string | undefined {
  return env.AGENTBOX_CPUS?.trim() || loadConfig().boxCpus || undefined;
}

/**
 * Whether identity on a request is a gateway's word (INV-1543). The control plane sets AGENTBOX_TRUST_GATEWAY_IDENTITY=1
 * on the boxes it runs behind its gateway, and tells them its public key, under which only what it signed counts (S-4,
 * web/gateway-identity.ts); nothing else does. Off, identity headers are ignored: on a desktop the UI token is the operator's own.
 */
export function trustsGatewayIdentity(env: NodeJS.ProcessEnv = process.env): boolean { return env.AGENTBOX_TRUST_GATEWAY_IDENTITY === "1"; }
export const gatewayIdentityKey = (env: NodeJS.ProcessEnv = process.env): string | undefined => env.AGENTBOX_GATEWAY_IDENTITY_KEY?.trim() || undefined;
/** An eval run (docs/105), set by the benchmark adapter: see host/missing-tools.ts. */ export const evalMode = (env: NodeJS.ProcessEnv = process.env): boolean => env.AGENTBOX_EVAL === "1";
/** Where phones are woken from (docs/110 §5); parsed in push-gateway/gateway-url.ts. */ export const pushGatewayUrl = (env = process.env): string | undefined => env.AGENTBOX_PUSH_GATEWAY_URL ?? loadConfig().env?.AGENTBOX_PUSH_GATEWAY_URL;
/** https app links a device sign-in's code may go to (docs/110 §4.4); parsed in web/app-redirects.ts. */ export const appRedirects = (env = process.env) => env.AGENTBOX_APP_REDIRECTS ?? loadConfig().env?.AGENTBOX_APP_REDIRECTS;
/** The phone relay (docs/110 §3); unset, phone access is off. */ export const mobileRelayAddress = (env = process.env): string | undefined => (env.AGENTBOX_MOBILE_RELAY ?? loadConfig().env?.AGENTBOX_MOBILE_RELAY)?.trim() || undefined;

/**
 * This machine's own web credential, kept out of what agents are shown (INV-1543): the UI token
 * from the environment (an in-box orchestrator's) and from the token file, which is only read,
 * never created here. Name → value, for the redactor.
 */
const heldHostTokens = new Set<string>();

/** A token this process's web answers to, from a flag or generated at start: kept out like the file's (INV-1543). */
export function holdHostToken(value: string): void {
  if (value.trim() !== "") heldHostTokens.add(value.trim());
}

export function hostTokens(env: NodeJS.ProcessEnv = process.env): Map<string, string> {
  const held = new Map<string, string>();
  for (const value of heldHostTokens) held.set(held.size === 0 ? "LUMENBOX_UI_TOKEN" : `LUMENBOX_UI_TOKEN_${held.size + 1}`, value);
  const fromEnv = env.AGENTBOX_UI_TOKEN?.trim();
  if (fromEnv && !heldHostTokens.has(fromEnv)) held.set(held.size === 0 ? "LUMENBOX_UI_TOKEN" : `LUMENBOX_UI_TOKEN_${held.size + 1}`, fromEnv);
  // Under test with no home set there is no installation, and so no token file to keep out.
  const home = env.AGENTBOX_HOME ?? (env.AGENTBOX_TEST === "1" ? undefined : join(homedir(), ".agentbox"));
  const file = home === undefined ? undefined : join(home, "ui-token");
  const fromFile = file !== undefined && existsSync(file) ? readFileSync(file, "utf8").trim() : "";
  if (fromFile && ![...held.values()].includes(fromFile)) held.set(held.size === 0 ? "LUMENBOX_UI_TOKEN" : `LUMENBOX_UI_TOKEN_${held.size + 1}`, fromFile);
  return held;
}

export function egressRelayFromEnv(env: NodeJS.ProcessEnv = process.env): { relay: string; token: string } | undefined {
  const relay = env.AGENTBOX_EGRESS_RELAY;
  const token = env.AGENTBOX_EGRESS_TOKEN;
  if (relay === undefined || relay === "" || token === undefined || token === "") return undefined;
  return { relay, token };
}

function readStringList(value: unknown, key: string, warn: (message: string) => void): string[] | undefined {
  if (value === undefined || value === null) return undefined;
  if (!Array.isArray(value)) {
    warn(`config: ${key} must be an array of strings, ignoring it`);
    return undefined;
  }
  const list = value.filter((item): item is string => typeof item === "string" && item.trim() !== "");
  return list.length > 0 ? list.map(item => item.trim()) : undefined;
}

function readString(
  value: unknown,
  key: string,
  warn: (message: string) => void
): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string" || value.trim() === "") {
    warn(`config: ${key} must be a non-empty string, ignoring it`);
    return undefined;
  }
  return value.trim();
}

/** String-to-string only; anything else in the map is dropped with a warning, not the map. */
function readEnvMap(
  value: unknown,
  warn: (message: string) => void
): Record<string, string> | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "object" || Array.isArray(value)) {
    warn("config: env must be an object of variable names to values, ignoring it");
    return undefined;
  }
  const env: Record<string, string> = {};
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    if (typeof entry === "string") env[key] = entry;
    else warn(`config: env.${key} must be a string, ignoring it`);
  }
  return Object.keys(env).length > 0 ? env : undefined;
}

/**
 * The config file as a second environment, applied under the real one.
 *
 * Only variables the shell did not already set: an exported variable always wins, so a
 * one-off `AGENTBOX_MODEL=... agentbox web` still behaves as typed. Called once at
 * startup by the commands that resolve a provider — by then anything that could change how
 * Node starts is decided, so these only affect our own lookups. Migrations go first (INV-2079).
 */
export function applyConfigEnv(config: AgentboxConfig, log: (line: string) => void = () => {}): void {
  pinLegacyCustom(config, configPath); applyCustomModelSlots(config); applyProviderSettings(config);
  const migrated = migrateRegionalGlobalKeys(config, process.env, key => appliedFromConfig.has(key), patch => saveConfig(patch), log, key => aliasedFromMigration.add(key));
  for (const [key, value] of configEnvEntries(migrated)) {
    if (process.env[key] === undefined || aliasedFromMigration.has(key)) {
      aliasedFromMigration.delete(key);
      process.env[key] = value;
      appliedFromConfig.add(key);
    }
  }
}

/** The variables a config file speaks for: its `env` block, plus the two top-level fields that are really variables. */
function configEnvEntries(config: AgentboxConfig): [string, string][] {
  const entries: [string, string][] = Object.entries(config.env ?? {});
  if (config.model !== undefined) entries.push(["AGENTBOX_MODEL", config.model]);
  if (config.baseUrl !== undefined) entries.push(["AGENTBOX_BASE_URL", config.baseUrl]);
  if (config.wire !== undefined) entries.push(["AGENTBOX_WIRE", config.wire]);
  return entries;
}

/** Which keys the config file put in process.env, as opposed to the shell (INV-1268). */
const appliedFromConfig = new Set<string>();
/** In-process compatibility aliases populated by migrations (INV-3358); explicit saved keys override them. */
const aliasedFromMigration = new Set<string>();

export function configCredentialSource(key: string): "saved" | "environment" | null {
  if (customSlotCredential(key)) return "saved";
  return process.env[key] ? (appliedFromConfig.has(key) ? "saved" : "environment") : null;
}

/**
 * Apply a config file again, after a save, to a process that is already running (INV-1268).
 *
 * A key the shell set stays as it is and is reported as `locked`; a key this process took from
 * the config before — or that nothing set — follows the file: set to the file's value, or
 * removed when the file no longer names it. Nothing else in process.env is touched.
 */
export function reapplyConfigEnv(config: AgentboxConfig): { locked: string[] } {
  pinLegacyCustom(config, configPath); applyCustomModelSlots(config); applyProviderSettings(config);
  const next = new Map(configEnvEntries(config));
  const locked: string[] = [];
  for (const key of [...appliedFromConfig]) {
    if (!next.has(key)) {
      delete process.env[key];
      appliedFromConfig.delete(key);
    }
  }
  for (const [key, value] of next) {
    const shellOwned = process.env[key] !== undefined && !appliedFromConfig.has(key) && !aliasedFromMigration.has(key);
    if (shellOwned) {
      if (process.env[key] !== value) locked.push(key);
      continue;
    }
    aliasedFromMigration.delete(key);
    process.env[key] = value;
    appliedFromConfig.add(key);
  }
  return { locked };
}

/** The keys a config file names that the shell has set to something else: what a settings page must call locked. */
export function lockedConfigEnv(config: AgentboxConfig): string[] {
  return configEnvEntries(config)
    .filter(([key, value]) => process.env[key] !== undefined && !appliedFromConfig.has(key) && !aliasedFromMigration.has(key) && process.env[key] !== value)
    .map(([key]) => key);
}

/** Test seam: forget which keys came from config, so one test's apply does not leak into the next. */
export function resetConfigEnvForTests(): void {
  applyCustomModelSlots(); applyProviderSettings(); appliedFromConfig.clear(); aliasedFromMigration.clear();
}

/**
 * Merges the given fields into the config file and rewrites it.
 *
 * Read-merge-write on the raw JSON rather than on the parsed type, so keys this version
 * does not know about — written by hand, or by a later version — survive the save
 * instead of being silently stripped. `undefined` leaves a field alone; `null` deletes
 * it, which is how the UI clears an override.
 *
 * 0600, because the env map may hold an API key. The whole home directory is private
 * already; the file's own mode says so a second time.
 */
export function saveConfig(
  changes: Partial<Record<"provider" | "model" | "baseUrl" | "boxImage" | "boxCpus" | "customModelSlot", string | null>> & Pick<AgentboxConfig, "customModelSlots" | "modelBudgets" | "sharedModels" | "routineModels"> & {
    modelDefaults?: ModelDefaultSettings | null;
    providerSettings?: Record<string, ProviderSavedSettings> | null;
    migrations?: string[] | null;
    env?: Record<string, string | null>;
    channelAllow?: string[] | null;
    /** Up to three fallback provider presets (INV-1578); null or [] clears the list. */
    fallbackProviders?: string[] | null;
    hostExec?: AgentboxConfig["hostExec"] | null;
    /** Per-chat patch: a null hour removes that chat's digest, others are left alone. */
    digests?: Record<string, number | null>;
    startupItem?: boolean | null;
    teamMemoryReview?: boolean | null;
    personalBoxQuota?: number | null; longWork?: AgentboxConfig["longWork"] | null; effort?: AgentboxConfig["effort"] | null; // the unattended ceiling (INV-1823), and the level it follows (INV-1844)
    personBoxQuotas?: Record<string, number | null>;
    departmentBoxQuotas?: Record<string, number | null>;
    wire?: AgentboxConfig["wire"] | null;
    boxRegion?: AgentboxConfig["boxRegion"] | null;
    boxTimezone?: string | null;
  }
): string {
  const path = configPath();
  // A file that cannot be read is never saved over (INV-2848): it may hold keys a person can still recover, so it is
  // kept beside the new one under another name, and the save starts from the defaults as it would with no file.
  const stored = readJsonObject(path);
  if (stored === "unreadable") setAside(path, message => console.error(`config: ${message}`));
  const raw: Record<string, unknown> = typeof stored === "string" ? { ...DEFAULT_CONFIG } : stored;

  const keys = ["provider", "model", "baseUrl", "wire", "boxImage", "boxCpus", "boxRegion", "boxTimezone", "customModelSlot", "customModelSlots", "modelBudgets", "modelDefaults", "providerSettings", "migrations", "routineModels"] as const;
  for (const key of keys) {
    const value = changes[key];
    if (value === undefined) continue;
    if (value === null) delete raw[key];
    else raw[key] = value;
  }
  if (changes.sharedModels !== undefined) raw.sharedModels = changes.sharedModels;
  if (changes.fallbackProviders !== undefined) {
    const names = (changes.fallbackProviders ?? []).map(name => name.trim()).filter(Boolean).slice(0, 3);
    if (names.length === 0) delete raw.fallbackProviders;
    else raw.fallbackProviders = names;
  }
  if (changes.channelAllow !== undefined) {
    if (changes.channelAllow === null || changes.channelAllow.length === 0) {
      delete raw.channelAllow;
    } else {
      raw.channelAllow = changes.channelAllow;
    }
  }
  if (changes.hostExec !== undefined) {
    if (changes.hostExec === null) delete raw.hostExec;
    // Merged, not replaced: the Settings form sends `enabled` and `cwd`, and must not erase the
    // sandbox and timeout keys an operator wrote by hand (INV-1344).
    else raw.hostExec = { ...(raw.hostExec !== null && typeof raw.hostExec === "object" ? (raw.hostExec as Record<string, unknown>) : {}), ...changes.hostExec };
  }
  for (const key of ["personalBoxQuota", "longWork", "effort"] as const) {
    if (changes[key] === undefined) continue;
    if (changes[key] === null) delete raw[key]; else raw[key] = changes[key];
  }
  for (const [field, patch] of [
    ["personBoxQuotas", changes.personBoxQuotas],
    ["departmentBoxQuotas", changes.departmentBoxQuotas],
  ] as const) {
    if (patch === undefined) continue;
    const current =
      raw[field] !== null && typeof raw[field] === "object" && !Array.isArray(raw[field])
        ? { ...(raw[field] as Record<string, unknown>) }
        : {};
    for (const [key, quota] of Object.entries(patch)) {
      if (quota === null) delete current[key];
      else Object.defineProperty(current, key, { value: quota, enumerable: true, configurable: true, writable: true });
    }
    if (Object.keys(current).length === 0) delete raw[field];
    else raw[field] = current;
  }
  if (changes.digests !== undefined) {
    const current =
      raw.digests !== null && typeof raw.digests === "object" && !Array.isArray(raw.digests)
        ? { ...(raw.digests as Record<string, unknown>) }
        : {};
    for (const [key, hour] of Object.entries(changes.digests)) {
      if (hour === null) delete current[key];
      else current[key] = hour;
    }
    if (Object.keys(current).length > 0) raw.digests = current;
    else delete raw.digests;
  }
  if (changes.teamMemoryReview !== undefined) {
    if (changes.teamMemoryReview === null || changes.teamMemoryReview === false) delete raw.teamMemoryReview;
    else raw.teamMemoryReview = true;
  }
  if (changes.startupItem !== undefined) {
    // false is written, not deleted: the desktop shell leaves an absent key alone.
    if (changes.startupItem === null) delete raw.startupItem;
    else raw.startupItem = changes.startupItem;
  }
  if (changes.env !== undefined) {
    const current =
      raw.env !== null && typeof raw.env === "object" && !Array.isArray(raw.env)
        ? { ...(raw.env as Record<string, unknown>) }
        : {};
    for (const [key, value] of Object.entries(changes.env)) {
      if (value === null) delete current[key];
      else current[key] = value;
    }
    if (Object.keys(current).length > 0) raw.env = current;
    else delete raw.env;
  }

  mkdirSync(dirname(path), { recursive: true });
  writeSnapshot(path, `${JSON.stringify(raw, null, 2)}\n`, 0o600); // 0600 even over an existing 0644 file: this save may be the one that first puts a key in it
  return path;
}

/**
 * Writes the defaults if there is no config yet, and returns the path.
 *
 * A config file nobody can find is not configurable. Writing it on first run makes the
 * settings and their values visible in an editor instead of documented somewhere else.
 */
export function ensureConfigFile(): string {
  const path = configPath();
  if (existsSync(path)) return path;

  mkdirSync(dirname(path), { recursive: true });
  writeSnapshot(path, `${JSON.stringify(DEFAULT_CONFIG, null, 2)}\n`);
  return path;
}

/**
 * A decision-model switch (INV-1412): `AGENTBOX_JEV_<POINT>` is `off`, `shadow` or `on`.
 * Absent, empty or anything else is `off`, which makes no remote call at all. Read at call time,
 * so a Settings save (which re-applies the file's env block) takes effect on the next judgement.
 */
export function jevSwitch(point: string): "off" | "shadow" | "on" {
  const value = (process.env[`AGENTBOX_JEV_${point.toUpperCase()}`] ?? "").trim().toLowerCase();
  return value === "on" || value === "shadow" ? value : "off";
}

/** The decision model's credential, under the name this installation exports or the one its docs use. */
export function typesafeToken(): string | undefined {
  const value = process.env.TYPESAFE_TOKEN ?? process.env.TYPESAFE_API_KEY;
  return value !== undefined && value.trim() !== "" ? value.trim() : undefined;
}

/**
 * A number from the environment, or the default if it is not one.
 *
 * Every tunable in this system used to be read as `Number(process.env.X ?? default)`, in
 * forty-two places. `Number("4000x")` is `NaN`, and every comparison against `NaN` is false — so a
 * single typo in a variable name's *value* did not fall back to the default, it removed the limit.
 * `AGENTBOX_MEMORY_BUDGET=4000x` put the entire memory file into every system prompt; a mistyped
 * budget or round cap would have been worse.
 *
 * Loud, because a silently ignored setting is indistinguishable from one that had no effect: the
 * person who set it watches the thing they configured not happen, and looks for the bug in the
 * product.
 *
 * Finiteness only. Callers who need a range say so themselves, because "positive" is right for a
 * budget, wrong for a nice value, and meaningless for a port of zero.
 */
export function envNumber(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === "") return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value)) {
    console.error(`[config] ${name}="${raw}" is not a number; using ${fallback}`);
    return fallback;
  }
  return value;
}

/** A server installation's box backend (INV-1692): `kubernetes` puts each box it provisions in a pod. */
export function boxBackendFromEnvironment(env: NodeJS.ProcessEnv = process.env) {
  const backend = env.AGENTBOX_BOX_BACKEND?.trim() || "docker";
  if (backend !== "docker" && backend !== "kubernetes") throw new Error(`AGENTBOX_BOX_BACKEND="${backend}": use docker or kubernetes.`);
  const optional = (name: string) => env[name]?.trim() || undefined;
  return { backend, namespace: optional("AGENTBOX_K8S_NAMESPACE"), storageClassName: optional("AGENTBOX_K8S_STORAGE_CLASS"),
    memory: optional("AGENTBOX_K8S_MEMORY"), storage: optional("AGENTBOX_K8S_STORAGE"), imagePullPolicy: optional("AGENTBOX_K8S_IMAGE_PULL_POLICY") } as const;
}
