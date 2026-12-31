/**
 * Tests for the chat feed's Markdown configuration.
 *
 * The renderer itself is markdown-it and is tested upstream; what is worth testing
 * here is the configuration, because that is where this application's guarantees are.
 * html:false is the reason model output cannot become markup — the same job a
 * sanitizer would do — so it is asserted rather than assumed, against the exact
 * options object the page is handed.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import markdownit from "markdown-it";
import { a2uiPath, MARKDOWN_OPTIONS, vendorPath } from "./markdown.ts";
import katex from "katex";
import { NEXT_MATH_JS } from "./next-math-ui.ts";
import { NEXT_DOCUMENT_JS } from "./next-document-ui.ts";
import { NEXT_PAGE } from "./page-locale.ts";
import { runInNewContext } from "node:vm";

import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";

useTempDirCleanup();

const md = markdownit(MARKDOWN_OPTIONS);

test("Chinese prose before a word closes its own bold pair, leaving code, escapes and links alone", () => {
  const markdown = markdownit(MARKDOWN_OPTIONS);
  runInNewContext(NEXT_DOCUMENT_JS, { markdown });
  const lines = markdown.render("- **安排：**周末检查 **三次**\n- **编号：**A2\n- **总数：**12\n- **附件：**[清单](list.md)");
  assert.match(lines, /<strong>安排：<\/strong>周末检查 <strong>三次<\/strong>/);
  assert.match(lines, /<strong>编号：<\/strong>A2/);
  assert.match(lines, /<strong>总数：<\/strong>12/);
  assert.match(lines, /<strong>附件：<\/strong><a href="list.md">清单<\/a>/);
  const sentence = "已核实：**Xcode 自带的 `simctl` 能启动模拟器，但不能完成点击。**还需要接入 XCUITest。";
  for (const live of [true, false]) {
    assert.match(markdown.render(sentence, { live }), /已核实：<strong>Xcode 自带的 <code>simctl<\/code> 能启动模拟器，但不能完成点击。<\/strong>还需要/);
  }
  assert.match(markdown.render("**团队。**本次"), /<strong>团队。<\/strong>本次/);
  for (const sample of ["已完成。**下一步**", "**未闭合。*继续", "`**团队。**本次`", "**早晨**计划：**浇水**", "说明：**正常**", "**计划：**", "\\*\\*计划：**周末", "`**计划：**周末`", "```\n**计划：**周末\n```", "[计划](javascript:bad)", "<b>text</b>"]) {
    assert.equal(markdown.render(sample), md.render(sample), sample);
  }
});

test("markup in the model's text is escaped, not parsed", () => {
  const html = md.render('<img src=x onerror="alert(1)"> & <b>bold</b>');
  assert.ok(!html.includes("<img"), html);
  assert.ok(!html.includes("<b>"), html);
  assert.ok(html.includes("&lt;img"), html);
  assert.ok(html.includes("&amp;"), html);
});

test("links that could execute are not linked", () => {
  const hostile = md.render("[click](javascript:alert(1))");
  assert.ok(!hostile.includes("<a href=\"javascript"), hostile);

  const safe = md.render("[docs](https://example.com/a?b=1)");
  assert.ok(safe.includes('href="https://example.com/a?b=1"'), safe);
});

test("task prose uses the shared safe renderer without opening paths in the selected agent's box", () => {
  const page = NEXT_PAGE("en");
  const source = /function rich\(text, name\) \{[\s\S]*?\n\}/.exec(page)?.[0];
  assert.ok(source);
  const scope = { markdown: md as typeof md | null, el: () => ({ querySelectorAll: () => [] }) };
  const render = runInNewContext(`${source}; rich`, scope) as (s: string) => {innerHTML:string; textContent:string};
  const input = "## Request\n\n**Verify** `research/report.md`\n\n<img src=x onerror=alert(1)>\n\n[unsafe](javascript:alert(1))";
  const html = render(input).innerHTML;
  assert.match(html, /<h2>Request<\/h2>/);
  assert.match(html, /<strong>Verify<\/strong>/);
  assert.doesNotMatch(html, /<img|href="javascript:|SELECTED AGENT/);
  scope.markdown = null;
  assert.equal(render(input).textContent, input);
});

test("tables render as tables", () => {
  const html = md.render("| model | ctx |\n|---|---:|\n| claude-opus-5 | 1M |");
  assert.ok(html.includes("<table>"), html);
  assert.ok(html.includes("<th>model</th>"), html);
  assert.ok(html.includes("<td>claude-opus-5</td>"), html);
  assert.ok(/style="text-align:right"/.test(html), html);
});

test("a table with an empty header row still renders", () => {
  // Agents write this shape when the table is really a two-column list of facts.
  const html = md.render("| | |\n|---|---|\n| API | api.x.ai |");
  assert.ok(html.includes("<table>"), html);
  assert.ok(html.includes("<td>API</td>"), html);
});

test("fenced code keeps its content and its language", () => {
  const html = md.render("```sh\nif [ $a -lt $b ]; then echo '<x>'; fi\n```");
  assert.ok(html.includes('class="language-sh"'), html);
  assert.ok(html.includes("&lt;x&gt;"), html);
  assert.ok(!html.includes("<strong>"), html);
});

test("a fence that has not closed yet still renders as code", () => {
  // The normal state mid-stream: the model has opened a block and is still writing.
  const html = md.render("here you go:\n\n```sh\nls -la\ncat file");
  assert.ok(html.includes("<pre><code"), html);
  assert.ok(html.includes("ls -la\ncat file"), html);
  assert.ok(!html.includes("```"), html);
});

test("a single newline is a line break", () => {
  assert.equal(md.render("one\ntwo").trim(), "<p>one<br>\ntwo</p>");
});

test("identifiers are left alone", () => {
  const html = md.render("call display_index_for and snake_case_name");
  assert.ok(!html.includes("<em>"), html);
  assert.ok(html.includes("display_index_for"), html);
});

test("the vendored browser build is present", () => {
  // The page loads this by URL; a missing or renamed file would only surface as a
  // feed that silently stopped formatting.
  const path = vendorPath();
  assert.ok(existsSync(path), `not found: ${path}`);
  // Must be the UMD build: the page expects a global, and the ESM build defines none.
  assert.ok(path.endsWith("markdown-it.umd.min.js"), path);
});

test("the ShowUI bundle is looked for in the box's vendor dir, then beside the bundle, then the repository's vendor/ (docs/79)", () => {
  const saved = process.env.AGENTBOX_VENDOR_DIR;
  const repository = fileURLToPath(new URL("../../vendor/a2ui.js", import.meta.url));
  // The image's layout: /opt/hostd/hostd.mjs with /opt/hostd/vendor/a2ui.js beside it.
  const image = tempDir("a2ui-");
  mkdirSync(join(image, "vendor"));
  writeFileSync(join(image, "vendor", "a2ui.js"), "");
  const bundle = pathToFileURL(join(image, "hostd.mjs")).href;
  try {
    delete process.env.AGENTBOX_VENDOR_DIR;
    assert.equal(a2uiPath(), repository);
    // INV-2081: no AGENTBOX_VENDOR_DIR (the Kubernetes organisation pod) — the bundle's own
    // vendor/ is found, not /vendor/a2ui.js two directories above /opt/hostd.
    assert.equal(a2uiPath(bundle), join(image, "vendor", "a2ui.js"));
    process.env.AGENTBOX_VENDOR_DIR = "/nonexistent-vendor-dir";
    assert.equal(a2uiPath(), repository, "a missing box copy falls through to the repository's");
    process.env.AGENTBOX_VENDOR_DIR = join(image, "vendor");
    assert.equal(a2uiPath(), join(image, "vendor", "a2ui.js"));
  } finally {
    if (saved === undefined) delete process.env.AGENTBOX_VENDOR_DIR; else process.env.AGENTBOX_VENDOR_DIR = saved;
    rmSync(image, { recursive: true, force: true });
  }
});

test("math runs before Markdown escapes but not inside code, prices or raw HTML", () => {
  const markdown = markdownit(MARKDOWN_OPTIONS);
  runInNewContext(NEXT_MATH_JS, { markdown, window: { katex } });
  const result = markdown.render(String.raw`给定 \(x_i\) 和 $y^2$：
\[
\sum_{i=1}^{54} x_i
\]

$$\frac{a}{b}$$`);
  assert.match(result, /<msub>/);
  assert.match(result, /<msup>/);
  assert.match(result, /<munderover>/);
  assert.match(result, /<mfrac>/);
  assert.equal(result.match(/display="block"/g)?.length, 2);
  for (const sample of ["$5 and $10", "\\$x\\$", "`\\(x\\)`", "```tex\n$$x$$\n```", "unfinished $x"]) {
    assert.equal(markdown.render(sample), md.render(sample), sample);
  }
  const unsafe = markdown.render(String.raw`$\href{javascript:bad}{x}$ $\includegraphics{https://example.org}$ \(\bad<img src=x>\)`);
  assert.doesNotMatch(unsafe, /<a |<img|<script|<mglyph/);
  assert.ok(unsafe.includes(String.raw`\(\bad&lt;img src=x&gt;\)`));
});
