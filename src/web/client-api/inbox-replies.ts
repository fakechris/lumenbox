import type { AdminActor } from "../../host/admin-ledger.ts";
import type { DeliveryRecovery, RecoveryView, UnsentReply } from "../../host/delivery-recovery.ts";
import { mayActOn, type ReplyStanding } from "../reply-owner.ts";
import { replyIdOf } from "./change-ledger.ts";
import { type Call, type ClientPerson, refuse } from "./frame.ts";
import { deciderOf } from "./inbox.ts";
import { apiTime } from "./times.ts";
import { sightOf } from "./visibility.ts";

export interface InboxReplyAccess {
  recovery: Pick<DeliveryRecovery, "preview" | "send" | "discard">;
  standing(id: string, person: ClientPerson): ReplyStanding;
  pending(): readonly (UnsentReply & { ownerId?: string })[];
  recordUnowned(row: RecoveryView, action: "discard" | "send", actor: AdminActor): boolean;
}

/** Also checked before a replay: a former owner cannot recover an answer under the same key. */
function authorizedReply(call: Call) {
  const access = call.deps.decisions.replies, itemId = String(call.params.id);
  const id = replyIdOf(itemId);
  if (access === undefined || id === undefined) return refuse("api-not-found");
  const { person } = call.caller!;
  if (person.role === "viewer") return refuse("api-role-needed");
  const standing = access.standing(id, person);
  if (!mayActOn(standing)) return refuse("api-not-found");
  if (standing === "unowned" && call.deps.installationMode() !== "organisation") {
    const view = access.recovery.preview(id), sight = sightOf(call);
    const task = call.deps.world.tasks().find(row => row.id === view?.taskId);
    if (view === undefined || !sight.agent(view.agentId) || (task !== undefined && !sight.task(task))) return refuse("api-not-found");
  }
  return { access, itemId, id, standing };
}

const canDiscardNow = (view: RecoveryView): boolean => view.canDiscard && view.phase !== "sending";

export function getInboxReply(call: Call) {
  const { access, itemId, id } = authorizedReply(call);
  const pending = access.pending().find(reply => reply.id === id);
  if (pending === undefined) return refuse("api-not-found");
  const view = access.recovery.preview(id);
  if (view === undefined) return refuse("api-not-found");
  return {
    id: itemId, destination: view.destination, at: apiTime(pending.at), content: view.content,
    fate: pending.fateKnown ? "not-sent" : "unknown",
    canResend: view.canSend, canDiscard: canDiscardNow(view), recoveryToken: view.token,
  };
}

export function authorizeInboxReply(call: Call): void { authorizedReply(call); }

export async function recoverInboxReply(call: Call) {
  const { access, itemId, id, standing } = authorizedReply(call);
  const view = access.pending().some(reply => reply.id === id) ? access.recovery.preview(id) : undefined;
  if (view === undefined) return refuse("api-not-found");
  const { action, recoveryToken } = call.body as { action: string; recoveryToken: string };
  if (action !== "resend" && action !== "discard") return refuse("api-param-invalid", { name: "action", why: "resend or discard" });
  if (recoveryToken !== view.token || !(action === "resend" ? view.canSend : canDiscardNow(view))) return refuse("reply-recovery-refused");
  const actor = deciderOf(call);
  if (standing === "unowned") {
    const { person, credential } = call.caller!;
    if (!access.recordUnowned(view, action === "resend" ? "send" : "discard", {
      by: person.id, role: person.role, ...(credential.kind === "device" ? { device: credential.id } : {}),
    })) return refuse("admin-ledger-failed");
  }
  let phase: string;
  try {
    phase = (action === "resend" ? await access.recovery.send(id, recoveryToken, actor) : access.recovery.discard(id, recoveryToken, actor)).phase;
  } catch {
    return refuse("reply-recovery-refused");
  }
  await call.deps.decisions.noteInbox();
  return { id: itemId, outcome: phase === "sent" || phase === "discarded" ? phase : "unconfirmed", at: apiTime(new Date().toISOString()) };
}
