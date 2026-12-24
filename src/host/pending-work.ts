/**
 * The fork ledger: a record that a piece of delegated work exists, written before the work
 * starts and settled only once its findings are durably in the parent's hands (docs/32 §1).
 *
 * Four events per fork — `prepared`, `admitted`, `committed`, `dropped` — because the two
 * that v1 had were the whole review's objection: "begin" said nothing about whether the child's
 * message had reached the durable inbox, and "settle" was written before the parent's transcript
 * held the result. Every reference we read (Grok Bot's pending-wakes file, OpenClaw's runs.json,
 * Hermes's delegation rows) writes the record before the side effect; only Hermes settles after
 * delivery, and that is the one that never loses a result.
 *
 * Append-only, replayed, compacted when nothing is open — the TurnLedger shape — with one
 * deliberate difference: `prepared` is fsync'd and a failed write *throws*, and the Fork tool
 * turns that into "not started". This is the one file where bookkeeping is allowed to stop work.
 *
 * A fork whose findings arrive as a message — started in the background, left behind by a join
 * that was cut short, or started again by a steer — says so here (`background`, `detached`, a
 * second `prepared` under the same id), because that is what a restart needs to know: such a fork
 * has nobody waiting inside a turn, so it is picked up and goes on (INV-2644, fork-recovery.ts),
 * and each pick-up is counted (`resumed`) so it is not picked up forever.
 */

import { delegationIn, type WorkStamp } from "../agents/work-attention.ts";
import { recordedParent } from "../agents/recovery-identity.ts";
import { inheritedRoutine } from "../agents/routine-identity.ts";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { randomUUID } from "node:crypto";
import { agentboxHome } from "../config.ts";
import { Notifier } from "./notifier.ts";
import { appendLine, appendLineDurably } from "./jsonl.ts";
import { judgeDelegate } from "./engine-report.ts";
import type { ForkEvents } from "./fork-events.ts";

export function pendingWorkPath(): string {
  return process.env.AGENTBOX_PENDING_WORK ?? join(agentboxHome(), "pending-work.jsonl");
}

/** Rewrite the file once settled lines outnumber this, and only when nothing is open. */
const COMPACT_AT = 500;

/**
 * How a piece of work settled. A delegation's is the engine's own report (INV-908): `done` only
 * when the engine said it completed, `unknown` when it said nothing, whatever the exit code.
 */
export type CommitHow = "done" | "partial" | "failed" | "late" | "aborted" | "unknown";

/** What a settled delegation leaves on the record beyond its outcome (INV-908). */
export interface CommitNote {
  /** Where the outcome came from, in a sentence. */
  why?: string;
  /** Tokens as the engine reported them; absent when it reported none, which is not zero. */
  usage?: { input: number; output: number; cacheRead: number; cacheWrite: number; source: "engine-report" };
  /** The repository's state after the run, in words (INV-1258). */
  worktree?: string;
}
export type DropWhy = "unverified-owner" | "restart" | "unrecorded" | "refused" | "cancelled" | "expired" | "withdrawn"; // the last two: a plan whose confirmation ended with no answer (INV-2849)

/**
 * `fork` and `delegate` are the fork ledger's own (docs/32). `pause`, `ext-job` and `reminder`
 * are effects a tool result asked for (INV-861, effects.ts): recorded here for the same reason —
 * written before they are acknowledged, settled when delivered — and recovered by effects.ts,
 * not by the fork sweep. `orchestrate` is a fan-out plan (INV-862), recovered by orchestrate.ts.
 * `job-wake` is the wake owed when a command a turn let go of ends (INV-2652), written by
 * job-watch.ts as the watch begins and watched again by it after a restart.
 */
export type WorkKind = "fork" | "delegate" | "pause" | "ext-job" | "reminder" | "orchestrate" | "command" | "job-wake";

/** Whether a kind belongs to the fork ledger proper, which the startup sweep settles. */
export function isForkLedgerKind(kind: WorkKind): boolean {
  return kind === "fork" || kind === "delegate";
}

