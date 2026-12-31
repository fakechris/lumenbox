/**
 * What a piece of work that waits is still owed, in one place (INV-2851).
 *
 * A turn that ends with something still to come — a job running on, a fork not yet back, a consent asked for, a
 * teammate's answer — leaves its work "waiting for related work", and the conversation is held for it: nothing that
 * is not part of that work starts there. The wait ends when what was owed arrives and starts a turn. Some things
 * end without arriving: a job's end that goes on the record instead of waking (the fourth quiet success in a row, a
 * success under "wake only on failure"), a job whose box was replaced, a wake nobody may hear any more. Each of
 * those settled its own record and left the work waiting on nothing, for as long as nobody wrote in the
 * conversation again.
 *
 * So what a work is owed is counted by one function (`owedTo`), read by the turn that decides to wait and by
 * whoever looks again later. When a record on the pending-work ledger is settled, or a hold on the work is let go,
 * the work is looked at again (`reconsider`): still waiting for related work, with nothing owed, nothing queued for
 * it and no turn running, it is over, and it ends the way a turn with nothing pending ends it. And because a path
 * that forgets to ask is exactly what this is for, a sweep (`WaitingSweep`) finds any work left in that state and
 * ends it, on its second look so that something on its way has time to land.
 */
import { cardDone, requestOutcome } from "./request-settlement.ts";
import type { CurrentWork, WorkStamp, WorkWait } from "../agents/work-attention.ts";
import type { OpenFork } from "./pending-work.ts";
import { unreadReports } from "./fork-report.ts";
import { closesWithTurn } from "./task-attention.ts";
import type { Task } from "./tasks.ts";

/** What is still to come for a work: each line is one thing, named so a log says what it waits on. */
export interface Owed { approvals: number; awaiting: string[]; queued: number; ledger: string[]; reports: string[] }

export interface OwedWorld {
  /** The consents waiting on a person, each with the work it returns to. */
  approvals(): readonly { returnTo?: { work: { id: string } } }[];
  /** Messages queued for the owner that are part of this work. */
  queued(agentId: string, work: WorkStamp, counted: ReadonlySet<string>): number;
  /** The open records of the pending-work ledger. */
  ledger(): readonly Pick<OpenFork, "id" | "kind" | "workId">[];
  /** The forks whose report is on record for this work and that no turn of it has read (INV-3603): owed whether or not anything is queued. */
  reports?(work: Pick<CurrentWork, "id" | "owner" | "conversation">): string[];
}

/** Ledger kinds that are not something a work waits for: a reminder is due by the clock, and a command's record is about its effect. */
const NOT_AWAITED = new Set(["reminder", "command"]);

/** Everything `work` is still owed. `ledgerWorkId` is the id its ledger records carry, when that is not the root's own (a turn resumed under another). */
export function owedTo(world: OwedWorld, work: Pick<CurrentWork, "id" | "owner" | "conversation" | "generation" | "epoch" | "awaiting">, ledgerWorkId: string = work.id): Owed {
  const reports = world.reports?.(work) ?? [];
  return {
    approvals: world.approvals().filter(item => item.returnTo?.work.id === work.id).length,
    awaiting: [...work.awaiting],
    queued: world.queued(work.owner, work, new Set(reports)),
    ledger: world.ledger().filter(item => item.workId === ledgerWorkId && !NOT_AWAITED.has(item.kind)).map(item => `${item.kind}:${item.id}`),
    reports,
  };
}

export const owedCount = (owed: Owed): number => owed.approvals + owed.awaiting.length + owed.queued + owed.ledger.length + owed.reports.length;

/**
 * Whether related work is still owed to a request: the one answer a done card's request is settled by (INV-3423), asked of
 * the request as the host holds it now, whichever request its conversation is on.
 */
export const owesOf = (host: Parameters<typeof owedWorldOf>[0] & { bus?: { workAttention?: { byId(id: string): CurrentWork | undefined } } }) =>
  (work: CurrentWork): boolean => owedCount(owedTo(owedWorldOf(host), host.bus?.workAttention?.byId(work.id) ?? work)) > 0;

export type OwedSubject = Pick<CurrentWork, "id" | "owner" | "conversation" | "generation" | "epoch" | "awaiting">;

