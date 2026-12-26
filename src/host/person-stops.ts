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
 * What the person had sent there before the stop and the agent had not read is kept the same way: it is theirs to read
 * with their next word, and does not start the work in the meantime — the last thing they did was stop (INV-3601).
 * Other conversations of the agent, its schedule among them, are not the work that was stopped and go on.
 *
 * A third thing ends with the stop and is not kept here: what the person had allowed once and the agent had not used
 * (`PolicyGate.stop`). Their next word gives the agent its work back, not the old permission; the record says the
 * approval was withdrawn, so a restart does not bring it back either. The conversation such an approval was for waits
 * too, so the host's own word that it was approved starts nothing.
 */
import type { InboundMessage } from "../agents/admitted-message.ts";

/** A person's own word that opened a turn: when it was received, and the inbox sequence it was admitted under when there is an inbox. */
export interface PersonWord { at: number; admission?: number }
/** Where a stop stands: its time, and the inbox sequence at that moment when there is an inbox. */
interface Since { at: number; through?: number }

export class PersonStops {
  private readonly stopped = new Set<string>();
  private readonly waiting = new Map<string, Map<string, Since>>();

  has(agentId: string): boolean { return this.stopped.has(agentId); }
  waits(agentId: string, conversation: string): boolean { return this.waiting.get(agentId)?.has(conversation) === true; }
  get size(): number { return this.stopped.size; }

  /**
   * The conversations whose wait begins or is moved by this stop; undefined when the stop changed nothing. A conversation that
   * already waits is stopped again when something was admitted since: the person sent a word, changed their mind and
   * pressed Stop once more, and that word is before this stop as the first ones were before the first (INV-3601). With nothing
   * admitted in between, a second press is the same stop.
   */
  stop(agentId: string, conversations: readonly string[], at: number, through?: number): string[] | undefined {
    const held = this.waiting.get(agentId) ?? new Map<string, Since>();
    const moved = [...new Set([...conversations, ...held.keys()])].filter(conversation => {
      const since = held.get(conversation);
      return since === undefined || (through !== undefined && (since.through === undefined || since.through < through));
    });
    if (this.stopped.has(agentId) && moved.length === 0) return undefined;
    this.stopped.add(agentId);
    for (const conversation of moved) held.set(conversation, { at, ...(through !== undefined ? { through } : {}) });
    if (held.size > 0) this.waiting.set(agentId, held);
    return moved;
  }
  /** The agent's next turn is starting: the stop was for the one that ran. True when there was one to clear. */
  resume(agentId: string): boolean { return this.stopped.delete(agentId); }
  /**
   * The person spoke in the conversation. True when it waited and their word came after the stop. After is the order the
   * inbox admitted things in: a word sent before the press and not yet read is before it, though the two fall in one
   * millisecond, and one sent right after is after it, though they do too (INV-3601). The clock decides only where there is
   * no such order to read: no inbox, or a stop recorded before the order was.
   */
  spoke(agentId: string, conversation: string, word: PersonWord): boolean {
    const since = this.waiting.get(agentId)?.get(conversation);
    if (since === undefined) return false;
    const after = since.through !== undefined && word.admission !== undefined ? word.admission > since.through : word.at >= since.at;
    return after && this.waiting.get(agentId)!.delete(conversation);
  }
  /** One row of the record, read back. */
  replay(event: { at: string; kind: "stop"; agentId: string; conversations?: string[]; through?: number } | { kind: "resume"; agentId: string; conversation?: string }): void {
    if (event.kind === "stop") this.stop(event.agentId, event.conversations ?? [], Date.parse(event.at), event.through);
    else if (event.conversation !== undefined) this.waiting.get(event.agentId)?.delete(event.conversation);
    else this.stopped.delete(event.agentId);
  }
}

/**
 * The person's own word among what opens a turn, the latest of them: only that, said after the stop, lets stopped work go on.
 * What the host wrote in a person's place (a continuation after a restart) is not theirs, and what they sent before the stop
 * is kept for them to read with their next word, not acted on by itself: the last thing they did was stop.
 */
export function personWord(inbound: readonly InboundMessage[]): PersonWord | undefined {
  const own = inbound.filter(message => message.admissionKind === "person" && message.synthetic !== true);
  if (own.length === 0) return undefined;
  const admissions = own.flatMap(message => message.admission !== undefined ? [message.admission] : []);
  return { at: Math.max(...own.map(message => Date.parse(message.receivedAt))), ...(admissions.length === own.length ? { admission: Math.max(...admissions) } : {}) };
}
