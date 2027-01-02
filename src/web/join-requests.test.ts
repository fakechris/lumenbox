import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { Activations } from "../host/activations.ts";
import { directorySource } from "../host/directory.ts";
import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";
import { requestFacts, type RequestFactsDeps } from "./join-requests.ts";

useTempDirCleanup();

test("what approving gives is what will happen, and two people of one name are told apart by their account", () => {
  const home = tempDir("join-facts-");
  const source = directorySource("ding", 1, "ding-app", "dingtalk"), activations = new Activations(join(home, "activations.jsonl"));
  const bob = { subject: "bob", name: "Bob Lee", at: "2027-01-02T00:00:00.000Z" };
  const person = (vendorSubject: string, name: string) => ({ vendorSubject, name, departmentVendorIds: [] });
  const facts = (over: { made?: boolean; held?: number; quota?: number; others?: ReturnType<typeof person>[] } = {}) => requestFacts(source, bob, { departments: [], people: [person("bob", "Bob Lee"), ...(over.others ?? [])] }, {
    activations, principals: { byId: () => undefined, isKnown: () => false, resolve: () => { throw new Error("not read"); } }, boxesHeld: () => over.held ?? 0,
    onboarding: { autoBoxes: { madeAt: () => "activation", madeBefore: () => over.made === true }, quotaOf: () => over.quota },
  } as unknown as RequestFactsDeps);
  assert.equal(facts().gives.sandbox, "now");
  assert.equal(facts({ made: true }).gives.sandbox, "self", "the one made for them is gone, and no second is made by itself");
  assert.equal(facts({ made: true, held: 1 }).gives.sandbox, "kept");
  assert.equal(facts({ quota: 0 }).gives.sandbox, "none");
  assert.equal(facts().namesake, undefined, "not their own row in the directory");
  assert.equal(facts({ others: [person("bob2", "Bob Lee")] }).namesake, true);
  activations.request(source, { subject: "bob3", name: "Bob Lee" });
  assert.equal(facts().namesake, true);
});
