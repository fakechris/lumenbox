/**
 * The console's Requests page in a real browser (org-admin.ts): what an Admin is shown about somebody asking to join and about a
 * held directory sync, two Admins answering the same one, and the other pages pointing here instead of answering it themselves.
 * An organisation with invented people, in both languages, on a wide window and a narrow one.
 * `UI_LAYOUT_SHOTS=<folder>` keeps the pictures.
 */
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { resetConfigEnvForTests } from "../src/config.ts";
import { directorySource } from "../src/host/directory.ts";
import { startWebServer } from "../src/web/server.ts";
import { makeSession, SESSION_COOKIE, sessionKey } from "../src/web/session.ts";

const KEYS = ["AGENTBOX_HOME", "AGENTBOX_PUBLIC_URL", "AGENTBOX_EXPOSURE", "AGENTBOX_UI_TOKEN"];
const saved = Object.fromEntries(KEYS.map(key => [key, process.env[key]]));
const shots = process.env.UI_LAYOUT_SHOTS, TOKEN = "requests-page";
if (shots) mkdirSync(shots, { recursive: true });

async function installation() {
  for (const key of KEYS) delete process.env[key];
  const home = mkdtempSync(join(tmpdir(), "lumen-requests-"));
  process.env.AGENTBOX_HOME = home;
  const save = (name, data) => writeFileSync(join(home, name), JSON.stringify(data));
  const ago = minutes => new Date(Date.now() - minutes * 60_000).toISOString(), day = 24 * 60;
  const source = directorySource("fixture", 1, "app", "feishu");
  const gone = ["Ivy Chan", "Leo Marsh", "Nora Diaz", "Omar Haddad", "Pia Lund", "Quinn Abbott", "Ravi Shah", "Tara Blake", "Uma Patel", "Vic Stone"].map((name, n) => ({ subject: `gone${n}`, name }));
  const departments = [["10", "Design"], ["20", "Sales"], ["30", "Engineering"]].map(([vendorId, name]) => ({ vendorId, name, parentVendorId: null }));
  const people = [["Ada", "Ada Lin", "10", "Product designer"], ["Ben", "Ben Ortiz", "20", "Account manager"], ["Cho", "Cho Park", "30", "Engineer"]]
    .map(([vendorSubject, name, department, title]) => ({ vendorSubject, name, departmentVendorIds: [department], title }));
  save("channels.json", { channels: [{ id: "fixture", name: "Feishu", type: "feishu", incarnation: 1, boxId: "default", createdAt: ago(99 * day) }] });
  save("config.json", { personalBoxQuota: 1, personalBoxAt: "activation", env: { FIXTURE_APP_ID: "app", FIXTURE_APP_SECRET: "fixture" } });
  save("directory.json", { fixture: { source, syncedAt: ago(60), snapshot: { departments, people } } });
  save("principals.json", { installation: { mode: "organisation" }, principals: [
    { id: "p-olivia", name: "Olivia Hart", role: "admin", identities: ["fixture:Olivia"] }, { id: "p-sam", name: "Sam Reyes", role: "admin", identities: ["fixture:Sam"] },
    ...gone.map(({ subject, name }, n) => ({ id: `fixture:${subject}`, name, role: n === 3 ? "admin" : "driver", identities: [`fixture:${subject}`] }))] });
  writeFileSync(join(home, "administration.jsonl"), `${JSON.stringify({ at: ago(12 * day), by: "p-olivia", role: "admin", door: "fixture", act: "people.remove", person: "fixture:Cho", before: "driver" })}\n`);
  const ledger = [
    [40 * day, { type: "activate-person", subject: "Cho", name: "Cho Park", role: "driver", by: "p-olivia", listed: true }],
    [40 * day, { type: "enrolled", people: [{ subject: "Cho", principalId: "fixture:Cho" }] }],
    [30 * day, { type: "activate-department", by: "p-olivia", role: "driver", department: { vendorId: "20", name: "Sales" }, includeSub: false, count: 10, alreadyActive: 0, people: gone }],
    [30 * day, { type: "enrolled", people: gone.map(({ subject }) => ({ subject, principalId: `fixture:${subject}` })) }],
    [9 * day, { type: "request", subject: "Ben", name: "Ben Ortiz" }],
    [9 * day - 30, { type: "dismiss", subject: "Ben", name: "Ben Ortiz", by: "p-sam", reason: "Use your work account, not the client one" }],
    [180, { type: "request", subject: "Ben", name: "Ben Ortiz" }], [95, { type: "request", subject: "Cho", name: "Cho Park" }],
    [60, { type: "hold", reason: "many", standing: 10, people: gone }],
    [40, { type: "request", subject: "Gil", name: "Gil Roman" }], [5, { type: "request", subject: "Ada", name: "Ada Lin" }],
  ];
  writeFileSync(join(home, "activations.jsonl"), ledger.map(([at, event]) => `${JSON.stringify({ at: ago(at), source, ...event })}\n`).join(""));
  resetConfigEnvForTests();
  let listening = "";
  const stop = await startWebServer({ port: 0, host: "127.0.0.1", token: TOKEN, useBox: false, desktop: false, onLog: () => {}, onReady: url => { listening = url; },
    loginFetch: async url => String(url).includes("tenant_access_token") ? Response.json({ code: 0, tenant_access_token: "fixture", expire: 7200 }) : Response.json({ code: 0, data: {} }),
    personalBoxDriver: { start: async () => "http://127.0.0.1:1", remove: async () => {} } });
  return { base: new URL(listening).origin, home, stop: async () => { await stop(); rmSync(home, { recursive: true, force: true }); } };
}

