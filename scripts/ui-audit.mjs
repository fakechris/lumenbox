/**
 * The console's Audit page in a real browser (next-set-audit-ui.ts, inside org-admin.ts): what was approved, for whom, by whom
 * and why, under either person's name; an older line; and the same page for a member given the audit duty, who takes no
 * package away and is not told why somebody was declined. In both languages, on a wide window and a narrow one.
 * `UI_LAYOUT_SHOTS=<folder>` keeps the pictures.
 */
import assert from "node:assert/strict";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { cookiesOf, installation, restoreEnvironment, shots } from "./lib/joining-fixture.mjs";

const WORDS = {
  en: { page: "Audit", sandbox: "Sandbox activity", person: /Olivia Hart · let a person join · Ada Lin — as Member, department: Design/, department: /let a whole department join — as Member, department: Sales, 10 people/, older: "recorded then by the sign-in fixture:Olivia",
    asked: /^Ada Lin · asked to join/, declined: /Sam Reyes · declined a request to join · Gil Roman/, former: "Gil Roman (not a member)", export: "Export this window" },
  zh: { page: "操作审计", sandbox: "沙盒审计", person: /Olivia Hart · 批准了一个人加入 · Ada Lin — 角色：成员, 部门：Design/, department: /批准了整个部门加入 — 角色：成员, 部门：Sales, 10/, older: "当时记录的是登录账号",
    asked: /^Ada Lin · 申请加入/, declined: /Sam Reyes · 拒绝了加入申请 · Gil Roman/, former: "Gil Roman（不是成员）", export: "导出这段时间" },
};
const WHY = "No longer on the project";
let browser, running;
try {
  browser = await chromium.launch({ headless: true, ...(process.env.UI_LAYOUT_BROWSER ? { executablePath: process.env.UI_LAYOUT_BROWSER } : {}) });
  for (const lang of ["zh", "en"]) for (const [width, height] of [[1280, 860], [390, 844]]) {
    running = await installation();
    const { base } = running, words = WORDS[lang], where = `${lang} ${width}`, errors = [], contexts = [];
    const signedIn = async who => {
      const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 2, colorScheme: "light" });
      await context.addCookies(cookiesOf(who, lang, base));
      contexts.push(context);
      const page = await context.newPage(), frame = page.frameLocator("iframe");
      page.setDefaultTimeout(15000);
      page.on("pageerror", error => errors.push(error.message));
      const post = async (path, data) => assert.equal((await context.request.post(`${base}/api/${path}`, { data })).status(), 200, `${where}: ${path}`);
      const open = async () => { await page.goto("about:blank"); await page.goto(`${base}/admin?lang=${lang}#audit`); await frame.locator(".event-row").first().waitFor(); await fits(); };
      const fits = async () => {
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), `${where}: the console is wider than the window`);
        const cut = await frame.locator("#view").evaluate(view => [view, ...view.querySelectorAll("h2, p, button, .title, .why, label")].filter(one => one.scrollWidth > one.clientWidth + 1 && getComputedStyle(one).display !== "inline").map(one => one.textContent.slice(0, 80)));
        assert.deepEqual(cut, [], `${where}: words wider than their place`);
      };
      const shoot = name => (shots ? page.screenshot({ path: join(shots, `audit-${name}-${lang}-${width}.png`), fullPage: true }) : undefined);
      return { page, frame, post, open, shoot, line: text => frame.locator(".event-row").filter({ hasText: text }) };
    };
    const admin = await signedIn("Olivia"), other = await signedIn("Sam"), auditor = await signedIn("Dee");
    await admin.post("activations/person", { channelId: "fixture", subject: "Ada", role: "driver" });
    await other.post("activations/dismiss", { channelId: "fixture", subject: "Gil", reason: WHY });

    await admin.open();
    assert.equal(await admin.page.locator("h1").innerText(), words.page, where);
    await admin.line(words.person).waitFor();
    assert.ok((await admin.line(words.department).innerText()).includes(words.older), `${where}: an older line names its Admin and says how it was recorded`);
    assert.ok((await admin.line(words.declined).filter({ hasText: WHY }).count()) === 1, where);
    await admin.frame.getByRole("button", { name: words.export }).waitFor();
    await admin.shoot("1-page");
    // Either person finds both the request and what was decided.
    const people = admin.frame.locator("#view select").first();
    for (const [who, mine, not] of [["Ada Lin", [words.asked, words.person], words.declined], ["Olivia Hart", [words.person, words.department], words.declined], [words.former, [words.declined], words.person]]) {
      await people.selectOption({ label: who });
      await admin.line(not).waitFor({ state: "detached" });
      for (const line of mine) await admin.line(line).first().waitFor();
      assert.equal(await admin.line(not).count(), 0, `${where}: ${who} finds somebody else's line`);
    }
    await people.selectOption({ label: "Ada Lin" });
    await admin.line(words.asked).first().waitFor(); await admin.shoot("2-one-person");

    // The sandbox's record is a page of its own, without the other behind a tab, and it reads what ran there.
    await admin.page.route("**/api/xwatchdog/events?*", route => route.fulfill({ json: { epoch: "one", next_seq: 1, at_risk: false,
      events: [{ time: new Date().toISOString(), type: "exec", detail: { user: "box", cmd: "make fixture-report" } }] } }));
    await admin.page.goto(`${base}/admin?lang=${lang}#events`);
    await admin.page.getByRole("heading", { name: words.sandbox, exact: true }).waitFor();
    await admin.frame.locator(".audit-cmd-row").filter({ hasText: "make fixture-report" }).first().waitFor();
    assert.equal(await admin.frame.locator("[data-audit-tab]").count(), 0, where);

    // Given the duty: the same page and the same facts, no export, and no reason.
    await auditor.open();
    await auditor.line(words.person).waitFor(); await auditor.line(words.declined).waitFor();
    assert.equal(await auditor.frame.getByText(WHY).count(), 0, where);
    assert.equal(await auditor.frame.getByRole("button", { name: words.export }).count(), 0, where);
    await auditor.shoot("3-audit-duty");

    assert.deepEqual(errors, [], where);
    for (const context of contexts) await context.close();
    await running.stop(); running = undefined;
    process.stdout.write(`audit: ${where}\n`);
  }
} finally {
  await browser?.close(); await running?.stop();
  restoreEnvironment();
}
