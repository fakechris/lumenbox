import { apiError } from "./api-error.ts";
import { agentboxHome } from "../config.ts";
import { insights, type Filters } from "../host/cache-insights.ts";
import type { Rates } from "../host/spend.ts";
import { usageLogPath, type UsageLog } from "../host/usage.ts";
import { readsAll, type Reader, type Reach } from "./reach.ts";

// Only called by the admin report dispatcher. Retain the usage page's agent boundary.
export async function cacheReport(params: URLSearchParams, usage: Pick<UsageLog, "everything">, who: Reader | undefined,
  reach: Pick<Reach, "agent">, rates: Rates, home?: string) {
  const from = Number(params.get("from") ?? -Infinity), to = Number(params.get("to") ?? Infinity);
  if (!(from < to)) return { status: 400, body: apiError("cache-interval") };
  const filters: Filters = { from, to, rates };
  for (const key of ["phase", "scope", "routine", "model", "provider", "deployment"] as const) {
    const value = params.get(key);
    if (value) filters[key] = value;
  }
  const record = usage.everything();
  if (!readsAll(who)) {
    const allowed = new Map<string, boolean>();
    const visible = ({ agentId }: { agentId: string }) => {
      if (!allowed.has(agentId)) allowed.set(agentId, reach.agent(agentId));
      return allowed.get(agentId);
    };
    record.sums = record.sums.filter(visible);
    record.rows = record.rows.filter(visible);
  }
  return { status: 200, body: await insights(home ?? agentboxHome(), record, filters, home === undefined ? usageLogPath() : undefined) };
}
