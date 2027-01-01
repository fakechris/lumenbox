/**
 * Connecting a phone, in a real browser: the icon beside the account, the panel, and the code in it (docs/110 §4).
 * A real server each time, an organisation's with DingTalk stood in for and a personal one, and a phone that signs in
 * over the client API or the encrypted channel. In both languages, on a wide window and a narrow one. What a string test
 * cannot see: the panel is inside the window, the code comes back after signing in again, a code about to end is replaced
 * while the one before it still works. `UI_LAYOUT_SHOTS=<folder>` keeps the pictures.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { createServer } from "node:tls";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { resetConfigEnvForTests } from "../src/config.ts";
import { generateX25519Keypair } from "../src/mobile-relay/noise.ts";
import { pairPhoneWithOffer } from "../src/mobile-relay/connectors.ts";
import { parsePairingOfferUri } from "../src/mobile-relay/pairing.ts";
import { startWebServer } from "../src/web/server.ts";
import { makeSession, SESSION_COOKIE, sessionKey } from "../src/web/session.ts";

const KEYS = ["AGENTBOX_HOME", "AGENTBOX_PUBLIC_URL", "AGENTBOX_EXPOSURE", "AGENTBOX_UI_TOKEN", "DINGTALK_CLIENT_ID", "DINGTALK_CLIENT_SECRET", "FEISHU_APP_ID", "FEISHU_APP_SECRET"];
const saved = Object.fromEntries(KEYS.map(key => [key, process.env[key]]));
const shots = process.env.UI_LAYOUT_SHOTS;
if (shots) mkdirSync(shots, { recursive: true });

/** DingTalk, stood in for: the code it gives back is the person it vouches for. */
const vendor = async (input, init) => {
  const url = new URL(String(input)), body = init?.body === undefined ? {} : JSON.parse(String(init.body));
  if (url.href.endsWith("/oauth2/userAccessToken")) return Response.json({ accessToken: body.code, expireIn: 7200 });
  if (url.href.endsWith("/contact/users/me")) return Response.json({ unionId: new Headers(init?.headers).get("x-acs-dingtalk-access-token"), nick: "Dee" });
  if (url.href.endsWith("/oauth2/accessToken")) return Response.json({ accessToken: "app-token", expireIn: 7200 });
  if (url.pathname === "/topapi/user/getbyunionid") return Response.json({ errcode: 0, errmsg: "ok", result: { userid: "dee-staff", contact_type: 0 } });
  throw new Error(`unexpected vendor call ${url.href}`);
};

/** HTTPS in front of a server, as an organisation has it: only off this computer does an old sign-in count as old. */
async function httpsInFront(home) {
  const key = join(home, "front.key"), cert = join(home, "front.crt");
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2", "-subj", "/CN=127.0.0.1", "-addext", "subjectAltName=IP:127.0.0.1", "-keyout", key, "-out", cert], { stdio: "ignore" });
  const front = { to: 0 }, open = new Set();
  const server = createServer({ key: readFileSync(key), cert: readFileSync(cert) }, socket => {
    const inside = connect(front.to, "127.0.0.1");
    for (const end of [socket, inside]) { open.add(end); end.on("error", () => {}); end.on("close", () => { open.delete(end); socket.destroy(); inside.destroy(); }); }
    socket.pipe(inside).pipe(socket);
  });
  await new Promise(ready => server.listen(0, "127.0.0.1", ready));
  return { front, base: `https://127.0.0.1:${server.address().port}`, close: () => { for (const end of open) end.destroy(); server.close(); } };
}

async function installation(organisation) {
  for (const key of KEYS) delete process.env[key];
  const home = mkdtempSync(join(tmpdir(), "lumen-phone-code-"));
  process.env.AGENTBOX_HOME = home;
  if (organisation) {
    process.env.DINGTALK_CLIENT_ID = "app"; process.env.DINGTALK_CLIENT_SECRET = "fixture";
    writeFileSync(join(home, "principals.json"), JSON.stringify({ installation: { mode: "organisation" }, principals: [
      { id: "ann", name: "Ann", role: "admin", identities: ["dingtalk:ann-staff"] }, { id: "dee", name: "Dee Lin", role: "driver", identities: ["dingtalk:dee-staff"] }] }));
  }
  const https = organisation ? await httpsInFront(home) : undefined;
  if (https) { process.env.AGENTBOX_PUBLIC_URL = https.base; process.env.AGENTBOX_EXPOSURE = "private"; }
  resetConfigEnvForTests();
  let listening = "";
  const stop = await startWebServer({ port: 0, host: "127.0.0.1", token: "phone-code", useBox: false, desktop: !organisation, loginFetch: vendor, onLog: () => {}, onReady: url => { listening = url; } });
  if (https) https.front.to = Number(new URL(listening).port);
  return { base: https?.base ?? new URL(listening).origin, inside: new URL(listening).origin, stop: async () => { https?.close(); await stop(); rmSync(home, { recursive: true, force: true }); } };
}

