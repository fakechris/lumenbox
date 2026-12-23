/**
 * One run of a routine, from its prompt to its result (the scheduler's `run`; INV-2641).
 *
 * The turn happens in the routine's own conversation (routine-session.ts) — not the agent's main
 * conversation and not the chat it reports to. The chat gets the result: what the run said goes
 * through the resolve step. Only the resolved report reaches the destination.
 *
 * A member's reminder (`origin`, reminders.ts) is not a routine: it is said in the chat it was set
 * in, with that chat's history, as before.
 */

import { routineModel } from "./routine-model.ts";
import { isHelpCode } from "./routine-help.ts";
import type { TurnOutcome } from "../agents/turn-outcome.ts";
import { randomUUID } from "node:crypto";
import { routineSource } from "./routine-process.ts";
import type { AgentBus } from "../agents/bus.ts";
import { type AgentRecord, type AgentRegistry, conversationIdFor, MAIN_CONVERSATION } from "../agents/registry.ts";
import type { BoxGenerations } from "./box-generation.ts";
import { SUPERSEDED, type Urgency } from "./event-urgency.ts";
import type { PromptOptions } from "./prompt-options.ts";
import { replyAfter, replyForMessage, silenceAfter } from "./reply.ts";
import { type DeliverWhen, type DeliveryOutcome, finishRoutineRun, recordRoutineResult, type RoutineDeliveryDeps, routineResolveMode } from "./routine-resolve.ts";
import { enableMainReport, selectedMainReport } from "./routine-report-file.ts";
import { routineRunEnd } from "./routine-outcome.ts";
import { openRoutineSession, reportedLine, routineConversation } from "./routine-session.ts";
import { routineToolScope } from "./routine-prompt.ts";
import type { Run } from "./routine-runs-live.ts";
import { routineNotStarted } from "./routine-start.ts";
import type { BorrowedDesktops } from "./borrowed-desktop.ts";
import { NOT_STARTED } from "./routine-runs.ts";
import { forkedFrom, ownRun, type RunResult } from "./run-result.ts";
import { type LiveOwedWorld, settleWork, workOfRun } from "./work-owed.ts";

/** `found`: what the run told a person — its report as its chat got it, or with no chat what it said — for the event it is (event-intake.ts). */
export type RoutineEnd = { result: RunResult; reason?: string; code?: string; modelFailure?: string; tokens?: number; said?: string; found?: string };

/** What a run needs from the host around it, narrowed so an episode on the real stack can stand in for the orchestrator. */
/** The last lines a chat's conversation holds, oldest first: what the routine judge reads (INV-776). */
/** Builds the RoutineRunHost facade for Orchestrator. */
export function buildRoutineHost(host: {
  providerOf: (agent: string) => import("./provider.ts").ProviderProfile;
  mainReport?: RoutineRunHost["mainReport"];
  reportLocale?: RoutineRunHost["reportLocale"];
  registry: RoutineRunHost["registry"];
  bus: RoutineRunHost["bus"];
  turns: RoutineRunHost["turns"];
  usage: RoutineRunHost["usage"];
  generations: RoutineRunHost["generations"];
  borrowed: RoutineRunHost["desktops"];
  owed: RoutineRunHost["owed"];
  prompt: RoutineRunHost["prompt"];
  settleIn: RoutineRunHost["settleIn"];
  forks: RoutineRunHost["forks"];
  chatOf?: RoutineRunHost["chatOf"];
  reconcile: RoutineRunHost["reconcile"];
  routineResults: ReturnType<NonNullable<RoutineRunHost["delivery"]>>["ledger"];
  recentChatLines: (agentId: string, conversation: string, count: number) => string[];
  deliverToChat?: ReturnType<NonNullable<RoutineRunHost["delivery"]>>["deliverToChat"];
  routineAttachments: Pick<import("./routine-resolve.ts").PendingAttachments, "add">;
  askCheaply: (record: AgentRecord, question: string) => Promise<string | undefined>;
}): RoutineRunHost {
  const log = (line: string) => console.error(`[routine] ${line}`);
  return {
    modelFor: (key, agent) => routineModel(key, agent, () => host.providerOf(agent)),
    reportLocale: host.reportLocale,
    mainReport: host.mainReport, registry: host.registry, bus: host.bus, turns: host.turns, usage: host.usage, generations: host.generations, desktops: host.borrowed, owed: host.owed, log,
    prompt: host.prompt, settleIn: host.settleIn, forks: host.forks, ...(host.chatOf !== undefined ? { chatOf: host.chatOf } : {}), reconcile: host.reconcile,
    delivery: record => ({
      ledger: host.routineResults, recentChat: (chatKey, count) => host.recentChatLines(record.id, conversationIdFor(chatKey), count),
      deliverToChat: host.deliverToChat,
      attachNext: (chatKey, text, _agent, current) => host.routineAttachments.add(chatKey, text, current), mode: routineResolveMode(), ask: question => host.askCheaply(record, question), log,
    }),
  };
}

