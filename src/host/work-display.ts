/** Stable work labels shared by the read APIs. No label grants permission to act. */
import type { PausedReason } from "./goal-mode.ts";

export const DISPLAY_STATES = ["proposal", "stopped", "doneStopped", "done", "paused", "review", "checking", "running", "assigned", "unassigned", "answered", "queued", "handoff", "noReply", "stuck", "answer", "waiting"] as const;
export type DisplayState = typeof DISPLAY_STATES[number];
export const ACTIVITIES = ["running", "queued", "waiting", "blocked", "ended"] as const;

export function workActivity(key: DisplayState): typeof ACTIVITIES[number] {
  switch (key) {
    case "running": case "checking": return "running";
    case "queued": case "answered": return "queued";
    case "handoff": case "noReply": case "stuck": case "answer": return "blocked";
    case "done": case "doneStopped": case "stopped": return "ended";
    case "paused": case "assigned": case "unassigned": case "waiting": case "proposal": case "review": return "waiting";
  }
}

export function goalPauseOf(row: { reading?: { phase: string; pausedReason?: PausedReason } }): string | undefined {
  const reason = row.reading?.pausedReason;
  return row.reading?.phase !== "dropped" && row.reading?.phase !== "ended" && reason !== "needs_person" ? reason : undefined;
}

/** Also serialized for incomplete page rows from older snapshots. */
export function displayStateOf(row: { status: string; assigneeId?: string; workRoot?: unknown; origin?: { kind: string };
  receipt?: unknown; work?: { phase?: string }; reading?: { phase: string; blocker?: { kind: string }; pausedReason?: PausedReason } }): DisplayState {
  const phase = row.reading?.phase ?? "";
  const blocker = row.reading?.blocker?.kind ?? "";
  if (phase === "proposal") return "proposal";
  if (phase === "dropped") return "stopped";
  // Done, and what still ran for it stopped by a person (INV-3294): both said, from the records as they are.
  if (phase === "ended") return row.work?.phase === "cancelled" ? "doneStopped" : "done";
  if (goalPauseOf(row)) return "paused";
  if (phase === "review") return "review";
  if (phase === "checking") return "checking";
  if (phase === "working") return "running";
  if (phase === "queued" && row.status === "open" && row.origin?.kind === "user" && !row.workRoot && !row.work) {
    return row.assigneeId ? "assigned" : "unassigned";
  }
  // Blocked and yet queued is one thing: the person answered and the member has not run on it (task-stage.ts, INV-3423; INV-2379).
  if (phase === "queued") return row.status === "blocked" ? "answered" : "queued";
  if (blocker === "handoff") return "handoff";
  if (blocker === "empty_output") return "noReply";
  // Waiting on a tool or after a failure is stuck; waiting on the person is theirs to answer.
  if (["capability", "failed", "interrupted", "model_auth_rejected"].includes(blocker)) return "stuck";
  // Answered, and the turn given the answer did not run to its end: not theirs to answer again, and nothing is moving.
  if (phase === "needs" && row.receipt && row.status === "blocked") return "stuck";
  if (phase === "needs" || blocker === "confirmation") return "answer";
  // A request between two slices of its own is still being worked on.
  if (blocker === "plan") return "running";
  return "waiting";
}

/**
 * Which section of the work view a row sits in. "Waiting on you" is what waits on the person looking (`owed`: decisions.ts `owedWork`,
 * the judgement `/api/v1`'s `waitsOnMe` reads, INV-2773), a result to confirm too (docs/121 §5), whatever its word; work that needs a
 * person who is not them, or nobody in particular, is "Not waiting on you": a row's word says it needs somebody, never that it is theirs.
 */
export function nextGroupOf(stateKey: string, owed = false): string {
  if (stateKey === "unassigned" || stateKey === "assigned" || stateKey === "paused") return "others";
  if (owed) return "you";
  if (stateKey === "running" || stateKey === "queued" || stateKey === "checking" || stateKey === "waiting" || stateKey === "answered") return "running";
  if (stateKey === "handoff" || stateKey === "answer" || stateKey === "stuck" || stateKey === "proposal" || stateKey === "noReply" || stateKey === "review") return "others";
  return "done";
}
