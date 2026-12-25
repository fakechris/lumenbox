import assert from "node:assert/strict";
import test from "node:test";
import { contextObserver } from "./model-context.ts";
import type { MemoryRecall } from "./memory.ts";

test("recall counts are not memory text and changes compare adjacent attempts in one execution", () => {
  const recall = { records: [{text: "private"}], omittedRecords: [{text: "other"}], excluded: 2, omitted: 1 } as MemoryRecall;
  const observer = contextObserver(recall, { records: [], omitted: 0 });
  const hello = { role: "user" as const, content: "hello" };
  const next = (model: string) => observer.snapshot("private", [], [hello], { total: 20, floor: 9 }, { model }, [])!;
  assert.equal(next("a").change, undefined);
  observer.preparing();
  assert.equal(next("a").preparing, true);
  observer.images(4);
  observer.reduced({ covers: 5, summarised: true, tokensBefore: 32, tokensAfter: 4 }, false);
  const current = next("b");
  assert.deepEqual(current.reductions.map(r => r.outcome), ["images", "notSaved"]);
  assert.equal(current.preparing, undefined);
  assert.equal(current.estimates.history, 11);
  assert.equal(current.personal.body, 1);
  assert.equal(current.personal.index, 1);
  assert.equal(current.personal.excluded, 2);
  assert.doesNotMatch(JSON.stringify(current), /private|other/);
  assert.deepEqual(current.change, { model: true, system: false, tools: false, messageDelta: 0 });
  const after = observer.snapshot("updated", [{ name: "t" }], [hello, hello, hello], { total: 4, floor: 3 }, { model: "b" }, [])!;
  assert.deepEqual(after.change, { model: false, system: true, tools: true, messageDelta: 2 });
  assert.deepEqual(after.reductions, []);
});
