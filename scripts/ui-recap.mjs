/**
 * The recap in a real browser (docs/137): it is there when somebody comes back, is written once, says of each task what the
 * record says, arrives by itself when a task ends while they watch, goes when they write, and fits a wide page and a phone in
 * both themes. `UI_LAYOUT_SHOTS=<folder>` keeps the pictures.
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { hermeticEnv } from "./test-env.mjs";

const HEADERS = { authorization: "Bearer recap", "x-agentbox-user": "web:chris" };

async function startFixture(args) {
  const home = mkdtempSync(join(tmpdir(), "lumen-recap-"));
  const child = spawn(process.execPath, ["--experimental-transform-types", "scripts/ui-recap-fixture.ts", ...args], {
    env: { ...hermeticEnv(), AGENTBOX_HOME: home, AGENTBOX_TRUST_GATEWAY_IDENTITY: "1" }, stdio: ["ignore", "pipe", "pipe"],
  });
  const stop = async () => {
    child.kill("SIGTERM");
    if (child.exitCode === null) await new Promise(done => child.once("exit", done));
    rmSync(home, { recursive: true, force: true });
  };
  const meta = await new Promise((ready, reject) => {
    let text = "", diagnostics = "";
    const timer = setTimeout(() => reject(new Error("recap server did not start: " + diagnostics)), 30000);
    child.stderr.on("data", data => { diagnostics = (diagnostics + data).slice(-4000); });
    child.once("exit", code => { clearTimeout(timer); reject(new Error("recap server exited " + code + ": " + diagnostics)); });
    child.stdout.on("data", data => {
      text += data;
      const line = text.split("\n").find(one => one.startsWith('{"base"'));
      if (line) { clearTimeout(timer); ready(JSON.parse(line)); }
    });
  }).catch(async error => { await stop(); throw error; });
  return { meta, stop };
}

const WORDS = {
  en: { said: "The launch post is ready except for two numbers", unknown: "Ended without saying what happened", weekly: "Weekly numbers", mine: "Show recaps" },
  zh: { said: "发布稿只差你要发来的两个数字", unknown: "结束时没有说明结果", weekly: "每周数据", mine: "显示回顾" },
};
const shots = process.env.UI_LAYOUT_SHOTS;
if (shots) mkdirSync(shots, { recursive: true });
let browser, fixture;
try {
  browser = await chromium.launch({ headless: true, ...(process.env.UI_LAYOUT_BROWSER ? { executablePath: process.env.UI_LAYOUT_BROWSER } : {}) });
  for (const lang of ["en", "zh"]) {
    fixture = await startFixture(lang === "zh" ? ["--zh"] : []);
    const { meta } = fixture, words = WORDS[lang], errors = [];
    const written = async () => (await (await fetch(meta.model + "/recaps")).json()).length;
    const post = async (path, body) => { const got = await fetch(meta.base + path, { method: "POST", headers: { ...HEADERS, "content-type": "application/json" }, body: JSON.stringify(body) }); assert.ok(got.ok, `${path}: ${got.status}`); };
    const open = async (width, height, agent) => {
      const context = await browser.newContext({ viewport: { width, height }, extraHTTPHeaders: HEADERS, deviceScaleFactor: 2, ...(width < 500 ? { hasTouch: true, isMobile: true } : {}) });
      const page = await context.newPage();
      page.on("pageerror", error => errors.push(error.message));
      await page.goto(`${meta.base}/?ui=next&lang=${lang}`);
      await page.locator(".agent", { hasText: agent }).first().click();
      return page;
    };

    // Coming back: one card at the foot of the conversation, on both sizes and in both themes, from one call.
    for (const [width, height] of [[1440, 900], [390, 844]]) {
      const page = await open(width, height, "Nova"), where = `${lang} ${width}`;
      const card = page.locator(".thread .recap");
      await card.waitFor({ timeout: 15000 });
      assert.match(await card.locator(".recap-text").innerText(), new RegExp(words.said), where);
      assert.equal(await card.locator(".recap-tasks li").count(), 3, where);
      assert.equal(await page.locator(".recap-state", { hasText: words.unknown }).count(), 1, `${where}: the run that never said how it went is shown as that`);
      assert.equal(await page.locator('.recap-state[data-kind="ok"]').count(), 1, `${where}: only the run on record as done is coloured as done`);
      const box = await card.boundingBox(), composer = await page.locator("#composer-form").boundingBox();
      assert.ok(box.x >= 0 && box.x + box.width <= width + 1, `${where}: the card leaves the window`);
      assert.ok(box.y + box.height <= composer.y + 1 && box.y + box.height > 0, `${where}: the card is not in view above the composer (${JSON.stringify({ box, composer })})`);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), `${where}: the page is wider than the window`);
      for (const cut of await card.locator(".recap-text, .recap-name, .recap-state, .recap-facts").evaluateAll(nodes => nodes.map(node => node.scrollWidth > node.clientWidth + 1 && getComputedStyle(node).display !== "inline"))) assert.equal(cut, false, `${where}: words are cut off`);
      if (width < 500) for (const row of await card.locator(".recap-tasks button").all()) assert.ok((await row.boundingBox()).height >= 36, `${where}: a row is too small to press`);
      for (const theme of ["light", "dark"]) {
        await page.evaluate(value => document.documentElement.setAttribute("data-theme", value), theme);
        const [ground, ink] = await card.locator(".recap-text").evaluate(node => [getComputedStyle(node.closest(".recap")).backgroundColor, getComputedStyle(node).color]);
        assert.notEqual(ground, ink);
        if (shots) await page.screenshot({ path: join(shots, `recap-${lang}-${width}-${theme}.png`) });
      }
      if (width < 500) {
        // A row opens the run it names.
        await card.locator(".recap-tasks button").first().click();
        await page.locator("#screen-body .run-head").waitFor();
      }
      await page.context().close();
    }
    assert.equal(await written(), 1, `${lang}: two people's worth of looking is one call`);

    // Watching: a task that ends while the conversation is open brings the recap by itself.
    const page = await open(1440, 900, "Mira");
    await page.locator("#composer-text").waitFor();
    await page.waitForTimeout(500);
    assert.equal(await page.locator(".recap").count(), 0, `${lang}: nothing ended and nothing was said`);
    const boxId = await page.evaluate(id => fetch("/api/recap", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ agent: id, moment: "return" }) }).then(got => got.json()).then(got => got.recap.runs[0].boxId), meta.nova);
    await post("/api/schedules/runner", { slug: "weekly-numbers", boxId, agentId: meta.mira });
    await post("/api/schedules/run", { slug: "weekly-numbers" });
    await page.locator(".recap .recap-name", { hasText: words.weekly }).waitFor({ timeout: 25000 });
    assert.equal(await written(), 2, lang);
    if (shots) await page.screenshot({ path: join(shots, `recap-${lang}-arrives.png`) });

    // Writing: it is no longer where things stand.
    await page.locator("#composer-text").fill(lang === "zh" ? "谢谢" : "Thanks");
    await page.locator("#composer-send").click();
    await page.locator(".recap").waitFor({ state: "detached", timeout: 15000 });

    // The switch is where the manual says.
    await page.goto(`${meta.base}/?ui=next&lang=${lang}&view=settings&pane=mine`);
    await page.locator("label", { hasText: words.mine }).locator("input").waitFor();
    const explanation = page.locator(".setting:has([data-recap]) > p.why");
    assert.ok(await explanation.evaluate(p => p.clientWidth <= 42 * parseFloat(getComputedStyle(p).fontSize)
      && p.scrollWidth <= p.clientWidth + 1 && p.scrollHeight <= p.clientHeight + 1), lang + ": recap explanation is too wide or cut off");
    assert.equal(await page.locator("label", { hasText: words.mine }).locator("input").isChecked(), true);
    await page.context().close();
    assert.deepEqual(errors, [], lang);
    await fixture.stop(); fixture = undefined;
    console.log(`recap ${lang}: comes back once, wide and on a phone, light and dark; arrives when a task ends; goes when somebody writes`);
  }
} finally {
  await browser?.close();
  await fixture?.stop();
}
