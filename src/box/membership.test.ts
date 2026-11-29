/**
 * Membership (INV-538): everyone means everyone, a list means those people, and the
 * installation's own credential is nobody's member because it is not a person.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { membersLabel, mayEnterBox, refusalToEnter } from "./membership.ts";

test("who may enter", () => {
  assert.equal(mayEnterBox({ members: "everyone" }, "p-chris"), true);
  assert.equal(mayEnterBox({ members: ["p-chris"] }, "p-chris"), true);
  assert.equal(mayEnterBox({ members: ["p-chris"] }, "p-mia"), false);
  assert.equal(mayEnterBox({ members: [] }, "p-chris"), false, "an empty set is a closed box, not an open one");
  // The operator, holding the installation's credential: not a person the roster knows.
  assert.equal(mayEnterBox({ members: ["p-chris"] }, undefined), true);
  // An admin is not automatically in the room; they add themselves, in writing.
  assert.equal(mayEnterBox({ members: ["p-chris"] }, "p-admin"), false);
});

test("the label is derived from the members, never from free text", () => {
  const nameOf = (id: string) => ({ "p-chris": "Chris", "p-mia": "Mia" })[id] ?? id;
  assert.match(membersLabel({ members: "everyone" }, nameOf), /^团队沙盒/);
  // One person: said with no pronoun (INV-2329), a Chinese name set with no space and a Latin one with one, in both languages.
  assert.equal(membersLabel({ members: ["p-chris"] }, nameOf), "Chris 的沙盒：只有本人进得来");
  assert.equal(membersLabel({ members: ["陈明"] }, nameOf), "陈明的沙盒：只有本人进得来");
  assert.equal(membersLabel({ members: ["p-chris"] }, nameOf, "en"), "Chris's sandbox: nobody else can enter it");
  assert.match(membersLabel({ members: ["p-chris", "p-mia"] }, nameOf, "en"), /^Sandbox of 2 people: Chris, Mia$/);
  assert.match(membersLabel({ members: ["p-chris", "p-mia"] }, nameOf), /2 人的沙盒：Chris、Mia/);
  assert.match(membersLabel({ members: [] }, nameOf), /^无人沙盒/);
  assert.match(refusalToEnter("finance", "Mia"), /finance is not a sandbox Mia is in/);
});
