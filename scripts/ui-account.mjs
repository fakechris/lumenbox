/**
 * The account menu in a real browser (next-account-ui.ts): who is signed in, adding one, and signing out, which asks first
 * only where something goes with it. An organisation in a browser, the same organisation in the desktop app's view, and a
 * personal installation in the app with the app's bridge stood in for. In both languages, on a wide window and a narrow one.
 * `UI_LAYOUT_SHOTS=<folder>` keeps the pictures.
 */
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { resetConfigEnvForTests } from "../src/config.ts";
import { startWebServer } from "../src/web/server.ts";
import { makeSession, SESSION_COOKIE, sessionKey } from "../src/web/session.ts";

const KEYS = ["AGENTBOX_HOME", "AGENTBOX_PUBLIC_URL", "AGENTBOX_EXPOSURE", "AGENTBOX_UI_TOKEN"];
const saved = Object.fromEntries(KEYS.map(key => [key, process.env[key]]));
const shots = process.env.UI_LAYOUT_SHOTS;
if (shots) mkdirSync(shots, { recursive: true });

async function installation(organisation) {
  for (const key of KEYS) delete process.env[key];
  const home = mkdtempSync(join(tmpdir(), "lumen-account-"));
  process.env.AGENTBOX_HOME = home;
  if (organisation) writeFileSync(join(home, "principals.json"), JSON.stringify({ installation: { mode: "organisation" }, principals: [
    { id: "ann", name: "Ann", role: "admin", identities: ["web:ann"] }, { id: "dee", name: "Dee Lin", role: "driver", identities: ["web:dee"] }] }));
  resetConfigEnvForTests();
  let listening = "";
  const stop = await startWebServer({ port: 0, host: "127.0.0.1", token: "account-menu", useBox: false, desktop: !organisation, onLog: () => {}, onReady: url => { listening = url; } });
  return { base: new URL(listening).origin, stop: async () => { await stop(); rmSync(home, { recursive: true, force: true }); } };
}

