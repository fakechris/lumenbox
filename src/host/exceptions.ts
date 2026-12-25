/**
 * What is broken right now, how many times, and whose task it is (INV-1741).
 *
 * Failures were scattered: an error event in the Activity feed, a line in the audit, a job end
 * the next turn read, a receipt the outbox gave up on, a routine's run history. None of them
 * answered the question a person arrives with — what broke, how often, for which task — and none
 * had a Retry: a person had to find the conversation and type `/retry`.
 *
 * This is the one list. Five sources write into it — a turn that threw (provider, tool, spend
 * line, a 429 the retries could not outlast), a job the turn let go of that ended badly, a host
 * message the outbox could not get into a chat, a routine run that failed, the box not answering —
 * and each also says when the same thing succeeded, which resolves the entry. The same failure
 * for the same task (or conversation) with the same kind of reason is one entry with a count, so
 * a command failing ten times is one line that says 10, not ten lines.
 *
 * A routine whose windows are skipped is on it too (INV-2646): nothing failed, but nothing ran, and
 * forty skipped windows are one entry that says 40, since when, why and what ends it. It is the
 * scheduler's stall (routine-stall.ts) kept here as it stands; a run starting closes it.
 *
 * A person acts on an entry three ways: Retry (each kind through its own path, `retryException`),
 * Hand to me (it becomes a decision on the attention strip, attention.ts), or Dismiss. Only a
 * delivery and a routine are ever retried without a person — the outbox's own backoff and the
 * scheduler's (outbox.ts, schedule.ts) — because a turn or a command failing is the agent's to
 * judge, and a second unasked-for turn on top of one that just went wrong is not help.
 *
 * Append-only and replayed, like the other ledgers; resolved entries stay readable for seven days,
 * which is what the history half of the view shows, and then fall off.
 */

import { dutySnapshot } from "./duty-display.ts";
import type { TurnOutcome } from "../agents/turn-outcome.ts";
import { createHash, randomUUID } from "node:crypto";
import { handler, shiftNotice, type DutyEvent, helpText, isHelpCode, type RoutineHelp, type HelpKind } from "./routine-help.ts";
import { canRetryException, type Preserved, type RoutineWork } from "./routine-retry-policy.ts";
import { isRoutineSuccess } from "./run-result.ts";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { classifyFailure } from "./failure-taxonomy.ts";
import { appendLine, type LedgerKind } from "./jsonl.ts";
import { endWords, type NamedEnd } from "./routine-end.ts";
import { type NamedStall, stallClosed, stallMissed, type StallFacts, stallWords } from "./routine-stall.ts";

/** A window on what failed lately: resolved entries older than a week are meant to go. */
export const LEDGER_KIND: LedgerKind = "feed";

export const EXCEPTION_KINDS = ["turn", "job", "delivery", "routine", "box"] as const;
export type ExceptionKind = (typeof EXCEPTION_KINDS)[number];

/** How long a resolved entry stays on the view's history. */
export const KEEP_RESOLVED_MS = 7 * 24 * 60 * 60_000;
/** Rewrite the file once it holds this many lines. */
const COMPACT_AT = 2_000;

/** Presentation only. Never an answer, notification receipt or incident resolution. */
type DutyDisplay = { by: string; at: string; hidden: boolean; version: string };

export interface ExceptionEntry {
  display?: DutyDisplay;
  /** This episode of the failure: a new id when the same thing breaks again after it was resolved. */
  id: string;
  kind: ExceptionKind;
  /** Unresolved jobs in this display group. An empty id requires manual review. */
  jobIds?: string[];
  agent?: string;
  conversation?: string;
  task?: string;
  /** What failed: the conversation of a turn, a job's command, a delivery's chat, a routine's slug, the box. */
  subject: string;
  /** The latest reason, cut short. */
  reason: string;
  /** How many times it failed in this episode. */
  attempt: number;
  firstAt: string;
  at: string;
  resolvedAt?: string;
  resolution?: "succeeded" | "dismissed";
  resolvedBy?: string;
  /** Handed to a person (Hand to me): a decision on the attention strip until resolved. A routine's failure window: when it was said (INV-2816). */
  notifiedAt?: string;
  /** Each place a routine's failure window was taken, as it was then, so its recovery goes to exactly those, after a restart too. */
  notifiedTo?: NoticeTaken[];
  handedAt?: string;
  handedBy?: string;
  retriedAt?: string;
  retriedBy?: string;
  /** A routine's skipped windows as the scheduler counted them (INV-2646), whole, so a page can word it: `attempt` is then how many windows, not how many failures. */
  skip?: StallFacts;
  /** An urgent event, or the stall of a routine that says its events are urgent (event-intake.ts, INV-2643): first under "Needs you". */
  urgent?: true;
  /** A notice for a person that no chat door could carry (INV-2680): listed under "Needs you" until somebody dismisses it. */
  notice?: true;
  help?: RoutineHelp;
  /** How a routine run that failed ended, as its outcome said (INV-3000): what the help event for the episode is called. */
  outcome?: RunOutcome;
  work?: RoutineWork;
}

/** One place a notice was taken (INV-2816): a chat, or one person; `digest` when it was kept for the day's digest — accepted, not sent. */
export interface NoticeTaken { chat?: string; person?: string; digest?: true }

