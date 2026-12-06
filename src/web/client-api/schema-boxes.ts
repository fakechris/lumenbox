/**
 * The boxes a person holds in `/api/v1` (INV-2752, docs/123 §4): their resources and operation, part of the one schema source
 * (schema.ts spreads them into `SCHEMAS` and `OPERATIONS`; everything there says of the schema holds here).
 */

import type { Operation } from "./schema.ts";
import { known, list, object, ref, text, time } from "./schema-types.ts";

/**
 * How a box stands, in the page's words for a person's computers (`ui.personal.state.*`, personal-boxes.ts) and `unreachable`
 * for one that is up by its record and does not answer (personal-box-routes.ts).
 */
export const BOX_STATES = ["ready", "unreachable", "provisioning", "failed", "detached", "deleting", "interrupted"] as const;
/** What a hand-over did with the previous holder's sign-ins in the box (INV-2753, hand-over-clear.ts), as the page says it. */
export const HAND_OVER_SIGN_INS = ["clearing", "cleared", "uncleared"] as const;

export const BOX_SCHEMAS = {
  Box: object("A box the caller holds: on an organisation the personal box they are the one member of, on a personal installation its one box.", {
    id: text("The box: what `Agent.boxId` names."),
    name: text("Its name, as the page shows it."),
    state: known([
      "`ready`: up and answering. `unreachable`: up by its record and not answering. `provisioning`: being made. `failed`: could not be",
      "made or started. `detached`: stopped, its data kept. `deleting`: being removed. `interrupted`: an operation on it stopped half way.",
    ].join(" "), BOX_STATES),
    handedFrom: ref("BoxHandOver"),
    needsYou: { type: "integer", description: "How many of the items `GET /inbox` lists wait on the caller from an agent in this box. Absent without `work:decide`." },
  }, ["id", "name", "state"]),
  BoxHandOver: object("The box was handed to the caller by an Admin from the person who held it before.", {
    name: text("Who held it before."),
    at: time("When it was handed over."),
    signIns: known([
      "That person's sign-ins to outside services in the box: `clearing` — the host is clearing them; `cleared`; `uncleared` — handed over",
      "before the host cleared any, so its browser and tools may still be signed in as them.",
    ].join(" "), HAND_OVER_SIGN_INS),
  }, ["name", "at", "signIns"]),
  BoxList: object("The boxes the caller holds, by name.", {
    items: list(ref("Box"), "The boxes."),
  }, ["items"]),
} as const;

export const BOX_OPERATIONS = [
  {
    operationId: "listBoxes", method: "GET", path: "/boxes", auth: "credential", scope: "agents:read", tier: "stable", response: "BoxList",
    summary: "The boxes the caller holds",
    description: [
      "Each box the person holds, with its state and, with `work:decide`, how many items wait on them from it — counted from `GET /inbox`, by the box",
      "of each item's agent. A box held by somebody else is not listed; a service token lists only boxes holding an agent its view names.",
    ].join(" "),
  },
] as const satisfies readonly Operation[];