const WORDS = {
  en: { add: "Add account", addOrg: "Add an organisation", out: "Sign out", ask: "Sign out?", leave: "Sign out of this organisation?", drafts: "deleted: 2", one: "deleted: 1", organisations: "Organisations" },
  zh: { add: "添加账号", addOrg: "添加组织", out: "退出登录", ask: "退出登录？", leave: "退出这个组织？", drafts: "2 条", one: "1 条", organisations: "组织" },
};
const VIEW = "Mozilla/5.0 Chrome/138.0.0.0 Electron/38.0.0 Safari/537.36 LumenBoxOrgView/1";
const SIZES = [[1280, 860], [390, 844]];
let browser, running;
try {
  browser = await chromium.launch({ headless: true, ...(process.env.UI_LAYOUT_BROWSER ? { executablePath: process.env.UI_LAYOUT_BROWSER } : {}) });
  for (const lang of ["zh", "en"]) for (const [width, height] of SIZES) {
    const words = WORDS[lang];
    /** One page of an installation, signed in as Dee where there is a sign-in. */
    const open = async ({ where, organisation, userAgent, shell }) => {
      running = await installation(organisation);
      const { base } = running, errors = [];
      const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 2, colorScheme: "light", ...(userAgent ? { userAgent } : {}), ...(organisation ? {} : { extraHTTPHeaders: { authorization: "Bearer account-menu" } }) });
      await context.addCookies([{ name: "lumen-lang", value: lang, url: base }]);
      if (organisation) await context.addCookies([{ name: SESSION_COOKIE, value: encodeURIComponent(makeSession("web:dee", sessionKey("account-menu"), 0)), url: base }]);
      if (shell) await context.addInitScript(shell);
      const page = await context.newPage();
      page.on("pageerror", error => errors.push(error.message));
      await page.goto(`${base}/`);
      await page.locator("#acct-btn").waitFor();
      const inside = async (what, locator) => {
        const box = await locator.boundingBox();
        assert.ok(box && box.x >= 0 && box.y >= 0 && box.x + box.width <= width + 1 && box.y + box.height <= height + 1, `${where}: ${what} leaves the window (${JSON.stringify(box)})`);
        const cut = await locator.evaluate(node => [...node.querySelectorAll("h2, p, button")].filter(one => one.scrollWidth > one.clientWidth + 1).map(one => one.textContent));
        assert.deepEqual(cut, [], `${where}: words of ${what} wider than their place`);
        return locator.innerText();
      };
      const menu = async () => { await page.locator("#acct-btn").click(); return inside("the menu", page.locator("#acct-menu")); };
      const shoot = name => (shots ? page.screenshot({ path: join(shots, `account-${name}-${lang}-${width}.png`) }) : undefined);
      const session = async () => (await context.cookies(base)).find(one => one.name === SESSION_COOKIE && one.value);
      const close = async () => { assert.deepEqual(errors, [], where); await context.close(); await running.stop(); running = undefined; process.stdout.write(`account: ${where} ${lang} ${width}\n`); };
      return { page, base, menu, inside, shoot, session, close, ask: page.locator("#acct-ask") };
    };
    const write = page => page.evaluate(() => { for (const key of ["a", "b"]) localStorage.setItem(draftSlots(settings.me.principalId) + key, JSON.stringify({ text: "half a sentence", at: Date.now() })); });

    // In a browser: nothing would be lost, so it is one press; with drafts kept here, it says how many and waits.
    {
      const at = await open({ where: "organisation", organisation: true });
      const said = await at.menu();
      assert.ok(said.includes("Dee Lin") && said.includes(words.add) && said.includes(words.out), said);
      await at.shoot("1-browser-menu");
      await write(at.page);
      await at.page.locator("[data-acct-logout]").click();
      const asked = await at.inside("the question", at.ask);
      assert.ok(asked.includes(words.ask) && asked.includes(words.drafts) && !asked.includes(words.leave), asked);
      await at.shoot("2-browser-drafts");
      await at.ask.locator("button").first().click();
      await at.ask.waitFor({ state: "detached" });
      assert.ok(await at.session(), "cancelling leaves the person signed in");
      await at.page.evaluate(() => draftsForget("dee"));
      // No room to keep what is being written: it is only in the page, and would go with it all the same.
      await at.page.evaluate(() => { const set = Storage.prototype.setItem; window.roomAgain = () => { Storage.prototype.setItem = set; }; Storage.prototype.setItem = () => { throw new DOMException("full", "QuotaExceededError"); }; setChatDraft("elsewhere", "only here"); });
      await at.menu();
      await at.page.locator("[data-acct-logout]").click();
      assert.ok((await at.inside("the question", at.ask)).includes(words.one), "a draft that could not be kept is counted too");
      await at.ask.locator("button").first().click();
      await at.page.evaluate(() => { window.roomAgain(); setChatDraft("elsewhere", ""); });
      await at.menu();
      await at.page.locator("[data-acct-logout]").click();
      await at.page.waitForURL(url => url.pathname === "/login");
      assert.equal(await at.session(), undefined);
      await at.close();
    }
    // The same organisation in the desktop app: it says what leaving means, and the page stays for the app to take away.
    {
      const at = await open({ where: "organisation in the app", organisation: true, userAgent: `${VIEW} LumenBoxLeave/1` });
      const said = await at.menu();
      assert.ok(said.includes(words.out) && !said.includes(words.add), said);
      await at.shoot("3-app-menu");
      await write(at.page);
      await at.page.locator("[data-acct-logout]").click();
      const asked = await at.inside("the question", at.ask);
      assert.ok(asked.includes(words.leave) && asked.includes(words.drafts), asked);
      await at.shoot("4-app-leave");
      const ended = at.page.waitForResponse(answer => new URL(answer.url()).pathname === "/api/logout");
      await at.ask.locator("[data-acct-confirm]").click();
      assert.equal((await ended).status(), 200);
      await at.page.waitForFunction(() => draftSlotsHeld("lumen-draft:").length === 0);
      assert.equal(await at.session(), undefined, "the organisation's server took its session cookie back");
      assert.equal(new URL(at.page.url()).pathname, "/", "the page does not go to a sign-in page, which the app would open a window for");
      await at.close();
    }
    // An app from before it took that for leaving: the menu offers what it did then.
    {
      const at = await open({ where: "organisation in an older app", organisation: true, userAgent: VIEW });
      const said = await at.menu();
      assert.ok(!said.includes(words.out) && !said.includes(words.add), said);
      await at.close();
    }
    // The personal page in the app: its installations are its accounts, in the menu and in the column beside it.
    {
      const at = await open({ where: "personal in the app", organisation: false, shell: () => {
        const list = [{ id: "personal", kind: "personal", role: "owner", selected: true }, { id: "org-a", kind: "organisation", name: "Xinghai", person: "Dee Lin", role: "driver", selected: false, unread: 2, needsYou: 1 }];
        window.chosen = [];
        window.lumenboxShell = {
          installations: { list: async () => ({ installations: list }), select: async id => { window.chosen.push(id); return { selected: id }; } },
          organisations: { list: async () => ({ connections: [{ id: "org-a", name: "Xinghai", origin: "https://box.xinghai.example", person: "Dee Lin", role: "driver" }] }) },
        };
      } });
      await at.page.locator('[data-install="org-a"]').waitFor();
      const said = await at.menu();
      assert.ok(said.includes("Xinghai") && said.includes("Dee Lin") && said.includes(words.addOrg) && !said.includes(words.out), said);
      await at.shoot("5-personal-menu");
      await at.page.locator('[data-install-account="org-a"]').click();
      await at.page.locator("#acct-menu").waitFor({ state: "hidden" });
      assert.deepEqual(await at.page.evaluate(() => window.chosen), ["org-a"]);
      await at.page.locator("[data-install-add]").click();
      await at.page.locator("#view .setting").first().waitFor();
      assert.ok((await at.page.locator("#view").innerText()).includes("box.xinghai.example"), "adding one opens where organisations are joined");
      assert.deepEqual(await at.page.evaluate(() => window.chosen), ["org-a", "personal"], "and shows the page that has it");
      await at.shoot("6-personal-add");
      await at.close();
    }
  }
} finally {
  await browser?.close(); await running?.stop();
  for (const key of KEYS) if (saved[key] === undefined) delete process.env[key]; else process.env[key] = saved[key];
  resetConfigEnvForTests();
}
