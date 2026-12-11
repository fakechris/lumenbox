/** One read contract for user work. It explains existing facts; it grants no execution authority. */
import type { Task } from "./tasks.ts";
import { taskStage, type StageWorld } from "./task-stage.ts";
import { blockedFor } from "./task-meaning.ts";
import type { CheckSnapshot } from "./result-check-policy.ts";
import { evidenceDigest, type VerificationRecord } from "./review-dispatch.ts";
import { MODEL_AUTH_REJECTED, type WorkWait } from "../agents/work-attention.ts";
import type { PausedReason } from "./goal-mode.ts";

export interface WorkWaitReading { kind: WaitReason; tools: string[]; endsWhen: (typeof WAIT_ENDS)[WaitReason] }
export type WorkSource ="user" | "collaboration" | "internal" | "unknown";
export interface WorkReference {
  title: string;
  id?: string;
  availability: "available" | "unavailable";
  relation: "parent" | "dependency" | "collaboration";
}
export interface WorkReading {
  id: string;
  title: string;
  phase: string;
  reason: string;
  source: WorkSource;
  evidenceVersion: string;
  blocker?: WorkWaitReading;
  pausedReason?: PausedReason;
  /** Whoever this was read for can pick the paused goal up again now (INV-2853). The server's answer, by the rule the press is held to; a reader shows a button for it and keeps no rule of its own. */
  resumable?: true;
  boundary: "linked" | "historical" | "unverified";
  conversation?: { agentId: string; id: string };
  references: WorkReference[];
  moreReferences: number;
  checks: {
    state: "manual" | "authorized" | "running" | "stopped";
    result: "passed" | "failed" | "disagreement" | "incomplete" | "notChecked";
    purpose?: string;
    reason?: string;
    rounds: number;
    calls: number;
    reservedCost: number;
  };
  evidence: string[];
  actions: { kind: "open" | "conversation" | "result" | "process"; scope: "work" | "conversation" }[];
}

export function workSource(task: Task): WorkSource {
  if (task.origin?.parentId) return "collaboration";
  return task.origin?.kind ?? "unknown";
}
export function workReference(
  id: string,
  relation: WorkReference["relation"],
  lookup: (id: string) => Task | undefined,
  allowed: (task: Task) => boolean,
): WorkReference {
  const task = lookup(id);
  return task && allowed(task)
    ? { id: task.id, title: task.title, availability: "available", relation }
    : { title: "", availability: "unavailable", relation };
}
/**
 * Why work waits, as the page says it, and what ends each reason (docs/99 §4: `waiting` carries one
 * reason from a closed list, and every reason names what ends it). The root's own wait (`WorkWait`),
 * or how its last turn ended when that is what holds it. A reason with nothing to end it is a defect
 * here, not a state; the page and `/api/v1` both read this table.
 */
export const WAIT_ENDS = {
  queue: "turn-comes", // the agent finishes what is ahead of it
  interrupted: "resumed", // it is picked up again
  focus: "focus-returns", // the person's newer request is done
  capability: "tool-available", // the tool or computer it lacks is there again
  confirmation: "person-answers",
  dependency: "result-arrives", // the related work's result comes back
  plan: "next-slice",
  execution: "next-slice",
  empty_output: "person-asks-again",
  failed: "person-decides",
  [MODEL_AUTH_REJECTED]: "credentials-replaced",
} as const satisfies Record<WorkWait | "empty_output" | "failed" | typeof MODEL_AUTH_REJECTED, string>;
export type WaitReason = keyof typeof WAIT_ENDS;
export const WAIT_REASONS = Object.keys(WAIT_ENDS) as WaitReason[];
export const WAIT_ENDINGS = [...new Set(Object.values(WAIT_ENDS))];

/** What a piece of work waits on now, read off its root, or undefined when its root does not wait. */
export function workWait(task: Pick<Task, "workRoot">, stage: Pick<StageWorld, "questionPending">): WorkWaitReading | undefined {
  const root = task.workRoot?.state;
  if (root?.status !== "waiting") return undefined;
  const ending =
    root.reason === "failed" || root.reason === MODEL_AUTH_REJECTED
      ? root.reason
      : root.reason === "empty_output"
        ? stage.questionPending ? "confirmation" : "empty_output"
        : undefined;
  const kind: WaitReason = ending ?? (root.reason === "aborted" ? "interrupted" : (root.wait ?? "execution"));
  return { kind, tools: [...new Set((root.unavailable ?? []).map(row => row.tool))], endsWhen: WAIT_ENDS[kind] };
}

