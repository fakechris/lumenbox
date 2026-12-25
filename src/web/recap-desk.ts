/**
 * Gives the page an agent's recap, and has one written when it is due (host/recap.ts, docs/137): `POST /api/recap`.
 *
 * It reads what anybody who may open the agent's main conversation reads: the words as the page draws them, and the runs of
 * routines in the agent's own sandbox. So one recap serves everybody there and shows nobody more than the page would.
 * Reading it needs what reading the conversation needs. Having one written spends money, so it needs what sending the agent
 * a message needs: a viewer is given the one that stands and never causes a call.
 */

import {
  type EndedRun, forgotten, type PageRecap, pageRecap, readRecap, type Recap, RECAP_MAX_TOKENS, RECAP_TIMEOUT_MS, type RecapRun, recapDue, recapPrompt, recapRuns,
  recapStands, recapSystem, recapText, rowsHeld, RUNS_BACK_MS, type Said, writeRecap,
} from "../host/recap.ts";
import { unreadIn } from "../agents/not-read-yet.ts";
import { type AgentRegistry, MAIN_CONVERSATION } from "../agents/registry.ts";
import type { BoundedAnswer, BoundedAsk } from "../host/bounded-ask.ts";
import { routineOfKey } from "../host/routine-ledger.ts";
import type { RoutineResultRecord } from "../host/routine-resolve.ts";
import type { RoutineRun, RunRecord } from "../host/routine-runs.ts";
import type { Scheduler } from "../host/schedule.ts";
import { agentTargetByName } from "../identity-target.ts";
import { type ApiError, apiError } from "./api-error.ts";
import type { DisplayEntry } from "./transcript.ts";

/** The words of a conversation as a recap reads them: what was said and how a turn ended, not steps, cards or asides. */
export function saidIn(entries: readonly DisplayEntry[]): Said[] {
  return entries.flatMap((entry): Said[] => {
    const at = entry.messageAt || ("at" in entry ? entry.at : undefined);
    if (at === undefined || !Number.isFinite(Date.parse(at)) || entry.background) return [];
    if (entry.kind === "status") return [{ who: "host", text: entry.text, at }];
    if (entry.kind !== "text" || (entry.aside && !entry.opening) || entry.text.trim() === "") return [];
    // A routine's instructions are filed as a person's words where it ran here (reminders, older runs): nobody typed them.
    if (entry.role === "user") return entry.source === "routine" ? [] : [{ who: "person", text: entry.text, at, ...(entry.provenance === undefined ? { typed: true as const } : {}) }];
    return [{ who: "agent", text: entry.text, at }];
  }).sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
}

interface Ledgers {
  /** The scheduler's half: each routine's last finished line, and one routine's runs, newest first. */
  scheduler: { reportHistory(): readonly RunRecord[]; runs(key: string, limit?: number): readonly RoutineRun[] };
  results: { list(): readonly RoutineResultRecord[] };
  /** The routine a key names, and the sandbox it is in. */
  placeOf: (key: string) => { slug: string; boxId: string };
  /** The agent a run's record names. */
  agentOf: (nameOrId: string, boxId: string) => string | undefined;
}

/** Every run of this agent that ended after `since`, with what it reported and who was told of it. */
export function endedRunsOf(ledgers: Ledgers, agent: { id: string; boxId: string }, since: number): EndedRun[] {
  const ended: EndedRun[] = [];
  let results: readonly RoutineResultRecord[] | undefined;
  for (const { slug: key } of ledgers.scheduler.reportHistory()) {
    const place = ledgers.placeOf(key);
    if (place.boxId !== agent.boxId) continue;
    // Its whole record: windows with nothing new are lines too, and fifty of them hid the run that failed before them.
    const runs = ledgers.scheduler.runs(key, Number.MAX_SAFE_INTEGER).filter(run => !NOT_RUNS.has(run.outcome));
    let of: RoutineResultRecord[] | undefined;
    for (const [index, run] of runs.entries()) {
      // Always reckoned the same way: the time of its own line is only known while it is the newest.
      const endedAt = new Date(Date.parse(run.at) + (run.ms ?? 0)).toISOString();
      if (run.outcome === "running" || !(Date.parse(endedAt) > since)) continue;
      if (run.agent === undefined || ledgers.agentOf(run.agent, place.boxId) !== agent.id) continue;
      results ??= ledgers.results.list();
      of ??= results.filter(entry => entry.slug === place.slug && entry.agentId === agent.id && (entry.source === undefined || entry.source.key === key));
      const at = run.run === undefined ? -1 : of.findIndex(entry => entry.source?.runId === run.run), result = of[at];
      const clean = run.outcome === "done" || run.outcome === "noop";
      const same = result !== undefined && result.text !== "" && of[at + 1]?.sha256 === result.sha256;
      ended.push({
        ...place, id: run.run ?? `${key}@${run.at}`, agentId: agent.id, run, endedAt,
        ...(index > 0 && runs[index - 1]!.retry !== undefined ? { retried: true as const } : {}),
        ...(result?.text ? { said: result.text } : {}),
        ...(result?.deliver !== undefined && (result.delivered || result.queued) ? { told: result.deliver === "main" ? "here" as const : "chat" as const } : {}),
        // Kept from the chat as nothing new, or the same words as the run before it.
        ...(clean && result !== undefined && (result.silent !== undefined || same || (result.deliver !== undefined && result.verdict === "silent")) ? { quiet: true } : {}),
      });
    }
  }
  return ended;
}

