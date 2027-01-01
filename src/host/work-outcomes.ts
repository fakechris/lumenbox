/**
 * What came of each piece of work a person asked for, read from what is already on record (INV-3970).
 *
 * The numbers there were (autonomy-metrics.ts) are over a window of time: turns, hours, tokens. None of them is about one
 * piece of work, none is grouped by the version that did it, and none tells "it ended" from "it was checked", "it reached
 * the person" or "the person took it". Those are four separate facts and each is read here from its own record:
 *
 *   execution     the work's root and its turns: ended, failed, interrupted, running
 *   verification  the receipts of checks that were made: the comparison of a delivered file, a goal's verdict, a
 *                 reviewer's verdict on the evidence as it stands. No receipt is "unverified", never "passed".
 *   delivery      the result's own record: a submission, a file handed over, the request recorded as answered; a channel
 *                 that failed is "not delivered". Nothing either way is "unknown".
 *   acceptance    what the person did, and only that: accepted, sent back, stopped. A person who did nothing accepted
 *                 nothing: work the host closed for them, or that lapsed, is "unknown".
 *
 * Nothing is written and nothing is decided: no state, no rule, no model. A row holds ids, times and counts; no title, no
 * message, no file content. Two versions side by side are an observation, never a cause: the people, the days and the
 * tasks differ too, and the page says so.
 *
 * A later Box connection cannot supply the image of a turn with no observation.
 */

import type { DeliveryEvidence, FileTurn, receiptReader } from "./outcome-files.ts";
import { imageStamp } from "../box/image-stamp.ts";
import { wilsonInterval, type Interval } from "../evals/stats.ts";
import { comparisonState } from "./delivery-evidence.ts";
import { deliveredWith } from "./delivery-report.ts";
import type { PolicyEvent } from "./policy-events.ts";
import { evidenceDigest, type VerificationRecord } from "./review-dispatch.ts";
import { priceOf, type Rates } from "./spend.ts";
import { isBookkeeper } from "./task-actors.ts";
import { answerIn, answersWait, blockedFor, lineId, waitOf, waitsOn } from "./task-meaning.ts";
import { HISTORY_LIMIT } from "./task-transition.ts";
import type { Task, TaskChange } from "./tasks.ts";
import type { UsageSum } from "./usage-history.ts";
import type { UsageRecord } from "./usage.ts";
import { workSource } from "./work-reading.ts";

export type Execution = "ended" | "failed" | "interrupted" | "running";
export type Verification = "passed" | "failed" | "unverified";
export type Delivery = "delivered" | "not_delivered" | "unknown";
export type Acceptance = "accepted" | "changes_requested" | "stopped" | "unknown";

/** One of the four, with the record it was read from: a reader can go and look. */
export interface Read<T extends string> { is: T; from: string }

export interface WorkOutcome {
  /** The work's own id and its task's. Never its title. */
  id: string; taskId: string;
  startedAt: string;
  /** What kind of work it was, from what the request itself set: a goal, a file to hand over, advice only, or none of these. */
  kind: "goal" | "file" | "advice" | "request";
  execution: Read<Execution>;
  verification: Read<Verification>;
  delivery: Read<Delivery>;
  acceptance: Read<Acceptance>;
  deliveryEvidence?: DeliveryEvidence;
  /** Times the work stopped to ask the person (its holder parked it with a question), and approvals it asked for. */
  asks?: number; approvals: number;
  /** How long it stood waiting for those answers. Absent when one of them has no end on record. */
  waitedMs?: number;
  /** Requests the person made on this same work after the first: a count, never read as a correction. */
  laterRequests: number;
  /** Turns of it cut short or lost with the process, and turns that picked it up again. */
  interruptions: number; recoveries: number;
  /** Tokens of the whole work, every execution under it. Absent when the usage record does not hold it, or not all of it. */
  tokens?: number;
  /** Absent when tokens are, or when a model in it has no rate. */
  money?: number;
  /** The app version its first turn began under; every version a turn of it ran under. Absent when its first turn has no build. */
  version?: string; versions: string[];
  /** First turn, including none or unknown. Distinct observed builds in encounter order. */
  boxImage: string; boxImages: string[];
  model?: string; models: string[];
  /** The experiments the person had on when it began (INV-3908), by name: never the pin. Empty when none is recorded. */
  labs: string[];
}

