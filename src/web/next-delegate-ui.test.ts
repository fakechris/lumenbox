/**
 * A request an agent made of a teammate, opened (INV-3304): the teammate's main conversation, at the message that carried
 * it, found by who sent it and the words sent and by nothing else; and what the page says when it is not there.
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

function page(entries: unknown[], folds: Fold[], spans: Record<string, unknown[]> = {}, theirs: Record<string, unknown[]> = {}) {
  const opened: string[] = [], toasts: string[] = [], asked: string[] = [], sessions: unknown[][] = [];
  const context = vm.createContext({
    chat: { agentId: "ada", conversation: "main", entries: [], loadedFor: "ada", landPeer: null as unknown },
    next: { view: "chat", agents: { ada: { id: "ada", name: "Ada" }, bob: { id: "bob", name: "Bob" } } },
    sessionIsMain: () => (context.chat as { conversation: string }).conversation === "main", String,
    t: (key: string, vars?: Record<string, string>) => key + (vars ? `(${Object.values(vars).join("|")})` : ""), toast: (words: string) => { toasts.push(words); },
    document: { querySelectorAll: () => folds }, encodeURIComponent,
    clip: (text: string) => text,
    getJson: (path: string) => {
      // The teammate's conversations, newest first; one of them; or a stretch of its main conversation.
      if (path.startsWith("/api/conversations")) return Promise.resolve({ conversations: [{ id: "main" }, ...Object.keys(theirs).map(id => ({ id }))] });
      const span = /span=([\d-]+)/.exec(path)?.[1], talk = decodeURIComponent(/conversation=([^&]+)/.exec(path)![1]!);
      asked.push(span ?? talk);
      const got = span === undefined ? theirs[talk] : spans[span];
      return got === undefined ? Promise.reject(new Error("unread")) : Promise.resolve({ entries: got });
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

const ASK = `{ to: "Bob", toId: "bob", reported: false, text: "please verify r1.txt" }`;
const THEIRS = [
  { kind: "peer", at: "2026-12-20T09:00:00Z", messages: [{ from: "Ada", text: "an earlier, different request" }] },
  { kind: "text", role: "assistant", text: "Done.", at: "2026-12-20T09:01:00Z" },
  { kind: "peer", at: "2026-12-20T09:05:00Z", messages: [{ from: "Mia", text: "please verify r1.txt" }] },
  { kind: "peer", messages: [{ from: "Ada", text: " please verify r1.txt\n" }, { from: "Ada", text: "and tell me when" }] },
];

test("a request that is not in a conversation of its own opens the teammate's main conversation at the message that carried it", async () => {
  const folds = [fold("peer:main:2026-12-20T09:00:00Z"), fold("peer:main:2026-12-20T09:05:00Z"), fold("peer:main:3")];
  const { run, opened, toasts, arrive, settle } = page(THEIRS, folds);
  run(`openDelegation(${ASK})`);
  await settle();
  assert.deepEqual(opened, ["bob"], "no conversation of the request's own was found: the teammate's main conversation");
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

test("a request the teammate had not asked for lies in a folded stretch of its conversation: the stretches are read, newest first, until one holds it", async () => {
  const stretch = (first: number, last: number) => { const node = fold("x"); node.dataset = { span: first + "-" + last }; return node; };
  const folds = [stretch(0, 4), stretch(9, 12), stretch(20, 22)];
  const theirs = [{ kind: "background", first: 0, last: 4 }, { kind: "text", role: "assistant", text: "Hello." }, { kind: "background", first: 9, last: 12 }, { kind: "background", first: 20, last: 22 }];
  const { run, toasts, asked, arrive, settle } = page(theirs, folds, {
    "20-22": [{ kind: "peer", messages: [{ from: "Ada", text: "something else" }] }],
    "9-12": [{ kind: "trigger", text: "x" }, { kind: "peer", messages: [{ from: "Ada", text: "please verify r1.txt" }] }, { kind: "text", role: "assistant", text: "ok" }],
  });
  run(`openDelegation(${ASK})`);
  await settle();
  arrive();
  await settle();
  assert.deepEqual(asked, ["20-22", "9-12"], "newest first, and no further once it is found");
  assert.deepEqual(folds.map(node => node.open), [false, true, false]);
  assert.deepEqual(toasts, []);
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

test("a press that the reader moved on from moves nothing: neither the search's answer nor the landing", async () => {
  const folds = [fold("peer:main:3")];
  const { run, toasts, opened, sessions, context, settle } = page(THEIRS, folds, {}, { "peer-1": [{ kind: "peer", messages: [{ from: "Ada", text: "please verify r1.txt" }] }] });
  run(`openDelegation(${ASK})`);
  Object.assign(context.chat as object, { agentId: "mia", loadedFor: "mia", entries: THEIRS }); // the reader went to another agent
  await settle();
  assert.deepEqual([sessions.length, opened.length], [0, 0], "what was found is not opened over where they are now");
  run(`chat.landPeer = { agentId: "bob", from: "Ada", text: "please verify r1.txt", to: "Bob" }; landDelegation()`);
  assert.equal(run("chat.landPeer"), null);
  assert.deepEqual([folds[0]!.open, toasts.length], [false, 0]);
});

test("a request opens the conversation the teammate did it in: the one that opens with this request, from this sender", async () => {
  const { run, asked, sessions, opened, settle } = page([], [], {}, {
    "peer-new": [{ kind: "peer", messages: [{ from: "Mia", text: "please verify r1.txt" }] }, { kind: "text", role: "assistant", text: "Mia's." }],
    "peer-mid": [{ kind: "peer", messages: [{ from: "Ada", text: "please verify r1.txt" }] }, { kind: "tools", tools: [{ name: "read_file" }] }, { kind: "text", role: "assistant", text: "Verified." }],
    "peer-old": [{ kind: "peer", messages: [{ from: "Ada", text: "please verify r1.txt" }] }],
    "feishu-1": [{ kind: "peer", messages: [{ from: "Ada", text: "please verify r1.txt" }] }],
  });
  run(`openDelegation(${ASK})`);
  await settle();
  assert.deepEqual(asked, ["peer-new", "peer-mid"], "the teammate's work on requests, newest first, and no further once it is found; no other kind of conversation is read");
  assert.equal(sessions.length, 1);
  assert.deepEqual(sessions[0]!.slice(0, 2), ["bob", "peer-mid"], "Ada's request, not Mia's with the same words");
  assert.deepEqual(JSON.parse(JSON.stringify(sessions[0]![2])), { label: "please verify r1.txt", askedBy: { agentId: "ada", conversation: "main", name: "Ada" } }, "with the way back to the conversation that asked");
  assert.deepEqual(opened, [], "not the teammate's main conversation");
  assert.equal(run("sessionIsAsked()"), true, "a page that is read: nothing is written to a teammate's work from here");
});

test("what a conversation asked of teammates is listed newest first, a failed send left out", () => {
  const { run, context } = page([], []);
  Object.assign(context.chat as object, { entries: [
    { kind: "tools", at: "1", tools: [{ name: "SendToAgent", delegate: { to: "Bob", toId: "bob", reported: true, text: "first" } }] },
    { kind: "tools", at: "2", tools: [{ name: "SendToAgent", isError: true, delegate: { to: "Bob", toId: "bob", reported: false, text: "refused" } }, { name: "bash" }] },
    { kind: "tools", at: "3", tools: [{ name: "SendToAgent", delegate: { to: "Mia", toId: "mia", reported: false, text: "second" } }] },
  ] });
  assert.deepEqual(JSON.parse(JSON.stringify(run("delegationsHere().map(function (one) { return [one.asked.to, one.asked.text, one.at]; })"))), [["Mia", "second", "3"], ["Bob", "first", "1"]]);
});
