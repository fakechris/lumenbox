import type { DeliveryRecovery, RecoveryView } from "../host/delivery-recovery.ts";
import { apiError } from "./api-error.ts";
import type { WriteAdminAct } from "../host/admin-ledger.ts";
import { unrecorded } from "./admin-act.ts";
import { mayActOn, type ReplyStanding } from "./reply-owner.ts";

/**
 * Reading, sending or discarding a reply that is still owed (INV-2849). Whose it is decides (reply-owner.ts):
 *
 *   - the person it answers reads its words and sends it again or discards it. That is their own reply, not an
 *     administration act: who did it is on the reply's own record (the dispositions ledger's `by`);
 *   - an Admin who is not that person is given the operational fact — which agent, which chat, when, why — without the
 *     words and without the two acts, which are refused;
 *   - a reply that is nobody's the roster can name is an Admin's to settle, as every held reply used to be: then
 *     `delivery.send` / `delivery.discard` is written first, naming the agent and the reply by its title, and when it
 *     cannot be, the reply stays where it is (docs/111 §7, INV-2366);
 *   - anybody else is told there is no such reply.
 */

/** What an Admin sees of somebody else's reply: that it did not go out, never what it says, and nothing to act with. */
function operational(row: RecoveryView): RecoveryView {
  const { id, agentId, destination, at, phase, source, reason } = row;
  return { id, agentId, destination, at, phase, source, reason, title: "", conversation: "", content: "", contentIncluded: false, canSend: false, canDiscard: false, token: "" };
}

export function recordUnownedReply(record: WriteAdminAct, row: RecoveryView, action: "discard" | "send") {
  return unrecorded(record, { act: action === "discard" ? "delivery.discard" : "delivery.send", subject: row.agentId, operation: row.id,
    items: [{ kind: "reply", title: row.title.slice(0, 120), action }] });
}

export async function deliveryRecoveryRoute(route: string, url: URL, deps: {
  recovery: DeliveryRecovery;
  /** Refuses (and answers) who may not act on the page at all. */
  refused: () => boolean;
  readJson: () => Promise<Record<string, unknown>>;
  /** Legacy reach; when omitted, reply ownership alone decides. */
  mayRead?: ((row: Pick<RecoveryView, "agentId" | "taskId">) => boolean) | undefined;
  /** Where the caller stands on this reply. */
  standing: (id: string) => ReplyStanding;
  by: string;
  record: WriteAdminAct;
}) {
  if (route !== "GET /api/deliveries/recovery" && route !== "POST /api/deliveries/recovery") return undefined;
  if (deps.refused()) return { status: 0, body: {} };
  const seen = (row: RecoveryView): (RecoveryView & { standing: ReplyStanding }) | undefined => {
    const standing = deps.standing(row.id);
    if (standing === "none" || (standing !== "owner" && deps.mayRead?.(row) === false)) return undefined;
    return { ...(mayActOn(standing) ? row : operational(row)), standing };
  };
  try {
    if (route.startsWith("GET")) {
      const id = url.searchParams.get("id");
      if (!id) {
        const rows = deps.recovery.list(Number(url.searchParams.get("limit") ?? 50), Number(url.searchParams.get("offset") ?? 0), delivery => deps.standing(delivery.id) !== "none");
        return { status: 200, body: { replies: rows.flatMap(row => seen(row) ?? []) } };
      }
      const row = deps.recovery.preview(id), shown = row && seen(row);
      return shown ? { status: 200, body: { reply: shown } } : { status: 404, body: apiError("delivery-unknown") };
    }
    const body = await deps.readJson(), id = String(body.id ?? ""), token = String(body.token ?? "");
    const row = deps.recovery.preview(id), shown = row && seen(row);
    if (!row || !shown) return { status: 404, body: apiError("delivery-unknown") };
    if (!mayActOn(shown.standing)) return { status: 403, body: apiError("delivery-not-yours") };
    if (body.action !== "discard" && body.action !== "send") return { status: 400, body: apiError("delivery-action") };
    if (shown.standing === "unowned") {
      const refusal = recordUnownedReply(deps.record, row, body.action);
      if (refusal) return refusal;
    }
    const reply = body.action === "discard" ? deps.recovery.discard(id, token, deps.by) : await deps.recovery.send(id, token, deps.by);
    return { status: 200, body: { reply: { ...reply, standing: shown.standing } } };
  } catch (error) { return { status: 409, body: apiError("delivery-refused", { reason: error instanceof Error ? error.message : "unavailable" }) }; }
}
