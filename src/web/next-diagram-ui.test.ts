/**
 * Diagrams on the page: which code blocks are drawn, what is shown while one is written or when it cannot be read, and
 * that nothing a drawing says reaches the page as markup. The parser here is a stand-in with only what is asked of it:
 * what a browser's own does with a drawing is a browser's to show.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import markdownit from "markdown-it";
import { MARKDOWN_OPTIONS } from "./markdown.ts";
import { NEXT_DIAGRAM_JS } from "./next-diagram-ui.ts";

function page() {
  const markdown = markdownit(MARKDOWN_OPTIONS), observed: unknown[] = [];
  let theme = "light", changed = () => {}, parses = 0;
  const shown: { src: string; source: string }[] = [];
  /** Reads `<svg …>…</svg>` and nothing else; what is put in front of its content is kept to be looked at. */
  class DOMParser {
    parseFromString(source: string, type: string) {
      parses += 1;
      assert.equal(type, "text/html");
      const found = /^\s*<svg([^>]*)>([\s\S]*)<\/svg>\s*$/.exec(source);
      const attrs = new Map([...(found?.[1] ?? "").matchAll(/([\w-]+)="([^"]*)"/g)].map(match => [match[1]!, match[2]!] as [string, string]));
      let inner = found?.[2] ?? "";
      const svg = {
        localName: "svg", getAttribute: (name: string) => attrs.get(name) ?? null, setAttribute: (name: string, value: unknown) => attrs.set(name, String(value)),
        querySelector: (tag: string) => { const words = new RegExp(`<${tag}>([^<]*)`).exec(inner)?.[1]; return words === undefined ? null : { textContent: words }; },
        insertAdjacentHTML: (_where: string, html: string) => { inner = html + inner; },
        toString: () => `<svg ${[...attrs].map(([name, value]) => `${name}="${value}"`).join(" ")}>${inner}</svg>`,
      };
      return { body: { firstElementChild: found ? svg : null, children: found ? [svg] : [] } };
    }
  }
  const document = {
    documentElement: { getAttribute: () => theme },
    querySelectorAll: () => shown.map(one => Object.assign(one, { closest: () => ({ querySelector: () => ({ textContent: one.source }) }) })),
  };
  class MutationObserver { constructor(run: () => void) { changed = run; } observe(_node: unknown, options: unknown) { observed.push(options); } }
  class XMLSerializer { serializeToString(node: unknown) { return String(node); } }
  new Function("document", "DOMParser", "XMLSerializer", "MutationObserver", "markdown", "t", NEXT_DIAGRAM_JS)(document, DOMParser, XMLSerializer, MutationObserver, markdown, (key: string) => key);
  return { markdown, observed, shown, parses: () => parses, use: (name: string) => { theme = name; changed(); } };
}
const block = (svg: string) => `Before\n\n\`\`\`svg\n${svg}\n\`\`\`\n\nAfter`;
const drawingIn = (html: string) => decodeURIComponent(/src="data:image\/svg\+xml;charset=utf-8,([^"]*)"/.exec(html)?.[1] ?? "");
const SVG = '<svg viewBox="0 0 680 90" width="100%"><title>Login</title><desc>Page to API.</desc><rect class="c-blue"/></svg>';

test("an svg block is an image of the size it says, described by its own words, with its source folded under it", () => {
  const html = page().markdown.render(block(SVG));
  assert.match(html, /<p>Before<\/p>[\s\S]*<img src="data:[^"]+" alt="Login\. Page to API\." width="680" height="90"[\s\S]*<p>After<\/p>/);
  assert.match(html, /<details class="diagram-source" data-fold-key="[^"]+"><summary>ui\.next\.diagram\.source<\/summary><pre><code class="language-svg">&lt;svg/);
  const drawn = drawingIn(html);
  assert.match(drawn, /^<svg viewBox="0 0 680 90" width="680" height="90"><style>/);
  assert.match(drawn, /\.c-blue\{--node-bg:#e6eefa/, "it carries the light page's colours, since an image cannot see the page's");
});

test("every other block, and svg written without one, stays the text it was", () => {
  const drawing = page().markdown, plain = markdownit(MARKDOWN_OPTIONS);
  for (const text of ["```html\n<b>x</b>\n```", "```\n<svg></svg>\n```", "```ts\nsvg()\n```", SVG, "`svg`"]) assert.equal(drawing.render(text), plain.render(text));
});

test("half a drawing is a line while the reply is being written, and its source once it is over", () => {
  const { markdown } = page(), half = "```svg\n<svg viewBox=\"0 0 680 90\"><rect";
  assert.equal(markdown.render(half, { live: true }), '<div class="diagram diagram-wait">ui.next.diagram.drawing</div>');
  for (const text of [half, block("not a drawing</svg>"), block("<svg><rect/></svg>")]) {
    const html = markdown.render(text);
    assert.match(html, /ui\.next\.diagram\.unreadable[\s\S]*<details[^>]* open>[\s\S]*<code class="language-svg">/);
    assert.doesNotMatch(html, /<img|<svg|<rect/);
  }
});

test("nothing a drawing says becomes markup of the page", () => {
  const html = page().markdown.render(block('<svg viewBox="0 0 9 9" onload="steal()"><title>a" onerror="steal()</title><script>steal()</script></svg>'));
  assert.doesNotMatch(html, /<svg|<script|"\s*onerror=/i, "it is only ever an image's address, its description and escaped source");
  assert.equal([...html.matchAll(/<img/g)].length, 1);
});

test("a change of theme draws what is on the page again in that theme's colours, and a drawing is read once a theme", () => {
  const one = page();
  one.markdown.render(block(SVG)); one.markdown.render(block(SVG));
  assert.equal(one.parses(), 1, "a live reply is rendered at every word");
  assert.deepEqual(one.observed, [{ attributes: true, attributeFilter: ["data-theme"] }]);
  one.shown.push({ src: "old", source: SVG + "\n" });
  one.use("dark");
  assert.match(decodeURIComponent(one.shown[0]!.src), /\.c-blue\{--node-bg:#1b2c45/);
});
