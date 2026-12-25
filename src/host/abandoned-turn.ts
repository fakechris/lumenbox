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
 * under the request. A turn picked up after a restart was opened by a resume note; the note carries what the first turn was
 * asked, and the new turn's start records it (`asked`), so nothing is read back from ledger history that may have been
 * archived. One already settled is left as it is.
 *
 * Giving up is decided once. If the note cannot be kept, the turn still ends and the delegation is still closed, so the
 * request stops waiting and the turn is never run again for want of a note; the request is marked interrupted with the
 * reason, where a person sees it. That whoever asked hears of it is best effort; that nothing waits for ever, nothing
 * else is ended and nothing given up runs again is not.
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

export function closeAbandoned(host: AbandonHost, id: string, why: string): void {
  const turn = host.turns?.interrupted({ includeForks: true }).find(item => item.id === id);
  const attention = host.bus.workAttention, request = turn?.workId ? attention?.byId(turn.workId) : undefined;
  if (!turn || !attention || !request) return;
  const names = turn.asked ?? turn.causedBy ?? [];
  const ended = openDelegations(request).filter(item => item.to === turn.agentId && names.includes(item.id));
  if (ended.length === 0) return;
  const stopped = host.governance.revoked(resourceKey("work", request.id)) !== undefined;
  const { id: workId, owner, conversation, generation, epoch, isolated, previous, taskId } = request;
  const work = { id: workId, owner, conversation, generation, epoch, isolated, previous, taskId };
  const told = stopped ? [] : ended.filter(item => host.registry.tryGet(item.from) !== undefined);
  const name = host.registry.tryGet(turn.agentId)?.profile.name ?? "an agent since removed";
  const reason = WHY[why] ?? `it was not picked up again after a restart (${why})`;
  let unsaid: string | undefined;
  if (told.length > 0) {
    try { host.bus.notifySenders({ id: turn.agentId, profile: { name } }, told.map(item => ({ id: item.id, fromId: item.from, work })), reason, true); }
    catch (error) { unsaid = error instanceof Error ? error.message : String(error); console.error(`[resume] ${id}: whoever asked could not be told it was given up: ${unsaid}`); }
  }
  // The note settles what it names once it is kept. What it did not — nobody to tell, a request that must not be woken, a note that could not be kept — is closed here, by this turn.
  attention.settled({ request: request.id, delegations: ended.map(item => item.id), why: "interrupted" }, `turn:${id}`);
  if (unsaid !== undefined && request.status === "waiting") attention.settle(work, "waiting", `${name} did not finish what it was asked: ${reason}. Whoever asked could not be told (${unsaid}).`.slice(0, 300), "interrupted");
}