const WORDS = {
  en: { verify: "Verify with DingTalk", as: "signs in as Dee Lin", connected: "is signed in", out: "Sign out", enable: "Enable local access and show QR code" },
  zh: { verify: "用钉钉验证一下", as: "以 Dee Lin 的身份登录", connected: "已登录", out: "退出登录", enable: "开启局域网直连并显示二维码" },
};
const SIZES = [[1280, 860], [390, 844]];
let browser, running;
try {
  browser = await chromium.launch({ headless: true, ...(process.env.UI_LAYOUT_BROWSER ? { executablePath: process.env.UI_LAYOUT_BROWSER } : {}) });
  for (const edition of ["organisation", "personal"]) for (const lang of ["zh", "en"]) for (const [width, height] of SIZES) {
    const organisation = edition === "organisation", where = `${edition} ${lang} ${width}`, words = WORDS[lang];
    running = await installation(organisation);
    const { base, inside } = running, errors = [];
    const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 2, colorScheme: "light", ignoreHTTPSErrors: true,
      ...(organisation ? {} : { extraHTTPHeaders: { authorization: "Bearer phone-code" } }) });
    const signedIn = minutesAgo => context.addCookies([{ name: SESSION_COOKIE, value: encodeURIComponent(makeSession("dingtalk:dee-staff", sessionKey("phone-code"), 0, Math.floor(Date.now() / 1000) - minutesAgo * 60)), url: base }]);
    if (organisation) await signedIn(11);
    await context.addCookies([{ name: "lumen-lang", value: lang, url: base }]);
    const page = await context.newPage(), panel = page.locator("#phone-code");
    page.on("pageerror", error => errors.push(error.message));
    // DingTalk's own page is not opened: whoever is signed in there presses once, and it sends them back.
    await page.route(url => url.origin === base && url.pathname === "/auth/dingtalk", async route => {
      const start = await route.fetch({ maxRedirects: 0 }), asked = new URL(start.headers().location);
      assert.equal(asked.origin, "https://login.dingtalk.com", where);
      const back = new URL(asked.searchParams.get("redirect_uri"));
      back.search = new URLSearchParams({ state: asked.searchParams.get("state"), code: "union-dee", authCode: "union-dee" });
      await route.fulfill({ response: start, headers: { ...start.headers(), location: back.href } });
    });
    // Every code the page is given, and the first one made short, so that its replacement is seen here.
    const codes = [];
    await page.route("**/api/devices/pairing", async route => {
      const answer = await route.fetch(), body = await answer.json();
      if (answer.ok()) { codes.push(body.link); if (codes.length === 1) body.expiresAt = new Date(Date.now() + 33_000).toISOString(); }
      await route.fulfill({ response: answer, json: body });
    });
    const state = async (...kinds) => {
      await page.waitForFunction(wanted => wanted.includes(document.querySelector("#phone-code")?.dataset.state), kinds, { timeout: 15000 })
        .catch(async () => assert.fail(`${where}: the panel shows ${await panel.getAttribute("data-state").catch(() => "nothing")}, not ${kinds}`));
      const box = await panel.boundingBox();
      assert.ok(box.x >= 0 && box.y >= 0 && box.x + box.width <= width + 1 && box.y + box.height <= height + 1, `${where}: the panel leaves the window (${JSON.stringify(box)})`);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), `${where}: the page is wider than the window`);
      const cut = await panel.evaluate(node => [node, ...node.querySelectorAll("h2, p, a, button")].filter(one => one.scrollWidth > one.clientWidth + 1 && getComputedStyle(one).display !== "inline").map(one => one.textContent));
      assert.deepEqual(cut, [], `${where}: words wider than their place`);
      return panel.innerText();
    };
    const shoot = name => (shots ? page.screenshot({ path: join(shots, `phone-code-${edition}-${name}-${lang}-${width}.png`) }) : undefined);

    await page.goto(`${base}/`);
    const icon = page.locator("#phone-open");
    await icon.waitFor();
    const at = await icon.boundingBox(), account = await page.locator("#acct-btn").boundingBox();
    assert.ok(at.width >= 40 && at.height >= 36 && at.x >= account.x + account.width, `${where}: the icon is beside the account, and large enough to press`);
    await shoot("1-icon");
    await page.locator("#acct-btn").click();
    assert.equal((await page.locator("#acct-menu").innerText()).includes(words.out), organisation, `${where}: signing out is offered where there is a sign-in`);
    await shoot("2-menu");
    await page.keyboard.press("Escape");

    await icon.click();
    if (organisation) {
      // Signed in eleven minutes ago: one press to DingTalk and back, and the code is there.
      assert.ok((await state("sign-in-again")).includes(words.verify), where);
      await shoot("3-verify");
      await panel.locator("a.act-primary").click();
      await page.waitForURL(url => url.origin === base && !url.searchParams.has("connect"));
    } else {
      assert.ok((await state("phone-lan-off")).includes(words.enable), where);
      await shoot("3-allow");
      await panel.locator("button.act-primary").click();
    }
    const said = await state("code");
    if (organisation) assert.ok(said.includes(words.as), `${where}: ${said}`);
    assert.ok(await panel.locator("img").evaluate(image => image.complete && image.naturalWidth > 0), `${where}: the code is drawn`);
    await shoot("4-code");

    // A code about to end is replaced by itself, and the one before it still signs in a phone that had just scanned it.
    const before = await panel.locator("img").getAttribute("src");
    await page.waitForFunction(old => { const now = document.querySelector("#phone-code img"); return now && now.src !== old; }, before, { timeout: 15000 });
    assert.equal(codes.length, 2, where);
    assert.notEqual(codes[0], codes[1], where);
    const device = "Dee’s iPhone";
    if (organisation) {
      const code = new URLSearchParams(new URL(codes[0]).hash.slice(1)).get("code");
      const paired = await fetch(`${inside}/api/v1/auth/pair`, { method: "POST", headers: { "content-type": "application/json", "idempotency-key": crypto.randomUUID() }, body: JSON.stringify({ code, deviceName: device, platform: "ios" }) });
      assert.equal(paired.status, 200, `${where}: ${await paired.text()}`);
    } else await pairPhoneWithOffer({ offer: parsePairingOfferUri(codes[0]), deviceKeypair: generateX25519Keypair(), deviceName: device, platform: "ios" });
    const done = await state("done");
    assert.ok(done.includes(device) && done.includes(words.connected), `${where}: ${done}`);
    await shoot("5-connected");
    const devices = async () => (await page.evaluate(() => fetch("/api/devices").then(got => got.json()))).devices.map(one => one.name);
    assert.deepEqual(await devices(), [device], where);
    await panel.locator("button.act").click();
    await panel.waitFor({ state: "detached" });
    assert.deepEqual(await devices(), [], `${where}: not theirs, removed at once`);

    // Left open too long, it stops offering a code until somebody asks; asked again, there is one.
    await icon.click(); await state("code");
    await page.evaluate(() => { phones.panel.until = 0; askPhoneCode(); });
    await state("paused"); await shoot("6-paused");
    await panel.locator("button.act-primary").click(); await state("code");
    if (organisation) {
      // The sign-in grew old while the panel was open: the next code asks for it again, and nothing else on the page changes.
      await signedIn(11);
      await page.evaluate(() => askPhoneCode());
      await state("sign-in-again");
    }
    await page.keyboard.press("Escape");
    await panel.waitFor({ state: "detached" });
    // The same panel from Settings, where the phones are listed.
    await page.locator("#acct-btn").click();
    await page.locator("#acct-menu .acct-act").nth(1).click();
    await page.locator("#view .setting").first().waitFor();
    await shoot("7-settings");
    assert.deepEqual(errors, [], where);
    await context.close(); await running.stop(); running = undefined;
    process.stdout.write(`phone code: ${where}\n`);
  }
} finally {
  await browser?.close(); await running?.stop();
  for (const key of KEYS) if (saved[key] === undefined) delete process.env[key]; else process.env[key] = saved[key];
  resetConfigEnvForTests();
}
