/**
 * One session in the middle of the page (INV-3300): a timed task's run, its whole conversation and a background run are
 * opened as the chat's target, each read from its own record, each named in the address, and none drawn as another.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import vm from "node:vm";
import { NEXT_CHAT_JS } from "./next-chat-ui.ts";
import { NEXT_SESSION_JS } from "./next-session-ui.ts";

class Node {
  children: Node[] = []; hidden = false; type = ""; clicks: (() => void)[] = [];
  constructor(readonly tag: string, readonly cls = "", public textContent = "") {}
  appendChild(child: Node) { this.children.push(child); }
  replaceChildren() { this.children = []; }
  addEventListener(_: string, run: () => void) { this.clicks.push(run); }
  text(): string { return [this.textContent, ...this.children.map(child => child.text())].filter(Boolean).join(" "); }
}

/** One function's source out of the page script, by name. */
function source(name: string): string {
  const from = NEXT_CHAT_JS.indexOf(`\nfunction ${name}(`);
  assert.ok(from >= 0, `${name} is in the page`);
  let depth = 0;
  for (let at = NEXT_CHAT_JS.indexOf("{", from); at < NEXT_CHAT_JS.length; at++) {
    if (NEXT_CHAT_JS[at] === "{") depth++;
    else if (NEXT_CHAT_JS[at] === "}" && --depth === 0) return NEXT_CHAT_JS.slice(from, at + 1);
  }
  throw new Error(`${name} does not end`);
}

function page(search = "") {
  const asked: string[] = [], nodes: Record<string, Node> = { "session-crumb": new Node("span"), "session-note": new Node("div"), composer: new Node("div") };
  const answers: ((got: unknown) => void)[] = [];
  const context = vm.createContext({
    chat: { agentId: "", conversation: "main", entries: [], unread: [], forks: [], live: null, loadedFor: "", loading: "", readFailed: "", request: 0, session: null, plan: null, liveSurfaces: {}, landed: "", markQuestion: "" },
    next: { view: "chat", scrollTop: 40, agents: { sec: { id: "sec", name: "Mia" } } }, asked, opened: [] as string[], renders: 0,
    el: (tag: string, cls?: string, text?: string) => new Node(tag, cls, text ?? ""), $: (id: string) => nodes[id],
    t: (key: string) => key, location: { search, origin: "http://box" }, URL, URLSearchParams, JSON, String,
    getJson: (path: string) => { asked.push(path); return new Promise(resolve => { answers.push(resolve); }); },
    failed: () => {}, runWhen: (at: string) => "@" + at, nextRunKind: (outcome: string) => outcome === "running" ? "running" : "done",
    conversationLabel: (id: string) => "talk:" + id, nameConversation: () => {},
  });
  // The real target and its key; opening the chat is the page's, noted here.
  vm.runInContext(`${source("setChatTarget")}\n${source("chatTarget")}\n${NEXT_SESSION_JS}
    function render() { renders++; }
    function openChat(agentId, conversation, run) { setChatTarget(agentId, conversation, run); opened.push(chatTarget()); }`, context);
  const run = <T>(code: string) => vm.runInContext(code, context) as T;
  return { run, asked, nodes, context, answer: async (got: unknown) => { answers.shift()!(got); await new Promise(resolve => setImmediate(resolve)); } };
}

const ROUTINE = `{ slug: "stock", boxId: "b1", name: "库存核对" }`;

test("each run of a timed task is its own thing to read: another run of the same conversation starts over, from the run's own record", async () => {
  const { run, asked, answer } = page();
  run(`openSession("sec", "routine/stock", { routine: ${ROUTINE}, run: { run: "r1", at: "08:00", outcome: "blocked" } })`);
  assert.equal(run("chat.conversation"), "routine/stock");
  assert.equal(run("next.scrollTop"), 0, "a run is read from its beginning");
  assert.equal(run("sessionRead()"), true);
  assert.deepEqual(asked, ["/api/schedules/runs/process?slug=stock&boxId=b1&run=r1"]);
  await answer({ entries: [{ kind: "text", text: "first run" }], run: { run: "r1", at: "08:00", outcome: "blocked" } });
  assert.equal(run("chat.loadedFor"), "sec");
  assert.equal(run("chat.entries.length"), 1);

  const first = run<string>("chatTarget()");
  run(`openSession("sec", "routine/stock", { routine: ${ROUTINE}, run: { run: "r2", at: "20:00", outcome: "running" } })`);
  assert.notEqual(run<string>("chatTarget()"), first, "two runs are two targets: a draft or a failed read of one is not the other's");
  assert.equal(run("chat.loadedFor"), "", "what was drawn was the first run's");
  assert.equal(run("chat.entries.length"), 0);

  // An answer for the run that was left is not drawn as the one now open.
  run("sessionRead()"); run(`openSession("sec", "routine/stock", { routine: ${ROUTINE}, run: { run: "r1", at: "08:00", outcome: "blocked" } })`);
  await answer({ entries: [{ kind: "text", text: "second run" }, { kind: "text", text: "more" }] });
  assert.equal(run("chat.entries.length"), 0, "a late answer for another run changes nothing");
});