/** Minimal work identity for a routine Run (routine-runs-live.ts) so one owed counter covers person and routine work alike (INV-2958). */
export function workOfRun(runId: string, agentId: string, conversation: string): OwedSubject {
  return { id: runId, owner: agentId, conversation, generation: 0, epoch: 0, awaiting: [] };
}

export interface LiveOwedWorld extends OwedWorld {
  /** Something a work may have been owed has ended: a ledger record settled, a consent answered. */
  onSettled?: (listener: () => void) => () => void;
}

/** One OwedWorld builder shared by the orchestrator's routine runs and tests (INV-2958). */
export function owedWorldOf(host: {
  policy?: { pending(): readonly { returnTo?: { work: { id: string } } }[]; settlements?: { on(listener: () => unknown): () => void } };
  bus?: { relatedPending?(agentId: string, work: WorkStamp, counted?: ReadonlySet<string>): number };
  pendingWork?: { open(): readonly Pick<OpenFork, "id" | "kind" | "workId">[]; onSettled?(listener: (item: OpenFork) => void): (() => void) | void; forks?: import("./pending-work.ts").PendingWork["forks"] };
  registry?: Partial<Parameters<typeof unreadReports>[0]["registry"]>;
}): LiveOwedWorld {
  const sources = [
    ...(host.pendingWork?.onSettled !== undefined ? [(listener: () => void) => host.pendingWork!.onSettled!(() => listener())] : []),
    ...(host.policy?.settlements !== undefined ? [(listener: () => void) => host.policy!.settlements!.on(() => listener())] : []),
  ];
  return {
    approvals: () => host.policy?.pending() ?? [],
    queued: (agentId, work, counted) => host.bus?.relatedPending?.(agentId, work, counted) ?? 0,
    ledger: () => host.pendingWork?.open() ?? [],
    reports: work => host.registry?.readTranscript ? unreadReports({ registry: host.registry as never, pendingWork: host.pendingWork as never }, work) : [],
    ...(sources.length > 0 ? {
      onSettled: listener => {
        const offs = sources.map(source => source(listener));
        return () => { for (const off of offs) if (typeof off === "function") off(); };
      },
    } : {}),
  };
}

/**
 * Waits until the conversation is idle AND nothing remains owed to `work` (`owedTo` / `owedCount`),
 * re-settling after each owed item finishes so a derived background Fork's wake turn completes first (INV-2958).
 *
 * Looked at again only when something it may be owed ends (`onSettled`), never on a timer (INV-2973): with no such
 * event there is nothing new to see. `stop` is asked at each look.
 */
export async function settleWork(
  world: OwedWorld,
  work: OwedSubject,
  settle: () => Promise<void>,
  options: { onSettled?: (listener: () => void) => () => void; stop?: () => boolean } = {}
): Promise<"settled" | "stopped"> {
  let wake: (() => void) | undefined, changed = false;
  const poke = () => { changed = true; wake?.(); };
  // Listened to before the first look, so an ending between a look and the wait is not missed.
  const off = options.onSettled?.(poke);
  try {
    for (;;) {
      changed = false;
      await settle();
      if (options.stop?.() === true) return "stopped";
      if (owedCount(owedTo(world, work)) === 0) return "settled";
      if (!changed) await new Promise<void>(resolve => { wake = resolve; });
      wake = undefined;
    }
  } finally {
    off?.();
  }
}

export interface WaitingWorld extends OwedWorld {
  attention: {
    all(): CurrentWork[];
    byId(id: string): CurrentWork | undefined;
    get(agent: string, conversation: string): CurrentWork | undefined;
    settle(stamp: WorkStamp, status: CurrentWork["status"], reason?: string, wait?: WorkWait): void;
  };
  /** Whether a turn holds the owner's conversation now. */
  active(agentId: string, conversation: string): boolean;
  tasks?: { get(id: string): Task | undefined; endDoneRequest?(id: string): boolean; update(id: string, changes: { note: string }, by: string, run?: string, now?: Date): unknown; turnFinished(id: string, now?: Date): unknown };
  /** Lets what the conversation held behind this work start. */
  wake(agentId: string): void;
  log(line: string): void;
}

/** Said of a work that ended because what it waited for ended without a message. */
export const NOTHING_OWED = "what it waited for ended without a message";

