import type { InboundMessage } from "../agents/admitted-message.ts";
import { personMessage } from "../agents/work-attention.ts";
import type { ResumeMarker } from "./resume.ts";

/** What set a turn off, and the id of the thing that did. Never its text. */
export interface TurnCause {
  kind: "person" | "job" | "schedule" | "teammate" | "resume" | "goal" | "integration" | "host";
  id: string;
  /** Messages taken into the turn beside the one named here. */
  others?: number;
}

/** A turn that took several messages is named for the person's when there is one, else for the first. */
export function turnCause(inbound: readonly InboundMessage[], resumeOf?: ResumeMarker): TurnCause | undefined {
  const others = inbound.length > 1 ? { others: inbound.length - 1 } : {};
  if (resumeOf !== undefined) return { kind: "resume", id: resumeOf.id, ...others };
  const message = inbound.find(personMessage) ?? inbound[0];
  return message && { ...causeOf(message), ...others };
}

function causeOf(message: InboundMessage): TurnCause {
  if (personMessage(message)) return { kind: "person", id: message.id };
  const execution = message.execution;
  const job = message.jobBatch?.receipts[0]?.jobId ?? message.forkReceipt;
  if (job !== undefined) return { kind: "job", id: job };
  if (message.origin === "host:jobs") return { kind: "job", id: message.id };
  if (message.goal !== undefined) return { kind: "goal", id: message.goal.workId };
  if (message.routineRunId !== undefined) return { kind: "schedule", id: message.routineRunId };
  if (execution?.source === "scheduler") return { kind: "schedule", id: message.id };
  if (message.fromId !== "user" && message.fromId !== "system") return { kind: "teammate", id: message.fromId };
  if (execution?.source === "integration") return { kind: "integration", id: message.id };
  return { kind: "host", id: message.origin ?? message.id };
}
