/** Progress authority is captured before durable admission; inbox recovery never calls this again. */
import { randomUUID } from "node:crypto";
import type { InboundMessage } from "../agents/bus.ts";
import { admittedTaskBinding, type TaskBinding } from "./execution-binding.ts";
import type { TaskStore } from "./tasks.ts";
import { answerTyped } from "./person-word.ts";
import type { ProgressContext } from "./task-progress.ts";

export function admitProgressMessage(tasks: TaskStore | undefined, agentId: string, message: InboundMessage): InboundMessage {
  if (!tasks) return message;
  const answers = answerTyped(tasks, agentId, message); if (answers) message = { ...message, answers }; // a person's message, once admitted to its work, is the answer to the newest request waiting on its sender there (INV-2384, INV-2491)
  const binding = admittedTaskBinding({ agentId, conversation: message.conversation ?? "main", inbound: [message], tasks, goal: message.goal, resume: message.resumeOf });
  if (!binding || binding.progressAdmission || message.resumeOf || binding.role === "child") return message;
  // A goal callback must carry the scope it observed, even if it only reaches the bus after a pause/resume.
  if (message.goal && !message.goal.progressScope) return message;
  const task = tasks.get(binding.taskId);
  const admission = tasks.progress.reserve(binding.taskId, message.work?.id ?? task?.pursuit?.workId ?? randomUUID(), message.goal?.verify ? "verifier" : task?.pursuit ? "continuation" : "new", message.goal?.progressScope);
  return admission ? { ...message, taskBinding: { ...binding, progressAdmission: admission } } : message;
}

export function progressContext(tasks: TaskStore | undefined, binding: TaskBinding | undefined, input: {
  agentId: string; conversation: string; turnId: string; executionId: string; boxId?: string; workId: string; delegation?: string; resuming?: boolean; access?: import("./task-progress.ts").ProgressSourceAccess;
}): ProgressContext | undefined {
  if (!tasks || !binding?.progressAdmission) return undefined;
  return tasks.progress.open({ ...input, taskId: binding.taskId, admission: binding.progressAdmission, role: binding.role,
    ...(binding.parent ? { sourceIdentity: binding.parent.forkId } : {}) });
}

/** Explicit selection may create progress authority only from a current turn, never an old callback. */
export function selectedProgressBinding(tasks: TaskStore | undefined, binding: TaskBinding, input: {
  workId: string; admittedAt: string; allowed: boolean; before?: import("./tasks.ts").Task;
}): TaskBinding {
  const task = tasks?.get(binding.taskId), before = input.before;
  if (!input.allowed || !tasks || !task) return binding;
  if (before?.progress) {
    if (Date.parse(before.progress.epochAt) > Date.parse(input.admittedAt)) return binding;
    const justTaken = before.status !== "doing" && task.status === "doing" && task.progress?.scopeVersion === before.progress.scopeVersion && task.progress.revision === before.progress.revision + 1;
    if (task.progress?.epoch !== before.progress.epoch && !justTaken) return binding;
  } else if (task.progress && Date.parse(task.progress.epochAt) > Date.parse(input.admittedAt)) return binding;
  const admission = tasks.progress.reserve(task.id, task.pursuit?.workId ?? input.workId, task.pursuit ? "continuation" : "new");
  return admission ? { ...binding, progressAdmission: admission } : binding;
}
