/**
 * What the middle of the page is of (INV-3300, INV-3533): the agent's main conversation, or a topic opened by name. What is
 * opened on the right is next-beside-ui.test.ts.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import vm from "node:vm";
import { NEXT_SESSION_JS } from "./next-session-ui.ts";

test("what acts on the conversation asks the page what it is of: the main conversation is the agent's whole, a topic only itself", () => {
  const context = vm.createContext({ chat: { agentId: "sec", conversation: "main" }, location: { origin: "http://box" }, URL });
  vm.runInContext(NEXT_SESSION_JS, context);
  const run = (code: string) => vm.runInContext(code, context) as unknown;
  assert.equal(run("sessionIsMain()"), true);
  assert.equal(run("sessionLink()"), "http://box/?agent=sec&conversation=main");
  assert.equal(run(`sessionHolds({ conversation: "routine/stock" })`), true, "all of the agent's work is pinned over its main conversation");
  assert.equal(run("sessionShows(undefined)"), true); assert.equal(run(`sessionShows("routine/stock")`), false);
  run(`chat.conversation = "topic-1"`);
  assert.equal(run("sessionIsMain()"), false);
  assert.equal(run(`sessionHolds({ conversation: "topic-1" })`), true);
  assert.equal(run("sessionHolds({})"), false, "work of the main conversation is not pinned over a topic");
  assert.equal(run("sessionLink()"), "http://box/?agent=sec&conversation=topic-1");
});
