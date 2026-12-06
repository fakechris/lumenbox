/**
 * `GET /boxes` (INV-2752, docs/123 §4): the boxes a person holds, read where the page reads them — which are theirs by
 * first-screen-route.ts `yoursOf` and their personal computers (personal-boxes.ts) — and how many items wait on them in each,
 * counted from the list `GET /inbox` answers, never a second rule.
 */

import type { BoxEntry } from "../../box/boxes.ts";
import type { PersonalBoxes } from "../../host/personal-boxes.ts";
import { yoursOf } from "../first-screen-route.ts";
import type { Call } from "./frame.ts";
import { inboxItems } from "./inbox.ts";
import type { BOX_STATES, HAND_OVER_SIGN_INS } from "./schema-boxes.ts";
import { apiTime } from "./times.ts";
import { sightOf } from "./visibility.ts";

type PersonalBox = ReturnType<PersonalBoxes["list"]>[number];

/** A box as the server knows it for the person who holds it: what `Box` is built from. */
export interface HeldBox {
  id: string;
  name: string;
  state: (typeof BOX_STATES)[number];
  handedFrom?: { name: string; at: string; signIns: (typeof HAND_OVER_SIGN_INS)[number] };
  /** Made by `PersonalBoxes` for this person: theirs even while it is not yet a box anybody can enter. */
  personal: boolean;
}

/** What the page's box lists read (server.ts `GET /api/boxes`, personal-box-routes.ts). */
export interface BoxSources {
  mode(): "single-machine" | "organisation";
  /** The installation's own box: on a personal installation, the one its Owner holds. */
  installationBox(): string;
  entries(): readonly BoxEntry[];
  /** The boxes this server is connected to now (orchestrator `boxStatus`). */
  connected(): ReadonlySet<string>;
  /** The person's personal computers, as their own list on the page has them; none on a personal installation. */
  personal(personId: string): readonly PersonalBox[];
}

const signInsOf = (clear: NonNullable<PersonalBox["handedFrom"]>["clear"]) => (clear === "pending" ? "clearing" : Array.isArray(clear) ? "cleared" : "uncleared");

/** The boxes `personId` holds, by name. A box up by its record that this server cannot reach is `unreachable`, as on the page. */
export function heldBoxes(sources: BoxSources, personId: string): HeldBox[] {
  const entries = sources.entries(), connected = sources.connected();
  const records = sources.mode() === "organisation" ? sources.personal(personId) : [];
  const ids = new Set([...yoursOf(entries, personId, sources.mode(), sources.installationBox()), ...records.map(record => record.id)]);
  const held: HeldBox[] = [];
  for (const id of ids) {
    const record = records.find(row => row.id === id), entry = entries.find(row => row.id === id);
    const name = record?.name ?? entry?.name;
    if (name === undefined) continue;
    const up = connected.has(id), status = record?.status ?? "ready";
    if (status === "deleted") continue;
    const from = record?.handedFrom;
    held.push({
      id, name, state: status === "ready" && !up ? "unreachable" : status, personal: record !== undefined,
      ...(from !== undefined ? { handedFrom: { name: from.name, at: from.at, signIns: signInsOf(from.clear) } } : {}),
    });
  }
  return held.sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
}

export async function listBoxes(call: Call) {
  const { person, credential } = call.caller!;
  const sight = sightOf(call), reach = call.deps.world.reachOf(person), agents = call.deps.world.agents();
  // A personal computer is its owner's while it is being made; any other box, while the person may enter it. A service token: where its view's agents are.
  const shown = (call.deps.world.heldBoxes?.(person) ?? []).filter(box => (box.personal || reach.box(box.id))
    && (credential.kind !== "service" || agents.some(agent => agent.boxId === box.id && sight.agent(agent.id))));
  const counted = credential.scopes.includes("work:decide");
  const boxOf = new Map(agents.map(agent => [agent.id, agent.boxId]));
  const waiting = new Map<string, number>();
  if (counted) for (const item of await inboxItems(call)) {
    const boxId = item.agentId === undefined ? undefined : boxOf.get(item.agentId);
    if (boxId !== undefined) waiting.set(boxId, (waiting.get(boxId) ?? 0) + 1);
  }
  return {
    items: shown.map(box => ({
      id: box.id, name: box.name, state: box.state,
      ...(box.handedFrom !== undefined ? { handedFrom: { ...box.handedFrom, at: apiTime(box.handedFrom.at) } } : {}),
      ...(counted ? { needsYou: waiting.get(box.id) ?? 0 } : {}),
    })),
  };
}
