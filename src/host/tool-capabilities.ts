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

/** Explain a refusal without asking the blocked tool to execute. */
export function unavailableMessage(target: string, tool: string, box: boolean, hostRunner: boolean): string {
  if (tool === SILENCE_TOOL) return "This turn cannot end silently because someone is waiting on a reply.";
  if (target === "RunOnHost" && !hostRunner) return HOST_EXECUTION_UNAVAILABLE;
  if (needsComputer(target) && !box) return "The box is not running. Restore it before retrying this operation.";
  if (tool === "UseMcpTool") return "This external tool is unavailable in the current execution context.";
  return "This tool is unavailable in the current execution context.";
}
