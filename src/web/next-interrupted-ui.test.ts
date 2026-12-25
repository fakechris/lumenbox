/**
 * An interrupted request on the page a person gets by default (INV-3568): the thread says it was interrupted, in the
 * page's words, and shows what the host recorded about this interruption, as text.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import vm from "node:vm";
import { tr } from "../i18n/messages.ts";
import { NEXT_RESULT_JS } from "./next-result-ui.ts";
import { NEXT_PAGE } from "./page-locale.ts";

class Node {
  children: Node[] = []; dataset: Record<string, string> = {}; open = false;
  constructor(readonly tag: string, readonly cls = "", public textContent = "") {}
  appendChild(child: Node) { this.children.push(child); }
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