export type RunOutcome = "failed" | "blocked" | "unreported";
/** An episode opened (the first failure of its window) or closed: what the help webhook hears (help-events.ts, INV-3000). */
export type EpisodeChange = "opened" | "resolved";

export interface Failure {
  kind: ExceptionKind;
  jobIds?: string[];
  agent?: string;
  conversation?: string;
  task?: string;
  subject: string;
  reason: string;
  skip?: StallFacts;
  /** A routine reached its declared end (INV-2654): an entry of its own, never counted on a failure's. */
  ended?: true;
  /** An urgent event (INV-2643): an entry of its own, which only a person closes; on a stall, the routine's own urgency. */
  urgent?: true;
  notice?: true;
  help?: RoutineHelp;
  /** What the open entry already counted, in new words (INV-2855): an urgent event first listed as being worked on, then as not taken. It rewords the entry and counts nothing. */
  again?: true;
  outcome?: RunOutcome;
  work?: RoutineWork;
}

type Line =
  | ({ e: "display"; entries: { key: string; id: string }[] } & DutyDisplay)
  | { e: "duty"; key: string; at: string; change: DutyEvent }
  | ({ e: "failed"; key: string; at: string } & Failure)
  | { e: "remaining"; key: string; at: string; ids: string[] }
  | { e: "resolved"; key: string; at: string; how: "succeeded" | "dismissed"; by?: string; reason?: string }
  /** Written by the first help webhook (INV-2999), which INV-3000 folded into the outbox; read and ignored. */
  | { e: "webhook"; key: string; at: string }
  | { e: "notified"; key: string; at: string; to?: NoticeTaken[] }
  | { e: "handed" | "retried"; key: string; at: string; by: string };

const cut = (text: string, n = 300) => text.replace(/\s+/g, " ").trim().slice(0, n);

/** What makes two failures the same one: the kind, whose, for which task or conversation, on what, and the kind of reason. */
export function exceptionKey(failure: Omit<Failure, "reason"> & { reason: string }): string {
  // A routine's skipped windows are one entry whatever stood in the way of each: the reason is where it stands now.
  const sort = failure.help ? JSON.stringify(["help", failure.help.kind, failure.help.owner, ...(failure.help.alertId ? [failure.help.alertId] : [])])
    : failure.skip !== undefined ? "skipped" : failure.ended === true ? "ended" : failure.urgent === true ? "urgent" : failure.notice === true ? "notice" : classifyFailure(failure.reason);
  const scope = failure.work?.alertIds?.length ? [failure.work.code === "delivery_unconfirmed" ? "delivery" : "alerts"] : failure.work?.inspect ? ["inspect"] : [];
  // A run an outside event started is its own episode: merged into another run's entry, it would lose who can repeat it (INV-2098).
  if (failure.work?.event) scope.push("event");
  return [failure.kind, failure.agent ?? "", failure.task ?? failure.conversation ?? "", failure.subject, sort, ...scope].join("\u0000");
}

const episodeId = (key: string, at: string) => `x${createHash("sha256").update(`${key}\u0000${at}`).digest("hex").slice(0, 12)}`;

export class ExceptionLedger {
  private lines = 0;
  onHelp?: (entry: ExceptionEntry) => void;
  private readonly watchers = new Set<(entry: ExceptionEntry, change: EpisodeChange) => void>();

  /** Hears every episode open and close, after it is written; returns the way to stop. A watcher that throws is its own problem. */
  watch(watcher: (entry: ExceptionEntry, change: EpisodeChange) => void): () => void {
    this.watchers.add(watcher);
    return () => this.watchers.delete(watcher);
  }

  private tell(entry: ExceptionEntry | undefined, change: EpisodeChange): void {
    if (entry === undefined) return;
    for (const watcher of this.watchers) {
      try { watcher(entry, change); } catch (error) { console.error(`[exceptions] ${error instanceof Error ? error.message : String(error)}`); }
    }
  }

  // Compare and append in the same synchronous turn, including after asynchronous scheduler checks.
  duty(id: string, version: number, change: Omit<DutyEvent, "at">): boolean {
    const entry = this.get(id);
    if (!entry?.help?.owner || entry.resolvedAt || handler(entry.help) !== change.by ||
      (entry.help.duty?.length ?? 0) !== version) return false;
    const at = this.now().toISOString();
    this.append({ e: "duty", key: this.keyOf(entry), at, change: { ...change, at } });
    if (change.action === "handoff") this.onHelp?.(this.get(id)!);
    return true;
  }

  /** A single append for precisely the displayed questions. Recheck the whole set before changing any. */
  displayDuties(by: string, hidden: boolean, items: unknown, allowed: (entry: ExceptionEntry) => boolean): boolean {
    if (!by || !Array.isArray(items) || !items.length) return false;
    const { current, keyOf } = this.replay();
    const entries = new Map<string, string>();
    let first: ExceptionEntry | undefined;
    for (const item of items) {
      const key = keyOf.get(item?.id);
      if (!key) return false;
      const entry = current.get(key);
      if (!entry || entry.id !== item.id || entries.has(key) || !item.snapshot ||
          dutySnapshot(entry, by) !== item.snapshot || !!entry.display?.hidden === hidden ||
          (first && (first.agent !== entry.agent || first.subject !== entry.subject)) || !allowed(entry)) return false;
      first ??= entry;
      entries.set(key, entry.id);
    }
    this.append({ e: "display", by, at: this.now().toISOString(), hidden, version: randomUUID(),
      entries: Array.from(entries, ([key, id]) => ({ key, id })) });
    return true;
  }

