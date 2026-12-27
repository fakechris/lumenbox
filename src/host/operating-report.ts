import { controlText } from "./org-db.ts";
/**
 * The `agentbox doctor` lines on how this installation treats its lines (INV-3001): which only
 * alert and which stop work. Read only, from the roster's mode, the policy's emergency ceiling and
 * the Admin's per-agent choices in the spend ledger.
 */

import { existsSync, readFileSync } from "node:fs";
import { effectiveBudget } from "./spend-limits.ts";
import type { PolicyLimits } from "./policy-limits.ts";

type Line = { kind?: string; agentId?: string; mode?: string | null; ceiling?: { budgetTokens?: number; perAgentBudgetTokens?: number } };

function ledgerLines(ledgerPath: string): Line[] {
  const stored = controlText(ledgerPath);
  if (stored === undefined && !existsSync(ledgerPath)) return [];
  const lines: Line[] = [];
  for (const text of (stored ?? readFileSync(ledgerPath, "utf8")).split("\n")) {
    try { lines.push(JSON.parse(text) as Line); } catch { /* a torn or empty line says nothing */ }
  }
  return lines;
}

/** The agents an Admin put back on stopping lines, as the spend ledger last says. */
export function stoppingAgents(ledgerPath: string): string[] {
  const modes = new Map<string, string | null>(), budgets = new Map<string, string | null>();
  for (const line of ledgerLines(ledgerPath)) {
    if (!line.agentId) continue;
    if (line.kind === "operating") modes.set(line.agentId, line.mode ?? null);
    if (line.kind === "budget") budgets.set(line.agentId, line.mode ?? null);
  }
  return [...new Set([...modes.keys(), ...budgets.keys()])].filter(id =>
    effectiveBudget(budgets.get(id), modes.get(id)) === "stop").sort();
}

/** The emergency ceiling an Admin set in Settings (INV-3002), as the spend ledger last says. */
export function adminCeiling(ledgerPath: string): { budgetTokens?: number; perAgentBudgetTokens?: number } {
  return ledgerLines(ledgerPath).filter(line => line.kind === "ceiling").at(-1)?.ceiling ?? {};
}

function ceiling(limits: Pick<PolicyLimits, "budgetTokens" | "perAgentBudgetTokens" | "perPrincipalBudgetTokens" | "budgetWindowHours">): string {
  const set = [
    ...(limits.budgetTokens !== undefined ? [`installation ${limits.budgetTokens}`] : []),
    ...(limits.perAgentBudgetTokens !== undefined ? [`each agent ${limits.perAgentBudgetTokens}`] : []),
    ...(limits.perPrincipalBudgetTokens !== undefined ? [`each person ${limits.perPrincipalBudgetTokens}`] : []),
  ];
  return set.length === 0 ? "off (none set in Settings or on the host)" : `${set.join(", ")} tokens per ${limits.budgetWindowHours}h`;
}

export function operatingReport(organisation: boolean, limits: Pick<PolicyLimits, "budgetTokens" | "perAgentBudgetTokens" | "perPrincipalBudgetTokens" | "budgetWindowHours">, stopping: readonly string[]): string[] {
  return [
    organisation ? "operating: organisation — agents run continuously" : "operating: personal — budgets alert by default",
    "  alert only (admins told once per line per window): spend per wake and per day, a Goal's budget",
    "  stop: a person's stop or pause, approvals and policy gates, an agent found stuck repeating itself or looping",
    `  emergency token ceiling (stops; an Admin sets it in Settings, the host by environment): ${ceiling(limits)}`,
    `  agents an Admin put back on stopping lines: ${stopping.length === 0 ? "none" : stopping.join(", ")}`,
  ];
}
