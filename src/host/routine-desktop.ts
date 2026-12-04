/**
 * A routine and its agent's desktop (INV-2684, docs/117 §3.6).
 *
 * An agent has one desktop. Its main conversation is offered it; a conversation beside the main one is not, because the
 * two run at the same time and one screen cannot be driven by both. A routine runs in a conversation of its own
 * (routine-session.ts), so it has no desktop — unless its file says it needs one, the way a routine says what it needs
 * of anything: `allowed-tools:` (INV-691). A routine whose declared tools name a desktop tool is offered the desktop in
 * its own conversation, and only the tools it named.
 *
 * Because the screen is one, a routine that declares it takes it for the whole run and nothing else drives it meanwhile
 * (box/display-lease.ts holds who has it, for every claimant):
 *
 *   - it does not start while another of its agent's conversations has the desktop — a person's turn in the main
 *     conversation that is using it, or another routine that declared it. That window is skipped through the same
 *     door as any other busy window (routine-start.ts), so it is on the run list and a standing skip is told;
 *   - while it runs, a desktop call from the main conversation is refused with who has the screen, and works again
 *     once the run is over.
 *
 * A routine that ran in the main conversation before routines had their own had the desktop without saying so. It is
 * told once what changed and what to write — in its next run's opening and on the list of what went wrong, closed as
 * written — instead of finding the tools gone.
 */

import { MAIN_CONVERSATION } from "../agents/registry.ts";
import type { DisplayLease } from "../box/display-lease.ts";
import { declaresDesktop } from "./desktop-tools.ts";
import type { ExceptionLedger, Failure } from "./exceptions.ts";
import type { RoutineReason, RunRecord } from "./routine-runs.ts";
import { isRoutineConversation } from "./routine-session.ts";
import { heartbeatAgentOf } from "./standing.ts";

/**
 * The tools a turn is narrowed to: what every message that opened it declared, when each came from a routine that
 * declared its tools. A person's message carries no scope, so a turn a person drives is never narrowed, and two
 * routines batched into one turn get only what both named.
 */
export function routineScopeOf(inbound: readonly { toolScope?: readonly string[] }[]): readonly string[] | undefined {
  if (!inbound.every(message => message.toolScope !== undefined)) return undefined;
  return inbound.map(message => message.toolScope!).reduce((kept, scope) => kept.filter(name => scope.includes(name)));
}

/** Whether a conversation may be offered its agent's desktop: the main one, or a routine's whose turn declared it. */
export const desktopIn = (conversation: string, scope: readonly string[] | undefined): boolean =>
  conversation === MAIN_CONVERSATION || (isRoutineConversation(conversation) && declaresDesktop(scope));

const holderWords = (conversation: string): string => (conversation === MAIN_CONVERSATION ? "the main conversation" : `"${conversation}"`);

/** Why a routine that declares the desktop cannot start in `conversation` now: another of its agent's conversations has the screen. */
export function desktopBusy(display: Pick<DisplayLease, "seatOf"> | undefined, agentId: string, conversation: string, tools: readonly string[] | undefined): RoutineReason | undefined {
  const holder = declaresDesktop(tools) ? display?.seatOf(agentId) : undefined;
  if (holder === undefined || holder === conversation) return undefined;
  return { code: "desktop_in_use", text: `its agent's desktop is in use by ${holderWords(holder)}, and this routine drives it too; it runs at its next window` };
}

/**
 * The desktop for one run: taken before the run's first turn and given back when `over` is called. `elsewhere` is why
 * it could not be taken — the run does not start. A routine that does not declare the desktop takes nothing.
 */
export function desktopForRun(display: Pick<DisplayLease, "reserve" | "vacate"> | undefined, agentId: string, conversation: string, tools: readonly string[] | undefined): { elsewhere?: string; over: () => void } {
  if (display === undefined || !isRoutineConversation(conversation) || !declaresDesktop(tools)) return { over: () => {} };
  const holder = display.reserve(agentId, conversation);
  if (holder !== undefined) return { elsewhere: `its agent's desktop is in use by ${holderWords(holder)}`, over: () => {} };
  return { over: () => display.vacate(agentId, conversation) };
}

/** Whether a routine ran in the main conversation — where the desktop was offered — before routines had a conversation of their own. */
export const ranInMain = (records: readonly RunRecord[], slug: string): boolean =>
  records.some(record => record.slug === slug && record.event === "started" && record.conversation === undefined && record.deliver === undefined);

/** What to write, wherever it is said. */
const TO_DECLARE = "`allowed-tools:` in its file must name the desktop tools it uses (`computer`, the `browser_…` tools) beside every other tool it uses";

/**
 * What a routine's run is told, once, when the routine used to run where the desktop was offered and does not declare
 * it: empty otherwise and ever after. The same thing goes on the list of what went wrong as one closed line. A
 * heartbeat has no file to write the line in, and an agent with no desktop lost nothing.
 */
export function desktopLostNote(deps: { exceptions: Pick<ExceptionLedger, "has" | "failed" | "dismiss">; hasDesktop: (agent: string) => boolean }) {
  return (skill: { slug: string; name: string; allowedTools?: readonly string[] }, agent: string, inMainBefore: boolean): string => {
    if (!inMainBefore || declaresDesktop(skill.allowedTools) || heartbeatAgentOf(skill.slug) !== undefined || !deps.hasDesktop(agent)) return "";
    const line: Failure = {
      kind: "routine", subject: skill.slug, agent, notice: true,
      reason: `Routine ${skill.name} no longer has the desktop: it runs in its own conversation now, and a routine is offered the desktop only when it declares it. If it needs the screen, ${TO_DECLARE}.`,
    };
    try {
      if (deps.exceptions.has(line)) return "";
      deps.exceptions.dismiss(deps.exceptions.failed(line).id, "host");
    } catch (failure) {
      console.error(`[exceptions] ${failure instanceof Error ? failure.message : String(failure)}`); // bookkeeping never stops a routine
      return "";
    }
    return "\n\n[host] This routine used to run in your main conversation, where the desktop was offered. It runs in its own conversation now, without it: " +
      `a routine is offered the desktop only when it declares it. If this work needs the screen, ${TO_DECLARE} — write that, or tell the person; ` +
      "otherwise carry on without it. This is said once.";
  };
}
