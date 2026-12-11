/**
 * Picking a paused goal up again: who the press is made as, and whether the page should offer it (INV-2853).
 *
 * The page used to decide for itself whether to draw the button, with its own copy of the rule and its own idea of
 * who the reader is (the raw sign-in, where the server resolves the roster's person). Both are answered here, from
 * what the route itself uses, so the button and the press cannot disagree about either.
 */
import type { ResumeProblem } from "../host/goal-loop.ts";

/**
 * Who a resume is asked as: the requester itself when the session's own sign-in is the requester, else the roster's
 * person for the session; the operator's page, which names nobody, asks as "web".
 */
export function resumeRequester(task: { requester: string }, by: string | undefined, person: string | undefined): string {
  return by !== undefined && task.requester === by ? by : person ?? "web";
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