interface PreparedRecord {
  event: "prepared";
  id: string;
  /** Absent in records from before slice two, which were all forks. */
  kind?: WorkKind;
  agentId: string;
  workId?: string;
  /** The delegation the work was running under when this was prepared, for a member: what its report stands on afterwards. */
  delegation?: string;
  turnId?: string;
  parent: string;
  child: string;
  brief: string;
  at: string;
  build?: { version: string; commit: string };
  /** What an effect record needs beyond the fork fields (INV-861). */
  data?: Record<string, unknown>;
}
interface AdmittedRecord { event: "admitted"; id: string; inboxSeq?: number; at: string }
interface CommittedRecord extends CommitNote { event: "committed"; id: string; how: CommitHow; at: string }
interface DroppedRecord { event: "dropped"; id: string; why: DropWhy; at: string }
/** `detached`: its join ended without it, so it reports by message from here. `resumed`: a restart picked it up. */
interface MarkRecord { event: "detached" | "resumed"; id: string; at: string }
/** More of what an open record needs, learnt after it was prepared: merged into its `data` (INV-2851). */
interface NotedRecord { event: "noted"; id: string; data: Record<string, unknown>; at: string }
type Record_ = PreparedRecord | AdmittedRecord | CommittedRecord | DroppedRecord | MarkRecord | NotedRecord;

/** A fork or a delegated job that was prepared and neither committed nor dropped. */
export interface OpenFork {
  workId?: string;
  delegation?: string;
  id: string;
  kind: WorkKind;
  agentId: string;
  parent: string;
  child: string;
  brief: string;
  at: string;
  /** Present once the child's message reached the durable inbox. */
  inboxSeq?: number;
  admitted: boolean;
  /** Its findings arrive as a message, not inside the turn that started it: a restart picks it up instead of dropping it. */
  background: boolean;
  /** How many restarts have picked it up since it was started. */
  resumes: number;
  /** What an effect record carries (INV-861). */
  data?: Record<string, unknown>;
}

/** What the startup sweep needs from the rest of the host, narrowed so it can be faked. */
export interface SweepDeps {
  /** Cancels every unstarted admission in fork conversations but the ones `keep` selects; returns how many. */
  dropForkAdmissions: (keep: (conversation: string) => boolean) => number;
  /** Ends every interrupted turn record in fork conversations but the ones `keep` selects; returns how many. */
  endForkTurns: (how: string, keep: (conversation: string) => boolean) => number;
  /**
   * Why a background fork cannot go on after this restart, or undefined when it can
   * (fork-recovery.ts). Absent, none goes on: every fork is dropped, as before INV-2644.
   */
  refusal?: (fork: OpenFork) => string | undefined;
  /** Ends a background fork that cannot go on, handing its parent what it had; returns whether the parent was told. */
  fail?: (fork: OpenFork, why: string) => boolean;
  lastWordsOf: (agentId: string, conversation: string) => string | undefined;
  /** Queues a system note durably; returns whether it was admitted. */
  deliver: (agentId: string, text: string, conversation: string, workId?: string, forkReceipt?: string, delegation?: string) => boolean;
  /** Whether the host receipt for this fork already waits in the parent's inbox. */
  noteQueued: (agentId: string, conversation: string, forkId: string) => boolean;
  agentExists: (agentId: string) => boolean;
  /**
   * What the box says about a delegated job (docs/32 slice two): running, exited with a
   * code, interrupted (the daemon restarted under it), or gone. Undefined when the box
   * cannot be asked, in which case the record stays open for the next start.
   */
  jobStatus: (
    agentId: string,
    jobId: string
  ) => Promise<{ running: boolean; exit_code?: number; interrupted?: boolean; log_path?: string } | undefined>;
  /**
   * Settles a delegated job that exited while the host was down, from the engine's own report,
   * and tells the agent (INV-908). Returns whether it was settled; a job it could not settle stays
   * open for the next observer. Absent, the exit code alone decides, and exit 0 is `unknown`.
   */
  settleExited?: (fork: OpenFork, status: { exit_code?: number; log_path?: string }) => Promise<boolean>;
}

/** The tag every note about a fork carries, so a restart can see one is already queued. */
export function forkTag(id: string): string {
  return `[fork ${id}]`;
}

/** Whether a conversation name is a fork child's (the `FORK_PREFIX` of tools.ts). */
export function isForkChild(conversation: string): boolean {
  return conversation.startsWith("fork/");
}

