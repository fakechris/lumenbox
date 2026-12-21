import test from "node:test";
import assert from "node:assert/strict";
import { runInNewContext } from "node:vm";
import { APP_PAGE } from "./page-locale.ts";
import { runLookup } from "./routine-runs-read.ts";

test("a historical name cannot borrow a foreign resident, including when the old record omitted its box", () => {
  const foreign = { id: "other", profile: { name: "Pat" } };
  const lookup = runLookup({ box: { id: "home" }, tryGet: () => undefined, list: () => [foreign], agentsIn: id => id === "home" ? [] : [foreign] });
  assert.equal(lookup.agentOf("Pat", "home"), undefined);
  assert.equal(lookup.agentOf("Pat"), undefined);
  assert.equal(lookup.agentOf("Pat", "second")?.id, "other");
});

test("the classic picker routes a duplicate name to the selected ID", () => {
  const page = APP_PAGE("en");
  const source = page.slice(page.indexOf("function chooseMention("), page.indexOf("function chooseSkill(", page.indexOf("function chooseMention(")));
  const input = { value: "@Pa", selectionStart: 3, focus() {} };
  const agents = ["a", "b"].map(id => ({ id, name: "Pat" }));
  const addressed = runInNewContext(source + '\nchooseMention("b"); addressedTo(input.value + "review");', {
    input, agents, $: (id: string) => id === "input" ? input : { style: {} },
  });
  assert.equal(addressed.agent.id, "b");
  assert.equal(addressed.rest, "review");
});
