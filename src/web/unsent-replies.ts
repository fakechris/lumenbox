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
import type { DeliveryRecovery, ReplyMark, UnsentReply } from "../host/delivery-recovery.ts";
import { type Role, soleAdmin } from "../host/principals.ts";
import type { Task } from "../host/tasks.ts";
import { mayActOn, replyOwner, type ReplyOwnerWorld, type ReplyStanding, standingOn } from "./reply-owner.ts";
import { type Locale, resolveLocale } from "../i18n/locale.ts";
import { tr } from "../i18n/messages.ts";

const doorOf = (address: string): string => address.split(":")[0] ?? "";

const fateWords = (reply: Pick<UnsentReply, "fateKnown">, locale: Locale): string => tr(`reply.unsent.fate.${reply.fateKnown ? "not-sent" : "unknown"}`, locale);

/** The sentence a person is told, in the language of the door it goes through. */
export function unsentNotice(reply: UnsentReply, agentName: string, locale: Locale): string {
  return tr("reply.unsent.notice", locale, { agent: agentName, chat: reply.chatKey, when: reply.at.slice(0, 16).replace("T", " ").concat("Z"), fate: fateWords(reply, locale), reason: reply.reason });
}

/** What an Admin who is not the person it answers is told: that the channel failed, and whose it is to settle. Never the reply's words. */
export function operationalNotice(reply: UnsentReply, agentName: string, locale: Locale): string {
  return tr("reply.unsent.operational", locale, { agent: agentName, chat: reply.chatKey, when: reply.at.slice(0, 16).replace("T", " ").concat("Z"), reason: reply.reason });
}

type People = readonly { id: string; role: string; identities: readonly string[] }[];
type Door = { adapter: string; identity: string };

export interface UnsentTelling {
  registry: { tryGet(agentId: string): { profile: { name: string } } | undefined };
  /** The roster, to find the Admins and the doors of the person the reply answers. */
  principals: { list(): People };
  /** Whose the reply is (reply-owner.ts); undefined when it is nobody's the roster can name. */
  ownerOf(reply: UnsentReply): { id: string } | undefined;
  broadcast(event: { type: "error"; message: string; agentId: string }): void;
  /** The chat doors, asked for when a notice goes: they are built after the recovery that tells. `push` sends words to one person through one door. */
  channels(): { push(adapter: string, identity: string, text: string): Promise<unknown> };
  log(line: string): void;
}

/**
 * Who is told through a chat door, on every door but the one that failed: the person the reply answers, as theirs to
 * settle; and the Admins who are not that person, as a channel to check.
 */
export function unsentRecipients(reply: Pick<UnsentReply, "chatKey">, people: People, ownerId: string | undefined): { owner: Door[]; admins: Door[] } {
  const failed = doorOf(reply.chatKey);
  const doors = (person: People[number]): Door[] =>
    person.identities.map(identity => ({ adapter: doorOf(identity), identity })).filter(door => door.adapter !== "" && door.adapter !== "web" && door.adapter !== failed);
  return {
    owner: people.filter(person => person.id === ownerId).flatMap(doors),
    admins: people.filter(person => person.role === "admin" && person.id !== ownerId).flatMap(doors),
  };
}

