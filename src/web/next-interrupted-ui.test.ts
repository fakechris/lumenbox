/**
 * An interrupted request on the page a person gets by default (INV-3568): the thread says it was interrupted, in the
 * page's words, and shows what the host recorded about this interruption, as text.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import vm from "node:vm";
import { tr } from "../i18n/messages.ts";
import { isBareContinue } from "../channels/commands.ts";
import { NEXT_RESULT_JS } from "./next-result-ui.ts";
import { NEXT_PAGE } from "./page-locale.ts";

class Node {
  children: Node[] = []; dataset: Record<string, string> = {}; open = false; type = ""; disabled = false; click = () => {};
  constructor(readonly tag: string, readonly cls = "", public textContent = "") {}
  appendChild(child: Node) { this.children.push(child); }
  addEventListener(_kind: string, listener: () => void) { this.click = listener; }
  all(): Node[] { return [this, ...this.children.flatMap(child => child.all())]; }
}
const SAID = "Bo did not finish what it was asked: <b>given up</b>. Whoever asked could not be told (inbox refused the write).";

for (const locale of ["zh", "en"] as const) {
  test(`${locale}: the default page draws an interrupted request's recorded reason under its own words, and nothing where none was recorded`, () => {
    const chat = { plan: null as unknown, entries: [] };
    const context = vm.createContext({ chat, el: (tag: string, cls?: string, text?: unknown) => new Node(tag, cls, text === undefined ? "" : String(text)), t: (key: string) => tr(key, locale), String, JSON });
    vm.runInContext(NEXT_RESULT_JS, context);
    const line = () => vm.runInContext("interruptedLine()", context) as Node | null;
    assert.equal(line(), null, "no progress read yet");
    chat.plan = { attention: { status: "waiting", wait: "interrupted", reason: "execution interrupted" } };
    assert.equal(line(), null, "a restart's own word: nothing was recorded about this one");
    chat.plan = { attention: { status: "waiting", wait: "dependency", said: SAID } };
    assert.equal(line(), null, "only an interruption");
    chat.plan = { attention: { status: "waiting", wait: "interrupted", reason: SAID, said: SAID } };
    const texts = line()!.all().map(node => node.textContent).filter(Boolean);
    assert.ok(texts.includes(locale === "zh" ? "执行已中断，当前请求仍保留" : "Execution interrupted; request retained"), texts.join(" | "));
    assert.ok(texts.includes(SAID), "the host's sentence as written, as text");
    assert.equal(line()!.all().find(node => node.tag === "details")!.open, true, "open: it is what the person needs to read");
    // The page that is served has the line in its thread, and the words for it.
    const served = NEXT_PAGE(locale);
    assert.match(served, /unreadBubbles\(thread, agent\); var cut = typeof interruptedLine === "function" && interruptedLine\(\); if \(cut\) thread\.appendChild\(cut\);/);
    assert.ok(served.includes(locale === "zh" ? "执行已中断，当前请求仍保留" : "Execution interrupted; request retained"));
  });
}

const UNREAD = "A fork's report (pw-1) for this request is on record and has not been read. Nothing is running for it and nothing will start by itself. Say something here to have it read and go on, or stop the request.";

for (const locale of ["zh", "en"] as const) {
  test(`${locale}: a request waiting on a fork's report nobody is coming to read says so, and offers to go on or to stop; going on sends the person's word and stopping opens the work`, () => {
    const chat = { plan: null as unknown, entries: [] };
    let draft = "", sent: string[] = [], opened: string[] = [], focused = 0, watching = false;
    const context = vm.createContext({ chat, el: (tag: string, cls?: string, text?: unknown) => new Node(tag, cls, text === undefined ? "" : String(text)), t: (key: string) => tr(key, locale), String, JSON,
      watchOnly: () => watching, chatTarget: () => "ada/main", chatDraft: () => draft, setChatDraft: (_key: string, value: string) => { draft = value; },
      sendMessage: () => { sent.push(draft); draft = ""; }, openPanel: (id: string) => { opened.push(id); }, $: () => ({ focus: () => { focused++; } }) });
    vm.runInContext(NEXT_RESULT_JS, context);
    const line = () => vm.runInContext("interruptedLine()", context) as Node, button = (mark: string) => line().all().find(node => node.dataset[mark] === "1");
    chat.plan = { attention: { status: "waiting", wait: "interrupted", said: UNREAD, unread: ["pw-1"], taskId: "t1" } };
    const texts = line().all().map(node => node.textContent).filter(Boolean);
    assert.ok(texts.includes(locale === "zh" ? "有分身的报告还没有读，不会自动继续" : "A fork's report has not been read; nothing continues by itself"), texts.join(" | "));
    assert.ok(texts.includes(UNREAD), "and which report, as the host wrote it");
    button("unreadContinue")!.click();
    assert.deepEqual(sent, [locale === "zh" ? "继续" : "Continue"], "going on is the person's word, sent as they would type it");
    assert.equal(isBareContinue(sent[0]!), true, "and it is the word the host reads as going on with the request");
    draft = "wait, first tell me"; button("unreadContinue")!.click();
    assert.deepEqual([sent.length, draft, focused], [1, "wait, first tell me", 1], "a draft of their own is left alone: they send what they wrote");
    button("unreadStop")!.click();
    assert.deepEqual(opened, ["t1"], "stopping is done where a piece of work is stopped");
    chat.plan = { attention: { status: "waiting", wait: "interrupted", said: UNREAD, unread: ["pw-1"] } };
    assert.equal(button("unreadStop"), undefined, "a request with no work of its own to open has no such button");
    watching = true;
    assert.deepEqual([button("unreadContinue"), line().all().some(node => node.textContent === UNREAD)], [undefined, true], "someone who may only watch reads it and is offered nothing");
    chat.plan = { attention: { status: "waiting", wait: "interrupted", reason: SAID, said: SAID } };
    assert.equal(line().all().some(node => node.tag === "button"), false, "any other interruption has no buttons");
  });
}