const WORDS = {
  en: { page: "Requests", review: "Review requests · 5", approve: "Approve", decline: "Decline", confirm: "Confirm", removed: "Removed", refused: "Use your work account", unlisted: "Not in the directory",
    first: "Olivia Hart already approved Ada Lin", firstRefused: "Sam Reyes already declined", left: "They have left", keep: "The list is wrong; change nobody", ended: "Olivia Hart already confirmed", off: "Invite codes are off" },
  zh: { page: "待处理", review: "处理申请 · 5", approve: "批准", decline: "拒绝", confirm: "确认", removed: "移除", refused: "Use your work account", unlisted: "不在通讯录",
    first: "Olivia Hart已", firstRefused: "Sam Reyes已", left: "他们确实离开了", keep: "名单不对，保持原样", ended: "Olivia Hart已确认", off: "邀请码已关闭" },
};
const WHY = "No longer on the project";
let browser, running;
try {
  browser = await chromium.launch({ headless: true, ...(process.env.UI_LAYOUT_BROWSER ? { executablePath: process.env.UI_LAYOUT_BROWSER } : {}) });
  for (const lang of ["zh", "en"]) for (const [width, height] of [[1280, 860], [390, 844]]) {
    running = await installation();
    const { base, home } = running, words = WORDS[lang], where = `${lang} ${width}`, errors = [], contexts = [];
    /** The console as one Admin has it open. */
    const admin = async who => {
      const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 2, colorScheme: "light" });
      await context.addCookies([{ name: SESSION_COOKIE, value: encodeURIComponent(makeSession(`fixture:${who}`, sessionKey(TOKEN), 0)), url: base }, { name: "lumen-lang", value: lang, url: base }]);
      contexts.push(context);
      const page = await context.newPage();
      page.setDefaultTimeout(15000);
      page.on("pageerror", error => errors.push(error.message));
      const open = async key => { await page.goto(`${base}/admin?lang=${lang}#${key}`); await page.locator("main .row, main h2").first().waitFor(); await fits(key); };
      const fits = async what => {
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), `${where}: ${what} is wider than the window`);
        const cut = await page.locator("main").evaluate(main => [...main.querySelectorAll("h1, h2, p, button, a, summary")].filter(one => one.scrollWidth > one.clientWidth + 1 && getComputedStyle(one).display !== "inline").map(one => one.textContent));
        assert.deepEqual(cut, [], `${where}: words on ${what} wider than their place`);
      };
      const asks = name => page.locator("[data-join-request]").filter({ hasText: name }), held = page.locator("[data-held-sync]"), notice = page.locator("#notice");
      const press = (row, name) => row.getByRole("button", { name, exact: true }).click();
      const shoot = (name, fullPage = false) => (shots ? page.screenshot({ path: join(shots, `requests-${name}-${lang}-${width}.png`), fullPage }) : undefined);
      return { page, open, fits, asks, held, notice, press, shoot };
    };
    const one = await admin("Olivia"), two = await admin("Sam");

    await one.open("home");
    const review = one.page.locator("#review-join");
    await review.getByText(words.review).or(one.page.getByRole("link", { name: words.review })).first().waitFor();
    await one.shoot("1-overview");
    await review.click();
    await one.asks("Ada Lin").waitFor(); await one.held.waitFor();
    assert.equal(await one.page.locator("h1").innerText(), words.page, where);
    assert.ok((await one.asks("Ben Ortiz").innerText()).includes(words.refused), where);
    assert.ok((await one.asks("Cho Park").innerText()).includes(words.removed), where);
    assert.ok((await one.asks("Gil Roman").innerText()).includes(words.unlisted), where);
    await one.fits("the page"); await one.shoot("2-page", true);
    await two.open("approvals"); await two.held.waitFor();

    // Declining asks why, and the reason is kept for the Admins.
    await two.press(two.asks("Gil Roman"), words.decline);
    const reason = two.asks("Gil Roman").locator("input");
    await reason.fill(WHY);
    await two.asks("Gil Roman").scrollIntoViewIfNeeded(); await two.fits("the question"); await two.shoot("3-decline");
    await two.press(two.asks("Gil Roman"), words.confirm);
    await two.asks("Gil Roman").waitFor({ state: "detached" });

    // The other Admin still has it open: told who answered and why, and the row goes.
    await one.press(one.asks("Gil Roman"), words.approve); await one.press(one.asks("Gil Roman"), words.confirm);
    await one.notice.getByText(words.firstRefused).waitFor();
    assert.ok((await one.notice.innerText()).includes(WHY), where);
    await one.asks("Gil Roman").waitFor({ state: "detached" });
    await one.fits("the answer"); await one.shoot("4-answered-first");

    // The other way round.
    await one.press(one.asks("Ada Lin"), words.approve); await one.press(one.asks("Ada Lin"), words.confirm);
    await one.asks("Ada Lin").waitFor({ state: "detached" });
    await two.press(two.asks("Ada Lin"), words.decline); await two.press(two.asks("Ada Lin"), words.confirm);
    await two.notice.getByText(words.first).waitFor();

    // The directory settings count the same things and lead out of their frame to the page; somebody asking is not let in from the tree.
    await two.page.goto(`${base}/admin?lang=${lang}#enrol`);
    const pane = two.page.frameLocator("iframe"), lead = pane.locator('[data-directory="waiting"] a');
    await lead.waitFor();
    assert.equal(await pane.locator('[data-directory="held"], [data-directory="requests"]').count(), 0, where);
    await two.shoot("7-directory");
    await lead.click();
    await two.held.waitFor();
    assert.equal(await two.page.evaluate(() => window.top === window && location.hash), "#approvals", where);
    // (Ada and Gil are answered; the two who asked before them still wait.)
    assert.equal(await two.page.locator("[data-join-request]").count(), 2, where);

    // A held sync: one Admin confirms, and the other, who would have changed nobody, is told that it was done.
    await one.press(one.held, words.left);
    await one.held.scrollIntoViewIfNeeded(); await one.fits("the held sync"); await one.shoot("5-held");
    await one.press(one.held, words.confirm); await one.held.waitFor({ state: "detached" });
    await two.press(two.held, words.keep); await two.press(two.held, words.confirm);
    await two.notice.getByText(words.ended).waitFor();
    const lines = readFileSync(join(home, "activations.jsonl"), "utf8").trim().split("\n").map(line => JSON.parse(line));
    assert.deepEqual(lines.filter(line => line.type === "dismiss" && line.subject === "Gil").map(line => [line.by, line.reason]), [["p-sam", WHY]], where);
    assert.deepEqual(lines.filter(line => line.type === "left-confirmed" || line.type === "hold-dismissed").map(line => [line.type, line.by]), [["left-confirmed", "p-olivia"]], where);

    // Onboarding answers none of it, and says that codes are off instead of offering one that is refused.
    await one.open("join");
    await one.page.getByText(words.off).waitFor();
    assert.equal(await one.page.locator("[data-join-request], [data-held-sync]").count(), 0, where);
    assert.ok(await one.page.locator('main a[href="#approvals"]').count() > 0, where);
    await one.shoot("6-onboarding");

    assert.deepEqual(errors, [], where);
    for (const context of contexts) await context.close();
    await running.stop(); running = undefined;
    process.stdout.write(`requests: ${where}\n`);
  }
} finally {
  await browser?.close(); await running?.stop();
  for (const key of KEYS) if (saved[key] === undefined) delete process.env[key]; else process.env[key] = saved[key];
  resetConfigEnvForTests();
}
