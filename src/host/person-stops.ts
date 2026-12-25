/**
 * What a person's Stop leaves standing (INV-3573).
 *
 * Two facts, both rebuilt from the policy record. The agent is stopped: every check refuses it until its next turn
 * starts, so the turn that was running ends. And the conversations it was working in wait for that person: until
 * they speak there again nothing else starts the work — not word of what became of a colleague's part, not a job's
 * end, not an approval, not a restart. A turn the host opens there ends at its first model call, with what arrived
 * kept in the conversation for the person's next word to read; such a turn did nothing, so the request it opened under is
 * not over by it: it reads as interrupted and waits for them (INV-3598). A conversation waits also when no turn of the
 * person's was in flight there but a request of the agent's still stands in it, whatever it was waiting for — a fork in the
 * background, a report queued and not yet read — because what arrives for it is work the stop was for (stop.ts).
 * Other conversations of the agent, its schedule among them, are not the work that was stopped and go on.
 *
 * A third thing ends with the stop and is not kept here: what the person had allowed once and the agent had not used
 * (`PolicyGate.stop`). Their next word gives the agent its work back, not the old permission; the record says the
 * approval was withdrawn, so a restart does not bring it back either. The conversation such an approval was for waits
 * too, so the host's own word that it was approved starts nothing.
 */
import type { InboundMessage } from "../agents/admitted-message.ts";

export class PersonStops {
  private readonly stopped = new Set<string>();
  private readonly waiting = new Map<string, Map<string, number>>();

  has(agentId: string): boolean { return this.stopped.has(agentId); }
  waits(agentId: string, conversation: string): boolean { return this.waiting.get(agentId)?.has(conversation) === true; }
  get size(): number { return this.stopped.size; }

  /** The conversations that wait from now on; undefined when the stop changed nothing. */
  stop(agentId: string, conversations: readonly string[], at: number): string[] | undefined {
    const fresh = [...new Set(conversations)].filter(conversation => !this.waits(agentId, conversation));
    if (this.stopped.has(agentId) && fresh.length === 0) return undefined;
    this.stopped.add(agentId);
    const held = this.waiting.get(agentId) ?? new Map<string, number>();
    for (const conversation of fresh) held.set(conversation, at);
    if (held.size > 0) this.waiting.set(agentId, held);
    return fresh;
  }
  /** The agent's next turn is starting: the stop was for the one that ran. True when there was one to clear. */
  resume(agentId: string): boolean { return this.stopped.delete(agentId); }
  /** The person spoke in the conversation at `spokeAt`. True when it waited and their words came after the stop. */
  spoke(agentId: string, conversation: string, spokeAt: number): boolean {
    const since = this.waiting.get(agentId)?.get(conversation);
    return since !== undefined && spokeAt >= since && this.waiting.get(agentId)!.delete(conversation);
  }
  /** One row of the record, read back. */
  replay(event: { at: string; kind: "stop"; agentId: string; conversations?: string[] } | { kind: "resume"; agentId: string; conversation?: string }): void {
    if (event.kind === "stop") this.stop(event.agentId, event.conversations ?? [], Date.parse(event.at));
    else if (event.conversation !== undefined) this.waiting.get(event.agentId)?.delete(event.conversation);
    else this.stopped.delete(event.agentId);
  }
}

/**
 * When a person's own words open a turn: only those, said after the stop, let stopped work go on. What the host wrote
 * in a person's place (a continuation after a restart) and what was queued before the stop do not.
 */
export function personSpokeAt(inbound: readonly InboundMessage[]): number | undefined {
  const times = inbound.filter(message => message.admissionKind === "person" && message.synthetic !== true).map(message => Date.parse(message.receivedAt));
  return times.length > 0 ? Math.max(...times) : undefined;
}
