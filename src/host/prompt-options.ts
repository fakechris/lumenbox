import type { Lane } from "../agents/bus.ts";

export interface PromptOptions {
  sendReceipt?: import("./send-trace.ts").SendReceipt;
  solo?: boolean; // Own turn, without changing the meaning of a typed reply.
  chatModel?: string;
  childScope?: import("./child-scope.ts").ChildScope;
  execution: import("../agents/execution-ref.ts").Admission["execution"];
  orgReader?: import("../host/org-reads.ts").MemberStamp;
  sendNow?: boolean;
      workRelation?: "new" | "continue"; onAdmitted?: (receivedAt?: string) => void;
      work?: import("../agents/work-attention.ts").WorkStamp;
      audit?: import("./audit-context.ts").AuditContext;
      conversation?: string;
      taskBinding?: import("./execution-binding.ts").TaskBinding;
      steerable?: boolean;
      lane?: Lane;
      synthetic?: boolean; origin?: string; // the host part that wrote it (INV-1571); see InboundMessage.origin
      /** False when a room message named nobody (INV-775); see `InboundMessage.addressed`. */
      addressed?: boolean;
      /** The message's id from the door it came through (INV-613); see `AgentBus.sendFromUser`. */
      messageId?: string;
      /** A routine's declared tools (INV-691); see `InboundMessage.toolScope`. */
      toolScope?: readonly string[];
      /** Live routine Run id so derived background forks attach to the same owed work (INV-2958). */
      routineRunId?: string;
}

export function admissionFields(options: PromptOptions, userId?: string, personId?: string): import("../agents/execution-ref.ts").Admission {
  return {
    execution: options.execution,
    ...(options.solo ? { solo: true } : {}),
    ...(options.chatModel ? { chatModel: options.chatModel } : {}),
    ...(options.childScope ? { childScope: options.childScope } : {}),
    ...(options.taskBinding !== undefined ? { taskBinding: options.taskBinding } : {}),
    ...(userId !== undefined ? { principalId: userId, ...(personId !== undefined ? { personId } : {}) } : {}),
    ...(options.orgReader ? { orgReader: options.orgReader } : {}),
    ...(options.synthetic === true ? { synthetic: true } : {}), ...(options.origin !== undefined ? { origin: options.origin } : {}),
    ...(options.steerable === false ? { steerable: false } : {}),
    ...(options.lane !== undefined ? { lane: options.lane } : {}),
    ...(options.messageId !== undefined ? { messageId: options.messageId } : {}),
  };
}
