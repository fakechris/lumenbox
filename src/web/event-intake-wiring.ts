/**
 * The one intake for events (host/event-intake.ts, INV-2643), given this host's doors.
 *
 * Here, and not in server.ts, so every source is wired the same way in one place: the scheduler hands it a routine's
 * URL being called, a message a listener matched and what a scheduled run found; the fork record tells it when work
 * taken to the background started and ended; the chat door hands it each message (`answerEvent`, at the door's `ask`).
 * What it says leaves by the doors everything else leaves by, with held values scrubbed on the way out.
 */

import type { AgentBus } from "../agents/bus.ts";
import type { AgentRegistry } from "../agents/registry.ts";
import type { ChannelManager } from "../channels/manager.ts";
import { EventIntake } from "../host/event-intake.ts";
import { type ExceptionLedger, noteUrgentEvent } from "../host/exceptions.ts";
import type { PendingWork } from "../host/pending-work.ts";
import type { PushBudget } from "../host/push-budget.ts";
import { routineConversation } from "../host/routine-session.ts";
import type { Scheduler } from "../host/schedule.ts";
import { type Locale, resolveLocale } from "../i18n/locale.ts";

/** The orchestrator, as much of it as the intake reads. */
export interface IntakeHost {
  bus: Pick<AgentBus, "supersede" | "isActive" | "personTurnsOf" | "workAttention" | "heard">;
  registry: Pick<AgentRegistry, "readTranscript" | "resolve" | "tryGet" | "box">;
  pendingWork?: Pick<PendingWork, "forks"> | undefined;
  exceptions: ExceptionLedger;
  scheduler: Pick<Scheduler, "intake" | "makeWay" | "missed"> & Partial<Pick<Scheduler, "executions" | "liveRunIn">>;
  /** Approvals waiting on a person, by the agent that asked. */
  policy?: { pending(): readonly { agentId: string }[] };
  settleIn(agentId: string, conversation?: string): Promise<void>;
  replyForMessage(agentId: string, messageId: string, conversation?: string): string;
  eventIntake?: EventIntake;
  /** Whether an agent runs continuously (an organisation's, INV-3001): its failing routine is said from its exception episode (INV-3003). */
  spendLimits?: { alertsOnly?(agentId?: string): boolean } | undefined;
}

export interface IntakeDoors {
  pushBudget: Pick<PushBudget, "admit">;
  channels: Pick<ChannelManager, "tryPushToChat">;
  /** The agent's own person, or the admins, each in their own language (routine-notices.ts). */
  toPeople: (agentId: string | undefined, text: (locale: Locale) => string, about: string) => Promise<{ delivered: boolean; why?: string }>;
  /** Held values never leave in words a person reads (INV-1360). */
  redact?: (text: string) => string;
  broadcast: (event: { type: "error"; message: string; boxId: string; agentId?: string }) => void;
  log: (line: string) => void;
  /** Where the ledger is kept, given by the caller: nothing on this path reads the installation's home itself. */
  path: string;
  /** A host that recovers behind a start gate looks at its open events again once the gate is open (start-gate.ts, INV-2852); without one, at once. */
  started?: Promise<unknown>;
}

