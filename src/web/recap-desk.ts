/**
 * Gives the page an agent's recap, and has one written when it is due (host/recap.ts, docs/137): `POST /api/recap`.
 *
 * It reads what anybody who may open the agent's main conversation reads: the words as the page draws them, and the runs of
 * routines in the agent's own sandbox. So one recap serves everybody there and shows nobody more than the page would.
 * Reading it needs what reading the conversation needs. Having one written spends money, so it needs what sending the agent
 * a message needs: a viewer is given the one that stands and never causes a call.
 */

import {
  type EndedRun, readRecap, type Recap, RECAP_MAX_TOKENS, RECAP_ROWS, RECAP_TIMEOUT_MS, type RecapRun, recapDue, recapPrompt, recapRuns,
  recapStands, recapSystem, recapText, RUNS_BACK_MS, type Said, writeRecap,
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
export function endedRunsOf(ledgers: Ledgers, agent: { id: string; boxId: string }, since: string): EndedRun[] {
  const after = Date.parse(since), ended: EndedRun[] = [];
  let results: readonly RoutineResultRecord[] | undefined;
  for (const last of ledgers.scheduler.reportHistory()) {
    if (last.event !== "finished" || !(Date.parse(last.at) > after)) continue;
    const place = ledgers.placeOf(last.slug);
    if (place.boxId !== agent.boxId) continue;
    for (const run of ledgers.scheduler.runs(last.slug, 50)) {
      const endedAt = run.run !== undefined && run.run === last.run ? last.at : new Date(Date.parse(run.at) + (run.ms ?? 0)).toISOString();
      if (!(Date.parse(endedAt) > after)) continue;
      if (run.agent === undefined || ledgers.agentOf(run.agent, place.boxId) !== agent.id) continue;
      results ??= ledgers.results.list();
      const of = results.filter(entry => entry.slug === place.slug && entry.agentId === agent.id && (entry.source === undefined || entry.source.key === last.slug));
      const index = run.run === undefined ? -1 : of.findIndex(entry => entry.source?.runId === run.run), result = of[index];
      const clean = run.outcome === "done" || run.outcome === "noop";
      const same = result !== undefined && result.text !== "" && of[index + 1]?.sha256 === result.sha256;
      ended.push({
        ...place, agentId: agent.id, run, endedAt,
        ...(result?.text ? { said: result.text } : {}),
        ...(result?.deliver !== undefined && (result.delivered || result.queued) ? { told: result.deliver === "main" ? "here" as const : "chat" as const } : {}),
        // Kept from the chat as nothing new, or the same words as the run before it.
        ...(clean && result !== undefined && (result.silent !== undefined || same || (result.deliver !== undefined && result.verdict === "silent")) ? { quiet: true } : {}),
      });
    }
  }
  return ended;
}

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

/** The recap that stands, if any, and when to ask again where only the moment is wrong. */
export interface RecapAnswer { recap: Recap | null; again?: number }

const NAMES_MS = 3_000, SETTLING_MS = 3_000;

export class RecapDesk {
  /** One call at a time for an agent: whoever asks meanwhile is given what it brings. */
  private readonly writing = new Map<string, Promise<RecapAnswer>>();
  /** The last time an agent's recap could not be worded, with what was shown instead. In memory: a restart may try again. */
  private readonly unworded = new Map<string, { at: number; recap: Recap }>();

  constructor(private readonly deps: RecapDeps) {}

  async answer(ask: RecapAsk): Promise<RecapAnswer> {
    const under = this.writing.get(ask.agentId);
    if (under !== undefined) return under;
    if (!ask.write) return this.answered(ask); // causes no call, so there is nothing for anybody to wait for
    const mine = this.answered(ask).finally(() => this.writing.delete(ask.agentId));
    this.writing.set(ask.agentId, mine);
    return mine;
  }

  private async answered(ask: RecapAsk): Promise<RecapAnswer> {
    const { deps } = this, now = deps.now?.() ?? Date.now(), agent = deps.agent(ask.agentId);
    if (agent === undefined) return { recap: null };
    const said = deps.said(agent.id), last = readRecap(agent.transcript), stands = last !== undefined && recapStands(last, said) ? last : undefined;
    const missed = this.unworded.get(agent.id), shown = [missed?.recap, stands].find(one => one !== undefined && shows(one) && recapStands(one, said));
    const kept: RecapAnswer = { recap: shown ?? null };
    if (!ask.write) return kept;
    if (ask.conversation !== undefined && deps.settling(ask.conversation)) return { ...kept, again: SETTLING_MS };

    const floor = new Date(now - RUNS_BACK_MS).toISOString();
    const since = last !== undefined && Date.parse(last.runsThrough) > Date.parse(floor) ? last.runsThrough : floor;
    const ended = endedRunsOf(deps, agent, since), found = recapRuns(ended, since);
    const due = recapDue({ now, moment: ask.moment, said, last, untold: found.untold, busy: deps.busy(agent.id), windowMs: deps.windowMs, failedAt: missed?.at });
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
    // A recap nobody has answered yet still stands, so its runs stay beside the new ones.
    const rows = merged(found.rows, stands?.runs ?? []);
    const recap: Recap = {
      at: new Date(deps.now?.() ?? Date.now()).toISOString(), text: answer === undefined ? "" : recapText(answer), through: said.at(-1)?.at ?? "",
      runsThrough: ended.reduce((newest, one) => (Date.parse(one.endedAt) > Date.parse(newest) ? one.endedAt : newest), since),
      runs: rows.slice(0, RECAP_ROWS), ...(rows.length > RECAP_ROWS ? { more: rows.length - RECAP_ROWS } : {}),
    };
    if (answer === undefined) {
      // The record needs no model: the runs are shown without words, and nothing is written down, so the words are asked for later.
      this.unworded.set(agent.id, { at: now, recap });
      if (!paused) deps.log(`recap: ${agent.name}: the model did not answer`);
      return { recap: shows(recap) ? recap : null };
    }
    this.unworded.delete(agent.id);
    // The transcript it read is the one it is kept beside: a context begun meanwhile has another, and this is not its recap.
    if (deps.agent(agent.id)?.transcript !== agent.transcript) return { recap: null };
    try { writeRecap(agent.transcript, recap); } catch (error) { deps.log(`recap: ${agent.name}: could not be kept (${error instanceof Error ? error.message : String(error)})`); }
    return { recap: shows(recap) && recapStands(recap, deps.said(agent.id)) ? recap : null };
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

const shows = (recap: Recap): boolean => recap.text !== "" || recap.runs.length > 0;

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