  /** `to`: each place it was taken, which the next word on this episode goes to as well (a routine's recovery). */
  notified(receipt: string, to?: NoticeTaken[]): void {
    const id = receipt.split(".")[0]!;
    const entry = this.get(id);
    if (entry?.notifiedAt || (entry?.help && shiftNotice(id, entry.help) !== receipt)) return;
    this.act(id, key => ({ e: "notified", key, at: this.now().toISOString(), ...(to !== undefined ? { to } : {}) }));
  }

  constructor(
    private readonly path: string,
    private readonly options: {
      now?: () => Date;
      /** The live task an agent is doing in a conversation, so an entry is grouped under it. */
      taskOf?: (agentId: string, conversation: string) => string | undefined;
    } = {}
  ) {
    mkdirSync(dirname(path), { recursive: true });
  }

  private now(): Date {
    return (this.options.now ?? (() => new Date()))();
  }

  /** It failed (again). Returns the entry as it now stands. */
  failed(failure: Failure): ExceptionEntry {
    const task = failure.task ?? (failure.agent !== undefined && failure.conversation !== undefined ? this.options.taskOf?.(failure.agent, failure.conversation) : undefined);
    const line = { ...failure, ...(task !== undefined ? { task } : {}), reason: cut(failure.reason) };
    const key = exceptionKey(line);
    const before = this.byKey(key);
    this.append({ e: "failed", key, at: this.now().toISOString(), ...line });
    const entry = this.byKey(key)!;
    if (before === undefined || before.resolvedAt !== undefined) this.tell(entry, "opened");
    if (entry.help && !entry.notifiedAt) this.onHelp?.(entry);
    return entry;
  }

  /** The same entry failed again — a Retry that did not work counts on it, whatever its reason now says. */
  failedAgain(id: string, reason: string): ExceptionEntry | undefined {
    const entry = this.get(id);
    if (entry === undefined) return undefined;
    const failure = { kind: entry.kind, subject: entry.subject, reason: cut(reason), ...(entry.agent !== undefined ? { agent: entry.agent } : {}), ...(entry.conversation !== undefined ? { conversation: entry.conversation } : {}), ...(entry.task !== undefined ? { task: entry.task } : {}) };
    this.append({ e: "failed", key: this.keyOf(entry), at: this.now().toISOString(), ...failure });
    return this.get(id);
  }

  /**
   * A job is grouped by command for display. Recovery must identify the actual job; a turn by its conversation; a delivery by its chat; a routine by its slug.
   */
  succeeded(match: { jobId?: string; alertIds?: string[]; routineDone?: boolean; kind: ExceptionKind; subject: string; agent?: string; conversation?: string; skipped?: true; task?: string; retry?: true; note?: string }): ExceptionEntry[] {
    // A turn's failure is over when the task it failed on completes a turn, not when anything else in the conversation does (INV-3423).
    const task = match.kind !== "turn" ? undefined : match.task ?? (match.agent !== undefined && match.conversation !== undefined ? this.options.taskOf?.(match.agent, match.conversation) : undefined);
    const matching = this.list().filter(entry =>
      // An urgent event is a person's to close: the routine running well afterwards does not take it off the list.
      (!entry.help || match.routineDone === true && (!entry.help.alertId || match.alertIds?.includes(entry.help.alertId))) && (entry.urgent !== true || entry.skip !== undefined) &&
      entry.resolvedAt === undefined && entry.kind === match.kind && entry.subject === match.subject && (match.skipped !== true || entry.skip !== undefined) &&
      (match.agent === undefined || entry.agent === match.agent) && (match.conversation === undefined || entry.conversation === match.conversation) &&
      // A Retry is the failed turn tried again by a person's press: it runs as a message of its own, under whatever task that opens.
      (match.kind !== "turn" || entry.task === undefined || entry.task === task || match.retry === true)
    );
    // One failure window can cover many alerts. Closing part of it must not emit a recovery.
    const covered = new Set(match.alertIds);
    const open = matching.filter(entry => {
      if (entry.kind === "job") {
        if (!match.jobId || !entry.jobIds?.includes(match.jobId)) return false;
        const ids = entry.jobIds.filter(id => id !== match.jobId);
        if (!ids.length) return true;
        this.append({ e: "remaining", key: this.keyOf(entry), at: this.now().toISOString(), ids });
        return false;
      }
      // No action needed on an alert says nothing about a previous report reaching its destination.
      if (entry.work?.code === "delivery_unconfirmed" && !match.routineDone) return false;
      const ids = entry.work?.alertIds;
      if (!ids?.length) return !entry.work?.inspect;
      const remaining = ids.filter(id => !covered.has(id));
      if (!remaining.length) return true;
      if (remaining.length < ids.length) this.append({ e: "remaining", key: this.keyOf(entry), at: this.now().toISOString(), ids: remaining });
      return false;
    });
    const note = (entry: ExceptionEntry) => (match.note !== undefined && entry.skip !== undefined ? { reason: match.note } : {});
    for (const entry of open) this.append({ e: "resolved", key: this.keyOf(entry), at: this.now().toISOString(), how: "succeeded", ...note(entry) });
    const closed = open.map(entry => this.get(entry.id)!);
    for (const entry of closed) this.tell(entry, "resolved");
    return closed;
  }