export type Reconsidered = "returned" | "ended" | "owed" | "running" | "not-waiting";

/** The done card this request is carried by, if it is one: such a request is found by its id, whatever it waits on and whichever request is current. */
const doneCardOf = (world: WaitingWorld, work: CurrentWork | undefined): Task | undefined => {
  const card = work?.taskId === undefined ? undefined : world.tasks?.get(work.taskId);
  return card !== undefined && cardDone(card, work!) ? card : undefined;
};

/** Whether `work` waits for related work it is no longer owed anything of; `owed` and `running` say why not. */
function stranded(world: WaitingWorld, work: CurrentWork | undefined): Reconsidered {
  if (doneCardOf(world, work) !== undefined)
    return work!.status === "running" ? "running" : work!.status !== "waiting" ? "not-waiting" : owedCount(owedTo(world, work!)) > 0 ? "owed" : "ended";
  if (work === undefined || work.status !== "waiting" || work.wait !== "dependency" || world.attention.get(work.owner, work.conversation)?.id !== work.id) return "not-waiting";
  if (world.active(work.owner, work.conversation)) return "running";
  return owedCount(owedTo(world, work)) > 0 ? "owed" : "ended";
}

/**
 * A quiet dependency drain can close only a request its owner already answered.
 * Older work without a disposition goes back through settlement, never straight to done.
 */
export function reconsider(world: WaitingWorld, workId: string, now: Date = new Date()): Reconsidered {
  const work = world.attention.byId(workId), state = stranded(world, work);
  if (state !== "ended" || work === undefined) return state;
  // A done card's request is settled in the card's own record, by the reading every entrance shares; the bus reads it in from there.
  const done = doneCardOf(world, work);
  if (done !== undefined) return world.tasks!.endDoneRequest?.(done.id) === true ? "ended" : "not-waiting";
  if (work.onDrain !== "answered") {
    const result = requestOutcome({ work, how: "done", now: now.getTime(), owed: false, unfinished: true,
      confirmation: false, requested: work.onDrain === "continue" }, () => work.taskId ? world.tasks?.get(work.taskId) : undefined);
    world.attention.settle(work, result.status, result.reason, result.wait);
    world.wake(work.owner);
    return "returned";
  }
  world.attention.settle(work, "answered", NOTHING_OWED);
  // The card says why, where a person reads what became of the request: on its history and so in the feed.
  const card = work.taskId === undefined ? undefined : world.tasks?.get(work.taskId);
  if (card !== undefined && card.status !== "done" && card.status !== "dropped") world.tasks!.update(card.id, { note: `ended: ${NOTHING_OWED}` }, "host", undefined, now);
  if (closesWithTurn(card)) world.tasks!.turnFinished(card!.id, now);
  world.log(`work ${work.id} of ${work.owner} in ${work.conversation} waited for related work and is owed nothing: ended`);
  world.wake(work.owner);
  return "ended";
}

/** How long a work must have been seen waiting on nothing before the sweep ends it. */
export const STRANDED_GRACE_MS = 60_000;

/**
 * The sweep for "waiting with nothing owed". A work it finds in that state is remembered; found so again at least
 * `graceMs` later, it is ended. Anything else forgets it. The first look never ends anything: a consent just
 * answered or a result just read may be a tick away from the message that carries it on.
 */
export class WaitingSweep {
  private readonly seen = new Map<string, number>();
  constructor(private readonly world: WaitingWorld, private readonly graceMs: number = STRANDED_GRACE_MS) {}

  /** One pass; returns the ids of the works it ended. */
  pass(now: Date = new Date()): string[] {
    const ended: string[] = [], waiting = new Set<string>();
    for (const work of this.world.attention.all()) {
      if (stranded(this.world, work) !== "ended") continue;
      waiting.add(work.id);
      const since = this.seen.get(work.id);
      if (since === undefined) { this.seen.set(work.id, now.getTime()); continue; }
      if (now.getTime() - since >= this.graceMs && reconsider(this.world, work.id, now) === "ended") ended.push(work.id);
    }
    for (const id of [...this.seen.keys()]) if (!waiting.has(id) || ended.includes(id)) this.seen.delete(id);
    return ended;
  }
}
