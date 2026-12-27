import { controlText, appendOrg } from "./org-db.ts";
import { OrganisationBudgets, type BudgetChange } from "./org-budgets.ts";
/**
 * What one agent may spend on the model (INV-1615): a line for the day and a line for one wake.
 *
 * On 2026-11-04 a turn ran to its 59th round at 80–100k tokens a round and nothing stepped in
 * until the plan was exhausted. The limits that existed were about something else: the box's jobs
 * and memory (INV-1557), what an agent pushes to people (INV-1576), one turn's number of calls
 * (INV-1354), the installation's forecast line (INV-1612). None was "this agent has spent enough
 * today". So every agent has two lines, in the currency the configured rates use:
 *
 * Ordinary budgets alert once per window on every installation. An Admin can enforce the
 * thresholds per agent. In that mode:
 *
 *   - **per wake**: at 80% the next tool result says so; at 100% the turn ends at the round
 *     boundary and hands its progress back, the way the call budget does.
 *   - **per day**: at 80% the same reminder; at 100% the agent is paused — the durable pause a
 *     person would use (INV-1554), with the reason on the record — the admins are told once, and
 *     the next local day it is resumed, unless a person did first.
 *
 * Priced with the same `priceOf` every report uses. A model with no rate cannot be priced, so its
 * tokens count toward a separate token line and the reminder names the model: a line nobody can
 * price is a line nobody can tune, and silence would be the old failure again. Those tokens are
 * counted as fresh-input equivalents: a cache read at a tenth, which is what providers charge
 * for one. Counted at full weight, a 90k-token context re-read each round crossed half a
 * million in six rounds and ended ordinary turns (2026-11-05, 0.3.19). Settings live in
 * one ledger beside the push budget's, so a restart keeps them.
 *
 * A wake is one turn, named by its `turnId`, and an agent can have several at once: a member's
 * turn and a guest's (INV-1708), or a guest answer's review (INV-1721), record rows for the same
 * agent in between each other. One "current wake" per agent let each reset the other to zero, so
 * neither line could be reached (INV-1735). Each turn keeps its own total; the totals live in a
 * map bounded by recency, so a turn that has ended is dropped once enough others have spoken.
 */

import { existsSync, readFileSync } from "node:fs";
import { appendLine, appendLineDurably } from "./jsonl.ts";
import { priceOf, type Priceable, type Rates } from "./spend.ts";

export interface SpendLimitConfig {
  /** The day's line, in the rates' currency. */
  perDay: number;
  /** One wake's line, in the rates' currency. */
  perWake: number;
  /** The day's line for models the rates cannot price, in fresh-input-equivalent tokens (a cache read counts a tenth). */
  perDayTokens: number;
  /** One wake's line for unpriced models, in the same tokens. */
  perWakeTokens: number;
}

export const DEFAULT_SPEND_LIMITS: SpendLimitConfig = { perDay: 20, perWake: 2, perDayTokens: 30_000_000, perWakeTokens: 2_000_000 };
/** What a cache read weighs against a fresh input token in the unpriced line. */
export const CACHE_READ_WEIGHT = 0.1;

/** Where the reminder goes out, once per line per day or per wake. */
const WARN_AT = 0.8;
/** How many turns' totals are kept at once, across agents; the least recently charged goes first. */
export const OPEN_WAKES = 256;

export type BudgetMode = "alert" | "stop";
export type OperatingMode = "continuous" | "stops";

/** Preserve an existing explicit stop until the administrator overrides it. */
export function effectiveBudget(mode?: string | null, operating?: string | null): BudgetMode {
  return mode === "stop" || (!mode && operating === "stops") ? "stop" : "alert";
}

/**
 * The emergency ceiling an Admin sets in Settings (INV-3002), in tokens over the policy's window:
 * a hard ceiling independent of ordinary budgets. Off unless set; beside the host's own
 * `AGENTBOX_BUDGET_TOKENS` / `AGENTBOX_AGENT_BUDGET_TOKENS`, the lower of the two applies.
 */
export interface EmergencyCeiling { budgetTokens?: number; perAgentBudgetTokens?: number }

export type SpendNotice =
  | { kind: "calls"; calls: number; turnId: string }
  | { kind: "wake" | "day"; paused?: boolean; model?: string; turnId?: string; amount: number; reserved: number; tokens: number; limit: number; tokenLimit: number };