export interface OutcomeInput {
  readReceipts?: ReturnType<typeof receiptReader>;
  forkChecks?: readonly import("./fork-check.ts").ForkCheck[];
  tasks: readonly Task[];
  /** Lines of turns.jsonl, archives first. */
  turns: Iterable<string>;
  /** The usage ledger and what compaction added up of it, no row twice. */
  usage: readonly (UsageRecord | UsageSum)[];
  /** The usage record still holds its first row: nothing older was let go, so every piece of work's cost is all there. */
  usageFromStart?: boolean;
  /** When a prefix is missing, only work after the uncertain boundary is covered. */
  usageAfterMs?: number;
  verdicts: readonly VerificationRecord[];
  policy: readonly PolicyEvent[];
  rates?: Rates;
  /** Only work begun in [from, to). */
  fromMs?: number; toMs?: number;
}

/** Why a task with a root is not a row, counted: nothing is left out without a number. */
export interface Skipped { notAPersons: number; unknownSource: number; proposals: number; unverifiedHistory: number; outsideWindow: number }

interface TurnBegin extends FileTurn { event: "begin"; at: string; workId?: string; attempt?: number; boxImage?: string; model?: string; build?: { version?: string } }
interface TurnEnd { id: string; event: "end"; at: string; how?: string; outcome?: { how?: string } }

const parse = <T>(line: string): T | undefined => { try { return JSON.parse(line) as T; } catch { return undefined; } };
const time = (at: string | undefined): number | undefined => { const ms = at === undefined ? NaN : Date.parse(at); return Number.isNaN(ms) ? undefined : ms; };

function appendTo<T>(groups: Map<string, T[]>, key: string, value: T): void {
  const bucket = groups.get(key);
  if (bucket) bucket.push(value);
  else groups.set(key, [value]);
}

/** The turns of each piece of work, oldest first, each with how it ended when that is on record. */
function turnsByWork(lines: Iterable<string>): Map<string, { begin: TurnBegin; end?: TurnEnd }[]> {
  const byId = new Map<string, { begin: TurnBegin; end?: TurnEnd }>(), byWork = new Map<string, { begin: TurnBegin; end?: TurnEnd }[]>();
  for (const line of lines) {
    if (line.trim() === "") continue;
    const row = parse<TurnBegin | TurnEnd>(line);
    if (!row || typeof row.id !== "string") continue;
    if (row.event === "begin" && typeof row.workId === "string") {
      const turn = { begin: row };
      byId.set(row.id, turn);
      appendTo(byWork, row.workId, turn);
    } else if (row.event === "end") { const turn = byId.get(row.id); if (turn) turn.end = row; }
  }
  return byWork;
}

function executionOf(task: Task, turns: readonly { begin: TurnBegin; end?: TurnEnd }[]): Read<Execution> {
  const root = task.workRoot!, state = root.state;
  if (root.cancellation !== undefined || state.status === "cancelled") return { is: "interrupted", from: "the work was cancelled" };
  if (task.status === "dropped") return { is: "interrupted", from: "the task was dropped" };
  if (state.status === "answered") return { is: "ended", from: "the request is recorded as answered" };
  if (task.status === "done" || task.status === "review") return { is: "ended", from: `the task is ${task.status}` };
  if (state.status === "waiting" && (state.wait === "failed" || state.wait === "model_auth_rejected")) return { is: "failed", from: `the request waits on ${state.wait}` };
  const last = turns.at(-1), how = last?.end?.outcome?.how ?? last?.end?.how;
  if (how === "failed") return { is: "failed", from: "its newest turn failed" };
  if (how === "interrupted") return { is: "interrupted", from: "its newest turn was cut short and none followed" };
  return { is: "running", from: `the request is ${state.status}` };
}

