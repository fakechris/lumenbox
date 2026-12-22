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

import { permitsNotice, type NoticeRoute } from "./routine-notice-route.ts";
import { tr } from "../i18n/messages.ts";
import { type AgentRegistry, conversationIdFor } from "../agents/registry.ts";
import type { ChannelManager } from "../channels/manager.ts";
import type { FollowUpBudget } from "../host/follow-up-budget.ts";
import type { Principals } from "../host/principals.ts";
import type { PushBudget } from "../host/push-budget.ts";
import type { PersonReach } from "../host/reach-person.ts";
import { outboundRedactor } from "../host/redact-outbound.ts";
import { explainEnd } from "../host/routine-end.ts";
import { explainIdlePause } from "../host/routine-idle.ts";
import { explainFailure, explainRecovery, type NamedFailure } from "../host/routine-retry.ts";
import type { EpisodeChange, ExceptionEntry } from "../host/exceptions.ts";
import { routineOfKey } from "../host/routine-ledger.ts";
import { explainStall } from "../host/routine-stall.ts";
import type { Scheduler } from "../host/schedule.ts";
import { routineConversation } from "../host/routine-session.ts";
import { type Locale, resolveLocale } from "../i18n/locale.ts";
import { watchRoutineHelp } from "./routine-help.ts";
import { type IntakeHost, wireEventIntake } from "./event-intake-wiring.ts";

export interface RoutineNoticeDeps {
  followUps: FollowUpBudget;
  noticeAllowed?: (route: NoticeRoute) => boolean;
  pushBudget: Pick<PushBudget, "admit">;
  channels: Pick<ChannelManager, "tryPushToChat">;
  reach: Pick<PersonReach, "ownerOf" | "tell">;
  principals: Pick<Principals, "list" | "roleOf">;
  registry: Pick<AgentRegistry, "tryGet" | "box">;
  /** The page's feed (server.ts `broadcast`): a host notice there, which is also what makes an open page read "Needs you" again. */
  broadcast: (event: { type: "error"; message: string; boxId: string; agentId?: string }) => void;
  localeOfPerson: (principalId: string) => Locale;
  log: (line: string) => void;
  /** This installation's address as an operator configured it, for the link in a request for help (INV-3249). */
  publicUrl?: () => string | undefined;
  /** The orchestrator, for the one intake of events (event-intake-wiring.ts); absent, nothing is taken and a stall is still told. */
  orchestrator?: IntakeHost;
  /** Where the event intake keeps its ledger (`events.jsonl`), given by the caller; required with `orchestrator`. */
  eventsPath?: string;
  /** What scrubs held values from words on their way out (INV-1360). */
  vault?: { heldValues(): Parameters<typeof outboundRedactor>[0] };
  /** The start gate's opening, when the host has one: open events are looked at again after it (event-intake-wiring.ts). */
  started?: Promise<unknown>;
}

