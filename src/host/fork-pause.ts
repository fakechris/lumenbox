/**
 * A fork child's turn, through a pause of its agent (INV-2639).
 *
 * The bus starts no turn for a paused agent and a pause ends the turns in flight (INV-1554), so
 * `runExclusive` coming back says nothing about the child: its brief may still be in the queue, or
 * its turn may have been cut off. The Fork tool read the child's words at that point, found none,
 * told the parent "(said nothing)" and closed the fork's record — while the brief waited for a turn
 * nobody would read, or the work was simply gone.
 *
 * So a child whose agent is paused when its turn call returns is held, not read. Its record says it
 * is waiting and on what; nothing is reported. When the pause lifts it goes on — the brief it never
 * read, or a note in the same conversation when its turn was cut off — and only then does the
 * caller read what it said, once.
 *
 * The lift is watched for, not announced: a pause is a record a person or the spend line removes
 * (src/agents/pause.ts), or an operation still pending (the bus's `resourcePause`), and neither
 * tells the bus. The watch lives in this process, and the ledger entry stays open under it: after a
 * restart a fork that reports by message is picked up with its queued brief or note and held here
 * again until the pause lifts (fork-recovery.ts, INV-2644); one joined inside its parent's turn is
 * dropped with that turn (pending-work.ts `sweep`).
 */

import { childAdmission } from "./child-scope.ts";
import type { Pause } from "../agents/pause.ts";
import type { ToolContext } from "./tools.ts";

/** How often a held child looks for the pause to have lifted. */
const LIFT_POLL_MS = 500;

/** "by Chris: hold on", as the pause's own record has it. */
export function pauseLine(pause: Pause): string {
  return `by ${pause.by}${pause.reason ? `: ${pause.reason}` : ""}`;
}

/** What a child whose turn the pause cut off reads when it goes on. Queued at the pause, read after the resume. */
export function cutOffNote(pause: Pause): string {
  return (
    `<host_notification source="pause">Your turn on this brief was cut off: the agent was paused (${pauseLine(pause)}). ` +
    "It has been resumed. What you did before the pause is above, and a step that was running then may or may not have " +
    "happened — check before repeating it. Go on with the brief from where you stopped, and end with your findings and " +
    "the HANDOFF line as it asks.</host_notification>"
  );
}

/** What a joined parent is told in place of its forks' findings when the pause held them. */
export function pausedJoinText(pause: Pause, total: number, finished: number, held: readonly number[]): string {
  const many = held.length !== 1;
  return (
    `You were paused (${pauseLine(pause)}) while ${total} fork${total === 1 ? "" : "s"} ran, so the join was cut short: ` +
    `${finished} of ${total} finished${finished > 0 ? " (below)" : ""}, and fork${many ? "s" : ""} ` +
    `${held.map(index => index + 1).join(", ")} ${many ? "have" : "has"} not reported — held by the pause, not finished, ` +
    "and nothing said there so far is a result. Each goes on once you are resumed and arrives here as a message when it " +
    "lands; do not redo that work or report on it before then."
  );
}

/**
 * Called when the child's turn call has returned: while its agent is paused, holds the child, and
 * returns once what it said can be read as its report. `held` is called each time a pause holds it;
 * `cancelled` ends the wait for a fork that was stopped.
 *
 * A caller checks `bus.pauseOf` itself before awaiting this. Unpaused, the read then follows the
 * turn with nothing in between — an episode that waits for the bus to go quiet counts on a
 * background fork's findings being queued for the parent by then.
 */
export async function holdThroughPause(
  context: Pick<ToolContext, "agent" | "bus" | "pendingWork" | "work">,
  conversation: string,
  options: { cancelled?: () => boolean; held?: (pause: Pause) => void } = {}
): Promise<void> {
  const { bus, agent } = context;
  const stopped = () => options.cancelled?.() === true;
  for (let pause = bus.pauseOf?.(agent.id); pause !== undefined && !stopped(); pause = bus.pauseOf?.(agent.id)) {
    context.pendingWork?.forks?.waiting(agent.id, conversation, `agent paused ${pauseLine(pause)}`);
    // Nothing queued for it means its turn was cut off: the brief is spent, so it needs a reason to speak again.
    if (bus.queuedCount(agent.id, conversation) === 0) {
      const fork = context.pendingWork?.forks?.byChildConversation(agent.id, conversation);
      bus.sendFromUser(agent.id, cutOffNote(pause), {
        execution: {kind:"derived",source:"child",id:fork?.id ?? context.work?.id ?? conversation}, ...(fork?.childScope ? childAdmission(fork.childScope, fork.id) : {}),
        conversation,
        ...(context.work ? { work: context.work } : {}),
        steerable: false,
        origin: "host:fork",
      });
    }
    options.held?.(pause);
    while (bus.pauseOf?.(agent.id) !== undefined) {
      if (stopped()) return;
      await new Promise(resolve => setTimeout(resolve, LIFT_POLL_MS).unref());
    }
    if (stopped()) return;
    context.pendingWork?.forks?.resumed(agent.id, conversation, "agent resumed");
    // The resume's own wake may already be running this conversation; this call queues behind it and returns when it is done.
    await bus.runExclusive(agent.id, { conversation });
  }
}
