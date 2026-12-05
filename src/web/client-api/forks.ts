/**
 * Background runs (forks) in `/api/v1` (INV-2710, docs/116).
 *
 * Nothing is read a second way here. A run is the page's own projection (web/fork-read.ts `serializeForkSummary`, what
 * `GET /api/transcript?sync=1` and the `fork_update` event carry, with its live step and its usage) turned into the `Fork`
 * resource field by field; what it did is its own conversation, read through `/conversations/{id}/messages` as the page's
 * inspector reads its transcript; stopping it is the page's stop (`POST /api/forks/cancel`, the same function).
 *
 * Who may read a run is who may read the conversation that sent it out: its agent within reach and, for a service token, a
 * view with conversation text. Anything else answers 404, as a run that does not exist.
 */

import type { ForkChild } from "../../host/fork-events.ts";
import type { ForkAccess, ForkSummaryView } from "../fork-read.ts";
import { conversationFor, conversationIdOf } from "./conversations.ts";
import type { Call } from "./frame.ts";
import { refuse } from "./frame.ts";
import { apiTime } from "./times.ts";
import { sightOf } from "./visibility.ts";

const forksOf = (call: Call): ForkAccess => call.deps.forks ?? refuse("api-not-found");
const timeOf = (at: string) => (Number.isNaN(Date.parse(at)) ? undefined : apiTime(at));

/** One run as v1 says it: built from the page's projection, never the record. `steps` only when one run is asked for. */
function forkResource(call: Call, view: ForkSummaryView, steps?: ForkChild["steps"]) {
  const sight = sightOf(call), agent = call.deps.world.agents().find(fact => fact.id === view.agentId);
  const task = view.taskId !== undefined ? sight.byId.get(view.taskId) : undefined;
  const activity = typeof view.doing === "string" ? view.doing : view.doing?.[call.locale] ?? view.doing?.en;
  const handover = {
    ...(view.forwardedRequest !== undefined ? { forwardedRequest: view.forwardedRequest } : {}), ...(view.scope !== undefined ? { scope: view.scope } : {}),
    ...(view.doNotTouch !== undefined ? { doNotTouch: [...view.doNotTouch] } : {}), ...(view.doneWhen !== undefined ? { doneWhen: view.doneWhen } : {}),
  };
  const started = timeOf(view.startedAt) ?? apiTime(new Date().toISOString()), updated = timeOf(view.lastAt) ?? started;
  return {
    id: view.id, conversationId: conversationIdOf(view.agentId, view.child), parentConversationId: conversationIdOf(view.agentId, view.parent),
    agentId: view.agentId, ...(agent !== undefined ? { agentName: agent.name } : {}), title: view.title, brief: view.brief, status: view.status,
    ...(view.reason !== undefined ? { reason: view.reason } : {}), ...(view.waitingFor !== undefined ? { waitingFor: view.waitingFor } : {}),
    ...(view.waitingApprovalId !== undefined ? { waitingApprovalId: view.waitingApprovalId } : {}), ...(activity !== undefined && activity !== "" ? { activity } : {}),
    ...(task !== undefined && sight.task(task) ? { workId: task.id } : {}), ...(Object.keys(handover).length > 0 ? { handover } : {}),
    ...(view.mode !== undefined ? { mode: view.mode } : {}), ...(view.model !== undefined ? { model: view.model } : {}),
    ...(view.worktreeBranch !== undefined ? { worktreeBranch: view.worktreeBranch } : {}), ...(view.worktreeStatus !== undefined ? { worktreeStatus: view.worktreeStatus } : {}),
    ...(view.tokens !== undefined ? { tokens: view.tokens } : {}), ...(view.calls !== undefined ? { modelCalls: view.calls } : {}),
    startedAt: started, updatedAt: updated,
    ...(steps !== undefined ? {
      steps: steps.flatMap(step => {
        const at = timeOf(step.at);
        return at === undefined ? [] : [{
          event: step.event.replace(/^fork\./, ""), at, ...(step.status !== undefined ? { status: step.status } : {}), ...(step.detail !== undefined ? { detail: step.detail } : {}),
        }];
      }),
    } : {}),
  };
}

/** A list of runs and how many stand where: the breakdown a work's panel and a conversation's chips show. */
function forkList(call: Call, views: readonly ForkSummaryView[]) {
  const sight = sightOf(call);
  const shown = views.filter(view => sight.text && sight.agent(view.agentId));
  return {
    items: shown.map(view => forkResource(call, view)), total: shown.length,
    done: shown.filter(view => view.status === "done").length, active: shown.filter(view => view.status === "running" || view.status === "waiting").length,
  };
}

/** The run a path names, if the caller may read the conversation that sent it out; 404 otherwise. */
function forkFor(call: Call, id: string) {
  const found = forksOf(call).get(id), sight = sightOf(call);
  if (found === undefined || !sight.text || !sight.agent(found.view.agentId)) return refuse("api-not-found");
  if (!call.deps.world.agents().some(fact => fact.id === found.view.agentId)) return refuse("api-not-found");
  return found;
}

export function listConversationForks(call: Call) {
  const found = conversationFor(call, String(call.params.id));
  return forkList(call, forksOf(call).ofConversation(found.agent.id, found.conversation));
}

export function listWorkForks(call: Call) {
  const sight = sightOf(call), task = sight.byId.get(String(call.params.id));
  if (task === undefined || !sight.task(task)) return refuse("api-not-found");
  return forkList(call, forksOf(call).ofTask(task.id));
}

export function getFork(call: Call) {
  const found = forkFor(call, String(call.params.id));
  return forkResource(call, found.view, found.steps);
}

/** The page's stop: one stopped already answers the same; one that cannot be stopped is refused with why. */
export async function cancelFork(call: Call) {
  const found = forkFor(call, String(call.params.id));
  if (call.caller!.person.role === "viewer") return refuse("api-role-needed");
  const at = () => apiTime(new Date().toISOString());
  if (found.view.status === "cancelled") return { id: found.view.id, status: "cancelled", stopped: false, at: at() };
  const reason = typeof call.body.reason === "string" && call.body.reason.trim() !== "" ? call.body.reason.trim() : "stopped by user";
  const result = await forksOf(call).cancel(found.view.agentId, found.view.id, reason);
  if (!result.ok) return refuse("fork-cancel-failed", { reason: result.reason });
  return { id: found.view.id, status: "cancelled", stopped: true, at: at() };
}

/** The run of this agent an approval was asked for by, when the caller may read it: what `InboxItem.forkId` names. */
export function forkOfApproval(call: Call, agentId: string, approvalId: string): { forkId: string } | Record<string, never> {
  const sight = sightOf(call);
  if (!sight.text || !sight.agent(agentId)) return {};
  const id = call.deps.forks?.byApproval(agentId, approvalId);
  return id !== undefined ? { forkId: id } : {};
}
