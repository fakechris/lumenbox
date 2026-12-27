import { observation } from "./cache-stamp.ts";
import { PrefixHistory, type PrefixReport } from "./cache-prefix.ts";
import type Anthropic from "@anthropic-ai/sdk";
import { classifyFailure } from "./transient.ts";
import { visibleReads, type Access, type ResultRead, type CallLinks } from "./model-links.ts";
import type { TurnCause } from "./turn-cause.ts";
import type { ModelContext } from "./model-context.ts";
import { ModelCaptures } from "./model-capture.ts";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, renameSync, statSync } from "node:fs";
import { dirname } from "node:path";
import { appendLine, readRecords, type LedgerKind } from "./jsonl.ts";
import { CallHistory } from "./call-history.ts";
import { DetailArchive, detailBytes, detailDays } from "./detail-archive.ts";
import type { traceAttempts, Tracer } from "./trace.ts";

export const LEDGER_KIND: LedgerKind = "feed";
type Attempt = ReturnType<ReturnType<typeof traceAttempts>>;
type Identity = {
  context?: ModelContext; links?: CallLinks; cause?: TurnCause;
  agentId: string; turnId: string; executionId: string; conversation: string; workId: string;
  continuation: number; round: number; attempt: number; provider: string; model: string;
};
type Purpose = "summarize" | "brief" | "select" | "review" | "pitfall";
type Scope = Pick<Identity, "agentId" | "conversation"> & { turnId?: string; workId?: string; executionId?: string };
export type Aside = Scope & { calls?: ModelCalls };
type Auxiliary = Scope & { turnId: string; purpose: Purpose; model: string; provider: string };
/**
 * One model call of a delegated engine, as the relay saw it pass (INV-3590): which engine, which job of it, and which call of
 * that job. It is no turn's own call, so a turn's list leaves it out; `turnId` is the turn that started the job.
 */
type Engine = Scope & { turnId: string; engine: string; job?: string; round: number; model: string; provider: string };
type Start = (Identity & { purpose?: never } | Auxiliary & Partial<Identity> | Engine & Partial<Identity> & { purpose?: never }) & { id: string; at: number; engine?: string; job?: string };
type Metrics = {
  prefix?: PrefixReport;
  status: "completed" | "failed" | "cancelled" | "timeout";
  failure?: string; responseModel?: string; stop?: string | null;
  firstTextMs?: number; durationMs: number;
  input?: number; output?: number; cacheRead?: number; cacheWrite?: number;
};
type End = { id: string; result: Metrics };
type Read = { id: string; read: ResultRead };
/**
 * One tool call of the model call that asked for it (INV-3405): a row when it starts, one when it ends.
 * A call with no end is unknown, not zero: it is still running, or the host went down under it.
 */
interface ToolCall {
  use: string;
  /** Absent when the model named something it was not offered: that is its text, not a tool. */
  name?: string;
  at?: number;
  status?: string;
  /** From start to result, the checks before it included and the time below left out. */
  ms?: number;
  /**
   * For a tool an engine ran itself: the most it can have taken, from the end of the answer that asked for it to the arrival
   * of the request that carried its result. Nobody measured the tool, so this is a ceiling and never added up as a duration.
   */
  atMostMs?: number;
  /** Time the call stood still for a person's answer while it ran. */
  waitedMs?: number;
  /** The result as the model gets it. */
  chars?: number; images?: number;
  /** The approval the call ended on instead of running. How that ended is its own row. */
  approval?: string;
}
type Tool = { id: string; tool: ToolCall };
type Answer = { how: string; waitedMs: number };
type Row = Start | End | Read | Tool | { approval: string; answer: Answer };

const placeKey = (agentId: string, conversation: string) => `${agentId}\u0000${conversation}`;

// An observation never admits or resumes work. A missing end is unknown, including after a crash.
export class ModelCalls {
  private readonly prefixes = new PrefixHistory();
  readonly captures = new ModelCaptures();
  // A failed write has a known owner even when it was the first row of the call.
  private readonly gaps = new Set<string>();
  /** What rotation took off this record, added up (docs/136). */
  readonly history: CallHistory;
  /** After sums could not be kept: the size at which that is tried again. */
  private rotateAt: number;
  /** The files rotation set aside, kept as single calls for a time (detail-archive.ts). */
  private readonly detail: DetailArchive;
  constructor(private readonly path: string, private readonly limit = 2 * 1024 * 1024, private readonly now: () => number = Date.now) {
    this.history = new CallHistory(path + ".history.jsonl");
    this.detail = new DetailArchive(path + ".detail", 0.5, now);
    this.rotateAt = limit;
  }

