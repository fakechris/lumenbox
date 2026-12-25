/** Diagrams in a reply: the colours a drawing may use can be read, the guide names only what the page knows, and a chat gets words. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { DIAGRAM_COLORS, DIAGRAM_PAGE, closeDiagrams, diagramPrelude, diagramsIn, type DiagramTheme, withDiagrams, withoutDrawings } from "./diagram.ts";
import { DIAGRAM_EXAMPLE, DRAW_A_DIAGRAM } from "./diagram-skill.ts";
import { NEXT_PAGE } from "../web/page-locale.ts";

const THEMES: readonly DiagramTheme[] = ["light", "dark"];
const luminance = (hex: string): number => {
  const [r, g, b] = [1, 3, 5].map(at => Number.parseInt(hex.slice(at, at + 2), 16) / 255).map(c => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
};
const contrast = (a: string, b: string): number => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
};

/** The page's own colours, off the page as it is served: `{ light, dark }` of one variable. */
function pageToken(name: string): Record<DiagramTheme, string> {
  const css = /<style>([\s\S]*?)<\/style>/.exec(NEXT_PAGE("en"))![1]!;
  const of = (selector: string) => new RegExp(`--${name}: (#[0-9a-f]{6})`).exec(css.slice(css.indexOf(selector)))![1]!;
  return { light: of(":root {"), dark: of('html[data-theme="dark"] {') };
}

test("every word in a drawing can be read on what it stands on, in the light page and the dark one", () => {
  const paper = pageToken("bg");
  for (const theme of THEMES) {
    for (const [name, colors] of Object.entries(DIAGRAM_COLORS)) {
      for (const words of ["text", "sub"] as const) {
        const ratio = contrast(colors[theme][words], colors[theme].bg);
        assert.ok(ratio >= 4.5, `${theme} ${name} ${words}: ${ratio.toFixed(2)}`);
      }
    }
    for (const words of ["text", "muted"] as const) assert.ok(contrast(DIAGRAM_PAGE[theme][words], paper[theme]) >= 4.5, `${theme} ${words}`);
    assert.ok(contrast(DIAGRAM_PAGE[theme].line, paper[theme]) >= 3, `${theme} line`);
  }
});

test("words outside a box are the page's own text and muted colours", () => {
  const text = pageToken("text"), muted = pageToken("muted");
  for (const theme of THEMES) assert.deepEqual(DIAGRAM_PAGE[theme], { ...DIAGRAM_PAGE[theme], text: text[theme], muted: muted[theme] });
});

test("the guide's example uses only classes the page has a style for, and no colour of its own", () => {
  const style = diagramPrelude("light");
  const classes = new Set([...DIAGRAM_EXAMPLE.matchAll(/class="([^"]+)"/g)].flatMap(match => match[1]!.split(" ")));
  assert.ok(classes.size >= 5, "the example shows boxes, words and arrows");
  for (const name of classes) assert.ok(style.includes(`.${name}`), `${name} has no style`);
  assert.doesNotMatch(DIAGRAM_EXAMPLE, /#[0-9a-f]{3,6}\b|<style|\n\s*\n/i);
  assert.ok(DRAW_A_DIAGRAM.content.includes(DIAGRAM_EXAMPLE));
});

test("a reader that cannot draw gets the title and the description where the drawing stood, and the rest as written", () => {
  const say = (title: string, desc: string) => `<${title}|${desc}>`;
  assert.equal(withoutDrawings(`Here:\n\n\`\`\`svg\n${DIAGRAM_EXAMPLE}\n\`\`\`\n\nThat is all.`, say).replace(/\|.*>/, "|…>"), "Here:\n\n<How an order is processed|…>\n\nThat is all.");
  assert.equal(withoutDrawings("```svg\n<svg><title>R&amp;D\n flow</title></svg>\n```", say), "<R&D flow|>");
  assert.equal(withoutDrawings("a\n```svg\n<svg><title>Half</title><rect", say), "a\n<Half|>", "a reply still being written");
  assert.equal(withoutDrawings("a\n```svg", say), "a\n<|>");
  const two = "```svg\n<svg><title>1</title></svg>\n```\nbetween\n```svg\n<svg><title>2</title></svg>\n```";
  assert.equal(withoutDrawings(two, say), "<1|>\nbetween\n<2|>");
  assert.equal(withoutDrawings("1. One\n\n    ```svg\n    <svg><title>In a list</title></svg>\n    ```\n2. Two", say), "1. One\n\n<In a list|>\n2. Two");
  const code = "```html\n<svg><title>x</title></svg>\n```\nand `svg`, and\n```ts\nsvg\n```";
  assert.equal(withoutDrawings(code, say), code, "only the one language is a drawing");
});

test("a diagram is what the page reads as one: in a quote or a list, any fence, and never an example inside other code", () => {
  const say = (title: string) => `<${title}>`, svg = "<svg><title>T</title></svg>";
  for (const [text, words] of [
    [`~~~svg\n${svg}\n~~~`, "<T>"], [`\`\`\`\`SVG wide\n${svg}\n\`\`\`\``, "<T>"],
    [`> Look:\n>\n> \`\`\`svg\n> ${svg}\n> \`\`\`\n>\n> Yes.`, "> Look:\n>\n> <T>\n>\n> Yes."],
    [`- \`\`\`svg\n  ${svg}\n  \`\`\`\n- two`, "- <T>\n- two"],
  ] as const) {
    assert.deepEqual(diagramsIn(text), [svg], text);
    assert.equal(withoutDrawings(text, say), words);
    assert.deepEqual(diagramsIn(withDiagrams(text, () => "<svg>\n</svg>")), ["<svg>\n</svg>"], "a new drawing stays in the quote or the list");
  }
  for (const text of [`\`\`\`\`md\n\`\`\`svg\n${svg}\n\`\`\`\n\`\`\`\``, `\`\`\`svg-extra\n${svg}\n\`\`\``, `\`\`\`svg+xml\n${svg}\n\`\`\``]) {
    assert.deepEqual(diagramsIn(text), [], text);
    assert.equal(withoutDrawings(text, say), text);
  }
  assert.equal(withoutDrawings("```svg\n<svg><title>API &#8594; Worker &#x00002192; &#00008594; &#0; &nope;</title></svg>\n```", say), "<API → Worker → → &#0; &nope;>");
});

test("a drawing that was cut ends where it was cut, so what the host adds after it is still read", () => {
  const cut = "Two parts.\n\n```svg\n<svg><title>Half</title><rect", notice = "\n\nNot checked: the export.";
  assert.equal(closeDiagrams(cut), `${cut}\n\`\`\``);
  assert.match(withoutDrawings(closeDiagrams(cut) + notice, title => title), /Half\n\nNot checked: the export\.$/);
  assert.equal(closeDiagrams("```svg"), "```svg\n```");
  for (const whole of ["No drawing.", "```svg\n<svg></svg>\n```", "```svg\n<svg></svg>\n```\n\nDone.\n", "> ```svg\n> <svg></svg>\n> ```"]) assert.equal(closeDiagrams(whole), whole);
});