/** Host-side chat delivery helpers for routines: cross-box room guard, daily push budget, and grant-bound outbound pushes (INV-541, INV-1576, INV-2960). */
export function routineChatDeliveries(deps: {
  channelBox?: (channel: string) => string | undefined;
  registry: Pick<AgentRegistry, "tryGet" | "boxOf" | "listBoxes" | "agentsIn" | "readTranscript">;
  pushBudget: Pick<PushBudget, "admit" | "perDayOf">;
  chats: () => Pick<ChannelManager, "tryPushToChat"> | undefined;
  log: (line: string) => void;
}) {
  const crossBoxRefusal = (chatKey: string, fromAgentId?: string): string | undefined => {
    const owner = fromAgentId === undefined ? undefined : deps.registry.tryGet(fromAgentId);
    if (owner === undefined) return undefined;
    const myBox = deps.registry.boxOf(owner.id).id, conversation = conversationIdFor(chatKey);
    const elsewhere = deps.registry.listBoxes().filter(box => box.id !== myBox)
      .some(box => deps.registry.agentsIn(box.id).some(agent => deps.registry.readTranscript(agent.id, conversation).length > 0));
    const here = deps.registry.agentsIn(myBox).some(agent => deps.registry.readTranscript(agent.id, conversation).length > 0);
    if (!elsewhere || here) return undefined;
    const why = `refused: ${owner.profile.name} (box ${deps.registry.boxOf(owner.id).name}) tried to report into ${chatKey}, which is another box's room`;
    deps.log(why);
    return why;
  };
  return {
    crossBoxRefusal,
    deliverToChat: async (chatKey: string, text: string, fromAgentId?: string, exempt?: boolean, incident?: string) => {
      const refused = crossBoxRefusal(chatKey, fromAgentId);
      if (refused !== undefined) return { delivered: false, notSent: true, why: refused };
      deps.log(`scheduled report → ${chatKey}`);
      const door = deps.chats();
      if (door === undefined) return { delivered: false, notSent: true, why: "no channels are configured" };
      if (deps.pushBudget.admit({ ...(fromAgentId !== undefined ? { agentId: fromAgentId } : {}), chatKey, text, ...(incident ? { incident } : {}), exempt: exempt === true }) === "hold") {
        deps.log(`push from ${fromAgentId} held for ${chatKey}'s digest: past its ${deps.pushBudget.perDayOf(fromAgentId!)}-a-day allowance`);
        return { delivered: false, queued: true, why: "held for today's digest: past the agent's daily allowance" };
      }
      return door.tryPushToChat(chatKey, text, { kind: "notice", ...(incident ? { incident } : {}), about: `report from ${fromAgentId ?? "a routine"}`, urgent: exempt === true, ...(fromAgentId !== undefined ? { from: fromAgentId } : {}) });
    },
    deliverRoutineOutbound: async (chatKey: string, text: string, meta: import("../host/routine-outbound.ts").RoutineDelivery) => {
      const owner = deps.channelBox?.(meta.declaration.channel);
      if (owner && owner !== meta.boxId) return { delivered: false, notSent: true, why: "The channel belongs to another Box. Check the sender." };
      const refused = crossBoxRefusal(chatKey, meta.agentId);
      if (refused !== undefined) return { delivered: false, notSent: true, why: refused };
      const door = deps.chats();
      if (door === undefined) return { delivered: false, notSent: true, why: "no channels are configured" };
      return door.tryPushToChat(chatKey, text, { kind: "routine", slug: meta.slug, grantId: meta.grantId, from: meta.agentId, delivery: meta });
    },
  };
}

