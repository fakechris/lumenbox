/**
 * A request an agent made of a teammate, opened (INV-3304): the conversation the host recorded the teammate took that
 * message up in, asked for by the message's id and found by nothing else; and what the page says when there is none.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import vm from "node:vm";
import { NEXT_DELEGATE_JS } from "./next-delegate-ui.ts";

interface Fold { dataset: Record<string, string>; open: boolean; marks: string[]; seen: boolean; classList: { add(name: string): void }; scrollIntoView(): void }
const fold = (key: string): Fold => {
  const node: Fold = { dataset: { foldKey: key }, open: false, marks: [], seen: false, classList: { add: name => { node.marks.push(name); } }, scrollIntoView: () => { node.seen = true; } };
  return node;
};

function page(entries: unknown[], folds: Fold[], spans: Record<string, unknown[]> = {}, heard: Record<string, string> = {}) {
  const opened: string[] = [], toasts: string[] = [], asked: string[] = [], sessions: unknown[][] = [];
  const context = vm.createContext({
    chat: { agentId: "ada", conversation: "main", entries: [], loadedFor: "ada", landPeer: null as unknown },
    next: { view: "chat", agents: { ada: { id: "ada", name: "Ada" }, bob: { id: "bob", name: "Bob" } } },
    sessionIsMain: () => (context.chat as { conversation: string }).conversation === "main", String,
    t: (key: string, vars?: Record<string, string>) => key + (vars ? `(${Object.values(vars).join("|")})` : ""), toast: (words: string) => { toasts.push(words); },
    document: { querySelectorAll: () => folds }, encodeURIComponent,
    clip: (text: string) => text,
    chatTarget: () => JSON.stringify([(context.chat as { agentId: string }).agentId, (context.chat as { conversation: string }).conversation, (context.chat as { run?: string }).run ?? ""]),
    failed: (error: Error) => { toasts.push("failed: " + error.message); },
    getJson: (path: string) => {
      // Where the teammate took one message up, by its id; or a stretch of its main conversation.
      const heardId = /heard=([^&]+)/.exec(path)?.[1];
      if (heardId !== undefined) {
        asked.push("heard:" + heardId);
        if (heardId === "unread") return Promise.reject(new Error("unread"));
        return Promise.resolve({ conversations: heard[heardId] === undefined ? [] : [{ id: heard[heardId] }] });
      }
      const span = /span=([\d-]+)/.exec(path)![1]!;
      asked.push(span);
      return spans[span] === undefined ? Promise.reject(new Error("unread")) : Promise.resolve({ entries: spans[span] });
    },
    openSession: (...args: unknown[]) => { sessions.push(args); Object.assign(context.chat as object, { agentId: args[0], conversation: args[1] }); },
    // The page's own: the agent changes, and its thread is read after.
    openChat: (id: string) => { opened.push(id); Object.assign(context.chat as object, { agentId: id, conversation: "main", loadedFor: "", entries: [] }); },
  });
  vm.runInContext(NEXT_DELEGATE_JS, context);
  const run = <T>(code: string) => vm.runInContext(code, context) as T;
  const arrive = () => { Object.assign(context.chat as object, { loadedFor: "bob", entries }); run("landDelegation()"); };
  const settle = async () => { for (let i = 0; i < 6; i++) await new Promise(resolve => setImmediate(resolve)); };
  return { run, opened, toasts, asked, sessions, arrive, context, settle };
}

/** A step from before the send's receipt named the message: nothing says which conversation took it up. */
const ASK = `{ to: "Bob", toId: "bob", reported: false, text: "please verify r1.txt" }`;
const SENT = `{ to: "Bob", toId: "bob", reported: false, text: "please verify r1.txt", id: "m-2" }`;
const THEIRS = [
  { kind: "peer", at: "2026-12-20T09:00:00Z", messages: [{ from: "Ada", text: "an earlier, different request" }] },
  { kind: "text", role: "assistant", text: "Done.", at: "2026-12-20T09:01:00Z" },
  { kind: "peer", at: "2026-12-20T09:05:00Z", messages: [{ from: "Mia", text: "please verify r1.txt" }] },
  { kind: "peer", messages: [{ from: "Ada", text: " please verify r1.txt\n" }, { from: "Ada", text: "and tell me when" }] },
];