export function workReading(
  task: Task,
  world: { stage: StageWorld; checks: CheckSnapshot; references?: WorkReference[]; verdicts?: VerificationRecord[]; /** Whether the reader may resume its paused goal (goal-loop.ts `resumeProblem`). */ resumable?: boolean },
): WorkReading {
  const latest = world.checks.plans.filter(plan => plan.taskId === task.id).at(-1);
  const current = latest?.digest === evidenceDigest(task) ? latest : undefined;
  const verdicts = current
      ? (world.verdicts ?? []).filter(row => !current.reviewers.length || current.reviewers.includes(row.reviewerId))
      : [],
    needed = Math.max(1, current?.reviewers.length ?? 0);
  const passed = verdicts.filter(row => row.verdict === "pass").length,
    failed = verdicts.filter(row => row.verdict === "fail").length;
  const checks: WorkReading["checks"] = {
    result:
      passed && failed
        ? "disagreement"
        : passed >= needed
          ? "passed"
          : failed >= needed
            ? "failed"
            : verdicts.length
              ? "incomplete"
              : "notChecked",
    state:
      current?.phase === "running" && world.stage.checkPending === false
        ? "stopped"
        : (current?.phase ?? (world.checks.policy.mode === "manual" ? "manual" : "authorized")),
    ...(world.checks.policy.mode !== "manual" ? { purpose: world.checks.policy.reason } : {}),
    ...(current?.reason ? { reason: current.reason } : {}),
    rounds: world.checks.rounds,
    calls: world.checks.calls,
    reservedCost: world.checks.reservedCost,
  };
  const stage = taskStage(task, { ...world.stage, checkPending: checks.state === "running" });
  const wait = workWait(task, world.stage);
  const channelFailed = wait === undefined && stage === "person/blocked" && blockedFor(task) === "channel-failure";
  const phase = task.proposedBy
    ? "proposal"
    : task.status === "dropped"
      ? "dropped"
      : stage === "ended"
        ? "ended"
        : stage === "working"
          ? "working"
          : stage === "working/queued"
            ? "queued"
            : stage === "review"
              ? "checking"
              : stage === "person/review"
                ? "review"
                : stage.startsWith("person/") && !channelFailed
                  ? "needs"
                  : "waiting";
  const boundary = task.workRoot?.state.unresolved ? "unverified" : task.workRoot ? "linked" : "historical";
  const reason = phase === "waiting" && boundary !== "linked" ? "historicalWaiting" : phase;
  const references = world.references ?? [];
  const blocker: WorkWaitReading | undefined = channelFailed ? { kind: "failed", tools: [], endsWhen: WAIT_ENDS.failed } : wait;
  const pausedReason = task.pursuit?.status === "paused" ? task.pursuit.pausedReason : undefined;
  return {
    ...(blocker ? { blocker } : {}),
    ...(pausedReason ? { pausedReason } : {}),
    ...(pausedReason && world.resumable === true && phase !== "dropped" && phase !== "ended" ? { resumable: true as const } : {}),
    id: task.id,
    title: task.title,
    phase,
    reason,
    source: workSource(task),
    boundary,
    checks,
    evidenceVersion: evidenceDigest(task),
    ...(task.assigneeId && task.conversation ? { conversation: { agentId: task.assigneeId, id: task.conversation } } : {}),
    actions: [
      { kind: "open", scope: "work" },
      { kind: task.status === "review" || task.status === "done" ? "result" : "process", scope: "work" },
      ...(task.assigneeId && task.conversation ? [{ kind: "conversation" as const, scope: "conversation" as const }] : []),
    ],
    references: references.slice(0, 12),
    moreReferences: Math.max(0, references.length - 12),
    evidence: (
      task.history
        .slice()
        .reverse()
        .find(row => row.evidence?.length)?.evidence ?? []
    ).slice(0, 6),
  };
}
