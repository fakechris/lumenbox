/**
 * The release walk (INV-2388): one whole back-and-forth piece of work on the real page, in Chinese and in English, read
 * step by step. 0.4.14 shipped with `[object Object]` in the working line, typed messages missing from the thread and a
 * scrambled order while every unit test and the first-install acceptance were green: nothing walked a conversation with
 * questions, cards, consents and a send-back on the page a person uses. This does, before every release.
 *
 * The real web server on a temporary home with a scripted model and an in-memory sandbox (conversation-walk-fixture.ts),
 * headless Chromium on loopback, an environment built from nothing: no credential, no network, no ~/.agentbox, no Docker.
 * The steps are scripts/lib/walk-steps.mjs; the conversation is scripts/lib/walk-script.mjs.
 *
 *   npm run walk                        both languages, this tree
 *   npm run walk -- --lang zh           one language
 *   npm run walk -- --root <dir>        the server of another checkout (an older release), with this walk
 *   npm run walk -- --out <dir>         where a failing step leaves its screenshot and page text (default: a temp dir)
 *   npm run walk -- --serial            one language after the other (default: both at once, each on its own server)
 *   npm run walk -- --only <regex>      only the steps whose names match (to look into one; a release runs them all)
 *   npm run walk -- --part 1/2          one of the two parts CI walks in two jobs (lib/walk-parts.mjs)
 *   npm run walk -- --summary <file>    writes what was walked, as JSON, for scripts/walk-parts.mjs
 *
 * Prints one line per step; on a failure, which step, what was expected and what was seen, and exits 1.
 */
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { invariants, read, settle, until } from "./lib/walk-page.mjs";
import { LANGS, walkGroups } from "./lib/walk-parts.mjs";
import { SAYS, WORDS } from "./lib/walk-script.mjs";
import { launchBrowser, startFixture } from "./lib/walk-server.mjs";
import { STEPS } from "./lib/walk-steps.mjs";
import { parseShard } from "./test-shards.mjs";
import { fillWords } from "../src/i18n/fill.ts";

const here = dirname(fileURLToPath(import.meta.url));
const arg = name => { const at = process.argv.indexOf(name); return at > 0 ? process.argv[at + 1] : undefined; };
const root = resolve(arg("--root") ?? join(here, ".."));
const langs = arg("--lang") ? [arg("--lang")] : LANGS;
/** --only <regex>: just the steps whose names match, for finding out why one failed. A release runs them all. */
const only = arg("--only") ? new RegExp(arg("--only")) : undefined;
const part = parseShard(arg("--part"));
if (process.argv.includes("--part") && !part) { console.error("--part takes 1/2 or 2/2"); process.exit(2); }
/** What was walked, for --summary: each step in each language, and how it went. */
const walked = [];
/**
 * Where a failure leaves its screenshot and page text: --out, or a temporary directory made on the first failure — never before,
 * so a walk that passes, is stopped (Ctrl-C, SIGTERM) or crashes leaves no empty directory behind, as every one of them used to.
 */
let made = "";
const outDir = () => {
  if (made === "") { made = arg("--out") ?? mkdtempSync(join(tmpdir(), "lumen-walk-run-")); mkdirSync(made, { recursive: true }); }
  return made;
};
/** However the walk ends, a run directory of its own making that holds nothing goes. (Each server's home goes with its stop(), walk-server.mjs.) */
process.once("exit", () => { try { if (made !== "" && !arg("--out") && readdirSync(made).length === 0) rmSync(made, { recursive: true, force: true }); } catch { /* gone */ } });

/** The page's words, from the tree under test where it has them, else from this one. */
async function messages() {
  const load = async dir => { try { return (await import(pathToFileURL(join(dir, "src/i18n/messages.ts")).href)).MESSAGES; } catch { return undefined; } };
  const mine = await load(join(here, "..")), theirs = root === resolve(here, "..") ? mine : await load(root);
  return { zh: { ...mine.zh, ...theirs?.zh }, en: { ...mine.en, ...theirs?.en } };
}
const ALLOW_ENGLISH = ["Ada", "OpsOne", "OpsTwo", "OpsThree", "OpsFour", "Lumen", "agent", "templates/ops.md", "inbox/", "python", "walk-mac", "LumenBox", "WALK-42", "walk-notes.txt", "notes.md", "acme", "ACME_BASE_URL", "ACME_COPILOT_API_KEY", "copilot"];

