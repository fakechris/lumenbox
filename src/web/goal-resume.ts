/**
 * Picking a paused goal up again: who the press is made as, and whether the page should offer it (INV-2853).
 *
 * The page used to decide for itself whether to draw the button, with its own copy of the rule and its own idea of
 * who the reader is (the raw sign-in, where the server resolves the roster's person). Both are answered here, from
 * what the route itself uses, so the button and the press cannot disagree about either.
 */
import type { ResumeProblem } from "../host/goal-loop.ts";

/**
 * Who a person acts on a task as: the roster person their door found for the session (INV-3420). A task keeps roster ids,
 * so that is what its requester and reviewer are compared with; the session's sign-in is never matched against a record,
 * since the record may have kept that name when it was somebody else's. The operator's page, which names nobody, acts as "web".
 */
export function taskActor(_task: { requester: string; reviewerId?: string } | undefined, by: string | undefined, person: string | undefined): string {
  return by === undefined ? "web" : person ?? "web";
}

/** Who a resume is asked as: the roster's person for the session. */
export function resumeRequester(task: { requester: string }, by: string | undefined, person: string | undefined): string {
  return taskActor(task, by, person);
}

/** Whether this reader can pick the task's paused goal up now: they may drive its agent, and the loop would not refuse them for a reason it can know without changing anything. */
export function goalResumable(task: { id: string; requester: string; assigneeId?: string }, deps: {
  loop: { resumeProblem(id: string, requester: string): ResumeProblem | undefined } | undefined;
  mayDrive: (agentId: string) => boolean;
  by: string | undefined;
  person: string | undefined;
}): boolean {
  if (task.assigneeId === undefined || deps.loop === undefined || !deps.mayDrive(task.assigneeId)) return false;
  return deps.loop.resumeProblem(task.id, resumeRequester(task, deps.by, deps.person)) === undefined;
}
