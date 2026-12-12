/**
 * What a routine's turn is told when a timer or a message starts it (schedule.ts runs them).
 */

import { DOCKER_WORK } from "./box-paths.ts";
import { ROUTINE_OUTBOUND_TOOL } from "./routine-outbound.ts";
import { ROUTINE_OUTCOME_TOOL } from "./routine-outcome.ts";

/**
 * The tools the host offers a routine whatever its `allowed-tools` says (INV-2974): its notes for next time, and how it
 * reports how the run went — ReportRoutineOutcome, whose `needsHuman` is how an unattended routine asks a person for
 * help. Nothing that reaches outside: sending a business message (SendRoutineMessage) or staying silent (NothingToSay)
 * is the routine's to declare.
 */
export const ROUTINE_HOST_TOOLS: readonly string[] = ["Checkpoint", ROUTINE_OUTCOME_TOOL];

/** What a routine that declares `allowed-tools` is offered: those, and the host's own (INV-2974). */
export function routineToolScope(declared: readonly string[]): string[] {
  return [...new Set([...declared, ...ROUTINE_HOST_TOOLS])];
}

/** What a routine's run is offered, from its `allowed-tools`: `undefined` when it declares none (everything is offered). */
export function routineOffered(allowedTools: readonly string[] | undefined): string[] | undefined {
  return allowedTools === undefined ? undefined : routineToolScope(allowedTools);
}

/** Whether a run offered `offered` has `tool`; `undefined` is a routine that declared no allowed-tools, offered everything. */
const offers = (offered: readonly string[] | undefined, tool: string) => offered === undefined || offered.includes(tool);

/**
 * The prompt's words for the tools a routine may or may not have (INV-2974): a prompt names only what this run is
 * offered, so a routine is never told to call a tool it does not have.
 */
export function routinePromptLines(offered: readonly string[] | undefined): { send: string; quiet: (what: string) => string } {
  return {
    send: offers(offered, ROUTINE_OUTBOUND_TOOL)
      ? "For external messages, use SendRoutineMessage (never raw shell IM CLIs) so the host verifies grants or parks unapproved sends in Outbox. "
      : "This routine has no way to send external messages; never use raw shell IM CLIs. ",
    quiet: what => offers(offered, "NothingToSay")
      ? `If ${what}, call NothingToSay with the reason.`
      : `If ${what}, call ${ROUTINE_OUTCOME_TOOL} with outcome noop and the reason.`,
  };
}

/**
 * What a scheduled turn is told.
 *
 * The distinction it exists for: a wake with no explanation reads as a person talking, and an agent
 * that believes someone is waiting behaves differently from one doing background work — it asks
 * clarifying questions nobody will answer, and it hurries.
 */
export function triggerPrompt(
  skillName: string,
  path: string,
  described: string,
  deliver?: string,
  /** The work directory of the box it runs on (`workDir`, box-paths.ts; INV-1737). */
  work: string = DOCKER_WORK,
  deliverWhen?: "always" | "changed",
  /** What this run is offered (`routineToolScope`); `undefined` when the routine declares no allowed-tools. */
  offered?: readonly string[]
): string {
  const lines = routinePromptLines(offered);
  return [
    `[scheduled] This turn was started by a timer, not by a person. ${
      deliver === undefined
        ? "Nobody is waiting on a reply and no one will answer a question, so do the work and record the result where it can be found later."
        : "Nobody will answer a question in the delivery chat, so handle ordinary decisions yourself — but your reply is delivered to a chat where people will read it, so write it for them."
    } The rules for unattended work in your system prompt apply: the routine and its host-approved permissions are your whole authorization, and any unapproved step ` +
      "is a recommendation in your result, not an action. " + lines.send +
      (deliver && deliverWhen === "always" ? "Report every run, including a brief all-clear when nothing changed." : lines.quiet("there is nothing to do this time")),
    "",
    `You are running the **${skillName}** skill, scheduled ${described}. Read \`${path}\` and follow it.`,
    "",
    deliver === undefined
      ? `If it produces something, write it under ${work} and say the path — that is how anyone sees it. ` +
        "If it cannot run, say why in one line rather than retrying: this will come round again."
      : "Your final message is what the chat receives, so make it the thing itself — the brief, the summary, the numbers — not a report that a brief was written. " +
        `Keep routine checks backstage unless the reader needs them. Keep it short enough to read on a phone; put the long version under ${work} and name the file. Report blocked runs privately through ReportRoutineOutcome.`,
  ].join("\n");
}

/** What the run is told when a message, not a timer, started it. */
export function listenerPrompt(
  skillName: string,
  path: string,
  said: { text: string; sender: string; chatKey: string },
  offered?: readonly string[]
): string {
  return [
    `[listener] This turn was started because a message matched the **${skillName}** routine, not because ` +
      "someone addressed you. Your reply is delivered to the chat it was said in, where people will read it; " +
      "use ReportRoutineOutcome for human help, never the delivery chat. The rules for unattended work in your " +
      "system prompt apply: the routine and its host-approved permissions are your whole authorization, and any unapproved step " +
      "is a recommendation in your result, not an action.",
    "",
    `Read \`${path}\` and follow it for this message from ${said.sender} in ${said.chatKey}:`,
    "",
    said.text.slice(0, 4_000),
    "",
    `Make your final message the thing itself, short enough to read on a phone. ${routinePromptLines(offered).quiet("the routine does not actually apply to this message")}`,
  ].join("\n");
}
