import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { withChange } from "./task-history.ts";

test("a line is added at the end and only the newest lines are kept", () => {
  const first = { at: "2026-12-07T00:00:00.000Z", by: "mia", note: "from before origins" };
  const second = { at: "2026-12-07T00:01:00.000Z", by: "supervisor-1", origin: "system" as const, note: "flagged" };
  const kept = withChange([first], second);
  assert.deepEqual(kept.map(({ id: _id, ...line }) => line), [first, second], "no limit keeps everything");
  assert.equal(kept[0]!.id, undefined, "a line from before ids is left as it was written");
  assert.match(kept[1]!.id ?? "", /^[\w-]{7}$/, "a new line gets its id here");
  assert.deepEqual(withChange([first], { ...second, id: "given" }, 1), [{ ...second, id: "given" }], "a line that came with an id keeps it");
});

// INV-2851: a line is told from another by its id. An index is the same number for every newest line once the
// history is full, and a counter kept in the lines starts again when the line that held it is cut or a save is lost.
test("a line's id is not reused when older lines are cut or the history is read back from disk", () => {
  const seen = new Set<string>();
  let history: ReturnType<typeof withChange> = [];
  for (let round = 0; round < 400; round += 1) {
    history = withChange(history, { at: "2026-12-07T00:00:00.000Z", by: "mia", origin: "agent", note: "the same words at the same instant" }, 30);
    if (round % 50 === 49) history = JSON.parse(JSON.stringify(history)) as typeof history; // a restart: only what was stored comes back
    const id = history.at(-1)!.id!;
    assert.equal(seen.has(id), false, `line ${round} was given an id an earlier line had`);
    seen.add(id);
  }
  assert.equal(history.length, 30);
  assert.equal(new Set(history.map(line => line.id)).size, 30, "and every line the task still holds has its own");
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
