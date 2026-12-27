import { auditLines } from "./org-db.ts";
/**
 * What the health page counts, read off the records that already say it (docs/136): turns from `turns.jsonl`, waits for a
 * person from the policy record and the ledgers of questions, secrets and desktops, routine runs from `schedules.jsonl`.
 *
 * Those files never lose a line, only move it to a monthly archive, so nothing of them is copied. Only model and tool
 * calls fall off their record; their sums are call-history.ts.
 *
 * A record that does not say how something ended leaves it unknown. It is never read as a success or as none.
 */

import { existsSync, readFileSync } from "node:fs";
import type { TurnOutcome } from "../agents/turn-outcome.ts";
import { archivePaths } from "./jsonl.ts";
import type { PolicyEvent } from "./policy-events.ts";
import { runsOf, type RoutineRun, type RunRecord } from "./routine-runs.ts";
import { FULL_ACCESS_BY } from "./tool-permissions.ts";
import { outcomeOfEnd } from "./turn-end.ts";

/**
 * `finished`: it ran to its own end, or ended by asking a person. `failed`: something went wrong and no retry saved it.
 * `stopped`: it ended before it was done without failing: cut short by a person or the host, at a limit, or without an answer.
 */
export type TurnEnding = "finished" | "failed" | "stopped" | "running" | "unknown";
export interface TurnFact {
  at: number; agentId: string; end: TurnEnding;
  /** For one that failed or stopped: the class of the failure, or who or what stopped it. */
  why?: string;
  /** From its beginning to its end. Absent when part of it is not on record. */
  ms?: number;
}

export type WaitKind = "approval" | "question" | "secret" | "desktop";
/** `answered` is a person's yes or their words, `refused` their no. `expired`: nobody answered in time. `withdrawn`: taken back with what it was for. */
export type WaitEnd = "answered" | "refused" | "expired" | "withdrawn" | "waiting";
export interface WaitFact { at: number; agentId: string; kind: WaitKind; end: WaitEnd; /** From the ask to its end. */ ms?: number }

export interface RunFact {
  at: number; routine: string; agentId?: string; outcome: RoutineRun["outcome"]; ms?: number;
  /** How many windows one skip stands for, when the record says. */
  windows?: number;
}

export interface Read<T> { facts: T[]; damaged: boolean }

/**
 * The lines of a ledger and of its archives from the month `from` is in, parsed when `wanted`. A month's archive holds
 * what was moved in that month, so nothing that began later than `from` can be in an earlier one.
 */
function linesOf<T>(path: string, from: number, wanted: (line: string) => boolean): { rows: T[]; damaged: boolean } {
  const month = Number.isFinite(from) ? new Date(from).toISOString().slice(0, 7) : "", rows: T[] = [];
  let damaged = false;
  const stored = auditLines(path);
  for (const file of stored ? [path] : [...archivePaths(path).filter(archive => archive.slice(-13, -6) >= month), path]) {
    if (!stored && !existsSync(file)) continue;
    let text: string;
    try { text = stored?.join("\n") ?? readFileSync(file, "utf8"); } catch { damaged = true; continue; }
    for (const line of text.split("\n")) {
      if (line === "") continue;
      if (!line.endsWith("}")) { damaged = true; continue; } // cut short, maybe before the word that says what it is
      if (!wanted(line)) continue;
      try { rows.push(JSON.parse(line) as T); } catch { damaged = true; }
    }
  }
  return { rows, damaged };
}

interface TurnLine { id: string; event: string; at: string; agentId?: string; resumeOf?: string; boot?: string; how?: string; category?: string; outcome?: TurnOutcome }

/** The words a turn's end was written with before it carried its outcome (INV-3423). Any other word says nothing here. */
const OLD_WORDS = new Set(["done", "silent", "waiting_confirmation", "empty_output", "incomplete", "aborted", "failed"]);
const nobody = new AbortController().signal;
/** A turn the host gave up on, most often after a restart (`TurnLedger.abandon`). Its end is when that was decided, not when it stopped working, so it has no time. */
const GIVEN_UP = "given_up";