test("the main conversation is read as before, and going back to it leaves the session behind", () => {
  const { run } = page();
  run(`openSession("sec", "routine/stock", { routine: ${ROUTINE}, run: { run: "r1", at: "08:00", outcome: "ok" } })`);
  run(`openChat("sec")`);
  assert.equal(run("chat.conversation"), "main");
  assert.equal(run("chat.session"), null);
  assert.equal(run("sessionRead()"), false, "the main conversation is the thread's own read");
});

test("the line over a session says where it is and goes back; over the main conversation there is none", () => {
  const { run, nodes } = page();
  run(`chat.agentId = "sec"; sessionCrumb(next.agents.sec)`);
  assert.equal(nodes["session-crumb"]!.hidden, true);

  run(`openSession("sec", "routine/stock", { routine: ${ROUTINE}, run: { run: "r1", at: "08:00", outcome: "ok" } }); sessionCrumb(next.agents.sec)`);
  const crumb = nodes["session-crumb"]!;
  assert.equal(crumb.hidden, false);
  assert.equal(crumb.text(), "ui.next.chat.main › 库存核对 › @08:00");
  crumb.children[2]!.clicks[0]!(); // the task's name: its whole conversation
  assert.equal(run("chat.conversation"), "routine/stock");
  assert.equal(run("sessionRunId()"), "", "the whole conversation, not one run of it");
  run(`sessionCrumb(next.agents.sec)`);
  assert.equal(crumb.text(), "ui.next.chat.main › 库存核对");
  crumb.children[0]!.clicks[0]!();
  assert.equal(run("chat.conversation"), "main");
});

test("a background run's page offers no box to write in, and says where to say it instead", () => {
  const { run, nodes } = page();
  run(`openSession("sec", "fork/abc", { label: "整理供应商名单" }); sessionCrumb(next.agents.sec)`);
  assert.equal(nodes.composer!.hidden, true);
  assert.equal(nodes["session-note"]!.hidden, false);
  assert.equal(nodes["session-note"]!.textContent, "ui.next.session.backgroundNote");
  assert.equal(nodes["session-crumb"]!.text(), "ui.next.chat.main › 整理供应商名单");
  run(`openSession("sec", "routine/stock", { routine: ${ROUTINE} }); $("composer").hidden = false; sessionCrumb(next.agents.sec)`);
  assert.equal(nodes.composer!.hidden, false, "a timed task's conversation is written in like any other");
  assert.equal(nodes["session-note"]!.hidden, true);
});

test("what happens now in a conversation is not drawn on an earlier run's page; what the person sends from it moves the page to the conversation, and nothing else does", () => {
  const { run } = page();
  run(`openSession("sec", "routine/stock", { routine: ${ROUTINE}, run: { run: "r1", at: "08:00", outcome: "ok" } })`);
  assert.equal(run(`sessionPast()`), true, "a later run's words are not this run's");
  assert.equal(run("sessionRunId()"), "r1", "an event, whoever caused it, moves nothing: another window's words do not take this page away");
  assert.equal(run(`sessionSaid()`), true, "the person's own send does");
  assert.equal(run("sessionRunId()"), "", "the page is the whole conversation, where the words are");
  assert.equal(run("chat.conversation"), "routine/stock");
  assert.equal(run(`sessionSaid()`), false, "and in the whole conversation a send is an ordinary one");

  run(`openSession("sec", "routine/stock", { routine: ${ROUTINE}, run: { run: "r2", at: "20:00", outcome: "running" } })`);
  assert.equal(run(`sessionPast()`), false, "a run still going is followed as it goes");
  assert.equal(run(`sessionSaid()`), false, "and what is said while it goes is said on its page");
  run(`openChat("sec")`);
  assert.equal(run(`sessionPast()`), false, "the main conversation draws its own events");
  assert.equal(run(`sessionSaid()`), false);
});

test("the same run opened again keeps what was read of it; one reset serves every change of page", async () => {
  const { run, asked, answer } = page();
  run(`chat.liveSurfaces = { card: 1 }; openSession("sec", "routine/stock", { routine: ${ROUTINE}, run: { run: "r1", at: "08:00", outcome: "ok" } })`);
  assert.deepEqual(JSON.parse(JSON.stringify(run("chat.liveSurfaces"))), {}, "what was drawn for the page before is gone with it");
  run("sessionRead()");
  await answer({ entries: [{ kind: "text", text: "said" }], inferred: true });
  const asks = asked.length;
  run(`openSession("sec", "routine/stock", { routine: ${ROUTINE}, run: { run: "r1", at: "08:00", outcome: "ok" } })`);
  assert.equal(run("chat.session.inferred"), true, "what was read of it is not replaced by an unread page");
  assert.equal(run("chat.loadedFor"), "sec");
  assert.equal(asked.length, asks, "and nothing is asked again");
  run(`chat.liveSurfaces = { card: 1 }; openSession("sec", "routine/stock", { routine: ${ROUTINE}, run: { run: "r2", at: "20:00", outcome: "ok" } })`);
  assert.deepEqual(JSON.parse(JSON.stringify(run("chat.liveSurfaces"))), {}, "another run of the same conversation is another page");
  assert.equal(run("chat.session.inferred"), undefined);
});

