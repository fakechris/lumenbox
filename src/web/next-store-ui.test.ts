/**
 * The page fed by its store (INV-2853): the conversation's own script, its topics and the stream's one way in
 * (`pageEvent`), run as the page runs them, with events, reads and views in the orders a person's page meets them.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import vm from "node:vm";
import { NEXT_CHAT_JS } from "./next-chat-ui.ts";
import { NEXT_LAND_JS } from "./next-land-ui.ts";
import { NEXT_STOP_JS } from "./next-stop-ui.ts";
import { NEXT_TOPICS_JS } from "./next-topics-ui.ts";
import { NEXT_VIEWS_JS } from "./next-views-ui.ts";
import { fakeEl, type Fake } from "./testing/first-screen-page.ts";

const tick = () => new Promise<void>(resolve => setImmediate(resolve));

/** One named function of a page script, as source. */
function sourceOf(script: string, name: string): string {
  const start = script.indexOf(`function ${name}(`);
  assert.ok(start >= 0, `the page has ${name}`);
  let depth = 0;
  for (let i = script.indexOf("{", start); i < script.length; i++) {
    if (script[i] === "{") depth++;
    if (script[i] === "}" && --depth === 0) return script.slice(start, i + 1);
  }
  throw new Error(`${name} does not end`);
}

function page(view = "chat") {
  const reads: { url: string; resolve: (got: unknown) => void; reject: (error: Error) => void }[] = [];
  const told = { cards: [] as string[], refreshes: 0, renders: 0, sides: 0 };
  const posts: { path: string; body: unknown; resolve: (got: unknown) => void; reject: (error: Error) => void }[] = [];
  const c = vm.createContext({
    window: {}, next: { view, agents: { ada: { id: "ada", name: "Ada" }, bob: { id: "bob", name: "Bob" } } },
    getJson: (url: string) => new Promise((resolve, reject) => reads.push({ url, resolve, reject })),
    postJson: (path: string, body: unknown) => new Promise((resolve, reject) => posts.push({ path, body: JSON.parse(JSON.stringify(body)), resolve, reject })),
    $: () => ({ value: "", hidden: true }), watchOnly: () => false, attachCount: () => 0,
    setTimeout: () => 0, clearTimeout() {},
    // A bubble is built with a few more of an element's ways than the shared stand-in has.
    el: (tag: string, cls?: string, text?: unknown) => Object.assign(fakeEl(tag, cls, text), { querySelectorAll: () => [], insertBefore() {} }),
    markdown: null, messageTime: () => null, t: (key: string, values?: Record<string, unknown>) => key + (values ? `(${Object.values(values).join("|")})` : ""),
    render() { told.renders++; }, failed() {}, refreshSoon() { told.refreshes++; }, loadCards() {}, cardsChanged() {}, panelChanged() {}, boxSetupEvent() {}, directoryEvent() {},
    cardsEvent(event: { type: string }) { told.cards.push(event.type); }, anchorQuery: () => "", invalidateAgentTemplate() {},
  });
  vm.runInContext(NEXT_CHAT_JS + NEXT_TOPICS_JS + NEXT_STOP_JS + sourceOf(NEXT_VIEWS_JS, "pageEvent") + sourceOf(NEXT_VIEWS_JS, "pageEventSlices"), c);
  c.sliceSoon = () => {}; // the lists an event asks to be read again are next-slices-ui.test.ts's
  c.seeChat = () => {}; c.ownTurn = () => true; c.renderSide = () => { told.sides++; };
  Object.assign(c.chat, { agentId: "ada", loadedFor: "ada", entries: [] });
  let seq = 0;
  const run = (code: string) => vm.runInContext(code, c);
  /** An event as the stream delivers it: numbered, in order. */
  const event = (body: object, epoch = "e1") => { const id = `${epoch}:${++seq}`; c.pageEvent(body, id); return id; };
  const turn = (type: string, turnId: string, conversation = "main", agentId = "ada") => ({ type, agentId, conversation, turnId });
  const topicReads = (id: string) => reads.filter(read => read.url.startsWith("/api/transcript") && read.url.includes(`conversation=${encodeURIComponent(id)}`));
  const answer = async (read: { resolve: (got: unknown) => void }, got: unknown) => { read.resolve(got); await tick(); };
  return { c, run, reads, posts, told, event, turn, topicReads, answer, cursor: () => `e1:${seq}` };
}