test("a request with no record of where it was taken up opens the teammate's main conversation, at the message when exactly one there is it", async () => {
  const folds = [fold("peer:main:2026-12-20T09:00:00Z"), fold("peer:main:2026-12-20T09:05:00Z"), fold("peer:main:3")];
  const { run, opened, toasts, arrive, settle } = page(THEIRS, folds);
  run(`openDelegation(${ASK})`);
  await settle();
  assert.deepEqual(opened, ["bob"], "the teammate's main conversation");
  run("landDelegation()");
  assert.ok(folds.every(node => !node.open), "nothing is shown before the teammate's conversation has been read");
  arrive();
  assert.deepEqual(folds.map(node => [node.open, node.seen]), [[false, false], [false, false], [true, true]], "not Ada's other request, and not Mia's with the same words");
  assert.deepEqual(folds[2]!.marks, ["landed"]);
  assert.deepEqual(toasts, []);
  folds[2]!.open = false;
  arrive();
  assert.equal(folds[2]!.open, false, "once per press: a later redraw does not take the reader back to it");
});

test("a request the teammate had not asked for lies in a folded stretch of its conversation: shown when exactly one stretch holds it and every stretch was read", async () => {
  const stretch = (first: number, last: number) => { const node = fold("x"); node.dataset = { span: first + "-" + last }; return node; };
  const theirs = [{ kind: "background", first: 0, last: 4 }, { kind: "text", role: "assistant", text: "Hello." }, { kind: "background", first: 9, last: 12 }, { kind: "background", first: 20, last: 22 }];
  const mine = [{ kind: "trigger", text: "x" }, { kind: "peer", messages: [{ from: "Ada", text: "please verify r1.txt" }] }, { kind: "text", role: "assistant", text: "ok" }];
  const other = [{ kind: "peer", messages: [{ from: "Ada", text: "something else" }] }];
  const shown = async (spans: Record<string, unknown[]>) => {
    const folds = [stretch(0, 4), stretch(9, 12), stretch(20, 22)], made = page(theirs, folds, spans);
    made.run(`openDelegation(${ASK})`);
    await made.settle();
    made.arrive();
    await made.settle();
    return { open: folds.map(node => node.open), toasts: made.toasts, asked: made.asked };
  };
  const one = await shown({ "20-22": other, "9-12": mine, "0-4": other });
  assert.deepEqual(one.asked, ["20-22", "9-12", "0-4"], "every stretch is read: an older one may hold the same words");
  assert.deepEqual([one.open, one.toasts], [[false, true, false], []]);
  // The same words in two stretches: neither is pointed at, the newest included.
  const two = await shown({ "20-22": mine, "9-12": mine, "0-4": other });
  assert.deepEqual([two.open, two.toasts], [[false, false, false], ["ui.next.session.delegationNotFound(Bob)"]]);
  // A stretch that could not be read may be the one that holds it too: the one found is not taken for the only one.
  const unread = await shown({ "20-22": mine, "9-12": other });
  assert.deepEqual([unread.open, unread.toasts], [[false, false, false], ["ui.next.session.delegationNotFound(Bob)"]]);
});

test("a request that is not in what the page has read is said to be not found, and nothing else is pointed at", async () => {
  const folds = [fold("peer:main:2026-12-20T09:00:00Z")];
  const { run, toasts, arrive, settle } = page(THEIRS.slice(0, 2), folds);
  run(`openDelegation(${ASK})`);
  await settle();
  arrive();
  await settle();
  assert.deepEqual(toasts, ["ui.next.session.delegationNotFound(Bob)"]);
  assert.equal(folds[0]!.open, false, "the nearest in time is not offered in its place");

  // A step recorded before the words were kept has nothing to find by: the same notice, never a guess.
  const older = page(THEIRS, [fold("peer:main:3")]);
  older.run(`openDelegation({ to: "Bob", toId: "bob", reported: true })`);
  await older.settle();
  older.arrive();
  assert.deepEqual(older.toasts, ["ui.next.session.delegationNotFound(Bob)"]);
});

