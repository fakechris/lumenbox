import type { TaskBinding } from "../host/execution-binding.ts";
import type { GoalMarker } from "../host/goal-mode.ts";
import type { ResumeMarker } from "../host/resume.ts";
import type { WorkStamp } from "./work-attention.ts";

export type Lane = "user" | "agent" | "background";

export interface SendFromUserOptions {
  solo?: boolean; // Own turn, without changing the meaning of a typed reply.
  chatModel?: string;
  execution?: import("./execution-ref.ts").ExecutionRef;
  orgReader?: import("../host/org-reads.ts").MemberStamp;
  jobBatch?: import("./job-receipt.ts").JobBatch;
  conversation?: string;
  steerable?: boolean;
  lane?: Lane;
  synthetic?: boolean; origin?: string; // the host part that wrote it (INV-1571); implies synthetic
  /** False when the message named nobody in a room; see `InboundMessage.addressed`. */
  addressed?: boolean;
  /** Bound for a host-generated envelope around already-limited input. */
  maxTextLength?: number;
  /**
   * The id the message already has, when it came through a door: minted where the
   * channel message was admitted and written to `messages.jsonl` there, so the same
   * id runs from the channel's own message id to the transcript's `causedBy` (INV-613).
   * Absent for everything else — the web, a routine, a teammate — and a fresh one is
   * minted here as before.
   */
  messageId?: string;
  /** A routine's declared tools; see `InboundMessage.toolScope`. */
  toolScope?: readonly string[];
  /** Live routine Run id; see `InboundMessage.routineRunId`. */
  routineRunId?: string;
  /** A goal continuation's marker; see `InboundMessage.goal`. */
  goal?: GoalMarker;
  childScope?: import("../host/child-scope.ts").ChildScope;
  taskBinding?: TaskBinding;
  principalId?: string;
  personId?: string;
  onQueued?: (id: string, receivedAt: string) => void;
  onAdmitted?: (id: string, receivedAt: string, queued: object) => void;
  resumeOf?: ResumeMarker;
  work?: WorkStamp;
  workRelation?: "new" | "continue";
  audit?: import("../host/audit-context.ts").AuditContext;
}
