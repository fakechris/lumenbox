import { runtimeNotice } from "./runtime-notice.ts";
/** Each agent's spend lines and today's spend, read and set from the page (INV-1615): admin only, like the roster. */

import type { AgentRegistry } from "../agents/registry.ts";
import type { WriteAdminAct } from "../host/admin-ledger.ts";
import { unrecorded } from "./admin-act.ts";
import type { BudgetMode, OperatingMode, SpendLimitConfig, SpendLimits, SpendToday } from "../host/spend-limits.ts";
import { apiError } from "./api-error.ts";

/** Keep policy targets independent of visibility. Only attach labels from the readable roster. */
export function spendRoster(registry: Pick<AgentRegistry, "list" | "tryGet">, readable: (id: string) => boolean) {
  return {
    agentIds: () => registry.list().map(agent => agent.id),
    agentName(id: string) {
      const profile = readable(id) ? registry.tryGet(id)?.profile : undefined;
      return profile && !profile.hidden ? profile.name : undefined;
    },
  };
}

export async function spendLimitRoute(
  route: string,
  limits: SpendLimits,
  deps: { readJson: () => Promise<Record<string, unknown>>; refusedAdmin: () => boolean; agentIds: () => string[]; agentName?: (id: string) => string | undefined; record: WriteAdminAct },
  notices?: Pick<import("./admin-alerts.ts").AdminAlerts, "configure" | "view" | "runtime">
): Promise<{ status: number; body: unknown } | undefined> {
  if (route === "POST /api/admin/runtime-alerts") {
    if (deps.refusedAdmin()) return { status: 0, body: null };
    const body = await deps.readJson();
    const event = body && runtimeNotice(body, Math.floor(Date.now() / 1000));
    if (!event || !notices || typeof body.agentId !== "string" || !deps.agentName?.(body.agentId)) {
      return { status: 400, body: { ok: false } };
    }
    const refused = unrecorded(deps.record, { act: "runtime.notice", subject: body.agentId, after: JSON.stringify(event) });
    if (refused) return refused;
    const item = notices.runtime(body.agentId, event);
    return item ? { status: 200, body: { id: item.id, statuses: item.deliveries.map(d => d.status) } }
      : { status: 409, body: { ok: false } };
  }
  if (route === "GET /api/agents/spend-limits") {
    if (deps.refusedAdmin()) return { status: 0, body: null };
    const row = (id: string): SpendToday & { name?: string; budgetMode: BudgetMode; operating?: OperatingMode } => {
      const operating = limits.operatingOf(id);
      const name = deps.agentName?.(id);
      return { ...limits.today(id), ...(name ? { name } : {}), budgetMode: limits.budgetMode(id), ...(operating !== undefined ? { operating } : {}) };
    };
    const agents = Object.fromEntries(deps.agentIds().map(id => [id, row(id)]));
    return { status: 200, body: { agents, notices: notices?.view(), ...(limits.alertsOnly() ? { alertsOnly: true } : {}), ceiling: limits.ceiling(), pausedForSpend: limits.pausedForSpend() } };
  }
  if (route !== "POST /api/agents/spend-limits") return undefined;
  if (deps.refusedAdmin()) return { status: 0, body: null };
  const body = await deps.readJson();
  if (body.notice !== undefined) {
    const change = body.notice as { key?: string; level?: "all" | "limits" | "off" } | null;
    if (!notices || !change || typeof change.key !== "string" || !change.level || !["all", "limits", "off"].includes(change.level) ||
        !notices.view().targets?.some(t => t.key === change.key)) return { status: 400, body: apiError("spend-operating-invalid") };
    const refused = unrecorded(deps.record, { act: "spend.limits", subject: change.key, after: JSON.stringify({ notice: change.level }) });
    if (refused) return refused;
    return notices.configure(change.key, change.level) ? { status: 200, body: { ok: true } } : { status: 409, body: apiError("spend-operating-invalid") };
  }
  // The emergency ceiling (INV-3002): installation-wide, so no agent; a number sets a line, null or "" clears it.
  if (body.ceiling !== undefined && body.ceiling !== null && typeof body.ceiling === "object") {
    const asked = body.ceiling as Record<string, unknown>, next: { budgetTokens?: number | null; perAgentBudgetTokens?: number | null } = {};
    for (const key of ["budgetTokens", "perAgentBudgetTokens"] as const) {
      if (asked[key] !== undefined) next[key] = asked[key] === null || asked[key] === "" ? null : Number(asked[key]);
    }
    const refused = unrecorded(deps.record, { act: "spend.ceiling", after: JSON.stringify(next) }); if (refused) return refused;
    try { return { status: 200, body: { ceiling: limits.setCeiling(next) } }; }
    catch (error) {
      if (Object.values(next).every(value => value === null || (Number.isInteger(value) && value > 0))) throw error;
      return { status: 400, body: apiError("ceiling-positive") };
    }
  }
  const id = String(body.id ?? "");
  if (!deps.agentIds().includes(id)) return { status: 404, body: apiError("agent-unknown", { agent: id }) };
  if (body.budgetMode !== undefined) {
    const mode = body.budgetMode;
    if (mode !== null && mode !== "alert" && mode !== "stop") return { status: 400, body: apiError("spend-operating-invalid") };
    const refused = unrecorded(deps.record, { act: "spend.limits", subject: id, after: JSON.stringify({ budgetMode: mode }) });
    if (refused) return refused;
    limits.setBudgetMode(id, mode);
    return { status: 200, body: { ...limits.today(id), budgetMode: limits.budgetMode(id) } };
  }
  // An organisation agent's operating mode (INV-3001): "stops" puts it back on stopping lines, null back on the organisation default.
  if (body.operating !== undefined) {
    const mode = body.operating === null || body.operating === "" ? null : body.operating;
    if (mode !== null && mode !== "continuous" && mode !== "stops") return { status: 400, body: apiError("spend-operating-invalid") };
    const refused = unrecorded(deps.record, { act: "spend.operating", subject: id, after: mode ?? "default" }); if (refused) return refused;
    limits.setOperating(id, mode);
    return { status: 200, body: { ...limits.today(id), ...(mode !== null ? { operating: mode } : {}) } };
  }
  // null, or an empty object, puts the agent back on the defaults; a number sets that one line.
  const asked: Partial<SpendLimitConfig> = {};
  for (const key of ["perDay", "perWake", "perDayTokens", "perWakeTokens"] as const) {
    const raw = body[key];
    if (raw === undefined || raw === null || raw === "") continue;
    asked[key] = Number(raw);
  }
  const reset = body.limits === null || Object.keys(asked).length === 0;
  const refused = unrecorded(deps.record, { act: "spend.limits", subject: id, after: reset ? "default" : JSON.stringify(asked) }); if (refused) return refused;
  try {
    limits.setLimits(id, body.limits === null || Object.keys(asked).length === 0 ? null : asked);
  } catch (error) {
    if (Object.values(asked).every(value => Number.isFinite(value) && value > 0)) throw error;
    return { status: 400, body: apiError("spend-positive") };
  }
  return { status: 200, body: { ...limits.today(id), budgetMode: limits.budgetMode(id) } };
}
