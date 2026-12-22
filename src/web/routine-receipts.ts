import type { SendAuthorization } from "../channels/outbox-sender.ts";
import type { ExceptionLedger } from "../host/exceptions.ts";
import { describePurpose } from "../host/outbound.ts";
import type { Receipt } from "../host/outbox.ts";
import type { RoutineGrantLedger } from "../host/routine-grants.ts";
import { maySeeHelp, shiftNotice } from "../host/routine-help.ts";
import { declaresSend, type RoutineOutboundBridge } from "../host/routine-outbound.ts";

interface Checks {
  incarnationOf: (chatKey: string) => number;
  ordinary: (receipt: Receipt) => { allow: boolean; terminal?: boolean; reason?: string };
  resolve: RoutineOutboundBridge["resolve"];
  grants: Pick<RoutineGrantLedger, "verify">;
  stopped: (agent: string) => boolean;
  box: (agent: string) => string | undefined;
  refused: (chat: string, agent: string) => string | undefined;
  exceptions: Pick<ExceptionLedger, "get">;
  onDuty?: (agent: string, person: string, admin: boolean) => boolean;
  owner: (agent: string) => string | undefined;
  address: (person: string) => string | undefined;
  admin: (person: string) => boolean;
}

const drop = (reason: string) => ({ allow: false, terminal: true, reason });
const hold = (reason: string) => ({ allow: false, reason });

/** No authority is reconstructed from display text. Old receipts without a binding cannot be replayed. */
export function receiptChecks(check: Checks) {
  return (receipt: Receipt): SendAuthorization | Promise<SendAuthorization> => {
    const ordinary = check.ordinary(receipt);
    if (!ordinary.allow) return ordinary;
    const { routine, help, chatKey, purpose } = receipt;
    if ((routine || help) && check.incarnationOf(chatKey) !== 1) return drop("This channel has been replaced");
    if (help) {
      const entry = check.exceptions.get(help.id.split(".")[0]!);
      if (routine || purpose !== "notice: routine help " + help.id || !entry?.help || !entry.agent || entry.resolvedAt || entry.notifiedAt) {
        return drop("This request is no longer awaiting notification");
      }
      if (!maySeeHelp(entry.help, help.person, check.admin(help.person))) return drop("The recipient cannot view this request");
      if (shiftNotice(entry.id, entry.help) !== help.id) return drop("Shift changed");
      if (help.id !== entry.id) {
        if (!check.onDuty?.(entry.agent, help.person, entry.help.kind === "credential")) return drop("Shift access changed");
      } else if (entry.help.owner && check.owner(entry.agent) !== help.person) return hold("The original owner is unavailable");
      const current = check.address(help.person);
      if (!current || current !== chatKey) return hold("The original private address is unavailable");
      return ordinary;
    }
    if (!routine) {
      return purpose.startsWith("routine ") || purpose.startsWith("notice: routine help ")
        ? drop("Missing original delivery authority") : ordinary;
    }
    const { slug, agentId, grantId, declaration, boxId } = routine;
    if (!boxId || purpose !== describePurpose({ kind: "routine", slug, grantId }) || chatKey !== declaration.channel + ":" + declaration.target) {
      return drop("Routine delivery destination or identity changed");
    }
    return check.resolve(slug, agentId).then(current => {
      if (!current || current.unverified !== undefined) return hold("Cannot read the complete routine");
      if (check.incarnationOf(chatKey) !== 1) return drop("This channel has been replaced");
      if (current.slug !== slug || current.boxId !== boxId || check.box(agentId) !== boxId || !declaresSend(current, declaration)) {
        return drop("The original routine no longer declares this delivery");
      }
      const proof = check.grants.verify({ ...declaration, slug, agentId, contentHash: current.contentHash });
      if (!proof.allowed && proof.reason === "unreadable") return hold("Cannot read the routine grants");
      if (!proof.allowed || proof.proof.id !== grantId) return drop("The original grant no longer covers this routine version");
      if (check.stopped(agentId)) return hold("Agent stopped");
      const reason = check.refused(chatKey, agentId);
      return reason ? drop(reason) : check.ordinary(receipt);
    });
  };
}
