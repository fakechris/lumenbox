/**
 * Picking a paused goal up again: who the press is made as, and whether the page should offer it (INV-2853).
 *
 * The page used to decide for itself whether to draw the button, with its own copy of the rule and its own idea of
 * who the reader is (the raw sign-in, where the server resolves the roster's person). Both are answered here, from
 * what the route itself uses, so the button and the press cannot disagree about either.
 */
import type { ResumeProblem } from "../host/goal-loop.ts";

/**
 * Who a person acts on a task as (INV-2971): its requester or reviewer as the task names them, when that is this person —
 * the same sign-in, or (with `personOf`) the same roster person — else the roster's person for the session. The board
 * compares names, so a member signed in on the web must not be held to a sign-in the task never named. The operator's
 * page, which names nobody, acts as "web".
 */
export function taskActor(task: { requester: string; reviewerId?: string } | undefined, by: string | undefined, person: string | undefined,
  personOf?: (id: string) => string | undefined): string {
  if (by === undefined) return "web";
  const named = [task?.requester, task?.reviewerId].find(id => id !== undefined && (id === by || (person !== undefined && personOf?.(id) === person)));
  return named ?? person ?? "web";
}

/** Who a resume is asked as: the requester itself when the session's own sign-in is the requester, else the roster's person. */
export function resumeRequester(task: { requester: string }, by: string | undefined, person: string | undefined): string {
  return taskActor({ requester: task.requester }, by, person);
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