test("an agent is shown working while any of its conversations has a turn in flight: a topic's turn ending does not clear the dot (04-F8)", () => {
  const p = page();
  p.event(p.turn("turn_started", "t1"));
  p.event(p.turn("turn_started", "t2", "feishu-oc_room"));
  for (const type of ["turn_ended", "turn_finished"]) p.event(p.turn(type, "t2", "feishu-oc_room"));
  assert.equal(p.run("agentRunning(next.agents.ada)"), true, "main is still running");
  assert.equal(p.run("!!storeRunningIn(store, 'ada', 'feishu-oc_room')"), false);
  assert.equal(p.run("agentRunning(next.agents.bob)"), false);
  p.event(p.turn("turn_ended", "t1"));
  assert.equal(p.run("agentRunning(next.agents.ada)"), false);
  assert.equal(p.told.sides, 4, "each change of who is working redraws the sidebar's dots");
  // Another agent's turn is the sidebar's to show and nothing else's: what the person has open on screen is not drawn again under them.
  const drawn = p.told.renders;
  p.event(p.turn("turn_started", "t3", "main", "bob")); p.event(p.turn("turn_ended", "t3", "main", "bob"));
  assert.deepEqual([p.told.sides, p.told.renders], [6, drawn]);
});

test("a topic's \"working\" line is the turns in flight: there for a turn that began before the page opened, gone when a read after a gap no longer holds it (04-F14)", () => {
  const p = page();
  const working = () => p.run("!!storeRunningIn(store, chat.agentId, 'feishu-oc_room')");
  assert.equal(working(), false);
  p.run(`storeInstallFlight(store, { cursor: "e1:0", turns: [{ turnId: "t7", agentId: "ada", conversation: "feishu-oc_room", executionId: "x7" }], stalled: [] })`);
  assert.equal(working(), true, "no event said so: the read did");
  // The stream lost the turn's end (the host's buffer no longer held it): the page is told only that there is a gap.
  p.event({ type: "reset" });
  assert.equal(working(), true, "what is shown stays until it is read again");
  assert.equal(p.told.refreshes > 0, true, "and it is read again");
  p.run(`storeInstallFlight(store, { cursor: "${p.cursor()}", turns: [], stalled: [] })`);
  assert.equal(working(), false, "the line does not outlive its turn");
});

test("an event that settles something in an already-open topic reads the topic again, whatever its type; words as they stream do not (the open-topic case of #1249)", async () => {
  const p = page();
  p.run(`chat.topics["feishu-oc_room"] = { entries: [{ kind: "text", role: "assistant", text: "Not sent", undelivered: { state: "not-sent" } }], request: 0 }`);
  const about = { agentId: "ada", conversation: "feishu-oc_room" };
  p.event({ type: "text", delta: "…", turnId: "t1", ...about });
  p.event({ type: "tool_start", tool: "bash", turnId: "t1", ...about });
  assert.equal(p.topicReads("feishu-oc_room").length, 0);
  const settling = ["reply_mark", "wait_settled", "question_expired", "told", "an_event_type_added_next_year"];
  settling.forEach((type, index) => {
    p.event({ type, id: "owed", state: "discarded", ...about });
    assert.equal(p.topicReads("feishu-oc_room").length, index + 1, `${type} reads the open topic again`);
  });
  p.event({ type: "reply_mark", id: "other", state: "sent", agentId: "ada", conversation: "dingtalk-c1" });
  assert.equal(p.topicReads("dingtalk-c1").length, 0, "a topic that is not open has nothing to read again");
  // The reads come back out of order: the newest asked is the one kept.
  const [first, , , , last] = p.topicReads("feishu-oc_room");
  await p.answer(last!, [{ kind: "text", role: "assistant", text: "Not sent", undelivered: { state: "discarded" } }]);
  await p.answer(first!, [{ kind: "text", role: "assistant", text: "Not sent", undelivered: { state: "not-sent" } }]);
  assert.equal(p.run(`chat.topics["feishu-oc_room"].entries[0].undelivered.state`), "discarded", "the older answer, arriving last, does not put the buttons back");
});

