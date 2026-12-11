/**
 * The conversations where no turn could be started on what was sent (INV-2853).
 *
 * The bus says so once, as a `turn_failed` that names the conversation and no turn. A page that was open hears it; one
 * opened a minute later heard nothing, and the person's message sat there with no answer and no word why. This keeps
 * what was said and the messages it was said of, by conversation, until a turn does start there, so a read of the page's state carries it beside the
 * turns in flight (`GET /api/state`, page-store.ts). It is fed by the same call that publishes each event, so the two
 * agree at every stream position. Kept in memory: after a restart the bus takes the messages up again by itself.
 */
export interface ConversationStall { agentId: string; conversation: string; /** The messages it could not be started on. */ messageIds: string[]; error: string }

export class ConversationStalls {
  private readonly stalls = new Map<string, ConversationStall>();

  event(event: { type: string; agentId?: string; conversation?: string; scope?: string; messageIds?: readonly string[]; error?: string }): void {
    const { agentId, conversation } = event;
    if (agentId === undefined || conversation === undefined) return;
    if (event.type === "turn_failed" && event.scope === "conversation") this.stalls.set(`${agentId}\n${conversation}`, { agentId, conversation, messageIds: [...(event.messageIds ?? [])], error: event.error ?? "" });
    // A turn started there: where it runs, as the page's store reads the same event.
    else if (event.type === "turn_started") this.stalls.delete(`${agentId}\n${conversation}`);
  }

  list(allowed: (agentId: string) => boolean = () => true): ConversationStall[] {
    return [...this.stalls.values()].filter(stall => allowed(stall.agentId));
  }
}

/** The turns in flight and the stalled conversations as a page is told them, with the stream position they are true at. Built in one synchronous step. */
export function flightSnapshot(cursor: string, turns: readonly { turnId: string; agentId: string; conversation: string; executionId: string }[], stalls: ConversationStalls, allowed: (agentId: string) => boolean) {
  return {
    cursor,
    turns: turns.filter(turn => allowed(turn.agentId)).map(({ turnId, agentId, conversation, executionId }) => ({ turnId, agentId, conversation, executionId })),
    stalled: stalls.list(allowed),
  };
}
