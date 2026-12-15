/**
 * A fork child's turn, through an urgent event that took its agent's attention (INV-2643).
 *
 * An urgent event stops the background turns of its agent (event-intake.ts `raise`, the bus's
 * `supersede`). For a fork that is the same trap a pause was (fork-pause.ts): its turn call comes
 * back, the Fork tool reads what the child said, finds half an answer or none, and closes the fork
 * as if that were its report. Background work an event cut off is not finished and not lost.
 *
 * So a child whose conversation was cut off is held, not read: its record says it is waiting and on
 * what, and when the urgent work is over it is told what happened and goes on, in the same
 * conversation with what it had done. Only then does the caller read its report, once.
 *
 * What is held lives in this process. A restart settles it the way it settles every open fork
 * (pending-work.ts `sweep`), and the event that asked for the work says so to whoever asked.
 */

import { childAdmission } from "./child-scope.ts";
import type { ToolContext } from "./tools.ts";

/** What a child reads when it goes on. */
export function urgentCutOffNote(): string {
  return (
    '<host_notification source="urgent-event">Your turn on this brief was cut off: something urgent took the agent\'s attention. ' +
    "That is over now. What you did before is above, and a step that was running then may or may not have happened — check " +
    "before repeating it. Go on with the brief from where you stopped, and end with your findings and the HANDOFF line as it asks.</host_notification>"
  );
}

/**
 * Called when the child's turn call has returned. While an urgent event holds its conversation cut off, waits for that
 * event's work to end, then lets the child go on and returns once what it said can be read as its report. `cancelled`
 * ends the wait for a fork that was stopped.
 *
 * A caller asks `bus.cutOffUntil` itself before awaiting this, for the reason fork-pause.ts gives: when nothing held the
 * child, the read must follow its turn with nothing in between.
 */
export async function holdThroughUrgent(context: Pick<ToolContext, "agent" | "bus" | "pendingWork" | "work">, conversation: string, cancelled: () => boolean = () => false): Promise<void> {
  const { bus, agent } = context;
  for (let until = bus.cutOffUntil?.(agent.id, conversation); until !== undefined && !cancelled(); until = bus.cutOffUntil?.(agent.id, conversation)) {
    context.pendingWork?.forks?.waiting(agent.id, conversation, "an urgent event took the agent's attention");
    await until;
    // The mark is cleared on the same promise, a tick after it: read after that, or this loop would hold twice.
    await new Promise(resolve => setImmediate(resolve));
    if (cancelled()) return;
    context.pendingWork?.forks?.resumed(agent.id, conversation, "the urgent work is over");
    const fork = context.pendingWork?.forks?.byChildConversation(agent.id, conversation);
    bus.sendFromUser(agent.id, urgentCutOffNote(), { execution: {kind:"derived",source:"child",id:fork?.id ?? context.work?.id ?? conversation},
      conversation, ...(fork ? childAdmission(fork.childScope, fork.id) : {}), ...(context.work ? { work: context.work } : {}), steerable: false, origin: "host:fork" });
    await bus.runExclusive(agent.id, { conversation });
  }
}
