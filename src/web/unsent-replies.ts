/**
 * A reply to a chat that did not go out, or may not have: telling people, and saying why it holds a conversation (INV-2849).
 *
 * The host keeps such a reply owed and does not send it again on a guess (host/delivery-recovery.ts). That is only fair to
 * the person waiting for it if somebody is told. So the moment a reply is first written down as not confirmed sent, the
 * page's feed says so, and so does every other door a person has: the one who asked, and the Admins, each through the
 * channels they are linked on — except the channel the reply failed on, which cannot be relied on to carry the news of its
 * own failure. Where that channel is somebody's only door, the page and their phone are the notice ("Needs you" lists the
 * reply, which is what a phone is woken for). Once per reply: the ledger says whether it was already written down.
 */

import type { Delivery } from "../host/deliveries.ts";
import type { UnsentReply } from "../host/delivery-recovery.ts";
import { adminRecipients } from "../host/upgrade.ts";
import { type Locale, resolveLocale } from "../i18n/locale.ts";
import { tr } from "../i18n/messages.ts";

const doorOf = (address: string): string => address.split(":")[0] ?? "";

const fateWords = (reply: Pick<UnsentReply, "fateKnown">, locale: Locale): string => tr(`reply.unsent.fate.${reply.fateKnown ? "not-sent" : "unknown"}`, locale);

/** The sentence a person is told, in the language of the door it goes through. */
export function unsentNotice(reply: UnsentReply, agentName: string, locale: Locale): string {
  return tr("reply.unsent.notice", locale, { agent: agentName, chat: reply.chatKey, when: reply.at.slice(0, 16).replace("T", " ").concat("Z"), fate: fateWords(reply, locale), reason: reply.reason });
}

type People = readonly { role: string; identities: readonly string[] }[];

export interface UnsentTelling {
  registry: { tryGet(agentId: string): { profile: { name: string } } | undefined };
  /** The roster, to find the Admins and the doors of the person who asked. */
  principals: { list(): People };
  broadcast(event: { type: "error"; message: string; agentId: string }): void;
  /** The chat doors, asked for when a notice goes: they are built after the recovery that tells. `push` sends words to one person through one door. */
  channels(): { push(adapter: string, identity: string, text: string): Promise<unknown> };
  log(line: string): void;
}

/** Who is told through a chat door: the person who asked and the Admins, on every door but the one that failed. */
export function unsentRecipients(reply: Pick<UnsentReply, "chatKey" | "identity">, people: People): { adapter: string; identity: string }[] {
  const failed = doorOf(reply.chatKey);
  const asker = reply.identity === undefined ? undefined : people.find(person => person.identities.includes(reply.identity!));
  const theirs = (asker?.identities ?? []).map(identity => ({ adapter: doorOf(identity), identity })).filter(door => door.adapter !== "" && door.adapter !== "web");
  const seen = new Set<string>();
  return [...theirs, ...adminRecipients(people)].filter(door => door.adapter !== failed && !seen.has(door.identity) && seen.add(door.identity) !== undefined);
}

/** `DeliveryRecovery`'s `onUnsent`: the page's feed, and every other door. */
export function tellOfUnsent(deps: UnsentTelling): (reply: UnsentReply) => void {
  return reply => {
    const name = deps.registry.tryGet(reply.agentId)?.profile.name ?? reply.agentId;
    deps.broadcast({ type: "error", agentId: reply.agentId, message: unsentNotice(reply, name, resolveLocale({})) });
    const doors = unsentRecipients(reply, deps.principals.list());
    for (const door of doors) {
      void deps.channels().push(door.adapter, door.identity, unsentNotice(reply, name, resolveLocale({ channelType: door.adapter })))
        .catch((error: unknown) => deps.log(`reply ${reply.id}: the notice did not go through ${door.adapter} (${error instanceof Error ? error.message : String(error)})`));
    }
    deps.log(`reply ${reply.id} to ${reply.chatKey} was not confirmed sent; told on the page${doors.length > 0 ? ` and through ${doors.map(door => door.adapter).join(", ")}` : " (no other door reaches anyone)"}`);
  };
}

/**
 * Why a conversation cannot start afresh while a reply of its own is owed, in words and naming the reply: one whose send
 * was not confirmed says so and where to settle it; one still on its way says that.
 */
export function owedBlockersOf(deliveries: { pending(): readonly Pick<Delivery, "id" | "agentId" | "conversation">[] }, recovery: { unsent(): readonly UnsentReply[] }) {
  return (agentId: string, conversation: string, asker: string): string[] => owedReplyBlockers(deliveries.pending(), recovery.unsent(), agentId, conversation, asker);
}

export function owedReplyBlockers(owed: readonly Pick<Delivery, "id" | "agentId" | "conversation">[], unsent: readonly UnsentReply[], agentId: string, conversation: string, asker: string): string[] {
  const locale = resolveLocale({ channelType: doorOf(asker) });
  const failed = new Map(unsent.map(reply => [reply.id, reply]));
  return owed.filter(row => row.agentId === agentId && row.conversation === conversation).map(row => {
    const reply = failed.get(row.id);
    return reply === undefined ? tr("reply.owed.blocker", locale, { id: row.id.slice(0, 8) }) : tr("reply.unsent.blocker", locale, { id: row.id.slice(0, 8), fate: fateWords(reply, locale) });
  });
}
