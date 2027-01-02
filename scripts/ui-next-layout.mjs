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

const fixture = await startFixture(["--reading"]), meta = fixture.meta;
let browser, waiting, drawing, cases = 0;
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
    const membership = page.locator("#box-members button");
    await membership.waitFor();
    assert.ok((await membership.innerText()).includes(lang === "en" ? "Team sandbox" : "团队沙盒"));
    await membership.click();
    await page.locator("#view details.box-members").first().waitFor();
    await fits("the sandbox list");
    await page.goto(`${meta.base}/?ui=next&lang=${lang}`);
    await page.waitForSelector(".agent");
    await page.locator(".agent").first().click();
    // Waiting work collapses to a single-line pill above the composer; clicking it opens the centered focus dialog (INV-2546).
    await page.waitForSelector("#need-pill .need-pill"); await fits("the conversation");
    await checkLiveStream(page, where);
    const menus = page.locator("#thread-menu:visible, #plus-menu:visible, #acct-menu:visible");
    for (const [trigger, menu] of [["#thread-more", "thread-menu"], ["#composer-plus", "plus-menu"], ...(width > 720 ? [["#acct-btn", "acct-menu"]] : [])]) {
      await page.locator(trigger).click();
      assert.deepEqual(await menus.evaluateAll(nodes => nodes.map(node => node.id)), [menu], where + ": menus must not stack");
    }
    await page.keyboard.press("Escape");
    assert.equal(await menus.count(), 0);
    assert.equal(await page.locator("#dock").isHidden(), true, `${where}: permanent bottom dock stays hidden`);
    const view = await box("#view"), composer = await box("#composer-text");
    const pending = await box("#need-pill .need-pill");
    assert.ok(view.y + view.height <= pending.y && pending.y + pending.height <= composer.y, where + ": pending work crowds the transcript");
    inside(composer, { x: 0, width }, "the composer");
    assert.ok(composer.y + composer.height <= 900 + 1, `${where}: the composer is below the fold`);
    const warning = await page.evaluate(() => {
      const { directory, configured } = modelReadiness, { listShowsModel } = settings;
      settings.listShowsModel = false;
      modelReadiness.directory = { configured: false, choices: [{ id: "opt", model: "Available" }] };
      modelReadiness.configured = false;
      renderModelNotice();
      const rect = selector => document.querySelector(selector).getBoundingClientRect();
      const notice = rect(".model-notice"), configure = rect(".model-notice .act"), reason = rect(".model-notice .why");
      const result = {
        aligned: notice.width > 0 && Math.abs(notice.x - rect("#composer-form").x) <= 1 && Math.abs(notice.x - rect(".thread").x) <= 1,
        spaced: configure.x >= reason.right + 8 || configure.y >= reason.bottom + 3,
        unique: document.querySelector("#chat-model option").textContent !== document.querySelector(".model-notice .why").textContent,
      };
      Object.assign(modelReadiness, { directory, configured });
      settings.listShowsModel = listShowsModel;
      renderModelNotice();
      return result;
    });
    assert.deepEqual(warning, { aligned: true, spaced: true, unique: true }, where + ": model setup hint");
    // A long model name must not move the toolbar outside the writing surface or cover the draft.
    await page.evaluate(() => {
      window.layoutDirectory = modelReadiness.directory;
      modelReadiness.directory = { model: "Long model name ".repeat(12), choices: [{ id: "short", model: "Short" }] };
      drawChatModel();
    });
    const form = await box("#composer-form"), model = await box("#chat-model"), send = await box("#composer-send"), plus = await box("#composer-plus");
    const shortcuts = await box("#side-chips"), first = await box(".side-chip:first-child");
    assert.ok(Math.abs(first.x - form.x) <= 1 && shortcuts.y + shortcuts.height <= form.y, where + ": shortcuts must line up above the composer");
    for (const control of [plus, model, send]) {
      inside(control, form, "composer control");
      assert.ok(control.y >= composer.y + composer.height - 1 && control.y + control.height <= form.y + form.height + 1, where + ": toolbar overlaps draft or leaves form");
    }
    assert.ok(plus.x + plus.width <= model.x && model.x + model.width <= send.x, where + ": composer controls overlap");
    assert.ok(await page.locator("#chat-model").evaluate(el => el.scrollHeight <= el.clientHeight + 1), where + ": model label wraps outside control");
    const picker = page.locator("#chat-model"), summary = picker.locator("selectedcontent");
    if (await page.evaluate(() => typeof HTMLSelectedContentElement !== "undefined" && CSS.supports("appearance", "base-select"))) {
      const initial = await summary.innerText();
      assert.ok(initial.startsWith("Long model name") && initial.endsWith(lang === "zh" ? "（默认）" : "(default)"), where + ": show the effective default model");
      await picker.click();
      const option = picker.locator("option").first();
      const action = await option.locator(".model-action:visible").innerText({ timeout: 3000 });
      assert.ok(await option.locator(".model-summary").isHidden(), where + ": do not repeat the closed label in the menu");
      assert.ok(action.startsWith(lang === "zh" ? "使用智能体默认模型" : "Use agent default model") && action.includes("Long model name"), where + ": explain how to restore the agent default");
      await page.keyboard.press("Escape");
      await picker.selectOption("short");
      assert.equal(await summary.innerText(), "Short", where + ": a manual choice is not marked as default");
      await picker.selectOption("");
      assert.equal(await summary.innerText(), initial, where + ": restoring the default updates the label");
    }
    await page.evaluate(() => { modelReadiness.directory = window.layoutDirectory; delete window.layoutDirectory; drawChatModel(); });
    const reply = page.locator(".thread .msg:has(> .msg-tools)").first();
    await reply.waitFor();
    const reading = await reply.evaluate(node => {
      const paragraph = node.querySelector("p"), heading = node.querySelector("h3"), code = node.querySelector("p code");
      const bounds = el => el.getBoundingClientRect();
      return {
        autospace: !CSS.supports("text-autospace", "normal") || getComputedStyle(paragraph).textAutospace === "normal",
        measure: paragraph.clientWidth / parseFloat(getComputedStyle(paragraph).fontSize),
        above: bounds(heading).top - bounds(heading.previousElementSibling).bottom,
        below: bounds(heading.nextElementSibling).top - bounds(heading).bottom,
        clipped: node.scrollWidth > node.clientWidth + 1 || code.scrollWidth > code.clientWidth + 1,
      };
    });
    assert.ok(reading.autospace, where + ": no spacing at Chinese/Latin boundaries");
    assert.ok(reading.measure <= 44.25, where + ": reply text stretches beyond a readable CJK line");
    assert.ok(reading.above > reading.below, where + ": heading groups with the preceding paragraph");
    assert.ok(!reading.clipped, where + ": mixed text or filename overflows");
    await page.mouse.move(0, 0);
    const resting = await reply.boundingBox();
    await reply.hover();
    assert.equal((await reply.boundingBox()).height, resting.height, where + ": showing copy and quote moved the conversation");
    assert.ok(await reply.locator(".msg-tools").isVisible(), where + ": reply tools unreachable");
    const grouping = await page.evaluate(() => {
      const sample = el("div", "thread");
      const say = (role, at) => ({ kind: "text", role, text: "Sample", at });
      const calls = isError => ({ kind: "tools", tools: [{ name: "read_file", result: isError ? "Unavailable" : "OK", isError }] });
      drawEntries(sample, [
        say("user", "2026-01-01T22:59:00"), calls(false), say("assistant", "2026-01-01T23:29:00"),
        calls(true), say("assistant", "2026-01-01T23:59:01"), say("assistant", "2026-01-02T00:00:00"),
      ]);
      document.querySelector("#view").appendChild(sample);
      const visible = [...sample.querySelectorAll(".msg-time")].map(node => !!node.getClientRects().length);
      sample.querySelector(".fold-bad").click();
      const result = { visible, opened: [...sample.querySelectorAll(".fold")].map(node => node.open),
        focused: document.activeElement.matches("li.bad:has(details[open])") };
      sample.remove();
      return result;
    });
    assert.deepEqual(grouping, { visible: [true, false, true, true], opened: [false, true], focused: true }, where);
    await page.locator("#need-pill .need-pill").click();
    await page.waitForSelector("#need-focus [data-result]");
    const focusBox = await box("#need-focus");
    inside(focusBox, { x: 0, width }, "the focus dialog");
    // Its visible buttons: side by side or wrapped, never on top of each other or clipped.
    const buttons = await page.locator("#need-focus [data-result] .acts button").evaluateAll(nodes => nodes.filter(node => node.offsetParent !== null).map(node => { const r = node.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height, cut: node.scrollWidth > node.clientWidth + 1 }; }));
    assert.ok(buttons.length >= 2, `${where}: the result card offers confirm and request changes (with split snooze)`);
    for (const [index, a] of buttons.entries()) {
      assert.equal(a.cut, false, `${where}: a card button's words are cut off`);
      for (const b of buttons.slice(index + 1)) assert.ok(a.x + a.w <= b.x + 1 || b.x + b.w <= a.x + 1 || a.y + a.h <= b.y + 1 || b.y + b.h <= a.y + 1, `${where}: two card buttons overlap`);
    }
    // Wide, the agent list stays beside the conversation; narrow, the conversation has the screen and a way back.
    if (width >= 1000) { const side = await box("#agents"); assert.ok(side.x + side.width <= view.x + 1, `${where}: the agent list covers the conversation`); }
    else assert.equal(await page.locator("#back").isVisible(), true, `${where}: no way back to the agent list`);
    // Opening the work panel from the focus dialog dismisses the focus overlay and keeps the panel on screen.
    await page.locator("#need-focus [data-result] .elsewhere").click();
    await page.waitForSelector("#panel-inner h3"); await page.waitForTimeout(350);
    assert.equal(await page.locator("#need-focus").isHidden(), true, `${where}: opening work panel closes focus dialog`);
    inside(await box("#panel"), { x: 0, width }, "the work panel"); await fits("the work panel");
    // Wide, the panel stands beside the conversation and nothing dims it (INV-3256); narrow, it is over the page.
    const beside = await box("#panel"), main = await box("main");
    if (width >= 1100) { assert.ok(main.x + main.width <= beside.x + 1, `${where}: the work panel covers the conversation`); assert.equal(await page.locator("#scrim").isVisible(), false, `${where}: the conversation is dimmed beside the panel`); }
    else assert.equal(await page.locator("#scrim").isVisible(), true, `${where}: the panel over the page has nothing behind it to close it`);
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
          await page.locator("#screen-body").waitFor(); // the same four tabs for every agent (INV-3301)
          const closeBox = await page.locator("#screen-close").boundingBox();
          assert.ok(closeBox && closeBox.x + closeBox.width <= deskWidth + 1, "four tabs leave the close button on screen at " + deskWidth);
          await page.locator('[data-screen="desktop"]').click();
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
    // The right side beside the conversation, or over it where the window does not hold both (INV-3535): nothing leaves the
    // window, the line over the conversation is one line, and the tabs' line keeps its close button.
    if (width === 1440) {
      await page.locator("#screen-toggle").click(); await page.locator('[data-screen="routines"]').click();
      for (const wide of [1440, 1100, 800]) {
        await page.setViewportSize({ width: wide, height: 900 }); await page.waitForTimeout(100); await fits(`the right side at ${wide}`);
        const right = await box("#screen"), talk = await box("main"), bar = await box("main > header.bar"), close = await box("#screen-close");
        assert.ok(bar.height <= 60, `${where}: the line over the conversation wraps at ${wide}`);
        assert.ok(close.x + close.width <= wide + 1, `${where}: the close button leaves the window at ${wide}`);
        if (wide >= 1100) assert.ok(talk.width >= 420 && right.width >= 360 && talk.x + talk.width <= right.x + 1, `${where}: a side is squeezed or covered at ${wide}`);
        else assert.ok(right.x <= talk.x + 1 && right.width >= talk.width - 1, `${where}: the right side does not cover the conversation at ${wide}`);
      }
      await page.locator("#screen-back").click(); await page.locator("#screen").waitFor({ state: "hidden" });
      inside(await box("#composer-text"), { x: 0, width: 800 }, "the composer at 800");
      await page.setViewportSize({ width, height: 900 });
    }
    if (width < 1000) await page.locator("#back").click();
    for (const nav of ["work", "boxes", "settings"]) {
      await page.locator(`[data-nav="${nav}"]`).click(); await page.waitForTimeout(350); await fits(`the ${nav} view`);
      if (nav === "work" && width < 1000) {
        for (const narrow of [390, 320]) {
          await page.setViewportSize({ width: narrow, height: 740 });
          await fits("work toolbar at " + narrow);
          const controls = await page.locator("#work-tools .seg:visible").evaluateAll(nodes => nodes.map(node => {
            const range = document.createRange();
            range.selectNodeContents(node);
            return range.getClientRects().length;
          }));
          assert.ok(controls.length >= 2 && controls.every(lines => lines === 1), where + ": work controls broke across lines at " + narrow);
        }
        await page.setViewportSize({ width, height: 900 });
      }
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
    // A running personal box updates in place. The page submits exactly the
    // reviewed pair of images, never a stop or a delete (INV-3120).
    const upgrade = { id: "kube-watch", owner: "operator", from: "registry.example/sandbox:1.2.3", target: "registry.example/sandbox:1.2.4" };
    const sent = [];
    const panel = async r => r.fulfill({ json: { mine: { canCreate: true, held: 2, quota: 4, boxes: [
      { id: upgrade.id, owner: upgrade.owner, name: "Watch", status: "ready", image: upgrade.from, updateImage: upgrade.target, agents: [], createdAt: "2026-01-02" },
      { id: "same", owner: "two", name: "Current", status: "ready", image: upgrade.target, agents: [], createdAt: "2026-01-02" },
    ] } } });
    const update = async r => { sent.push(r.request().postDataJSON()); await r.fulfill({ json: { outcome: "updated" } }); };
    await page.route("**/api/personal-boxes/panel", panel);
    await page.route("**/api/personal-boxes/upgrade", update);
    await page.locator('[data-nav="boxes"]').click();
    await page.evaluate(() => refresh());
    await checkMembershipRedraw("Boxes");
    const label = lang === "en" ? "Update sandbox" : "更新沙盒";
    const upgradeButton = page.locator("#view").getByRole("button", { name: label, exact: true });
    await upgradeButton.click({ timeout: 6000 });
    const review = page.getByRole("dialog");
    for (const ref of [upgrade.from, upgrade.target]) assert.ok((await review.innerText()).includes(ref));
    assert.ok(await review.evaluate(n => n.scrollWidth <= n.clientWidth + 1));
    await page.keyboard.press("Escape");
    assert.equal(sent.length, 0);
    await upgradeButton.click();
    const submitted = page.waitForResponse(r => r.url().endsWith("/api/personal-boxes/upgrade"));
    await review.getByRole("button", { name: label, exact: true }).click();
    await submitted;
    assert.deepEqual(sent, [upgrade]);
    await page.unroute("**/api/personal-boxes/panel", panel);
    await page.unroute("**/api/personal-boxes/upgrade", update);
    await page.getByRole("button", { name: lang === "en" ? "Open sandbox settings" : "打开沙盒设置", exact: true }).click();
    const backToBoxes = page.locator('[data-devices-layer="sandboxes"]');
    await backToBoxes.waitFor();
    assert.equal(await page.locator("#view details.box-members").count(), 0);
    await backToBoxes.click();
    await checkMembershipRedraw("Boxes from settings");
    const name = "personal-00000000-1111-4222-8333-444444444444";
    const longName = "Atlas".repeat(14);
    const personal = { id: name, name, machineLabel: name, kind: "personal", state: "ready", agentNames: [longName], memberNames: ["Alex"], isMine: true };
    const team = { id: "team", name: "Shared", memberNames: ["Alex", longName], machineLabel: "kubernetes", kind: "team", state: "ready" };
    await page.route("**/api/org-topology", route => route.fulfill({ json: {
      viewMode: "admin", summary: { memberCount: 2, sandboxCount: 2, teamSandboxes: 1, machineCount: 2 },
      members: ["Alex", longName].map(id => ({ id, name: id, active: true, personalSandboxes: id === "Alex" ? [personal] : [], teamSandboxes: [team] })),
      sandboxes: [personal, team],
      machines: [
        { id: "host:" + name, label: name, backend: "attached", status: "online", sandboxCount: 1, affectedSandboxes: [personal], affectedMembers: ["Alex"] },
        { id: "pool:kubernetes", label: "kubernetes", backend: "kubernetes", status: "online", sandboxCount: 1, affectedSandboxes: [team], affectedMembers: ["Alex", longName] },
      ],
    } }));
    await page.evaluate(() => {
      settings.setup = { ...settings.setup, edition: "organisation" };
      openSettingsPane("topology");
    });
    await page.waitForURL("**/admin*#topology");
    const topology = page.frameLocator("iframe");
    for (const size of width === 480 ? [480, 320] : [width]) {
      await page.setViewportSize({ width: size, height: 900 });
      for (const pivot of ["members", "sandboxes", "machines"]) {
        await topology.locator(`[data-topo-pivot="${pivot}"]`).click();
        const card = topology.locator(".topo-card").first();
        await card.waitFor();
        if (pivot === "members") assert.deepEqual(await card.locator(".topo-chips .chip").allTextContents(), [name, "Shared · kubernetes"]);
        if (pivot === "sandboxes") {
          assert.equal(await card.locator(".topo-card-title").innerText(), name);
          assert.ok(!(await card.locator(".why").allTextContents()).some(text => text.includes(name)));
          assert.match(await card.locator(".why").last().innerText(), /Alex/);
          const teamNotes = topology.locator('[data-topo-sandbox="team"] .why');
          assert.match(await teamNotes.first().innerText(), /^kubernetes · /);
          assert.ok((await teamNotes.last().innerText()).includes(longName));
        }
        if (pivot === "machines") {
          await card.locator("button").click();
          assert.match(await card.locator(".topo-impact").innerText(), /Alex/);
          await card.locator("button").click();
          assert.match(await card.locator(".why").innerText(), lang === "zh" ? /外接机器/ : /Attached machine/);
        }
        await fits("topology " + pivot);
        assert.ok(await topology.locator(".topo-grid, .topo-card, .topo-card *").evaluateAll(nodes =>
          nodes.every(node => node.scrollWidth <= node.clientWidth + 1)), where + ": overflowing topology " + pivot);
      }
    }
    await page.setViewportSize({ width, height: 900 });
    await page.goto(meta.base + "/?lang=" + lang + "&view=settings&pane=mine");
    await page.locator(".settings-stage").waitFor();
    // Measure before an asynchronous settings refresh replaces this temporary layout fixture.
    const heights = await page.evaluate(() => {
      mine.policy = { standing: [1, 12].map(n => ({ agentId: "example", description: "Long approval description ".repeat(n) })) };
      document.querySelector(".settings-stage").replaceChildren(standingBlock());
      return Array.from(document.querySelectorAll(".standing-grant button"), node => node.clientHeight);
    });
    assert.equal(heights.length, 2);
    assert.equal(heights[0], heights[1], where + ": revoke buttons stretch with their rows");
    await page.goto(`${meta.base}/?ui=next&lang=${lang}`);
    await page.waitForSelector(".agent");
    const preferences = page.locator('[data-nav="settings"]');
    assert.equal(await preferences.evaluate(node => !node.nextElementSibling), true, where + ": Settings anchors the sidebar");
    assert.equal(await page.locator(".side :is(#theme,#lang,#manuallink)").count(), 0);
    await preferences.click();
    if (width <= 860) await page.selectOption(".settings-compact", "appearance");
    else await page.locator('[data-settings-pane="appearance"]').click();
    // A settings redraw can replace a control between locating its handle and measuring it.
    // Read all three rectangles from the same frame, so a detached handle cannot hide the new control.
    const controls = await page.evaluate(() => ["#lang", "#theme", "#manuallink"].map(selector => {
      const rect = document.querySelector(selector)?.getBoundingClientRect();
      return { selector, x: rect?.x, y: rect?.y, width: rect?.width, height: rect?.height };
    }));
    for (const control of controls) {
      assert.ok(control.width > 0 && control.height > 0, where + ": " + control.selector + " is not drawn");
      inside(control, { x: 0, width }, control.selector);
    }
    const appearance = controls.find(control => control.selector === "#theme");
    assert.ok(appearance.y >= 0 && appearance.y + appearance.height < 900, where + ": selection leaves Appearance offscreen");
    assert.equal(await page.locator("#lang").inputValue(), lang);
    await page.selectOption("#theme", "dark");
    await Promise.all([page.waitForEvent("load"), page.selectOption("#lang", lang === "en" ? "zh" : "en")]);
    await page.waitForSelector("#theme");
    assert.equal(await page.locator("#theme").inputValue(), "dark");
    // Found and read in one go: a redraw in between leaves a node that is no longer in the page, which has no style (INV-3922).
    assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector(".settings-nav")).colorScheme), "dark");
    assert.equal(await page.locator("#lang").inputValue(), lang === "en" ? "zh" : "en");
    assert.equal(await page.locator("#classic").count(), 0);
    // An old link still opens the named work in place.
    await page.goto(`${meta.base}/?ui=classic&once=1&lang=${lang}&task=${meta.task}`);
    await page.waitForSelector("#panel-inner h3"); inside(await box("#panel"), { x: 0, width }, "the linked work");
    assert.deepEqual(errors, [], `${where}: the page reported errors`);
    await page.unrouteAll({ behavior: "wait" }); // The linked page may still be fetching boxes through the fixture.
    await context.close(); cases++;
  }
  // An organisation's Channels at the desktop app's default and smallest windows (INV-2322): every row's controls sit
  // inside its card, on screen, with nothing to scroll sideways. The sign-in app's keys are on Sign-in and directory.
  for (const lang of ["en", "zh"]) for (const [width, height] of [[1360, 840], [1120, 720]]) {
    const where = `channels ${lang} ${width}`;
    const context = await browser.newContext({ viewport: { width, height }, extraHTTPHeaders: { authorization: "Bearer layout-fixture", "x-agentbox-user": "web:layout-viewer" } });
    const page = await context.newPage();
    await page.goto(`${meta.base}/?ui=next&lang=${lang}&view=settings&pane=doors`);
    await page.locator('[data-doors-tab="chat"]').click(); // waited for: asked for before the page is drawn, it is not there yet
    await page.locator('#view a[href="/admin#channels"]').waitFor();
    await page.goto(meta.base + "/admin?lang=" + lang + "#channels");
    const channels = page.frameLocator("iframe");
    const set = channels.getByRole("button", { name: lang === "en" ? "Set credentials" : "填写凭据", exact: true });
    await channels.locator(".setting .fact:has(.acts select)").first().waitFor();
    assert.equal(await set.count(), 0, `${where}: a second place for the sign-in app's keys`);
    const rows = await channels.locator(".setting .fact:has(.acts select)").evaluateAll(nodes => nodes.map(row => {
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
    assert.equal(await channels.locator("#view").evaluate(node => node.scrollWidth <= node.clientWidth + 1), true, `${where}: Settings → Channels scrolls sideways`);
    await context.close(); cases++;
  }
  const admin = await browser.newContext({
    extraHTTPHeaders: { authorization: "Bearer layout-fixture", "x-agentbox-user": "web:layout-viewer" },
  });
  // Only an administrator can load deployment diagnostics, even when the box is shared.
  const peer = await browser.newContext({ extraHTTPHeaders: { authorization: "Bearer layout-fixture", "x-agentbox-user": "web:layout-peer" } });
  assert.equal((await peer.request.get(meta.base + "/api/cache-insights")).status(), 403);
  await peer.close();
  for (const lang of ["zh", "en"]) {
    const page = await admin.newPage();
    const row = { key: "1 @ abcdef1", firstSeen: Date.now(), start: Date.now(), end: Date.now(), calls: 1, read: 90,
      input: 100, known: 100, knownCalls: 1, roots: 2, cost: 2, hit: 0.9, coverage: 1, miss: 10, inferred: 0, writes: 0 };
    const parts = ["cause:job", "phase:first", "hour:1", "cohort:example", "prefix:across/history"].map(key => ({ ...row, key, sampleCount: 1, p50: 10, p95: 10 }));
    parts.push({ ...row, key: "batch:tools/WebFetch + WebSearch", sampleCount: 1, p50: 10, p95: 10, toolCalls: 2, resultChars: 730 },
      { ...row, key: "root:1", sampleCount: 1, p50: 10, p95: 10, output: 23 },
      { ...row, key: "openingChange:across/history · <1m · none", sampleCount: 1, p50: 10, p95: 10 });
    const baseline = { input: 50, known: 50, hit: 0.8, read: 40, miss: 10 };
    await page.route("**/api/cache-insights*", route => route.fulfill({ json: { builds: [
      { ...row, parts }, { ...row, ...baseline, key: "0 @ abcdef0", parts: parts.map(p => ({ ...p, ...baseline })) },
    ] } }));
    await page.goto(meta.base + "/?lang=" + lang + "&view=usage");
    await page.locator(".cache-report summary").click();
    await page.selectOption("#cache-group", "cohort");
    const sources = page.locator(".cache-report table").nth(1);
    assert.match(await sources.innerText(), lang === "zh" ? /每次未命中/ : /Misses per call/);
    assert.match(await sources.innerText(), lang === "zh" ? /后台回调/ : /Job callback/);
    assert.deepEqual(await sources.locator("td:nth-child(4)").allTextContents(), ["10", "10"]);
    assert.deepEqual(await sources.locator("td:nth-child(3)").allTextContents(), ["100", "50"]);
    assert.deepEqual(await sources.locator("td:nth-child(10)").allTextContents(), ["10", "10"]);
    assert.deepEqual(await sources.locator("td:nth-child(5)").allTextContents(), ["90.00%", "80.00%"]);
    assert.match(await page.locator(".cache-report").innerText(), lang === "zh" ? /90\.00% 对比 80\.00% · Δ 10\.00 个百分点/ : /90\.00% vs 80\.00% · Δ 10\.00 pp/);
    await page.selectOption("#cache-base", "");
    assert.equal(await page.locator("#cache-base").inputValue(), "");
    assert.equal(await page.locator(".cache-report table").first().locator("tr").count(), 2);
    assert.match(await page.locator(".cache-report table").first().innerText(), /1\.0000/);
    const breakdown = page.locator(".cache-report table").last();
    await page.selectOption("#cache-group", "batch");
    assert.match(await breakdown.innerText(), lang === "zh" ? /返回字符总数/ : /Result characters/);
    assert.match(await breakdown.innerText(), /WebFetch \+ WebSearch/);
    assert.deepEqual((await breakdown.locator("td").allTextContents()).slice(2,7), ["1","10","10","2","730"]);
    await page.selectOption("#cache-group", "root");
    assert.match(await breakdown.innerText(), lang === "zh" ? /任务 #1/ : /Task #1/);
    assert.match(await breakdown.innerText(), /2\.0000/);
    await page.selectOption("#cache-group", "openingChange");
    assert.match(await breakdown.innerText(), /across\/history · <1m · none/);
    await page.selectOption("#cache-group", "prefix");
    assert.match(await page.locator(".cache-report").innerText(), /across\/history/);
    await page.close();
  }
  // A private notification must open the named turn even when another agent is selected.
  for (const lang of ["zh", "en"]) {
    const page = await admin.newPage();
    const item = { id: "example", at: new Date().toISOString(), turnId: "turn-1", conversation: "routine/sample", agentId: "example-agent",
      zh: "示例提醒", en: "Example alert", deliveries: [{ person: "Admin", door: "demo", status: "accepted" }] };
    await page.route("**/api/agents/spend-limits", async route => {
      const response = await route.fetch(), json = await response.json();
      assert.ok(json.notices);
      json.notices = { recent: [item] };
      await route.fulfill({ response, json });
    });
    await page.route("**/api/transcript?*calls*", route => route.fulfill({ json: { calls: [] } }));
    const request = page.waitForRequest("**/api/transcript?*calls=turn-1");
    await page.goto(meta.base + "/?lang=" + lang + "&adminAlert=example");
    const query = new URL((await request).url()).searchParams;
    assert.equal(query.get("agent"), item.agentId);
    assert.equal(query.get("conversation"), item.conversation);
    assert.equal(await page.locator("dialog.admin-alert .alert-text").innerText(), item[lang]);
    await page.goto(meta.base + "/?lang=" + lang + "&view=settings&pane=team");
    const access = page.frameLocator("iframe");
    await access.locator('[data-team-tab="limits"]').first().click();
    // Which alerts reach me is mine to choose: the budgets lead to Settings, where the choice is.
    await page.route("**/api/me/alerts", route => route.fulfill({ json: { chats: [{ key: "example", door: "demo", type: "feishu", level: "all" }] } }));
    await access.getByRole("button", { name: lang === "en" ? "Choose my alerts" : "选择我的提醒", exact: true }).click();
    const own = page.locator("[data-own-alerts] select");
    await own.waitFor();
    assert.deepEqual(await own.locator("option").evaluateAll(all => all.map(one => one.value)), ["all", "limits", "off"]);
    await page.unrouteAll({ behavior: "wait" });
    await page.close();
  }
  const settings = await admin.newPage();
  for (const lang of ["en", "zh"]) for (const width of [1360, 320]) {
    const where = `routine history ${lang} ${width}`, page = await admin.newPage();
    const title = "QA Refresh Inspection " + "LongRoutineName".repeat(5);
    let runner = ""; // the agent the run is of: one on this page, known once the page is up
    const summary = "QA inspection finished. The routine inspected its environment, recorded the result and sent nothing.";
    await page.setViewportSize({ width, height: 900 });
    await page.route("**/api/schedules", route => route.fulfill({ json: { schedules: [{
      slug: "inspection", name: title, kind: "schedule", modeDefaulted: true, schedule: "*/5 * * * *",
    }] } }));
    await page.route("**/api/schedules/runs?*", route => route.fulfill({ json: { runs: [{
      run: "inspection-run", at: new Date().toISOString(), outcome: "done", said: summary,
      agentName: "QAInspector".repeat(12), ms: 8000, tokens: 70049, agentId: runner, conversation: "routine/inspection", own: true,
    }] } }));
    await page.route("**/api/schedules/runs/process?*", route => route.fulfill({ json: { coverage: "none" } }));
    await page.route("**/api/schedules/results?*", route => route.fulfill({ json: { results: [{ text: summary }] } }));
    await page.goto(`${meta.base}/?ui=next&lang=${lang}&view=auto`);
    await page.waitForSelector(".agent", { state: "attached" });
    runner = await page.evaluate(() => Object.keys(next.agents)[0]);
    const card = page.locator("#view > .list > .row");
    await card.locator(".open").click();
    const run = page.locator(".runs .run-row"), check = async () => {
      const row = await run.boundingBox(), said = await run.locator(".run-summary").boundingBox();
      const when = await run.locator(".run-when").boundingBox(), cost = await run.locator(".run-cost").boundingBox();
      // Narrow, the result has its own line below the timestamp; wide (nothing stands beside the list now), it is the middle
      // of three columns and keeps most of the row. Either way it is not squeezed between the timestamp and the cost.
      const below = said.y >= when.y + when.height - 1;
      assert.ok(said.height < 100 && (below ? said.width > row.width * 0.65 : said.width > row.width * 0.4),
        `${where}: the result should have room, below the timestamp or as the wide middle column, not squeeze between the timestamp and cost`);
      assert.ok(cost.x >= row.x && cost.x + cost.width <= row.x + row.width + 1, `${where}: the cost leaves the row`);
      const mode = page.locator(".auto-mode");
      const note = await mode.locator(".body").boundingBox(), switchMode = await mode.locator("button").boundingBox();
      assert.ok(note.width > 180 && (switchMode.y >= note.y + note.height - 1 || switchMode.x >= note.x + note.width - 1), `${where}: the mode action squeezes or covers its description`);
      assert.ok(await card.evaluate(row => row.querySelector(".title").clientWidth > 100 && row.scrollWidth <= row.clientWidth + 1),
        `${where}: the routine name or actions are squeezed out of the card`);
    };
    await check();
    if (process.env.UI_LAYOUT_SHOTS) await page.screenshot({ path: join(process.env.UI_LAYOUT_SHOTS, `routine-history-${lang}-${width}.png`) });
    // The run opens on the right (INV-3533): what stands over it, a long name in the line above it and its delivered text
    // all stay inside the pane at every width.
    await run.locator("[data-run-open]").click();
    await page.locator("#screen-body .run-head .run-body").waitFor();
    assert.ok(await page.evaluate(() => {
      const view = document.querySelector("#screen-body"), head = view.querySelector(".run-head"), bar = view.querySelector(".beside-bar");
      const inside = node => node.getBoundingClientRect().right <= document.documentElement.clientWidth + 1;
      return view.scrollWidth <= view.clientWidth + 1 && head.scrollWidth <= head.clientWidth + 1 && inside(head) && inside(bar) && bar.scrollWidth <= bar.clientWidth + 1;
    }), `${where}: the run's head or the line naming its timed task pushes the page past its edge`);
    if (process.env.UI_LAYOUT_SHOTS) await page.screenshot({ path: join(process.env.UI_LAYOUT_SHOTS, `run-page-${lang}-${width}.png`) });
    await page.close(); cases++;
  }
  for (const width of [480, 1120]) {
    const inbox = await admin.newPage();
    await inbox.setViewportSize({ width, height: 800 });
    await inbox.route("**/api/schedules/runs?*", route => route.fulfill({ json: { runs: [{
      run: "layout-run", at: "2026-12-17T13:59:50Z", outcome: "done", said: "The synthetic routine completed.",
      receipts: [{ kind: "send", id: "receipt", destination: "fixture:isolated", action: "deliver", status: "delivered" }],
      ms: 5000, tokens: 1234,
    }] } }));
    await inbox.goto(`${meta.base}/?ui=next&lang=en&view=inbox`);
    await inbox.waitForSelector(".agent", { state: "attached" });
    await inbox.evaluate(() => {
      document.getElementById("view").appendChild(inboxRow({
        kind: "nudged", ref: "layout-run", title: "Routine", resolution: { kind: "inspect", subject: "layout-routine" },
      }, false));
    });
    await inbox.getByRole("button", { name: "Check runs", exact: true }).click();
    for (const token of ["fixture:isolated", "tokens"]) {
      const text = inbox.locator(".inbox-row .fact > span").filter({ hasText: token });
      await text.waitFor();
      assert.equal(await text.evaluate((element, word) => {
        const text = element.firstChild, at = text.textContent.indexOf(word), range = document.createRange();
        range.setStart(text, at);
        range.setEnd(text, at + word.length);
        const rects = [...range.getClientRects()], bounds = element.closest(".under").getBoundingClientRect();
        return rects.length === 1 && rects[0].left >= bounds.left && rects[0].right <= bounds.right + 1;
      }, token), true, `Inbox ${width}: ${token} splits or leaves the row`);
    }
    await inbox.close(); cases++;
  }
  const people = settings.frameLocator("iframe").getByRole("heading", { name: "People", exact: true });
  const nav = settings.locator(".settings-shell .settings-nav");
  await settings.goto(`${meta.base}/?ui=next&lang=en`);
  await settings.locator('[data-nav="settings"]').click();
  await nav.waitFor();
  await nav.locator('a[href="/admin#home"]').waitFor();
  await settings.goto(meta.base + "/?lang=en&view=settings&pane=team");
  await people.waitFor();
  const teamUrl = settings.url();
  assert.equal(new URL(teamUrl).hash, "#access");
  await settings.reload();
  await people.waitFor();
  await settings.goBack();
  await nav.waitFor();
  assert.equal(new URL(settings.url()).searchParams.has("pane"), false);
  await settings.goForward();
  await people.waitFor();
  await settings.locator('a[href="/"]').click();
  await settings.locator('#composer-text').waitFor();
  await settings.goBack();
  await people.waitFor();
  assert.equal(settings.url(), teamUrl);
  await settings.locator('a[href="/"]').click();
  await settings.locator("#composer-text").waitFor();

  // An agent opened from the sidebar while in Settings: the address is the conversation's, so a reload stays in it (INV-2324).
  await settings.goto(`${meta.base}/?ui=next&lang=en&view=settings&pane=doors`);
  await settings.locator("[data-apps-workspace]").waitFor();
  await settings.locator("#agents .agent").first().click();
  await settings.locator("#composer-text").waitFor();
  const back = new URL(settings.url()).searchParams;
  assert.equal(back.has("view") || back.has("pane"), false, `the conversation's address still says Settings: ${settings.url()}`);
  assert.equal(back.get("agent"), meta.agent, "the address names the agent whose conversation is open");
  await settings.reload();
  await settings.locator("#composer-text").waitFor();
  assert.equal(await settings.evaluate(() => document.body.dataset.view), "chat", "a reload lands in the conversation, not in Settings");
  await settings.goBack();
  await settings.locator("[data-apps-workspace]").waitFor();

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
    const filters = making.locator("#member .chips");
    assert.equal(await filters.locator("button.on").textContent(), lang === "en" ? "Recommended" : "推荐", where);
    assert.equal(await making.locator(".template").count(), 3, `${where}: a fresh shelf starts with three suggestions`);
    assert.equal(await making.locator(".template .chip").count(), 0, `${where}: teams are optional`);
    await filters.getByRole("button", { name: lang === "en" ? "All" : "全部", exact: true }).click();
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
    assert.match(await notice.textContent(), lang === "en" ? /The mcp:crm connector is missing\.These routines do not run yet: Morning sales brief\./ : /缺少 mcp:crm 连接器。这些定时任务暂时不会运行：Morning sales brief。/, `${where}: the notice does not name the connector and the routine`);
    for (const part of [notice, ...await notice.locator("button").all()]) {
      const b = await part.boundingBox();
      assert.ok(b.x >= panel.x && b.x + b.width <= panel.x + panel.w + 1 && b.y + b.height <= height + 1, `${where}: the notice leaves the panel`);
      assert.equal(await part.evaluate(node => node.scrollWidth <= node.clientWidth + 1), true, `${where}: the notice's words are cut off`);
    }
    assert.equal(await notice.locator("button").count(), 2, `${where}: the way to Settings, and the conversation`);
    if (process.env.UI_LAYOUT_SHOTS) await making.screenshot({ path: join(process.env.UI_LAYOUT_SHOTS, `made-notice-${lang}-${width}.png`) });
    await notice.locator("button.act-primary").click();
    await making.waitForURL("**/admin?lang=" + lang + "#apps");
    await making.frameLocator("iframe").getByRole("heading", { name: lang === "en" ? "Connected services" : "连接的外部服务", exact: true }).waitFor();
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
    const thread = await jumpPage.locator("#view").boundingBox();
    const pill = await jumpPage.locator("#chat-jump").boundingBox();
    const below = await jumpPage.locator((await jumpPage.locator("#dock").isVisible()) ? "#dock" : "#composer-form").boundingBox();
    assert.ok(pill.y >= thread.y + thread.height - 1, where + ": Latest covers the transcript");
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
    const page = await context.newPage(), errors = [], seen = new Set();
    page.on("pageerror", error => errors.push(error.message));
    await page.route("**/api/policy", route => route.fulfill({ json: { pending } }));
    await page.route("**/api/cards", route => route.fulfill({ json: { approvals: pending, secrets: [], handovers: [] } })); // the conversation's cards are one read (INV-2853)
    await page.goto(`${waiting.meta.base}/?ui=next&lang=${lang}&agent=${agentId}`);
    await page.locator("#need-pill .need-pill").waitFor(); await page.waitForTimeout(300);
    assert.equal(await page.locator("#dock").isHidden(), true, `waiting ${lang} ${width}×${height}: bottom dock stays hidden`);
    await page.locator("#need-pill .need-pill").click();
    await page.locator("#need-focus").waitFor({ state: "visible" });
    const geometry = () => page.evaluate(() => {
      const modal = document.getElementById("need-focus"), card = modal.querySelector(".need-focus-body > [class^=card]");
      const acts = [...card.querySelectorAll(":scope > .acts > *")].map(node => node.getBoundingClientRect()).filter(r => r.width > 0), box = modal.getBoundingClientRect();
      return { modalHeight: box.height, left: box.left, right: box.right, top: box.top, bottom: box.bottom, wide: document.documentElement.scrollWidth > window.innerWidth + 1,
        overlap: acts.some((a, i) => acts.slice(i + 1).some(b => a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1)) };
    });
    for (let turn = 0; turn < 8; turn++) {
      const id = await page.locator("#need-focus").getAttribute("data-focus"), where = `waiting ${lang} ${width}×${height} ${id}`;
      if (seen.has(id)) break;
      seen.add(id);
      const g = await geometry();
      assert.ok(!g.wide && g.left >= -1 && g.right <= width + 1 && g.bottom <= height + 1, `${where}: focus dialog overflows viewport`);
      assert.ok(!g.overlap, `${where}: two buttons overlap`);
      const nextBtn = page.locator("#need-focus .focus-nav button").nth(1);
      if (await page.locator("#need-focus .focus-nav button").count() < 3) break;
      await nextBtn.click();
    }
    assert.equal(seen.size, 4, `waiting ${lang} ${width}×${height}: a result and three requests in the focus dialog, one at a time`);
    // The dialog holds the keyboard (INV-2563): Tab and Shift+Tab go round its own controls, never behind the scrim, and Esc gives it back.
    const inDialog = () => page.evaluate(() => document.getElementById("need-focus").contains(document.activeElement));
    assert.ok(await inDialog(), `waiting ${lang} ${width}×${height}: the focus is in the dialog`);
    for (const key of [...Array(12).fill("Tab"), ...Array(12).fill("Shift+Tab")]) {
      await page.keyboard.press(key);
      assert.ok(await inDialog(), `waiting ${lang} ${width}×${height}: ${key} leaves the dialog for the page behind it`);
    }
    await page.keyboard.press("Escape");
    assert.equal(await page.locator("#need-focus").isHidden(), true, `waiting ${lang} ${width}×${height}: Esc closes the focus dialog`);
    assert.ok(await page.evaluate(() => document.activeElement?.matches("#need-pill button, #composer-text") === true), `waiting ${lang} ${width}×${height}: the focus goes back to the pill that opened the dialog`);
    // Pending tool approvals render inline in the conversation thread (INV-2545), with a split primary button for broader scopes.
    assert.equal(await page.locator(".thread .card-inline-approval").count(), 2, `waiting ${lang} ${width}×${height}: both pending approvals render inline in the thread`);
    const ap2 = page.locator('.thread .card-inline-approval[data-held="ap2"]');
    // Brought into view first, and drawn: at the end the line that leads back there goes away and the conversation moves by its height,
    // before the next picture. Nobody presses inside that frame; a script does.
    const inView = async control => {
      await control.scrollIntoViewIfNeeded();
      await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
      return control;
    };
    const pressCaret = async card => (await inView(card.locator(".split-caret"))).click();
    await pressCaret(ap2);
    await ap2.locator(".split-menu").waitFor({ state: "visible" });
    assert.ok(await ap2.locator(".split-menu button").count() >= 3, `waiting ${lang} ${width}×${height}: ap2 split menu lists session, exact always, and prefix always`);
    await page.keyboard.press("Escape");
    assert.equal(await ap2.locator(".split-menu").isHidden(), true, `waiting ${lang} ${width}×${height}: Esc closes the split menu`);
    // One menu open at a time (INV-2559): opening the second card's closes the first's, which would otherwise cover the second card.
    const ap1 = page.locator('.thread .card-inline-approval[data-held="ap1"]');
    await pressCaret(ap1);
    await pressCaret(ap2);
    assert.deepEqual([await ap1.locator(".split-menu").isHidden(), await ap2.locator(".split-menu").isVisible(), await page.locator(".split-menu:not([hidden])").count()], [true, true, 1],
      `waiting ${lang} ${width}×${height}: opening a second scope menu closes the first`);
    await page.keyboard.press("Escape");
    // A card just above the composer opens its menu where every choice can be pressed (INV-2560): not cut off by the composer or the conversation's edge.
    await ap2.evaluate(card => card.scrollIntoView({ block: "end" }));
    await pressCaret(ap2);
    const cutNow = () => page.evaluate(() => {
      const view = document.getElementById("view").getBoundingClientRect(), composer = document.getElementById("composer-form").getBoundingClientRect();
      const items = [...document.querySelectorAll('.card-inline-approval[data-held="ap2"] .split-menu button')].map(node => node.getBoundingClientRect());
      return items.filter(r => r.top < view.top - 1 || r.bottom > Math.min(view.bottom, composer.top) + 1).length;
    });
    assert.equal(await cutNow(), 0, `waiting ${lang} ${width}×${height}: a scope menu by the composer is cut off`);
    // At the very end of the conversation, where a redraw puts whoever is within reach of it, there is the least room above (INV-3922).
    await page.keyboard.press("Escape");
    await page.evaluate(() => scrollToEnd(document.getElementById("view")));
    await pressCaret(ap2);
    assert.equal(await cutNow(), 0, `waiting ${lang} ${width}×${height}: a scope menu at the end of the conversation is cut off`);
    // Held down while the page is drawn again, a control is still the one let go (INV-3947): what it does is done, once, and the drawing comes after.
    await page.keyboard.press("Escape");
    let approved = 0; await page.route("**/api/approve", route => { approved++; return route.fulfill({ json: { ok: true } }); });
    const pressThrough = async control => {
      await page.locator("#composer-text").focus(); // as somebody who was typing: the field they leave blurs under the press
      await (await inView(control)).hover(); const held = await control.elementHandle();
      await page.mouse.down(); await page.evaluate(() => { render(); renderSide(); });
      assert.equal(await held.evaluate(node => node.isConnected), true, `waiting ${lang} ${width}×${height}: a redraw took away the control held down`);
      await page.mouse.up(); await page.waitForFunction(node => !node.isConnected, held, { timeout: 3000 }); // drawn again once it is over
    };
    await pressThrough(ap2.locator(".split-caret"));
    assert.equal(await ap2.locator(".split-menu").isVisible(), true, `waiting ${lang} ${width}×${height}: the menu whose button was held down through a redraw did not open`);
    await page.keyboard.press("Escape");
    await pressThrough(ap2.locator(".split-main"));
    assert.equal(approved, 1, `waiting ${lang} ${width}×${height}: Allow once held down through a redraw sent ${approved} answers`);
    // Let go somewhere else it is no press, and the page is drawn all the same.
    await (await inView(ap2.locator(".split-main"))).hover(); const left = await ap2.locator(".split-main").elementHandle();
    await page.mouse.down(); await page.evaluate(() => render()); await page.mouse.move(5, 5); await page.mouse.up();
    await page.waitForFunction(node => !node.isConnected, left, { timeout: 3000 });
    assert.equal(approved, 1, `waiting ${lang} ${width}×${height}: a press let go elsewhere was taken for one`);
    await page.unroute("**/api/approve");
    // A little way up from the end, inside the room made under it, a redraw leaves them where they are, and so does the next (INV-3946).
    await page.keyboard.press("Escape");
    for (const up of [85, 90, 120, 200]) {
      const moved = await page.evaluate(up => {
        const view = document.getElementById("view"), top = () => document.querySelector('.card-inline-approval[data-held="ap2"]').getBoundingClientRect().top;
        scrollToEnd(view); view.scrollTop -= up; const before = top();
        return [1, 2, 3].map(() => { render(); return Math.round(top() - before); });
      }, up);
      assert.ok(moved.every(by => Math.abs(by) <= 4), `waiting ${lang} ${width}×${height}: redraws moved somebody ${up} px from the end by ${moved.join(", ")} px`);
    }
    await page.evaluate(() => scrollToEnd(document.getElementById("view")));
    await ap2.locator(".split-caret").click();
    // Drawn again with the menu open, for somebody at the end and for somebody further up: the card stays, and the menu is whole at once.
    for (const up of [0, 90]) {
      const moved = await page.evaluate(up => {
        const view = document.getElementById("view"), top = () => document.querySelector('.card-inline-approval[data-held="ap2"] .split-caret').getBoundingClientRect().top;
        scrollToEnd(view); view.scrollTop -= up; for (let i = 0; i < 3; i++) render(); const before = top(); render(); return Math.round(top() - before);
      }, up);
      assert.ok(Math.abs(moved) <= 4, `waiting ${lang} ${width}×${height}: a redraw moved the card with the open menu by ${moved} px, ${up} px from the end`);
      assert.equal(await cutNow(), 0, `waiting ${lang} ${width}×${height}: a redraw cut the open menu off, ${up} px from the end`);
    }
    await page.keyboard.press("Escape");
    assert.deepEqual(errors, [], `waiting ${lang} ${width}×${height}: the page reported errors`);
    await context.close(); cases++;
  }

  // One card for what an agent needs (INV-2496), shown inside the centered focus dialog (INV-2546).
  const agentAsk = waiting.meta.agent, askRow = (id, kind, extra = {}) => ({ agentId: agentAsk, agentName: "Nova", id, kind, description: `what ${id} is for, in one line`, group: "ask-layout", ...extra });
  const askSets = {
    two: [askRow("ACME_BASE_URL", "value", { example: "https://acme.example.com/api" }), askRow("ACME_COPILOT_API_KEY", "secret", { use: "sandbox", usable: { host: false, sandbox: true }, steps: ["Open the console", "Create a key"], link: "https://console.example.test/keys" })],
    three: [askRow("ACME_BASE_URL", "value"), askRow("ACME_COPILOT_API_KEY", "secret", { use: "sandbox", usable: { host: false, sandbox: true } }), askRow("ACME_ACCOUNT", "value")],
    six: ["A_URL", "B_KEY", "C_KEY", "D_NAME", "E_KEY", "F_KEY"].map((id, n) => askRow(id, n % 3 === 0 ? "value" : "secret", { use: "sandbox", usable: { host: true, sandbox: true } })),
  };
  for (const lang of ["en", "zh"]) for (const [width, height] of [[1440, 900], [800, 600], [420, 600]]) for (const [name, requests] of Object.entries(askSets)) {
    const where = `ask ${name} ${lang} ${width}×${height}`;
    const context = await browser.newContext({ viewport: { width, height }, extraHTTPHeaders: { authorization: "Bearer layout-fixture", "x-agentbox-user": "web:layout-viewer" } });
    const page = await context.newPage(), errors = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.route("**/api/policy", route => route.fulfill({ json: { pending: [] } }));
    await page.route("**/api/secrets/requests", route => route.fulfill({ json: { requests } }));
    await page.route("**/api/cards", route => route.fulfill({ json: { approvals: [], secrets: requests, handovers: [] } })); // one read (INV-2853)
    await page.goto(`${waiting.meta.base}/?ui=next&lang=${lang}&agent=${agentAsk}`);
    await page.locator("#need-pill .need-pill").waitFor(); await page.waitForTimeout(300);
    await page.locator("#need-pill .need-pill").click();
    await page.locator("#need-focus").waitFor({ state: "visible" });
    for (let turn = 0; turn < 8 && !String(await page.locator("#need-focus").getAttribute("data-focus")).startsWith("ask-"); turn++) await page.locator("#need-focus .focus-nav button").nth(1).click();
    assert.match(String(await page.locator("#need-focus").getAttribute("data-focus")), /^ask-/, `${where}: the card is in the focus dialog`);
    const g = await page.evaluate(() => {
      const modal = document.getElementById("need-focus"), card = modal.querySelector(".card-ask"), body = modal.querySelector(".need-focus-body");
      const box = modal.getBoundingClientRect(), bodyRect = body.getBoundingClientRect();
      const inputs = [...card.querySelectorAll(".ask-items input")].map(node => node.getBoundingClientRect());
      const acts = [...card.querySelectorAll(":scope > .acts > *")].map(node => node.getBoundingClientRect());
      return { modalHeight: box.height, wide: document.documentElement.scrollWidth > window.innerWidth + 1,
        shown: inputs.filter(r => r.height > 0 && r.top >= bodyRect.top - 1 && r.bottom <= bodyRect.bottom + 1).length, inputs: inputs.length,
        actsIn: acts.length > 0 && acts.every(r => r.height > 0) };
    });
    assert.ok(g.actsIn, `${where}: Save and Not now are rendered`);
    assert.ok(!g.wide, `${where}: wider than the window`);
    assert.ok(g.shown >= 1, `${where}: at least the first field is in view (${g.shown} shown)`);
    // INV-2499: scrolled anywhere, a field in view shows whose it is, and what is still below says so.
    const body = page.locator("#need-focus .need-focus-body");
    const room = await body.evaluate(node => node.scrollHeight - node.clientHeight);
    for (let at = 0; ; at = Math.min(room, at + 37)) {
      await body.evaluate((node, top) => { node.scrollTop = top; }, at);
      await page.waitForTimeout(80); // the scroll event and the frame after it
      const s = await page.evaluate(() => {
        const port = document.querySelector("#need-focus .need-focus-body").getBoundingClientRect(), hint = document.querySelector("#need-focus .ask-below");
        const cover = hint && !hint.hidden ? hint.getBoundingClientRect().top : port.bottom;
        const items = [...document.querySelectorAll("#need-focus .ask-item")].map(item => ({ top: item.querySelector(".ask-top").getBoundingClientRect(), input: item.querySelector("input").getBoundingClientRect(), fields: item.querySelector(".ask-fields").getBoundingClientRect() }));
        // A field in view: inside the dialog's edges and not under a name held at the top.
        const seen = items.filter(item => item.input.top >= port.top - 1 && item.input.bottom <= cover + 1 && (item.top.bottom <= item.input.top + 1 || item.top.top >= item.input.bottom - 1));
        return { unnamed: seen.filter(item => item.top.top < port.top - 1).length, seen: seen.length,
          below: items.filter(item => item.fields.bottom > cover + 1).length, hint: hint && !hint.hidden ? hint.textContent : "" };
      });
      assert.equal(s.unnamed, 0, `${where} at ${at}px: a field in view without its item's name above it`);
      assert.equal(s.below > 0, s.hint !== "", `${where} at ${at}px: ${s.below} item(s) below the edge, the line says "${s.hint}"`);
      if (s.below) assert.match(s.hint, new RegExp(String(s.below)), `${where} at ${at}px: the line counts what is below`);
      if (at >= room) break;
    }
    assert.deepEqual(errors, [], `${where}: the page reported errors`);
    await context.close(); cases++;
  }

  // A drawing in a reply (docs/79 §14): a browser reads it, gives it the theme's colours, keeps it inside the conversation
  // and runs nothing that is in it. Its words are measured in the browser's own font, which the host's check only estimates.
  drawing = await startFixture(["--diagram"]);
  for (const width of [1440, 390]) {
    const where = `a drawing at ${width}`;
    const context = await browser.newContext({ viewport: { width, height: 900 }, extraHTTPHeaders: { authorization: "Bearer layout-fixture", "x-agentbox-user": "web:layout-viewer" } });
    const page = await context.newPage(), errors = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.goto(`${drawing.meta.base}/?ui=next&lang=en`);
    await page.locator(".agent").first().click();
    const image = page.locator(".thread .diagram-view img");
    await image.waitFor();
    const colours = {};
    for (const theme of ["light", "dark"]) {
      await page.evaluate(value => document.documentElement.setAttribute("data-theme", value), theme);
      await page.waitForTimeout(100);
      // The corner of the blue box, where no words are.
      colours[theme] = await image.evaluate(async node => {
        await node.decode();
        const canvas = Object.assign(document.createElement("canvas"), { width: node.naturalWidth, height: node.naturalHeight }), pen = canvas.getContext("2d");
        pen.drawImage(node, 0, 0);
        return [...pen.getImageData(270, 78, 1, 1).data].slice(0, 3);
      });
    }
    assert.deepEqual(colours, { light: [230, 238, 250], dark: [27, 44, 69] }, `${where}: not drawn in the theme's colours`);
    const seen = await image.evaluate(node => {
      const at = node.getBoundingClientRect(), view = node.closest(".diagram-view").getBoundingClientRect(), talk = document.querySelector(".thread").getBoundingClientRect();
      return { width: at.width, ratio: at.width / at.height, inside: view.left >= talk.left - 1 && view.right <= talk.right + 1, windowFits: document.documentElement.scrollWidth <= window.innerWidth + 1,
        ran: "drawingRan" in window, inPage: document.querySelectorAll(".thread .diagram svg").length, alt: node.alt };
    });
    assert.ok(seen.width >= 300 && Math.abs(seen.ratio - 680 / 262) < 0.05, `${where}: ${JSON.stringify(seen)}`);
    assert.ok(seen.inside && seen.windowFits, `${where}: it leaves the conversation`);
    assert.equal(seen.ran, false, `${where}: something in the drawing ran`);
    assert.equal(seen.inPage, 0, `${where}: the drawing is in the page's own document`);
    assert.match(seen.alt, /How an order is processed/);
    const outside = await image.evaluate(async node => {
      const probe = document.createElement("div");
      const parsed = new DOMParser().parseFromString(decodeURIComponent(node.src.slice(node.src.indexOf(",") + 1)), "image/svg+xml").documentElement;
      parsed.querySelectorAll("script, image").forEach(part => { part.remove(); });
      probe.attachShadow({ mode: "open" }).append(document.importNode(parsed, true)); document.body.append(probe);
      const wide = [...probe.shadowRoot.querySelectorAll("g")].flatMap(group => {
        const box = group.querySelector("rect")?.getBBox();
        return box ? [...group.querySelectorAll("text")].filter(text => { const words = text.getBBox(); return !words.width || words.x < box.x || words.x + words.width > box.x + box.width; }).map(text => text.textContent) : [];
      });
      probe.remove();
      return wide;
    });
    assert.deepEqual(outside, [], `${where}: words outside their box`);
    assert.deepEqual(errors, [], `${where}: the page reported errors`);
    await context.close(); cases++;
  }
  console.log("a drawing in a reply: read, themed, inside the conversation and inert");

  const deepLink = await admin.newPage();
  await deepLink.goto(meta.base + "/?lang=en&view=settings&pane=constructor");
  await deepLink.locator(".settings-shell .settings-nav").waitFor();
  await deepLink.goto(teamUrl);
  const invitations = deepLink.frameLocator("iframe");
  await invitations.getByRole("heading", { name: "People", exact: true }).waitFor();
  const enableCodes = invitations.getByRole("button", { name: "Allow invite code sign-in" });
  await enableCodes.waitFor();
  assert.equal(await invitations.getByRole("button", { name: "Make an invitation" }).count(), 0);
  await enableCodes.click();
  await invitations.getByRole("button", { name: "Make an invitation" }).click();
  const invite = invitations.locator("#view .card-code");
  await invite.waitFor();
  const guest = await browser.newContext();
  const redeemed = await guest.request.post(`${meta.base}/api/login`, {
    data: { code: await invite.textContent(), name: "Invited colleague" },
  });
  assert.ok(redeemed.ok(), "the other browser can redeem the invite");
  await invite.waitFor({ state: "hidden", timeout: 8000 });
  await invitations.locator(".person-row strong", { hasText: "Invited colleague" }).waitFor();
  assert.equal(deepLink.url(), teamUrl, "the invite updates without navigating away");
  await invitations.getByRole("button", { name: "Make an invitation" }).click();
  await invite.waitFor();
  const cancelled = await invite.textContent();
  await invitations.getByRole("button", { name: "Turn off and cancel pending codes" }).click();
  await enableCodes.waitFor();
  assert.equal((await guest.request.post(`${meta.base}/api/login`, { data: { code: cancelled, name: "Other" } })).status(), 403);
  assert.equal((await guest.request.get(`${meta.base}/api/me`)).status(), 200, "existing signed-in accounts are preserved");
  await guest.close();
  await admin.close();
  console.log("settings: deep links, browser history and invite redemption passed");
  console.log(`next layout: ${cases} real browser cases passed`);
} finally {
  await browser?.close();
  await waiting?.stop();
  await drawing?.stop();
  await fixture.stop();
}