export class PendingWork {
  private readonly path: string | undefined;
  private lines = 0;
  /** What a person sees of the same forks (INV-1667): told of every commit and drop, and reachable from wherever the ledger is. */
  forks: ForkEvents | undefined;
  recoveryStopped?: import("../agents/recovery-identity.ts").RecoveryStop;

  constructor(
    path: string | null = pendingWorkPath(),
    private readonly onWarn: (message: string) => void = () => {}
  ) {
    this.path = path ?? undefined;
  }

  /**
   * Records that a fork is about to be started. Durable before returning, or it throws —
   * and the caller must then not start the fork.
   */
  prepare(input: {
    agentId: string;
    kind?: WorkKind;
    parent: string;
    child: string;
    brief: string;
    workId?: string;
    delegation?: string;
    turnId?: string;
    build?: { version: string; commit: string };
    data?: Record<string, unknown>;
    now?: Date;
    /** A settled fork started again keeps the id its parent knows it by (`reopen`). */
    id?: string;
  }): string {
    const id = input.id ?? `pw-${randomUUID().slice(0, 12)}`;
    if (this.path === undefined) return id;
    // What may start work again later is written down with what it stands on now (INV-3508): the delegation given, or the one
    // on the stamp this record already carries. A start reads it back; it never looks for one.
    const carried = input.data as { work?: WorkStamp; scope?: { lineage?: { work?: WorkStamp } } } | undefined;
    const delegation = input.delegation ?? delegationIn(carried?.work, input.workId) ?? delegationIn(carried?.scope?.lineage?.work, input.workId);
    const record: PreparedRecord = {
      event: "prepared",
      id,
      kind: input.kind ?? "fork",
      agentId: input.agentId,
      ...(input.workId !== undefined ? { workId: input.workId } : {}), ...(delegation !== undefined ? { delegation } : {}),
      ...(input.turnId !== undefined ? { turnId: input.turnId } : {}),
      parent: input.parent,
      child: input.child,
      brief: input.brief.replace(/\s+/g, " ").trim().slice(0, 120),
      at: (input.now ?? new Date()).toISOString(),
      ...(input.build !== undefined ? { build: input.build } : {}),
      ...(input.data !== undefined ? { data: input.data } : {}),
    };
    mkdirSync(dirname(this.path), { recursive: true });
    appendLineDurably(this.path, JSON.stringify(record));
    this.lines += 1;
    return id;
  }

  /**
   * Writes down more of what an open record needs, after it was prepared: a plan's cards, made once the plan itself is
   * on the ledger (INV-2851). Durable before returning, or it throws.
   */
  noted(id: string, data: Record<string, unknown>, now = new Date()): void {
    if (this.path === undefined) return;
    appendLineDurably(this.path, JSON.stringify({ event: "noted", id, data, at: now.toISOString() } satisfies NotedRecord));
    this.lines += 1;
  }

  private readonly settled = new Notifier<OpenFork>(error => this.onWarn(`pending-work: a listener failed after a record was settled (${error instanceof Error ? error.message : String(error)})`));
  /**
   * Calls `listener` with each record as it is settled, committed or dropped (INV-2851): whoever keeps a piece of work
   * waiting on what the ledger owes looks again when one of its records ends. Told after the record is written.
   */
  onSettled(listener: (item: OpenFork) => void): () => void { return this.settled.on(listener); }
  private settling(ids: readonly string[]): OpenFork[] {
    return this.settled.size === 0 ? [] : this.open().filter(item => ids.includes(item.id));
  }

  /** The child's message reached the durable inbox under this sequence. */
  admitted(id: string, inboxSeq: number | undefined, now = new Date()): void {
    this.append({ event: "admitted", id, ...(inboxSeq !== undefined ? { inboxSeq } : {}), at: now.toISOString() });
  }

  /** The join that started this fork ended without it: its findings arrive as a message from here on. */
  detached(id: string, now = new Date()): void {
    this.append({ event: "detached", id, at: now.toISOString() });
  }

