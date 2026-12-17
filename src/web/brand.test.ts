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
import { LOGIN_HTML } from "./login-html.ts";
import { APP_HTML } from "./app-html.ts";
import { signInRecoveryPage } from "./server-pages.ts";

const sprite = {
  name: "SpriteOwl",
  href: "https://spriteowl.com/",
  title: "SpriteOwl",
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
  const path = withFile(`${JSON.stringify(sprite)}\n`);
  try {
    const brand = readProductBrand({ AGENTBOX_BRAND_FILE: path });
    assert.deepEqual(brand, { name: "SpriteOwl", title: "SpriteOwl", mark: "S", href: "https://spriteowl.com/" });
    const home = brandHomeHtml(brand);
    assert.match(home, /<a class="brand-home" href="https:\/\/spriteowl.com\/" target="_blank" rel="noopener noreferrer">/);
    assert.match(home, />S<\/span><span class="brand-title">SpriteOwl<\/span>/);
    assert.equal(brandLoginTitle(brand, "zh"), "SpriteOwl — 登录");
    assert.equal(brandLoginTitle(brand, "en"), "SpriteOwl — sign in");
    assert.equal(brandSignInHeading(brand, "zh"), "登录 SpriteOwl");
    assert.equal(brandSignInHeading(brand, "en"), "Sign in to SpriteOwl");
  } finally {
    rmSync(join(path, ".."), { recursive: true, force: true });
  }
});

test("title and mark can differ from the name, and a missing href is not a link", () => {
  const brand = productBrandFromJson({ name: "SpriteOwl", title: "SpriteOwl console", mark: "L" });
  assert.equal(brand.title, "SpriteOwl console");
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
  assert.throws(() => productBrandFromJson({ name: "SpriteOwl", url: "https://spriteowl.com/" }), /unknown field url/);
  assert.throws(() => productBrandFromJson({ name: "SpriteOwl", href: "javascript:alert(1)" }), /http or https/);
  assert.throws(() => productBrandFromJson({ name: "SpriteOwl", href: "https://user:secret@spriteowl.com/" }), /username or password/);
  assert.throws(() => productBrandFromJson({ name: "Sprite\nOwl" }), /control character/);
  assert.equal(productBrandFromJson({ name: "<Sprite>" }).name, "<Sprite>");
});

test("the sidebar escapes the name and the link", () => {
  const home = brandHomeHtml({ name: "A<B>&", title: "A<B>&", mark: "A", href: "https://example.com/?a=1&b=2" });
  assert.match(home, /href="https:\/\/example.com\/\?a=1&amp;b=2"/);
  assert.match(home, /<span class="brand-title">A&lt;B&gt;&amp;<\/span>/);
  assert.doesNotMatch(home, /<B>/);
});

test("the pages draw the installed brand, and the default stays LumenBox", () => {
  installProductBrand(productBrandFromJson(sprite));
  try {
    const next = localizePage(NEXT_HTML, "en");
    assert.match(next, /<title>SpriteOwl<\/title>/);
    assert.match(next, /href="https:\/\/spriteowl.com\/"/);
    assert.match(next, /class="brand-title">SpriteOwl</);
    const login = localizePage(LOGIN_HTML, "zh");
    assert.match(login, /<title>SpriteOwl — 登录<\/title>/);
    assert.match(login, /<h1>登录 SpriteOwl<\/h1>/);
    const recovery = signInRecoveryPage("sign-in-required", "en");
    assert.match(recovery, /<title>Sign in to SpriteOwl — SpriteOwl<\/title>/);
    assert.match(recovery, /<h1>Sign in to SpriteOwl<\/h1>/);
    const recoveryZh = signInRecoveryPage("sign-in-required", "zh");
    assert.match(recoveryZh, /<h1>请登录 SpriteOwl<\/h1>/);
    assert.match(recovery, /href="https:\/\/spriteowl.com\/"/);
    const classic = localizePage(APP_HTML, "en");
    assert.match(classic, /<title>SpriteOwl<\/title>/);
    assert.match(classic, /<a class="brand-home" href="https:\/\/spriteowl.com\/"/);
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
  const classic = localizePage(APP_HTML, "en");
  assert.match(classic, /<title>LumenBox<\/title>/);
  assert.match(classic, /\n {4}LumenBox\n/);
  assert.doesNotMatch(classic, /<a class="brand-home"/);
});

test("the web server installs the brand file before it listens", () => {
  const source = readFileSync(new URL("./server.ts", import.meta.url), "utf8");
  const start = source.indexOf("async function startHeldServer");
  const listen = source.indexOf("server.listen", start);
  const install = source.indexOf("installProductBrand(readProductBrand(process.env))", start);
  assert.ok(start > 0 && install > start && listen > install);
});
