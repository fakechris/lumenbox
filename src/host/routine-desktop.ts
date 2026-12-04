/**
 * A routine that used to have its agent's desktop without saying so is told, once, what to write (INV-2684, docs/120).
 *
 * Before routines ran in conversations of their own (docs/117 §3.1), one that reported to no chat ran in the agent's
 * main conversation, where the desktop is offered. Now a routine has a desktop only when its file declares one
 * (borrowed-desktop.ts). Rather than finding its tools gone, such a routine is told in its next run's opening what
 * changed and what to add, and the same goes on the list of what went wrong as one closed line — said once.
 */

import { declaresDesktop } from "./desktop-tools.ts";
import type { ExceptionLedger, Failure } from "./exceptions.ts";
import type { RunRecord } from "./routine-runs.ts";
import { heartbeatAgentOf } from "./standing.ts";

/** Whether a routine ran in the main conversation — where the desktop was offered — before routines had a conversation of their own. */
export const ranInMain = (records: readonly RunRecord[], slug: string): boolean =>
  records.some(record => record.slug === slug && record.event === "started" && record.conversation === undefined && record.deliver === undefined);

/** What to write, wherever it is said. */
const TO_DECLARE =
  "`allowed-tools:` in its file must name the desktop tools it uses (`computer`, the `browser_…` tools) beside every other tool it uses; " +
  "each run then borrows a desktop of its own, with the browser logins from the agent's own desktop copied in";

/**
 * What a routine's run is told, once, when the routine used to run where the desktop was offered and does not declare
 * it: empty otherwise and ever after. A heartbeat has no file to write the line in, and an agent with no desktop lost nothing.
 */
export function desktopLostNote(deps: { exceptions: Pick<ExceptionLedger, "has" | "failed" | "dismiss">; hasDesktop: (agent: string) => boolean }) {
  return (skill: { slug: string; name: string; allowedTools?: readonly string[] }, agent: string, inMainBefore: boolean): string => {
    if (!inMainBefore || declaresDesktop(skill.allowedTools) || heartbeatAgentOf(skill.slug) !== undefined || !deps.hasDesktop(agent)) return "";
    const line: Failure = {
      kind: "routine", subject: skill.slug, agent, notice: true,
      reason: `Routine ${skill.name} no longer has the desktop: it runs in its own conversation now, and has a desktop only when its file declares one. If it needs the screen, ${TO_DECLARE}.`,
    };
    try {
      if (deps.exceptions.has(line)) return "";
      deps.exceptions.dismiss(deps.exceptions.failed(line).id, "host");
    } catch (failure) {
      console.error(`[exceptions] ${failure instanceof Error ? failure.message : String(failure)}`); // bookkeeping never stops a routine
      return "";
    }
    return "\n\n[host] This routine used to run in your main conversation, where your desktop was offered. It runs in its own conversation now, " +
      `with no desktop unless its file declares one. If this work needs the screen, ${TO_DECLARE} — write that, or tell the person; ` +
      "otherwise carry on without it. This is said once.";
  };
}
