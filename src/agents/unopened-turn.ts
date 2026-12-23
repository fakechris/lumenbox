/**
 * A turn that ended without closing itself — it threw while opening, or returned before it opened — never reached the
 * place that settles its request (turn.ts `finish`). Nothing runs the request now, so its record says so at the bus's one
 * exit, the way a restart reads a request the process stopped under, with why (INV-3423).
 *
 * A request still `running` after its own turn ended is the fact read here: a turn that closed itself always settles it
 * to something else (request-settlement.ts never answers "running").
 */
import type { TurnOutcome } from "./turn-outcome.ts";
import type { WorkAttention, WorkStamp } from "./work-attention.ts";

export function settleLeftRunning(attention: WorkAttention | undefined, agentId: string, stamp: WorkStamp | undefined, outcome: TurnOutcome): void {
  if (attention === undefined || stamp === undefined || stamp.owner !== agentId || !attention.valid(stamp, agentId)) return;
  if (attention.byId(stamp.id)?.status !== "running") return;
  const why = outcome.how === "failed" ? `the turn could not start: ${outcome.error}` : outcome.how === "not_started" ? outcome.reason : `the turn ended as ${outcome.how} before it settled this request`;
  attention.settle(stamp, "waiting", why.slice(0, 300), "interrupted");
}