  /**
   * A fork its parent is starting again (a steer into one that had reported): open in the ledger
   * once more, under the same id, as work that reports by message. Durable before returning, or it
   * throws and the caller must not start it — a fork running with no record is the one a restart
   * loses without a word (INV-2644).
   */
  reopen(fork: { scope?: import("./child-scope.ts").ChildScope; id: string; agentId: string; parent: string; child: string; brief: string; workId?: string; delegation?: string }, now = new Date()): void {
    const open = this.open().find(item => item.id === fork.id);
    if (open === undefined) this.prepare({ ...fork, data: { background: true, scope: fork.scope }, now });
    else if (!open.background) this.detached(fork.id, now);
  }

  /** The findings are durably with the parent: in its transcript, or admitted to its inbox. */
  commit(entries: readonly ({ id: string; how: CommitHow } & CommitNote)[], now = new Date()): void {
    const ending = this.settling(entries.map(entry => entry.id));
    for (const entry of entries) {
      this.append({
        event: "committed",
        id: entry.id,
        how: entry.how,
        ...(entry.why !== undefined ? { why: entry.why } : {}),
        ...(entry.usage !== undefined ? { usage: entry.usage } : {}),
        ...(entry.worktree !== undefined ? { worktree: entry.worktree } : {}),
        at: now.toISOString(),
      });
      this.forks?.settled(entry.id, "merged", entry.how, now);
    }
    this.maybeCompact();
    for (const item of ending) this.settled.notify(item);
  }

  dropped(id: string, why: DropWhy, now = new Date()): void {
    if (why === "unverified-owner") {
      const item = this.open().find(row => row.id === id);
      if (item && (item.kind === "fork" || item.kind === "delegate" || item.kind === "job-wake"))
        this.recoveryStopped?.(item.kind, item.agentId, id);
    }
    const ending = this.settling([id]);
    this.append({ event: "dropped", id, why, at: now.toISOString() });
    this.forks?.settled(id, "dropped", why, now);
    this.maybeCompact();
    for (const item of ending) this.settled.notify(item);
  }

  /**
   * Settles the delegated job with this id, if one is open. Called wherever the host observes
   * the job's end — the `Jobs` tool, the MCP face's lease renewal, the startup sweep — so the
   * first observer commits and the rest find nothing open. Returns whether one was.
   */
  commitDelegate(jobId: string, how: CommitHow, note: CommitNote = {}, now = new Date()): boolean {
    const open = this.open().find(work => work.kind === "delegate" && work.child === jobId);
    if (open === undefined) return false;
    this.commit([{ id: open.id, how, ...note }], now);
    return true;
  }

  /**
   * The engine a delegated job ran, from its record whether still open or already settled, so a
   * later reader can still read that engine's report. Gone once the file is compacted.
   */
  engineOf(jobId: string): string | undefined {
    for (const record of this.read()) {
      if (record.event === "prepared" && record.kind === "delegate" && record.child === jobId) {
        return typeof record.data?.engine === "string" ? record.data.engine : undefined;
      }
    }
    return undefined;
  }

  /** Forks prepared and never settled, oldest first. */
  resourceAllowed: (id: string) => boolean = () => true;
  open(): OpenFork[] {
    const open = new Map<string, OpenFork>();
    for (const record of this.read()) {
      if (record.event === "prepared") {
        open.set(record.id, {
          id: record.id,
          kind: record.kind ?? "fork",
          agentId: record.agentId,
          parent: record.parent,
          child: record.child,
          brief: record.brief,
          at: record.at,
          admitted: false,
          background: record.data?.background === true,
          resumes: 0,
          ...(record.workId !== undefined ? {workId: record.workId} : {}), ...(record.delegation !== undefined ? {delegation: record.delegation} : {}),
          ...(record.data !== undefined ? { data: record.data } : {}),
        });
      } else if (record.event === "admitted") {
        const fork = open.get(record.id);
        if (fork !== undefined) {
          fork.admitted = true;
          if (record.inboxSeq !== undefined) fork.inboxSeq = record.inboxSeq;
        }
      } else if (record.event === "noted") {
        const fork = open.get(record.id);
        if (fork !== undefined) fork.data = { ...fork.data, ...record.data };
      } else if (record.event === "detached" || record.event === "resumed") {
        const fork = open.get(record.id);
        if (fork !== undefined && record.event === "detached") fork.background = true;
        else if (fork !== undefined) fork.resumes += 1;
      } else {
        open.delete(record.id);
      }
    }
    return [...open.values()].filter(row => this.resourceAllowed(row.id));
  }

