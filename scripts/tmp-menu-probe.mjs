/** Real browser geometry, alongside the bookmark and control checks in ui-layout.mjs. See docs/92. */
import { checkLiveStream } from "./live-stream-layout.mjs";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { hermeticEnv } from "./test-env.mjs";

/** The fixture server in a fresh home; `stop` ends it and removes the home. */
async function startFixture(args = []) {
  const home = mkdtempSync(join(tmpdir(), "lumen-next-layout-"));
  const child = spawn(process.execPath, ["--experimental-transform-types", "scripts/ui-layout-fixture.ts", ...args], {
    env: { ...hermeticEnv(), AGENTBOX_HOME: home, AGENTBOX_TRUST_GATEWAY_IDENTITY: "1" }, stdio: ["ignore", "pipe", "pipe"],
  });
  const stop = async () => {
    child.kill("SIGTERM");
    if (child.exitCode === null) await new Promise(resolveExit => child.once("exit", resolveExit));
    rmSync(home, { recursive: true, force: true });
  };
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
  }).catch(async error => { await stop(); throw error; });
  return { meta, stop };
}

const waiting = await startFixture(["--needs"]); const browser = await chromium.launch({ headless: true });
try {
  const agentId = waiting.meta.agent, pending = [
    { id: "ap1", agentId, description: 'Nova: CreateAgent — {"name":"OpsOne"}', action: "create a new agent", phrase: { en: "Create the agent OpsOne", zh: "新建智能体 OpsOne" }, why: "The team needs an ops agent for the weekly checklist." },
    { id: "ap2", agentId, description: "Nova: local_run — npm run build (in /Users/c/site)", why: "Building and publishing the site.", local: { kind: "run", folder: "/Users/c/site", cwd: "/Users/c/site", reads: ["/Users/c/site"], writes: ["/Users/c/site"], hosts: ["registry.npmjs.org", "example.com"], prefix: ["npm", "run"],
      command: "npm run build && rsync -av --delete dist/ deploy@example.com:/var/www/site/ && curl -fsS https://example.com/healthz && echo published >> deploy.log" } },
  ];

  const lang = "en", width = 800, height = 600;
  const context = await browser.newContext({ viewport: { width, height }, extraHTTPHeaders: { authorization: "Bearer layout-fixture", "x-agentbox-user": "web:layout-viewer" } });
  const page = await context.newPage();
  await page.route("**/api/policy", route => route.fulfill({ json: { pending } }));
  await page.route("**/api/cards", route => route.fulfill({ json: { approvals: pending, secrets: [], handovers: [] } }));
  await page.goto(`${waiting.meta.base}/?ui=next&lang=${lang}&agent=${agentId}`);
  await page.locator("#need-pill .need-pill").waitFor(); await page.waitForTimeout(800);
  await page.evaluate(() => { window.measure = () => { const v = document.getElementById("view"), view = v.getBoundingClientRect(), composer = document.getElementById("composer-form").getBoundingClientRect();
    const menu = document.querySelector('.card-inline-approval[data-held="ap2"] .split-menu'), split = menu.parentNode.getBoundingClientRect(), items = [...menu.querySelectorAll("button")].map(n => n.getBoundingClientRect()), bottom = Math.min(view.bottom, composer.top);
    return { cut: items.filter(r => r.top < view.top - 1 || r.bottom > bottom + 1).length, hidden: menu.hidden, up: menu.classList.contains("up"), view: [view.top, bottom].map(Math.round), anchor: [split.top, split.bottom].map(Math.round), menu: [items[0].top, items.at(-1).bottom].map(Math.round), scroll: Math.round(v.scrollTop), max: v.scrollHeight - v.clientHeight, mode: chatScroll.mode }; };
    window.card = () => document.querySelector('.card-inline-approval[data-held="ap2"]'); window.frame = () => new Promise(r => requestAnimationFrame(() => setTimeout(r, 30))); });
  const run = async (name, fn) => { await page.evaluate(() => { closeSplitMenus(); render(); }); await page.waitForTimeout(150); console.log(name.padEnd(46), JSON.stringify(await page.evaluate(fn))); };
  await run("open", async () => { card().scrollIntoView({ block: "end" }); card().querySelector(".split-caret").click(); return measure(); });
  await run("open, redraw, at once", async () => { card().scrollIntoView({ block: "end" }); card().querySelector(".split-caret").click(); render(); return measure(); });
  await run("open, redraw, a frame later", async () => { card().scrollIntoView({ block: "end" }); card().querySelector(".split-caret").click(); render(); await frame(); return measure(); });
  await run("open, frame, redraw, frame", async () => { card().scrollIntoView({ block: "end" }); await frame(); card().querySelector(".split-caret").click(); await frame(); render(); await frame(); return measure(); });
  await run("open, redraw twice, frame each", async () => { card().scrollIntoView({ block: "end" }); await frame(); card().querySelector(".split-caret").click(); for (let i = 0; i < 2; i++) { render(); await frame(); } return measure(); });
  await run("scrolled, redraw, open", async () => { card().scrollIntoView({ block: "end" }); render(); card().querySelector(".split-caret").click(); return measure(); });
  await run("scrolled, frame, redraw, open", async () => { card().scrollIntoView({ block: "end" }); await frame(); render(); await frame(); card().querySelector(".split-caret").click(); return measure(); });
  await run("at the very end, open", async () => { scrollToEnd($("view")); await frame(); card().querySelector(".split-caret").click(); return measure(); });
  for (const up of [40, 80, 120, 160, 200]) await run("card " + up + " px higher, open", new Function(`return (async () => { card().scrollIntoView({ block: "end" }); $("view").scrollTop += ${up}; await frame(); card().querySelector(".split-caret").click(); return measure(); })()`));
  for (const d of [40, 80, 120]) await run("card " + d + " px lower, open", new Function(`return (async () => { card().scrollIntoView({ block: "end" }); $("view").scrollTop -= ${d}; await frame(); card().querySelector(".split-caret").click(); return measure(); })()`));
  for (const wait of ["at once", "a frame later"]) await run("reading, open, redraw, " + wait, new Function(`return (async () => { card().scrollIntoView({ block: "end" }); $("view").scrollTop -= 90; await frame(); card().querySelector(".split-caret").click(); render(); ${wait === "at once" ? "" : "await frame();"} return measure(); })()`));
  console.log("menu", JSON.stringify(await page.evaluate(() => { const m = document.querySelector('.card-inline-approval[data-held="ap2"] .split-menu'); return [m.offsetHeight, m.offsetWidth, [...m.children].map(n => [n.tagName, n.offsetHeight, n.textContent.length])]; })));
} finally { await browser.close(); await waiting.stop(); }
