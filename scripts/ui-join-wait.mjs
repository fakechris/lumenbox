/**
 * The page somebody waits on after asking to join (join-wait-page.ts), in a real browser: they sign in with a stand-in for
 * Feishu, an Admin answers on the Requests page's routes, and the page that stayed open says so by itself. Approved, one press
 * signs in; declined, it says so without the reason. And the messages both get meanwhile. Both languages, a wide window and a
 * narrow one. `UI_LAYOUT_SHOTS=<folder>` keeps the pictures.
 */
import assert from "node:assert/strict";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { cookiesOf, installation, restoreEnvironment, shots } from "./lib/joining-fixture.mjs";

const WORDS = {
  en: { asked: "Waiting for an admin to approve", admitted: "You’ve been approved", declined: "Your request was declined", signIn: "Sign in", again: "Ask again", stays: "This page updates by itself" },
  zh: { asked: "等待管理员批准", admitted: "申请已批准", declined: "申请没有通过", signIn: "登录", again: "再次申请", stays: "这个页面会自动更新" },
};
const WHY = "Sign in with your work account";
let browser, running;
try {
  browser = await chromium.launch({ headless: true, ...(process.env.UI_LAYOUT_BROWSER ? { executablePath: process.env.UI_LAYOUT_BROWSER } : {}) });
  for (const lang of ["zh", "en"]) for (const [width, height] of [[1280, 860], [390, 844]]) {
    running = await installation({ bot: true });
    const { base, sent } = running, words = WORDS[lang], where = `${lang} ${width}`, errors = [], contexts = [];
    process.env.AGENTBOX_PUBLIC_URL = base; // the address a sign-in comes back to (restoreEnvironment)
    /** A browser in which `who` signs in with the vendor, whose own page is answered here with who they are. */
    const person = async who => {
      const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 2, colorScheme: "light" });
      contexts.push(context);
      await context.addCookies([{ name: "lumen-lang", value: lang, url: base }]);
      // (A redirect's second address is not routed, so the sign-in's start is what is answered.)
      await context.route(`${base}/auth/fixture`, async route => {
        const started = await route.fetch({ maxRedirects: 0 }), state = new URL(started.headers().location).searchParams.get("state");
        await route.fulfill({ contentType: "text/html", body: `<script>location.replace(${JSON.stringify(`/auth/fixture/callback?code=${who}&state=${encodeURIComponent(state)}`)})</script>` });
      });
      const page = await context.newPage();
      page.setDefaultTimeout(40_000);
      page.on("pageerror", error => errors.push(error.message));
      const shows = async state => {
        await page.locator(`body[data-page="asked-to-join"][data-state="${state}"]`).waitFor();
        assert.equal(await page.locator("h1").innerText(), words[state], where);
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), `${where}: the page is wider than the window`);
        if (shots) await page.screenshot({ path: join(shots, `join-wait-${state}-${lang}-${width}.png`) });
      };
      return { context, page, shows, scan: () => page.goto(`${base}/auth/fixture`) };
    };
    const admin = await browser.newContext(); contexts.push(admin);
    await admin.addCookies(cookiesOf("Olivia", lang, base));
    const answer = async (route, body) => {
      const response = await admin.request.post(`${base}/api/activations/${route}`, { headers: { origin: base }, data: { channelId: "fixture", ...body } });
      assert.equal(response.status(), 200, `${where}: ${route} ${await response.text()}`);
      return response.json();
    };

    const ada = await person("Ada"), mei = await person("Mei");
    await ada.scan(); await ada.shows("asked");
    assert.ok((await ada.page.locator("main, body").first().innerText()).includes(words.stays), where);
    await mei.scan(); await mei.shows("asked");
    // Nobody touches either page from here on.
    assert.deepEqual(await answer("person", { subject: "Ada", role: "viewer" }), { state: "active", already: false }, where);
    assert.deepEqual(await answer("dismiss", { subject: "Mei", reason: WHY }), { ok: true }, where);
    await ada.shows("admitted"); await mei.shows("declined");
    assert.ok(!(await mei.page.content()).includes(WHY), `${where}: the reason is the Admins'`);
    const texts = who => sent.filter(message => message.to === who).map(message => message.text);
    assert.equal(texts("Ada").length, 1, where); assert.equal(texts("Mei").length, 1, where);
    assert.ok(!texts("Mei")[0].includes(WHY), where);

    await mei.page.getByRole("link", { name: words.again, exact: true }).click(); await mei.shows("asked");
    await ada.page.getByRole("link", { name: words.signIn, exact: true }).click();
    await ada.page.waitForURL(url => url.origin === base && !url.pathname.startsWith("/join-request") && !url.pathname.startsWith("/auth/"));
    assert.equal((await ada.context.request.get(`${base}/api/me`)).status(), 200, `${where}: one press signed them in`);

    assert.deepEqual(errors, [], where);
    for (const context of contexts) await context.close();
    await running.stop(); running = undefined;
    process.stdout.write(`join wait: ${where}\n`);
  }
} finally {
  await browser?.close(); await running?.stop();
  restoreEnvironment();
}