/** Lines of the run list that are no run: a window that came round and started nothing. */
const NOT_RUNS = new Set<RoutineRun["outcome"]>(["skipped", "observed", "unchanged", "ended"]);

export interface RecapDeps extends Ledgers {
  agent: (id: string) => { id: string; name: string; boxId: string; transcript: string } | undefined;
  said: (agentId: string) => readonly Said[];
  /** A turn runs in the main conversation, or a message there waits to be read. */
  busy: (agentId: string) => boolean;
  /** Paused by a person or by its spending limit. */
  paused: (agentId: string) => boolean;
  /** The quiet window for messages nobody asked for (quiet-delivery.ts), in ms. */
  windowMs: number;
  /** Routines' names by key, as the timed tasks page has them; may fail or be slow, and then a routine is called by its slug. */
  names: () => Promise<ReadonlyMap<string, string>>;
  keyOf: (place: { slug: string; boxId?: string }) => string;
  ask: (agentId: string, request: BoundedAsk) => Promise<BoundedAnswer>;
  /** Whether a run is still being settled in the conversation where its turn just ended. */
  settling: (conversation: string) => boolean;
  log: (line: string) => void;
  now?: () => number;
}

export interface RecapAsk {
  agentId: string;
  moment: "return" | "run";
  /** With `run`: the routine's conversation whose turn just ended. */
  conversation?: string;
  /** Who is asking, for whom the call is counted. */
  principal?: string;
  /** Whether this caller may have one written. */
  write: boolean;
  /** The language to use where the person has written nothing. */
  language?: string;
}

/** The recap to show, if any, and when to ask again where only the moment is wrong. */
export interface RecapAnswer { recap: PageRecap | null; again?: number }

const NAMES_MS = 3_000, SETTLING_MS = 3_000;

export class RecapDesk {
  /** One call at a time for an agent: whoever asks meanwhile is given what it brings. */
  private readonly writing = new Map<string, Promise<RecapAnswer>>();
  /** When the model last did not answer for an agent. In memory: a restart may try again. */
  private readonly failedAt = new Map<string, number>();

  constructor(private readonly deps: RecapDeps) {}

  async answer(ask: RecapAsk): Promise<RecapAnswer> {
    const under = this.writing.get(ask.agentId);
    // A run that has just ended is not in what was being written before it did, so that is asked about after it.
    if (under !== undefined) return ask.moment === "run" && ask.write ? under.then(() => this.answer(ask), () => this.answer(ask)) : under;
    if (!ask.write) return this.answered(ask); // causes no call, so there is nothing for anybody to wait for
    const mine = this.answered(ask).finally(() => this.writing.delete(ask.agentId));
    this.writing.set(ask.agentId, mine);
    return mine;
  }

