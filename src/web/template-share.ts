import { personRoot } from "../agents/principal-root.ts";
import type { Orchestrator } from "../host/orchestrator.ts";
import type { Caller } from "./auth.ts";

/** The authorised, configured agent stages a version using the export-template skill. */
export function askForTemplate(host: Orchestrator, id: string, caller: Caller, log: (line: string) => void): string {
  const sentence = host.stagedTemplates(id).length === 0
    ? "Create a template of yourself that I can share with somebody else."
    : "Update the shared template of yourself.";
  void host.prompt(id, sentence, caller, { execution: personRoot(caller.userId) })
    .catch(error => log(`template share for ${id} failed: ${error instanceof Error ? error.message : String(error)}`));
  return sentence;
}
