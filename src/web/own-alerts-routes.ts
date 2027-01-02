/** Settings → Mine → Notifications: which alerts an Admin gets in their own private chats (docs/138 §5.1). Nobody reads or sets another Admin's. */
import type { WriteAdminAct } from "../host/admin-ledger.ts";
import { unrecorded } from "./admin-act.ts";
import type { AdminAlerts } from "./admin-alerts.ts";
import { apiError } from "./api-error.ts";

const LEVELS = ["all", "limits", "off"] as const;

export async function ownAlertsRoute(route: string, alerts: Pick<AdminAlerts, "own" | "configure">,
  deps: { readJson: () => Promise<Record<string, unknown>>; refusedAdmin: () => boolean; record: WriteAdminAct; self?: string }): Promise<{ status: number; body: unknown } | undefined> {
  if (route !== "GET /api/me/alerts" && route !== "POST /api/me/alerts") return undefined;
  if (deps.refusedAdmin()) return { status: 0, body: null };
  const mine = alerts.own(deps.self);
  if (mine === undefined) return { status: 503, body: apiError("alerts-unreadable") };
  if (route === "GET /api/me/alerts") return { status: 200, body: { chats: mine } };
  const body = await deps.readJson(), level = LEVELS.find(one => one === body.level);
  if (typeof body.key !== "string" || level === undefined) return { status: 400, body: apiError("body-invalid") };
  // Somebody else's chat reads as one that is not there.
  if (!mine.some(chat => chat.key === body.key)) return { status: 404, body: apiError("alerts-chat-gone") };
  const refused = unrecorded(deps.record, { act: "alerts.level", subject: body.key.slice(0, 8), after: level });
  if (refused) return refused;
  if (!alerts.configure(deps.self, body.key, level)) return { status: 503, body: apiError("alerts-unreadable") };
  return { status: 200, body: { chats: alerts.own(deps.self) } };
}
