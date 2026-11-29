/** What a close proposal on a task says and compares (tasks.ts `proposeClose`), apart from the board that keeps it. */
import type { Task } from "./tasks.ts";

/** What a close proposal was about: the fields whose change makes it a different question. */
export function fingerprint(task: Task): string {
  return [task.title, task.status, task.due ?? "", task.assigneeId ?? "", task.reviewerId ?? "", task.description ?? ""].join("\u0000");
}

/** How long a task has existed, as the refusal to close it too soon says it. */
export function describeAge(ms: number): string {
  const hours = Math.round(ms / 3_600_000);
  return hours < 2 ? `${Math.max(1, Math.round(ms / 60_000))} minutes` : `${hours} hours`;
}