function verificationOf(task: Task, verdicts: readonly VerificationRecord[], checks: OutcomeInput["forkChecks"]): Read<Verification> {
  const passed: string[] = [], failed: string[] = [];
  const files = comparisonState(task);
  if (files === "equal") passed.push("the delivered file compared equal"); else if (files === "different" || files === "failed") failed.push(`the delivered file's comparison is ${files}`);
  const goal = task.pursuit?.lastVerdict;
  if (goal !== undefined) (goal.passed ? passed : failed).push(`the goal's verifier ${goal.passed ? "passed it" : "did not pass it"}`);
  // A verdict is on the evidence as it stood: one given on an earlier version of the result says nothing of this one.
  const digest = evidenceDigest(task), mine = verdicts.filter(row => row.taskId === task.id && row.digest === digest);
  const state = task.workRoot!.state;
  for (const { root, passed: ok } of checks ?? []) {
    if (root && root.workId === state.id && root.digest === digest && root.generation === state.generation && root.epoch === state.epoch &&
        !task.workRoot!.cancellation && state.status !== "cancelled") (ok ? passed : failed).push("independent fork check " + (ok ? "passed" : "failed"));
  }
  if (mine.some(row => row.verdict === "fail")) failed.push("a reviewer failed it");
  else if (mine.some(row => row.verdict === "pass")) passed.push("a reviewer passed it");
  if (failed.length > 0) return { is: "failed", from: failed.join("; ") };
  return passed.length > 0 ? { is: "passed", from: passed.join("; ") } : { is: "unverified", from: "no check receipt on record" };
}

function deliveryOf(task: Task): Read<Delivery> {
  if (blockedFor(task) === "channel-failure") return { is: "not_delivered", from: "the channel failed and the task is blocked on it" };
  if (deliveredWith(task) !== undefined || task.delivery?.submitted) return { is: "delivered", from: "its holder submitted a result" };
  if ((task.deliverables ?? []).length > 0) return { is: "delivered", from: "a file was handed over" };
  if (task.workRoot!.state.status === "answered") return { is: "delivered", from: "the request is recorded as answered" };
  return { is: "unknown", from: "no delivery on record" };
}

/**
 * The newest thing the person did about the result. Read the way a card's line is (task-meaning.ts `answerIn`): a line of
 * the assignee, of another agent or of the host's own bookkeeping is nobody's word, and a close the host made is not one.
 */
function acceptanceOf(task: Task, isAgent: (id: string) => boolean): Read<Acceptance> {
  let found: { is: Acceptance; at: number; from: string } | undefined, status: TaskChange["status"];
  const take = (is: Acceptance, at: string, from: string) => { const ms = time(at) ?? 0; if (found === undefined || ms >= found.at) found = { is, at: ms, from }; };
  // The board keeps the answer even after the corresponding line rolls off.
  const answer = waitOf(task, isAgent)?.answer;
  if (answer?.what === "accepted") take("accepted", answer.at, "the person marked it done");
  if (answer?.what === "returned") take("changes_requested", answer.at, "the person sent the result back");
  if (answer?.what === "dropped") take("stopped", answer.at, "the person dropped it");
  for (const change of task.history) {
    // The decision may immediately precede the retained window, leaving a reopen as its first move.
    if (status === undefined && answer?.what === "accepted" && (time(answer.at) ?? Infinity) < (time(change.at) ?? -Infinity)) status = "done";
    const what = change.closed === undefined ? answerIn(change, status, task, isAgent) : undefined;
    if (what === "accepted") take("accepted", change.at, "the person marked it done");
    else if (what === "dropped") take("stopped", change.at, "the person dropped it");
    else if (what === "returned") take("changes_requested", change.at, "the person sent the result back");
    // Taken up again by the person after it was done: the same thing said later.
    else if (what === undefined && status === "done" && (change.status === "doing" || change.status === "open") &&
      answerIn({ ...change, status: "done" }, status, task, isAgent) === "accepted") take("changes_requested", change.at, "the person reopened it after it was done");
    if (change.status !== undefined) status = change.status;
  }
  const stop = task.workRoot!.cancellation;
  if (stop !== undefined && !isBookkeeper(stop.by) && !isAgent(stop.by)) take("stopped", stop.at, "the person stopped the work");
  return found === undefined ? { is: "unknown", from: "no action of the person on record" } : { is: found.is, from: found.from };
}