  private async answered(ask: RecapAsk): Promise<RecapAnswer> {
    const { deps } = this, now = deps.now?.() ?? Date.now(), agent = deps.agent(ask.agentId), forgets = forgotten.times;
    if (agent === undefined) return { recap: null };
    const said = deps.said(agent.id), last = readRecap(agent.transcript), held = rowsHeld(last, said, now), busy = deps.busy(agent.id);
    const kept = this.kept(ask, agent.transcript, { said, last, held, busy, now });
    if (!ask.write) return kept;
    if (ask.conversation !== undefined && deps.settling(ask.conversation)) return { ...kept, again: SETTLING_MS };

    const floor = now - RUNS_BACK_MS, ended = endedRunsOf(deps, agent, floor), found = recapRuns(ended, last?.told);
    const due = recapDue({ now, moment: ask.moment, said, last, untold: found.untold, busy, windowMs: deps.windowMs, failedAt: this.failedAt.get(agent.id) });
    if (!due.write) return due.again !== undefined ? { ...kept, again: due.again } : kept;
    const paused = deps.paused(agent.id); // nothing of its is spent; what its runs came to is on the record and costs nothing
    if (paused && found.rows.length === 0) return kept;

    const names = found.rows.length > 0 ? await within(deps.names(), NAMES_MS) : undefined;
    for (const row of found.rows) row.name = names?.get(deps.keyOf(row)) ?? row.name;
    const answer = paused ? undefined : await deps.ask(agent.id, {
      system: recapSystem(agent.name), maxTokens: RECAP_MAX_TOKENS, timeoutMs: RECAP_TIMEOUT_MS, kind: "recap", conversation: MAIN_CONVERSATION,
      prompt: recapPrompt({ said, last, runs: found.rows, runSaid: found.said, now: new Date(now), ...(ask.language !== undefined ? { language: ask.language } : {}) }),
      ...(ask.principal !== undefined ? { principal: ask.principal } : {}),
    });
    if (answer !== undefined) this.failedAt.delete(agent.id);
    else if (!paused) {
      this.failedAt.set(agent.id, now);
      deps.log(`recap: ${agent.name}: the model did not answer`);
    }
    // The record needs no model: without an answer the runs are told in rows alone, and the conversation is read next time.
    if (answer === undefined && found.rows.length === 0) return kept;
    // The transcript it read is the one it is kept beside: a context begun meanwhile has another, and this is not its recap. Nor
    // is one kept that was written from words a person has since asked to have forgotten.
    if (deps.agent(agent.id)?.transcript !== agent.transcript || forgotten.times !== forgets) return { recap: null };
    const through = said.at(-1)?.at ?? "", told = Object.entries(last?.told ?? {}).filter(([, at]) => Date.parse(at) > floor);
    const recap: Recap = {
      at: new Date(deps.now?.() ?? Date.now()).toISOString(), text: answer === undefined ? "" : recapText(answer), through, read: answer === undefined ? last?.read ?? "" : through,
      runs: merged(found.rows, held), told: { ...Object.fromEntries(told), ...found.ids },
    };
    this.keep(agent, recap);
    // Somebody may have written while it was: then its rows wait with it until this conversation is quiet again.
    const after = deps.said(agent.id);
    return this.kept(ask, agent.transcript, { said: after, last: recap, held: rowsHeld(recap, after, now), busy: deps.busy(agent.id), now: deps.now?.() ?? Date.now() });
  }

  /** What there is to show without a call: the last recap while it stands, and after that the rows of it nobody has answered. */
  private kept(ask: RecapAsk, transcript: string, is: { said: readonly Said[]; last: Recap | undefined; held: RecapRun[]; busy: boolean; now: number }): RecapAnswer {
    const { said, last, held, busy, now } = is;
    if (last === undefined) return { recap: null };
    let shown = last;
    if (!recapStands(last, said)) {
      if (held.length === 0) return { recap: null };
      const typed = said.findLast(one => one.typed)?.at, wait = typed === undefined ? 0 : Date.parse(typed) + this.deps.windowMs - now;
      if (busy || wait > 0) return { recap: null, again: busy ? Math.max(this.deps.windowMs, 60_000) : wait };
      shown = { ...last, text: "", runs: held, through: said.at(-1)!.at };
    }
    if (shown.text === "" && shown.runs.length === 0) return { recap: null };
    if (ask.write && last.shown === undefined) this.keep({ name: ask.agentId, transcript }, { ...last, shown: new Date(now).toISOString() });
    return { recap: pageRecap(shown) };
  }

  private keep(agent: { name: string; transcript: string }, recap: Recap): void {
    try { writeRecap(agent.transcript, recap); } catch (error) { this.deps.log(`recap: ${agent.name}: could not be kept (${error instanceof Error ? error.message : String(error)})`); }
  }
}

