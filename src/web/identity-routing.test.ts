import test from "node:test";
import assert from "node:assert/strict";
import { runLookup } from "./routine-runs-read.ts";

test("a historical name cannot borrow a foreign resident, including when the old record omitted its box", () => {
  const foreign = { id: "other", profile: { name: "Pat" } };
  const lookup = runLookup({ box: { id: "home" }, tryGet: () => undefined, list: () => [foreign], agentsIn: id => id === "home" ? [] : [foreign] });
  assert.equal(lookup.agentOf("Pat", "home"), undefined);
  assert.equal(lookup.agentOf("Pat"), undefined);
  assert.equal(lookup.agentOf("Pat", "second")?.id, "other");
});
