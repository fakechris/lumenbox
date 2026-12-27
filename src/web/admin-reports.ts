/** The reports an Admin reads: what was spent, what it went on, and how the work went. Each only reads. The caller has checked the role. */

import type { IncomingMessage } from "node:http";
import type { Orchestrator } from "../host/orchestrator.ts";
import type { Rates } from "../host/spend.ts";
import { cacheReport } from "./cache-insights-route.ts";
import { healthReportFor } from "./health-report-route.ts";
import type { Reach, Reader } from "./reach.ts";
import { spendFor } from "./spend-route.ts";
import { usageReportFor } from "./usage-report-route.ts";

const REPORTS = ["GET /api/cache-insights", "GET /api/spend", "GET /api/usage-report", "GET /api/health-report"] as const;
type Report = (typeof REPORTS)[number];
export const isAdminReport = (route: string): route is Report => (REPORTS as readonly string[]).includes(route);

export async function adminReport(route: Report, url: URL, host: Orchestrator, who: Reader | undefined, reach: Reach, rates: Rates, req: IncomingMessage): Promise<{ status: number; body: unknown }> {
  if (route === "GET /api/cache-insights") return cacheReport(url.searchParams, host.usage, who, reach, rates);
  if (route === "GET /api/spend") return spendFor(url, host, who, reach, rates, req);
  return { status: 200, body: await (route === "GET /api/usage-report" ? usageReportFor(url, host, who, reach, rates) : healthReportFor(url, host, who, reach)) };
}

/** The general usage feed is available to members. Host deployment diagnostics stay on the admin route. */
export function usageFeed({ buildStamp, requestPhase, prefixChange, prefixGap, contextReduction, ...row }: import("../host/usage.ts").UsageRecord) {
  return row;
}