  /**
   * The older file, already added up, becomes a piece of the detail kept. Beside it goes the list of conversations it has
   * calls of, so reading one turn opens the pieces that hold it and not every piece.
   */
  private shelve(older: string): void {
    if (!existsSync(older)) return;
    if (detailDays() <= 0 || detailBytes() <= 0) return; // none kept: the next rotation writes over it, as before
    let newest = 0;
    const keys = new Set<string>();
    for (const row of readRecords<Row>(older, () => {})) {
      if (!row || typeof row !== "object" || !("agentId" in row) || typeof row.at !== "number") continue;
      keys.add(placeKey(row.agentId, row.conversation));
      newest = Math.max(newest, row.at);
    }
    this.detail.adopt(newest || this.now(), randomUUID().slice(0, 8), older, [...keys]);
    this.detail.prune();
  }

  /** Which conversations a piece has calls of. The piece never changes, so its list is worked out once. */
  private readonly keysOf = new Map<string, Set<string>>();
  private holds(piece: string, key: string): boolean {
    let keys = this.keysOf.get(piece);
    if (!keys) {
      const listed = this.detail.keysOf(piece);
      keys = new Set(listed);
      if (!listed) try {
        for (const row of readRecords<Row>(piece, () => {})) if (row && typeof row === "object" && "agentId" in row) keys.add(placeKey(row.agentId, row.conversation));
      } catch { return true; } // cannot tell: read it
      this.keysOf.set(piece, keys);
      if (this.keysOf.size > 512) this.keysOf.delete(this.keysOf.keys().next().value!);
    }
    return keys.has(key);
  }

  /** The older file is added up before the newer one takes its place. While the sums cannot be kept nothing is dropped, and the file grows. */
  private rotate(size: number): void {
    try {
      this.history.keep(this.path + ".previous", this.path);
      this.shelve(this.path + ".previous");
      renameSync(this.path, this.path + ".previous");
      this.rotateAt = this.limit;
    } catch { this.rotateAt = size + this.limit / 4; }
  }

  private write(row: Row, owner?: Start): void {
    try {
      const line = JSON.stringify(row);
      if (Buffer.byteLength(line) > 8192) throw new RangeError("oversize index row");
      mkdirSync(dirname(this.path), { recursive: true });
      const size = statSync(this.path, { throwIfNoEntry: false })?.size ?? 0;
      if (size >= this.rotateAt) this.rotate(size);
      appendLine(this.path, line);
    } catch {
      if (!owner) return;
      this.gaps.add(JSON.stringify([owner.agentId, owner.conversation, owner.turnId]));
      if (this.gaps.size > 1024) this.gaps.delete(this.gaps.values().next().value!);
    }
  }

  start(identity: Identity | Auxiliary | Engine) {
    const start = { ...identity, id: randomUUID(), at: Date.now() };
    this.write(start, start);
    const probe = "purpose" in identity || "engine" in identity ? undefined : this.prefixes.start(identity);
    let closed = false, prefix: PrefixReport | undefined;
    return { id: start.id, get cacheObservation() { return observation(prefix, "context" in start ? start.context?.reductions : undefined); },
      observe: probe?.observe, read: (read: ResultRead) => this.write({ id: start.id, read }, start),
      tool: (tool: ToolCall) => this.write({ id: start.id, tool }, start), end: (result: Omit<Metrics, "durationMs">, textAt?: string) => {
      if (closed) return;
      closed = true;
      prefix = result.status === "completed" ? probe?.complete() : undefined;
      this.write({ id: start.id, result: { ...result, ...(prefix && { prefix }), durationMs: Math.max(0, Date.now() - start.at),
        ...(textAt ? { firstTextMs: Math.max(0, Date.parse(textAt) - start.at) } : {}) } }, start);
    } };
  }

  /** A person's answer, or its absence, to the approval a tool call ended on. */
  answered(approval: { id: string; requestedAt: string }, how: string) {
    this.write({ approval: approval.id, answer: { how, waitedMs: Math.max(0, Date.now() - Date.parse(approval.requestedAt)) } });
  }

  /** Every call this record still speaks for, added up. `damaged`: a row could not be written or read, so there may have been more. */
  sums() {
    const { damaged, ...all } = this.history.everything(this.path + ".previous", this.path);
    return { ...all, damaged: damaged || this.gaps.size > 0 };
  }