  /** `reason`: what the entry says from now on, when what it said is no longer true. */
  dismiss(id: string, by: string, reason?: string): ExceptionEntry | undefined {
    return this.act(id, key => ({ e: "resolved", key, at: this.now().toISOString(), how: "dismissed", by, ...(reason !== undefined ? { reason: cut(reason, 400) } : {}) }));
  }

  repaired(id: string, by: string): void {
    const entry = this.get(id);
    if (entry?.help?.kind !== "credential" || entry.help.origin?.runId || !entry.help.origin?.channel) return;
    this.act(id, key => ({ e: "resolved", key, at: this.now().toISOString(), how: "succeeded", by }));
  }

  hand(id: string, by: string): ExceptionEntry | undefined {
    return this.act(id, key => ({ e: "handed", key, at: this.now().toISOString(), by }));
  }

  retried(id: string, by: string): ExceptionEntry | undefined {
    return this.act(id, key => ({ e: "retried", key, at: this.now().toISOString(), by }));
  }

  get(id: string): ExceptionEntry | undefined {
    return this.replay().episodes.find(entry => entry.id === id);
  }

  /** Open entries, then the last week's resolved ones; newest first within each. */
  list(): ExceptionEntry[] {
    const since = this.now().getTime() - KEEP_RESOLVED_MS;
    const kept = this.replay().episodes.filter(entry => entry.resolvedAt === undefined || Date.parse(entry.resolvedAt) >= since);
    return kept.sort((a, b) => Number(a.resolvedAt !== undefined) - Number(b.resolvedAt !== undefined) || b.at.localeCompare(a.at));
  }

  /** Whether this was ever on the list, open or closed and however long ago: what makes a notice a thing said once (INV-2684). */
  has(failure: Failure): boolean {
    return this.byKey(exceptionKey(failure)) !== undefined;
  }

  private act(id: string, line: (key: string) => Line): ExceptionEntry | undefined {
    const entry = this.get(id);
    if (entry === undefined || entry.resolvedAt !== undefined) return entry;
    const written = line(this.keyOf(entry));
    this.append(written);
    const now = this.get(id);
    if (written.e === "resolved") this.tell(now, "resolved");
    return now;
  }

  private keyOf(entry: ExceptionEntry): string {
    return this.replay().keyOf.get(entry.id)!;
  }

  private byKey(key: string): ExceptionEntry | undefined {
    return this.replay().current.get(key);
  }

  private replay(): { episodes: ExceptionEntry[]; current: Map<string, ExceptionEntry>; keyOf: Map<string, string> } {
    const episodes: ExceptionEntry[] = [];
    const current = new Map<string, ExceptionEntry>();
    const keyOf = new Map<string, string>();
    if (!existsSync(this.path)) return { episodes, current, keyOf };
    let count = 0;
    for (const raw of readFileSync(this.path, "utf8").split("\n")) {
      if (raw.trim() === "") continue;
      count += 1;
      let line: Line;
      try {
        line = JSON.parse(raw) as Line;
      } catch {
        continue; // A torn last line is what a crash leaves; skipping it is the recovery.
      }
      if (line.e === "display") {
        const { by, at, hidden, version } = line;
        for (const { key, id } of line.entries) {
          const entry = current.get(key);
          if (entry?.id === id && !entry.resolvedAt && entry.help && handler(entry.help) === by) entry.display = { by, at, hidden, version };
        }
        continue;
      }
      const open = current.get(line.key);
      if (line.e === "failed") {
        if (open !== undefined && open.resolvedAt === undefined) {
          delete open.display; // new failure, even if this episode is still open
          Object.assign(open, { attempt: open.attempt + (line.again === true ? 0 : 1), at: line.at, reason: line.reason, ...(line.task !== undefined ? { task: line.task } : {}) });
          if (open.kind === "job" && open.jobIds && line.jobIds)
            open.jobIds = [...new Set([...open.jobIds, ...line.jobIds])];
          // A later attempt can supply information missing from an older request. Keep the
          // original episode, shift, and answers. Never borrow details from another run.
          if (open.help?.kind === "risk" && !open.help.asked && !open.help.duty?.length && open.help.alertId &&
              line.help?.asked && open.help.origin?.runId && line.help.origin?.runId === open.help.origin.runId &&
              line.help.origin?.process === open.help.origin?.process && line.help.origin?.channel === open.help.origin?.channel) {
            open.help.asked = line.help.asked;
          }
          if (line.skip !== undefined) Object.assign(open, { attempt: line.skip.count, skip: line.skip });
          if (line.urgent === true) open.urgent = true; else delete open.urgent;
          if (line.work?.alertIds && open.work) open.work.alertIds = [...new Set([...(open.work.alertIds ?? []), ...line.work.alertIds])];
          if (line.outcome !== undefined && open.outcome !== "unreported") open.outcome = line.outcome;
          continue;
        }
        const entry: ExceptionEntry = {
          id: episodeId(line.key, line.at), kind: line.kind, subject: line.subject, reason: line.reason, attempt: 1, firstAt: line.at, at: line.at,
          ...(line.jobIds ? { jobIds: line.jobIds } : {}),
          ...(line.agent !== undefined ? { agent: line.agent } : {}),
          ...(line.conversation !== undefined ? { conversation: line.conversation } : {}),
          ...(line.task !== undefined ? { task: line.task } : {}),
          ...(line.skip !== undefined ? { attempt: line.skip.count, skip: line.skip } : {}),
          ...(line.urgent === true ? { urgent: true as const } : {}),
          ...(line.help ? { help: line.help } : {}),
          ...(line.notice === true ? { notice: true as const } : {}),
          ...(line.work ? { work: line.work } : {}),
          ...(line.outcome !== undefined ? { outcome: line.outcome } : {}),
        };
        episodes.push(entry);
        current.set(line.key, entry);
        keyOf.set(entry.id, line.key);
        continue;
      }
      if (open === undefined || open.resolvedAt !== undefined) continue;
      if (line.e !== "notified" && line.e !== "webhook") delete open.display;
      if (line.e === "resolved") Object.assign(open, { resolvedAt: line.at, resolution: line.how, ...(line.by !== undefined ? { resolvedBy: line.by } : {}), ...(line.reason !== undefined ? { reason: line.reason } : {}) });
      else if (line.e === "remaining") { if (open.kind === "job") open.jobIds = line.ids; else if (open.work) open.work.alertIds = line.ids; }
      else if (line.e === "duty") {
        if (line.change.action === "handoff") delete open.notifiedAt;
        if (open.help) { open.help.duty ??= []; open.help.duty.push(line.change); }
      }
      else if (line.e === "webhook") continue;
      else if (line.e === "notified") Object.assign(open, { notifiedAt: line.at, ...(line.to !== undefined ? { notifiedTo: line.to } : {}) });
      else if (line.e === "handed") Object.assign(open, { handedAt: line.at, handedBy: line.by });
      else Object.assign(open, { retriedAt: line.at, retriedBy: line.by });
    }
    this.lines = count;
    return { episodes, current, keyOf };
  }

