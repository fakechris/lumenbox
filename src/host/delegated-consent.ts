/**
 * A delegated engine asks whether it may call a tool; the answer is a person's, through the
 * policy gate — the one place consent lives (docs/33, docs/81).
 *
 * Two engines ask the same question in two shapes: Claude Code through the MCP face's
 * `permission` tool, an ACP engine through `session/request_permission`. The waiting is the
 * same and is here once: check the gate; if it wants a person, wait for that approval to end.
 * How it ended is the gate's settlement for that approval (INV-2849): allowed, and the call is
 * made again on this wait; refused, expired or withdrawn, and the engine is told which — time
 * is never reported as a person, and no second request is opened to find out.
 */
import { unallowedWords, unreachable } from "./approval-ending.ts";
import { outcomeOf } from "./approval-waiter.ts";
import { mapEngineTool, PERMISSION_POLL_MS, PERMISSION_WAIT_MS } from "./mcp-face.ts";
import type { PolicyGate } from "./policy.ts";

export interface DelegatedConsentRequest {
  returnTo?: import("../agents/work-attention.ts").WorkReturn; askedIn?: string;
  agentId: string;
  agentName: string;
  jobId?: string;
  /** The engine's own name for the tool; mapped onto the gate's where it has rules. */
  engineTool: string;
  input: Record<string, unknown>;
}

export interface DelegatedConsentOptions {
  cancelled?: () => boolean;
  now?: () => number;
  pollMs?: number;
  waitMs?: number;
  log?: (line: string) => void;
  /** Who an approval this wait ends is signed by. */
  by?: string;
}

export type DelegatedConsent =
  | { allow: true }
  | { allow: false; reason: string; timedOut?: boolean; asked?: boolean };

export async function awaitDelegatedConsent(
  policy: PolicyGate | undefined,
  request: DelegatedConsentRequest,
  options: DelegatedConsentOptions = {}
): Promise<DelegatedConsent> {
  if (options.cancelled?.()) return {allow:false,reason:"Work cancelled"};
  if (policy === undefined) return { allow: false, reason: "Delegated permission checks are unavailable. Restore the host policy service before retrying." };
  if (!request.engineTool.trim()) return { allow: false, reason: "The engine did not identify the operation. Supply a structured tool name." };
  const tool = mapEngineTool(request.engineTool, request.input);
  const now = options.now ?? (() => Date.now());
  const ask = (waited?: ReturnType<PolicyGate["settlements"]["wait"]>) =>
    policy.check({
      kind: "tool", ...(request.returnTo ? {returnTo:request.returnTo} : {}), ...(request.askedIn !== undefined ? { askedIn: request.askedIn } : {}),
      agentId: request.agentId,
      agentName: request.agentName,
      tool,
      input: request.input,
      delegated: { ...(request.jobId !== undefined ? { jobId: request.jobId } : {}), ask: true },
      ...(waited !== undefined ? { waited } : {}),
    });
  const first = ask();
  if (first.allow) return { allow: true };
  if (first.approval === undefined) return { allow: false, reason: first.reason };
  const waitingFor = first.approval.id;
  const by = options.by ?? "delegated-consent";
  const wait = policy.settlements.wait(first.approval);
  const unanswered: DelegatedConsent = { allow: false, reason: "Nobody answered the request for consent in time; the call is not made.", timedOut: true, asked: true };
  options.log?.(`${request.jobId ?? request.agentName}: waiting for a person on ${request.engineTool} (${waitingFor})`);
  try {
    const outcome = await outcomeOf(wait, { waitMs: options.waitMs ?? PERMISSION_WAIT_MS, pollMs: options.pollMs ?? PERMISSION_POLL_MS, cancelled: () => options.cancelled?.() === true, now });
    switch (outcome.how) {
      case "cancelled":
        policy.end(waitingFor, { how: "withdrawn", why: "work-cancelled", by: options.by ?? "work-control", reason: "Work cancelled" });
        return { allow: false, reason: "Work cancelled" };
      case "timed-out":
        // Ended, not left pending: the call it was about is not being made, and a question a
        // person answers later would grant nothing anyone is waiting for.
        policy.end(waitingFor, { how: "expired", by, reason: "nobody answered in time; the delegated call was not made" });
        return unanswered;
      case "allowed": {
        const before = new Set(policy.pending().map(pending => pending.id));
        const again = ask(wait);
        if (again.allow) return { allow: true };
        // A request this repeat opened is for a call that is not being made: taken back, so no card is left for it.
        if (again.approval !== undefined && !before.has(again.approval.id)) policy.end(again.approval.id, { how: "withdrawn", why: "wait-failed", by, reason: "the delegated call it was for is not being made" });
        return { allow: false, reason: `It was allowed, but the gate did not let the call through: ${again.reason}`, asked: true };
      }
      case "refused":
        return { allow: false, reason: "A person refused this call.", asked: true };
      case "expired":
        return unanswered;
      case "withdrawn":
        return { allow: false, reason: `The request for consent ended with no answer: ${unallowedWords(outcome)}. The call is not made.`, asked: true };
      default:
        return unreachable(outcome);
    }
  } finally {
    wait.leave();
  }
}
