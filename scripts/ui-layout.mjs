/** Real browser geometry, separate from the hermetic unit-test runner. See docs/92. */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve, join } from "node:path";
import { chromium } from "playwright-core";
import { hermeticEnv } from "./test-env.mjs";

const home = mkdtempSync(join(tmpdir(), "lumen-layout-"));
const output = resolve(process.env.UI_LAYOUT_OUTPUT ?? "research/ui-layout");
mkdirSync(output, { recursive: true });
const child = spawn(process.execPath, ["--experimental-transform-types", "scripts/ui-layout-fixture.ts", "--reading"], {
  env: { ...hermeticEnv(), AGENTBOX_HOME: home, AGENTBOX_TRUST_GATEWAY_IDENTITY: "1" }, stdio: ["ignore", "pipe", "pipe"],
});
let browser;
try {
  const meta = await new Promise((resolveReady, reject) => {
    let text = "", diagnostics = "";
    const timer = setTimeout(() => reject(new Error("layout server did not start: " + diagnostics)), 30000);
    child.stderr.on("data", data => { diagnostics = (diagnostics + data).slice(-4000); });
    child.once("exit", code => { clearTimeout(timer); reject(new Error("layout server exited " + code + ": " + diagnostics)); });
    child.stdout.on("data", data => {
      text += data;
      const line = text.split("\n").find(line => line.startsWith('{"base"'));
      if (line) { clearTimeout(timer); resolveReady(JSON.parse(line)); }
    });
  });
  browser = await chromium.launch({ headless: true, ...(process.env.UI_LAYOUT_BROWSER ? { executablePath: process.env.UI_LAYOUT_BROWSER } : {}) });
  const metrics = [];
  for (const lang of ["en", "zh"]) {
    const context = await browser.newContext({ viewport: { width: 1800, height: 1100 }, extraHTTPHeaders: {
      authorization: "Bearer layout-fixture", "x-agentbox-user": "web:layout-viewer",
    } });
    await context.addInitScript(() => localStorage.setItem("lumen-onboarded", "1"));
    const page = await context.newPage(), errors = [];
    const actualSetup = await (await context.request.get(meta.base + "/api/setup")).json();
    assert.equal(actualSetup.established, true); assert.equal(actualSetup.box, false);
    assert.equal(typeof actualSetup.installationId, "string");
    const boxId = actualSetup.installationId;
    assert.equal(actualSetup.byBox[boxId].established, true);
    page.on("pageerror", error => errors.push(error.stack));
    page.setDefaultTimeout(8000);
    await page.route("**/*", route => route.request().url().startsWith(meta.base) ? route.continue() : route.abort());
    await context.addCookies([{ name: "lumen-ui", value: "classic", url: meta.base }]);
    await page.goto(meta.base + "/?ui=classic&lang=" + lang + "&agent=" + meta.agent + "&conversation=main&m=0");
    await page.locator("#composer-text").waitFor();
    await page.locator("#view [data-anchored].landed").waitFor();
    assert.equal(await page.locator("#view [data-anchored]").count(), 1);
    assert.ok(!(await context.cookies()).some(cookie => cookie.name === "lumen-ui"));
    assert.equal(await page.locator("#classic").count(), 0);
    for (const path of ["/app/jev-settings.js", "/app/supervision.js"]) {
      assert.equal((await context.request.get(meta.base + path)).status(), 404);
    }
    await page.route("**/api/schedules", route => route.abort(), { times: 1 });
    await page.locator('[data-chip="routines"]').click();
    const retry = page.locator("#screen-body button.act").filter({ hasText: lang === "zh" ? "重试" : "Retry" });
    await retry.waitFor();
    assert.match(await page.locator("#screen-body").innerText(), /定时任务|timed tasks/);
    await Promise.all([page.waitForResponse(r => r.url().endsWith("/api/schedules") && r.ok()), retry.click()]);
    await retry.waitFor({ state: "detached" });
    await page.locator("#screen-close").click();
    const sent = [];
    const reply = (glob, json) => page.route("**/api/" + glob, route => {
      if (route.request().method() === "POST") sent.push(route.request().postDataJSON());
      return route.fulfill({ json });
    });
    await reply("recordings?*", { recordings: [{ file: "A & B.mp4" }] });
    await reply("agents/config-versions/diff?*", { from: 1, to: 2, changes: [{ field: "name", before: "<before>", after: "B" }] });
    await reply("org-knowledge/receipts?*", { receipts: [{ decision: "Accepted", by: "Reviewer", because: "Checked" }] });
    await reply("work-control/pause-members", { paused: [meta.agent], failures: [], results: [] });
    await reply("guests/collections/rename", { collections: [] });
    // Exercise the same lazy controls with data unavailable in a fresh installation.
    const words = await page.evaluate(id => {
      const host = document.createElement("dialog"); document.body.appendChild(host); host.id = "case"; host.showModal();
      const agent = next.agents[id];
      agentConfig.versions = [{ n: 1, at: "2026-01-01", by: id, changes: [] }]; agentConfig.current = 2;
      settings.setup = { ...settings.setup, edition: "organisation" };
      guests.data = { collections: [{ id: "collection-1", name: "Initial" }] };
      host.append(deskControls(agent), historyFold(agent), adjustBlock({ id: "t1", status: "open" }), guestKnowledgeBlock(), stopUnlinked({ id: "t1" }));
      return ["archive.recordings", "archive.compare", "archive.receipts", "team.rename"].map(key => t("ui.next." + key)).concat(t("ui.wc.pauseSelected"));
    }, meta.agent);
    const host = page.locator("#case");
    const action = i => host.getByRole("button", { name: words[i], exact: true });
    await action(0).click();
    assert.equal(await host.locator("a[target=_blank][href^='/recording?']").getAttribute("href"), "/recording?agent=" + encodeURIComponent(meta.agent) + "&name=A%20%26%20B.mp4");
    await host.locator("details[data-lazy-fold] summary").click();
    assert.equal(await host.locator("a[download]").getAttribute("download"), "A & B.mp4");
    await action(1).click(); await host.getByText("name: <before> → B").waitFor();
    await action(2).click(); await host.getByText(/Accepted.*Checked/).waitFor();
    await host.locator("details:not([data-lazy-fold]) summary").first().click();
    await host.getByLabel(words[3], { exact: true }).fill("Renamed");
    await Promise.all([page.waitForResponse("**/api/guests/collections/rename"), action(3).click()]);
    assert.deepEqual(sent.shift(), { id: "collection-1", name: "Renamed" });
    assert.equal(await action(4).isDisabled(), true);
    await host.locator(".needbox input[type=checkbox]").first().check();
    const chosen = await host.locator(".needbox input:checked").evaluate(n => n.parentElement.textContent);
    await Promise.all([page.waitForResponse("**/api/work-control/pause-members"), action(4).click()]);
    assert.equal(sent.length, 1); assert.equal(sent[0].agents.length, 1); assert.ok(chosen.includes("(" + sent[0].agents[0] + ")"));
    await page.goto(meta.base + "/?lang=" + lang + "#spend?day=2026-05-01");
    await page.locator("#view .needbox").filter({ hasText: "2026-05-01" }).waitFor();
    assert.equal(new URL(page.url()).searchParams.get("view"), "usage");
    await page.reload();
    await page.locator("#view .needbox").filter({ hasText: "2026-05-01" }).waitFor();
    await page.locator('[data-nav="settings"]').first().click({ timeout: 4000 });
    assert.equal(new URL(page.url()).hash, "");
    await page.goBack();
    await page.locator("#view .needbox").filter({ hasText: "2026-05-01" }).waitFor();
    await page.goto(meta.base + "/?lang=" + lang + "&view=settings&pane=guests");
    await page.waitForURL("**/admin?lang=" + lang + "#guests");
    const guests = page.frameLocator("iframe");
    await guests.getByRole("button", { name: lang === "zh" ? "访客知识库" : "Knowledge base", exact: true }).click();
    const general = lang === "zh" ? "组织通用" : "General";
    await guests.getByText(general + " · 0", { exact: true }).click();
    assert.equal(await guests.locator("details.fold[open] input").last().inputValue(), general);
    metrics.push({ lang, controls: words.length });
    await page.unrouteAll({ behavior: "wait" }); // Finish in-flight state reads before disposing their responses.
    assert.deepEqual(errors, []);
    await context.close();
  }
  writeFileSync(join(output, "results.json"), JSON.stringify(metrics, null, 2) + "\n");
  console.log(`layout: ${metrics.length} real browser cases passed`);
} finally {
  await browser?.close();
  child.kill("SIGTERM");
  if (child.exitCode === null) await new Promise(resolveExit => child.once("exit", resolveExit));
  rmSync(home, { recursive: true, force: true });
}