type Wait = { start: number | undefined; end: number | undefined };

/** Distinct requests can occupy the same minutes of the person's time. */
function elapsed(waits: Wait[]): number | undefined {
  let total = 0, through = -Infinity;
  for (const { start, end } of waits.sort((a, b) => (a.start ?? 0) - (b.start ?? 0))) {
    if (start === undefined || end === undefined || end < start) return;
    total += Math.max(0, end - Math.max(start, through));
    through = Math.max(through, end);
  }
  return total;
}

function asksOf(task: Task, isAgent: (id: string) => boolean): Wait[] | undefined {
  // The latest wait alone cannot establish how many earlier questions were lost.
  if (task.history.length >= HISTORY_LIMIT) return;
  const latest = waitOf(task, isAgent);
  let outstanding = latest?.for === "blocked" ? latest : undefined;
  const waits: Wait[] = [];
  let open: Wait | undefined;
  let on: string | undefined;
  for (const change of task.history) {
    // A later clarification can replace the retained answer. The first applicable reply ended the wait.
    if (open && (change.status !== undefined || (answerIn(change, "blocked", task, isAgent) === "answered" &&
      (on === undefined || answersWait({ on }, change.by))))) {
      const at = time(change.at);
      open.end = at === undefined ? undefined : Math.min(at, open.end ?? Infinity);
      open = undefined;
    }
    if (change.status === "blocked" && change.by === task.assigneeId) {
      const kept = outstanding && lineId(change) === outstanding.id ? outstanding : undefined;
      if (kept) outstanding = undefined;
      on = kept ? kept.on : waitsOn(task, isAgent);
      open = { start: time(change.at), end: time(kept?.left) };
      waits.push(open);
    }
  }
  return outstanding ? undefined : waits;
}

const APPROVAL_ENDS = new Set(["approval-granted", "approval-granted-session", "approval-granted-always", "approval-denied", "approval-expired", "approval-withdrawn"]);

/** The approvals each piece of work asked for, by the work the request names, and how long each took to be settled. */
function approvalsByWork(policy: readonly PolicyEvent[]): Map<string, Wait[]> {
  const ends = new Map<string, number>();
  for (const event of policy) if (APPROVAL_ENDS.has(event.kind) && "id" in event && !ends.has(event.id)) { const at = time(event.at); if (at !== undefined) ends.set(event.id, at); }
  const found = new Map<string, Wait[]>();
  for (const event of policy) {
    if (event.kind !== "approval-requested") continue;
    const work = event.returnTo?.work.id;
    if (work === undefined) continue;
    const mine = found.get(work) ?? [];
    mine.push({ start: time(event.at), end: ends.get(event.id) });
    found.set(work, mine);
  }
  return found;
}

const tokensOf = (row: UsageRecord | UsageSum) => row.inputTokens + row.outputTokens + row.cacheReadTokens + row.cacheWriteTokens;