  private append(line: Line): void {
    appendLine(this.path, JSON.stringify(line));
    this.lines += 1;
    if (this.lines >= COMPACT_AT) this.compact();
  }

  /** Rewrites the file as what the view still shows: open entries and the last week's resolved ones. */
  compact(): void {
    const { episodes, keyOf } = this.replay();
    const since = this.now().getTime() - KEEP_RESOLVED_MS;
    const kept: string[] = [];
    for (const entry of episodes) {
      if (entry.resolvedAt !== undefined && Date.parse(entry.resolvedAt) < since) continue;
      const key = keyOf.get(entry.id)!;
      const failure = { kind: entry.kind, subject: entry.subject, reason: entry.reason, ...(entry.agent !== undefined ? { agent: entry.agent } : {}), ...(entry.conversation !== undefined ? { conversation: entry.conversation } : {}), ...(entry.task !== undefined ? { task: entry.task } : {}) };
      // The count survives as that many failed lines; the first keeps the episode's id. Skipped windows carry their own count: two lines, the first and the latest.
      const skip = { ...(entry.work ? { work: entry.work } : {}), ...(entry.outcome ? { outcome: entry.outcome } : {}), ...(entry.help ? { help: entry.help } : {}), ...(entry.skip !== undefined ? { skip: entry.skip } : {}),
        ...(entry.urgent === true ? { urgent: true } : {}), ...(entry.notice === true ? { notice: true } : {}) };
      kept.push(JSON.stringify({ e: "failed", key, at: entry.firstAt, ...(entry.jobIds ? { jobIds: entry.jobIds } : {}), ...failure, ...skip }));
      for (let n = 1; n < (entry.skip !== undefined ? Math.min(entry.attempt, 2) : entry.attempt); n++) kept.push(JSON.stringify({ e: "failed", key, at: entry.at, ...failure, ...skip }));
      const to = entry.notifiedTo !== undefined ? { to: entry.notifiedTo } : {};
      if (entry.notifiedAt !== undefined) kept.push(JSON.stringify({ e: "notified", key, at: entry.notifiedAt, ...to }));
      if (entry.handedAt !== undefined) kept.push(JSON.stringify({ e: "handed", key, at: entry.handedAt, by: entry.handedBy }));
      if (entry.retriedAt !== undefined) kept.push(JSON.stringify({ e: "retried", key, at: entry.retriedAt, by: entry.retriedBy }));
      if (entry.display) kept.push(JSON.stringify({ e: "display", entries: [{ key, id: entry.id }], ...entry.display }));
      if (entry.resolvedAt !== undefined) kept.push(JSON.stringify({ e: "resolved", key, at: entry.resolvedAt, how: entry.resolution, ...(entry.resolvedBy !== undefined ? { by: entry.resolvedBy } : {}) }));
    }
    const temporary = `${this.path}.tmp`;
    writeFileSync(temporary, kept.map(line => `${line}\n`).join(""), { mode: 0o600 });
    renameSync(temporary, this.path);
    this.lines = kept.length;
  }
}

