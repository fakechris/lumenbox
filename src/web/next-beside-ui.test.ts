/**
 * A session read beside the conversation (INV-3532): two conversations are on the page at once, and what happens in one is
 * never drawn in the other; opening from inside a session goes one deeper, and back takes one step to where it was opened.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import vm from "node:vm";
import { NEXT_BESIDE_JS } from "./next-beside-ui.ts";
import { CHAT_SYNC_JS } from "./next-chat-sync.ts";
import { NEXT_FORK_JS } from "./next-fork-ui.ts";
import { NEXT_READ_JS } from "./next-read-ui.ts";
import { NEXT_SESSION_JS } from "./next-session-ui.ts";

class Node {
  children: Node[] = []; clicks: (() => void)[] = []; dataset: Record<string, string> = {}; hidden = false; type = ""; title = "";
  scrollTop = 0; scrollHeight = 0; clientHeight = 0;
  constructor(readonly tag: string, readonly className = "", public textContent = "") {}
  get firstChild(): Node | null { return this.children[0] ?? null; }
  appendChild(child: Node) { this.children.push(child); return child; }
  replaceChildren(...children: Node[]) { this.children = children; }
  addEventListener(_: string, run: () => void) { this.clicks.push(run); }
  setAttribute() {}
  focus() {}
  querySelector() { return null; }
  all(): Node[] { return [this, ...this.children.flatMap(child => child.all())]; }
  text(): string { return this.all().map(node => node.textContent).filter(Boolean).join(" | "); }
  of(cls: string): Node[] { return this.all().filter(node => node.className === cls); }
}

const LIST = "the list";
function page() {
  const body = new Node("div"), asked: string[] = [], answers: { done: (got: unknown) => void; fail: (error: Error) => void }[] = [], drawnBy: string[] = [];
  const context = vm.createContext({
    chat: { agentId: "sec", conversation: "main", entries: [{ kind: "text", text: "main words" }], unread: [], sent: [], forks: [], live: null, topics: {}, session: null },
    next: { view: "chat", agents: { sec: { id: "sec", name: "Mia" }, ada: { id: "ada", name: "Ada" } } }, screen2: { open: true, tab: "out", layers: [] },
    document: { activeElement: null }, $: () => body, el: (tag: string, cls?: string, text?: string) => new Node(tag, cls, text ?? ""),
    t: (key: string, args?: Record<string, string>) => key + (args ? ":" + Object.values(args).join(",") : ""), clip: (text: string) => text,
    getJson: (path: string) => { asked.push(path); return new Promise((done, fail) => { answers.push({ done, fail }); }); },
    keepEdits: () => ({}), restoreEdits: () => {}, conversationLabel: (id: string) => "talk:" + id, requestAnimationFrame: (run: () => void) => { run(); return 0; },
    bubble: (entry: { text: string }) => new Node("div", "msg", entry.text), storeRecordEvent: (type: string) => type === "told",
    drawEntries: (target: Node, entries: { text: string }[], _between: unknown, conversation: string) => { drawnBy.push(conversation); for (const entry of entries) target.appendChild(new Node("div", "msg", entry.text)); },
    sideOutStale: () => {}, console,
  });
  vm.runInContext(`${NEXT_READ_JS}\n${CHAT_SYNC_JS}\n${NEXT_SESSION_JS}\n${NEXT_FORK_JS}\n${NEXT_BESIDE_JS}
    function forkHead(agent, fork) { return el("section", "fork-pane", "head:" + fork.id + ":" + fork.status); }
    function renderForkChip(fork, open) { var chip = el("button", "fork-chip", fork.title); chip.addEventListener("click", open); return chip; }
    function renderScreen() { var agent = next.agents[chat.agentId], open = besideTop(agent); if (open) besideDraw($("screen-body"), agent, open); else $("screen-body").replaceChildren(el("div", "list", "${LIST}")); }
    renderScreen();`, context);
  const run = <T>(code: string) => vm.runInContext(code, context) as T, settle = () => new Promise(resolve => setImmediate(resolve));
  return { run, body, asked, drawnBy, settle, answer: async (got: unknown) => { answers.shift()!.done(got); await settle(); }, fail: async () => { answers.shift()!.fail(new Error("offline")); await settle(); } };
}
const OPEN = `besideFork({ id: "pw-1", child: "fork/a", parent: "main", title: "Check the files", status: "running", light: true }, "sec")`;
const MIDDLE = `JSON.stringify([chat.agentId, chat.conversation, chat.entries, chat.live, chat.session])`;

test("a background run opens beside the conversation, drawn by the one thread; back returns to the list where it was left, and the middle never moves", async () => {
  const { run, body, asked, answer, drawnBy } = page(), middle = run<string>(MIDDLE);
  body.scrollTop = 140;
  run(OPEN);
  assert.match(asked[0]!, /sync=1&agent=sec&conversation=fork%2Fa$/);
  await answer({ entries: [{ kind: "text", role: "assistant", text: 'Found three.\nHANDOFF: {"status":"done"}' }], cursor: "e:5", live: null,
    forks: [{ id: "pw-1", child: "fork/a", parent: "main", status: "running", lastAt: "2026-12-24T01:00:00Z" }] });
  assert.equal(body.of("fork-pane")[0]!.textContent, "head:pw-1:running");
  assert.deepEqual(body.of("msg").map(node => node.textContent), ["Found three."], "the host's closing line is not its words");
  assert.equal(drawnBy.at(-1), "fork/a");
  assert.equal(body.of("beside-back")[0]!.textContent, "‹ ui.next.screen.backTo:ui.next.screen.out", "it says where back goes");
  body.of("beside-back")[0]!.clicks[0]!();
  assert.equal(body.text(), LIST);
  assert.equal(body.scrollTop, 140);
  assert.equal(run(MIDDLE), middle);
});

test("what happens in the run is drawn beside and not in the middle; what happens in the middle is not drawn beside", async () => {
  const { run, body, answer } = page(), middle = run<string>(MIDDLE);
  run(OPEN); await answer({ entries: [], cursor: "e:5", live: { text: "", doing: "" }, forks: [] });
  run(`besideEvent({ type: "tool_start", agentId: "sec", conversation: "fork/a", tool: "Read the page" }, "e:6")`);
  run(`besideEvent({ type: "text", agentId: "sec", conversation: "fork/a", delta: "Two so far" }, "e:7")`);
  assert.match(body.text(), /Read the page/); assert.match(body.text(), /Two so far/);
  assert.equal(run(MIDDLE), middle);
  run(`besideEvent({ type: "text", agentId: "sec", conversation: "main", delta: "said in the middle" }, "e:8")`);
  run(`besideEvent({ type: "text", agentId: "ada", conversation: "fork/a", delta: "another agent" }, "e:9")`);
  run(`besideEvent({ type: "text", agentId: "sec", conversation: "fork/z", delta: "another run" }, "e:10")`);
  assert.doesNotMatch(body.text(), /said in the middle|another agent|another run/);
});

test("words that arrive while the record is being read are neither lost nor said twice", async () => {
  const { run, body, answer } = page();
  run(OPEN);
  run(`besideEvent({ type: "text", agentId: "sec", conversation: "fork/a", delta: "one " }, "e:5")`);
  run(`besideEvent({ type: "text", agentId: "sec", conversation: "fork/a", delta: "two" }, "e:6")`);
  await answer({ entries: [], cursor: "e:5", live: { text: "one ", doing: "" }, forks: [] });
  assert.deepEqual(body.of("msg").map(node => node.textContent), ["one two"]);
});

test("a run that ends is read again, keeps its last words meanwhile, and its head says how it ended; an older record does not bring it back", async () => {
  const { run, body, asked, answer } = page();
  run(OPEN); await answer({ entries: [], cursor: "e:5", live: { text: "All done", doing: "" }, forks: [] });
  run(`besideEvent({ type: "fork_update", agentId: "sec", conversation: "main", fork: { id: "pw-1", child: "fork/a", parent: "main", status: "done", lastAt: "2026-12-24T02:00:00Z" } }, "e:6")`);
  run(`besideEvent({ type: "turn_finished", agentId: "sec", conversation: "fork/a" }, "e:7")`);
  assert.deepEqual(body.of("msg").map(node => node.textContent), ["All done"]);
  assert.equal(body.of("livebar").length, 0);
  assert.equal(asked.length, 2);
  await answer({ entries: [{ kind: "text", role: "assistant", text: "All done" }], cursor: "e:7", live: null,
    forks: [{ id: "pw-1", child: "fork/a", parent: "main", status: "running", lastAt: "2026-12-24T01:00:00Z" }] });
  assert.deepEqual(body.of("msg").map(node => node.textContent), ["All done"]);
  assert.equal(body.of("fork-pane")[0]!.textContent, "head:pw-1:done");
});

test("a run sent out by a run opens one deeper; back goes one step at a time, naming where", async () => {
  const { run, body, answer } = page();
  run(OPEN); await answer({ entries: [], cursor: "e:5", live: null, forks: [{ id: "pw-2", child: "fork/b", parent: "fork/a", title: "Count the rows", status: "running" }] });
  body.of("fork-chip")[0]!.clicks[0]!();
  await answer({ entries: [{ kind: "text", role: "assistant", text: "deeper" }], cursor: "e:6", live: null, forks: [] });
  assert.match(body.text(), /deeper/);
  assert.equal(body.of("beside-back")[0]!.textContent, "‹ ui.next.screen.backTo:Check the files");
  body.of("beside-back")[0]!.clicks[0]!();
  assert.equal(body.of("beside-here")[0]!.textContent, "Check the files");
  body.of("beside-back")[0]!.clicks[0]!();
  assert.equal(body.text(), LIST);
});

test("another tab or another agent shows its own; a late answer for a session that was left changes nothing; a failed read says so", async () => {
  const { run, body, answer, fail } = page();
  run(OPEN);
  run(`screen2.tab = "files"; renderScreen()`); assert.equal(body.text(), LIST);
  run(`screen2.tab = "out"; renderScreen()`); assert.equal(body.of("beside-session").length, 1, "back on its tab it is still open");
  run(`chat.agentId = "ada"; renderScreen()`); assert.equal(body.text(), LIST);
  run(`chat.agentId = "sec"; besideBack()`);
  await answer({ entries: [{ kind: "text", role: "assistant", text: "late" }], forks: [] });
  assert.equal(body.text(), LIST);
  run(OPEN); await fail();
  assert.match(body.text(), /ui.next.read.failed:offline/);
});