  /** The background forks the last sweep left running, for the host to continue once the inbox has replayed. */
  resumable: OpenFork[] = [];

  /**
   * Settles every open fork after a restart (docs/32 §1).
   *
   * Runs before the inbox replays and before interrupted turns are resumed. Two rules from the
   * implementation review, both fail-closed: what is cancelled does not depend on this file —
   * *every* unstarted admission in a `fork/*` conversation is dropped and *every* interrupted
   * `fork/*` turn is ended, ledger or no ledger, unless a record here says that fork goes on;
   * and the parent is told *before* the record is settled, so a crash in between costs a
   * repeated note (deduplicated by tag) rather than a lost one.
   *
   * A fork joined inside its parent's turn is dropped: the turn that was waiting for it was
   * interrupted too, is resumed with this note in front of it, and decides whether to fork again.
   * A background fork has nobody waiting, so it goes on — its queued brief and its interrupted
   * turn are left for the replay and for `resumable` — or, when it cannot, it ends as `partial`
   * with what it had (INV-2644).
   */
  async sweep(deps: SweepDeps, now = new Date()): Promise<OpenFork[]> {
    const kept = new Map<string, OpenFork>();
    const refused = new Map<string, string>();
    for (const fork of this.open()) {
      if (fork.kind !== "fork" || inheritedRoutine(fork) || !recordedParent(fork.data?.scope, fork.agentId, fork.parent) || !fork.background || deps.refusal === undefined) continue;
      if (!deps.agentExists(fork.agentId) || deps.noteQueued(fork.agentId, fork.parent, fork.id)) continue;
      const why = deps.refusal(fork);
      if (why === undefined) kept.set(fork.child, fork);
      else refused.set(fork.id, why);
    }
    const keep = (conversation: string): boolean => kept.has(conversation);
    deps.dropForkAdmissions(keep);
    deps.endForkTurns("dropped-fork", keep);
    this.resumable = [];
    const dropped: OpenFork[] = [];
    for (const fork of this.open()) {
      // Effect records outlive a restart on purpose; effects.ts recovers them.
      if (!isForkLedgerKind(fork.kind)) continue;
      if (inheritedRoutine(fork)) {
        // Keep its evidence, but no continuation or partial-result wake into a later window.
        this.dropped(fork.id, "restart", now);
        dropped.push(fork);
        continue;
      }
      if (!recordedParent(fork.data?.scope, fork.agentId, fork.parent)) {
        this.dropped(fork.id, "unverified-owner", now);
        dropped.push(fork);
        continue;
      }
      const tag = forkTag(fork.id);
      const exists = deps.agentExists(fork.agentId);
      if (fork.kind === "delegate") {
        // A delegated job outlives the host: boxd runs it, and boxd now says what became
        // of it (docs/32 slice two). Running stays open; exited is committed; interrupted or
        // gone is dropped, with the log's path so the parent can read what it left.
        // A session (docs/81) is not a job the box lists; the host reattaches or settles it
        // itself (acp-delegate.ts reattach), so the job sweep leaves it alone.
        // An opening/sending acknowledgement can be lost while ACP keeps running.
        // Retain that unknown admission for session cleanup; jobs() cannot disprove it.
        if (fork.data?.mode === "session" || fork.data?.mode === "opening-session") continue;
        const status = await deps.jobStatus(fork.agentId, fork.child);
        if (status === undefined) continue;
        if (status.running) continue;
        if (status.interrupted !== true && status.exit_code !== undefined) {
          if (deps.settleExited !== undefined) {
            await deps.settleExited(fork, status);
            continue;
          }
          const judged = judgeDelegate({ exitCode: status.exit_code, report: undefined });
          this.commit([{ id: fork.id, how: judged.outcome, why: judged.why }], now);
          continue;
        }
        if (exists) {
          const admitted = deps.deliver(
            fork.agentId,
            `${tag} A job you delegated (${fork.child}, brief: "${fork.brief}") ` +
              (status.interrupted === true
                ? `was interrupted by a restart of the box daemon; its exit was never seen`
                : `is gone from the box`) +
              `. ` +
              (status.log_path !== undefined ? `Its log is at ${status.log_path} — read_file it. ` : "") +
              `Anything it did is an attempt, not a result; nothing was re-run.`,
            fork.parent, fork.workId, fork.id, fork.delegation
          );
          if (!admitted) continue;
        }
        this.dropped(fork.id, "restart", now);
        dropped.push(fork);
        continue;
      }
      // A late result that reached the parent's inbox before the process died is delivered
      // work, not dropped work: the note is already queued, and it says so.
      if (exists && deps.noteQueued(fork.agentId, fork.parent, fork.id)) {
        this.commit([{ id: fork.id, how: "late" }], now);
        continue;
      }
      if (kept.get(fork.child)?.id === fork.id) {
        this.append({ event: "resumed", id: fork.id, at: now.toISOString() });
        this.resumable.push({ ...fork, resumes: fork.resumes + 1 });
        continue;
      }
      const why = refused.get(fork.id);
      if (why !== undefined) {
        // Told first, settled after, like every other end: a note that was not admitted leaves it open.
        if (deps.fail?.(fork, why) === true) this.commit([{ id: fork.id, how: "partial", why }], now);
        continue;
      }
      if (exists) {
        const last = fork.admitted ? deps.lastWordsOf(fork.agentId, fork.child) : undefined;
        const admitted = deps.deliver(
          fork.agentId,
          `${tag} A fork you started was dropped by a restart before its findings reached you` +
            (fork.admitted ? "" : " (it may never have been admitted)") +
            `. Its brief began: "${fork.brief}". ` +
            (last !== undefined && last.trim() !== ""
              ? `Its last words: "${last.replace(/\s+/g, " ").trim().slice(0, 300)}". `
              : "It had said nothing yet. ") +
            `Anything it did is an attempt, not a result; nothing was re-run. Decide whether the piece still needs doing.`,
          fork.parent, fork.workId, fork.id, fork.delegation
        );
        // A note that could not be admitted leaves the record open, so the next start tries
        // again — the one case where staying open is right.
        if (!admitted) continue;
      }
      this.dropped(fork.id, fork.admitted ? "restart" : "unrecorded", now);
      dropped.push(fork);
    }
    return dropped;
  }

