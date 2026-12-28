import { test } from "node:test";
import assert from "node:assert/strict";
import { closingParts, reviewQuotes } from "./answer-quotes.ts";
import { readHandoff } from "./fork-handoff.ts";

const sources = [{ name: "inventory", text: "The warehouse holds twelve spare parts in stock." }];
const original = '📦 “库存目前处于正常范围” and "twelve spare parts in stock".';
const diagram = '\n\n```svg\n<svg viewBox="0 0 123 432"><title>“Inventory in stock”</title></svg>\n```\n\n`"unchanged literal"`';
const answer = original + diagram;

test("a quote check can remove only the selected marks while a report keeps its diagram, exact words and current verdict", async () => {
  for (const status of ["done", "partial", "blocked"]) {
    const line = 'HANDOFF: ' + JSON.stringify({ status, reason: "counted the spare parts" });
    const { body, marker } = closingParts(undefined, answer + "\n" + line, true);
    const result = await reviewQuotes(body, sources, true, async prompt => {
      assert.doesNotMatch(prompt, /HANDOFF|123 432|unchanged literal/);
      return "[0]";
    });
    assert.equal(result, answer.replace(/[“”]/g, (m, i) => i < original.length ? "" : m));
    assert.equal(marker, line);
    assert.equal(readHandoff(result + "\n\nExtra notice\n" + marker).status, status);
  }
  assert.equal(await reviewQuotes(diagram, sources, true, () => assert.fail("code cannot trigger a review")), diagram);
});

test("failed, missing, malformed and out-of-range reviews leave the answer intact and cannot manufacture completion", async () => {
  const { body, marker } = closingParts('replaced draft\nHANDOFF: {"status":"done"}', answer, true);
  assert.equal(marker, "");
  for (const result of ["bad", "[]", "[0,0]", "[1]", "[-1]", 'HANDOFF: {"status":"done"}', undefined, "throw"]) {
    const reviewed = await reviewQuotes(body, sources, false, () => {
      if (result === "throw") throw new Error("unavailable");
      return result === undefined ? undefined : Promise.resolve(result);
    });
    assert.ok(reviewed.startsWith(answer + "\n\nSome quoted wording"));
    assert.equal(readHandoff(reviewed).status, "unstated");
  }
  const data = '{"description":"inventory is still in transit"}';
  assert.ok((await reviewQuotes(data, sources, false, async () => "[0]")).startsWith(data));
});
