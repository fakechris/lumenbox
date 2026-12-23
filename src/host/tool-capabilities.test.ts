import assert from "node:assert/strict";
import { test } from "node:test";
import { FENCE_WORDS, unavailableMessage } from "./tool-capabilities.ts";
import { HOST_EXECUTION_UNAVAILABLE, SILENCE_TOOL } from "./tools.ts";

test("a tool that was not offered is refused with the limit that kept it out, and the sentences that already named a cause keep it (INV-3472)", () => {
  const said = (why: Parameters<typeof unavailableMessage>[4]) => unavailableMessage("write_file", "write_file", true, true, why);
  assert.match(said("routine-scope"), /^write_file is outside the tools this run was started with \(a routine's `allowed-tools`, less what `handling: read-only` leaves out\)\./);
  assert.match(said("unattended"), /^write_file is not given to an unattended run that declares no tools\./);
  assert.match(said("fork"), /^write_file is not offered to this fork: it was started without it\./);
  assert.match(said("turn"), /^write_file is not among the tools offered in this turn\./);
  const all = (["routine-scope", "unattended", "fork", "turn"] as const).map(said);
  assert.equal(new Set(all).size, 4, "four limits, four sentences");
  for (const text of all) assert.match(text, /This refusal applies only to this call\. It does not revoke access to other tools\.$/, "one refusal is not the end of the run");
  assert.equal(said(undefined), "This tool is unavailable in the current execution context.", "a caller that does not know the limit says no more than before");

  // A cause that already had its own sentence is not replaced by a guess at the limit.
  assert.equal(unavailableMessage(SILENCE_TOOL, SILENCE_TOOL, true, true, "turn"), "This turn cannot end silently because someone is waiting on a reply.");
  assert.equal(unavailableMessage("RunOnHost", "RunOnHost", true, false, "turn"), HOST_EXECUTION_UNAVAILABLE);
  assert.equal(unavailableMessage("computer", "computer", false, true, "fork"), "The box is not running. Restore it before retrying this operation.");
  assert.equal(unavailableMessage("notion__search", "UseMcpTool", true, true, "turn"), "This external tool is unavailable in the current execution context.");
  assert.deepEqual(Object.keys(FENCE_WORDS).sort(), ["fork", "read-only", "routine-scope", "turn", "unattended", "withheld"]);
});
