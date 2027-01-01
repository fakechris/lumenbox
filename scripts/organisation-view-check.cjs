/**
 * Signing out inside an organisation's page, in Electron: `npx electron scripts/organisation-view-check.cjs`.
 *
 * What no double can say: that the cookie an organisation's server takes back is seen by the shell, under the cause it
 * expects, in the session of that organisation's view. A real organisation server, the shell's own view and connection
 * store, and the page's own sign-out. Nothing is written outside a temporary folder; the keychain is one in memory.
 */
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { app, BrowserWindow } = require("electron");
const { installationViews } = require("../electron/installation-views.cjs");
const { connectionStore, readOrganisation } = require("../electron/organisations.cjs");
const { organisationWindows } = require("../electron/organisation-windows.cjs");
const { memoryKeychain } = require("../electron/keychain.cjs");

const home = fs.mkdtempSync(path.join(os.tmpdir(), "org-view-"));
app.setPath("userData", path.join(home, "app"));
app.on("window-all-closed", () => {});

async function until(what, ask) {
  for (const end = Date.now() + 30_000; Date.now() < end; await new Promise(done => setTimeout(done, 100))) if (await ask()) return;
  throw new Error(`timed out waiting for ${what}`);
}

const children = [];
/** One organisation in a process of its own, and a member signed in to it. */
async function organisation(token) {
  const child = spawn("node", ["--experimental-transform-types", path.join(__dirname, "../src/cli.ts"), "web", "--port", "0", "--no-box", "--token", token], {
    env: { ...process.env, HOME: home, AGENTBOX_HOME: path.join(home, "org"), AGENTBOX_SCHEDULER: "0", NO_COLOR: "1" }, stdio: ["ignore", "pipe", "pipe"] });
  let out = "", origin;
  for (const stream of [child.stdout, child.stderr]) stream.on("data", chunk => { out += chunk; origin ??= / on (http:\/\/127\.0\.0\.1:\d+)\b/.exec(out)?.[1]; });
  children.push(child);
  await until("the organisation's server", () => { assert.equal(child.exitCode, null, out); return origin; });
  const post = (route, body, headers = { authorization: `Bearer ${token}` }) => fetch(origin + route, { method: "POST", headers: { ...headers, "content-type": "application/json" }, body: JSON.stringify(body) });
  assert.equal((await post("/api/people/invite-policy", { enabled: true })).status, 200);
  const { code } = await (await post("/api/channels/invite", { role: "driver" })).json();
  const cookie = (await post("/api/login", { code, name: "Ana" }, {})).headers.getSetCookie().find(line => line.startsWith("agentbox_who="));
  return { origin, session: cookie.split(";")[0].slice("agentbox_who=".length) };
}

async function check() {
  try {
    const org = await organisation("organisation-view-check");
    const keychain = memoryKeychain(), log = line => console.log(line);
    const store = connectionStore({ file: path.join(home, "organisations.json"), keychain });
    const who = await readOrganisation(org.origin, org.session);
    const record = await store.add({ origin: org.origin, name: "Fixture", identity: who.identity, person: who.name, role: who.role }, org.session);
    const win = new BrowserWindow({ width: 1100, height: 760, show: false });
    await win.loadURL("data:text/html,<title>personal</title>");
    const asked = [], signIn = async address => { asked.push(address); return undefined; };
    const views = installationViews({ store, mainWindow: () => win, openOutside: () => {}, signIn, log, onSignedOut: id => void windows.signedOut(id) });
    const windows = organisationWindows({ signIn, store, views, personalOrigin: "http://127.0.0.1:1", parentWindow: () => win, openOutside: () => {}, log });
    await views.select(record.id, 76);
    const page = views.views.get(record.id).view.webContents;
    await until("the organisation's page", () => page.executeJavaScript(`Boolean(typeof settings !== "undefined" && settings.me && settings.me.name === "Ana")`).catch(() => false));
    await page.executeJavaScript(`document.getElementById("acct-btn").click(); document.querySelector("[data-acct-logout]").click()`);
    assert.equal(store.list().length, 1, "nothing is left before the question is answered");
    await page.executeJavaScript(`document.querySelector("#acct-ask [data-acct-confirm]").click()`);
    await until("the connection to go", () => store.list().length === 0);
    await until("the personal installation to be shown", () => views.selected === "personal" && views.views.size === 0);
    assert.equal(keychain.items.size, 0);
    assert.deepEqual(asked, [], "no sign-in window was asked for");
    console.log("organisation view: signed out in its page, and the app forgot it");
  } finally { for (const child of children) child.kill(); }
}

app.whenReady().then(check).then(() => 0, error => { console.error(error); return 1; })
  .then(code => { fs.rmSync(home, { recursive: true, force: true }); app.exit(code); });
