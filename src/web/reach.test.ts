/**
 * Who may read a sandbox (reach.ts), the one judgement the Desktop and Files tabs both ask (INV-2493): the Owner of a
 * personal installation enters every sandbox it shows; in an organisation the box stays the boundary, Admins included.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import type { BoxEntry } from "../box/boxes.ts";
import type { Installation } from "../host/installation.ts";
import { reachOf, readerOf } from "./reach.ts";

const boxes: Record<string, Pick<BoxEntry, "members">> = {
  own: { members: "everyone" }, stale: { members: ["p-before-merge"] }, alice: { members: ["alice"] }, stopped: { members: "everyone" },
};
const world = { boxById: (id: string) => boxes[id], boxIdOf: () => undefined, unavailable: () => new Set(["stopped"]) };
const roster = (installation: Installation, people: Record<string, string>) => ({
  installation: () => installation, isKnown: (identity: string) => identity in people,
  resolve: (identity: string) => ({ id: people[identity] ?? identity }) as ReturnType<Parameters<typeof readerOf>[0]["resolve"]>,
});
const readable = (people: Parameters<typeof readerOf>[0], identity: string | undefined) =>
  Object.keys(boxes).filter(id => reachOf(() => readerOf(people, identity), world).box(id));

test("a personal installation's Owner reads every sandbox it shows, signed in or by its own credential", () => {
  const personal = roster({ mode: "single-machine", ownerId: "local:owner" }, { "web:chris": "local:owner" });
  assert.deepEqual(readable(personal, undefined), ["own", "stale", "alice"], "the installation's own credential");
  assert.deepEqual(readable(personal, "web:chris"), ["own", "stale", "alice"], "signed in: a members list there can only be stale");
  assert.deepEqual(readable(personal, "web:stranger"), ["own"], "an identity the roster does not know is not the Owner");
});

test("in an organisation the box is the boundary for its Admin too, and a member is kept out of another's sandbox", () => {
  const organisation = roster({ mode: "organisation" }, { "web:chris": "local:owner", "web:alice": "alice" });
  assert.deepEqual(readable(organisation, "web:chris"), ["own"]);
  assert.deepEqual(readable(organisation, "web:alice"), ["own", "alice"]);
  const before = roster({ mode: "organisation", ownerId: "local:owner" } as Installation, { "web:chris": "local:owner" });
  assert.deepEqual(readable(before, "web:chris"), ["own"], "an ownerId without the personal edition gives nothing");
});