export function workOutcomes(input: OutcomeInput): { rows: WorkOutcome[]; skipped: Skipped; unattributedApprovals: number } {
  const turns = turnsByWork(input.turns), approvals = approvalsByWork(input.policy);
  const ambiguous = new Set<string>(), seen = new Set<string>();
  if (input.readReceipts) for (const group of turns.values()) for (const { begin } of group) {
    if (seen.has(begin.id)) ambiguous.add(begin.id);
    seen.add(begin.id);
  }
  // An agent is whoever holds work or made a model call: a name the records already carry, so no roster is opened.
  const agents = new Set<string>([...input.tasks.flatMap(task => task.assigneeId ?? []), ...input.usage.map(row => row.agentId)]);
  const isAgent = (id: string) => agents.has(id);
  const usage = new Map<string, (UsageRecord | UsageSum)[]>();
  for (const row of input.usage) {
    const root = row.source?.root;
    if (root !== undefined) appendTo(usage, root, row);
  }
  const skipped: Skipped = { notAPersons: 0, unknownSource: 0, proposals: 0, unverifiedHistory: 0, outsideWindow: 0 }, rows: WorkOutcome[] = [];
  for (const task of input.tasks) {
    const state = task.workRoot?.state;
    if (typeof state !== "object" || state === null) continue;
    if (task.proposedBy !== undefined) { skipped.proposals += 1; continue; }
    const source = workSource(task);
    if (source === "unknown") { skipped.unknownSource += 1; continue; }
    if (source !== "user" || task.temporary || task.requester === "host") { skipped.notAPersons += 1; continue; }
    if (state.unresolved) { skipped.unverifiedHistory += 1; continue; }
    const mine = turns.get(state.id) ?? [], started = time(mine[0]?.begin.at) ?? time(task.createdAt) ?? 0;
    if ((input.fromMs !== undefined && started < input.fromMs) || (input.toMs !== undefined && started >= input.toMs)) { skipped.outsideWindow += 1; continue; }
    const asked = asksOf(task, isAgent), approved = approvals.get(state.id) ?? [];
    const waitedMs = asked && elapsed([...asked, ...approved]);
    const spent = usage.get(state.id) ?? [];
    const whole = spent.length > 0 &&
      spent.every(row => row.metering !== "missing" && row.metering !== "invalid" && row.anomaly !== "unmetered_delegate") &&
      (input.usageFromStart === true || (input.usageAfterMs !== undefined && started > input.usageAfterMs));
    const prices = whole && input.rates !== undefined ? spent.map(row => priceOf(row, input.rates!)) : [];
    const first = mine[0]?.begin.boxImage;
    const boxImage = first === "none" ? first : imageStamp(first) ?? "unknown";
    const boxImages = [...new Set(mine.flatMap(turn => imageStamp(turn.begin.boxImage) ?? []))];
    const version = mine[0]?.begin.build?.version;
    const versions = [...new Set(mine.flatMap(turn => turn.begin.build?.version ?? []))];
    const models = [...new Set([...mine.flatMap(turn => turn.begin.model ?? []), ...spent.map(row => row.model)])];
    const ends = mine.map(turn => turn.end?.outcome?.how ?? turn.end?.how);
    rows.push({
      id: state.id, taskId: task.id, startedAt: new Date(started).toISOString(),
      kind: task.pursuit !== undefined && task.workRoot?.automatic !== true ? "goal" : task.brief?.fileDelivery || (task.deliverables ?? []).length > 0 ? "file" : task.brief?.adviceOnly ? "advice" : "request",
      execution: executionOf(task, mine), verification: verificationOf(task, input.verdicts, input.forkChecks), delivery: deliveryOf(task), acceptance: acceptanceOf(task, isAgent),
      ...(input.readReceipts ? { deliveryEvidence: input.readReceipts(task, mine.flatMap(({ begin }) => ambiguous.has(begin.id) ? [] : [begin])) } : {}),
      ...(asked ? { asks: asked.length } : {}), approvals: approved.length, ...(waitedMs !== undefined ? { waitedMs } : {}),
      laterRequests: Math.max(0, (task.workRoot?.requests?.length ?? 1) - 1),
      // A turn with no end on record that another followed was lost with the process; the newest may simply be running.
      interruptions: ends.filter((how, index) => how === "interrupted" || (how === undefined && index < ends.length - 1)).length,
      recoveries: mine.filter(turn => (turn.begin.attempt ?? 1) > 1).length,
      ...(whole ? { tokens: spent.reduce((sum, row) => sum + tokensOf(row), 0) } : {}),
      ...(prices.length > 0 && prices.every(price => price !== undefined) ? { money: prices.reduce<number>((sum, price) => sum + price!, 0) } : {}),
      ...(version !== undefined ? { version } : {}), versions, boxImage, boxImages,
      ...(models[0] !== undefined ? { model: models[0] } : {}), models,
      labs: [...Object.entries(state.labs ?? {}).flatMap(([name, pin]) => (pin ? [name] : [])), ...(state.historyLab ? ["history"] : [])].sort(),
    });
  }
  const works = new Set(rows.map(row => row.id));
  const unattributedApprovals = input.policy.filter(event => event.kind === "approval-requested" && (event.returnTo === undefined || !works.has(event.returnTo.work.id))).length;
  return { rows: rows.sort((a, b) => a.startedAt.localeCompare(b.startedAt)), skipped, unattributedApprovals };
}