  /** The calls of one turn, or of the whole conversation when no turn is named; or, with `job`, the calls an engine made in that job, which no turn's list has. */
  read(agentId: string, conversation: string, turnId: string | undefined, reader?: { principal?: string }, access?: Access, job?: string) {
    const rows = new Map<string, Start & { result?: Metrics; reads?: ResultRead[]; tools?: Map<string, ToolCall> }>();
    const answers = new Map<string, Answer>();
    const lost = (one: string) => { const [agent, thread] = JSON.parse(one) as string[]; return agent === agentId && thread === conversation; };
    let partial = turnId === undefined ? [...this.gaps].some(lost) : this.gaps.has(JSON.stringify([agentId, conversation, turnId]));
    // A call's later rows may be in the piece after the one it started in.
    const pieces = this.detail.pieces().map(piece => piece.path), key = placeKey(agentId, conversation), held = pieces.map(piece => this.holds(piece, key));
    for (const path of [...pieces.filter((_, i) => held[i] || held[i - 1]), this.path + ".previous", this.path]) {
      try {
        for (const row of readRecords<Row>(path, () => { partial = true; })) {
          if (!row || typeof row !== "object") { partial = true; continue; }
          if ("answer" in row) answers.set(row.approval, row.answer);
          else if ("tool" in row) {
            const start = rows.get(row.id);
            if (!start) continue;
            start.tools ??= new Map();
            start.tools.set(row.tool.use, { ...start.tools.get(row.tool.use), ...row.tool });
          } else if ("read" in row) {
            const start = rows.get(row.id);
            if (start) { start.reads ??= []; start.reads.push(row.read); }
          } else if ("result" in row) {
            const start = rows.get(row.id);
            if (start) start.result = row.result;
          } else {
            rows.set(row.id, row);
          }
        }
      } catch { partial = true; }
    }
    const selected = [...rows.values()].filter(row => row.agentId === agentId && row.conversation === conversation && (turnId === undefined || row.turnId === turnId)
      && (job === undefined ? row.engine === undefined : row.job === job));
    const visible = access && visibleReads(selected, access);
    const calls = selected.map(({ links, reads, tools, ...row }) => ({
      ...row,
      tools: tools && [...tools.values()].map(({ approval, ...tool }) => ({ ...tool, answer: approval === undefined ? undefined : answers.get(approval) })),
      reads: visible?.(reads), included: visible?.(links?.included),
      ...(reader ? { capture: this.captures.read(row.id, reader.principal), captureReason: this.captures.reason(row.id, reader.principal) } : {}),
    }));
    // The background results these calls were handed, by the id of what produced each. Who ran under the turn is the usage record's to say.
    return { calls, partial, receipts: [...new Set(selected.flatMap(row => row.links?.receipts ?? []))] };
  }
}

// The caller supplies the turn identity. Never guess from an active agent or the clock.
export async function observeAside(scope: Aside | undefined, purpose: Purpose,
  profile: { model: string; label: string }, run: () => Promise<Anthropic.Message>, signal?: AbortSignal) {
  if (!scope?.calls || !scope.turnId) return run();
  const { calls, turnId, agentId, conversation, executionId, workId } = scope;
  const call = calls.start({ agentId, conversation, turnId, executionId, workId, purpose, provider: profile.label, model: profile.model });
  try {
    const response = await run();
    const u = response.usage;
    call.end({ status: "completed", responseModel: response.model, stop: response.stop_reason,
      input: u?.input_tokens, output: u?.output_tokens, cacheRead: u?.cache_read_input_tokens ?? undefined,
      cacheWrite: u?.cache_creation_input_tokens ?? undefined });
    return response;
  } catch (error) {
    // The SDK can wrap both deadline and caller aborts in the same exception.
    // The combined signal retains the first reason even if both have fired.
    const abort = error instanceof Error && (error.name === "AbortError" || error.name === "APIUserAbortError" || error.name === "TimeoutError");
    if (signal?.aborted && (error === signal.reason || abort)) {
      call.end({ status: signal.reason?.name === "TimeoutError" ? "timeout" : "cancelled" });
    } else if (!signal && error instanceof Error && error.name === "AbortError") call.end({ status: "cancelled" });
    else call.end({ status: "failed", failure: classifyFailure(error) });
    throw error;
  }
}

export function startModelCall(store: ModelCalls | undefined, tracer: Tracer | undefined, attr: Attempt,
  scope: Pick<Identity, "agentId" | "workId" | "conversation" | "turnId" | "context" | "links" | "cause">, agentName: string,
  fingerprint: { stable: string; volatile: string; tools: string }, changed?: readonly string[]) {
  const call = store?.start({ ...scope, executionId: attr["agentbox.execution_id"], continuation: attr["agentbox.continuation"],
    round: attr["agentbox.round"], attempt: attr["agentbox.attempt"], provider: attr["gen_ai.system"], model: attr["gen_ai.request.model"] });
  const span = tracer?.start("chat agentbox", {
    ...attr, ...(call ? { "agentbox.call_id": call.id } : {}),
    "gen_ai.operation.name": "chat", "gen_ai.conversation.id": scope.turnId, "gen_ai.agent.name": agentName,
    ...(tracer.features.agentVersion ? { "gen_ai.agent.version": tracer.features.agentVersion } : {}),
    "agentbox.agent_id": scope.agentId, "agentbox.agent_name": agentName, "agentbox.work_id": scope.workId,
    "agentbox.turn_id": scope.turnId, "agentbox.conversation": scope.conversation,
    "agentbox.prompt.stable_hash": fingerprint.stable, "agentbox.prompt.volatile_hash": fingerprint.volatile,
    "agentbox.prompt.tools_hash": fingerprint.tools, ...(changed ? { "agentbox.prompt.changed": changed.join(",") } : {}),
  }, { traceId: scope.turnId });
  return { call, span };
}
