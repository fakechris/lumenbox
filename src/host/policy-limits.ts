/**
 * The limits a gate enforces, as configuration states them: budgets, wake rate, the approval
 * lists and the tier gate's mode. Its own module so the gate's file can stay under its ceiling;
 * `policy.ts` reads them from the environment (`defaultLimits`) and re-exports the type.
 */

import type { TierGateMode } from "./side-effects.ts";
import { isHostCommand } from "./local-tool-names.ts";

export interface PolicyLimits {
  /**
   * Tokens this box may spend in a rolling window before every model call is refused.
   *
   * Undefined means no ceiling, which is today's behaviour and is stated rather than defaulted to
   * some number that would surprise someone.
   */
  budgetTokens?: number;
  /**
   * A ceiling each person's own spend may not cross in the window — "no one channel
   * user gets more than X". Distinct from the box-wide budgetTokens, which caps
   * everyone together; a run can be under the box budget and over one person's.
   */
  perPrincipalBudgetTokens?: number;
  /**
   * A ceiling on one *agent's* own spend in the window — its allowance.
   *
   * The unit a person means by "give it a daily budget and let it decide inside that":
   * the budget belongs to the worker, not to the human who asked and not to the whole
   * box. Without it the only way to bound an agent that acts on its own — a routine it
   * wrote for itself — was to forbid it from acting on its own, which trades a large
   * capability for a small risk that was already measurable.
   */
  perAgentBudgetTokens?: number;
  /** The window the budget applies over, in hours. */
  budgetWindowHours: number;
  /** How many times one agent may wake teammates in the window below. */
  wakesPerWindow: number;
  wakeWindowMinutes: number;
  /**
   * Tools whose calls need a person's consent, by name.
   *
   * Empty by default. Turning this on for `bash` would ask about every command, which trains a
   * person to click through — so the useful configuration is narrow, and the mechanism exists
   * before the policy does.
   */
  approvalRequiredTools: readonly string[];
  /**
   * Shell commands matching any of these need consent, whatever the tool.
   *
   * Substring matches on the command line, because that is the level a person can actually review.
   * Regular expressions were considered and rejected: an operator writing one under time pressure
   * gets it subtly wrong, and a policy that fails open is worse than none.
   */
  approvalRequiredCommands: readonly string[];
  /**
   * The side-effect tier gate (INV-691): `shadow` records what it would have asked and changes
   * nothing, `enforce` asks, `off` does neither. Absent means shadow. `AGENTBOX_TIER_GATE`.
   */
  tierGate?: TierGateMode;
}

/** The environment's limits with an Admin's emergency ceiling over them (INV-3002): of two lines set, the lower. */
export function withCeiling(limits: PolicyLimits, admin: { budgetTokens?: number; perAgentBudgetTokens?: number } | undefined): PolicyLimits {
  const lower = (a?: number, b?: number) => (a === undefined ? b : b === undefined ? a : Math.min(a, b));
  return { ...limits, budgetTokens: lower(limits.budgetTokens, admin?.budgetTokens), perAgentBudgetTokens: lower(limits.perAgentBudgetTokens, admin?.perAgentBudgetTokens) };
}

export interface SpendBudgetReaders {
  overBudget?: () => boolean;
  limits: PolicyLimits;
  /**
   * Tells the admins a ceiling refused a call, once per scope per window (INV-3001). These rolling
   * budgets are the emergency ceiling: unset by default, set only by the operator in the host's
   * environment, and the one spend line that still stops an organisation's work.
   */
  alert?: (scope: string, hours: number) => void;
  nowMs: number;
  spentSince: (sinceMs: number) => number;
  spentSincePrincipal: (sinceMs: number, principalId: string) => number;
  spentSinceAgent: (sinceMs: number, agentId: string) => number;
  spendUnavailable: () => string | undefined;
}

