/**
 * What a person may read (docs/22 §5, INV-538, docs/111 §1): a box by its members, an agent by
 * its box, a task by its agent — or, when nobody holds it, by whether they asked for it. The one
 * answer both the page's routes (`server.ts`) and the client API (`client-api/`, docs/106 §4.3)
 * give, so a phone never sees what the page would not show the same person, nor the reverse.
 *
 * The box is the boundary for Admins too (docs/111 §1): nothing here gives a role more reach.
 */

import type { BoxEntry } from "../box/boxes.ts";
import { mayEnterBox } from "../box/membership.ts";
import type { Installation } from "../host/installation.ts";
import type { Principals } from "../host/principals.ts";

export interface Reach {
  box(boxId: string): boolean;
  agent(agentId: string): boolean;
  task(task: { assigneeId?: string | undefined; requester: string }): boolean;
}

export interface ReachWorld {
  boxById(boxId: string): Pick<BoxEntry, "members"> | undefined;
  /** The box an agent lives in; undefined for an agent that does not exist. */
  boxIdOf(agentId: string): string | undefined;
  /** Boxes this installation does not show anybody (a member's box still starting, the hidden one). */
  unavailable(): ReadonlySet<string>;
}

/**
 * `who` is read on every question, so a roster change between two of them counts. It answers
 * undefined for the installation's own credential (the operator): every box this installation shows.
 * `known`: the person is on the roster, which a box that is not everyone's requires.
 */
export interface Reader { personId: string; known: boolean; /** The Owner of a single-machine installation (`readerOf`). */ owner?: true }

export function reachOf(who: () => Reader | undefined, world: ReachWorld): Reach {
  const box = (boxId: string): boolean => {
    const entry = world.boxById(boxId);
    if (entry === undefined || world.unavailable().has(boxId)) return false;
    const person = who();
    return person === undefined || person.owner === true || ((entry.members === "everyone" || person.known) && mayEnterBox(entry, person.personId));
  };
  const agent = (agentId: string): boolean => {
    const boxId = world.boxIdOf(agentId);
    return boxId !== undefined && box(boxId);
  };
  const task = (row: { assigneeId?: string | undefined; requester: string }): boolean => {
    const person = who();
    return person === undefined || (row.assigneeId ? agent(row.assigneeId) : row.requester === person.personId);
  };
  return { box, agent, task };
}

/**
 * Who a signed-in identity reads as. The Owner of a single-machine installation is the only person it admits, so they
 * enter every sandbox it shows, as its own credential does: a members list there names nobody else and can only be
 * stale — an id from before people were merged, a box closed in an organisation's settings before the installation
 * was read as personal (INV-2493). An organisation is unchanged: there the box is the boundary for Admins too.
 */
export function readerOf(people: Pick<Principals, "resolve" | "isKnown" | "installation">, identity: string | undefined): Reader | undefined {
  if (identity === undefined) return undefined;
  const personId = people.resolve(identity).id, installation = people.installation();
  return { personId, known: people.isKnown(identity), ...(people.isKnown(identity) ? ownerMark(installation, personId) : {}) };
}

/** Whether a reader reads everything, also what names an agent that was removed: the operator, and the Owner of a single machine. */
export function readsAll(who: Reader | undefined): boolean { return who === undefined || who.owner === true; }

/** `owner` on a reader when the person is the Owner of a single-machine installation: the one place that rule is written. */
export function ownerMark(installation: Pick<Installation, "mode" | "ownerId">, personId: string): { owner?: true } {
  return installation.mode === "single-machine" && installation.ownerId === personId ? { owner: true } : {};
}