/** A job the watch saw end (job-watch.ts): a failure on a non-zero exit, a kill or an unknown exit; else a success. */
export function noteJobEnd(ledger: ExceptionLedger, job: { agentId: string; conversation: string; command: string; jobId?: string }, end: { exit_code?: number; interrupted?: boolean; killed?: boolean; tail: string }): void {
  const failed = end.killed === true || end.interrupted === true || end.exit_code !== 0;
  const where = { agent: job.agentId, conversation: job.conversation, subject: job.command.length > 500 ? job.command.slice(0, 500) + "… [" + (job.jobId ?? createHash("sha256").update(job.command).digest("hex")) + "]" : job.command };
  if (!failed) { ledger.succeeded({ kind: "job", ...where, jobId: job.jobId }); return; }
  const how = end.killed === true ? "timed out: stopped at the time limit" : end.interrupted === true ? "exit unknown (the box daemon restarted)" : end.exit_code === undefined ? "exit unknown" : `exit code ${end.exit_code}`;
  const last = end.tail.trim().split("\n").at(-1)?.trim() ?? "";
  ledger.failed({ kind: "job", ...where, jobIds: [job.jobId ?? ""], reason: last === "" ? how : `${how}: ${last}` });
}

/**
 * A turn ended (orchestrator.ts), told as its one outcome (INV-3423). A failure opens or counts on the conversation's turn
 * entry. Only a turn that completed closes it, and only for the task it failed on: a turn cut at a budget, stopped, or
 * waiting on a person has not shown that the failure is over. A turn every message of which is background — a routine's,
 * a job's wake — is counted by its own source, so one failure is not two lines.
 */
/** The origin a Retry's message carries (the page's Retry on a failed turn): the turn it starts is that failure tried again. */
export const RETRY_ORIGIN = "host:retry";

export function noteTurnEnd(ledger: ExceptionLedger, agentId: string, conversation: string, inbound: readonly { lane?: string; origin?: string }[], outcome: TurnOutcome, task?: string): void {
  try {
    if (outcome.how === "completed" && (outcome.as === "done" || outcome.as === "silent")) {
      const retry = inbound.some(message => message.origin === RETRY_ORIGIN);
      ledger.succeeded({ kind: "turn", subject: conversation, agent: agentId, conversation, ...(task !== undefined ? { task } : {}), ...(retry ? { retry: true as const } : {}) });
      return;
    }
    if (outcome.how !== "failed" || (inbound.length > 0 && inbound.every(message => message.lane === "background"))) return;
    ledger.failed({ kind: "turn", agent: agentId, conversation, subject: conversation, reason: outcome.error, ...(task !== undefined ? { task } : {}) });
  } catch (failure) {
    console.error(`[exceptions] ${failure instanceof Error ? failure.message : String(failure)}`); // bookkeeping never fails a turn
  }
}

/** `noteTurnEnd` for one turn, as the runner calls it: with the outcome, and what the turn said it was for when it closed itself. */
export const turnEnds = (ledger: ExceptionLedger, agentId: string, conversation: string, inbound: readonly { lane?: string; origin?: string }[]) =>
  (outcome: TurnOutcome, end?: { taskId?: string }): void => noteTurnEnd(ledger, agentId, conversation, inbound, outcome, end?.taskId);

/**
 * A routine run ended (schedule.ts): failed/blocked counts, only real success (`done`/`noop`) resolves open issues (INV-2958).
 * A run that ended without saying how it went is the owner's to look at too (INV-2973): it may have done nothing and said so
 * in prose only. One entry per failure window, as any failure: the next silent run counts on it.
 */
export function noteRoutineHelp(ledger: ExceptionLedger, slug: string, agent: string, kind: HelpKind, owner?: string, alertIds?: string[],
  origin?: import("./routine-help.ts").HelpOrigin, asked?: string): void {
  for (const alertId of alertIds?.length ? alertIds : [undefined]) {
    const help = { kind, ...(origin ? { origin } : {}), ...(alertId ? { alertId } : {}), ...(owner ? { owner } : {}), ...(asked ? { asked } : {}) };
    ledger.failed({ kind: "routine", agent, subject: slug, notice: true, help, reason: slug + " — " + helpText[kind].en });
  }
}

export function noteRoutineEnd(ledger: ExceptionLedger, slug: string, agent: string, result: string | undefined, reason: string | undefined, code?: string, alertIds?: string[], run?: string, inspect?: Preserved): void {
  if (result === "blocked" && (code === "outbox_pending" || isHelpCode(code) || code === "awaiting_clarification")) return; // persisted synchronously before the tool acknowledged it
  if (result === "unreported" || result === "failed" || result === "blocked") {
    const fallback = result === "unreported" ? "the run ended without saying how it went" : result === "blocked" ? "the run was blocked" : "the run failed";
    const work = { ...(inspect || code === "delivery_unconfirmed" || code === "interrupted" ? { inspect: true } : {}), ...(inspect === "event" ? { event: true } : {}),
      ...(alertIds?.length ? { alertIds: [...new Set(alertIds)] } : {}), ...(run ? { run } : {}), ...(code ? { code } : {}) };
    const entry = ledger.failed({ kind: "routine", agent, subject: slug, reason: reason ?? fallback, outcome: result, work });
    if (result === "unreported" && !entry.handedAt) ledger.hand(entry.id, "host");
  } else if (isRoutineSuccess(result)) {
    ledger.succeeded({ kind: "routine", subject: slug, agent, ...(alertIds ? { alertIds } : {}), routineDone: result === "done" });
  }
}

