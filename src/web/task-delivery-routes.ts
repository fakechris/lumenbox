import { mandateHeld } from "../host/mandate.ts";
import { answersWait, choiceOf, openWait } from "../host/task-meaning.ts";
import { receiptOf } from "../host/person-word.ts";
import { apiError } from "./api-error.ts";
/** The web and channels use the same explicit domain command as the model tool. */
import type { Task, TaskStore } from "../host/tasks.ts";
import { isDeliveryAction } from "../host/task-delivery.ts";
import { peopleAnswerFor } from "../host/task-actors.ts";
import { blockerProblem } from "../host/task-deps.ts";
import { signOffView, type ChecksRecord } from "../host/review-settle.ts";

export async function taskDeliveryRoute(route: string, deps: {
  board?: TaskStore; refused: () => boolean; readJson: () => Promise<Record<string, unknown>>; mayRead: (task: Task) => boolean; by: (task: Task) => string; view: (task: Task) => unknown;
}) {
  if (route !== "POST /api/tasks/delivery") return undefined;
  if (deps.refused()) return { status: 0, body: {} };
  if (!deps.board) return { status: 503, body: apiError("task-board-missing") };
  const input = await deps.readJson();
  if (!isDeliveryAction(input.action)) return { status: 400, body: apiError("task-delivery-action") };
  if (input.expectedVersion !== undefined && typeof input.expectedVersion !== "string" || input.generation !== undefined && !Number.isInteger(input.generation) || input.epoch !== undefined && !Number.isInteger(input.epoch)) return { status: 400, body: apiError("task-delivery-version") };
  const task = deps.board.get(String(input.id ?? ""));
  if (!task || !deps.mayRead(task)) return { status: 404, body: apiError("task-none") };
  const result = deps.board.deliveryCommand(task.id, input.action, deps.by(task), { // as the task names them (INV-3375)
    ...(typeof input.note === "string" ? { note: input.note } : {}),
    ...(Array.isArray(input.evidence) ? { evidence: input.evidence.filter((e): e is string => typeof e === "string") } : {}),
    ...(typeof input.expectedVersion === "string" ? { expectedVersion: input.expectedVersion } : {}),
    ...(typeof input.generation === "number" ? { generation: input.generation } : {}),
    ...(typeof input.epoch === "number" ? { epoch: input.epoch } : {}),
  })!;
  return { status: result.outcome === "refused" ? 409 : 200, body: { outcome: result.outcome, task: deps.view(result.task), ...(result.coerced ? apiError("task-delivery-refused", { reason: result.coerced }) : {}) } };
}

/**
 * Whether a person who may close an agent's task only because nobody is named to check it (`peopleAnswerFor`, INV-2906)
 * reaches the agent that made it and the one it is given to: the board says whose word counts, the box says who may be
 * heard at all.
 */
function reaches(board: TaskStore, task: Task, by: string, mayReadAgent: (agentId: string) => boolean): boolean {
  return !peopleAnswerFor(task, by, board.agents) || [task.requester, task.assigneeId].every(agent => agent === undefined || mayReadAgent(agent));
}

/**
 * Whether what this person says on the task answers its request (INV-3422): they are whom the wait is on, as the board reads it
 * (task-meaning.ts `answersWait`). The page offers the answer buttons to nobody else, and the board keeps anybody else's
 * words as a remark. A request that names nobody is judged as it always was, by who asked for the work: naming nobody is
 * not "anybody may".
 */
export function mayAnswer(board: Pick<TaskStore, "sameActor">, task: Task, by: string, person?: string): boolean {
  const on = openWait(task)?.on;
  if (on === undefined) return by === "web" || task.requester === by || task.requester === person;
  return answersWait({ on }, by, board.sameActor) || (person !== undefined && answersWait({ on }, person, board.sameActor));
}

/**
 * What a task's row tells the page about its request: whether this reader answers it, and whether they are the one who can take
 * it off the list when nobody can (INV-3434) — it waits on a name no member holds, and they end it as the operator's page (an
 * Admin does, goal-resume.ts `taskActor`). `actor` is who they act as for a write, and for an ending. Both are the board's own rules, so a button drawn from them is one the board accepts.
 */
export function waitVerdicts(board: Pick<TaskStore, "sameActor" | "unowned">, task: Task, actor: (task: Task, ending?: boolean) => string, person?: string): { mayAnswer: boolean; mayClose?: true } {
  const by = actor(task), endsAs = actor(task, true);
  const on = task.status === "blocked" ? openWait(task)?.on : undefined;
  // Theirs to answer comes first: one person holds every name on a one-person installation, whatever name the record kept.
  if (mayAnswer(board, task, by, person)) return { mayAnswer: true };
  return { mayAnswer: false, ...(on !== undefined && endsAs === "web" && board.unowned?.(on) === true ? { mayClose: true as const } : {}) };
}

/**
 * What stops `POST /api/tasks/update` before it changes anything, if anything does: blockers a person sets must
 * name real tasks and make no cycle (INV-1740), and a person closing an agent's task must reach its agents (`reaches`).
 * Out of reach reads as no such task.
 */
export function updateRefusal(
  board: TaskStore, id: string, status: string, blockedBy: string[] | undefined, by: string, mayReadAgent: (agentId: string) => boolean,
  body?: Record<string, unknown>, person?: string,
) {
  const problem = blockedBy === undefined ? undefined : blockerProblem(board, id, blockedBy);
  if (problem !== undefined) return { status: 400, body: apiError(problem.code, problem.vars) };
  const task = board.get(id);
  if (body?.choiceId !== undefined) {
    const choice = task && choiceOf(task);
    if (!task || !choice || choice.id !== body.choiceId || receiptOf(task) || mandateHeld(task) ||
        typeof body.note !== "string" || !choice.options.includes(body.note) ||
        !mayAnswer(board, task, by, person)) {
      return { status: 409, body: apiError("task-choice-stale") };
    }
  }
  if (status !== "done" || task === undefined || reaches(board, task, by, mayReadAgent)) return undefined;
  return { status: 404, body: apiError("task-unknown", { task: id }) };
}

/**
 * What the page reads of a delivered result (INV-2941): why it waits for a person (`signOffBecause`), and whether this
 * person's Confirm would be taken (`mayAccept`). The second is asked of the gate the press itself goes through — the
 * board's `mayDeliver` and the reach above — so the button is drawn exactly for those whose press ends the work, and a
 * colleague looking at somebody else's result is not handed a button that answers "only … can accept this task".
 */
export function resultView(task: Task, by: string, world: { board: TaskStore; isAgent: (id: string) => boolean; checks?: ChecksRecord; mayReadAgent: (agentId: string) => boolean }) {
  const { board } = world;
  return {
    signOffBecause: signOffView(task, board, world.isAgent, world.checks),
    mayAccept: mayAcceptResult(task, by, world),
  };
}

/**
 * Whether this person's acceptance of a delivered result would be taken: the one rule, read by the page's Confirm
 * (`resultView`) and by a chat's word of acceptance (chat-accept.ts), so no door keeps a copy of it (INV-2931).
 */
export function mayAcceptResult(task: Task, by: string, world: { board: TaskStore; mayReadAgent: (agentId: string) => boolean }): boolean {
  return task.status === "review" && world.board.mayDeliver(task, by, "accept") && reaches(world.board, task, by, world.mayReadAgent);
}
