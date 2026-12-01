/** Real browser geometry for the rebuilt page (INV-1825), beside ui-layout.mjs which checks the classic one. See docs/92. */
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

const fixture = await startFixture(), meta = fixture.meta;
let browser, waiting, cases = 0;
try {
  browser = await chromium.launch({ headless: true, ...(process.env.UI_LAYOUT_BROWSER ? { executablePath: process.env.UI_LAYOUT_BROWSER } : {}) });
  for (const lang of ["en", "zh"]) for (const width of [1440, 480]) {
    const where = `${lang} ${width}`;
    const context = await browser.newContext({ viewport: { width, height: 900 }, extraHTTPHeaders: { authorization: "Bearer layout-fixture", "x-agentbox-user": "web:layout-viewer" } });
    const page = await context.newPage(), errors = [];
    page.on("pageerror", error => errors.push(error.message));
    page.on("console", message => { if (message.type() === "error") errors.push(message.text()); });
    // Nothing may be wider than the window: a sideways scrollbar is a control somebody cannot reach.
    const fits = async what => assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), `${where}: ${what} is wider than the window`);
    const box = async selector => { const found = await page.locator(selector).first().boundingBox(); assert.ok(found, `${where}: ${selector} is not drawn`); return found; };
    const inside = (inner, outer, what) => assert.ok(inner.x >= outer.x - 1 && inner.x + inner.width <= outer.x + outer.width + 1, `${where}: ${what} leaves its column`);
    await page.goto(`${meta.base}/?ui=next&lang=${lang}`);
    await page.waitForSelector(".agent"); await fits("the landing");
    const membership = page.locator("#box-members details");
    await membership.locator("summary").click();
    const description = membership.locator("div");
    await description.waitFor();
    assert.match(await description.textContent(), lang === "en" ? /^Team sandbox: .* or the web page\.$/ : /^团队沙盒：.*访问它。$/);
    assert.equal(await description.evaluate(node => node.scrollWidth <= node.clientWidth + 1), true, `${where}: the team sandbox description is clipped`);
    await membership.locator("summary").click();
    await page.locator(".agent").first().click();
    await page.waitForSelector("[data-result]"); await fits("the conversation");
    // The conversation: the result card and the box you type in sit in the same column, on screen.
    const view = await box("#view"), card = await box("[data-result]"), composer = await box("#composer-text");
    inside(card, view, "the result card"); inside(composer, { x: 0, width }, "the composer");
    // What waits stands below the conversation, which ends above it, and above the box you type in: no message is half behind the card (INV-2383).
    const dock = await box("#dock"); assert.ok(view.y + view.height <= dock.y + 1, `${where}: the conversation runs behind the card below it`);
    assert.ok(dock.y + dock.height <= composer.y + 1, `${where}: the card is not above the box you type in`);
    assert.ok(composer.y + composer.height <= 900 + 1, `${where}: the composer is below the fold`);
    // Its buttons: side by side or wrapped, never on top of each other.
    const buttons = await page.locator("[data-result] .acts button").evaluateAll(nodes => nodes.map(node => { const r = node.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height, cut: node.scrollWidth > node.clientWidth + 1 }; }));
    assert.equal(buttons.length, 3, `${where}: the card offers confirm, send back and remind me later`);
    for (const [index, a] of buttons.entries()) {
      assert.equal(a.cut, false, `${where}: a card button's words are cut off`);
      for (const b of buttons.slice(index + 1)) assert.ok(a.x + a.w <= b.x + 1 || b.x + b.w <= a.x + 1 || a.y + a.h <= b.y + 1 || b.y + b.h <= a.y + 1, `${where}: two card buttons overlap`);
    }
    // Wide, the agent list stays beside the conversation; narrow, the conversation has the screen and a way back.
    if (width >= 1000) { const side = await box("#agents"); assert.ok(side.x + side.width <= view.x + 1, `${where}: the agent list covers the conversation`); }
    else assert.equal(await page.locator("#back").isVisible(), true, `${where}: no way back to the agent list`);
    // The work panel opens over it and stays on screen: the work's name, one "Show more" away, opens it (INV-2422).
    await page.locator("#dock .more-toggle").click();
    await page.locator("[data-result] .elsewhere").click();
    await page.waitForSelector("#panel-inner h3"); await page.waitForTimeout(350);
    inside(await box("#panel"), { x: 0, width }, "the work panel"); await fits("the work panel");
    await page.locator("#panel-close").click();
    if (width === 480) {
      await page.route("**/desktop/**", route => route.fulfill({ contentType: "text/html", body: "<p>Desktop fixture</p>" }));
      await page.route("**/api/desktop/control", route => route.fulfill({ json: { ok: true } }));
      const desktopBoxes = async route => {
        const response = await route.fetch(), result = await response.json();
        for (const computer of result.boxes) computer.connected = true;
        await route.fulfill({ response, json: result });
      };
      for (const deskWidth of [390, 400]) {
        await page.setViewportSize({ width: deskWidth, height: 679 });
        if (deskWidth === 390) {
          await page.locator("#screen-toggle").click();
          await page.locator(".screen-offline").waitFor();
          assert.equal(await page.locator(".desk .acts button").count(), 0);
          await page.route("**/api/boxes?*", desktopBoxes);
          await page.evaluate(() => refresh());
        }
        await page.locator(".desk .acts button").first().click();
        const note = page.locator(".desk p").filter({ hasText: /^(现在由你操作|You are driving)/ });
        await note.waitFor();
        assert.equal(await note.evaluate(node => node.scrollWidth <= node.clientWidth + 1), true, `${lang} ${deskWidth}: the driving instructions are clipped`);
        inside(await box(".desk .act-primary"), { x: 0, width: deskWidth }, "the hand-back button");
        await page.locator(".desk .act-primary").click();
        await note.waitFor({ state: "detached" });
      }
      await page.locator("#screen-close").click();
      await page.unroute("**/api/boxes?*", desktopBoxes);
      await page.setViewportSize({ width, height: 900 });
    }
    if (width < 1000) await page.locator("#back").click();
    for (const nav of ["work", "boxes", "settings"]) {
      await page.locator(`[data-nav="${nav}"]`).click(); await page.waitForTimeout(350); await fits(`the ${nav} view`);
      if (width < 1000) await page.locator("#back").click();
    }
    if (width < 1000) {
      await page.locator('[data-nav="work"]').click();
      await page.locator("#back").click();
      assert.ok(!new URL(page.url()).searchParams.has("view"), `${where}: closing Work clears its route`);
      await page.locator('[data-nav="settings"]').click();
      await page.goBack();
      await page.locator(".agent").first().waitFor();
      assert.ok(!new URL(page.url()).searchParams.has("view"), `${where}: Back from Settings returns to the agent list`);
    }
    await page.route("**/api/boxes?*", async route => {
      const response = await route.fetch(), result = await response.json();
      const shared = result.boxes.find(machine => machine.members === "everyone");
      result.boxes.push({ ...shared, id: "layout-shared", name: "Second shared box", agents: 0 });
      await route.fulfill({ response, json: result });
    });
    const checkMembershipRedraw = async what => {
      const folds = page.locator("#view details.box-members");
      await folds.nth(1).locator("summary").click();
      await page.evaluate(() => render());
      assert.deepEqual(await folds.evaluateAll(nodes => nodes.map(node => node.open)), [false, true], `${where}: ${what} should keep only the second box open after a redraw`);
    };
    await page.locator('[data-nav="boxes"]').click();
    await page.evaluate(() => refresh());
    await checkMembershipRedraw("Boxes");
    await page.getByRole("button", { name: lang === "en" ? "Open sandbox settings" : "打开沙盒设置", exact: true }).click();
    await checkMembershipRedraw("Settings → Boxes");
    // The way to the other language and the other page: on screen, side by side.
    if (width < 1000) { await page.goto(`${meta.base}/?ui=next&lang=${lang}`); await page.waitForSelector(".agent"); }
    const foot = [await box("#theme"), await box("#lang"), await box("#classic")];
    assert.ok(foot[1].height < 40, `${where}: the language switch wraps onto two lines`);
    assert.ok(foot[0].x + foot[0].width <= foot[1].x + 1 && foot[1].x + foot[1].width <= foot[2].x + 1 && foot[2].x + foot[2].width <= width + 1, `${where}: the foot controls overlap or leave the screen`);
    // A link to one piece of work opens it.
    await page.goto(`${meta.base}/?ui=next&lang=${lang}&task=${meta.task}`);
    await page.waitForSelector("#panel-inner h3"); inside(await box("#panel"), { x: 0, width }, "the linked work");
    assert.deepEqual(errors, [], `${where}: the page reported errors`);
    await context.close(); cases++;
  }
  // Settings → Channels at the desktop app's default and smallest windows (INV-2322): "Connect a channel" sends a person
  // here to press Set credentials, so every row's controls sit inside its card, on screen, with nothing to scroll sideways.
  for (const lang of ["en", "zh"]) for (const [width, height] of [[1360, 840], [1120, 720]]) {
    const where = `channels ${lang} ${width}`;
    const context = await browser.newContext({ viewport: { width, height }, extraHTTPHeaders: { authorization: "Bearer layout-fixture", "x-agentbox-user": "web:layout-viewer" } });
    const page = await context.newPage();
    await page.goto(`${meta.base}/?ui=next&lang=${lang}&view=settings&pane=doors`);
    const set = page.getByRole("button", { name: lang === "en" ? "Set credentials" : "填写凭据", exact: true });
    await set.first().waitFor();
    assert.equal(await set.count(), 2, `${where}: Feishu and DingTalk each offer Set credentials`);
    const rows = await page.locator(".setting .fact:has(.acts select)").evaluateAll(nodes => nodes.map(row => {
      const card = row.closest(".setting").getBoundingClientRect();
      const controls = [...row.querySelectorAll(".acts > *")].map(node => {
        const r = node.getBoundingClientRect();
        return { what: node.getAttribute("aria-label") || node.textContent.trim(), left: r.left, right: r.right };
      });
      return { card: { left: card.left, right: card.right }, controls };
    }));
    assert.ok(rows.length >= 2, `${where}: the channel rows are drawn`);
    for (const row of rows) for (const control of row.controls) {
      assert.ok(control.left >= row.card.left - 1 && control.right <= row.card.right + 1, `${where}: "${control.what}" leaves its card (${Math.round(control.right)} > ${Math.round(row.card.right)})`);
      assert.ok(control.right <= width + 1, `${where}: "${control.what}" is past the window's edge (${Math.round(control.right)} > ${width})`);
    }
    assert.equal(await page.locator("#view").evaluate(node => node.scrollWidth <= node.clientWidth + 1), true, `${where}: Settings → Channels scrolls sideways`);
    await context.close(); cases++;
  }
  const admin = await browser.newContext({
    extraHTTPHeaders: { authorization: "Bearer layout-fixture", "x-agentbox-user": "web:layout-viewer" },
  });
  const settings = await admin.newPage();
  const people = settings.getByRole("heading", { name: "People", exact: true });
  const overview = settings.getByRole("heading", { name: "Other settings", exact: true });
  await settings.goto(`${meta.base}/?ui=next&lang=en`);
  await settings.locator('[data-nav="settings"]').click();
  await overview.waitFor();
  await settings.getByRole("button", { name: /^Team\b/ }).click();
  await people.waitFor();
  const teamUrl = settings.url();
  assert.equal(new URL(teamUrl).searchParams.get("pane"), "team");
  await settings.reload();
  await people.waitFor();
  await settings.goBack();
  await overview.waitFor();
  await settings.goForward();
  await people.waitFor();
  await settings.locator('[data-nav="work"]').click();
  await settings.goBack();
  await people.waitFor();
  assert.equal(settings.url(), teamUrl);
  await settings.getByRole("button", { name: /Settings · Team/ }).click();
  await overview.waitFor();
  assert.equal(new URL(settings.url()).searchParams.has("pane"), false);

  // An agent opened from the sidebar while in Settings: the address is the conversation's, so a reload stays in it (INV-2324).
  await settings.goto(`${meta.base}/?ui=next&lang=en&view=settings&pane=doors`);
  await settings.getByRole("heading", { name: "Chat channels", exact: true }).waitFor();
  await settings.locator("#agents .agent").first().click();
  await settings.locator("#composer-text").waitFor();
  const back = new URL(settings.url()).searchParams;
  assert.equal(back.has("view") || back.has("pane"), false, `the conversation's address still says Settings: ${settings.url()}`);
  assert.equal(back.get("agent"), meta.agent, "the address names the agent whose conversation is open");
  await settings.reload();
  await settings.locator("#composer-text").waitFor();
  assert.equal(await settings.evaluate(() => document.body.dataset.view), "chat", "a reload lands in the conversation, not in Settings");
  await settings.goBack();
  await settings.getByRole("heading", { name: "Chat channels", exact: true }).waitFor();

  // Making an agent (INV-2370): the plus beside the team picker and not over it, the three ways, and each template's button inside the panel.
  for (const lang of ["en", "zh"]) for (const [width, height] of [[1360, 840], [1120, 720]]) {
    const where = `new agent, ${lang} ${width}`, making = await admin.newPage();
    await making.setViewportSize({ width, height });
    // Its sandbox is running: an agent is made only in one that runs (INV-2420), and the fixture's is a record with no box behind it.
    await making.route("**/api/boxes?*", async route => { const response = await route.fetch(), result = await response.json(); for (const one of result.boxes) one.connected = true; await route.fulfill({ response, json: result }); });
    await making.goto(`${meta.base}/?ui=next&lang=${lang}`);
    await making.waitForSelector(".agent");
    // The team picker is drawn once agents are on teams.
    await making.evaluate(() => { Object.keys(next.agents).forEach((id, i) => { next.agents[id].tags = [i % 2 ? "ship" : "media-desk"]; }); render(); });
    const rect = selector => making.evaluate(wanted => { const r = document.querySelector(wanted).getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; }, selector);
    const plus = await rect("#agent-new"), picker = await rect("#teams select");
    assert.ok(plus.w > 0 && picker.w > 0, `${where}: the plus and the team picker are both shown`);
    assert.ok(plus.x >= picker.x + picker.w || plus.x + plus.w <= picker.x || plus.y >= picker.y + picker.h || plus.y + plus.h <= picker.y, `${where}: the plus covers the team picker`);
    await making.click("#agent-new");
    await making.waitForSelector(".ways .way");
    assert.equal(await making.locator(".ways .way").count(), 3, `${where}: three ways to make an agent`);
    const panel = await rect("#member");
    for (const way of await making.locator(".ways .way").all()) {
      const b = await way.boundingBox();
      assert.ok(b.x >= panel.x && b.x + b.width <= panel.x + panel.w + 1, `${where}: a way leaves the panel`);
    }
    await making.click('.way[data-way="template"]');
    await making.waitForSelector(".template");
    for (const press of await making.locator(".template button.act").all()) {
      const b = await press.boundingBox();
      assert.ok(b.x >= panel.x && b.x + b.width <= panel.x + panel.w + 1, `${where}: a template's button leaves the panel`);
    }
    assert.ok(await making.locator(".template .chip").count() >= 1, `${where}: a team template is marked`);
    // A team template's row says what its members need connected, and a create that lacks it is answered in the panel (INV-2397):
    // the connector, the routines that do not run yet and the way to Settings, all inside the panel. The create itself is answered
    // here, so the fixture gains no agent; what the server answers is template-waiting.test.ts.
    const sales = making.locator(".template", { hasText: "mcp:crm" }).first();
    assert.match(await sales.locator(".why").last().textContent(), lang === "en" ? /Needs mcp:crm connected$/ : /需要连接 mcp:crm$/, `${where}: the team row does not say what its members need`);
    await making.route("**/api/templates/stamp", route => route.fulfill({ json: {
      created: [{ id: meta.agent, name: "Shang" }, { id: "gen", name: "Gen" }],
      waiting: [{ id: meta.agent, name: "Shang", connectors: ["mcp:crm"], routines: ["Morning sales brief"] }, { id: "gen", name: "Gen", connectors: ["mcp:crm"], routines: [] }],
    } }));
    await sales.locator("button.act").click();
    const notice = making.locator("#made-notice");
    await notice.waitFor();
    assert.match(await notice.textContent(), lang === "en" ? /The mcp:crm connector is missing\.These routines do not run yet: Morning sales brief\./ : /缺少 mcp:crm 连接器。这些例行任务暂时不会运行：Morning sales brief。/, `${where}: the notice does not name the connector and the routine`);
    for (const part of [notice, ...await notice.locator("button").all()]) {
      const b = await part.boundingBox();
      assert.ok(b.x >= panel.x && b.x + b.width <= panel.x + panel.w + 1 && b.y + b.height <= height + 1, `${where}: the notice leaves the panel`);
      assert.equal(await part.evaluate(node => node.scrollWidth <= node.clientWidth + 1), true, `${where}: the notice's words are cut off`);
    }
    assert.equal(await notice.locator("button").count(), 2, `${where}: the way to Settings, and the conversation`);
    if (process.env.UI_LAYOUT_SHOTS) await making.screenshot({ path: join(process.env.UI_LAYOUT_SHOTS, `made-notice-${lang}-${width}.png`) });
    await notice.locator("button.act-primary").click();
    await making.getByRole("heading", { name: lang === "en" ? "Connected services" : "连接的外部服务", exact: true }).waitFor();
    assert.equal(await making.locator("#member").isHidden(), true, `${where}: the panel stays over Settings`);
    await making.close(); cases++;
  }

  // Jumping to the newest message and back where you were (INV-2411): above the dock or composer, aligned with the column, never over either.
  for (const [lang, width] of [["zh", 1440], ["en", 480]]) {
    const where = `jump ${lang} ${width}`, jumpPage = await admin.newPage();
    await jumpPage.setViewportSize({ width, height: 820 });
    await jumpPage.route("**/api/transcript?*", route => route.fulfill({ json: Array.from({ length: 24 }, (_, i) => ({
      kind: "text", role: i % 2 ? "assistant" : "user",
      text: `Round ${i + 1}: verify experiment table ${(i % 3) + 1} and record the evaluation split boundaries in full detail.`,
      at: new Date(1_700_000_000_000 + i * 30_000).toISOString(),
    })) }));
    await jumpPage.goto(`${meta.base}/?ui=next&lang=${lang}&agent=${meta.agent}`);
    await jumpPage.waitForSelector(".msg");
    assert.equal(await jumpPage.locator("#chat-jump").isHidden(), true, `${where}: hidden at the end initially`);
    await jumpPage.evaluate(() => { document.getElementById("view").scrollTop = 260; });
    await jumpPage.locator("#chat-jump").waitFor({ state: "visible" });
    assert.equal(await jumpPage.locator("#chat-jump").textContent(), lang === "zh" ? "↓ 最新消息" : "↓ Latest");
    const pill = await jumpPage.locator("#chat-jump").boundingBox();
    const below = await jumpPage.locator((await jumpPage.locator("#dock").isVisible()) ? "#dock" : "#composer-form").boundingBox();
    assert.ok(pill.x >= 0 && pill.x + pill.width <= width, `${where}: the jump pill leaves the window`);
    assert.ok(pill.y + pill.height <= below.y + 2, `${where}: the jump pill overlaps what sits below the conversation`);
    await jumpPage.locator("#chat-jump").click();
    assert.equal(await jumpPage.locator("#chat-jump").textContent(), lang === "zh" ? "↑ 回到刚才位置" : "↑ Back where you were");
    await jumpPage.locator("#chat-jump").click();
    assert.ok(Math.abs(await jumpPage.evaluate(() => document.getElementById("view").scrollTop) - 260) <= 4, `${where}: returns where the person was reading`);
    await jumpPage.close(); cases++;
  }

  // What waits on the person (INV-2422): the entry above the box you type in took two thirds of the conversation with a card
  // that repeated the agent's message. Folded, every kind of card is its title, what it must show and one row of buttons,
  // about a quarter of the window; opened, it scrolls inside half of it with its buttons in view; the thread keeps half.
  waiting = await startFixture(["--needs"]);
  const agentId = waiting.meta.agent, pending = [
    { id: "ap1", agentId, description: 'Nova: CreateAgent — {"name":"OpsOne"}', action: "create a new agent", phrase: { en: "Create the agent OpsOne", zh: "新建智能体 OpsOne" }, why: "The team needs an ops agent for the weekly checklist." },
    { id: "ap2", agentId, description: "Nova: local_run — npm run build (in /Users/c/site)", why: "Building and publishing the site.", local: { kind: "run", folder: "/Users/c/site", cwd: "/Users/c/site", reads: ["/Users/c/site"], writes: ["/Users/c/site"], hosts: ["registry.npmjs.org", "example.com"], prefix: ["npm", "run"],
      command: "npm run build && rsync -av --delete dist/ deploy@example.com:/var/www/site/ && curl -fsS https://example.com/healthz && echo published >> deploy.log" } },
  ];
  for (const lang of ["en", "zh"]) for (const [width, height] of [[1440, 900], [800, 900], [800, 600]]) {
    const context = await browser.newContext({ viewport: { width, height }, extraHTTPHeaders: { authorization: "Bearer layout-fixture", "x-agentbox-user": "web:layout-viewer" } });
    const page = await context.newPage(), errors = [], folded = Math.min(200, Math.max(height / 4, 160)), seen = new Set();
    page.on("pageerror", error => errors.push(error.message));
    await page.route("**/api/policy", route => route.fulfill({ json: { pending } }));
    await page.goto(`${waiting.meta.base}/?ui=next&lang=${lang}&agent=${agentId}`);
    await page.locator("#dock .needdock").waitFor(); await page.waitForTimeout(300);
    const geometry = () => page.evaluate(() => {
      const entry = document.querySelector("#dock .needdock"), card = entry.querySelector(":scope > [class^=card]"), head = card.querySelector(".card-head"), style = getComputedStyle(head);
      const acts = [...card.querySelectorAll(":scope > .acts > *")].map(node => node.getBoundingClientRect()).filter(r => r.width > 0), box = entry.getBoundingClientRect(), wrap = card.getBoundingClientRect();
      return { entry: box.height, view: document.getElementById("view").getBoundingClientRect().height, head: head.getBoundingClientRect().height, line: parseFloat(style.lineHeight) || parseFloat(style.fontSize) * 1.5,
        rows: new Set(acts.map(r => Math.round(r.top))).size, actsTop: Math.min(...acts.map(r => r.top)), actsBottom: Math.max(...acts.map(r => r.bottom)), cardTop: wrap.top, cardBottom: Math.min(wrap.bottom, box.bottom),
        overlap: acts.some((a, i) => acts.slice(i + 1).some(b => a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1)), scrolls: card.scrollHeight > card.clientHeight + 1 };
    });
    for (let turn = 0; turn < 8; turn++) {
      const id = await page.locator("#dock .needdock").getAttribute("data-dock"), where = `waiting ${lang} ${width}×${height} ${id}`;
      if (seen.has(id)) break;
      seen.add(id);
      const shot = async state => { if (process.env.UI_LAYOUT_SHOTS) await page.screenshot({ path: join(process.env.UI_LAYOUT_SHOTS, `waiting-${lang}-${width}x${height}-${turn}-${state}.png`) }); };
      const whole = (g, state) => {
        assert.ok(g.view >= height / 2 - 1, `${where} ${state}: the conversation keeps ${Math.round(g.view)}px, under half the window`);
        assert.ok(!g.overlap, `${where} ${state}: two buttons overlap`);
        assert.ok(g.actsTop >= g.cardTop - 1 && g.actsBottom <= g.cardBottom + 1, `${where} ${state}: the buttons are not all in view`);
      };
      let g = await geometry();
      await shot("folded");
      whole(g, "folded");
      assert.ok(g.entry <= folded + 1, `${where}: folded, the entry is ${Math.round(g.entry)}px, over ${folded}`);
      assert.ok(g.head <= 2 * g.line + 1, `${where}: the title runs past two lines`);
      if (width === 1440) assert.equal(g.rows, 1, `${where}: the buttons are not one row`);
      if (await page.locator("#dock .more-toggle").count() === 0) continue;
      await page.locator("#dock .more-toggle").click();
      g = await geometry();
      await shot("open");
      whole(g, "open");
      assert.ok(g.entry <= height / 2 + 1, `${where}: opened, the entry is ${Math.round(g.entry)}px, over half the window`);
      await page.keyboard.press("Escape");
      assert.equal(await page.locator("#dock .needdock[data-open]").count(), 0, `${where}: Esc does not fold it again`);
      if (await page.locator("#dock .pager").count() === 0) break;
      await page.locator("#dock .pager .act").nth(1).click();
    }
    assert.equal(seen.size, 4, `waiting ${lang} ${width}×${height}: a result and three requests in the dock, one at a time`);
    // Pending tool approvals render inline in the conversation thread (INV-2545), with a split primary button for broader scopes.
    assert.equal(await page.locator(".thread .card-inline-approval").count(), 2, `waiting ${lang} ${width}×${height}: both pending approvals render inline in the thread`);
    const ap2 = page.locator('.thread .card-inline-approval[data-held="ap2"]');
    await ap2.locator(".split-caret").click();
    await ap2.locator(".split-menu").waitFor({ state: "visible" });
    assert.ok(await ap2.locator(".split-menu button").count() >= 3, `waiting ${lang} ${width}×${height}: ap2 split menu lists session, exact always, and prefix always`);
    await page.keyboard.press("Escape");
    assert.equal(await ap2.locator(".split-menu").isHidden(), true, `waiting ${lang} ${width}×${height}: Esc closes the split menu`);
    assert.deepEqual(errors, [], `waiting ${lang} ${width}×${height}: the page reported errors`);
    await context.close(); cases++;
  }

  // One card for what an agent needs (INV-2496): its fields stay visible folded, so the entry may stand taller than other cards —
  // never over half the window — and the conversation keeps the other half; two or three items fit, more scroll inside it.
  const agentAsk = waiting.meta.agent, askRow = (id, kind, extra = {}) => ({ agentId: agentAsk, agentName: "Nova", id, kind, description: `what ${id} is for, in one line`, group: "ask-layout", ...extra });
  const askSets = {
    two: [askRow("AIMDR_BASE_URL", "value", { example: "https://aimdr.example.com/api" }), askRow("AIMDR_COPILOT_API_KEY", "secret", { use: "sandbox", usable: { host: false, sandbox: true }, steps: ["Open the console", "Create a key"], link: "https://console.example.test/keys" })],
    three: [askRow("AIMDR_BASE_URL", "value"), askRow("AIMDR_COPILOT_API_KEY", "secret", { use: "sandbox", usable: { host: false, sandbox: true } }), askRow("AIMDR_ACCOUNT", "value")],
    six: ["A_URL", "B_KEY", "C_KEY", "D_NAME", "E_KEY", "F_KEY"].map((id, n) => askRow(id, n % 3 === 0 ? "value" : "secret", { use: "sandbox", usable: { host: true, sandbox: true } })),
  };
  for (const lang of ["en", "zh"]) for (const [width, height] of [[1440, 900], [800, 600]]) for (const [name, requests] of Object.entries(askSets)) {
    const where = `ask ${name} ${lang} ${width}×${height}`;
    const context = await browser.newContext({ viewport: { width, height }, extraHTTPHeaders: { authorization: "Bearer layout-fixture", "x-agentbox-user": "web:layout-viewer" } });
    const page = await context.newPage(), errors = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.route("**/api/policy", route => route.fulfill({ json: { pending: [] } }));
    await page.route("**/api/secrets/requests", route => route.fulfill({ json: { requests } }));
    await page.goto(`${waiting.meta.base}/?ui=next&lang=${lang}&agent=${agentAsk}`);
    await page.locator("#dock .needdock").waitFor(); await page.waitForTimeout(300);
    for (let turn = 0; turn < 8 && !String(await page.locator("#dock .needdock").getAttribute("data-dock")).startsWith("ask-"); turn++) await page.locator("#dock .pager .act").nth(1).click();
    assert.match(String(await page.locator("#dock .needdock").getAttribute("data-dock")), /^ask-/, `${where}: the card is in the entry`);
    if (process.env.UI_LAYOUT_SHOTS) await page.screenshot({ path: join(process.env.UI_LAYOUT_SHOTS, `ask-${name}-${lang}-${width}x${height}.png`) });
    const g = await page.evaluate(() => {
      const entry = document.querySelector("#dock .needdock"), card = entry.querySelector(".card-ask"), items = card.querySelector(".ask-items"), box = entry.getBoundingClientRect(), list = items.getBoundingClientRect();
      const inputs = [...card.querySelectorAll(".ask-items input")].map(node => node.getBoundingClientRect());
      const acts = [...card.querySelectorAll(":scope > .acts > *")].map(node => node.getBoundingClientRect());
      return { entry: box.height, view: document.getElementById("view").getBoundingClientRect().height, scrolls: items.scrollHeight > items.clientHeight + 1, wide: document.documentElement.scrollWidth > window.innerWidth + 1,
        shown: inputs.filter(r => r.height > 0 && r.top >= list.top - 1 && r.bottom <= list.bottom + 1).length, inputs: inputs.length,
        actsIn: acts.every(r => r.top >= box.top - 1 && r.bottom <= box.bottom + 1 && r.height > 0) };
    });
    assert.ok(g.view >= height / 2 - 1, `${where}: the conversation keeps ${Math.round(g.view)}px, under half the window`);
    assert.ok(g.entry <= height / 2 + 1, `${where}: the entry is ${Math.round(g.entry)}px, over half the window`);
    assert.ok(g.actsIn, `${where}: Save and Not now are not in view`);
    assert.ok(!g.wide, `${where}: wider than the window`);
    if (name !== "six" && height >= 900) assert.equal(g.shown, g.inputs, `${where}: ${g.inputs - g.shown} field(s) hidden while folded`);
    else assert.ok(g.scrolls && g.shown >= 1, `${where}: the first field is in view and the rest scroll inside the card (${g.shown} shown)`);
    assert.deepEqual(errors, [], `${where}: the page reported errors`);
    await context.close(); cases++;
  }

  const deepLink = await admin.newPage();
  await deepLink.goto(teamUrl.replace("pane=team", "pane=constructor"));
  await deepLink.getByRole("heading", { name: "Other settings", exact: true }).waitFor();
  await deepLink.goto(teamUrl);
  await deepLink.getByRole("heading", { name: "People", exact: true }).waitFor();
  await deepLink.getByRole("button", { name: "Make an invitation" }).click();
  const invite = deepLink.locator("#view .card-code");
  await invite.waitFor();
  const guest = await browser.newContext();
  const redeemed = await guest.request.post(`${meta.base}/api/login`, {
    data: { code: await invite.textContent(), name: "Invited colleague" },
  });
  assert.ok(redeemed.ok(), "the other browser can redeem the invite");
  await invite.waitFor({ state: "hidden", timeout: 8000 });
  await deepLink.locator(".person-row strong", { hasText: "Invited colleague" }).waitFor();
  assert.equal(deepLink.url(), teamUrl, "the invite updates without navigating away");
  await guest.close();
  await admin.close();
  console.log("settings: deep links, browser history and invite redemption passed");
  console.log(`next layout: ${cases} real browser cases passed`);
} finally {
  await browser?.close();
  await waiting?.stop();
  await fixture.stop();
}