async function walk(lang, browser, words, steps, env, index) {
  const prefix = index ? `${lang}-fixture-${index}` : lang;
  const started = Date.now(), fixture = await startFixture({ root, lang, fixture: join(here, "conversation-walk-fixture.ts"), env });
  const headers = { authorization: "Bearer walk", "x-agentbox-user": "web:chris" };
  const failures = [];
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, extraHTTPHeaders: headers });
  const page = await context.newPage(), errors = [];
  page.on("pageerror", error => errors.push(error.message));
  // What the page asks the host for, as it asks: a step counts the reads between two of its moments (INV-2853).
  const asked = [];
  page.on("request", request => { const url = new URL(request.url()); if (url.pathname.startsWith("/api/") && request.method() === "GET") asked.push(url.pathname + url.search); });
  const c = {
    serverLog: () => fixture.log(), page, lang, meta: fixture.meta, w: WORDS[lang], s: SAYS[lang], said: [], independentTopics: new Set(),
    t: (key, vars) => (words[lang][key] === undefined ? `«${key}»` : fillWords(words[lang][key], vars)),
    seen: () => read(page),
    /** The reads the page has asked for since `from` (a length of this same list, taken earlier). */
    asked: (from = 0) => asked.slice(from),
    // The composer takes one message at a time: while a send is out it ignores Enter and keeps what was typed (sendMessage).
    // So the next send waits for this one's request to end, not for a fixed moment: on a loaded runner 250 ms was not enough and
    // the second of two quick messages stayed in the box (INV-3384). The request ending is not the message being taken: a refused
    // send or one held back by the model's readiness ends it too. Whether it arrived is the step's own expectation to check.
    send: async (text, recorded = text) => {
      if (await page.locator("#need-focus").isVisible()) await page.keyboard.press("Escape");
      await page.fill("#composer-text", text);
      const key = await page.evaluate(() => chatComposer.key); // the conversation this message is sent in
      await page.keyboard.press("Enter"); c.said.push(recorded);
      if (!await until(page, () => page.evaluate(key => !chatComposer.pending.has(key), key), 15000, 25)) {
        throw new Error(`sending "${text}" in ${key} was not answered within 15 s`);
      }
      await page.waitForTimeout(250);
    },
    idle: async () => { await settle(page, c.quiet); await page.waitForTimeout(500); },
    /** No turn runs in the conversation the page has open, and nothing the person sent there waits to be read: the server's word. */
    quiet: async () => {
      const [agent, conversation] = await page.evaluate(() => (typeof chat === "object" ? [chat.agentId, chat.conversation] : ["", ""]));
      if (!agent) return true;
      const got = await c.get(`/api/transcript?sync=1&unread=1&agent=${encodeURIComponent(agent)}&conversation=${encodeURIComponent(conversation || "main")}`);
      return !got.live && !(got.entries ?? []).some(entry => entry.unread);
    },
    /** What was said in another conversation than the open one is drawn in it as a topic: quiet does not wait for that. Not there in time, the step's own checks say so. */
    shown: words => until(page, async () => (await c.seen()).bubbles.some(bubble => bubble.text === words), 15000, 100),
    openNeed: async () => {
      if (await page.locator("#need-focus").isHidden()) {
        await page.locator("#need-pill .need-pill").waitFor({ state: "visible", timeout: 15000 });
        await page.locator("#need-pill .need-pill").click();
        // The pill lands on the message the item is about (INV-2739); its card opens from beside it, or by itself where none is held.
        await until(page, async () => (await page.locator("#need-focus").isVisible()) || (await page.locator(".thread .land-open").count()) > 0, 10000, 50);
        if (await page.locator("#need-focus").isHidden()) await page.locator(".thread .land-open").first().click();
        await page.locator("#need-focus").waitFor({ state: "visible", timeout: 5000 });
        // The dialog holds the keyboard (INV-2563): opened, the focus is on the decision, and Tab does not leave it for the page behind the scrim.
        for (const at of ["opened", "after Tab"]) {
          if (at === "after Tab") await page.keyboard.press("Tab");
          if (!(await page.evaluate(() => document.getElementById("need-focus").contains(document.activeElement)))) throw new Error(`the decision dialog does not hold the focus (${at})`);
        }
      }
    },
    dockButton: async label => { await c.openNeed(); await page.locator("#need-focus button", { hasText: label }).first().click({ timeout: 5000 }); await page.waitForTimeout(250); },
    get: async path => (await fetch(fixture.meta.base + path, { headers })).json(),
    api: async (path, body, extra = {}) => {
      const response = await fetch(fixture.meta.base + path, { method: "POST", headers: { ...headers, ...extra, "content-type": "application/json" }, body: JSON.stringify(body) });
      if (!response.ok) throw new Error(`${path}: ${response.status} ${(await response.text()).slice(0, 200)}`);
      return response.json().catch(() => ({}));
    },
    addOtherPerson: async () => {
      const added = await fetch(`${fixture.meta.model}/walk/add-other`, { method: "POST" });
      if (!added.ok) throw new Error(`/walk/add-other: ${added.status} ${(await added.text()).slice(0, 200)}`);
      const roster = await added.json();
      await c.api("/api/principals", roster);
    },
    restorePersonalRoster: async () => {
      const restored = await fetch(`${fixture.meta.model}/walk/restore-personal`, { method: "POST" });
      if (!restored.ok) throw new Error(`/walk/restore-personal: ${restored.status} ${(await restored.text()).slice(0, 200)}`);
      await c.api("/api/principals", await restored.json());
    },
    turns: () => c.lastTurns,
    fetchTurns: async () => (await fetch(fixture.meta.model + "/walk/turns")).json(),
    releaseStopPeer: async () => { await fetch(fixture.meta.model + "/walk/release-stop-peer", { method: "POST" }); },
    open: async () => {
      await page.goto(`${fixture.meta.base}/?ui=next&lang=${lang}&agent=${fixture.meta.agent}`);
      await page.waitForSelector(".agent"); await page.locator(".agent .title").getByText("Ada", { exact: true }).first().click(); await page.waitForTimeout(900);
    },
  };
  const check = async (step, when) => {
    c.lastTurns = await (await fetch(fixture.meta.model + "/walk/turns")).json();
    const seen = await read(page);
    const main = { ...seen, bubbles: seen.bubbles.filter(bubble => !c.independentTopics.has(bubble.topic)) };
    const problems = [...invariants(main, { said: c.said, lang, needs: step.needs, allowEnglish: ALLOW_ENGLISH }), ...(await step.expect(c, seen)), ...errors.splice(0).map(e => `page error: ${e}`)];
    if (problems.length === 0) return true;
    const slug = `${prefix}-${String(failures.length + 1).padStart(2, "0")}`;
    await page.screenshot({ path: join(outDir(), `${slug}.png`) }).catch(() => {});
    const board = await c.get("/api/tasks").catch(() => ({}));
    const rows = (Array.isArray(board) ? board : board.tasks ?? []).map(task => JSON.stringify({ id: task.id, title: task.title, status: task.status, receipt: task.receipt, history: task.history?.slice(-3) }));
    const held = await c.get("/api/policy").then(got => (got.pending ?? []).map(one => `${one.id} ${one.description}`), () => []);
    const drawn = await page.evaluate(() => JSON.stringify({ cards: typeof cards === "object" ? cards.approvals.map(one => one.id) : null, paged: typeof need === "object" ? need.page : null })).catch(() => "");
    const parts = [`${step.name}${when}`, problems.join("\n"), `--- page text ---\n${seen.visible}`, `--- the board ---\n${rows.join("\n")}`,
      `--- held by the gate ---\n${held.join("\n")}`, `--- what the page holds ---\n${drawn}`];
    writeFileSync(join(outDir(), `${slug}.txt`), `${parts.join("\n\n")}\n`);
    failures.push({ step: step.name + when, problems });
    console.log(`  FAIL ${lang} ${step.name}${when}`);
    for (const problem of problems) console.log(`       ${problem}`);
    console.log(`       (screenshot and page text: ${join(outDir(), slug)}.png/.txt)`);
    return false;
  };
  try {
    await c.open();
    for (const step of steps) {
      if (step.when && !step.when(c)) { console.log(`  skip ${lang} ${step.name} (this tree has no such thing)`); walked.push({ lang, step: step.name, outcome: "skipped" }); continue; }
      const at = Date.now(), entry = { lang, step: step.name, outcome: "failed" };
      walked.push(entry);
      try { await step.act(c); } catch (error) {
        failures.push({ step: step.name, problems: [String(error.message ?? error).split("\n")[0]] });
        console.log(`  FAIL ${lang} ${step.name}\n       could not do it: ${String(error.message ?? error).split("\n").filter(Boolean).slice(0, 12).join("\n         ")}`);
        await page.screenshot({ path: join(outDir(), `${prefix}-stuck.png`) }).catch(() => {});
        break;
      }
      if (step.said) c.said.push(step.said(c));
      let ok = await check(step, "");
      if (ok && step.reload) { await c.open(); ok = await check(step, ` (after a reload ${step.reload})`); }
      if (ok) entry.outcome = "ok";
      const known = ok && step.known ? step.known(c) : undefined;
      if (known) { console.log(`  KNOWN ${lang} ${step.name}: ${known}`); knownSeen.push(`${lang}: ${step.name}: ${known}`); continue; }
      if (ok) console.log(`  ok   ${lang} ${step.name}${step.reload ? ` · reloaded ${step.reload}` : ""}${step.note ? ` · ${step.note(c)}` : ""} (${((Date.now() - at) / 1000).toFixed(1)} s)`);
    }
    // Every event of the whole walk named what it was about: its agent, conversation and turn, its task, its wait (INV-2853).
    if (fixture.unnamed().length) {
      failures.push({ step: "every event names what it is about", problems: fixture.unnamed() });
      console.log(`  FAIL ${lang} every event names what it is about\n       ${fixture.unnamed().join("\n       ")}`);
    }
  } finally {
    await context.close();
    if (failures.length) writeFileSync(join(outDir(), `${prefix}-server.log`), fixture.log());
    await fixture.stop();
  }
  console.log(`${lang}: ${failures.length ? `${failures.length} step(s) failed` : "every step as it should be"} in ${((Date.now() - started) / 1000).toFixed(0)} s`);
  return failures;
}