/** The desk of one host: its registry, its scheduler and the words as its page draws them. */
export function recapDeskOf(host: {
  registry: Pick<AgentRegistry, "tryGet" | "boxOf" | "transcriptPathFor" | "agentsIn" | "box">;
  orchestrator: {
    scheduler: Pick<Scheduler, "reportHistory" | "runs" | "status" | "keyOf" | "liveRunIn">; routineResults: Ledgers["results"]; askBounded: RecapDeps["ask"];
    bus: { runningIn(agentId: string, conversation: string): boolean; pauseOf(agentId: string): unknown } & Parameters<typeof unreadIn>[0];
  };
  display: (agentId: string, conversation: string) => readonly DisplayEntry[];
  windowMinutes: number;
  log: (line: string) => void;
}): RecapDesk {
  const { registry, orchestrator } = host, { scheduler, bus, routineResults } = orchestrator;
  return new RecapDesk({
    scheduler, results: routineResults, log: host.log, windowMs: host.windowMinutes * 60_000,
    ask: (id, request) => orchestrator.askBounded(id, request),
    agent: id => { const found = registry.tryGet(id); return found && { id, name: found.profile.name, boxId: registry.boxOf(id).id, transcript: registry.transcriptPathFor(id, MAIN_CONVERSATION) }; },
    said: id => saidIn(host.display(id, MAIN_CONVERSATION)),
    busy: id => bus.runningIn(id, MAIN_CONVERSATION) || unreadIn(bus, id, MAIN_CONVERSATION).length > 0,
    paused: id => bus.pauseOf(id) !== undefined,
    settling: conversation => scheduler.liveRunIn(conversation) !== undefined,
    placeOf: key => { const { slug, boxId } = routineOfKey(key); return { slug, boxId: boxId ?? registry.box.id }; },
    agentOf: (named, boxId) => (registry.tryGet(named) ?? agentTargetByName(registry.agentsIn(boxId), named))?.id,
    keyOf: place => scheduler.keyOf(place),
    names: async () => new Map((await scheduler.status({ includeListeners: true })).map(row => [scheduler.keyOf(row), row.name])),
  });
}

function merged(fresh: readonly RecapRun[], before: readonly RecapRun[]): RecapRun[] {
  const name = (row: RecapRun) => JSON.stringify([row.slug, row.boxId ?? ""]), rows = new Map(before.map(row => [name(row), row]));
  for (const row of fresh) {
    const old = rows.get(name(row));
    rows.set(name(row), old === undefined ? row : { ...row, count: row.count + old.count, wrong: row.wrong + old.wrong });
  }
  return [...rows.values()].sort((a, b) => Date.parse(b.endedAt) - Date.parse(a.endedAt));
}

async function within<T>(work: Promise<T>, ms: number): Promise<T | undefined> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([work.catch(() => undefined), new Promise<undefined>(resolve => { timer = setTimeout(() => resolve(undefined), ms); })]);
  } finally { clearTimeout(timer); }
}

export interface RecapCaller {
  readJson: () => Promise<Record<string, unknown>>;
  /** This person turned recaps off (Settings → Mine). */
  off: boolean;
  has: (agentId: string) => boolean;
  mayRead: (agentId: string) => boolean;
  mayDrive: (agentId: string) => boolean;
  principal: string | undefined;
  language: string;
}

/** `POST /api/recap {agent, moment, conversation?}`; undefined for any other route. */
export async function recapRoute(route: string, desk: RecapDesk, caller: RecapCaller): Promise<{ status: number; body: RecapAnswer | ApiError } | undefined> {
  if (route !== "POST /api/recap") return undefined;
  const body = await caller.readJson(), agentId = String(body.agent ?? "");
  if (!caller.has(agentId)) return { status: 404, body: apiError("agent-unknown", { agent: agentId }) };
  if (!caller.mayRead(agentId)) return { status: 403, body: apiError("box-not-yours") };
  if (caller.off) return { status: 200, body: { recap: null } };
  return { status: 200, body: await desk.answer({
    agentId, moment: body.moment === "run" ? "run" : "return", write: caller.mayDrive(agentId), language: caller.language,
    ...(typeof body.conversation === "string" ? { conversation: body.conversation } : {}), ...(caller.principal !== undefined ? { principal: caller.principal } : {}),
  }) };
}
