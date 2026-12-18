import type { AgentRegistry } from "../agents/registry.ts";
import type { Inbox } from "../agents/inbox.ts";
import type { InboundMessage } from "../agents/admitted-message.ts";
import type { RecoveryStop } from "../agents/recovery-identity.ts";
import type { ExceptionLedger } from "./exceptions.ts";
import type { TurnLedger } from "./resume.ts";

/** This goes to Needs you, without scheduling a turn or a retry. No old text
 * or principal is copied into the notice. Its reference is stable across crashes. */
export function recoveryReporter(exceptions: ExceptionLedger): RecoveryStop {
  return (kind, agent, id) => {
    const subject = `Recovery interrupted · ${kind} · ${id}`;
    try {
      exceptions.failed({ kind: "delivery", notice: true, agent, subject,
        reason: "The execution record could not be verified after restart. Nothing was replayed. Check any previous results before starting a new request." });
    } catch {
      console.error(`[recovery] ${subject}. Review previous results before starting a new request.`);
    }
  };
}

/** A crash between turn.begin and inbox.start can leave both records. Only
 * exact admissions transfer to turn custody, including messages steered later. */
export function reconcileCustody(registry: AgentRegistry, turns?: TurnLedger, inbox?: Inbox<InboundMessage>) {
  if (!inbox || !turns) return;
  const key = (agentId: string, conversation: string | undefined, messageId: string) => JSON.stringify([agentId, conversation ?? "main", messageId]);
  const owned = new Set(turns.interrupted({ includeForks: true }).flatMap(turn => {
    const entries = registry.tryGet(turn.agentId) === undefined ? [] :
      registry.readTranscript(turn.agentId, turn.conversation ?? "main") as { turnId?: string; causedBy?: string[] }[];
    const ids = [...(turn.causedBy ?? []), ...entries.filter(entry => entry.turnId === turn.id).flatMap(entry => entry.causedBy ?? [])];
    return ids.map(id => key(turn.agentId, turn.conversation, id));
  }));
  inbox.start(inbox.pending().filter(item => owned.has(key(item.agentId, item.message.conversation, item.message.id))).map(item => item.seq));
}