// Stopped from outside (Ctrl-C, a CI cancel, `kill`): exit, so the exit handlers run — each server's and its home's
// (walk-server.mjs), and the run directory's above. SIGTERM used to end the walk without them.
process.once("SIGINT", () => process.exit(130));
process.once("SIGTERM", () => process.exit(143));
const words = await messages(), browser = await launchBrowser(), began = Date.now();
let failed = 0;
/** Defects this walk knows about and reports without failing, each named in the step that sees it (walk-steps.mjs `known`). */
const knownSeen = [];
try {
  console.log(`conversation walk: ${root}`);
  // Keep the whole main conversation on one server per language. Other fixtures have their
  // own homes and contexts, so run those in one parallel lane, never splitting a conversation.
  const groups = walkGroups(STEPS, part);
  const serial = process.argv.includes("--serial");
  const run = async indexes => {
    for (const index of indexes) {
      const [all, env] = groups[index];
      const group = all.filter(step => !only || only.test(step.name));
      if (!group.length) continue;
      const visit = async lang => {
        const failures = await walk(lang, browser, words, group, env, index);
        failed += failures.length;
      };
      if (serial) for (const lang of langs) await visit(lang);
      else await Promise.all(langs.map(visit));
    }
  };
  const indexes = [...groups.keys()];
  if (serial || part) await run(indexes);
  else await Promise.all([run([0]), run(indexes.slice(1))]);
} finally { await browser.close(); }
for (const line of knownSeen) console.log(`known defect, not a failure of this walk: ${line}`);
console.log(`conversation walk: ${failed ? `${failed} failure(s); see ${outDir()}` : "passed"} in ${((Date.now() - began) / 1000).toFixed(0)} s`);
// What it leaves on disk, said: the evidence of a failure where it was asked to be or made, or nothing at all.
console.log(made !== "" ? `conversation walk: left ${made} (what the failures looked like)` : "conversation walk: left nothing behind");
if (arg("--summary")) {
  mkdirSync(dirname(resolve(arg("--summary"))), { recursive: true });
  writeFileSync(arg("--summary"), `${JSON.stringify({ part: part ?? { index: 1, total: 1 }, failed, seconds: Math.round((Date.now() - began) / 1000), walked }, null, 1)}\n`);
}
process.exit(failed ? 1 : 0);
