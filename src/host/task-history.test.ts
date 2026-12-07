import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { withChange } from "./task-history.ts";

test("a line is added at the end and only the newest lines are kept", () => {
  const first = { at: "2026-12-07T00:00:00.000Z", by: "mia", note: "from before origins" };
  const second = { at: "2026-12-07T00:01:00.000Z", by: "supervisor-1", origin: "system" as const, note: "flagged" };
  assert.deepEqual(withChange([first], second), [first, second], "no limit keeps everything");
  assert.deepEqual(withChange([first], second, 1), [second]);
});

// INV-2831: the compiler refuses a new line without an origin only where the line goes through withChange. A history
// built by hand beside it would be unchecked again, so there is none, except the one that is never stored.
test("no production file appends to a task's history by hand", () => {
  const src = join(import.meta.dirname, ".."), byHand = /history:\s*\[\s*\.\.\.[\w.]*history\s*,/;
  // task-delivery.ts builds a history only to compute the digest of evidence not yet submitted; it is never saved.
  const allowed = new Set(["host/task-delivery.ts"]);
  const found = (readdirSync(src, { recursive: true }) as string[])
    .filter(file => file.endsWith(".ts") && !file.endsWith(".test.ts"))
    .filter(file => byHand.test(readFileSync(join(src, file), "utf8")))
    .map(file => relative(src, join(src, file)).replaceAll("\\", "/"))
    .filter(file => !allowed.has(file));
  assert.deepEqual(found, [], "add the line with withChange (task-history.ts), which requires its origin");
});