/**
 * A routine's stall as the scheduler has it now (schedule.ts `stalled`, INV-2646): one entry that carries the count, the
 * cause and the way out as they stand. `over`: a run started — the entry closes saying how long it had not run — or the
 * routine was switched off or removed, and the entry is dismissed: nothing is due any more. Or it was a one-time
 * routine's and its day of grace is over (`missed`, INV-2854): dismissed too, in words that no longer say it will run.
 * A failed run's own entry is another one, and is left as it is.
 */
export function noteRoutineStall(ledger: ExceptionLedger, stall: NamedStall, nameOf: (agentId: string) => string, over?: "started" | "off" | "missed"): void {
  try {
    const who = stall.agent !== undefined ? nameOf(stall.agent) : "its agent", words = stallWords(stall, who);
    if (over === "started") {
      ledger.succeeded({ kind: "routine", subject: stall.slug, skipped: true, note: stallClosed(stall, who, new Date().toISOString()) });
      return;
    }
    if (over !== undefined) {
      const said = over === "missed" ? stallMissed(stall) : undefined;
      for (const entry of ledger.list()) if (entry.kind === "routine" && entry.subject === stall.slug && entry.skip !== undefined && entry.resolvedAt === undefined) ledger.dismiss(entry.id, "host", said);
      return;
    }
    const { name, code, count, since, reason, card, by, held } = stall;
    const skip: StallFacts = { name, code, count, since, reason, ...(card !== undefined ? { card } : {}), ...(by !== undefined ? { by } : {}), ...(held === true ? { held } : {}) };
    const urgent = stall.urgency === "urgent" ? { urgent: true as const } : {};
    ledger.failed({ kind: "routine", subject: stall.slug, ...(stall.agent !== undefined ? { agent: stall.agent } : {}), reason: `${words.title}. ${words.detail}`, skip, ...urgent });
  } catch (failure) {
    console.error(`[exceptions] ${failure instanceof Error ? failure.message : String(failure)}`); // bookkeeping never stops a routine
  }
}

/** Why a run an outside event started has no Retry: the host keeps no copy of the request (INV-2098). */
export const RESEND = "An event from outside started this run (a call to its webhook or a matching message), and the host keeps no copy of it " +
  "to run again. Check the original run, then ask whoever sent it to send it again.";

/** What each kind of Retry needs, injected so each path is the one its source already has. */
export interface RetryDeps {
  /** Opens a fresh turn in the conversation that failed, saying what failed and who asked. */
  rerunTurn: (agentId: string, conversation: string, note: string) => Promise<void>;
  /** Tries the chat's pending messages once more; how many went. */
  redeliver: (chatKey: string) => Promise<{ tried: number; sent: number }>;
  /** Runs the routine now, by hand: a routine's entry is under its scheduler key (schedule.ts `keyOf`), so its box's (INV-2784). */
  runRoutine: (key: string) => Promise<{ ok: true } | { ok: false; reason: string }>;
  /** Asks the box again, reconnecting when it does not answer. */
  reconnectBox: () => Promise<{ connected: boolean; detail: string }>;
  /**
   * Why a task may not be started now (task-deps.ts `notReady`), or undefined when it is ready
   * (INV-1740). A turn or a command retried for a task still blocked would start its work, so it is
   * refused and the entry left as it is; a delivery, a routine and the box start no task's work.
   */
  notReady?: (taskId: string) => string | undefined;
}

export type RetryOutcome = { ok: true; detail: string; resolved?: boolean } | { ok: false; detail: string };

/** Retry, each kind by its own path; the ledger is told how it came out where the answer is already known. */
export async function retryException(ledger: ExceptionLedger, id: string, by: string, deps: RetryDeps): Promise<RetryOutcome> {
  const entry = ledger.get(id);
  if (entry === undefined) return { ok: false, detail: "no such entry" };
  if (entry.resolvedAt !== undefined) return { ok: false, detail: "already resolved" };
  if (entry.kind === "job") return { ok: false, detail: "Check the original job result with the agent. Its summary cannot restore the command and permissions." };
  const blocked = entry.kind === "turn" && entry.task !== undefined ? deps.notReady?.(entry.task) : undefined;
  if (blocked !== undefined) return { ok: false, detail: blocked };
  if (entry.kind === "box" && entry.notice) return { ok: false, detail: "This closes by itself once the files can be read." };
  if (!canRetryException(entry)) return { ok: false, detail: entry.work?.event ? RESEND : "Check the original run and receipts before repeating any actions." };
  ledger.retried(id, by);
  const failed = (reason: string): RetryOutcome => {
    ledger.failedAgain(id, reason);
    return { ok: false, detail: reason };
  };
  const resolved = (detail: string): RetryOutcome => {
    ledger.succeeded({ kind: entry.kind, subject: entry.subject, ...(entry.agent !== undefined ? { agent: entry.agent } : {}), ...(entry.conversation !== undefined ? { conversation: entry.conversation } : {}) });
    return { ok: true, detail, resolved: true };
  };
  try {
    switch (entry.kind) {
      case "turn": {
        if (entry.agent === undefined || entry.conversation === undefined) return { ok: false, detail: "the entry names no conversation" };
        // Not awaited: a turn is minutes long, and its own end resolves the entry (or counts it again).
        void deps.rerunTurn(entry.agent, entry.conversation, `[host] Your last turn here failed (${entry.attempt} time${entry.attempt === 1 ? "" : "s"}): ${entry.reason}\n${by} asked for it to be tried again. Pick up the request you were working on from where it stands; check what already happened before repeating anything outside the box.`).catch(() => undefined);
        return { ok: true, detail: "a new turn was started" };
      }
      case "delivery": {
        if (entry.notice === true) return resolved("seen"); // a notice has nothing to send again: trying it is reading it
        const sent = await deps.redeliver(entry.subject);
        if (sent.tried === 0) return resolved("nothing was left to send");
        return sent.sent === sent.tried ? resolved(`${sent.sent} message${sent.sent === 1 ? "" : "s"} sent`) : { ok: false, detail: `${sent.tried - sent.sent} of ${sent.tried} still not sent` };
      }
      case "routine": {
        const run = await deps.runRoutine(entry.subject);
        return run.ok ? { ok: true, detail: "the routine is running" } : { ok: false, detail: run.reason };
      }
      case "box": {
        const box = await deps.reconnectBox();
        return box.connected ? resolved(box.detail) : failed(box.detail);
      }
    }
  } catch (error) {
    return failed(error instanceof Error ? error.message : String(error));
  }
}