  /**
   * Whether the ledger file exists but cannot be read. The sweep is fail-closed without it —
   * it cancels every fork admission regardless — but the operator should know the record of
   * *which* forks those were is gone.
   */
  unreadable(): string | undefined {
    if (this.path === undefined || !existsSync(this.path)) return undefined;
    try {
      readFileSync(this.path, "utf8");
      return undefined;
    } catch (error) {
      return error instanceof Error ? error.message : String(error);
    }
  }

  private append(record: AdmittedRecord | CommittedRecord | DroppedRecord | MarkRecord): void {
    if (this.path === undefined) return;
    try {
      mkdirSync(dirname(this.path), { recursive: true });
      appendLine(this.path, JSON.stringify(record));
      this.lines += 1;
    } catch (error) {
      // After `prepared`, a lost settle line costs one spurious "dropped" note on the next
      // start — the parent is told about a fork it already received. Loud, and survivable.
      const detail = error instanceof Error ? error.message : String(error);
      this.onWarn(`pending-work: cannot write ${this.path} (${detail})`);
    }
  }

  private read(): Record_[] {
    if (this.path === undefined || !existsSync(this.path)) return [];
    try {
      const records: Record_[] = [];
      let lines = 0;
      for (const line of readFileSync(this.path, "utf8").split("\n")) {
        if (line.trim() === "") continue;
        lines += 1;
        try {
          const record = JSON.parse(line) as Record_;
          if (typeof record?.id === "string" && typeof record.event === "string") records.push(record);
        } catch {
          // A torn last line: at most one settle is lost, which the next sweep repairs loudly.
        }
      }
      this.lines = lines;
      return records;
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      this.onWarn(`pending-work: cannot read ${this.path} (${detail})`);
      return [];
    }
  }

  private maybeCompact(): void {
    if (this.path === undefined || this.lines <= COMPACT_AT || this.open().length > 0) return;
    try {
      const temp = `${this.path}.${process.pid}.tmp`;
      writeFileSync(temp, "", "utf8");
      renameSync(temp, this.path);
      this.lines = 0;
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      this.onWarn(`pending-work: cannot compact ${this.path} (${detail})`);
    }
  }
}
