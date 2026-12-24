/**
 * A request an agent made of a teammate, opened (INV-3304, INV-3533): the conversation the host recorded the teammate took
 * that message up in, asked for by the message's id and found by nothing else, read on the right with the asking
 * conversation left in the middle; and what the page says when there is none.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import vm from "node:vm";
import { NEXT_DELEGATE_JS } from "./next-delegate-ui.ts";

function page(heard: Record<string, string> = {}) {
  const toasts: string[] = [], asked: string[] = [], opened: unknown[][] = [];
  const context = vm.createContext({
    chat: { agentId: "ada", conversation: "main", entries: [] }, shown: null as unknown, String, encodeURIComponent,
    next: { view: "chat", agents: { ada: { id: "ada", name: "Ada" }, bob: { id: "bob", name: "Bob" } } },
    t: (key: string, vars?: Record<string, string>) => key + (vars ? `(${Object.values(vars).join("|")})` : ""), toast: (words: string) => { toasts.push(words); }, clip: (text: string) => text,
    // Where the reader is, in the middle and on the right; the page's own is tried in next-beside-ui.test.ts.
    sideSpot: () => JSON.stringify([(context.next as { view: string }).view, (context.chat as { agentId: string }).agentId, context.shown]), besideAskId: (one: { id?: string }) => "ask:" + (one.id ?? ""), 
    failed: (error: Error) => { toasts.push("failed: " + error.message); },
    getJson: (path: string) => {
      const id = /heard=([^&]+)/.exec(path)![1]!;
      asked.push(path);
      if (id === "unread") return Promise.reject(new Error("unread"));
      return Promise.resolve({ conversations: heard[id] === undefined ? [] : [{ id: heard[id] }] });
    },
    besideOpen: (...args: unknown[]) => { opened.push(args); },
  });
  vm.runInContext(NEXT_DELEGATE_JS, context);
  const run = <T>(code: string) => vm.runInContext(code, context) as T;
  const settle = async () => { for (let i = 0; i < 4; i++) await new Promise(resolve => setImmediate(resolve)); };
  return { run, opened, toasts, asked, context, settle };
}
const sent = (id: string) => `{ to: "Bob", toId: "bob", reported: false, text: "please verify r1.txt", id: "${id}" }`;

test("a request opens the conversation the host recorded the teammate took that message up in", async () => {
  // Two requests with the same words, in two pieces of work: each opens its own, by the message it was.
  const heard = { "m-1": "peer-11", "m-2": "peer-22", "m-3": "main" };
  for (const [id, conversation] of Object.entries(heard)) {
    const { run, asked, opened, settle } = page(heard);
    run(`openDelegation(${sent(id)}, null)`); await settle();
    assert.deepEqual(asked, [`/api/conversations?agent=bob&heard=${id}`], "asked for by the message's id: no conversation is read to find it");
    assert.deepEqual(JSON.parse(JSON.stringify(opened)), [["bob", conversation, { label: "please verify r1.txt", asked: "ask:" + id, askedId: id, askedIn: "main",
      landing: { from: "Ada", text: "please verify r1.txt", to: "Bob" } }, null]]);
    assert.deepEqual([run("chat.agentId"), run("chat.conversation")], ["ada", "main"], "who asked stays in the middle");
  }
  // Queued and not taken up yet: said so. A read that failed: said so. Neither opens anything else in its place.
  for (const [id, said] of [["m-9", "ui.next.session.delegationUnheard(Bob)"], ["unread", "failed: unread"]] as const) {
    const none = page(heard);
    none.run(`openDelegation(${sent(id)})`); await none.settle();
    assert.deepEqual([none.toasts, none.opened.length], [[said], 0]);
  }
  // From before the send's receipt named the message: the teammate's main conversation, with nothing asked.
  const old = page();
  old.run(`openDelegation({ to: "Bob", toId: "bob", text: "please verify r1.txt" })`);
  assert.deepEqual([old.asked.length, old.opened[0]!.slice(0, 2)], [0, ["bob", "main"]]);
});

test("a press that the reader moved on from opens nothing", async () => {
  for (const moved of [`chat.agentId = "bob"`, `next.view = "work"`, `openDelegation(${sent("m-1")})`]) {
    const { run, opened, toasts, settle } = page({ "m-1": "peer-11", "m-2": "peer-22" });
    run(`openDelegation(${sent("m-2")}); ${moved}`); await settle();
    assert.ok(opened.every(call => call[1] !== "peer-22"), moved);
    assert.deepEqual(toasts, []);
  }
  // Pressed in a session on the right that was left since.
  const { run, opened, context, settle } = page({ "m-2": "peer-22" });
  context.layer = context.shown = { agentId: "ada", conversation: "fork/a" };
  run(`openDelegation(${sent("m-2")}, layer); shown = null`); await settle();
  assert.equal(opened.length, 0);
  run(`shown = layer; openDelegation(${sent("m-2")}, layer)`); await settle();
  assert.equal((opened[0]![2] as { askedIn: string }).askedIn, "fork/a"); assert.equal(opened[0]![3], context.layer, "one step deeper than where it was pressed");
});

test("the message a request came as is found by its sender and its words, and only when exactly one is it", () => {
  const { run, context } = page();
  context.theirs = [
    { kind: "peer", messages: [{ from: "Ada", text: "an earlier, different request" }] }, { kind: "text", text: "Done." },
    { kind: "peer", messages: [{ from: "Mia", text: "please verify r1.txt" }] },
    { kind: "peer", messages: [{ from: "Ada", text: " please verify r1.txt\n" }, { from: "Ada", text: "and tell me when" }] },
  ];
  assert.equal(run(`delegationAt(theirs, "Ada", "please verify r1.txt")`), 3);
  assert.equal(run(`delegationAt(theirs.concat(theirs), "Ada", "please verify r1.txt")`), -1, "two of them: neither is pointed at");
  assert.equal(run(`delegationAt(theirs, "Ada", "something else")`), -1);
  assert.equal(run(`delegationAt(theirs, "Ada", "")`), -1);
});

test("what a conversation asked of teammates is listed newest first, a failed or refused send left out", () => {
  const { run, context } = page();
  Object.assign(context.chat as object, { entries: [
    { kind: "tools", at: "1", tools: [{ name: "SendToAgent", delegate: { to: "Bob", toId: "bob", reported: true, text: "first" } }] },
    { kind: "tools", at: "2", tools: [{ name: "SendToAgent", isError: true, delegate: { to: "Bob", toId: "bob", reported: false, text: "refused" } }, { name: "bash" }] },
    { kind: "tools", at: "2b", tools: [{ name: "SendToAgent", result: "Not sent: …", delegate: { to: "Bob", toId: "bob", reported: false, text: "said twice", unsent: true } }] },
    { kind: "tools", at: "3", tools: [{ name: "SendToAgent", delegate: { to: "Mia", toId: "mia", reported: false, text: "second" } }] },
  ] });
  assert.deepEqual(JSON.parse(JSON.stringify(run("delegationsHere().map(function (one) { return [one.asked.to, one.asked.text, one.at]; })"))), [["Mia", "second", "3"], ["Bob", "first", "1"]]);
});
