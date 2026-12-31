import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  DEFAULT_PRODUCT_BRAND, brandHomeHtml, brandLoginTitle, brandSignInHeading, installProductBrand, productBrandFromJson, readProductBrand,
} from "./brand.ts";
import { localizePage } from "./page-locale.ts";
import { NEXT_HTML } from "./next-page-ui.ts";
import { signInPage } from "./public-sign-in.ts";
import { LOGIN_HTML } from "./login-html.ts";
import { signInRecoveryPage } from "./server-pages.ts";

const example = {
  name: "Example",
  href: "https://example.com/",
  title: "Example",
};

function withFile(body: string): string {
  const dir = mkdtempSync(join(tmpdir(), "lumenbox-brand-"));
  const path = join(dir, "brand.json");
  writeFileSync(path, body);
  return path;
}

test("no brand file keeps LumenBox, and the word is not a link", () => {
  assert.deepEqual(readProductBrand({}), DEFAULT_PRODUCT_BRAND);
  assert.deepEqual(readProductBrand({ AGENTBOX_BRAND_FILE: "  " }), DEFAULT_PRODUCT_BRAND);
  const home = brandHomeHtml(DEFAULT_PRODUCT_BRAND);
  assert.match(home, /^<span class="brand-home">/);
  assert.doesNotMatch(home, /<a /);
  assert.match(home, />L<\/span><span class="brand-title">LumenBox<\/span>/);
});

test("a brand file supplies the name, the link, the title, and the mark", () => {
  const path = withFile(`${JSON.stringify(example)}\n`);
  try {
    const brand = readProductBrand({ AGENTBOX_BRAND_FILE: path });
    assert.deepEqual(brand, { name: "Example", title: "Example", mark: "E", href: "https://example.com/" });
    const home = brandHomeHtml(brand);
    assert.match(home, /<a class="brand-home" href="https:\/\/example.com\/" target="_blank" rel="noopener noreferrer">/);
    assert.match(home, />E<\/span><span class="brand-title">Example<\/span>/);
    assert.equal(brandLoginTitle(brand, "zh"), "Example — 登录");
    assert.equal(brandLoginTitle(brand, "en"), "Example — sign in");
    assert.equal(brandSignInHeading(brand, "zh"), "登录 Example");
    assert.equal(brandSignInHeading(brand, "en"), "Sign in to Example");
  } finally {
    rmSync(join(path, ".."), { recursive: true, force: true });
  }
});

test("title and mark can differ from the name, and a missing href is not a link", () => {
  const brand = productBrandFromJson({ name: "Example", title: "Example console", mark: "L" });
  assert.equal(brand.title, "Example console");
  assert.equal(brand.mark, "L");
  assert.equal(brand.href, undefined);
});

test("a brand file that cannot be used refuses to start as that name", () => {
  const missing = join(tmpdir(), "lumenbox-brand-missing.json");
  assert.throws(() => readProductBrand({ AGENTBOX_BRAND_FILE: missing }), /could not be read/);
  const path = withFile("{");
  try {
    assert.throws(() => readProductBrand({ AGENTBOX_BRAND_FILE: path }), /is not JSON/);
  } finally {
    rmSync(join(path, ".."), { recursive: true, force: true });
  }
  assert.throws(() => productBrandFromJson([]), /JSON object/);
  assert.throws(() => productBrandFromJson({ name: "Example", url: "https://example.com/" }), /unknown field url/);
  assert.throws(() => productBrandFromJson({ name: "Example", href: "javascript:alert(1)" }), /http or https/);
  assert.throws(() => productBrandFromJson({ name: "Example", href: "https://user:secret@example.com/" }), /username or password/);
  assert.throws(() => productBrandFromJson({ name: "Ex\nample" }), /control character/);
  assert.equal(productBrandFromJson({ name: "<Tag>" }).name, "<Tag>");
});

test("the sidebar escapes the name and the link", () => {
  const home = brandHomeHtml({ name: "A<B>&", title: "A<B>&", mark: "A", href: "https://example.com/?a=1&b=2" });
  assert.match(home, /href="https:\/\/example.com\/\?a=1&amp;b=2"/);
  assert.match(home, /<span class="brand-title">A&lt;B&gt;&amp;<\/span>/);
  assert.doesNotMatch(home, /<B>/);
});

