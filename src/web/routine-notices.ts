/**
 * What the host says, unasked, about a routine that is not running (docs/101 §1): that it paused
 * because nobody writes any more (INV-741), and that its windows are being skipped behind something
 * a person can end (INV-2646). The scheduler decides when; this is where each goes and by which door.
 *
 * A pause for nobody writing is the host saying what it did: one of the room's own messages for the
 * day. A stall needs a person — a routine stuck behind a paused agent or an unanswered card stays
 * stuck until somebody acts — so it is sent as what needs a person (docs/101 §2 and §4.5): counted
 * on the agent's day, never held for the digest, never kept waiting for a quiet conversation. It
 * goes to the chat the routine reports to; a routine that reports to none tells its agent's own
 * person, and an agent that is no one person's tells the admins.
 *
 * A routine whose file says its events are urgent (`urgency: urgent`, INV-2643) stops as an urgent event: its chat is
 * told and so is its agent's person, the stall leads "Needs you", and the one intake has it on record. One that says
 * nothing is told as before. The intake itself is wired here too, because it leaves by the same doors.
 */

import type { AgentRegistry } from "../agents/registry.ts";
import type { ChannelManager } from "../channels/manager.ts";
import type { FollowUpBudget } from "../host/follow-up-budget.ts";
import type { Principals } from "../host/principals.ts";
import type { PushBudget } from "../host/push-budget.ts";
import type { PersonReach } from "../host/reach-person.ts";
import { outboundRedactor } from "../host/redact-outbound.ts";
import { explainEnd } from "../host/routine-end.ts";
import { explainIdlePause } from "../host/routine-idle.ts";
import { explainFailure } from "../host/routine-retry.ts";
import { explainStall } from "../host/routine-stall.ts";
import type { Scheduler } from "../host/schedule.ts";
import { routineConversation } from "../host/routine-session.ts";
import { type Locale, resolveLocale } from "../i18n/locale.ts";
import { type IntakeHost, wireEventIntake } from "./event-intake-wiring.ts";

export interface RoutineNoticeDeps {
  followUps: FollowUpBudget;
  pushBudget: Pick<PushBudget, "admit">;
  channels: Pick<ChannelManager, "tryPushToChat">;
  reach: Pick<PersonReach, "ownerOf" | "tell">;
  principals: Pick<Principals, "list" | "roleOf">;
  registry: Pick<AgentRegistry, "tryGet" | "box">;
  /** The page's feed (server.ts `broadcast`): a host notice there, which is also what makes an open page read "Needs you" again. */
  broadcast: (event: { type: "error"; message: string; boxId: string; agentId?: string }) => void;
  localeOfPerson: (principalId: string) => Locale;
  log: (line: string) => void;
  /** The orchestrator, for the one intake of events (event-intake-wiring.ts); absent, nothing is taken and a stall is still told. */
  orchestrator?: IntakeHost;
  /** What scrubs held values from words on their way out (INV-1360). */
  vault?: { heldValues(): Parameters<typeof outboundRedactor>[0] };
}

