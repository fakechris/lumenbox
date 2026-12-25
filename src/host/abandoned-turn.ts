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
 * Which delegations: the ones the turn's own messages asked. A turn picked up after a restart was opened by a resume note
 * and names none; then the ones this member holds under the request and has taken (not still queued), unless another turn
 * of the same member under the same request is still to be decided, in which case nothing is said to be this turn's.
 */
import { openDelegations } from "../agents/delegations.ts";
import type { AgentBus, InboundMessage } from "../agents/bus.ts";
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

export function closeAbandoned(host: AbandonHost, id: string, why: string): void {
  const open = host.turns?.interrupted({ includeForks: true }) ?? [], turn = open.find(item => item.id === id);
  const attention = host.bus.workAttention, request = turn?.workId ? attention?.byId(turn.workId) : undefined;
  if (!turn || !attention || !request) return;
  const held = openDelegations(request).filter(item => item.to === turn.agentId);
  const named = held.filter(item => turn.causedBy?.includes(item.id));
  const queued = new Set(host.bus.workQueue(request.id).filter(row => row.agentId === turn.agentId).map(row => row.id));
  const another = open.some(item => item.id !== id && item.agentId === turn.agentId && item.workId === request.id);
  const ended = named.length > 0 ? named : another ? [] : held.filter(item => !queued.has(item.id));
  if (ended.length === 0) return;
  const stopped = host.governance.revoked(resourceKey("work", request.id)) !== undefined;
  const { id: workId, owner, conversation, generation, epoch, isolated, previous, taskId } = request;
  const work = { id: workId, owner, conversation, generation, epoch, isolated, previous, taskId };
  const told = stopped ? [] : ended.filter(item => host.registry.tryGet(item.from) !== undefined);
  if (told.length > 0) {
    const name = host.registry.tryGet(turn.agentId)?.profile.name ?? "an agent since removed";
    const asked = told.map(item => ({ id: item.id, fromId: item.from, work }) as InboundMessage);
    // A note the bus refuses (its reader paused, its work refused) must not keep the turn from ending: the debt is closed below either way.
    try { host.bus.notifySenders({ id: turn.agentId, profile: { name } }, asked, WHY[why] ?? `it was not picked up again after a restart (${why})`, true); }
    catch (error) { console.error(`[resume] ${id}: could not tell whoever asked that it was given up: ${error instanceof Error ? error.message : String(error)}`); }
  }
  // Nobody to tell, or a request that must not be woken: the debt is closed all the same, and says by which turn.
  attention.settled({ request: request.id, delegations: ended.map(item => item.id), why: "interrupted" }, `turn:${id}`);
}
