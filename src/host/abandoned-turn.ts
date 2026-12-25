/**
 * A member's turn the host gives up for good ends what it was asked (INV-3561).
 *
 * A turn cut by a restart is either picked up again or abandoned: tried too often, its agent removed, its context replaced,
 * stopped by a person. An abandoned turn used to end in the turn ledger and nowhere else. What it had been asked stayed an
 * open delegation, so the request that asked went on waiting for an answer nobody was going to give, and nobody was told.
 *
 * Called before the ledger records the end, with the turn still on record. Whoever asked is told once, by the same note a
 * turn stopped in a running host sends (`AgentBus.notifySenders`): the note is kept first and settles its delegations as
 * interrupted. If the process ends before the ledger's line, the next start finds the turn again and the delegations
 * already settled, and says nothing twice. A request a person stopped is not woken: its delegations are closed and no note
 * is sent. From there the one who asked decides — ask again, go on without it, or stop.
 *
 * Which delegations: the ones asked by the messages the turn was opened by, and no other, however many this member holds
 * under the request. A turn picked up after a restart was opened by a resume note; the ledger gives it the messages the
 * first turn of its chain was opened by. One already settled is left as it is. Where the ledger no longer has that first
 * turn, nothing is known to be this turn's and nothing is ended.
 *
 * Told, or not owed a note, before the turn may end. Whoever asked is owed none when a person stopped the request or the
 * one who asked is gone. Otherwise the note has to be kept: if it cannot be, the delegation stays open and the turn stays
 * on record (`false`), so the next start tries again instead of ending a debt nobody heard of.
 */
import { openDelegations } from "../agents/delegations.ts";
import type { AgentBus } from "../agents/bus.ts";
import type { AgentRegistry } from "../agents/registry.ts";
import type { TurnLedger } from "./resume.ts";
import { resourceKey, type GovernanceLedger } from "./work-governance.ts";

export interface AbandonHost { turns?: TurnLedger; bus: AgentBus; registry: AgentRegistry; governance: GovernanceLedger }

const WHY: Record<string, string> = {
  "given-up": "a restart cut it short more often than it is picked up again",
  "agent-gone": "the agent was removed while it was working",
  "context-superseded": "the agent's conversation was started afresh before it could go on",
  "resource-stopped": "a person stopped it",
};

export function closeAbandoned(host: AbandonHost, id: string, why: string): boolean {
  const turn = host.turns?.interrupted({ includeForks: true }).find(item => item.id === id);
  const attention = host.bus.workAttention, request = turn?.workId ? attention?.byId(turn.workId) : undefined;
  if (!turn || !attention || !request) return true;
  const names = turn.asked ?? turn.causedBy ?? [];
  const ended = openDelegations(request).filter(item => item.to === turn.agentId && names.includes(item.id));
  if (ended.length === 0) return true;
  const stopped = host.governance.revoked(resourceKey("work", request.id)) !== undefined;
  const { id: workId, owner, conversation, generation, epoch, isolated, previous, taskId } = request;
  const work = { id: workId, owner, conversation, generation, epoch, isolated, previous, taskId };
  const told = stopped ? [] : ended.filter(item => host.registry.tryGet(item.from) !== undefined);
  if (told.length > 0) {
    const name = host.registry.tryGet(turn.agentId)?.profile.name ?? "an agent since removed";
    const reason = WHY[why] ?? `it was not picked up again after a restart (${why})`;
    try { host.bus.notifySenders({ id: turn.agentId, profile: { name } }, told.map(item => ({ id: item.id, fromId: item.from, work })), reason, true); }
    catch (error) { console.error(`[resume] ${id}: whoever asked could not be told it was given up; kept for the next start: ${error instanceof Error ? error.message : String(error)}`); }
  }
  // Nobody to tell, or a request that must not be woken: the debt is closed all the same, and says by which turn.
  const silent = ended.filter(item => !told.includes(item));
  if (silent.length > 0) attention.settled({ request: request.id, delegations: silent.map(item => item.id), why: "interrupted" }, `turn:${id}`);
  // The note settles what it names once it is kept. One still open was not told.
  const left = attention.byId(request.id);
  return !left || !openDelegations(left).some(item => told.some(owed => owed.id === item.id));
}
