import { test } from "node:test";
import assert from "node:assert/strict";
import { looksLikeInspection } from "./shell-readonly.ts";

test("only simple inspection examples get the informational card hint", () => {
  for (const command of ["ls -la", "cat README.md", "git status"]) assert.ok(looksLikeInspection(command));
  for (const command of ["", "other", "sort -o file", "sed -n '1p' file", "git log --output=x", "rg --pre tool", "ls > file", "cat $(tool)", "git status && ls"])
    assert.equal(looksLikeInspection(command), false, command);
});
