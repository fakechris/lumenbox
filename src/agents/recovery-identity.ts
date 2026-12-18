/** A restart can carry authority forward, never assign it to an unowned record. */
import type { InboundMessage } from "./admitted-message.ts";
import type { WorkAttention } from "./work-attention.ts";
import { validateExecution } from "./execution-ref.ts";
import type { RecoveryOwner } from "../host/resume.ts";

export type RecoveryStop = (kind: "turn" | "message" | "job-wake" | "fork" | "delegate", agent: string, id: string) => void;

/** Persisted records are data, including malformed rows. The live generation
 * and current grants are checked separately by the execution owner. */
export function recordedParent(scope: unknown, agent: string, conversation = "main"): boolean {
  const ref = scope as import("../host/child-scope.ts").ChildScope | undefined;
  const lineage = ref?.lineage;
  return !!ref && !ref.routineParent && typeof lineage?.id === "string" && !!lineage.id.trim() &&
    Array.isArray(lineage.participants) && lineage.participants.some(p => p?.agent === agent && p.conversation === conversation && !!p.box) &&
    (ref.tools === undefined || Array.isArray(ref.tools) && ref.tools.every(tool => typeof tool === "string"));
}

export function verifiedOwner(owner: RecoveryOwner | undefined, agent: string, conversation?: string): boolean {
  return owner?.kind === "person" || ((owner?.kind === "request" || owner?.kind === "child") && recordedParent(owner.scope, agent, conversation));
}

/** The pre-stamp inbox used the same sender for timers and people. Only a
 * separate task request receipt or the explicit human stamp can bridge it.
 * WorkRootStore.prepare still checks the receipt's content and principal hash. */
export function recoveredMessage(agent: string, message: InboundMessage, focus?: WorkAttention): InboundMessage | undefined {
  if (message.resumeOf && !verifiedOwner(message.resumeOf.recoveryOwner, agent, message.conversation)) return;
  const ref = message.execution;
  if (ref !== undefined) {
    if (!validateExecution(message)) return;
    if ((ref.source === "person") !== (message.admissionKind === "person")) return;
    if (ref.source === "person" && (message.fromId !== "user" || message.forkReceipt)) return;
    if (ref.kind === "host") return { ...message, toolScope: [], steerable: false };
    // Steering is addressed to a live turn, which cannot survive this boot.
    if (ref.source === "steer") return;
    if (ref.source === "child" || ref.source === "peer") {
      const parent = message.childScope?.lineage;
      if (!message.work && !parent) return;
      if (parent && (!Array.isArray(parent.participants) || !parent.participants.length ||
          parent.participants.some(p => !p?.agent || !p.conversation || !p.box))) return;
      if (ref.source === "peer" && ref.id !== (message.work?.id ?? parent?.id)) return;
    }
    return message;
  }
  if (message.fromId !== "user" || message.synthetic || message.origin !== undefined || message.goal || message.audit ||
      message.childScope || message.resumeOf || message.jobBatch || message.routineRunId || message.forkReceipt) return;
  if (message.admissionKind !== "person" && (message.admissionKind !== undefined || !message.work ||
      !focus?.admittedPerson(agent, message.conversation ?? "main", { ...message, admissionKind: "person" }))) return;
  const migrated: InboundMessage = { ...message, admissionKind: "person", execution: { kind: "root", source: "person", subject: message.principalId ?? "local-owner" } };
  return validateExecution(migrated) ? migrated : undefined;
}

import { schedulerAdmission } from "./routine-identity.ts";
import type { Inbox } from "./inbox.ts";

export function recoverAdmission(item: { seq: number; message: InboundMessage; agentId: string },
    inbox?: Inbox<InboundMessage>, focus?: WorkAttention, stopped?: RecoveryStop) {
  if (schedulerAdmission(item.message)) {
    inbox?.drop(item.seq, "routine-interrupted");
    return;
  }
  const verified = recoveredMessage(item.agentId, item.message, focus);
  if (!verified) {
    stopped?.("message", item.agentId, item.message.id);
    inbox?.drop(item.seq, "unverified-owner");
  }
  return verified;
}