test("an open topic is kept current while another view is shown, and after a gap in the stream", () => {
  const p = page("work");
  p.run(`chat.topics["feishu-oc_room"] = { entries: [], request: 0 }`);
  p.event({ type: "reply_mark", id: "owed", state: "sent", agentId: "ada", conversation: "feishu-oc_room" });
  assert.equal(p.topicReads("feishu-oc_room").length, 1, "with Work on screen the topic is still read: coming back shows what is so");
  p.event({ type: "reset" });
  assert.equal(p.topicReads("feishu-oc_room").length, 2, "the stream cannot say what it missed: every open topic is read again");
  assert.equal(p.reads.filter(read => read.url.includes("conversation=main")).length, 0, "the main thread waits for the way back into the chat view");
  p.run("enterChat()");
  assert.equal(p.reads.filter(read => read.url.includes("conversation=main")).length, 1);
});

test("the same event delivered twice is told once; a host that restarted is noticed from the ids alone", () => {
  const p = page();
  const body = { type: "approval_pending", id: "ap1", agentId: "ada", agentName: "Ada", description: "Run it" };
  const id = p.event(body);
  p.c.pageEvent(body, id);
  assert.deepEqual(p.told.cards, ["approval_pending"]);
  const before = p.told.refreshes;
  p.c.pageEvent({ type: "task_execution", taskId: "t1", revision: "r" }, "e2:1"); // no reset frame came first
  assert.equal(p.told.refreshes, before + 1, "everything is read again");
});

test("whoever is talked to changes in one place, and nothing of the last agent is left to draw or to act on (04-F12)", async () => {
  const p = page();
  p.run(`chat.live = { text: "Looking at…", doing: "Read", executionId: "x1" }; chat.plan = { steps: ["one"] }; chat.liveSurfaces = { form: {} }; chat.landed = "m1"; chat.unread = [{ text: "queued" }]`);
  p.run("loadThread()"); // a read for Ada is out
  const adas = p.reads.at(-1)!;
  p.run('var member = { id: "ada" }, closed = false, closeMember = function () { closed = true; }, $ = function () { return { hidden: false }; }');
  assert.equal(p.run(`setChatTarget("ada")`), false, "the same agent again is no change");
  assert.equal(p.run("chat.live.text"), "Looking at…");
  assert.equal(p.run("closed"), false);
  assert.equal(p.run(`setChatTarget("bob")`), true);
  assert.equal(p.run("closed"), true, "Ada’s configuration must not stay actionable beside Bob");
  assert.deepEqual(JSON.parse(p.run("JSON.stringify([chat.agentId, chat.live, chat.plan, Object.keys(chat.liveSurfaces), chat.landed, chat.unread, chat.entries, chat.loading, chat.loadedFor])")),
    ["bob", null, null, [], "", [], [], "", ""], "Stop, the working line, the plan and the cards were Ada's");
  await p.answer(adas, { entries: [{ kind: "text", role: "assistant", text: "Ada's answer" }], cursor: "e1:1", live: { text: "", doing: "" } });
  assert.deepEqual(JSON.parse(p.run("JSON.stringify([chat.entries, chat.live])")), [[], null], "Ada's read, answered late, is not Bob's thread");
});

