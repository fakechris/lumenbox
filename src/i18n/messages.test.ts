/**
 * The bundle (INV-544): both languages carry the same keys and the same placeholders, and
 * a missing one is caught here rather than by somebody reading a screen with `card.done`
 * printed on it.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { MESSAGES, tr } from "./messages.ts";
import { LOCALES } from "./locale.ts";

const placeholdersOf = (text: string): string[] => [...text.matchAll(/\{(\w+)\}/g)].map(match => match[1]!).sort();

test("every language has every key, with the same placeholders in each", () => {
  const keys = Object.keys(MESSAGES.zh).sort();
  assert.ok(keys.length > 1000, "the bundle is the chat's and the page's whole vocabulary, not a sample");
  for (const locale of LOCALES) {
    assert.deepEqual(Object.keys(MESSAGES[locale]).sort(), keys, `${locale} has a different key set`);
    for (const key of keys) {
      assert.deepEqual(
        placeholdersOf(MESSAGES[locale][key]!),
        placeholdersOf(MESSAGES.zh[key]!),
        `${locale}.${key} does not fill the same blanks`
      );
      // Only an English inflection may be nothing in Chinese: "3 call" + "s".
      if (!(locale === "zh" && key.startsWith("ui.plural."))) assert.notEqual(MESSAGES[locale][key]!.trim(), "", `${locale}.${key} is empty`);
    }
  }
});

test("a message is filled, and an unknown key is not a blank screen", () => {
  assert.equal(tr("card.done", "zh"), "已完成");
  assert.equal(tr("card.done", "en"), "done");
  assert.equal(tr("task.accepted", "en", { task: "t12" }), "Right, t12 counts as done.");
  assert.equal(tr("task.accepted", "zh", { task: "t12" }), "好,t12 算完成了。");
  // A blank nobody filled stays visible rather than becoming an empty gap.
  assert.match(tr("ack.queued", "en", { who: "Ada" }), /\{ahead\}/);
  // An unknown key reads as itself, which is ugly and findable — the parity test above is
  // what stops it ever shipping.
  assert.equal(tr("nothing.like.this", "en"), "nothing.like.this");
  assert.equal(tr("card.done"), "已完成", "the default locale is what every chat string here already was");

  // INV-2311: a Chinese name sits in a Chinese sentence with no space; a Latin name or a number keeps one.
  assert.equal(tr("ui.first.talkTo", "zh", { name: "助手" }), "和助手对话");
  assert.equal(tr("ui.first.talkTo", "zh", { name: "Ada" }), "和 Ada 对话");
  assert.equal(tr("ui.first.talkTo", "en", { name: "助手" }), "Talk to 助手");
  // No Chinese template keeps a space beside a blank: the space is the filler's to decide. The desktop shell fills its own words (shell-words.ts).
  const spaced = Object.entries(MESSAGES.zh).filter(([key, text]) => !key.startsWith("shell.") && /[㐀-鿿] +\{\w+\}|\{\w+\} +[㐀-鿿]/.test(text)).map(([key]) => key);
  assert.deepEqual(spaced, []);
});

test("every word the page names is in both languages, and a word inside a script cannot break out of its string (INV-1684)", async () => {
  const { keysIn } = await import("../web/page-locale.ts");
  const { uiSources, templatesIn } = await import("./ui-literals.ts");
  const inScript = new Set<string>();
  for (const { kind, raw: template } of uiSources().flatMap(source => templatesIn(source.text))) {
    for (const key of keysIn(template)) {
      for (const locale of LOCALES) assert.ok(key in MESSAGES[locale], `the page names {{${key}}}, which ${locale} does not have`);
    }
    const scripts = kind === "script" ? [template] : [...template.matchAll(/<script\b(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gi)].map(match => match[1]!);
    for (const script of scripts) for (const key of keysIn(script)) inScript.add(key);
  }
  // The current page reads most words through t(), from the JSON dictionary.
  const { NEXT_HTML } = await import("../web/next-page-ui.ts");
  const lookups = new Set([...NEXT_HTML.matchAll(/\bt\("(ui\.[\w.-]+)"\s*[,)]/g)].map(match => match[1]!));
  assert.ok(lookups.size > 500, "the script's words are found");
  for (const key of lookups) for (const locale of LOCALES) assert.ok(key in MESSAGES[locale], locale + "." + key);
  for (const key of inScript) {
    for (const locale of LOCALES) {
      // The page's script puts these into HTML as often as into text, so neither reading may differ.
      assert.doesNotMatch(MESSAGES[locale][key]!, /[<>"\\]/, `${locale}.${key} lands inside a script string: no < > " or backslash`);
    }
  }
});

test("page notices do not fall back to untranslated sentences in either language", () => {
  const literal = new Set([
    "ui.next.lang.zh", "ui.setup.agentWhy", // language and template names
    "ui.settings.bind-code", "ui.settings.involute-actor-id", "ui.next.card.actionLine", // commands and wire syntax
    "ui.next.model.wire.anthropic", "ui.next.model.wire.openai", // protocol names
  ]);
  const leaks = Object.keys(MESSAGES.zh).filter(key => !literal.has(key) &&
    ((!/\p{Script=Han}/u.test(MESSAGES.zh[key]!) && /\b[a-z]{2,} [a-z]{2,}\b/i.test(MESSAGES.zh[key]!)) ||
      /\p{Script=Han}/u.test(MESSAGES.en[key]!)));
  assert.deepEqual(leaks, [], "translate page copy and keep exceptions limited to literal names or syntax");
});