/** Below this many pieces of work a group's rates are printed and not read: "too few to say". */
export const ENOUGH = 20;

export interface Rate { count: number; of: number; interval?: Interval }
export interface Group {
  name: string; works: number;
  ended: Rate; passed: Rate; delivered: Rate; accepted: Rate; changes: Rate; stopped: Rate;
  /** Of the work whose cost is on record: the middle one's tokens. */
  medianTokens?: number; costKnown: number;
  enough: boolean;
}

const rate = (count: number, of: number): Rate => { const interval = wilsonInterval(count, of); return { count, of, ...(interval ? { interval } : {}) }; };
const median = (values: number[]): number | undefined => (values.length === 0 ? undefined : [...values].sort((a, b) => a - b)[Math.floor((values.length - 1) / 2)]);

function groupOf(name: string, rows: readonly WorkOutcome[]): Group {
  const n = rows.length, count = (test: (row: WorkOutcome) => boolean) => rate(rows.filter(test).length, n);
  const tokens = rows.flatMap(row => row.tokens ?? []), middle = median(tokens);
  return {
    name, works: n, enough: n >= ENOUGH, costKnown: tokens.length, ...(middle !== undefined ? { medianTokens: middle } : {}),
    ended: count(row => row.execution.is === "ended"), passed: count(row => row.verification.is === "passed"), delivered: count(row => row.delivery.is === "delivered"),
    accepted: count(row => row.acceptance.is === "accepted"), changes: count(row => row.acceptance.is === "changes_requested"), stopped: count(row => row.acceptance.is === "stopped"),
  };
}

function grouped(rows: readonly WorkOutcome[], key: (row: WorkOutcome) => string): Group[] {
  const by = new Map<string, WorkOutcome[]>();
  for (const row of rows) appendTo(by, key(row), row);
  return [...by].sort(([a], [b]) => a.localeCompare(b, "en", { numeric: true })).map(([name, mine]) => groupOf(name, mine));
}

/** Two groups on one rate. `too_few`: one of them is too small to read. `apart`: their intervals do not meet. An observation either way. */
export interface Compared { rate: "ended" | "passed" | "delivered" | "accepted"; a: Rate; b: Rate; reading: "too_few" | "apart" | "not_told_apart" }

export function compareGroups(a: Group, b: Group): Compared[] {
  return (["ended", "passed", "delivered", "accepted"] as const).map(name => {
    const x = a[name], y = b[name];
    const reading = !a.enough || !b.enough || !x.interval || !y.interval ? "too_few" : x.interval.high < y.interval.low || y.interval.high < x.interval.low ? "apart" : "not_told_apart";
    return { rate: name, a: x, b: y, reading };
  });
}

export interface OutcomeReport {
  works: number;
  all: Group;
  byVersion: Group[]; byKind: Group[];
  /** For each experiment: the work begun with it on, and the work with no record of it. */
  byLab: { lab: string; on: Group; off: Group }[];
  /** How much of the work each of the four can be said of at all, and the cost and the version beside them. */
  coverage: { ended: Rate; delivery: Rate; verified: Rate; acceptance: Rate; cost: Rate; version: Rate };
  /** Each version against the one before it. */
  versions: { from: string; to: string; rates: Compared[] }[];
  skipped: Skipped; unattributedApprovals: number;
}

