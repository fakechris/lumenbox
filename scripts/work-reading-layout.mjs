/** Actual production page, isolated durable fixtures, and bounded rendering at history scale. */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium } from "playwright-core";
import { hermeticEnv } from "./test-env.mjs";

const home = mkdtempSync(join(tmpdir(), "work-reading-browser-"));
const output = resolve(process.env.UI_LAYOUT_OUTPUT ?? "research/work-reading-layout");
mkdirSync(output, { recursive: true });
const child = spawn(process.execPath, ["--experimental-transform-types", "scripts/ui-layout-fixture.ts", "--work-scale"], { env: { ...hermeticEnv(), AGENTBOX_HOME: home, AGENTBOX_TRUST_GATEWAY_IDENTITY: "1" }, stdio: ["ignore", "pipe", "pipe"] });
let browser, activePage;
try {
  const meta = await new Promise((done, reject) => {
    let text = "", diagnostic = "";
    const timer = setTimeout(() => reject(new Error("fixture startup: " + diagnostic)), 30000);
    child.stderr.on("data", chunk => { diagnostic = (diagnostic + chunk).slice(-3000); });
    child.once("exit", code => { clearTimeout(timer); reject(new Error("fixture exited " + code + diagnostic)); });
    child.stdout.on("data", chunk => { text += chunk; const line = text.split("\n").find(line => line.startsWith('{"base"')); if (line) { clearTimeout(timer); done(JSON.parse(line)); } });
  });
  browser = await chromium.launch({ headless: true, ...(process.env.UI_LAYOUT_BROWSER ? { executablePath: process.env.UI_LAYOUT_BROWSER } : {}) });
  const results = [];
  for (const lang of ["zh", "en"]) for (const dark of [false, true]) for (const width of [1440, 480]) {
    const context = await browser.newContext({ viewport: { width, height: 1000 }, extraHTTPHeaders: { authorization: "Bearer layout-fixture", "x-agentbox-user": "web:layout-viewer" }, colorScheme: dark ? "dark" : "light" });
    await context.addInitScript(() => localStorage.setItem("lumen-onboarded", "1"));
    const page = await context.newPage(), errors = [], requests = []; activePage = page;
    page.on("pageerror", error => errors.push(error.message));
    page.on("request", request => requests.push(request.url()));
    await page.route("**/*", route => route.request().url().startsWith(meta.base) ? route.continue() : route.abort());
    page.setDefaultTimeout(10000);
    await page.goto(meta.base + "/?lang=" + lang + "&task=" + meta.task);
    await page.evaluate(dark => { document.documentElement.dataset.theme = dark ? "dark" : "light"; }, dark);
    await page.locator("#panel-inner h3").waitFor();
    await page.waitForFunction(() => panel.total >= 2000);
    assert.ok(await page.evaluate(() => panel.steps.length <= 200));
    assert.equal(await page.locator("details.process").evaluate(n => n.open), false);
    assert.ok(!requests.some(url => url.includes("/execution/step?")));
    await page.locator("details.process summary").click();
    const count = await page.locator(".process li").count();
    assert.ok(count > 0 && count <= 12);
    await page.evaluate(() => renderPanel());
    assert.equal(await page.locator("details.process").evaluate(n => n.open), true);
    assert.equal(await page.locator(".process li").count(), count);
    await page.addStyleTag({ content: "html{font-size:24px}" });
    assert.equal(await page.locator("#panel").evaluate(n => n.scrollWidth > n.clientWidth + 1), false);
    const refusedPress = await context.request.post(meta.base + "/api/prompt", { data: { agent: meta.agent, conversation: "main", text: '[Action "confirm" on card missing-fixture-card]', surfaceAction: { surface: "missing-fixture-card", name: "confirm" }, messageId: "missing-card-" + lang + "-" + width } });
    assert.equal(refusedPress.status(), 409, "a missing card cannot admit a new user task or invoke a model");
    const afterPress = await (await context.request.get(meta.base + "/api/tasks/list?records=user&limit=1")).json();
    assert.equal(afterPress.total, 1600);
    assert.doesNotMatch(JSON.stringify(afterPress), /Internal probe fixture/);
    const proof = lang + "-" + width + "-" + dark;
    await page.screenshot({ path: join(output, proof + ".png") });
    assert.deepEqual(errors, []);
    results.push({ lang, dark, width, tasks: 1600, steps: 2000, visibleGroups: count });
    process.stdout.write(JSON.stringify({ case: proof, passed: true }) + "\n");
    await context.close();
  }
  writeFileSync(join(output, "results.json"), JSON.stringify(results, null, 2));
  process.stdout.write(JSON.stringify({ passed: results.length, output }) + "\n");
} catch (error) {
  if (activePage && !activePage.isClosed()) await activePage.screenshot({ path: join(output, "failure.png") }).catch(() => {});
  throw error;
} finally {
  await browser?.close(); child.kill("SIGTERM"); rmSync(home, { recursive: true, force: true });
}