export function routineNotices(scheduler: Pick<Scheduler, "onLifecycle">, deps: RoutineNoticeDeps): () => void {
  const { followUps, channels, log } = deps;
  type Source = { boxId?: string; agent?: string; slug: string };
  const route = (source: Source, purpose: NoticeRoute["purpose"], chatKey?: string) => {
    if (!chatKey || chatKey === "owner" || chatKey === "admins") return undefined;
    const { agent, slug, boxId = deps.registry.box.id } = source;
    if (agent && (deps.noticeAllowed ?? permitsNotice)({ boxId, agent, slug, purpose, chatKey })) return chatKey;
    log("Routine notice target not authorized in routine-notices.json. Check Automations.");
    return undefined;
  };
  const review = (locale: Locale) => tr("routine.reviewNotice", locale);
  /** The agent's own person, or the admins, each in their own language: where a notice goes when its routine reports to no chat. */
  const toPeople = (about: string, exempt: boolean, target?: string) => async (agentId: string | undefined, text: (locale: Locale) => string) => {
    const owner = target !== "admins" && agentId !== undefined ? deps.reach.ownerOf(agentId) : undefined;
    const people = owner !== undefined ? [owner.id] : deps.principals.list().filter(person => deps.principals.roleOf(person.id) === "admin").map(person => person.id);
    const sent = await Promise.all(people.map(id => deps.reach.tell(id, (owner ? text : review)(deps.localeOfPerson(id)), {
      about: owner ? about : "routine notice", ...(exempt ? { exempt } : {}), ...(agentId !== undefined ? { from: agentId } : {}) })));
    return sent.find(result => result.delivered) ?? sent[0] ?? { delivered: false, why: "its agent is no one person's and there is no admin to tell" };
  };
  const ledger = deps.orchestrator?.exceptions;
  let stopped = false, stopHelp: (() => void) | undefined;
  if (ledger) void Promise.resolve(deps.started).then(() => {
    if (!stopped) stopHelp = watchRoutineHelp(ledger, deps);
  }).catch(() => log("Could not start routine help delivery"));
  const intake = deps.orchestrator === undefined || deps.eventsPath === undefined ? undefined : wireEventIntake(deps.orchestrator, { path: deps.eventsPath,
    pushBudget: deps.pushBudget, channels, broadcast: deps.broadcast, log, ...(deps.started !== undefined ? { started: deps.started } : {}),
    toPeople: (agentId, text, about) => toPeople(about, true)(agentId, text),
    ...(deps.vault !== undefined ? { redact: text => outboundRedactor(deps.vault!.heldValues())(text) } : {}),
  });
  /** An ordinary notice in a chat: information, not something that needs anybody (docs/121 §3) — never urgent, never on the page. */
  const noticeChat = (about: string) => (chatKey: string, text: string, agentId?: string) =>
    channels.tryPushToChat(chatKey, text, { kind: "notice", about, ...(agentId !== undefined ? { from: agentId } : {}) });
  const urgentChat = (about: string) => (chatKey: string, text: string, agentId?: string) => {
    deps.pushBudget.admit({ ...(agentId !== undefined ? { agentId } : {}), chatKey, text, exempt: true });
    return channels.tryPushToChat(chatKey, text, { kind: "notice", about, urgent: true, ...(agentId !== undefined ? { from: agentId } : {}) });
  };
  const onPage = (agentId: string | undefined) => (text: (locale: Locale) => string) =>
    deps.broadcast({ type: "error", message: text(resolveLocale({})), boxId: deps.registry.box.id, ...(agentId !== undefined ? { agentId } : {}) });
  const raise = (slug: string, name: string, agent: string | undefined, deliver: string | undefined) => (text: string) => {
    if (agent === undefined) return;
    intake?.take({
      source: "routine", agentId: agent, subject: text, conversation: routineConversation(slug),
      urgency: "urgent", routine: { slug, name }, carried: true, listed: true,
      ...(deliver !== undefined ? { replyTo: deliver } : {}),
    });
  };
  const localeOf = (chatKey: string) => resolveLocale({ channelType: chatKey.split(":")[0] });

  /**
   * A routine its failures never pause (`continuing`: K = 0, an organisation's by default, INV-3003) is said from its exception
   * episode: the same episode the help webhook sends as `run.failed` and `run.failed.resolved`, so the chat and the webhook are
   * two outputs of one window and agree on when it opened and closed. Once when it opens and once when it closes, however many
   * runs fail between (INV-2816), and as information: it keeps running, so silence is safe (docs/121 §3) — an ordinary notice,
   * counted like any other, not urgent and not on the page as something that needs anybody. Unless its file says its events
   * are urgent. The scheduler's own failure only lends the words and the route (its name, its escalation chat).
   */
  const lastFailure = new Map<string, NamedFailure>();
  const continuous = (agent: string | undefined) => agent !== undefined && deps.orchestrator?.spendLimits?.alertsOnly?.(agent) === true;
  const sayEpisode = (entry: ExceptionEntry, change: EpisodeChange) => {
    if (entry.kind !== "routine" || entry.outcome !== "failed") return;
    const { slug, boxId = deps.registry.box.id } = routineOfKey(entry.subject);
    const key = JSON.stringify([boxId, entry.agent, slug]);
    queueMicrotask(() => { // the run's own failure, with its route, is lent right after the episode is written
      const failure = lastFailure.get(key), name = failure?.name ?? slug;
      const escalationChat = route({ slug, boxId, agent: entry.agent }, "escalate", failure?.escalate);
      const agent = entry.agent !== undefined ? { agent: entry.agent } : {};
      if (change === "opened") {
        if (failure === undefined) return; // a routine its failures pause is said when it is paused, not before
        const about = `routine failed: ${slug}`, urgent = failure.urgency === "urgent";
        void explainFailure({ escalationChat, toChat: (urgent ? urgentChat : noticeChat)(about), toPeople: toPeople(about, urgent, failure.escalate), localeOf, log,
          ...(urgent ? { onPage: onPage(entry.agent) } : {}) },
        { slug, name, reason: entry.reason, continuing: true, ...(failure.backsOff ? { backsOff: true } : {}), ...agent });
      } else if (entry.resolution === "succeeded" && (failure !== undefined || continuous(entry.agent))) { // its opening was said, before a restart too
        lastFailure.delete(key);
        const about = `routine running again: ${slug}`;
        void explainRecovery({ escalationChat, toChat: noticeChat(about), toPeople: toPeople(about, false, failure?.escalate), localeOf, log },
          { name, failures: entry.attempt, since: entry.firstAt, ...agent });
      }
    });
  };
  const unwatch = ledger?.watch(sayEpisode);

  scheduler.onLifecycle = event => {
    switch (event.kind) {
      case "ended": {
        const about = `routine ended: ${event.ended.slug}`;
        void explainEnd({
          toChat: noticeChat(about),
          toPeople: toPeople(about, false), localeOf, log,
        }, { ...event.ended, deliver: route(event.ended, "lifecycle", event.ended.deliver) });
        return;
      }
      case "idle": {
        const allowed = event.routines.filter(item => route(item, "lifecycle", item.deliver));
        const fallback = new Set(event.routines.filter(item => !allowed.includes(item)).map(item => item.agent));
        for (const agent of fallback) void toPeople("routines paused", false)(agent, review).catch(() => log("Routine pause notice unavailable"));
        void explainIdlePause({ followUps, push: (chatKey, text) => channels.tryPushToChat(chatKey, text, { kind: "notice", about: "routines paused: nobody is writing" }), log }, allowed, event.days);
        return;
      }
      case "stalled": {
        const { stall } = event, about = `routine not running: ${stall.slug}`;
        const escalationChat = route(stall, "escalate", stall.escalate);
        void explainStall({
          escalationChat, toChat: urgentChat(about), toPeople: toPeople(about, true, stall.escalate),
          raised: raise(stall.slug, stall.name, stall.agent, escalationChat),
          localeOf, onPage: onPage(stall.agent),
          nameOf: agentId => deps.registry.tryGet(agentId)?.profile.name ?? agentId, log,
        }, stall);
        return;
      }
      case "failed": {
        const { failure } = event, about = `routine failed: ${failure.slug}`;
        // A routine its failures never pause: said from its exception episode above, once when it opens and once when it closes.
        if (failure.continuing === true) { lastFailure.set(JSON.stringify([failure.boxId ?? deps.registry.box.id, failure.agent, failure.slug]), failure); return; }
        // One failed run of a routine that runs again at its next window is on its run record and under Issues, and is nobody's
        // to be told (docs/121 §3, INV-2816): pushing each one was up to K urgent messages a streak, and with K = 0 one a window
        // for ever. What needs a person is the failure that paused it — once, until somebody turns it back on — or any failure
        // of a routine whose file says its events are urgent (INV-2643).
        if (failure.held === undefined && failure.urgency !== "urgent") { log(`${failure.name}: failed (${failure.reason}); it runs again at its next window`); return; }
        const escalationChat = route(failure, "escalate", failure.escalate);
        void explainFailure({
          escalationChat, toChat: urgentChat(about), toPeople: toPeople(about, true, failure.escalate),
          raised: raise(failure.slug, failure.name, failure.agent, escalationChat),
          localeOf, onPage: onPage(failure.agent), log,
        }, failure);
        return;
      }
      default: {
        const _exhaustive: never = event;
        return _exhaustive;
      }
    }
  };
  return () => { stopped = true; stopHelp?.(); unwatch?.(); };
}
