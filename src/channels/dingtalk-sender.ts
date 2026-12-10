/**
 * Who a DingTalk robot message is from: the person, never the room.
 *
 * `senderStaffId` names an employee of the app's organisation. An outside contact in a group has
 * none, only `senderId`, which is still per person. Naming such a sender by `conversationId` would
 * give every staff-id-less member of a group one shared identity, and linking one of them would
 * hand all of them its role; so they are named by `senderId`, under a prefix no staff id carries.
 */

/** Marks an identity built from `senderId`. */
export const SENDER_ID_PREFIX = "sid:";

/** The staff id, else the prefixed sender id; undefined when the message names no sender. */
export function senderOf(payload: { senderStaffId?: string; senderId?: string }): string | undefined {
  if (typeof payload.senderStaffId === "string" && payload.senderStaffId !== "") return payload.senderStaffId;
  if (typeof payload.senderId === "string" && payload.senderId !== "") return `${SENDER_ID_PREFIX}${payload.senderId}`;
  return undefined;
}

/**
 * The identity of door `name` for one sender, the only place a DingTalk identity is spelled, so a
 * message and a card press can never name one person two ways (INV-2929). "unknown" when the
 * frame names nobody.
 */
export function identityOf(name: string, from: { senderStaffId?: string; senderId?: string }): string {
  return `${name}:${senderOf(from) ?? "unknown"}`;
}

/** The staff id inside an identity of door `name`, what the robot APIs address; none for a sender-id identity. */
export function staffIdOf(name: string, identity: string | undefined): { userId?: string } {
  if (identity === undefined || !identity.startsWith(`${name}:`)) return {};
  const id = identity.slice(name.length + 1);
  return id.startsWith(SENDER_ID_PREFIX) ? {} : { userId: id };
}