export function readRecentChatLines(entries: readonly { role?: string; kind?: string; text?: string; host?: true }[], count: number): string[] {
  return entries
    .filter(entry => entry.kind === undefined && entry.host !== true && typeof entry.text === "string" && entry.text.trim() !== "")
    .slice(-count)
    .map(entry => `${entry.role === "assistant" ? "assistant" : "person"}: ${(entry.text as string).trim().slice(0, 400)}`);
}

export interface RoutineRunHost {
  reportLocale?: ((agentId: string) => import("../i18n/locale.ts").Locale) | undefined;
  mainReport?: ((agentId: string, text: string, report?: string | false) => DeliveryOutcome) | undefined;
  registry: Pick<AgentRegistry, "resolve" | "boxOf" | "readTranscript" | "contextStore" | "readDurableState" | "writeCheckpoints"> & Partial<Pick<AgentRegistry, "listBoxes">>;
  bus: Pick<AgentBus, "workAttention" | "pauseOf" | "dropAdmissionsWhere" | "isActive" | "heard"> & Partial<Pick<AgentBus, "cutOffUntil">>;
  prompt: (agent: string, text: string, options: PromptOptions) => Promise<void>;
  /** Resolves once nothing is running or ready in that conversation. */
  settleIn: (agentId: string, conversation: string) => Promise<void>;
  turns?: Parameters<typeof ownRun>[0] & { outcomeOf?(messageId: string): TurnOutcome | undefined };
  usage: Parameters<typeof ownRun>[1];
  modelFor?: (key: string, agent: string) => string | undefined;
  /** Every fork an agent sent, for what a run's forks cost. */
  forks?: (agentId: string) => Parameters<typeof forkedFrom>[0];
  /** A box reconnected under a run makes its result the old incarnation's (INV-1476). */
  generations?: Pick<BoxGenerations, "stamp" | "stale">;
  /** The chat a routine's conversation reports to, so what its turn tells or asks a person goes there. */
  chatOf?: (conversation: string, chatKey: string | undefined) => void;
  /**
   * The resolve step's doors for one agent; absent, nothing is delivered. The chat door is the host's, and may be
   * missing: `exempt` is what needs a person — an urgent routine's report — which is never held for a digest.
   */
  delivery?: (agent: AgentRecord) => Omit<RoutineDeliveryDeps, "reconcile" | "deliverToChat"> & {
    deliverToChat: ((chatKey: string, text: string, fromAgentId?: string, exempt?: boolean, incident?: string) => Promise<DeliveryOutcome>) | undefined;
  };
  /** Checks a report's commitments against what holds them (INV-528); the note for what nothing holds. */
  reconcile?: (slug: string, agent: string, agentId: string, conversation: string, said: string) => Promise<string | undefined>;
  /** A desktop of its own for a run that declares one, given back when the run is over however it ended (borrowed-desktop.ts, INV-2684). */
  desktops?: Pick<BorrowedDesktops, "wants" | "borrow" | "giveBack">;
  /** Owed-work world shared with work-owed.ts so a routine Run waits for derived background forks before settling (INV-2958). */
  owed?: LiveOwedWorld;
  log?: (line: string) => void;
}

/** A run whose turn never started, and why: `turn_not_started` is not the routine failing; a box that could not lend a desktop is. */
type Unstarted = { result: "failed"; code: string; reason: string };

export interface RoutineRunInput {
  scope?: import("./child-scope.ts").ChildScope;
  current?: () => boolean;
  agent: string;
  prompt: string;
  deliver?: string | undefined;
  /** The routine whose commitments are reconciled afterwards. */
  slug?: string | undefined;
  toolScope?: readonly string[] | undefined;
  deliverWhen?: DeliverWhen | undefined;
  /** Whose result history this is when no slug says (a listener's, INV-802). */
  identity?: string | undefined;
  /** A member's reminder: the host's words, said in the chat's own conversation. */
  origin?: string | undefined;
  /** `urgent`: what the run reports needs a person (event-urgency.ts, INV-2643). */
  urgency?: Urgency | undefined;
  /** Live Run handle from routine-runs-live.ts so derived forks share its owed-work identity (INV-2958). */
  run?: Run | undefined;
}