export interface SpendRow extends Priceable {
  principal?: string;
  agentId: string;
  agentName: string;
  turnId?: string;
  /** A rejected or failed call carries no spend; only successful rows count (the usage ledger marks the rest). */
  rejection?: string;
}

export interface SpendToday {
  day: string;
  spent: number;
  /** Conservative allowance held for unreported failed calls; not invoiced spend. */
  reserved: number;
  unpricedTokens: number;
  unpricedModels: string[];
  limits: SpendLimitConfig;
  /** Paused by this module today, and when. */
  pausedAt?: string;
}

/** What a turn does with one more row. */
export type SpendVerdict =
  | { kind: "ok" }
  | { kind: "warn"; text: string }
  | { kind: "hit_wake"; report: string }
  | { kind: "hit_day"; report: string; enforce: () => Promise<void> };

export interface SpendLimitDeps {
  /** Today's rows from the usage ledger, so a restart does not forget the morning. */
  ledger: () => readonly SpendRow[];
  rates: () => Rates;
  /** The durable pause (INV-1554). */
  pause: (agentId: string, reason: string) => Promise<unknown>;
  resume: (agentId: string, by: string) => Promise<unknown>;
  /** Whether a person has since resumed the agent: then the day's end is not ours to act on. */
  isPaused: (agentId: string) => boolean;
  /** Whether this is an organisation server, where lines alert instead of stopping (INV-2999). */
  alertsOnly?: () => boolean;
  /** Tells the admins when a threshold is crossed. */
  notify: (text: string, agent?: string, detail?: SpendNotice) => void;
  /**
   * Declares an alert on the host's notification path (INV-3000's `spend.alert`), keyed so a window is
   * one event, which the path delivers to the admins' chats and the webhook alike; `settle` is its end.
   * Present, an alert is said only through it; `notify` stays for the stopping lines' own notices.
   */
  openAlerts?: () => Iterable<[string, number]>;
  raise?: (key: string, agentId: string | undefined, text: string, expires: number, detail?: SpendNotice) => void;
  settle?: (key: string) => void;
  nameOf: (agentId: string) => string;
  log: (line: string) => void;
  now?: () => Date;
}

type LedgerLine =
  | {kind:"usage-gap"; day:string}
  | ({ kind:"org-budget"; at:string } & BudgetChange)
  | { kind: "alert"; at: string; scope: string; expires: number }
  | { kind: "limits"; at: string; agentId: string; limits: Partial<SpendLimitConfig> | null }
  | { kind: "budget"; at: string; agentId: string; mode: BudgetMode | null }
  | { kind: "operating"; at: string; agentId: string; mode: OperatingMode | null }
  | { kind: "ceiling"; at: string; ceiling: EmergencyCeiling }
  | { kind: "paused"; at: string; agentId: string; day: string }
  | { kind: "resumed"; at: string; agentId: string; day: string }
  | { kind: "reservation"; at: string; row: SpendRow };

interface Tally { day: string; spent: number; reserved: number; unpricedTokens: number; unpricedModels: Set<string>; warnedDay: boolean; alerted?: boolean; pausedAt?: string }
interface WakeTally { spent: number; reserved: number; unpricedTokens: number; unpricedModels: Set<string>; warned: boolean; alerted?: boolean }

const PAUSE_BY = "LumenBox (spend limit)";

