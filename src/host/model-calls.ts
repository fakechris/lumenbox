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
  context?: ModelContext;
  agentId: string; turnId: string; executionId: string; conversation: string; workId: string;
  continuation: number; round: number; attempt: number; provider: string; model: string;
};
type Start = Identity & { id: string; at: number };
type Metrics = {
  status: "completed" | "failed" | "cancelled";
  failure?: string; responseModel?: string; stop?: string | null;
  firstTextMs?: number; durationMs: number;
  input?: number; output?: number; cacheRead?: number; cacheWrite?: number;
};
type End = { id: string; result: Metrics };
type Row = Start | End;

// An observation never admits or resumes work. A missing end is unknown, including after a crash.
export class ModelCalls {
  readonly captures = new ModelCaptures();
  private incomplete = false;
  constructor(private readonly path: string, private readonly limit = 2 * 1024 * 1024) {}

  private write(row: Row): void {
    try {
      const line = JSON.stringify(row);
      if (Buffer.byteLength(line) > 8192) { this.incomplete = true; return; }
      mkdirSync(dirname(this.path), { recursive: true });
      if ((statSync(this.path, { throwIfNoEntry: false })?.size ?? 0) >= this.limit) {
        renameSync(this.path, this.path + ".previous");
      }
      appendLine(this.path, line);
    } catch { this.incomplete = true; }
  }

  start(identity: Identity) {
    const start = { ...identity, id: randomUUID(), at: Date.now() };
    this.write(start);
    let closed = false;
    return { id: start.id, end: (result: Omit<Metrics, "durationMs">, textAt?: string) => {
      if (closed) return;
      closed = true;
      this.write({ id: start.id, result: { ...result, durationMs: Math.max(0, Date.now() - start.at),
        ...(textAt ? { firstTextMs: Math.max(0, Date.parse(textAt) - start.at) } : {}) } });
    } };
  }

  read(agentId: string, conversation: string, turnId: string, reader?: { principal?: string }) {
    const rows = new Map<string, Start & { result?: Metrics }>();
    let partial = this.incomplete;
    for (const path of [this.path + ".previous", this.path]) {
      try {
        for (const row of readRecords<Row>(path, () => { partial = true; })) {
          if (!row || typeof row !== "object") { partial = true; continue; }
          if ("result" in row) {
            const start = rows.get(row.id);
            if (start) start.result = row.result;
          } else if (row.agentId === agentId && row.conversation === conversation && row.turnId === turnId) {
            rows.set(row.id, row);
          }
        }
      } catch { partial = true; }
    }
    return { calls: [...rows.values()].map(row => reader ? { ...row, capture: this.captures.read(row.id, reader.principal) } : row), partial };
  }
}

export function startModelCall(store: ModelCalls | undefined, tracer: Tracer | undefined, attr: Attempt,
  scope: Pick<Identity, "agentId" | "workId" | "conversation" | "turnId" | "context">, agentName: string,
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
