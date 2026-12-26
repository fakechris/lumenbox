import type { Tracer } from "./trace.ts";

const lifetime = 15 * 60_000;
const format = /^v1:(desktop|ios|android|android-gms):([0-9a-f]{12}4[0-9a-f]{3}[89ab][0-9a-f]{15}):([0-9]{13})$/;
// Queue copies use object spread. Never put a correlation ID in the durable inbox, prompt or ledger.
const correlation = Symbol("send");
type Send = { traceId: string; expiresAt: number; platform: string; queuedAt: number };
export type SendReceipt = (queued: object) => void;

function bucket(ms: number) {
  if (ms < 0) return "unknown";
  return ms < 100 ? "<100ms" : ms < 1000 ? "<1s" : ms < 10000 ? "<10s" : ms < 60000 ? "<1m" : ">=1m";
}

function mark(tracer: Tracer, send: Send, stage: string, fields: Record<string, string>, link?: { traceId: string; spanId: string }) {
  if (Date.now() >= send.expiresAt) return;
  try {
    tracer.start("send." + stage, { "send.platform": send.platform, ...fields },
      { traceId: send.traceId, expiresAt: send.expiresAt, link }).end();
  } catch { /* Diagnostics cannot change admission or execution. */ }
}

/** Called after authorization but before either idempotency lookup, including for a cached answer. */
export function receiveSend(tracer: Tracer | undefined, headers: NodeJS.Dict<string | string[]>): SendReceipt | undefined {
  const header = headers["x-lumenbox-send-trace"];
  if (!tracer || typeof header !== "string") return;
  const match = format.exec(header);
  if (!match) return;
  const received = Date.now(), submitted = Number(match[3]);
  if (submitted > received || received - submitted >= lifetime) return;
  const send = { traceId: match[2]!, platform: match[1]!, expiresAt: submitted + lifetime, queuedAt: 0 };
  mark(tracer, send, "received", { "send.submit_to_receive": bucket(received - submitted) });
  return queued => {
    send.queuedAt = Date.now();
    if (send.queuedAt >= send.expiresAt) return;
    Object.assign(queued, { [correlation]: send });
    mark(tracer, send, "queued", { "send.admission": bucket(send.queuedAt - received) });
  };
}

/** A turn can read several sends, including steering. Count distinct executions, not rounds or retries. */
export function executionSends(tracer: Tracer | undefined, executionId: string, inbound: readonly object[]) {
  const active = new Set<Send>();
  function join(messages: readonly object[]) {
    if (!tracer) return;
    for (const message of messages) {
      const send = (message as { [correlation]?: Send })[correlation];
      if (!send || active.has(send) || Date.now() >= send.expiresAt) continue;
      active.add(send);
      mark(tracer, send, "execution", { "agentbox.execution_id": executionId, "send.queue_wait": bucket(Date.now() - send.queuedAt) });
    }
  }
  join(inbound);
  return { join, model(turn: string, span?: { spanId: string }) {
    if (!span || !tracer) return;
    for (const send of active) {
      if (Date.now() >= send.expiresAt) active.delete(send);
      else mark(tracer, send, "model", { "agentbox.execution_id": executionId }, { traceId: turn.replaceAll("-", ""), spanId: span.spanId });
    }
  } };
}
