/**
 * The tools an agent uses this computer (本机) with (INV-2394), by name: the one place the names
 * live, so the gate, the rules, the review and the phrases cannot disagree about which tool is a
 * command on the person's own machine.
 *
 * `RunOnHost` was the first such tool. It is folded into `local_run`: the old name is still
 * accepted (src/deprecations.ts, `tool/RunOnHost`), and an operator rule that names it applies to
 * `local_run` too, so a rule written about host commands keeps meaning what it meant.
 */

export const LOCAL_FILES = "local_files";
export const LOCAL_COPY = "local_copy";
export const LOCAL_RUN = "local_run";
/** The tool `local_run` replaced; still answered, never offered beside it. */
export const RUN_ON_HOST = "RunOnHost";

export const LOCAL_TOOLS: ReadonlySet<string> = new Set([LOCAL_FILES, LOCAL_COPY, LOCAL_RUN]);

/** A command on the person's own machine, by either name. */
export function isHostCommand(tool: string): boolean {
  return tool === LOCAL_RUN || tool === RUN_ON_HOST;
}

/** Whether a rule's tool list names this tool, counting the old name of a command on this computer as the new one. */
export function namesTool(listed: readonly string[], tool: string): boolean {
  return listed.includes(tool) || (tool === LOCAL_RUN && listed.includes(RUN_ON_HOST));
}