/** Evaluates per-agent, per-principal, and box-wide rolling token budgets (moved out of policy.ts to keep it under ceiling). */
export function evaluateSpendBudget(
  readers: SpendBudgetReaders,
  principalId?: string,
  agentId?: string
): { allow: true } | { allow: false; reason: string } {
  const { limits, nowMs } = readers;
  if (readers.overBudget?.()) return { allow:false, reason:readers.spendUnavailable() !== undefined
    ? "Daily spending cannot be measured. Contact an administrator." : "Daily organisation budget reached. Wait for the next day or contact an administrator." };
  const windowMs = Math.max(0, limits.budgetWindowHours) * 3_600_000;
  if (limits.perAgentBudgetTokens !== undefined && agentId !== undefined) {
    const mine = readers.spentSinceAgent(nowMs - windowMs, agentId);
    if (mine >= limits.perAgentBudgetTokens) {
      readers.alert?.(`agent ${agentId}`, limits.budgetWindowHours);
      return {
        allow: false,
        reason:
          `You have spent ${mine} tokens in the last ${limits.budgetWindowHours}h, at or ` +
          `over your ${limits.perAgentBudgetTokens}-token allowance. Nothing further will run for you until the ` +
          `window rolls over or someone raises it. Stop here and say so — including stopping ` +
          `any routine of your own that is asking for this.`,
      };
    }
  }
  if (limits.perPrincipalBudgetTokens !== undefined && principalId !== undefined) {
    const theirs = readers.spentSincePrincipal(nowMs - windowMs, principalId);
    if (theirs >= limits.perPrincipalBudgetTokens) {
      readers.alert?.(`person ${principalId}`, limits.budgetWindowHours);
      return {
        allow: false,
        reason:
          `This person has spent ${theirs} tokens in the last ${limits.budgetWindowHours}h, ` +
          `at or over their ${limits.perPrincipalBudgetTokens}-token cap. No further model calls will be made on their ` +
          `behalf until the window rolls over or the cap is raised. Stop here and say so.`,
      };
    }
  }
  const budget = limits.budgetTokens;
  if (budget === undefined) return { allow: true };
  const unavailable = readers.spendUnavailable();
  if (unavailable !== undefined) {
    readers.alert?.("the installation (usage unavailable)", limits.budgetWindowHours);
    return {
      allow: false,
      reason:
        `This box has a ${budget}-token budget and its spending cannot be measured: ` +
        `${unavailable}. Refusing rather than assuming nothing has been spent — that assumption ` +
        `is exactly how a ceiling stops applying at the moment its accounting breaks. Stop here ` +
        `and say so.`,
    };
  }
  const spent = readers.spentSince(nowMs - windowMs);
  if (spent < budget) return { allow: true };
  readers.alert?.("the installation", limits.budgetWindowHours);
  return {
    allow: false,
    reason:
      `This box has spent ${spent} tokens in the last ${limits.budgetWindowHours}h, ` +
      `which is at or over its ${budget} budget. No further model calls will be made until the ` +
      `window rolls over or the budget is raised. Stop here and say so.`,
  };
}

/** Whether the installation's configuration says this call asks: its lists, and the two that are not configurable off. */
export function listedForApproval(limits: Pick<PolicyLimits, "approvalRequiredTools" | "approvalRequiredCommands">, request: { tool: string; input: Record<string, unknown>; irreversible?: string | undefined }): boolean {
  // Host execution always asks, by construction rather than by configuration: it is
  // the one tool that runs outside the box, and an operator turning it off is done
  // by not enabling it at all, not by trusting an empty approval list.
  if (isHostCommand(request.tool)) return true;
  // The box saw a payment, a publish, a delete, an authorisation. Not configurable off:
  // the operator's lists say which tools always ask; this says this call must.
  if (request.irreversible !== undefined) return true;
  if (limits.approvalRequiredTools.includes(request.tool)) return true;
  const command = typeof request.input.command === "string" ? request.input.command : "";
  if (command === "") return false;
  return limits.approvalRequiredCommands.some(needle => command.includes(needle));
}
