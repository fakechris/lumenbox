/**
 * What this computer's tools share (INV-2394): how a refusal reads, the gate asked once, and how a
 * path from the agent is taken.
 */

import { basename, dirname, isAbsolute, resolve } from "node:path";
import type { BoxClient } from "../box/client.ts";
import type { LocalVerdict } from "./local-access.ts";
import type { LocalAsk } from "./local-consent.ts";
import type { LocalReach } from "./local-reach.ts";
import { toolGateRequest } from "./run-later-gate.ts";
import type { ToolContext, ToolOutcome } from "./tools.ts";

export function refusedOutcome(verdict: Extract<LocalVerdict, { ok: false }>): ToolOutcome {
  const next = verdict.code === "outside"
    ? " To ask them, use local_files action ask and say why; do not try another way."
    : verdict.code === "routine" ? " Tell the person in the run's result; they can run it now in the conversation." : "";
  return { text: `Refused: ${verdict.reason}${next}`, isError: true, outcome: "refused" };
}

/** The gate, asked once, with what this computer's check decided. */
export function localGate(context: ToolContext, tool: string, input: Record<string, unknown>, local?: LocalAsk): ToolOutcome | undefined {
  if (context.policy === undefined) {
    return local === undefined ? undefined : { text: "Refused: this needs a person's approval, and there is no one here to give it.", isError: true, outcome: "refused" };
  }
  const decision = context.policy.check({ ...toolGateRequest(tool, input, context), ...(local !== undefined ? { local } : {}) });
  if (decision.allow) return undefined;
  return { text: decision.reason, isError: true, ...(decision.approval !== undefined ? { approval: { id: decision.approval.id } } : {}) };
}

/** An absolute path, or undefined: a relative one would be relative to nothing the person chose. */
export function absolute(value: unknown): string | undefined {
  return typeof value === "string" && isAbsolute(value.trim()) ? resolve(value.trim()) : undefined;
}

export function daemonOf(reach: LocalReach): BoxClient | ToolOutcome {
  return reach.daemon() ?? { text: "Refused: this computer is not online — the LumenBox app there is closed, or not running agents' work right now.", isError: true, outcome: "refused" };
}

/** The file name a path ends in, for a destination that names a folder. */
export function leaf(path: string): string {
  return basename(path) || basename(dirname(path));
}