/** `DeliveryRecovery`'s `onUnsent`: the page's feed, the owner's other doors, and the Admins' as a channel that failed. */
export function tellOfUnsent(deps: UnsentTelling): (reply: UnsentReply) => void {
  return reply => {
    const name = deps.registry.tryGet(reply.agentId)?.profile.name ?? reply.agentId;
    // The feed reaches everybody with the page open, so it carries the operational line; whose it is to settle is on its row.
    deps.broadcast({ type: "error", agentId: reply.agentId, message: operationalNotice(reply, name, resolveLocale({})) });
    const to = unsentRecipients(reply, deps.principals.list(), deps.ownerOf(reply)?.id);
    const send = (door: Door, words: (reply: UnsentReply, name: string, locale: Locale) => string): void => {
      void deps.channels().push(door.adapter, door.identity, words(reply, name, resolveLocale({ channelType: door.adapter })))
        .catch((error: unknown) => deps.log(`reply ${reply.id}: the notice did not go through ${door.adapter} (${error instanceof Error ? error.message : String(error)})`));
    };
    for (const door of to.owner) send(door, unsentNotice);
    for (const door of to.admins) send(door, operationalNotice);
    const through = [...to.owner, ...to.admins].map(door => door.adapter);
    deps.log(`reply ${reply.id} to ${reply.chatKey} was not confirmed sent; told on the page${through.length > 0 ? ` and through ${through.join(", ")}` : " (no other door reaches anyone)"}`);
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

/** What the reply views read of the host. */
export interface ReplyViewsDeps {
  recovery: Pick<DeliveryRecovery, "unsent" | "marks" | "asked">;
  principals: { list(): People; byId(id: string): { id: string; name?: string; role: string } | undefined; signedIn(signIn: string): { id: string; name?: string; role: string } | undefined };
  registry: { has(agentId: string): boolean };
  /** Whether a roster person may still enter the box of this agent (box/membership.ts): an owner who may not has no say on its reply. */
  reaches(personId: string, agentId: string): boolean;
  tasks(): { get(id: string): Task | undefined } | undefined;
}

/** A reply as its thread's bubble shows it. `may`: this reader settles it (reads it in full, sends it again, discards it). */
export interface BubbleMark { id: string; where: string; state: ReplyMark["state"]; at: string; error: string; may: boolean }

/**
 * A reply that did not go out, as each person is shown it (INV-2849): one place applies whose it is (reply-owner.ts) to the
 * list under "Needs you", to the routes that read and settle it, and to the mark on its bubble.
 */
export function replyViewsOf(deps: ReplyViewsDeps) {
  const world: ReplyOwnerWorld = { task: id => deps.tasks()?.get(id), isAgent: id => deps.registry.has(id), person: id => deps.principals.byId(id), holder: identity => deps.principals.signedIn(identity) };
  /** Nobody signed in is the installation's own credential: its sole Admin, as elsewhere on the page. */
  const viewerOf = (principalId: string | undefined, adminAllowed: boolean) => {
    const id = principalId ? deps.principals.byId(principalId)?.id : soleAdmin(deps.principals.list());
    const admin = adminAllowed && (!principalId || deps.principals.byId(principalId)?.role === "admin");
    return { id, admin, reaches: (agentId: string) => id !== undefined && deps.reaches(id, agentId) };
  };
  const standingOf = (reply: { agentId: string; taskId?: string | undefined; identity?: string | undefined }, principalId: string | undefined, role?: Role): ReplyStanding =>
    role === "viewer" ? "none" : standingOn(reply, viewerOf(principalId, role === undefined || role === "admin"), world);
  return {
    ownerOf: (reply: { taskId?: string | undefined; identity?: string | undefined }) => replyOwner(reply, world),
    pending: () => deps.recovery.unsent().map(reply => {
      const owner = replyOwner(reply, world);
      return owner === undefined ? reply : { ...reply, ownerId: owner.id };
    }),
    /** What "Needs you" lists for this person. */
    listFor(principalId: string | undefined, role?: Role) {
      return deps.recovery.unsent().flatMap(reply => {
        const standing = standingOf(reply, principalId, role), ownerId = replyOwner(reply, world)?.id;
        return standing === "none" ? [] : [{ ...reply, standing, ...(ownerId !== undefined ? { ownerId } : {}) }];
      });
    },
    /** Where this person stands on one owed reply, for the routes. */
    standing(replyId: string, principalId: string | undefined, role: Role): ReplyStanding {
      const asked = deps.recovery.asked(replyId);
      return asked === undefined ? "none" : standingOf(asked, principalId, role);
    },
    /**
     * Marks a conversation's entries: the last thing the agent said in the turn a message opened carries what became of its
     * reply. Found by the message the reply answers and the turn it ran in, never by where it stands or what it says.
     */
    marked<E extends { kind?: string; role?: string; turnId?: string; causedBy?: readonly string[] }>(
      entries: readonly E[], agentId: string, conversation: string, principalId: string | undefined, role: Role,
    ): (E & { undelivered?: BubbleMark })[] {
      const marks = deps.recovery.marks(agentId, conversation).filter(mark => mark.messageId !== undefined);
      if (marks.length === 0) return [...entries];
      const at = new Map<number, BubbleMark>();
      for (const mark of marks) {
        const turns = new Set(entries.filter(entry => entry.role === "user" && entry.turnId !== undefined && entry.causedBy?.includes(mark.messageId!)).map(entry => entry.turnId));
        const last = entries.findLastIndex(entry => entry.kind === "text" && entry.role === "assistant" && entry.turnId !== undefined && turns.has(entry.turnId));
        if (last >= 0) at.set(last, { id: mark.id, where: mark.chatKey, state: mark.state, at: mark.at, error: mark.reason, may: mayActOn(standingOf({ ...mark, agentId }, principalId, role)) });
      }
      return entries.map((entry, index) => (at.has(index) ? { ...entry, undelivered: at.get(index)! } : entry));
    },
  };
}
