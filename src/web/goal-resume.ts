/**
 * Picking a paused goal up again: who the press is made as, and whether the page should offer it (INV-2853).
 *
 * The page used to decide for itself whether to draw the button, with its own copy of the rule and its own idea of
 * who the reader is (the raw sign-in, where the server resolves the roster's person). Both are answered here, from
 * what the route itself uses, so the button and the press cannot disagree about either.
 */
import type { ResumeProblem } from "../host/goal-loop.ts";
import { recordIsFor, recordUnowned } from "../host/turn-principal.ts";

/**
 * Who a person acts on a task as: the roster person their door found for the session (INV-3420). A task keeps roster ids,
 * so that is what its requester and reviewer are compared with; the session's sign-in is never matched against a record,
 * since the record may have kept that name when it was somebody else's. The operator's page, which names nobody, acts as
 * "web". So does an Admin, for one act only: ending (`ending`) work whose requester the roster has nobody for
 * (`recordUnowned`). Nobody can act on that work as theirs, and it must still be something somebody can take off the lists
 * (INV-3422). Ending it is an administrative act and is recorded as one, with who did it. An Admin does not answer it, accept
 * it, put it off or move it: those are its person's, and saying them for somebody who is gone would write a verdict nobody gave.
 * An installation with one person has nobody who is gone: there the Admin is the operator, for every write, as before.
 */
export function taskActor(
  task: { requester: string } | undefined, person: string | undefined, role: string,
  principals: Parameters<typeof recordIsFor>[0], agents: { has(id: string): boolean }, ending = false,
): string {
  // On a one-person installation the operator's page is that person: one person holds every name, a record's old spelling included.
  if ((ending || principals.installation().mode === "single-machine") && task !== undefined && role === "admin" && recordUnowned(principals, task.requester, id => agents.has(id))) return "web";
  return person ?? "web";
}

/** Who a resume is asked as: the roster's person for the session. */
export function resumeRequester(_task: { requester: string }, by: string | undefined, person: string | undefined): string {
  return by === undefined ? "web" : person ?? "web";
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

/** The board compares and looks up the names it kept through the roster: one place gives it both readings (INV-3422, INV-3434). */
export function boardReadsRoster(
  board: { sameActor: ((kept: string, by: string) => boolean) | undefined; unowned: ((kept: string) => boolean) | undefined } | undefined,
  principals: Parameters<typeof recordIsFor>[0], agents: { has(id: string): boolean },
): void {
  if (board === undefined) return;
  board.sameActor = (kept, by) => recordIsFor(principals, kept, by);
  board.unowned = kept => recordUnowned(principals, kept, id => agents.has(id));
}

/**
 * Whether a name a task kept is this person, for what is listed as needing them (INV-3436): the board's own comparison, the
 * one a write is held to, so nothing is listed that a press would be refused for.
 */
export function taskListedFor(board: { sameActor: ((kept: string, by: string) => boolean) | undefined } | undefined, kept: string, viewer: { principalId: string }): boolean {
  return board?.sameActor?.(kept, viewer.principalId) ?? kept === viewer.principalId;
}