/** The local calendar day, the same day the briefings and the push budget use. */
export function dayOf(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

function money(amount: number): string {
  return amount >= 100 ? amount.toFixed(0) : amount.toFixed(2);
}

function tokens(count: number): string {
  return count >= 1_000_000 ? `${(count / 1_000_000).toFixed(1)}M tokens` : `${Math.round(count / 1_000)}k tokens`;
}

export class SpendLimits {
  readonly organisation = new OrganisationBudgets();

  private gapDay?: string;
  private followsUsage = false;

  trackUsage(log: import("./usage.ts").UsageLog, directory: NonNullable<OrganisationBudgets["directory"]>) {
    this.organisation.directory = directory;
    this.followsUsage = true;
    log.onUsage = (row, persisted) => {
      if (row.rejection !== undefined || !directory.enabled()) return;
      const day = dayOf(new Date(row.at));
      if (day !== dayOf(this.now())) return;
      if (!persisted && this.gapDay !== day) {
        this.gapDay = day;
        this.write({kind:"usage-gap",day});
      }
      // The first daily read already includes a successful append. Later appends arrive exactly once.
      const included = persisted && this.loadedDay !== day;
      this.tallyFor("");
      if (!included) this.organisation.count(row);
      this.overBudget(row.principal);
    };
  }

  setOrganisationBudget(change: BudgetChange) {
    this.write({kind:"org-budget", at:this.now().toISOString(), ...change});
    this.organisation.apply(change);
  }

  organisationView() {
    this.tallyFor("");
    return this.organisation.view();
  }

  overBudget(person?: string, unavailable?: () => string | undefined) {
    if (!this.organisation.rules.size || !this.organisation.directory?.enabled()) return false;
    const { day } = this.tallyFor("");
    return this.organisation.check(person,(scope,level,used,rule) => {
      this.alertOnce(JSON.stringify(["daily",day,scope,level,rule.tokens,rule.mode]),24,
        "Daily budget " + scope + " reached " + level + "% (" + used + "/" + rule.tokens + " tokens, " + rule.mode + ").");
    }, this.gapDay === day || unavailable?.() !== undefined);
  }

  private readonly limits = new Map<string, Partial<SpendLimitConfig>>();
  private readonly days = new Map<string, Tally>();
  /** Keyed by agent and turn, in order of the last row each was charged. */
  private readonly wakes = new Map<string, WakeTally>();
  private readonly pausedByUs = new Map<string, string>();
  private readonly reservations: { at: string; row: SpendRow }[] = [];
  private loadedDay: string | undefined;

  constructor(private readonly deps: SpendLimitDeps, private readonly path?: string) {
    for (const [key, expires] of deps.openAlerts?.() ?? []) this.rolling.set(key, expires);
    if (path !== undefined) this.restore(path);
  }

  private readonly operating = new Map<string, OperatingMode>();

  /**
   * Whether work runs continuously: an organisation server, for an agent an Admin did not put
   * back on stopping lines. Without an agent, whether the server runs continuously at all.
   */
  alertsOnly(agentId?: string): boolean {
    return this.deps.alertsOnly?.() === true && (agentId === undefined || this.operating.get(agentId) !== "stops");
  }

  /** The Admin's choice for one agent; null goes back to the organisation default. */
  operatingOf(agentId: string): OperatingMode | undefined { return this.operating.get(agentId); }

  /** Who chose is written by the Admin route to the administration ledger before this runs. */
  setOperating(agentId: string, mode: OperatingMode | null): void {
    if (mode !== null && mode !== "continuous" && mode !== "stops") throw new Error(`operating must be "continuous" or "stops"`);
    if (mode === null) this.operating.delete(agentId);
    else this.operating.set(agentId, mode);
    this.write({ kind: "operating", at: this.now().toISOString(), agentId, mode });
  }

  // A budget controls spend only. It never changes scheduling, stalls or approval policy.
  private readonly budgets = new Map<string, BudgetMode>();

  budgetMode(agentId: string): BudgetMode {
    return effectiveBudget(this.budgets.get(agentId), this.operatingOf(agentId));
  }

  setBudgetMode(agentId: string, mode: BudgetMode | null): void {
    if (mode !== null && mode !== "alert" && mode !== "stop") throw new Error("Invalid budget mode");
    this.write({ kind: "budget", at: this.now().toISOString(), agentId, mode });
    if (mode === null) this.budgets.delete(agentId);
    else this.budgets.set(agentId, mode);
  }

  private emergency: EmergencyCeiling = {};

  ceiling(): EmergencyCeiling { return { ...this.emergency }; }

  /** An Admin sets or clears (null) either line; who did is written to the administration ledger by the route first. */
  setCeiling(next: { budgetTokens?: number | null; perAgentBudgetTokens?: number | null }): EmergencyCeiling {
    const ceiling = { ...this.emergency };
    for (const key of ["budgetTokens", "perAgentBudgetTokens"] as const) {
      const value = next[key];
      if (value === undefined) continue;
      if (value === null) { delete ceiling[key]; continue; }
      if (!Number.isInteger(value) || value <= 0) throw new Error(`${key} must be a whole number of tokens above 0`);
      ceiling[key] = value;
    }
    this.emergency = ceiling;
    this.write({ kind: "ceiling", at: this.now().toISOString(), ceiling });
    return this.ceiling();
  }

  private readonly rolling = new Map<string, number>();

  /**
   * Says `text` to the admins once per `scope` per `hours` (INV-2999, INV-3001, INV-3002), and declares it
   * on the host's notification path as a `spend.alert` keyed by the scope, settled when its window ends.
   * The spend lines, the emergency ceiling, a Goal's limits and a continuous agent's long run all speak
   * through here, so a line crossed on every call is still said once.
   */
  alertOnce(scope: string, hours: number, text: string, agentId?: string, detail?: SpendNotice): boolean {
    const now = this.now().getTime();
    if ((this.rolling.get(scope) ?? 0) > now) return true;
    this.settleExpired();
    const duration = Math.max(1, hours) * 3_600_000;
    try {
      if (this.deps.raise) this.deps.raise(scope, agentId, text, now + duration, detail);
      else this.deps.notify(text);
    } catch { this.deps.log("Spend alert could not be declared"); return false; }
    this.rolling.set(scope, now + duration);
    try { this.write({ kind: "alert", scope, at: new Date(now).toISOString(), expires: now + duration }); }
    catch { this.deps.log("Spend window could not be persisted"); }
    return true;
  }

  /** Windows that have ended are said to be over: the recovery notice on the path. Also run by `sweep`. */
  private settleExpired(): void {
    const now = this.now().getTime();
    for (const [key, expires] of [...this.rolling]) {
      if (expires > now) continue;
      this.rolling.delete(key);
      try { this.deps.settle?.(key); } catch { this.deps.log("Spend alert could not be settled"); }
    }
  }

  /** The emergency ceiling (policy-limits.ts) was reached: model calls for `scope` are refused. */
  rollingAlert(scope: string, hours: number): void {
    const agent = scope.startsWith("agent ") ? scope.slice("agent ".length) : undefined;
    this.alertOnce(`ceiling ${scope}`, hours, `The emergency token ceiling for ${scope} over the last ${hours}h is reached: model calls are refused until the window rolls over or it is raised.`, agent);
  }

  private alert(text: string): void {
    try { this.deps.notify(text); } catch { this.deps.log("Spend alert delivery failed"); }
  }

  private now(): Date {
    return this.deps.now?.() ?? new Date();
  }

  limitsOf(agentId: string): SpendLimitConfig {
    return { ...DEFAULT_SPEND_LIMITS, ...(this.limits.get(agentId) ?? {}) };
  }

  /** A person sets an agent's lines; null goes back to the defaults. Each line must be a positive number. */
  setLimits(agentId: string, limits: Partial<SpendLimitConfig> | null): SpendLimitConfig {
    if (limits === null) this.limits.delete(agentId);
    else {
      for (const [key, value] of Object.entries(limits)) {
        if (!(key in DEFAULT_SPEND_LIMITS)) throw new Error(`Unknown limit ${key}`);
        if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) throw new Error(`${key} must be a positive number`);
      }
      this.limits.set(agentId, { ...(this.limits.get(agentId) ?? {}), ...limits });
    }
    this.write({ kind: "limits", at: this.now().toISOString(), agentId, limits: limits === null ? null : this.limits.get(agentId) ?? {} });
    return this.limitsOf(agentId);
  }

  /** Today's spend against today's lines, for the page. */
  today(agentId: string): SpendToday {
    const tally = this.tallyFor(agentId);
    return { day: tally.day, spent: tally.spent, reserved: tally.reserved, unpricedTokens: tally.unpricedTokens, unpricedModels: [...tally.unpricedModels].sort(), limits: this.limitsOf(agentId), ...(tally.pausedAt !== undefined ? { pausedAt: tally.pausedAt } : {}) };
  }

  /** The agents this module paused that are paused still: one a person resumed is not listed as paused, though the day's line stays reached. */
  pausedForSpend(): { agentId: string; day: string }[] {
    return [...this.pausedByUs.entries()].filter(([agentId]) => this.deps.isPaused(agentId)).map(([agentId, day]) => ({ agentId, day }));
  }

  /**
   * One more successful model call. Says what the turn should do: nothing, remind once, end the
   * wake, or end the wake and pause the agent (the pause is the `enforce` the caller runs after
   * its report is on the record, so the hand-back is said before the turn is cut).
   */
  note(row: SpendRow): SpendVerdict { return this.charge(row, false); }

  /** Missing usage is not free. Hold a conservative ceiling, separately from measured billing. */
  reserveUnreported(row: SpendRow): SpendVerdict {
    this.tallyFor(row.agentId); // load before adding, so this reservation is charged once
    const held = { at: this.now().toISOString(), row };
    this.write({ kind:"reservation", ...held });
    this.reservations.push(held);
    return this.charge(row, true);
  }

  private reservationPrice(row: SpendRow): number | undefined {
    const rate = this.deps.rates()[row.model];
    return rate === undefined ? undefined : (row.inputTokens * Math.max(rate.inputPerM, rate.cacheReadPerM ?? rate.inputPerM, rate.cacheWritePerM ?? rate.inputPerM) + row.outputTokens * rate.outputPerM) / 1e6;
  }

  private charge(row: SpendRow, reservation: boolean): SpendVerdict {
    if (row.rejection !== undefined) return { kind: "ok" };
    const tally = this.tallyFor(row.agentId);
    const price = reservation ? this.reservationPrice(row) : priceOf(row, this.deps.rates());
    const wake = this.wakeFor(row.agentId, row.turnId ?? "");
    if (reservation || !this.followsUsage) this.organisation.count(row);
    this.add(tally, row, price, reservation);
    this.add(wake, row, price, reservation);
    this.overBudget(row.principal);
    const limits = this.limitsOf(row.agentId);
    const name = this.deps.nameOf(row.agentId);
    const dayHit = (tally.spent + tally.reserved) >= limits.perDay || tally.unpricedTokens >= limits.perDayTokens;
    const wakeHit = (wake.spent + wake.reserved) >= limits.perWake || wake.unpricedTokens >= limits.perWakeTokens;
    if (this.budgetMode(row.agentId) === "alert") {
      if (dayHit && !tally.alerted) {
        tally.alerted = this.alertOnce(`spend day ${row.agentId} ${tally.day}`, 24, `${name} reached its daily spend line (${this.lineText("day", tally, limits)}). Work continues.`, row.agentId, {
          kind: "day", model: row.model, ...(row.turnId && { turnId: row.turnId }), amount: tally.spent + tally.reserved, reserved: tally.reserved,
          tokens: tally.unpricedTokens, limit: limits.perDay, tokenLimit: limits.perDayTokens,
        });
      }
      if (wakeHit && !wake.alerted) {
        wake.alerted = this.alertOnce(`spend wake ${row.agentId} ${row.turnId ?? ""}`, 1, `${name} reached its spend line for one wake (${this.lineText("wake", wake, limits)}). Work continues.`, row.agentId, {
          kind: "wake", model: row.model, ...(row.turnId && { turnId: row.turnId }), amount: wake.spent + wake.reserved, reserved: wake.reserved,
          tokens: wake.unpricedTokens, limit: limits.perWake, tokenLimit: limits.perWakeTokens,
        });
      }
      return { kind: "ok" };
    }
    if (dayHit && tally.pausedAt === undefined) {
      tally.pausedAt = this.now().toISOString();
      const report = this.report("day", name, tally, limits);
      return {
        kind: "hit_day",
        report,
        enforce: async () => {
          const reason = `spend limit: ${this.lineText("day", tally, limits)} reached on ${tally.day}`;
          this.pausedByUs.set(row.agentId, tally.day);
          this.write({ kind: "paused", at: this.now().toISOString(), agentId: row.agentId, day: tally.day });
          await this.deps.pause(row.agentId, reason);
          this.deps.notify(`${name} reached its daily spend line (${this.lineText("day", tally, limits)}) and is paused until tomorrow. Resume it or raise the line in Settings → Team → Agents.`, row.agentId, {
            kind: "day", paused: true, model: row.model, ...(row.turnId && { turnId: row.turnId }), amount: tally.spent + tally.reserved,
            reserved: tally.reserved, tokens: tally.unpricedTokens, limit: limits.perDay, tokenLimit: limits.perDayTokens,
          });
          this.deps.log(`${name} paused: ${reason}`);
        },
      };
    }
    if (wakeHit) return { kind: "hit_wake", report: this.report("wake", name, wake, limits) };
    const dayWarn = !tally.warnedDay && ((tally.spent + tally.reserved) >= limits.perDay * WARN_AT || tally.unpricedTokens >= limits.perDayTokens * WARN_AT);
    const wakeWarn = !wake.warned && ((wake.spent + wake.reserved) >= limits.perWake * WARN_AT || wake.unpricedTokens >= limits.perWakeTokens * WARN_AT);
    if (dayWarn) tally.warnedDay = true;
    if (wakeWarn) wake.warned = true;
    if (dayWarn || wakeWarn) {
      const parts = [
        ...(wakeWarn ? [`this wake has spent ${this.lineText("wake", wake, limits)}; at the line the turn ends and hands back`] : []),
        ...(dayWarn ? [`today you have spent ${this.lineText("day", tally, limits)}; at the line you are paused until tomorrow`] : []),
      ];
      return { kind: "warn", text: `[host] Spend: ${parts.join("; ")}. Finish what matters most first.${this.unpricedNote(wakeWarn ? wake : tally)}` };
    }
    return { kind: "ok" };
  }

  /** A new local day: the agents paused for spend are resumed, unless a person already did. Call on a timer. */
  async sweep(): Promise<string[]> {
    this.settleExpired();
    const today = dayOf(this.now());
    const resumed: string[] = [];
    for (const [agentId, day] of [...this.pausedByUs.entries()]) {
      if (day === today) continue;
      this.pausedByUs.delete(agentId);
      this.write({ kind: "resumed", at: this.now().toISOString(), agentId, day });
      if (!this.deps.isPaused(agentId)) continue;
      await this.deps.resume(agentId, `${PAUSE_BY}: a new day`);
      resumed.push(agentId);
      this.deps.log(`${this.deps.nameOf(agentId)} resumed: a new day after the ${day} spend line`);
    }
    return resumed;
  }

  /** The running total of one turn, made most recent; the least recent beyond the bound is forgotten. */
  private wakeFor(agentId: string, turnId: string): WakeTally {
    const key = `${agentId}\u0000${turnId}`;
    const wake = this.wakes.get(key) ?? { spent: 0, reserved: 0, unpricedTokens: 0, unpricedModels: new Set<string>(), warned: false };
    this.wakes.delete(key);
    this.wakes.set(key, wake);
    for (const oldest of this.wakes.keys()) {
      if (this.wakes.size <= OPEN_WAKES) break;
      this.wakes.delete(oldest);
    }
    return wake;
  }

  private add(into: { spent: number; reserved: number; unpricedTokens: number; unpricedModels: Set<string> }, row: Priceable, price: number | undefined, reservation = false): void {
    if (price !== undefined) { if (reservation) into.reserved += price; else into.spent += price; }
    else {
      into.unpricedTokens += row.inputTokens + row.outputTokens + row.cacheWriteTokens + Math.round(row.cacheReadTokens * (row.metering === "cache_unverified" ? 1 : CACHE_READ_WEIGHT)); // unchecked price: no discount
      into.unpricedModels.add(row.model);
    }
  }

  private lineText(which: "day" | "wake", of: { spent: number; reserved: number; unpricedTokens: number }, limits: SpendLimitConfig): string {
    const line = which === "day" ? limits.perDay : limits.perWake;
    const tokenLine = which === "day" ? limits.perDayTokens : limits.perWakeTokens;
    const parts = [`${money(of.spent + of.reserved)} of ${money(line)}`];
    if (of.unpricedTokens > 0) parts.push(`${tokens(of.unpricedTokens)} of ${tokens(tokenLine)} unpriced`);
    return parts.join(" and ") + (of.reserved > 0 ? ` (includes ${money(of.reserved)} reserved for unreported failed calls, not measured spend)` : "");
  }

  private unpricedNote(of: { unpricedModels: Set<string> }): string {
    return of.unpricedModels.size === 0 ? "" : ` Unpriced model${of.unpricedModels.size === 1 ? "" : "s"} (no rate in config.json, counted in tokens): ${[...of.unpricedModels].sort().join(", ")}.`;
  }

  private report(which: "day" | "wake", name: string, of: { spent: number; reserved: number; unpricedTokens: number; unpricedModels: Set<string> }, limits: SpendLimitConfig): string {
    const line = this.lineText(which, of, limits);
    return which === "wake"
      ? `I have reached my spend line for this wake (${line}), so I am stopping here and handing back what I have. Say "go on" to continue; the line is in Settings → Team → Agents.${this.unpricedNote(of)}`
      : `${name} has reached its daily spend line (${line}) and is paused until tomorrow. An admin can resume it or raise the line in Settings → Team → Agents.${this.unpricedNote(of)}`;
  }

  /** Today's running total for an agent, loaded from the ledger the first time the day is seen. */
  private tallyFor(agentId: string): Tally {
    const today = dayOf(this.now());
    if (this.loadedDay !== today) {
      this.days.clear();
      this.organisation.reset();
      this.wakes.clear();
      this.loadedDay = today;
      const rates = this.deps.rates();
      for (const row of this.deps.ledger()) {
        if (row.rejection !== undefined) continue;
        const tally = this.blank(row.agentId, today);
        this.organisation.count(row);
        this.add(tally, row, priceOf(row, rates));
      }
      for (const held of this.reservations) {
        if (dayOf(new Date(held.at)) !== today) continue;
        const tally = this.blank(held.row.agentId, today);
        this.organisation.count(held.row);
        this.add(tally, held.row, this.reservationPrice(held.row), true);
        this.add(this.wakeFor(held.row.agentId, held.row.turnId ?? ""), held.row, this.reservationPrice(held.row), true);
      }
    }
    return this.blank(agentId, today);
  }

  private blank(agentId: string, day: string): Tally {
    let tally = this.days.get(agentId);
    if (tally === undefined) {
      tally = { day, spent: 0, reserved: 0, unpricedTokens: 0, unpricedModels: new Set(), warnedDay: false };
      this.days.set(agentId, tally);
    }
    return tally;
  }

  private write(line: LedgerLine): void {
    if (!this.path) return;
    if (appendOrg(this.path, JSON.stringify(line))) return;
    if (line.kind === "usage-gap" || line.kind === "reservation" || line.kind === "org-budget") appendLineDurably(this.path, JSON.stringify(line));
    else appendLine(this.path, JSON.stringify(line));
  }

  private restore(path: string): void {
    const stored = controlText(path);
    if (stored === undefined && !existsSync(path)) return;
    for (const text of (stored ?? readFileSync(path, "utf8")).split("\n")) {
      if (text.trim() === "") continue;
      try {
        const line = JSON.parse(text) as LedgerLine;
        if (line.kind === "usage-gap") this.gapDay = line.day;
        else if (line.kind === "org-budget") this.organisation.apply(line);
        else if (line.kind === "limits") { if (line.limits === null) this.limits.delete(line.agentId); else this.limits.set(line.agentId, line.limits); }
        else if (line.kind === "alert" && Number.isFinite(line.expires)) this.rolling.set(line.scope, Math.max(this.rolling.get(line.scope) ?? 0, line.expires));
        else if (line.kind === "ceiling") this.emergency = line.ceiling ?? {};
        else if (line.kind === "budget") { if (line.mode === null) this.budgets.delete(line.agentId); else this.budgets.set(line.agentId, line.mode); }
        else if (line.kind === "operating") { if (line.mode === null) this.operating.delete(line.agentId); else this.operating.set(line.agentId, line.mode); }
        else if (line.kind === "paused") this.pausedByUs.set(line.agentId, line.day);
        else if (line.kind === "resumed") this.pausedByUs.delete(line.agentId);
        else if (line.kind === "reservation") this.reservations.push({ at: line.at, row: line.row });
      } catch {
        // A torn line is one setting lost, not a reason to run without any.
      }
    }
  }
}

/** The rows of today's usage ledger that this module counts: the successful ones, with their day taken from `at`. */
export function todaysRows(records: readonly (SpendRow & { at?: string })[], now: Date): SpendRow[] {
  const today = dayOf(now);
  return records.filter(record => record.at !== undefined && dayOf(new Date(record.at)) === today);
}
