/**
 * The help webhook in Settings (INV-3000): where its events go, its signing secret, a test event and
 * what was delivered. Admin only. A secret is in a reply twice: when a target is first set and when
 * it is rotated; never when it is read.
 */

import type { WriteAdminAct } from "../host/admin-ledger.ts";
import { HELP_EVENT_SCHEMA_VERSION } from "../host/help-events.ts";
import { badTargetUrl, ORG_SCOPE, type NotifyTargets } from "../host/notify-targets.ts";
import { unrecorded } from "./admin-act.ts";
import { apiError } from "./api-error.ts";
import type { helpWebhook } from "./help-webhook.ts";

export interface HelpWebhookRouteDeps {
  targets: NotifyTargets;
  hook: Pick<ReturnType<typeof helpWebhook>, "test" | "deliveries">;
  readJson: () => Promise<Record<string, unknown>>;
  refusedAdmin: () => boolean;
  agentIds: () => string[];
  record: WriteAdminAct;
}

export async function helpWebhookRoute(route: string, deps: HelpWebhookRouteDeps): Promise<{ status: number; body: unknown } | undefined> {
  if (!/^(GET|POST) \/api\/help-webhook(\/(rotate|remove|test))?$/.test(route) || route.startsWith("GET /api/help-webhook/")) return undefined;
  if (deps.refusedAdmin()) return { status: 0, body: null };
  if (route === "GET /api/help-webhook") return { status: 200, body: { schemaVersion: HELP_EVENT_SCHEMA_VERSION, targets: deps.targets.list(), deliveries: deps.hook.deliveries() } };
  const body = await deps.readJson();
  const scope = typeof body.scope === "string" && body.scope !== "" ? body.scope : ORG_SCOPE;
  if (scope !== ORG_SCOPE && !deps.agentIds().includes(scope)) return { status: 404, body: apiError("agent-unknown", { agent: scope }) };
  if (route === "POST /api/help-webhook") {
    const url = String(body.url ?? ""), bad = badTargetUrl(url);
    if (bad !== undefined) return { status: 400, body: apiError("help-webhook-url", { reason: bad }) };
    const refused = unrecorded(deps.record, { act: "notify.webhook-set", subject: scope }); if (refused) return refused;
    const set = deps.targets.set(scope, url);
    return set.ok ? { status: 200, body: { scope, ...(set.secret !== undefined ? { secret: set.secret } : {}) } } : { status: 400, body: apiError("help-webhook-url", { reason: set.reason }) };
  }
  if (deps.targets.byScope(scope) === undefined) return { status: 404, body: apiError("help-webhook-unknown", { scope }) };
  if (route === "POST /api/help-webhook/rotate") {
    const refused = unrecorded(deps.record, { act: "notify.webhook-rotate", subject: scope }); if (refused) return refused;
    return { status: 200, body: { scope, secret: deps.targets.rotate(scope) } };
  }
  if (route === "POST /api/help-webhook/remove") {
    const refused = unrecorded(deps.record, { act: "notify.webhook-remove", subject: scope }); if (refused) return refused;
    return { status: 200, body: { scope, removed: deps.targets.remove(scope) } };
  }
  if (route === "POST /api/help-webhook/test") return { status: 200, body: { scope, ...(await deps.hook.test(scope)) } };
  return undefined;
}
