/** Global management through real routes and actual controls against an isolated installation. */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium } from "playwright-core";
import { hermeticEnv } from "./test-env.mjs";
const home = mkdtempSync(join(tmpdir(), "work-governance-browser-")), output = resolve(process.env.UI_LAYOUT_OUTPUT ?? "research/work-governance-layout"); mkdirSync(output, { recursive: true });
const child = spawn(process.execPath, ["--experimental-transform-types", "scripts/work-governance-fixture.ts"], { env: { ...hermeticEnv(), AGENTBOX_HOME: home, AGENTBOX_TRUST_GATEWAY_IDENTITY: "1" }, stdio: ["ignore", "pipe", "pipe"] });
let browser, active;
try {
  const meta = await new Promise((done, reject) => { let text = "", diagnostic = ""; const timer = setTimeout(() => reject(Error("Fixture startup: " + diagnostic)), 30000); child.stderr.on("data", chunk => { diagnostic = (diagnostic + chunk).slice(-3000); }); child.on("exit", code => { clearTimeout(timer); reject(Error("Fixture exited " + code + ": " + diagnostic)); }); child.stdout.on("data", chunk => { text += chunk; const line = text.split("\n").find(line => line.startsWith('{"base"')); if (line) { clearTimeout(timer); done(JSON.parse(line)); } }); });
  browser = await chromium.launch({ headless: true, ...(process.env.UI_LAYOUT_BROWSER ? { executablePath: process.env.UI_LAYOUT_BROWSER } : {}) });
  const results = []; let caseIndex = 0;
  for (const lang of ["zh", "en"]) for (const dark of [false, true]) for (const width of [1440, 480]) {
    const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, extraHTTPHeaders: { authorization: "Bearer layout-fixture", "x-agentbox-user": "web:layout-viewer" } }); await context.addInitScript(() => localStorage.setItem("lumen-onboarded", "1"));
    const page = await context.newPage(), errors = []; active = page; page.on("pageerror", error => errors.push(error.message));
    await page.route("**/*", route => route.request().url().startsWith(meta.base) ? route.continue() : route.abort());
    page.setDefaultTimeout(10000);
    await page.goto(meta.base + "/?view=system&lang=" + lang);
    await page.setViewportSize({ width, height: 1000 });
    await page.evaluate(dark => { document.documentElement.dataset.theme = dark ? "dark" : "light"; }, dark);
    await page.locator(".settings-subtabs button").nth(2).click();
    await page.waitForFunction(() => manage.data !== null);
    const tab = key => page.evaluate(key => t("ui.next.manage.section." + key), key);
    const choose = async key => {
      const label = await tab(key);
      await page.getByRole("button", { name: label }).first().click();
      await page.waitForFunction(key => manage.section === key && manage.data !== null, key);
    };
    await choose("future");
    const before = await page.evaluate(() => manage.data.total);
    assert.ok(before > 50);
    const title = await page.evaluate(() => manage.data.rows.find(r => r.actions?.length)?.title);
    assert.ok(title);
    const item = page.locator(".fact").filter({ hasText: title }).first();
    await item.locator("button.act").first().click();
    await page.waitForFunction(() => manage.pending && manage.pending.selections.length === 1);
    await page.getByRole("button", { name: await page.evaluate(() => t("ui.next.auto.cancel")), exact: true }).first().click();
    await page.waitForFunction(() => !manage.pending);
    assert.equal((await (await context.request.get(meta.base + "/api/work-management?section=future")).json()).total, before);
    await choose("history");
    const reply = "Old reply " + (149 - caseIndex++);
    await page.getByPlaceholder(await page.evaluate(() => t("ui.next.work.find")), { exact: true }).last().fill(reply);
    await page.waitForFunction(reply => manage.search === reply && manage.data.rows.some(row => row.title.includes(reply)), reply);
    await page.addStyleTag({ content: "html{font-size:24px}" });
    assert.equal(await page.locator("#view").evaluate(n => n.scrollWidth > n.clientWidth + 1), false);
    await page.screenshot({ path: join(output, lang + "-" + width + "-" + dark + ".png") });
    assert.deepEqual(errors, []); results.push({ lang, dark, width, before }); await context.close();
  }
  writeFileSync(join(output, "results.json"), JSON.stringify(results, null, 2)); process.stdout.write(JSON.stringify({ passed: results.length }) + "\n");
} catch (error) { if (active && !active.isClosed()) await active.screenshot({ path: join(output, "failure.png") }).catch(() => {}); throw error; }
finally { await browser?.close(); child.kill("SIGTERM"); rmSync(home, { recursive: true, force: true }); }