test("a card to reply on is left behind with its page: after another run is opened, what is typed is said to the conversation, not written on that card", () => {
  // Review of INV-3300: Reply pressed on a card in a timed task's newest run, another run opened, a question typed about
  // it: the words were written on the first run's card (/api/tasks/update), because the reset kept need.replying.
  const { run, context } = page();
  Object.assign(context, { need: { focusOpen: true, replying: "" } });
  run(`openSession("sec", "routine/stock", { routine: ${ROUTINE}, run: { run: "r2", at: "20:00", outcome: "running" } })`);
  run(`need.replying = "t-card"`);
  run(`openSession("sec", "routine/stock", { routine: ${ROUTINE}, run: { run: "r1", at: "08:00", outcome: "ok" } })`);
  assert.equal(run("need.replying"), "", "the box is the page's own again");
  run(`need.replying = "t-card"; openSession("sec", "routine/stock", { routine: ${ROUTINE}, run: { run: "r1", at: "08:00", outcome: "ok" } })`);
  assert.equal(run("need.replying"), "t-card", "the same page asked for again changes nothing a person set on it");
  run(`openChat("sec")`);
  assert.equal(run("need.replying"), "");
});

test("what is recorded for a conversation stands on that conversation's page, and on no single run's", () => {
  const { run } = page();
  run(`chat.agentId = "sec"`);
  assert.equal(run(`sessionShows(undefined)`), true, "the main conversation's own");
  assert.equal(run(`sessionShows("routine/stock")`), false);
  run(`openSession("sec", "routine/stock", { routine: ${ROUTINE} })`);
  assert.equal(run(`sessionShows("routine/stock")`), true, "a timed task's whole conversation shows its work, its receipts and what waits in it");
  assert.equal(run(`sessionShows("main")`), false);
  run(`openSession("sec", "routine/stock", { routine: ${ROUTINE}, run: { run: "r1", at: "08:00", outcome: "ok" } })`);
  assert.equal(run(`sessionShows("routine/stock")`), false, "a record names its conversation, not its run: one run's page offers none as its own");
  assert.equal(run(`sessionHolds({ conversation: "routine/stock" })`), false);
});

test("what acts on the conversation asks the page what it is of: the main conversation is the agent's whole, a session only itself", () => {
  const { run } = page();
  run(`chat.agentId = "sec"`);
  assert.equal(run("sessionIsMain()"), true);
  assert.equal(run("sessionLink()"), "http://box/?agent=sec&conversation=main");
  run(`openSession("sec", "routine/stock", { routine: ${ROUTINE}, run: { run: "r1", at: "08:00", outcome: "ok" } })`);
  assert.equal(run("sessionIsMain()"), false);
  assert.equal(run("sessionLink()"), "http://box/?agent=sec&session=routine%2Fstock&routine=stock&box=b1&run=r1", "the copied link opens this run again");
});

test("a reload stays in the session: the address names the conversation, and for one run its task and its id", () => {
  const { run } = page();
  run(`openSession("sec", "routine/stock", { routine: ${ROUTINE}, run: { run: "r1", at: "08:00", outcome: "ok" } })`);
  const address = run<string>(`(function () { var url = new URL("http://box/?agent=sec"); sessionAddress(url); return url.search; })()`);
  assert.equal(address, "?agent=sec&session=routine%2Fstock&routine=stock&box=b1&run=r1");

  const again = page(address);
  again.run(`chat.agentId = "sec"; sessionFromAddress()`);
  assert.equal(again.run("chat.conversation"), "routine/stock");
  assert.equal(again.run("sessionRunId()"), "r1");
  again.run("sessionRead()");
  assert.deepEqual(again.asked, ["/api/schedules/runs/process?slug=stock&boxId=b1&run=r1"]);

  const main = page("?agent=sec");
  main.run(`chat.agentId = "sec"; sessionFromAddress()`);
  assert.equal(main.run("chat.conversation"), "main");
  const none = main.run<string>(`(function () { var url = new URL("http://box/?agent=sec"); sessionAddress(url); return url.search; })()`);
  assert.equal(none, "?agent=sec", "the main conversation adds nothing to the address");
});

test("a session shows its own work, the main conversation all of the agent's", () => {
  const { run } = page();
  assert.equal(run(`sessionHolds({ conversation: "routine/stock" })`), true);
  run(`openSession("sec", "routine/stock", { routine: ${ROUTINE} })`);
  assert.equal(run(`sessionHolds({ conversation: "routine/stock" })`), true);
  assert.equal(run(`sessionHolds({})`), false, "work of the main conversation is not pinned over a timed task's");
});
