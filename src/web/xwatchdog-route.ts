/**
 * The xwatchdog audit stream (`GET /api/xwatchdog/events`), moved out of server.ts as it stood.
 *
 * The behaviour audit is an admin's to read, not any signed-in session's: it is the record of what
 * people did on a company jump box, bound to their identity.
 */

import type { BoxClient } from "../box/client.ts";
import { apiError } from "./api-error.ts";

export async function xwatchdogEventsRoute(
  route: string,
  url: URL,
  deps: { refused: () => boolean; client: (boxId: string | undefined) => BoxClient | undefined; ownBoxId: string; send: (status: number, body: unknown) => void; log: (line: string) => void }
): Promise<boolean> {
  if (route !== "GET /api/xwatchdog/events") return false;
  if (deps.refused()) return true;
  const boxId = url.searchParams.get("boxId") ?? undefined;
  const since = Number(url.searchParams.get("since") ?? 0);
  const limit = Math.min(Number(url.searchParams.get("limit") ?? 100) || 100, 500);
  const tail = url.searchParams.get("tail") === "1" || url.searchParams.get("tail") === "true";
  const epoch = url.searchParams.get("epoch") ?? undefined; // the sequence space `since` came from (INV-2952)
  const client = deps.client(boxId);
  if (!client) {
    deps.send(404, apiError("box-client-missing"));
    return true;
  }
  try {
    const result = await client.xwatchdogEvents(since, limit, tail, epoch);
    // A killed or unreachable auditor on a session that can sudo is the thing an operator
    // must not miss. Logged here (the host, which the box user does not control) and
    // flagged in the payload so the audit view can show the session red.
    if (result.at_risk === true) {
      deps.log(`[audit] HIGH-RISK: xwatchdog not answering on box ${boxId ?? deps.ownBoxId} — auditor may be down or killed`);
    }
    deps.send(200, { ...result, boxId: boxId ?? deps.ownBoxId });
  } catch (error) {
    deps.send(502, { ...apiError("watchdog-query-failed", { detail: error instanceof Error ? error.message : String(error) }) });
  }
  return true;
}