export function routineNotices(scheduler: Pick<Scheduler, "idleExplain" | "stallExplain" | "endExplain" | "failExplain">, deps: RoutineNoticeDeps): void {
  const { followUps, channels, log } = deps;
  /** The agent's own person, or the admins, each in their own language: where a notice goes when its routine reports to no chat. */
  const toPeople = (about: string, exempt: boolean) => async (agentId: string | undefined, text: (locale: Locale) => string) => {
    const owner = agentId !== undefined ? deps.reach.ownerOf(agentId) : undefined;
    const people = owner !== undefined ? [owner.id] : deps.principals.list().filter(person => deps.principals.roleOf(person.id) === "admin").map(person => person.id);
    const sent = await Promise.all(people.map(id => deps.reach.tell(id, text(deps.localeOfPerson(id)), { about, ...(exempt ? { exempt } : {}), ...(agentId !== undefined ? { from: agentId } : {}) })));
    return sent.find(result => result.delivered) ?? sent[0] ?? { delivered: false, why: "its agent is no one person's and there is no admin to tell" };
  };
  const intake = deps.orchestrator === undefined ? undefined : wireEventIntake(deps.orchestrator, {
    pushBudget: deps.pushBudget, channels, broadcast: deps.broadcast, log,
    toPeople: (agentId, text, about) => toPeople(about, true)(agentId, text),
    ...(deps.vault !== undefined ? { redact: text => outboundRedactor(deps.vault!.heldValues())(text) } : {}),
  });
  // A routine that reached its declared end (INV-2654): the host saying what it did, once, like the pause for nobody writing.
  scheduler.endExplain = ended => {
    const about = `routine ended: ${ended.slug}`;
    void explainEnd({
      toChat: (chatKey, text, agentId) => channels.tryPushToChat(chatKey, text, { kind: "notice", about, ...(agentId !== undefined ? { from: agentId } : {}) }),
      toPeople: toPeople(about, false), localeOf: chatKey => resolveLocale({ channelType: chatKey.split(":")[0] }), log,
    }, ended);
  };
  scheduler.idleExplain = (routines, days) => void explainIdlePause({ followUps, push: (chatKey, text) => channels.tryPushToChat(chatKey, text, { kind: "notice", about: "routines paused: nobody is writing" }), log }, routines, days);
  scheduler.stallExplain = stall => {
    const about = `routine not running: ${stall.slug}`;
    void explainStall({
      toChat: (chatKey, text, agentId) => {
        deps.pushBudget.admit({ ...(agentId !== undefined ? { agentId } : {}), chatKey, text, exempt: true });
        return channels.tryPushToChat(chatKey, text, { kind: "notice", about, urgent: true, ...(agentId !== undefined ? { from: agentId } : {}) });
      },
      toPeople: toPeople(about, true),
      // The stall says itself and has its own entry; the intake keeps the record that it was raised.
      raised: text => {
        if (stall.agent === undefined) return;
        const routine = { slug: stall.slug, name: stall.name }, replyTo = stall.deliver !== undefined ? { replyTo: stall.deliver } : {};
        intake?.take({ source: "routine", agentId: stall.agent, subject: text, conversation: routineConversation(stall.slug), urgency: "urgent", routine, carried: true, listed: true, ...replyTo });
      },
      localeOf: chatKey => resolveLocale({ channelType: chatKey.split(":")[0] }),
      onPage: text => deps.broadcast({ type: "error", message: text(resolveLocale({})), boxId: deps.registry.box.id, ...(stall.agent !== undefined ? { agentId: stall.agent } : {}) }),
      nameOf: agentId => deps.registry.tryGet(agentId)?.profile.name ?? agentId,
      log,
    }, stall);
  };
  scheduler.failExplain = failure => {
    const about = `routine failed: ${failure.slug}`;
    void explainFailure({
      toChat: (chatKey, text, agentId) => {
        deps.pushBudget.admit({ ...(agentId !== undefined ? { agentId } : {}), chatKey, text, exempt: true });
        return channels.tryPushToChat(chatKey, text, { kind: "notice", about, urgent: true, ...(agentId !== undefined ? { from: agentId } : {}) });
      },
      toPeople: toPeople(about, true),
      raised: text => {
        if (failure.agent === undefined) return;
        const routine = { slug: failure.slug, name: failure.name }, replyTo = failure.deliver !== undefined ? { replyTo: failure.deliver } : {};
        intake?.take({ source: "routine", agentId: failure.agent, subject: text, conversation: routineConversation(failure.slug), urgency: "urgent", routine, carried: true, listed: true, ...replyTo });
      },
      localeOf: chatKey => resolveLocale({ channelType: chatKey.split(":")[0] }),
      onPage: text => deps.broadcast({ type: "error", message: text(resolveLocale({})), boxId: deps.registry.box.id, ...(failure.agent !== undefined ? { agentId: failure.agent } : {}) }),
      log,
    }, failure);
  };
}