test("a press that the reader moved on from moves nothing: neither the answer nor the landing", async () => {
  const folds = [fold("peer:main:3")];
  for (const moved of [{ agentId: "mia", loadedFor: "mia" }, { run: "run-2" }]) { // another agent; another run of the same conversation
    const { run, toasts, opened, sessions, context, settle } = page(THEIRS, folds, {}, { "m-2": "peer-22" });
    run(`openDelegation(${SENT})`);
    Object.assign(context.chat as object, moved);
    await settle();
    assert.deepEqual([sessions.length, opened.length, toasts.length], [0, 0, 0], "what was found is not opened over where they are now");
  }
  const { run, toasts } = page(THEIRS, folds);
  run(`chat.agentId = "mia"; chat.landPeer = { agentId: "bob", from: "Ada", text: "please verify r1.txt", to: "Bob" }; landDelegation()`);
  assert.equal(run("chat.landPeer"), null);
  assert.deepEqual([folds[0]!.open, toasts.length], [false, 0]);
});

test("a request opens the conversation the host recorded the teammate took that message up in", async () => {
  // Two requests with the same words, in two pieces of work: each opens its own, by the message it was.
  const heard = { "m-1": "peer-11", "m-2": "peer-22", "m-3": "main" };
  const first = page([], [], {}, heard);
  first.run(`openDelegation({ to: "Bob", toId: "bob", reported: true, text: "please verify r1.txt", id: "m-1" })`);
  await first.settle();
  assert.deepEqual(first.sessions.map(call => call[1]), ["peer-11"], "the older request's own, not the newest with the same words");
  const { run, asked, sessions, opened, settle } = page([], [], {}, heard);
  run(`chat.session = { run: { run: "r9" } }; openDelegation(${SENT})`);
  await settle();
  assert.deepEqual(asked, ["heard:m-2"], "asked for by the message's id: no conversation is read to find it");
  assert.deepEqual(sessions[0]!.slice(0, 2), ["bob", "peer-22"]);
  assert.deepEqual(JSON.parse(JSON.stringify(sessions[0]![2])), { label: "please verify r1.txt", askedBy: { agentId: "ada", conversation: "main", session: { run: { run: "r9" } }, name: "Ada" } }, "with the way back to the conversation, and the run, that asked");
  assert.deepEqual(opened, [], "not the teammate's main conversation");
  assert.equal(run("sessionIsAsked()"), true, "a page that is read: nothing is written to a teammate's work from here");

  // Taken up in the teammate's main conversation (it was already on that work): that conversation, at the message.
  const inMain = page([], [], {}, heard);
  inMain.run(`openDelegation({ to: "Bob", toId: "bob", reported: false, text: "please verify r1.txt", id: "m-3" })`);
  await inMain.settle();
  assert.deepEqual([inMain.opened, inMain.sessions.length], [["bob"], 0]);

  // Queued and not taken up yet: said so. A read that failed: said so. Neither opens anything else in its place.
  for (const [id, said] of [["m-9", "ui.next.session.delegationUnheard(Bob)"], ["unread", "failed: unread"]] as const) {
    const none = page([], [], {}, heard);
    none.run(`openDelegation({ to: "Bob", toId: "bob", reported: false, text: "please verify r1.txt", id: "${id}" })`);
    await none.settle();
    assert.deepEqual([none.toasts, none.opened, none.sessions.length], [[said], [], 0]);
  }
});

test("what a conversation asked of teammates is listed newest first, a failed or refused send left out", () => {
  const { run, context } = page([], []);
  Object.assign(context.chat as object, { entries: [
    { kind: "tools", at: "1", tools: [{ name: "SendToAgent", delegate: { to: "Bob", toId: "bob", reported: true, text: "first" } }] },
    { kind: "tools", at: "2", tools: [{ name: "SendToAgent", isError: true, delegate: { to: "Bob", toId: "bob", reported: false, text: "refused" } }, { name: "bash" }] },
    { kind: "tools", at: "2b", tools: [{ name: "SendToAgent", result: "Not sent: …", delegate: { to: "Bob", toId: "bob", reported: false, text: "said twice", unsent: true } }] },
    { kind: "tools", at: "3", tools: [{ name: "SendToAgent", delegate: { to: "Mia", toId: "mia", reported: false, text: "second" } }] },
  ] });
  assert.deepEqual(JSON.parse(JSON.stringify(run("delegationsHere().map(function (one) { return [one.asked.to, one.asked.text, one.at]; })"))), [["Mia", "second", "3"], ["Bob", "first", "1"]]);
});