async function execute(host: RoutineRunHost, run: RoutineRunInput) {
  const record = host.registry.resolve(run.agent), agentId = record.id;
  const routine = run.origin === undefined ? run.slug ?? run.identity : undefined;
  const conversation = routine !== undefined ? routineConversation(routine) : run.deliver !== undefined ? conversationIdFor(run.deliver) : MAIN_CONVERSATION;
  if (host.desktops?.wants(agentId, run.toolScope) !== true) return during(host, run, record, routine, conversation);
  // Borrowed before the turn, the loan written down before anything is awaited; given back once the run's turns are over.
  const lent = host.desktops.borrow(agentId, conversation);
  try {
    const got = await lent;
    if (!("refused" in got)) return await during(host, run, record, routine, conversation);
    const unstarted: Unstarted = { result: "failed", code: got.busy === true ? NOT_STARTED : "desktop_unavailable", reason: `it drives a desktop and could not borrow one: ${got.refused}` };
    return { record, agentId, routine, conversation, messageId: "", before: 0, entries: [], unstarted, ended: (): RoutineEnd => ({ result: "failed" }), stale: () => false };
  } finally { await host.desktops.giveBack(agentId, conversation); }
}

async function during(host: RoutineRunHost, run: RoutineRunInput, record: AgentRecord, routine: string | undefined, conversation: string) {
  const agentId = record.id;
  const chatModel = routine !== undefined && run.run && !run.scope ? host.modelFor?.(run.run.key, agentId) : undefined;
  if (routine !== undefined) {
    const { renewed } = openRoutineSession(host.registry, host.bus, agentId, conversation);
    if (renewed !== undefined) host.log?.(`${routine}: its conversation was replaced with an empty one (${renewed}); its checkpoints came along`);
    if (run.run && run.deliver === MAIN_CONVERSATION) enableMainReport(run.run, run.run.trigger === "window" && run.deliverWhen === "always");
    if (run.run) run.run.reportExpected = !!run.deliver;
    host.chatOf?.(conversation, run.deliver === MAIN_CONVERSATION ? undefined : run.deliver);
  }
  // The run is the turns its own message set off (INV-2153): their ends and their tokens, never "this agent since then".
  if (run.run) run.run.source ??= routineSource(run.run, run.prompt);
  const messageId = run.run?.source?.messageId ?? randomUUID(), runId = run.run?.id ?? messageId, sinceMs = Date.now();
  const stamp = host.generations?.stamp(host.registry.boxOf(agentId).id);
  // Taken before the turn: "what it said" is everything past this point, and why a reply survives a restart.
  const before = host.registry.readTranscript(agentId, conversation).length;
  if (run.current?.() === false) throw new Error("Reminder request no longer active");
  await host.prompt(run.agent, run.prompt, {
    ...(chatModel ? { chatModel } : {}),
    ...(run.scope ? { childScope: run.scope, orgReader: run.scope.orgReader } : {}),
    ...(run.run?.onAdmitted ? { onAdmitted: run.run.onAdmitted } : {}),
    steerable: false,
    lane: "background",
    execution: run.scope?.lineage ? { kind:"derived", source:"child", id:run.scope.lineage.id } : routine !== undefined ? {kind:"derived",source:"routine",id:runId} : {kind:"root",source:"scheduler",subject:agentId},
    synthetic: true, // model-text: routine
    conversation,
    messageId,
    ...(routine !== undefined ? { routineRunId: runId } : {}),
    // A routine that named its tools keeps the host's own: its notes for next time and how it reports how the run went (routine-prompt.ts).
    ...(run.toolScope !== undefined ? { toolScope: routine !== undefined ? routineToolScope(run.toolScope) : run.toolScope } : {}),
    ...(run.origin !== undefined ? { origin: run.origin } : {}),
  });
  if (routine !== undefined && host.owed !== undefined) {
    // Reuse the Run identity and work-owed counter so derived background forks finish and report back before the run settles (INV-2958),
    // looked at again on each work-owed event (INV-2973).
    const owed = host.owed, work = workOfRun(runId, agentId, conversation);
    await settleWork(owed, work, () => host.settleIn(agentId, conversation), {
      ...(owed.onSettled !== undefined ? { onSettled: owed.onSettled } : {}),
      stop: () => madeWay(host.turns?.outcomeOf?.(messageId), host.bus.cutOffUntil?.(agentId, conversation) !== undefined) || run.run?.state === "ended",
    });
  } else {
    await host.settleIn(agentId, conversation);
  }
  const unstarted = run.origin !== undefined ? undefined : routineNotStarted(host.bus, agentId, conversation, messageId, record.profile.name);
  const entries = host.registry.readTranscript(agentId, conversation);
  const ended = (): RoutineEnd => {
    const models = new Set<string>();
    const outcome = ownRun(host.turns, host.usage, messageId, {
      agentId, conversations: forkedFrom(host.forks?.(agentId) ?? [], conversation, sinceMs), sinceMs,
    }, model => models.add(model));
    if (run.run && models.size) run.run.models = [...models];
    return outcome;
  };
  const stale = (): boolean => stamp !== undefined && host.generations!.stale(stamp, `routine ${run.slug ?? run.identity ?? "ad-hoc"} delivery`);
  return { record, agentId, routine, conversation, messageId, before, entries, unstarted, ended, stale };
}