test("the pages draw the installed brand, and the default stays LumenBox", () => {
  installProductBrand(productBrandFromJson(example));
  try {
    const next = localizePage(NEXT_HTML, "en");
    assert.match(next, /<title>Example<\/title>/);
    assert.match(next, /href="https:\/\/example.com\/"/);
    assert.match(next, /class="brand-title">Example</);
    const login = localizePage(LOGIN_HTML, "zh");
    assert.match(login, /<title>Example — 登录<\/title>/);
    assert.match(login, /<h1>登录 Example<\/h1>/);
    const recovery = signInRecoveryPage("sign-in-required", "en");
    assert.match(recovery, /<title>Sign in to Example — Example<\/title>/);
    assert.match(recovery, /<h1>Sign in to Example<\/h1>/);
    const recoveryZh = signInRecoveryPage("sign-in-required", "zh");
    assert.match(recoveryZh, /<h1>请登录 Example<\/h1>/);
    assert.match(recovery, /href="https:\/\/example.com\/"/);
  } finally {
    installProductBrand(DEFAULT_PRODUCT_BRAND);
  }
  const next = localizePage(NEXT_HTML, "en");
  assert.match(next, /<title>LumenBox<\/title>/);
  assert.match(next, /aria-hidden="true">L<\/span><span class="brand-title">LumenBox<\/span>/);
  assert.doesNotMatch(next, /<a class="brand-home"/);
  const login = localizePage(LOGIN_HTML, "en");
  assert.match(login, /<title>LumenBox — sign in<\/title>/);
  assert.match(login, /<h1>Sign in to LumenBox<\/h1>/);
  const recovery = signInRecoveryPage("sign-in-required", "en");
  assert.match(recovery, /<title>Sign in to LumenBox — LumenBox<\/title>/);
  assert.match(recovery, /<h1>Sign in to LumenBox<\/h1>/);
  assert.match(recovery, /aria-hidden="true">L<\/span><span class="brand-title">LumenBox<\/span>/);
  assert.doesNotMatch(recovery, /<a class="brand-home"/);
});

test("the web server installs the brand file before it listens", () => {
  const source = readFileSync(new URL("./server.ts", import.meta.url), "utf8");
  const start = source.indexOf("async function startHeldServer");
  const listen = source.indexOf("server.listen", start);
  const install = source.indexOf("installProductBrand(readProductBrand(process.env))", start);
  assert.ok(start > 0 && install > start && listen > install);
});

test("custom artwork is embedded with escaped metadata, without publishing paths or fallback branding", () => {
  const file = withFile(JSON.stringify({ name: "North & South", title: "Team desk", description: 'A "desk" <here>', logo: "private-symbol.png", favicon: "small.svg" }));
  const dir = join(file, "..");
  try {
    writeFileSync(join(dir, "private-symbol.png"), Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=", "base64"));
    writeFileSync(join(dir, "small.svg"), '<svg xmlns="http://www.w3.org/2000/svg"><circle r="2"/></svg>');
    installProductBrand(readProductBrand({ AGENTBOX_BRAND_FILE: file }));
    for (const page of [signInPage("zh"), localizePage(LOGIN_HTML, "zh"), localizePage(NEXT_HTML, "en")]) {
      assert.match(page, /name="description" content="A &quot;desk&quot; &lt;here&gt;"/);
      assert.equal(page.match(/rel="icon"/g)?.length, 1);
      assert.match(page, /href="data:image\/svg\+xml;base64,/);
      assert.match(page, /src="data:image\/png;base64,/);
      assert.doesNotMatch(page, /private-symbol|small\.svg/);
    }
    const html = signInPage("en");
    assert.match(html, /<title>Team desk<\/title>/);
    assert.match(html, /North &amp; South/);
    assert.match(html, /Sign in with DingTalk/);
    assert.doesNotMatch(html, /lumenbox|agentbox|<script|\{\{|https?:|brand\.json/i);
    for (const logo of ["../elsewhere.png", "https://example.org/logo.svg", "small.svg", "data.png"]) {
      writeFileSync(join(dir, "small.svg"), "<svg><script>alert(1)</script></svg>");
      writeFileSync(join(dir, "data.png"), "not an image");
      writeFileSync(file, JSON.stringify({ name: "North", logo }));
      assert.throws(() => readProductBrand({ AGENTBOX_BRAND_FILE: file }), /logo/);
    }
  } finally {
    installProductBrand(DEFAULT_PRODUCT_BRAND);
    rmSync(dir, { recursive: true, force: true });
  }
});
