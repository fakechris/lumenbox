import assert from "node:assert/strict";
import { test } from "node:test";
import { agentTargetByName, earliestAgent, namedTarget } from "./identity-target.ts";

test("labels cannot shadow IDs and ambiguity is independent of presentation order", () => {
  const a = { id: "a", name: "b", profile: { name: "b", createdAt: "2025" } };
  const b = { id: "b", name: "Twin", profile: { name: "Twin", createdAt: "2026" } };
  const c = { id: "c", name: "Twin", profile: { name: "TWIN", createdAt: "2027" } };
  for (const rows of [[a,b,c], [c,b,a]]) {
    assert.equal(namedTarget(rows, "b"), b);
    assert.equal(namedTarget(rows, "Twin"), undefined);
    assert.equal(agentTargetByName(rows, "b"), b);
    assert.equal(agentTargetByName(rows, "twin"), undefined);
    assert.equal(earliestAgent(rows), a);
  }
});