/** Undefined for a turn that never ran. */
export function endingOf(end: Pick<TurnLine, "how" | "category" | "outcome">): { end: TurnEnding; why?: string } | undefined {
  const outcome = end.outcome ?? (OLD_WORDS.has(end.how ?? "") ? outcomeOfEnd({ how: end.how!, ...(end.category !== undefined ? { category: end.category } : {}) }, nobody) : undefined);
  switch (outcome?.how) {
    case undefined: return { end: "unknown" };
    case "completed": return outcome.as === "empty_output" || outcome.as === "tool_unavailable" ? { end: "stopped", why: outcome.as } : { end: "finished" };
    case "failed": return { end: "failed", why: outcome.class };
    case "interrupted": return { end: "stopped", why: outcome.by === "host" && outcome.reason !== undefined && outcome.reason === end.how ? GIVEN_UP : outcome.by };
    case "preempted": return { end: "stopped", why: outcome.for };
    case "budget": return { end: "stopped", why: outcome.which };
    case "not_started": return undefined;
    default: return { end: "unknown" }; // written by a later version
  }
}

/** Every turn begun since `from`, once. `boot`: this run of the host, whose open turns are running; one left open by another has no known end. */
export function turnFacts(path: string, from: number, boot: string | undefined): Read<TurnFact> {
  const { rows, damaged } = linesOf<TurnLine>(path, from, line => line.includes('"event":"begin"') || line.includes('"event":"end"'));
  type Held = { agentId: string; boot?: string; begins: Set<number>; ends: Map<number, TurnLine> };
  const turns = new Map<string, Held>(), pickedUp = new Map<string, string>();
  for (const row of rows) {
    const at = Date.parse(row.at);
    if (Number.isNaN(at) || typeof row.id !== "string") continue;
    if (row.event === "begin" && row.agentId !== undefined) {
      const held: Held = turns.get(row.id) ?? { agentId: row.agentId, begins: new Set(), ends: new Map() };
      held.begins.add(at); if (row.boot !== undefined) held.boot = row.boot;
      turns.set(row.id, held);
      // Picked up again after a restart under a new id: the new turn is this work going on, and how it ends is how the work ended.
      if (row.resumeOf !== undefined && row.resumeOf !== row.id) pickedUp.set(row.id, row.resumeOf);
    } else if (row.event === "end") turns.get(row.id)?.ends.set(at, row);
  }
  const facts: TurnFact[] = [], handedOn = new Set(pickedUp.values());
  const began = (id: string): number => {
    let first = id;
    for (const seen = new Set([id]); ;) {
      const before = pickedUp.get(first);
      if (before === undefined || !turns.has(before) || seen.has(before)) return Math.min(...turns.get(first)!.begins);
      seen.add(before); first = before;
    }
  };
  for (const [id, turn] of turns) {
    const begins = [...turn.begins].sort((a, b) => a - b), at = began(id);
    if (at < from || handedOn.has(id)) continue;
    // A turn goes on in place after an answer it waited for: it begins and ends again under its id, and its last end counts.
    const ends = [...turn.ends].sort(([a], [b]) => a - b), last = ends.at(-1), open = last === undefined || last[0] < begins.at(-1)!;
    const ending = open ? { end: turn.boot !== undefined && turn.boot === boot ? "running" as const : "unknown" as const } : endingOf(last[1]);
    if (ending === undefined) continue;
    // "continued" closes what a restart cut or a late answer took up again, when it goes on: nobody knows when the work before it stopped.
    const whole = !open && !pickedUp.has(id)
      && !ends.some(([, end]) => end.how === "continued") && ending.why !== GIVEN_UP && ends.length === begins.length && begins.every((begin, i) => begin <= ends[i]![0] && (i === 0 || begin >= ends[i - 1]![0]));
    facts.push({ at, agentId: turn.agentId, ...ending, ...(whole ? { ms: begins.reduce((all, begin, i) => all + ends[i]![0] - begin, 0) } : {}) });
  }
  return { facts, damaged };
}

type Asked = { at: number; agentId: string };
const ended = (kind: WaitKind, asked: Asked, end?: { at: number; end: WaitEnd }): WaitFact =>
  ({ ...asked, kind, end: end?.end ?? "waiting", ...(end ? { ms: Math.max(0, end.at - asked.at) } : {}) });

const APPROVAL_ENDS: Partial<Record<PolicyEvent["kind"], WaitEnd>> = {
  "approval-granted": "answered", "approval-granted-session": "answered", "approval-granted-always": "answered",
  "approval-denied": "refused", "approval-expired": "expired", "approval-withdrawn": "withdrawn",
};

