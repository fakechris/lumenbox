import type Anthropic from "@anthropic-ai/sdk";
import { classifyFailure } from "./transient.ts";
import { relations, type Access, type ResultRead, type CallLinks } from "./model-links.ts";
import type { ModelContext } from "./model-context.ts";
import { ModelCaptures } from "./model-capture.ts";
import { randomUUID } from "node:crypto";
import { mkdirSync, renameSync, statSync } from "node:fs";
import { dirname } from "node:path";
import { appendLine, readRecords, type LedgerKind } from "./jsonl.ts";
import type { traceAttempts, Tracer } from "./trace.ts";

export const LEDGER_KIND: LedgerKind = "feed";
type Attempt = ReturnType<ReturnType<typeof traceAttempts>>;
type Identity = {
  context?: ModelContext; links?: CallLinks;
  agentId: string; turnId: string; executionId: string; conversation: string; workId: string;
  continuation: number; round: number; attempt: number; provider: string; model: string;
};
type Purpose = "summarize" | "brief" | "select" | "review" | "pitfall";
type Scope = Pick<Identity, "agentId" | "conversation"> & { turnId?: string; workId?: string; executionId?: string };
export type Aside = Scope & { calls?: ModelCalls };
type Auxiliary = Scope & { turnId: string; purpose: Purpose; model: string; provider: string };
type Start = (Identity & { purpose?: never } | Auxiliary & Partial<Identity>) & { id: string; at: number };
type Metrics = {
  status: "completed" | "failed" | "cancelled" | "timeout";
  failure?: string; responseModel?: string; stop?: string | null;
  firstTextMs?: number; durationMs: number;
  input?: number; output?: number; cacheRead?: number; cacheWrite?: number;
};
type End = { id: string; result: Metrics };
type Row = Start | End | { id: string; read: ResultRead };

// An observation never admits or resumes work. A missing end is unknown, including after a crash.
export class ModelCalls {
  readonly captures = new ModelCaptures();
  // A failed write has a known owner even when it was the first row of the call.
  private readonly gaps = new Set<string>();
  constructor(private readonly path: string, private readonly limit = 2 * 1024 * 1024) {}

  private write(row: Row, owner: Start): void {
    try {
      const line = JSON.stringify(row);
      if (Buffer.byteLength(line) > 8192) throw new RangeError("oversize index row");
      mkdirSync(dirname(this.path), { recursive: true });
      if ((statSync(this.path, { throwIfNoEntry: false })?.size ?? 0) >= this.limit) {
        renameSync(this.path, this.path + ".previous");
      }
      appendLine(this.path, line);
    } catch {
      this.gaps.add(JSON.stringify([owner.agentId, owner.conversation, owner.turnId]));
      if (this.gaps.size > 1024) this.gaps.delete(this.gaps.values().next().value!);
    }
  }

  start(identity: Identity | Auxiliary) {
    const start = { ...identity, id: randomUUID(), at: Date.now() };
    this.write(start, start);
    let closed = false;
    return { id: start.id, read: (read: ResultRead) => this.write({ id: start.id, read }, start), end: (result: Omit<Metrics, "durationMs">, textAt?: string) => {
      if (closed) return;
      closed = true;
      this.write({ id: start.id, result: { ...result, durationMs: Math.max(0, Date.now() - start.at),
        ...(textAt ? { firstTextMs: Math.max(0, Date.parse(textAt) - start.at) } : {}) } }, start);
    } };
  }

  read(agentId: string, conversation: string, turnId: string, reader?: { principal?: string }, access?: Access) {
    const rows = new Map<string, Start & { result?: Metrics; reads?: ResultRead[] }>();
    let partial = this.gaps.has(JSON.stringify([agentId, conversation, turnId]));
    for (const path of [this.path + ".previous", this.path]) {
      try {
        for (const row of readRecords<Row>(path, () => { partial = true; })) {
          if (!row || typeof row !== "object") { partial = true; continue; }
          if ("read" in row) {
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
    const selected = [...rows.values()].filter(row => row.agentId === agentId && row.conversation === conversation && row.turnId === turnId);
    const related = access && relations(selected, rows.values(), access);
    const calls = selected.map(({ links, reads, ...row }) => ({
      ...row, reads: related?.visible(reads), included: related?.visible(links?.included),
      ...(reader ? { capture: this.captures.read(row.id, reader.principal), captureReason: this.captures.reason(row.id, reader.principal) } : {}),
    }));
    return { calls, partial, children: related?.children, truncated: related?.truncated };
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
  scope: Pick<Identity, "agentId" | "workId" | "conversation" | "turnId" | "context" | "links">, agentName: string,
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