export function outcomeReport(found: ReturnType<typeof workOutcomes>): OutcomeReport {
  const { rows } = found, n = rows.length, share = (test: (row: WorkOutcome) => boolean) => rate(rows.filter(test).length, n);
  const byVersion = grouped(rows, row => row.version ?? "(unknown start version)"), told = byVersion.filter(group => !group.name.startsWith("("));
  return {
    works: n, all: groupOf("all", rows), byVersion, byKind: grouped(rows, row => row.kind),
    byLab: [...new Set(rows.flatMap(row => row.labs))].sort().map(lab => ({ lab, on: groupOf("on", rows.filter(row => row.labs.includes(lab))), off: groupOf("not recorded", rows.filter(row => !row.labs.includes(lab))) })),
    coverage: {
      ended: share(row => row.execution.is !== "running"), delivery: share(row => row.delivery.is !== "unknown"), verified: share(row => row.verification.is !== "unverified"),
      acceptance: share(row => row.acceptance.is !== "unknown"), cost: share(row => row.tokens !== undefined), version: share(row => row.version !== undefined),
    },
    versions: told.slice(1).map((group, index) => ({ from: told[index]!.name, to: group.name, rates: compareGroups(told[index]!, group) })),
    skipped: found.skipped, unattributedApprovals: found.unattributedApprovals,
  };
}

const percent = (value: number) => `${Math.round(value * 100)}%`;
const shown = (one: Rate) => (one.interval ? `${one.count}/${one.of} ${percent(one.interval.estimate)} [${percent(one.interval.low)}–${percent(one.interval.high)}]` : "0/0");
const READING = { too_few: "too few to say", apart: "apart (an observation, not a cause)", not_told_apart: "not told apart" } as const;

function table(title: string, groups: readonly Group[]): string[] {
  if (groups.length === 0) return [];
  return ["", title, ...groups.flatMap(group => [
    `  ${group.name} — ${group.works} piece(s) of work${group.enough ? "" : `: too few to say (fewer than ${ENOUGH})`}`,
    `    ended ${shown(group.ended)} · check passed ${shown(group.passed)} · delivered ${shown(group.delivered)}`,
    `    accepted ${shown(group.accepted)} · sent back ${shown(group.changes)} · stopped ${shown(group.stopped)}`
      + (group.medianTokens !== undefined ? ` · median tokens ${group.medianTokens} (of ${group.costKnown} with a cost on record)` : " · no cost on record"),
  ])];
}

/** The page a person reads. Rates are of all the work in the group: what no record speaks of counts against the rate, and the coverage lines say how much that is. */
export function renderOutcomes(report: OutcomeReport): string[] {
  const { coverage, skipped } = report;
  if (report.works === 0) return ["No piece of work a person asked for is on record in this range."];
  return [
    `${report.works} piece(s) of work a person asked for.`,
    "Each rate is count/all, with its 95% interval. A group smaller than " + `${ENOUGH} is printed and says nothing.`,
    ...table("All", [report.all]),
    "",
    "What the records can say at all",
    `  whether it ended ${shown(coverage.ended)} · whether it was delivered ${shown(coverage.delivery)} · an independent check ${shown(coverage.verified)}`,
    `  what the person did about it ${shown(coverage.acceptance)} · its cost ${shown(coverage.cost)} · its version ${shown(coverage.version)}`,
    ...table("By version (the app version the work began under)", report.byVersion),
    ...(report.versions.length > 0 ? ["", "Each version against the one before it"] : []),
    // A pair with a side too small to read is one line: four rates that all say nothing are not four findings.
    ...report.versions.flatMap(pair => (pair.rates.every(one => one.reading === "too_few") ? [`  ${pair.from} → ${pair.to}: ${READING.too_few}`]
      : [`  ${pair.from} → ${pair.to}`, ...pair.rates.map(one => `    ${one.rate}: ${shown(one.a)} → ${shown(one.b)} — ${READING[one.reading]}`)])),
    ...table("By kind of work", report.byKind),
    ...report.byLab.flatMap(one => table(`Experiment "${one.lab}"`, [one.on, one.off])),
    "",
    "Not in these numbers",
    `  ${skipped.notAPersons} not asked for by a person · ${skipped.unknownSource} with no record of who asked · ${skipped.proposals} proposal(s)`,
    `  ${skipped.unverifiedHistory} restored from history and unverified · ${skipped.outsideWindow} outside the range`,
    `  ${report.unattributedApprovals} approval request(s) that name no piece of work counted here`,
    "  Box builds come from the connected image’s last health report. Fork checks cover only retained reports linked to the current result.",
    "  A person who did nothing accepted nothing. Versions side by side are an observation: the people, the days and the tasks differ too.",
  ];
}