/** Entries grouped by task for the view: each task's group, then the ones with no task, by kind. */
export function groupExceptions(entries: readonly ExceptionEntry[], titleOf: (taskId: string) => string | undefined): { task?: string; title: string; open: number; entries: ExceptionEntry[] }[] {
  const groups = new Map<string, { task?: string; title: string; open: number; entries: ExceptionEntry[] }>();
  for (const entry of entries) {
    const key = entry.task !== undefined ? `task:${entry.task}` : `kind:${entry.kind}`;
    const group = groups.get(key) ?? { ...(entry.task !== undefined ? { task: entry.task } : {}), title: entry.task !== undefined ? `${entry.task}: ${titleOf(entry.task) ?? ""}`.replace(/: $/, "") : entry.kind, open: 0, entries: [] };
    group.entries.push(entry);
    if (entry.resolvedAt === undefined) group.open += 1;
    groups.set(key, group);
  }
  return [...groups.values()].sort((a, b) => b.open - a.open || Number(b.task !== undefined) - Number(a.task !== undefined));
}

/**
 * An urgent event (event-intake.ts, INV-2643): one entry for the routine it came for, carrying the latest one's words and
 * how many there were, open until a person dismisses it. A stall of an urgent routine is the stall's own entry instead.
 * `again`: the event the entry already counted, in the words that are true of it now.
 */
export function noteUrgentEvent(ledger: ExceptionLedger, event: { agentId: string; source: string; routine?: { slug: string } }, text: string, again?: true): void {
  try {
    ledger.failed({ kind: "routine", subject: event.routine?.slug ?? event.source, agent: event.agentId, reason: text, urgent: true, ...(again === true ? { again } : {}) });
  } catch (failure) {
    console.error(`[exceptions] ${failure instanceof Error ? failure.message : String(failure)}`); // bookkeeping never stops an event
  }
}

/**
 * A routine reached the end its file declares (schedule.ts `ended`, INV-2654): one line on the list, closed as it is
 * written — it says what happened and asks nothing of anybody, so it is never open and never under "Needs you".
 */
export function noteRoutineEnded(ledger: ExceptionLedger, ended: NamedEnd): void {
  try {
    const entry = ledger.failed({ kind: "routine", subject: ended.slug, ...(ended.agent !== undefined ? { agent: ended.agent } : {}), reason: endWords(ended), ended: true });
    ledger.dismiss(entry.id, "host");
  } catch (failure) {
    console.error(`[exceptions] ${failure instanceof Error ? failure.message : String(failure)}`); // bookkeeping never stops a routine
  }
}

/**
 * A task from no chat was archived or closed and its person could not be told (INV-2680, task-aging-sweep.ts): no chat door
 * reaches them — the desktop app alone — or its agent is nobody's in particular. Left where a person looks instead, under
 * "Needs you", as a delivery nobody could make, until somebody has seen it and dismisses it.
 */
export function noteForPeople(ledger: ExceptionLedger, task: { id: string; assigneeId?: string }, text: string): void {
  try {
    ledger.failed({ kind: "delivery", subject: `board: ${task.id}`, task: task.id, ...(task.assigneeId !== undefined ? { agent: task.assigneeId } : {}), reason: text, notice: true });
  } catch (failure) {
    console.error(`[exceptions] ${failure instanceof Error ? failure.message : String(failure)}`); // bookkeeping never stops the sweep
  }
}

export function routineReports(ledger: () => ExceptionLedger, owner: (agent: string) => string | undefined,
  key: (skill: { slug: string; boxId?: string }) => string): Pick<import("./schedule-deps.ts").SchedulerDeps, "requestHelp" | "finished"> {
  return {
    requestHelp: (name, agent, kind, ids, origin, asked) => noteRoutineHelp(ledger(), name, agent, kind, owner(agent), ids, origin, asked),
    finished: (skill, agent, result, reason, code, ids, run, inspect) => noteRoutineEnd(ledger(), key(skill), agent, result, reason, code, ids, run, inspect),
  };
}