/** Approvals a person was asked for. One the host answered itself, for an agent with full access, asked nobody. */
function approvalFacts(path: string, from: number): Read<WaitFact> {
  const { rows, damaged } = linesOf<PolicyEvent & { id?: string; by?: string }>(path, from, line => line.includes('"kind":"approval-'));
  const asked = new Map<string, Asked>(), ends = new Map<string, { at: number; end: WaitEnd; by?: string }>();
  for (const row of rows) {
    const at = Date.parse(row.at), end = APPROVAL_ENDS[row.kind];
    if (row.id === undefined || Number.isNaN(at)) continue;
    if (row.kind === "approval-requested") asked.set(row.id, { at, agentId: row.agentId });
    else if (end !== undefined && !ends.has(row.id)) ends.set(row.id, { at, end, ...(row.by !== undefined ? { by: row.by } : {}) });
  }
  return { damaged, facts: [...asked].filter(([id, one]) => one.at >= from && ends.get(id)?.by !== FULL_ACCESS_BY).map(([id, one]) => ended("approval", one, ends.get(id))) };
}

/** Questions (question-expiry.ts). One the asker replaced or that ended with its work was taken back. */
function questionFacts(path: string, from: number): Read<WaitFact> {
  const { rows, damaged } = linesOf<{ kind: string; id: string; at: string; agentId?: string; askedAt?: number; verdict?: string }>(path, from, () => true);
  const asked = new Map<string, Asked>(), ends = new Map<string, { at: number; end: WaitEnd }>();
  for (const row of rows) {
    if (row.kind === "asked" && row.agentId !== undefined) asked.set(row.id, { at: row.askedAt ?? Date.parse(row.at), agentId: row.agentId });
    else if (row.kind === "settled" && !ends.has(row.id)) ends.set(row.id, { at: Date.parse(row.at), end: row.verdict === "answered" ? "answered" : row.verdict === "default" || row.verdict === "skipped" ? "expired" : "withdrawn" });
  }
  return { damaged, facts: [...asked].filter(([, one]) => one.at >= from).map(([id, one]) => ended("question", one, ends.get(id))) };
}

/** Secrets asked for and desktops handed over (person-waits.ts). */
function personFacts(kind: WaitKind, path: string, from: number): Read<WaitFact> {
  const { rows, damaged } = linesOf<{ event: string; wait?: { waitId: string; agentId: string; at: string }; waitId?: string; at?: string; ending?: { how: WaitEnd } }>(path, from, () => true);
  const asked = new Map<string, Asked>(), ends = new Map<string, { at: number; end: WaitEnd }>();
  for (const { event, wait, waitId, at, ending } of rows) {
    if (event === "asked" && wait) asked.set(wait.waitId, { at: Date.parse(wait.at), agentId: wait.agentId });
    else if (event === "settled" && waitId !== undefined && ending && at !== undefined) ends.set(waitId, { at: Date.parse(at), end: ending.how });
  }
  return { damaged, facts: [...asked].filter(([, one]) => one.at >= from).map(([id, one]) => ended(kind, one, ends.get(id))) };
}

export interface WaitPaths { policy: string; questions: string; secrets: string; desktops: string }
export function waitFacts(paths: WaitPaths, from: number): Read<WaitFact> {
  const all = [approvalFacts(paths.policy, from), questionFacts(paths.questions, from), personFacts("secret", paths.secrets, from), personFacts("desktop", paths.desktops, from)];
  return { facts: all.flatMap(one => one.facts), damaged: all.some(one => one.damaged) };
}

/** Every run since `from`, and every time a routine was passed over. `keyOf` tells two boxes' routines of one name apart; `running` is the scheduler's own word. */
export function runFacts(path: string, from: number, keyOf: (routine: { slug: string; boxId?: string }) => string, running: (key: string) => boolean): Read<RunFact> {
  const { rows, damaged } = linesOf<RunRecord>(path, from, line => !line.includes('"event":"execution"'));
  const routines = new Map<string, RunRecord[]>();
  for (const row of rows) {
    if (typeof row.slug !== "string" || Number.isNaN(Date.parse(row.at))) continue;
    const key = keyOf({ slug: row.slug, ...(row.box !== undefined ? { boxId: row.box } : {}) }), held = routines.get(key), keyed = { ...row, slug: key };
    if (held) held.push(keyed); else routines.set(key, [keyed]);
  }
  const facts = [...routines].flatMap(([routine, records]) => {
    const missed = new Map(records.filter(row => row.event === "skipped" && row.windows !== undefined).map(row => [row.at, row.windows!]));
    return runsOf(records, routine, { limit: Infinity, running: running(routine) }).map((run): RunFact => ({ at: Date.parse(run.at), routine, outcome: run.outcome,
      ...(run.agent !== undefined ? { agentId: run.agent } : {}), ...(run.ms !== undefined ? { ms: run.ms } : {}),
      ...(run.outcome === "skipped" && missed.has(run.at) ? { windows: missed.get(run.at)! } : {}) }));
  });
  return { facts: facts.filter(run => run.at >= from), damaged };
}
