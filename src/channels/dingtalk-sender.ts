import { createHash } from "node:crypto";
import { join } from "node:path";
import { readJsonObject, setAside, writeSnapshot } from "../snapshot-file.ts";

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

export function isExternalIdentity(name: string, identity: string): boolean {
  return identity.startsWith(`${name}:${SENDER_ID_PREFIX}`);
}

/** The staff id inside an identity of door `name`, what the robot APIs address; none for a sender-id identity. */
export function staffIdOf(name: string, identity: string | undefined): { userId?: string } {
  if (identity === undefined || !identity.startsWith(`${name}:`)) return {};
  const id = identity.slice(name.length + 1);
  return id.startsWith(SENDER_ID_PREFIX) ? {} : { userId: id };
}

/** Only a sender's own authenticated robot message can teach this alias, never a card press or @mention. */
export class ExternalCardSenders {
  private path: string | undefined;
  private aliases: Map<string, string> | undefined;

  constructor(home: string | undefined, private readonly name: string, appId: string, private readonly log: (line: string) => void) {
    const scope = createHash("sha256").update(JSON.stringify([name, appId])).digest("hex");
    this.path = home === undefined ? undefined : join(home, `dingtalk-card-senders-${scope}.json`);
  }

  observe(payload: { senderStaffId?: string; senderId?: string; senderUnionId?: string }): void {
    const { senderUnionId: unionId, senderId } = payload;
    if (typeof unionId !== "string" || unionId === "" || typeof senderId !== "string" || senderId === "") return;
    if (typeof payload.senderStaffId === "string" && payload.senderStaffId !== "") return;
    const aliases = this.load();
    if (aliases.get(unionId) === senderId) return;
    aliases.set(unionId, senderId);
    if (this.path === undefined) return;
    try {
      writeSnapshot(this.path, JSON.stringify(Object.fromEntries(aliases)), 0o600);
    } catch {
      this.log(`channel ${this.name}: could not save the DingTalk card sender map; a restart may require a new message`);
    }
  }

  identityFor(unionId: string): string | undefined {
    const senderId = this.load().get(unionId);
    return senderId === undefined ? undefined : identityOf(this.name, { senderId });
  }

  private load(): Map<string, string> {
    if (this.aliases !== undefined) return this.aliases;
    const saved = this.path === undefined ? "absent" : readJsonObject(this.path);
    if (saved === "unreadable" && this.path !== undefined) {
      try {
        setAside(this.path, this.log);
      } catch {
        this.log(`channel ${this.name}: could not recover the DingTalk card sender map`);
        this.path = undefined;
      }
    }
    this.aliases = new Map(typeof saved === "object"
      ? Object.entries(saved).filter((row): row is [string, string] => row[0] !== "" && typeof row[1] === "string" && row[1] !== "")
      : []);
    return this.aliases;
  }
}
