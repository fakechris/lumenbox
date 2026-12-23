/** Resource requirements follow the actual tool definitions, rather than a second name list. */
import { buildTools, DESKTOP_TOOLS, HOST_EXECUTION_UNAVAILABLE, SILENCE_TOOL } from "./tools.ts";
let computerTools: ReadonlySet<string> | undefined;
export function needsComputer(name: string): boolean {
  if (!computerTools) {
    const without = new Set(buildTools(false, true, undefined, false, false).map(tool => tool.name));
    computerTools = new Set([...DESKTOP_TOOLS, ...buildTools(true, true, undefined, true, true).filter(tool => !without.has(tool.name)).map(tool => tool.name)]);
  }
  return computerTools.has(name);
}

/**
 * Which limit kept a tool from this turn, as the place that applied it knows it (INV-3472): the run was started with a
 * set of tools and this is not one (the turn holds the set, not which rule shaped it, so the sentence names both rules a
 * routine has); an unattended run that declares none is not given it; a fork was started without it; or it
 * is simply not on this turn's list. Facts the turn holds when it refuses, never worked out afterwards.
 */
export type NotOffered = "routine-scope" | "unattended" | "fork" | "turn";

// What the host knows: this refusal took nothing else away. Whether the other tools work is not its to promise.
const ONLY_THIS = "This refusal applies only to this call. It does not revoke access to other tools.";
const NOT_OFFERED: Record<NotOffered, (target: string) => string> = {
  "routine-scope": target => `${target} is outside the tools this run was started with (a routine's \`allowed-tools\`, less what \`handling: read-only\` leaves out). ${ONLY_THIS}`,
  unattended: target => `${target} is not given to an unattended run that declares no tools. ${ONLY_THIS}`,
  fork: target => `${target} is not offered to this fork: it was started without it. ${ONLY_THIS}`,
  turn: target => `${target} is not among the tools offered in this turn. ${ONLY_THIS}`,
};

/** What a parent is told a fork was refused, from the host's record of it: the same four limits, in a few words. */
export const FENCE_WORDS: Record<NotOffered | "read-only" | "withheld", string> = {
  "routine-scope": "outside the tools the run was started with", unattended: "not given to an unattended run", fork: "not offered to this fork",
  turn: "not offered in that turn", "read-only": "not available in a read-only fork", withheld: "not available in any fork",
};

/** Explain a refusal without asking the blocked tool to execute. `why` is the limit, where the caller knows which one it was. */
export function unavailableMessage(target: string, tool: string, box: boolean, hostRunner: boolean, why?: NotOffered): string {
  if (tool === SILENCE_TOOL) return "This turn cannot end silently because someone is waiting on a reply.";
  if (target === "RunOnHost" && !hostRunner) return HOST_EXECUTION_UNAVAILABLE;
  if (needsComputer(target) && !box) return "The box is not running. Restore it before retrying this operation.";
  if (tool === "UseMcpTool") return "This external tool is unavailable in the current execution context.";
  return why === undefined ? "This tool is unavailable in the current execution context." : NOT_OFFERED[why](target);
}