/** Whether a run made way for an urgent event: its own turn was ended by one. `marked`, the conversation's cut-off mark, is read only when no ending of its turn is known. */
export function madeWay(own: TurnOutcome | undefined, marked: boolean): boolean {
  return own !== undefined ? own.how === "interrupted" && own.by === "urgent_event" : marked;
}

/** A routine's run, or a reminder's: the turn, then what it said to whoever it reports to. */
export async function runRoutine(host: RoutineRunHost, run: RoutineRunInput): Promise<RoutineEnd> {
  const { record, agentId, routine, conversation, messageId, before, entries, unstarted, ended, stale } = await execute(host, run);
  if (unstarted !== undefined) return unstarted;
  // An urgent event took the agent's attention in the middle of this run (INV-2643): nothing is reported for it, and it is not the routine failing.
  // Asked of this run's own turn (INV-2850): the conversation's mark stands as long as the urgent work lasts.
  const cut = madeWay(host.turns?.outcomeOf?.(messageId), host.bus.cutOffUntil?.(agentId, conversation) !== undefined);
  if (cut) return { ...ended(), result: "failed", code: SUPERSEDED, reason: "an urgent event took the agent's attention; it runs again at its next window" };
  const silent = silenceAfter(entries, before);
  const base = ended();
  const report = run.deliver === MAIN_CONVERSATION ? selectedMainReport(run.run) : undefined;
  const said = report ? report.text : replyAfter(entries, before).trim();
  // What the run declared and what the host held were recorded on the Run as the tools were called (INV-2973).
  const resolvedEnd = routine !== undefined ? routineRunEnd(base, run.run, silent?.silent) : base;
  const missing = run.run?.trigger === "window" && run.run.state === "taken" && !run.run.clarifying &&
    run.origin === undefined && run.slug !== undefined && run.deliver === MAIN_CONVERSATION && run.deliverWhen === "always" &&
    (resolvedEnd.result !== "done" || said === "" || silent?.silent !== undefined);
  // An independent report survives a declared failure, never an interrupted turn or an unselected draft.
  const retained = missing && base.result === "done" && !base.code && !silent?.silent && report &&
    (resolvedEnd.result === "blocked" || resolvedEnd.result === "failed") ? report : undefined;
  if (isHelpCode(resolvedEnd.code) && !missing) return resolvedEnd;
  const reported = !missing && routine !== undefined ? reportedLine(said, silent?.silent) : undefined;
  if (run.run?.clarifying) return {
    ...resolvedEnd, ...(reported ? { said: reported } : {}),
    ...(resolvedEnd.result === "done" || resolvedEnd.result === "noop"
      ? { result: "blocked" as const, code: "awaiting_clarification", reason: "Waiting for clarification." } : {}),
  };
  if (run.run?.resources?.active === false) return { ...resolvedEnd, result: "failed", code: "interrupted" };
  const end: RoutineEnd = { ...resolvedEnd, ...(reported !== undefined ? { said: reported } : {}) };
  // The box was reconnected under the run (INV-1476): its result is the old incarnation's and is not delivered.
  if (stale()) return end;
  const slug = run.slug ?? run.identity ?? "ad-hoc";
  const reconcile = missing || run.slug === undefined || host.reconcile === undefined ? undefined : async () => host.reconcile!(run.slug!, run.agent, agentId, conversation, said);
  if (host.delivery === undefined) {
    // No ledger doors configured, but what it committed to is still written down and opens its next run (INV-528, INV-2641).
    if (run.deliver === undefined) await reconcile?.();
    return said !== "" && run.deliver === undefined ? { ...end, found: said } : end;
  }
  const source = run.run?.source ? { source: run.run.source } : {};
  const doors = host.delivery(record), door = doors.deliverToChat, urgent = run.urgency === "urgent";
  if (run.deliver === undefined) {
    // No external chat target: still reconcile commitments and persist the run to routine-results.jsonl (INV-2958).
    const gapsNote = await reconcile?.();
    recordRoutineResult(doors.ledger, {
      ...source, slug,
      result: end.result,
      ...(end.reason !== undefined ? { outcomeReason: end.reason } : {}),
      agentId,
      agentName: record.profile.name,
      said,
      ...(silent ?? {}),
      ...(gapsNote !== undefined ? { gapsNote } : {}),
    });
    return said !== "" ? { ...end, found: said } : end;
  }
  // Execute is over. What it said is written down and a resolve step decides whether the chat hears it (INV-776).
  const deliver = run.deliver;
  const local = deliver === MAIN_CONVERSATION;
  // Never queue main in the external attachment map, which is keyed only by chat address.
  const { attachNext, ...delivery } = doors;
  const resolved = await finishRoutineRun(
    { ...source, slug, result: end.result, agentId, agentName: record.profile.name, deliver, current: run.current,
      ...(run.run?.source?.key === slug && host.registry.listBoxes?.().length === 1 ? { singleSandbox: true } : {}),
      ...(run.deliverWhen !== undefined ? { deliverWhen: run.deliverWhen } : {}),
      ...(missing ? { ownerStatus: host.reportLocale?.(agentId) ?? "zh", said: "", selectedOwnerReport: retained?.text } : { said, ...(silent ?? {}) }) },
    {
      ...delivery, ...(!local && attachNext ? { attachNext } : {}), ...(reconcile !== undefined ? { reconcile } : {}),
      // No door configured is not a delivery: the result stays retryable.
      deliverToChat: async (chatKey, text, fromAgentId) => {
        const send = async (incident?: string): Promise<DeliveryOutcome> => {
          if (local && host.mainReport) {
            const outcome = await host.mainReport(agentId, text, missing ? retained?.name : report && report.name);
            const selected = missing ? retained : report;
            if (run.run) run.run.followup = {
              main: !outcome.delivered ? "unconfirmed" : missing && !retained ? "status" : "report",
              ...(selected && selected.progress ? { progress: selected.progress } : {}),
              ...(outcome.reportFile ? { attachment: outcome.reportFile.status } : {}),
            };
            return outcome;
          }
          if (!local && door) return door(chatKey, text, fromAgentId, urgent, incident);
          return { delivered: false, notSent: true, why: "no chat door is configured" };
        };
        // A status or retained owner report is a private transcript append. It has its own result receipt and
        // must neither reserve a business send nor suppress the scheduler's normal retries.
        if (missing) {
          if (!local || run.run?.state !== "taken" || run.run.resources?.active === false || stale())
            return { delivered: false, notSent: true, why: "Inactive owner report window" };
          return send();
        }
        if (run.run) run.run.reconcile = true;
        if (run.run?.incident) return run.run.incident.send(local ? `main/${agentId}` : chatKey, "deliver_report", text, send);
        const id = randomUUID();
        run.run?.activity?.({ kind: "attempt", tool: "deliverToChat", id });
        const result = await send();
        run.run?.activity?.({ kind: "result", id, outcome: result.delivered || result.queued ? "ok" : result.notSent ? "refused" : "unknown" });
        return result;
      },
    }
  );
  // The result ledger retains execution success. The schedule owes delivery, not another execution.
  // A receipt for the host status cannot resolve an existing help request or change the work outcome.
  if (missing) return end;
  if (resolved.deliveryError !== undefined) return { ...end, result: "blocked", code: "delivery_unconfirmed", reason: resolved.deliveryError };
  if (resolved.queued) return { ...end, result: "partial", code: "delivery_queued", reason: "Queued for delivery" };
  return "delivered" in resolved && resolved.delivered !== undefined ? { ...end, found: resolved.delivered } : end;
}

/** A waiting webhook's run: the same turn, and the caller is told what came of it — its own reply (INV-2153). */
export async function runRoutineAndSay(host: RoutineRunHost, run: Pick<RoutineRunInput, "agent" | "prompt" | "toolScope" | "slug" | "run">): Promise<(RoutineEnd & { said: string }) | Unstarted> {
  const { agentId, routine, messageId, before, entries, unstarted, ended } = await execute(host, run);
  if (unstarted !== undefined) return unstarted;
  const said = replyForMessage(entries, messageId, host.bus.heard === undefined ? undefined : turn => host.bus.heard!.saidIn(agentId, turn)).trim();
  const silent = silenceAfter(entries, before);
  const resolvedEnd = routine !== undefined ? routineRunEnd(ended(), run.run, silent?.silent) : ended();
  if (run.run?.resources?.active === false) return { ...resolvedEnd, result: "failed", code: "interrupted", said: "" };
  return { ...resolvedEnd, said: isHelpCode(resolvedEnd.code) ? "" : said };
}
