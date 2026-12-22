/**
 * Which pending approvals still hold a turn, and which are only history (INV-1622).
 *
 * A pending approval used to block the whole agent: no goal, no supervision, no context
 * switch while one was open anywhere. On 2026-11-05 that was a command Vic asked about the
 * day before, in a conversation whose turn had long ended. The only approval that can confuse
 * a context switch is one a turn in *this* conversation is still parked on — the person's later
 * yes or no would land in a conversation that moved. So that is the only one that blocks a
 * context switch (`approvalsHolding`). A goal's continuation also waits for one its own work asked
 * in this conversation (`goalWaits`, INV-2075): that turn said it asked and ended, and the
 * answer, arriving here, is the goal's next step — another continuation first would ask again.
 *
 * The rest wait for the person, for an hour at most. A turn that asks does not block: it says it
 * asked and ends (turn.ts `finish`), and the answer reaches the agent later as a line from the
 * host (web/approval-answer.ts) — so "no open turn waits on it" is the ordinary state of a card
 * on the screen, not a sign that nobody wants the answer. The sweep used to expire on that sign,
 * within a minute of the turn ending (INV-2686): the card was still up, the press ran nothing.
 * Work that is stopped withdraws its own approvals (work-control.ts); what is left is age. An
 * expired approval is ended on the record, as `approval-expired` — nobody answered, which is not a
 * refusal (INV-2849) — so a late click on its card cannot run it.
 */

import type { InterruptedTurn, OpenStep } from "./resume.ts";
import type { PendingApproval } from "./policy.ts";

/**
 * How long a pending approval may wait for a person before it expires.
 *
 * An hour, not a day (INV-2869): a command consent is answered while the ask is still in mind. A day
 * meant the agent's work waited a whole day for it, or a command was approved long after anyone
 * remembered what it was for.
 */
export const APPROVAL_MAX_AGE_MS = 60 * 60_000;

/** An age in the steps every line here reads it in: minutes under an hour, hours under two days, then days. */
function ageSteps(minutes: number): string {
  return minutes < 60 ? `${minutes} min` : minutes < 48 * 60 ? `${Math.round(minutes / 60)} h` : `${Math.round(minutes / 1440)} d`;
}

/** How old something is, as a person reads it: "just now", "48 min ago", "2 h ago", "3 d ago". */
export function describeAge(iso: string, now: number): string {
  const minutes = Math.max(0, Math.round((now - Date.parse(iso)) / 60_000));
  return minutes < 1 ? "just now" : `${ageSteps(minutes)} ago`;
}

/** The ledgers' reads this module needs: the turns still open (forks included), and the steps each is parked on. */
export interface OpenTurns {
  turns: { interrupted(options?: { includeForks?: boolean }): readonly InterruptedTurn[] };
  steps: { stepsOf(turnId: string): { open: readonly OpenStep[] } };
}

/** Both ledgers, or nothing when either is not kept (a test, a host without a record). */
export function openTurnsOf(turns: OpenTurns["turns"] | undefined | null, steps: OpenTurns["steps"] | undefined | null): OpenTurns | undefined {
  return turns && steps ? { turns, steps } : undefined;
}

const MAIN = "main";

/** The open turns in one conversation, with the approval ids they wait on. */
function waitsIn(turns: OpenTurns, agentId: string, conversation: string): Set<string> {
  const ids = new Set<string>();
  for (const turn of turns.turns.interrupted({ includeForks: true })) {
    if (turn.agentId !== agentId || (turn.conversation ?? MAIN) !== conversation) continue;
    for (const step of turns.steps.stepsOf(turn.id).open) if (step.approvalId !== undefined) ids.add(step.approvalId);
  }
  return ids;
}

/** The pending approvals a turn in this conversation is parked on — the only ones a context switch must respect. */
export function approvalsHolding(turns: OpenTurns | undefined, agentId: string, conversation: string, pending: readonly PendingApproval[]): PendingApproval[] {
  if (turns === undefined) return [];
  const held = waitsIn(turns, agentId, conversation);
  return pending.filter(approval => approval.agentId === agentId && held.has(approval.id));
}

/**
 * What a goal's next continuation in this conversation would get ahead of (INV-2075): an approval a turn here is parked on or
 * whose answer comes back here, and `asked` — how many other things the agent asked a person here (a question, a secret, a
 * desktop) still wait. One line each a person can act on; none when nothing waits.
 */
export function goalWaits(turns: OpenTurns | undefined, agentId: string, conversation: string, pending: readonly PendingApproval[], asked: number, now = Date.now()): string[] {
  const held = new Set(approvalsHolding(turns, agentId, conversation, pending));
  const approvals = pending.filter(approval => held.has(approval) || (approval.agentId === agentId && approval.returnTo?.conversation === conversation));
  return [...approvals.map(approval => describeHolding(approval, now)), ...(asked > 0 ? ["有一个提问、密钥或桌面请求在等你回应"] : [])];
}

/** One line a person can act on: which approval, how old, what it asked. */
export function describeHolding(approval: PendingApproval, now: number): string {
  const minutes = Math.max(0, Math.round((now - Date.parse(approval.requestedAt)) / 60_000));
  const age = ageSteps(minutes);
  return `审批 ${approval.id.slice(0, 8)} 仍在等人（${age} 前：${approval.description.replace(/\s+/g, " ").slice(0, 80)}）— 在"需要你"里批准或拒绝`;
}

export interface Expired {
  id: string;
  agentName: string;
  reason: string;
}

/** The pending approvals that waited too long for a person. The caller expires each on the record (approval-owners.ts); this only decides. */
export function staleApprovals(pending: readonly PendingApproval[], now: number, maxAgeMs = APPROVAL_MAX_AGE_MS): Expired[] {
  const stale: Expired[] = [];
  for (const approval of pending) {
    const age = now - Date.parse(approval.requestedAt);
    if (age > maxAgeMs) stale.push({ id: approval.id, agentName: approval.agentName, reason: `waited ${Math.round(age / 3_600_000)} hours for an answer; the limit is ${Math.round(maxAgeMs / 3_600_000)}` });
  }
  return stale;
}
