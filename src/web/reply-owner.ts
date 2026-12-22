/**
 * Whose a reply is, and what somebody else may do with it (INV-2849).
 *
 * The rule, in two sentences. A reply belongs to the person it answers — the one its work waits on (person-word.ts
 * `waitsOn`: the work's principal, else whoever asked for the task), else the roster person who holds the chat identity
 * that asked — and only that person reads its words, sends it again or discards it. An Admin who is not that person is
 * told the operational fact alone (which agent's reply to which chat did not go out, when, and the channel's error), because
 * a broken channel is theirs to fix, and acts on the reply itself only when it belongs to nobody the roster can name.
 *
 * It is the rule a request that waits on a person already follows, applied to the reply; an Admin's role adds no reach into
 * another person's words.
 */

import { waitsOn } from "../host/person-word.ts";
import type { Task } from "../host/tasks.ts";
import { ownerStanding } from "./member-waits.ts";

/** What of the roster and the board the rule reads. */
export interface ReplyOwnerWorld {
  task(id: string): Task | undefined;
  isAgent(id: string): boolean;
  /** The roster person a record names by roster id. Undefined for somebody the roster cannot name. */
  person(id: string): { id: string; name?: string } | undefined;
  /** Who holds a chat account now: the reply was written to that account, so its holder is whom it reaches. */
  holder(identity: string): { id: string; name?: string } | undefined;
}

/** The roster person a reply belongs to; undefined when it is nobody's the roster can name. */
export function replyOwner(reply: { taskId?: string | undefined; identity?: string | undefined }, world: ReplyOwnerWorld): { id: string; name?: string } | undefined {
  const task = reply.taskId === undefined ? undefined : world.task(reply.taskId);
  const waited = task === undefined ? undefined : waitsOn(task, world.isAgent);
  return (waited === undefined ? undefined : world.person(waited)) ?? (reply.identity === undefined ? undefined : world.holder(reply.identity));
}

/**
 * Where somebody stands on a reply:
 *   - `owner`: it is theirs — its words, and both acts;
 *   - `unowned`: an Admin, and it is nobody's the roster can name — theirs to act on, and the row says why it fell to them;
 *   - `operational`: an Admin, and it is somebody else's — the fact that it did not go out, nothing more;
 *   - `none`: anybody else.
 */
export type ReplyStanding = "owner" | "unowned" | "operational" | "none";

/**
 * `viewer.id` undefined: nobody signed in whom the roster knows. `viewer.reaches`: whether they may still enter the box of the
 * reply's agent. The rule is a wait's (member-waits.ts `ownerStanding`), so a member taken out of a box loses their reply there
 * exactly as they lose their approval there (INV-2976).
 */
export function standingOn(
  reply: { agentId: string; taskId?: string | undefined; identity?: string | undefined },
  viewer: { id: string | undefined; admin: boolean; reaches(agentId: string): boolean },
  world: ReplyOwnerWorld,
): ReplyStanding {
  const standing = ownerStanding(reply.agentId, replyOwner(reply, world)?.id, { principalId: viewer.id, role: viewer.admin ? "admin" : undefined, sees: { agent: viewer.reaches } });
  return standing === "owned" ? "owner" : standing;
}

/** May read the reply's words and send or discard it. */
export const mayActOn = (standing: ReplyStanding): boolean => standing === "owner" || standing === "unowned";