test("a message no turn could be started on says so on its own bubble, with the reason, and nowhere else; the mark goes when a turn starts there", () => {
  const p = page();
  /** Every mark under a drawn bubble, with the reason it gives. */
  const marks = (node: Fake): string[] => [...(node.cls === "msg-unsent" && node.dataset.state === "not-started" ? [node.text || node.kids.map(kid => kid.text).join("")] : []), ...node.kids.flatMap(marks)];
  const draw = (entry: object) => marks(p.run(`bubble(${JSON.stringify(entry)}, true)`) as Fake);
  const mine = { kind: "text", role: "user", text: "Chase the stamp", causedBy: ["m1"], sending: true };
  const other = { kind: "text", role: "user", text: "An earlier one", causedBy: ["m0"] };
  const elsewhere = { ...mine, conversation: "feishu-oc_room" };
  const answer = { kind: "text", role: "assistant", text: "Done." };
  assert.deepEqual(draw(mine), []);
  p.event({ type: "turn_failed", agentId: "ada", conversation: "main", scope: "conversation", messageIds: ["m1"], error: "the turn ledger cannot be written", waiting: 0 });
  assert.deepEqual(draw(mine), ["ui.next.chat.notStarted(Ada|the turn ledger cannot be written)"], "inside that message's own element");
  for (const entry of [other, answer, elsewhere]) assert.deepEqual(draw(entry), [], "no other message carries it: not an earlier one, not the agent's, not the same id in another conversation");
  assert.equal(p.run("typeof stallLine"), "undefined", "and nothing is added at the conversation's end or under a topic");
  assert.equal(p.run("chat.live"), null, "nothing was running, and nothing is shown as running");
  // A page opened afterwards is told by the read, and marks the message when it is drawn.
  const later = page();
  later.run(`storeInstallFlight(store, { cursor: "e1:0", turns: [], stalled: [{ agentId: "ada", conversation: "main", messageIds: ["m1"], error: "the turn ledger cannot be written" }] })`);
  assert.equal((later.run(`bubble(${JSON.stringify(mine)}, true)`) as Fake).kids.some(kid => kid.cls === "msg-unsent"), true);
  p.event(p.turn("turn_started", "t1"));
  assert.deepEqual(draw(mine), [], "a turn started there: it is no longer so");
});

test("Stop asks for the rendered turn even before its first step; refresh and refusal do not stop another turn", async () => {
  const p = page();
  const thread = () => p.reads.filter(read => read.url.includes("conversation=main"));
  const live = { text: "", doing: "", turnId: "t1", executionId: "x1" };
  p.event({ ...p.turn("turn_started", "t1"), executionId: "x1" });
  p.run("loadThread()"); // a read is out when the person presses
  p.run("stopNow()");
  assert.equal(p.run("chatStopping()"), true);
  assert.deepEqual(p.posts.map(post => [post.path, post.body]), [["/api/stop", { agent: "ada", conversation: "main", turnId: "t1", executionId: "x1" }]]);
  await p.answer(thread().at(-1)!, { entries: [], cursor: p.cursor(), live });
  assert.equal(p.run("chatStopping()"), true, "the read replaced the live turn's object, and the press is still a press");
  p.run("stopNow()");
  assert.equal(p.posts.length, 1, "pressed once: the button is not offered again for the same turn");
  // The server refuses, after yet another read.
  p.run("loadThread()"); await p.answer(thread().at(-1)!, { entries: [], cursor: p.cursor(), live });
  p.posts[0]!.reject(new Error("refused")); await tick();
  assert.equal(p.run("chatStopping()"), false, "not left saying Stopping… for a turn nobody is stopping");
  // Pressed again and taken; the turn ends; the one after it is not being stopped.
  p.run("stopNow()");
  assert.equal(p.run("chatStopping()"), true);
  for (const type of ["turn_ended", "turn_interrupted", "turn_finished"]) p.event(p.turn(type, "t1"));
  p.event({ ...p.turn("turn_started", "t2"), executionId: "x2" });
  assert.equal(p.run("chatStopping()"), false);
  p.posts[1]!.reject(new Error("too late")); await tick();
  assert.equal(p.run("chatStopping()"), false, "a late refusal of the old press touches nothing of the new turn");
});

test("a question that lapsed is remembered by its id, for whichever conversation it was asked in and whatever view was shown; the same words elsewhere are not it (04-F15, 03-F12)", () => {
  const p = page("work"); // the person is on another view when it lapses
  const lapsed = (conversation: string, asked: object, agentId = "ada") => p.run(`storeExpired(store, ${JSON.stringify(agentId)}, ${JSON.stringify(conversation)}, ${JSON.stringify(asked)})`);
  p.event({ type: "question_expired", agentId: "ada", agentName: "Ada", conversation: "feishu-oc_room", questionId: "q7", question: "Use the staging key?", verdict: "skipped" });
  assert.equal(lapsed("feishu-oc_room", { questionId: "q7", question: "Use the staging key?" }), true, "in a topic, with Work on screen: it used to be dropped on both counts");
  assert.equal(lapsed("feishu-oc_room", { questionId: "q9", question: "Use the staging key?" }), false, "the same words asked again are a new question");
  assert.equal(lapsed("main", { question: "Use the staging key?" }), false, "and the same words in another conversation are another question");
  assert.equal(lapsed("feishu-oc_room", { question: "Use the staging key?" }, "bob"), false, "or to another agent");
  assert.equal(lapsed("feishu-oc_room", { question: "Use the staging key?" }), true, "a record that cannot name it finds it by its words, there");
});

