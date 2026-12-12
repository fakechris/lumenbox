/**
 * Who in an organisation an approval's chat card goes to (INV-2976).
 *
 * The people who may answer it get it, and no one else: its owner when it has one (member-waits.ts `waitOwner`), else the
 * Admins, who answer a wait nobody is recorded as asking for as the operator. The card goes to the first of them the bot can
 * write to directly; when none of them has such a door, to the chat the agent was last driven from if one of them wrote there.
 * A card that reaches nobody is said in the log, never dropped in silence; the page lists the approval either way.
 */

import type { PendingApproval } from "../host/policy.ts";

export interface ApprovalChatDeps {
  owner(approval: PendingApproval): string | undefined;
  /** The one rule for who may answer (member-waits.ts), as the chat applies it. */
  mayAnswer(approval: PendingApproval, personId: string): boolean;
  /** Roster ids of the Admins, in roster order. */
  admins(): readonly string[];
  /** A door the bot can write to this person through, directly; undefined when it has none. */
  addressOf(personId: string): { adapterName: string; identity: string; chatKey: string; known?: true } | undefined;
  personOf(identity: string): string | undefined;
}

export interface ApprovalChatTarget {
  /** Where the card goes; null: no direct door, so only `askedHere` may still place it. */
  direct: { adapterName: string; identity: string; chatKey: string; known?: true } | null;
  /** Whether a chat identity is somebody who may answer it: the agent's last asker gets the card only then. */
  askedHere: (identity: string) => boolean;
  /** The card's own line when it fell to an Admin because nobody is recorded as asking. */
  unowned: boolean;
}

export function approvalChatTarget(approval: PendingApproval, deps: ApprovalChatDeps): ApprovalChatTarget {
  const owner = deps.owner(approval);
  const answerers = (owner !== undefined ? [owner] : deps.admins()).filter(id => deps.mayAnswer(approval, id));
  const direct = answerers.map(id => deps.addressOf(id)).find(address => address !== undefined) ?? null;
  return {
    direct,
    askedHere: identity => {
      const person = deps.personOf(identity);
      return person !== undefined && answerers.includes(person);
    },
    unowned: owner === undefined,
  };
}
