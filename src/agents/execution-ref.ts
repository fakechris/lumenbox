import type { SendFromUserOptions } from "./admission-options.ts";
import type { VerifiedPrincipal } from "./principal-root.ts";

// Serializable references name existing records. They never grant a new generation or a tool.
export type ExecutionRef =
  | { kind: "root"; source: "person" | "template" | "scheduler" | "integration" | "improve" | "operator"; subject: string }
  | { kind: "derived"; source: "routine" | "goal" | "resume" | "work" | "task" | "audit" | "child" | "steer" | "peer" | "job"; id: string }
  | { kind: "host"; source: "notice" };
export type Admission = SendFromUserOptions & { execution:
  | (Extract<ExecutionRef, {kind: "root"}> & { source: "person"; subject: VerifiedPrincipal })
  | (Extract<ExecutionRef, {kind: "root"}> & { source: Exclude<Extract<ExecutionRef, {kind: "root"}>["source"], "person"> })
  | Exclude<ExecutionRef, {kind: "root"}> };

// Check persisted identity against its companion records. Active ownership is checked
// by the record owner at dispatch. This check alone cannot authorize a replay.
export function validateExecution(m: SendFromUserOptions): boolean {
  const ref = m.execution;
  if (!ref) return false;
  if (ref.kind === "host") return ref.source === "notice" && !m.toolScope?.length &&
    !m.resumeOf && !m.goal && !m.childScope && !m.routineRunId && !m.audit && !m.taskBinding;
  if (ref.kind === "root") {
    if (typeof ref.subject !== "string" || !ref.subject.trim() || m.routineRunId || m.goal || m.resumeOf || m.childScope || m.jobBatch || m.audit) return false;
    if (ref.source === "person") return !m.synthetic && m.origin === undefined && ref.subject === (m.principalId ?? "local-owner");
    if (ref.source === "integration") return m.principalId === undefined || ref.subject === m.principalId;
    return ["template", "scheduler", "improve", "operator"].includes(ref.source);
  }
  if (ref.kind !== "derived" || typeof ref.id !== "string" || !ref.id.trim()) return false;
  switch (ref.source) {
    case "routine": return ref.id === m.routineRunId;
    case "goal": return ref.id === m.goal?.workId;
    case "resume": return ref.id === m.resumeOf?.id;
    case "work": return ref.id === m.work?.id;
    case "task": return ref.id === m.taskBinding?.taskId;
    case "audit": return ref.id === m.audit?.taskId;
    case "job": return ref.id === (m.routineRunId ?? m.work?.id);
    case "peer": case "child": case "steer": return true; // matched against the active parent by the runner
    default: return false;
  }
}