test("a conversation that cannot be read is asked for once, says so with a way to try again, and is not asked for again by every redraw (04-F18)", async () => {
  const p = page();
  const thread = () => p.reads.filter(read => read.url.startsWith("/api/transcript") && read.url.includes("conversation=main"));
  /** What a redraw of the conversation does about reading it. */
  const redraw = () => p.run("if (chatNeedsRead()) loadThread()");
  p.run(`chat.loadedFor = ""`);
  redraw(); redraw();
  assert.equal(thread().length, 1, "one read while it is out");
  thread()[0]!.reject(Object.assign(new Error("Forbidden"), { status: 403 })); await tick();
  for (let n = 0; n < 5; n++) redraw(); // five events' worth of redraws
  assert.equal(thread().length, 1, "a read that failed is not started again by drawing");
  const block = p.run("readFailedBlock()") as Fake;
  assert.deepEqual(block.kids.map(kid => kid.text), ["ui.next.chat.readFailed", "ui.next.act.retry"]);
  block.kids[1]!.press!();
  assert.equal(thread().length, 2, "the person asks again");
  await p.answer(thread()[1]!, { entries: [{ kind: "text", role: "assistant", text: "Hello" }], cursor: "e1:1", live: null });
  assert.equal(p.run("readFailedBlock()"), null);
  // Another agent's conversation is not held back by this one's failure.
  p.run(`chat.loadedFor = ""`); redraw(); thread().at(-1)!.reject(new Error("gone")); await tick();
  p.run(`setChatTarget("bob")`);
  assert.equal(p.run("chatNeedsRead()"), true);
});

test("a press on \"Needs you\" while a read of that conversation is out still lands: the message is let go only by the read that was asked with it (04-F13)", async () => {
  const p = page();
  vm.runInContext(sourceOf(NEXT_LAND_JS, "focusAnchor"), p.c);
  Object.assign(p.c, { questionWaits: () => true, dockEntries: () => [], openFocusNeed() {}, anchorQuery: () => (p.c.chat.anchor ? "&message=m-old" : "") });
  const thread = () => p.reads.filter(read => read.url.startsWith("/api/transcript") && read.url.includes("conversation=main"));
  /** A drawn conversation holding these anchored messages. */
  const view = (anchored: string[]) => ({ querySelectorAll: () => anchored.map(id => ({ dataset: { anchored: id }, scrollIntoView() {}, classList: { add() {} } })) });
  p.run("loadThread()"); // a turn is running: a read is out, asked before the press
  p.run(`chat.anchor = { message: "m-old" }; chat.landed = "reply:owed"; chat.loadedFor = ""; loadThread()`); // the press: its read waits for the one that is out
  assert.equal(thread().length, 1);
  await p.answer(thread()[0]!, { entries: [{ kind: "text", role: "assistant", text: "the newest part" }], cursor: "e1:1", live: null });
  assert.equal(thread().length, 2, "the read asked with the press goes out when the first lands");
  p.run("0"); p.c.focusAnchor(view([])); // the first read is drawn: it does not hold the old message
  assert.deepEqual(JSON.parse(p.run("JSON.stringify(chat.anchor)")), { message: "m-old" }, "it was not the read that was asked for that message: the press is not forgotten");
  await p.answer(thread()[1]!, { entries: [{ kind: "text", role: "user", text: "the old message", anchored: true }], cursor: "e1:2", live: null });
  p.c.focusAnchor(view([]));
  assert.equal(p.run("chat.anchor"), null, "the read asked with it did not hold it either: now it is let go");
  // Landed on, it is where the person is: a jump to the end still owed for what they sent before is let go (INV-3544).
  let stays = 0; Object.assign(p.c, { showEnd() {}, chatStay: () => { stays++; } });
  p.run(`chat.anchor = { message: "m-old" }`);
  assert.deepEqual([p.c.focusAnchor(view(["m-old"])), stays], [true, 1]);
});