export function wireEventIntake(host: IntakeHost, doors: IntakeDoors): EventIntake {
  const forks = (agentId: string) => host.pendingWork?.forks?.children(agentId) ?? [];
  const redact = doors.redact ?? (text => text);
  const canYield = (conversation: string, id: string, key?: string) => {
    const run = host.scheduler.liveRunIn?.(conversation, id);
    return run?.id === id && run.state === "taken" && !run.parked && !run.reconcile && (key === undefined || key === run.key);
  };
  // Waiting on a person: a request held in that conversation, a fork stopped at an approval, or — the gate does not say
  // which turn asked — any approval of this agent's still unanswered, in which case nothing of its is cut off.
  const parked = (agentId: string, conversation: string) =>
      host.bus.workAttention?.get(agentId, conversation)?.status === "waiting" ||
      forks(agentId).some(fork => fork.child === conversation && fork.waitingApprovalId !== undefined) ||
      host.policy?.pending().some(approval => approval.agentId === agentId) === true;
  const intake = new EventIntake({
    canYield,
    ...(host.scheduler.executions ? { executions: host.scheduler.executions } : {}),
    path: doors.path,
    bus: host.bus,
    forks,
    settleIn: (agentId, conversation) => host.settleIn(agentId, conversation),
    readTranscript: (agentId, conversation) => host.registry.readTranscript(agentId, conversation),
    replyFor: (agentId, messageId, conversation) => host.replyForMessage(agentId, messageId, conversation),
    toldIn: (agentId, messageId, conversation) =>
      (host.registry.readTranscript(agentId, conversation) as { role?: string; turnId?: string; causedBy?: readonly string[] }[])
        .some(entry => entry.role === "user" && entry.turnId !== undefined && entry.causedBy?.includes(messageId) === true &&
          host.bus.heard?.saidIn(agentId, entry.turnId).some(row => row.kind === "told" && row.conversation === conversation) === true),
    parked,
    toChat: async (chatKey, text, how) => {
      const words = redact(text);
      // What somebody asked for is owed, not counted; what is urgent is counted as what needs a person, and never held.
      if (how.urgent === true) doors.pushBudget.admit({ agentId: how.agentId, chatKey, text: words, exempt: true });
      return doors.channels.tryPushToChat(chatKey, words, { kind: "notice", about: how.about, ...(how.eventReceipt ? { eventReceipt: how.eventReceipt } : {}), urgent: true, from: how.agentId });
    },
    toPeople: (agentId, text, about) => doors.toPeople(agentId, locale => redact(text(locale)), about),
    needsPerson: (event, text, again) => noteUrgentEvent(host.exceptions, event, redact(text), again),
    onPage: (event, text) => doors.broadcast({ type: "error", message: redact(text), boxId: host.registry.box.id, agentId: event.agentId }),
    localeOf: chatKey => resolveLocale({ channelType: chatKey.split(":")[0] }),
    nameOf: agentId => host.registry.tryGet(agentId)?.profile.name ?? agentId,
    log: line => doors.log(`[events] ${line}`),
  });
  host.scheduler.intake = (event, work) => {
    intake.take({
      ...(event.runId ? { runId: event.runId } : {}), source: event.source, agentId: host.registry.resolve(event.agent).id, subject: event.subject, conversation: routineConversation(event.skill.slug),
      routine: { slug: event.skill.slug, name: event.skill.name },
      ...(event.skill.urgency !== undefined ? { urgency: event.skill.urgency } : {}), ...(event.replyTo !== undefined ? { replyTo: event.replyTo } : {}),
      ...(event.refused !== undefined ? { refused: event.refused } : {}), ...(event.carried === true ? { carried: true as const } : {}),
    }, work);
  };
  host.scheduler.missed = slug => intake.missed(slug);
  host.scheduler.makeWay = (agent, _slug, until, key) => {
    const agentId = host.registry.resolve(agent).id;
    return host.bus.supersede(agentId, (conversation, id) => !!id && canYield(conversation, id, key)
      && !parked(agentId, conversation), until).length > 0;
  };
  host.pendingWork?.forks?.onEvent((event, fork) => intake.forkEvent(event, fork));
  host.eventIntake = intake;
  // What was open when the last process stopped: a result that landed meanwhile is delivered, work a restart dropped is said as lost.
  const recover = () => intake.recover().catch(error => doors.log(`[events] recovery: ${error instanceof Error ? error.message : String(error)}`));
  if (doors.started === undefined) void recover();
  else void doors.started.then(recover, () => {}); // a start that failed recovers nothing: the next one does
  return intake;
}
