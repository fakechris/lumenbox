/**
 * The page's script must not reference an element that is not on the page.
 *
 * Every handler is bound at the top level — `$("setmcpadd").onclick = …` — so one id that
 * does not exist throws a TypeError before the rest of the script runs, and the whole
 * application is a blank shell with a working layout. No agents, no activity, no
 * reconnect: the page looks like the backend died.
 *
 * That is exactly what happened. A change that gated the settings dialog by role removed
 * the MCP-token markup and left its three handlers behind, and the app was dead on every
 * fresh load from then on — invisible to whoever still had the old page cached, and
 * indistinguishable from a server outage to whoever did not.
 *
 * A browser cannot be part of the test suite here, but this can: the ids are in the same
 * file as the code that reaches for them, so the mismatch is a string comparison.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { runInNewContext } from "node:vm";
import { CLASSIC_MODEL_SETTINGS_JS } from "./classic-model-settings.ts";
import { APP_PAGE } from "./page-locale.ts";
/** The page as an English reader receives it: its words filled from the bundle (INV-1684). */
const APP_HTML = APP_PAGE("en");

test("classic Settings preserves a preset proxy and restores the latest saved Custom slot", () => {
  const fields: Record<string, { value: string }> = {
    setmodel: { value: "preset-model" }, setbase: { value: "" }, setkey: { value: "" },
  };
  const select = { value: "openai", onchange: () => {} };
  const { bindClassicModelSettings, classicModelBody, rememberClassicModel, renderClassicModelPresets } = runInNewContext(
    CLASSIC_MODEL_SETTINGS_JS + "\n({ bindClassicModelSettings, classicModelBody, rememberClassicModel, renderClassicModelPresets })",
    { $: (id: string) => fields[id], settingsProviderChanged: () => {},
      Option: class { constructor(readonly text: string, readonly value: string) {} } },
  );
  bindClassicModelSettings(select, { provider: "openai", model: "preset-model", baseUrl: "https://preset.test" },
    [{ name: "default", model: "old-custom", baseUrl: "https://old.test" }]);
  assert.equal(Object.hasOwn(classicModelBody(select, false), "baseUrl"), false, "saving unrelated settings keeps the built-in provider's proxy");
  assert.equal(Object.hasOwn(classicModelBody(select, true), "baseUrl"), false, "the server probes the live built-in endpoint, not the saved proxy");
  select.value = "custom"; select.onchange();
  fields.setmodel!.value = "updated-custom"; fields.setbase!.value = "https://new.test"; fields.setkey!.value = "fixture-key";
  rememberClassicModel(select, classicModelBody(select, false));
  const labels: string[] = [];
  const dropdown = { value: "custom", replaceChildren: (...options: Array<{ text: string }>) => {
    dropdown.value = "openai";
    labels.push(...options.map(option => option.text));
  } };
  renderClassicModelPresets(dropdown, [{ name: "custom", label: "Custom", model: "effective-model" }]);
  assert.deepEqual(labels, ["Custom · effective-model"], "the label uses the effective model returned after save");
  assert.equal(dropdown.value, "custom");
  select.value = "openai"; select.onchange();
  assert.equal(classicModelBody(select, false).baseUrl, null, "moving to another provider clears the Custom endpoint");
  assert.equal(Object.hasOwn(classicModelBody(select, true), "baseUrl"), false);
  select.value = "custom"; select.onchange();
  const restored = classicModelBody(select, false);
  assert.equal(restored.model, "updated-custom");
  assert.equal(restored.baseUrl, "https://new.test");
  assert.equal(Object.hasOwn(restored, "key"), false);
  select.value = "anthropic";
  bindClassicModelSettings(select, { provider: null, modelOverridesProvider: "custom", baseUrl: "https://implicit-custom.test" }, []);
  assert.equal(classicModelBody(select, false).baseUrl, null, "a fallback selection does not own the old implicit Custom endpoint");
  select.value = "openai";
  bindClassicModelSettings(select, { provider: null, modelOverridesProvider: "openai", model: "disk-model", baseUrl: "https://preset.test" }, []);
  select.value = "anthropic"; select.onchange();
  select.value = "openai"; select.onchange();
  const same = classicModelBody(select, false);
  assert.equal(same.model, "disk-model", "switching away and back restores the launch provider's model override");
  assert.equal(Object.hasOwn(same, "baseUrl"), false, "saving the launch provider preserves its proxy");
});

test("classic AskSecret cards distinguish and submit the request generation (INV-2591)", () => {
  const source = /function secretCardKey\(id, group\) \{[\s\S]*?\n\}/.exec(APP_HTML)?.[0];
  assert.ok(source, "classic cards have one generation-aware key");
  const key = new Function(`${source}; return secretCardKey;`)() as (id: string, group: string) => string;
  assert.notEqual(key("ACME_BASE_URL", "ask-old"), key("ACME_BASE_URL", "ask-new"));
  assert.match(APP_HTML, /post\("\/api\/secrets\/requests\/answer", \{ id: item\.id, value: value, group: item\.group \}\)/);
  assert.match(APP_HTML, /post\("\/api\/secrets\/requests\/dismiss", \{ id: item\.id, group: item\.group \}\)/);
  assert.match(APP_HTML, /var key = secretCardKey\(r\.id, r\.group\);[\s\S]{0,200}showCard\(key, \{ card: "secret"/);
  assert.match(APP_HTML, /showCard\(secretCardKey\(e\.id, e\.group\)/);
  const secretActions = APP_HTML.slice(APP_HTML.indexOf('if (t.getAttribute("data-secret-save"))'), APP_HTML.indexOf('if (t.getAttribute("data-handback"))'));
  assert.ok(secretActions.includes('feedActionError("save", true)'), "Save changes are reported with the action name");
  assert.equal(secretActions.match(/feedActionError\("save", false\)/g)?.length, 2, "ordinary HTTP and network Save failures are reported with the action name");
  assert.ok(secretActions.includes('feedActionError("dismiss", true)'), "Dismiss changes are reported with the action name");
  assert.equal(secretActions.match(/feedActionError\("dismiss", false\)/g)?.length, 2, "ordinary HTTP and network Dismiss failures are reported with the action name");
  assert.doesNotMatch(secretActions, /field\.value = value/, "a failed old Save never copies its captured value into a card");
  assert.match(secretActions, /post\("\/api\/secrets\/requests\/answer"[\s\S]{0,600}\.catch\(function \(\) \{ if \(item\.state === "pending"\) \{ t\.disabled = false;/);
  assert.match(secretActions, /post\("\/api\/secrets\/requests\/dismiss"[\s\S]{0,600}\.catch\(function \(\) \{ if \(item\.state === "pending"\) \{ t\.disabled = false;/);
});

test("a classic AskSecret card for a setting says what is done with it, and a secret keeps the vault's words (INV-2601)", async () => {
  const draw = APP_HTML.slice(APP_HTML.indexOf("function drawItem(item) {"), APP_HTML.indexOf("\n}\n", APP_HTML.indexOf("function drawItem(item) {")) + 2);
  const settled: string[] = [], posted: unknown[] = [];
  const card = (item: Record<string, unknown>) => {
    const input = { type: "", value: "ada.example.test", placeholder: "", focus() {} };
    const div = { innerHTML: "", className: "", hidden: false, setAttribute() {}, onclick: undefined as undefined | ((e: object) => void),
      addEventListener(_type: string, fn: (e: object) => void) { this.onclick = fn; },
      querySelector: (selector: string) => selector === "input" ? input : selector.startsWith(".") ? { textContent: "" } : null };
    const drawItem = runInNewContext(`${draw}; drawItem`, {
      document: { createElement: () => div }, esc: String, nameOf: String, current: "ada", t: (key: string, vars: { example: string }) => `${key}:${vars.example}`,
      post: async (_path: string, body: unknown) => { posted.push(body); return { ok: true }; }, settleCard: (_key: string, line: string) => { settled.push(line); },
      feedActionError() {}, refreshPolicy() {},
    }) as (item: Record<string, unknown>) => void;
    drawItem({ kind: "card", card: "secret", state: "pending", id: "REPORT_BASE_URL", agentName: "Ada", key: "k", ...item });
    input.type = /type="(\w+)"/.exec(div.innerHTML)![1]!;
    return { div, input, save: async () => { div.onclick!({ target: { getAttribute: (name: string) => name === "data-secret-save" ? "1" : null } }); await new Promise(setImmediate); } };
  };
  const setting = card({ setting: true, example: "https://reports.example.test" });
  assert.match(setting.div.innerHTML, /needs a setting:/);
  assert.doesNotMatch(setting.div.innerHTML, /vault|Save securely/, "nothing on a setting's card speaks of the vault");
  assert.equal(setting.input.type, "text", "a setting is typed in clear");
  assert.equal(setting.input.placeholder, "ui.next.ask.example:https://reports.example.test");
  await setting.save();
  assert.match(settled.at(-1)!, /given to the agent as written, not stored in the vault/);
  const secret = card({ id: "REPORT_TOKEN" });
  assert.match(secret.div.innerHTML, /needs a secret:[\s\S]*Save securely[\s\S]*Stored in this machine's vault/);
  assert.equal(secret.input.type, "password");
  await secret.save();
  assert.equal(settled.at(-1), "saved to the vault");
  assert.equal(posted.length, 2, "both are answered on the same path; only the server's record of the kind decides where the value goes");
  // Both entrances carry the asked kind into the card: the list a page reads on load, and the event as it is asked.
  assert.match(APP_HTML, /showCard\(key, \{ card: "secret"[^}]*setting: r\.kind === "value"/);
  assert.match(APP_HTML, /showCard\(secretCardKey\(e\.id, e\.group\), \{ card: "secret"[^}]*setting: e\.kind === "value"/);
});

test("classic Hand back cards distinguish and submit the handover generation (INV-2590)", () => {
  const source = /function handoverCardKey\(agentId, id\) \{[\s\S]*?\n\}/.exec(APP_HTML)?.[0];
  assert.ok(source, "classic cards have one generation-aware key");
  const key = new Function(`${source}; return handoverCardKey;`)() as (agentId: string, id: string) => string;
  assert.notEqual(key("ada", "handover-old"), key("ada", "handover-new"));
  assert.match(APP_HTML, /post\("\/api\/handover\/back", \{ agent: item\.agentId, id: item\.handoverId \}\)/);
  assert.match(APP_HTML, /var key = handoverCardKey\(h\.agentId, h\.id\);[\s\S]{0,120}showCard\(key, handoverCard\(h, h\.desktopPath\)\)/);
  assert.match(APP_HTML, /showCard\(handoverCardKey\(e\.agentId, e\.id\), handoverCard\(e,/);
  assert.ok(APP_HTML.includes('feedActionError("handback", true)'), "Hand back changes are reported with the action name");
  assert.equal(APP_HTML.match(/feedActionError\("handback", false\)/g)?.length, 2, "ordinary HTTP and network Hand back failures are reported with the action name");
  assert.match(APP_HTML, /post\("\/api\/handover\/back"[\s\S]{0,600}\.catch\(function \(\) \{ if \(item\.state === "pending"\) \{ t\.disabled = false;/);
});

test("classic onboarding checks model readiness but does not require a Kubernetes shared box", async () => {
  const source = APP_HTML.slice(APP_HTML.indexOf("function maybeOnboard()"), APP_HTML.indexOf("function markOnboarded()"));
  const opensWelcome = async (backend: string, configured: boolean, ok: boolean) => {
    let opened = false;
    runInNewContext(`${source}; maybeOnboard();`, {
      boxState: { backend, ok }, localStorage: { getItem: () => null }, $: () => ({ style: {} }),
      fetch: async () => ({ json: async () => ({ effective: { configured } }) }),
      openSettings: () => { opened = true; },
    });
    await new Promise(resolve => setImmediate(resolve));
    return opened;
  };
  assert.equal(await opensWelcome("kubernetes", true, false), false);
  assert.equal(await opensWelcome("kubernetes", false, false), true);
  assert.equal(await opensWelcome("docker", true, false), true);
  assert.equal(await opensWelcome("docker", true, true), false);
});

test("both channel forms show the OAuth callback for Feishu and DingTalk IDs being entered (INV-2058, INV-2260)", async () => {
  const { NEXT_PAGE } = await import("./page-locale.ts");
  for (const page of [APP_HTML, NEXT_PAGE("en")]) {
    const source = /function channelCallbackHint\([\s\S]*?\n}/.exec(page)?.[0];
    assert.ok(source);
    const node = { hidden: false, textContent: "" };
    const hint = runInNewContext(source + "\nchannelCallbackHint") as (node: object, template: string | undefined, type: string, id: string) => void;
    const template = "https://org.example/auth/CHANNEL_ID/callback";
    hint(node, template, "feishu", "work");
    assert.equal(node.hidden, false);
    assert.match(node.textContent, /https:\/\/org\.example\/auth\/work\/callback$/);
    hint(node, template, "dingtalk", "work");
    assert.equal(node.hidden, false);
    assert.match(node.textContent, /https:\/\/org\.example\/auth\/work\/callback$/);
    hint(node, template, "telegram", "work");
    assert.equal(node.hidden, true);
    hint(node, undefined, "feishu", "");
    assert.equal(node.hidden, false);
    assert.match(node.textContent, /AGENTBOX_PUBLIC_URL/);
  }
});

test("Mine offers first-admin setup only to an uninitialized operator, and explains unavailable setup", () => {
  const source = APP_HTML.slice(APP_HTML.indexOf("var mcpSetup, myIdentity;"), APP_HTML.indexOf("function renderMcpTokens(tokens)"));
  const notice = {
    textContent: "", children: [] as { textContent?: string; href?: string }[],
    appendChild(node: { textContent?: string; href?: string }) { this.children.push(node); },
  };
  const context = {
    $: () => notice,
    document: { createTextNode: (textContent: string) => ({ textContent }), createElement: () => ({}) },
  };
  runInNewContext(source, context);
  const render = (state: string) => {
    notice.children = [];
    runInNewContext(state, context);
    return notice.textContent + notice.children.map(node => node.textContent).join("");
  };
  assert.match(render('myIdentity = null; mcpSetup = {admins:0,bootstrap:true}; renderMcpSetup();'), /bootstrap-code/);
  assert.equal(notice.children.find(node => node.href)?.href, "/bootstrap");
  assert.match(render('mcpSetup.bootstrap = false; renderMcpSetup();'), /repair the local roster/);
  assert.equal(notice.children.length, 0, "unavailable bootstrap is not offered");
  assert.equal(render('mcpSetup.admins = 1; renderMcpSetup();'), "");
  assert.equal(render('myIdentity = "driver:alice"; mcpSetup.admins = 0; renderMcpSetup();'), "");
  assert.match(render('renderMcpSetup(true);'), /Sign in as a driver or administrator/, "an issuance refusal has an actionable next step");
  assert.equal(render('myIdentity = null; mcpSetup = undefined; renderMcpSetup();'), "", "missing setup data does not invent a bootstrap path");
});

test("the classic Guide offers personal-box creation to a driver without a visible box", async () => {
  const card = { style: { display: "none" }, innerHTML: "", onclick: (_event: object) => {} };
  let opened = false, focused = false;
  const source = APP_HTML.slice(APP_HTML.indexOf("var guideForced"), APP_HTML.indexOf('setInterval(refreshSetup,'));
  const refresh = runInNewContext(source + "; refreshSetup", {
    $: (id: string) => id === "personalcreate" ? { focus: () => { focused = true; } } : card,
    myRole: "driver", currentBox: null, myIdentity: "driver:alice", t: String, esc: String,
    fetch: async () => ({ json: async () => ({ installationId: "test", hasPersonalBox: false }) }),
    openShelf: () => { opened = true; },
  });
  await refresh();
  assert.equal(card.style.display, "");
  assert.match(card.innerHTML, /ui.next.setup.personalBox/);
  assert.doesNotMatch(card.innerHTML, /ui.next.setup.agent/);
  card.onclick({ target: { closest: (selector: string) => selector === "button[data-setup]" ? { getAttribute: () => "0" } : null }, preventDefault() {} });
  assert.ok(opened && focused);
});

test("classic Settings loads the driver's own token list without reading installation config", async () => {
  const settings = APP_HTML.slice(APP_HTML.indexOf("function openSettings("), APP_HTML.indexOf("/** Scopes:"));
  const mcp = APP_HTML.slice(APP_HTML.indexOf("function renderMcp()"), APP_HTML.indexOf("function renderChannels()"));
  const wrap = { style: { display: "none" }, addEventListener() {} };
  const servers = { style: { display: "" } };
  const tokens = [{ label: "my editor", mine: true, createdAt: "2026-01-01" }], paths: string[] = [];
  let listed: unknown;
  const open = runInNewContext(settings + mcp + "; openSettings", {
    myRole: "driver", $: () => wrap, document: { getElementById: () => servers },
    showSettingsTab() {}, applyRole() {}, renderStandingGrants() {}, renderMemorySummary() {}, renderMcpSetup() {},
    fetch: async (path: string) => { paths.push(path); return { json: async () => ({ tokens }) }; },
    renderMcpTokens: (value: unknown) => { listed = value; },
  });
  open("mine");
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(wrap.style.display, "flex");
  assert.equal(servers.style.display, "none");
  assert.deepEqual(paths, ["/api/mcp"]);
  assert.equal(listed, tokens);
});

test("classic Automations shows where a message routine replies (INV-1969)", () => {
  const source = APP_HTML.slice(APP_HTML.indexOf("function automationRow("), APP_HTML.indexOf("// The URLs and secrets, by box and slug."));
  const row = runInNewContext(`${source}; automationRow`, { esc: String }) as (entry: object, hooks: object) => string;
  const message = row({ kind: "message", slug: "report", name: "Report", described: "report", schedule: "message" }, {});
  assert.match(message, /replies in the chat that triggered it/);
  assert.doesNotMatch(message, /no chat hears it/);
  assert.match(row({ kind: "schedule", slug: "daily", name: "Daily", described: "daily", schedule: "0 9 * * *" }, {}), /no chat hears it/);
});

test("classic Automations shows each box's webhook under its own routine, and its keys act on that box's record (INV-2785)", () => {
  const source = APP_HTML.slice(APP_HTML.indexOf("function automationGroups("), APP_HTML.indexOf("function refreshAutomations("));
  const page = runInNewContext(`${source}; ({ automationGroups, hookOf, set: rows => { hookRows = rows; } })`, { esc: String }) as {
    automationGroups: (list: object[], rows: object, boxes: object[], home: string) => string; hookOf: (key: string) => object; set: (rows: object) => void;
  };
  const hooks: Record<string, { slug: string; boxId: string; url: string; secret: string; previousUntil?: string }> = {
    "home/daily-report": { slug: "daily-report", boxId: "home", url: "https://x/hooks/h-home", secret: "s-home" },
    "east/daily-report": { slug: "daily-report", boxId: "east", url: "https://x/hooks/h-east", secret: "s-east", previousUntil: "2026-12-22T09:00:00Z" },
  };
  page.set(hooks);
  const routine = { kind: "webhook", slug: "daily-report", name: "Daily report", described: "on call" };
  const html = page.automationGroups([routine, { ...routine, boxId: "east" }], hooks, [{ id: "home", name: "Ada's" }, { id: "east", name: "Bo's" }], "home");
  const [home, east] = html.split("Bo's");
  assert.match(home!, /h-home/); assert.doesNotMatch(home!, /h-east/);
  assert.match(east!, /h-east/); assert.doesNotMatch(east!, /h-home/);
  assert.match(east!, /data-rotate="east\/daily-report"/);
  assert.match(east!, /data-revoke-previous="east\/daily-report"/, "the old secret's grace is read off the hook record");
  assert.doesNotMatch(home!, /data-revoke-previous/);
  assert.deepEqual({ ...page.hookOf("east/daily-report") }, { slug: "daily-report", boxId: "east" }, "rotate and revoke send the box with the slug");
});

test("classic connector setup shows the OAuth callback on its own line", async () => {
  const source = APP_HTML.slice(APP_HTML.indexOf("var connProviders"), APP_HTML.indexOf('$("setconnadd").onclick'));
  const select = { options: [], value: "github" };
  const setup = { textContent: "" };
  const nodes = { setconnprov: select, setconnsetup: setup, setconns: {} };
  const redirectUri = "https://example.test/oauth/callback";
  const providers = [{ id: "github", kind: "authorization_code", title: "GitHub", setup: "Set up GitHub" }];
  const render = runInNewContext(source + "; renderConnectors", {
    $: (id: keyof typeof nodes) => nodes[id], esc: String,
    fetch: async () => ({ json: async () => ({ providers, redirectUri }) }),
  });
  render();
  await new Promise(setImmediate);
  assert.equal(setup.textContent, "Set up GitHub\n" + redirectUri);
});

test("classic Automations blocks a new draft when the computer is offline", () => {
  const source = APP_HTML.slice(APP_HTML.indexOf("var autoCreateOpen"), APP_HTML.indexOf("// Track selected trigger and cron"));
  type Node = { style: { display: string }; textContent: string; innerHTML: string; click?: (e: object) => void; addEventListener: (type: string, fn: (e: object) => void) => void };
  const nodes = new Map<string, Node>();
  const get = (id: string) => {
    if (!nodes.has(id)) nodes.set(id, { style: { display: "" }, textContent: "", innerHTML: "", addEventListener(type, fn) { if (type === "click") this.click = fn; } });
    return nodes.get(id)!;
  };
  const boxState = { connected: false };
  const context = { boxState, $: get, document: { getElementById: get } };
  const render = runInNewContext(source + "; renderAutoComputer", context);
  render();
  assert.equal(get("autonew").style.display, "none");
  assert.equal(get("autocomputer").style.display, "");
  assert.match(get("autocomputer-title").textContent, /Connect a sandbox to create an automation/);
  boxState.connected = true;
  render();
  assert.equal(get("autonew").style.display, "");
  assert.equal(get("autocomputer").style.display, "none");
  // A save refused for want of a computer, then the form closed with its link and opened again (INV-2140).
  const toggle = () => get("autonew").click!({ preventDefault() {} });
  toggle();
  runInNewContext("autoComputerLost = true; renderAutoComputer()", context);
  assert.equal(get("autocomputer").style.display, "", "the failed save says the computer was lost");
  toggle(); toggle();
  assert.equal(get("autocomputer").style.display, "none", "reopened, the form does not carry the last attempt's banner");
});

/** Every `id="…"` the document defines. */
const definedIds = new Set([...APP_HTML.matchAll(/id="([A-Za-z0-9_-]+)"/g)].map(match => match[1]!));

test("unknown provider cache usage cannot display a fabricated cache hit rate", () => {
  assert.match(APP_PAGE("zh"), /if \(\(report\.unmeasured \|\| \[\]\)\.length\) return .*缓存命中：未知/);
  assert.match(APP_HTML, /if \(\(report\.unmeasured \|\| \[\]\)\.length\) return .*Cache hit: unknown/);
  assert.match(APP_HTML, /No cost or cache hit rate shown: provider usage/);
});

/** Ids the script reaches for in a way that throws when the element is absent. */
function referencedIds(): { id: string; how: string }[] {
  const found: { id: string; how: string }[] = [];
  // `$("x").anything` — a property access on the result, which is null when it is missing.
  for (const match of APP_HTML.matchAll(/\$\("([A-Za-z0-9_-]+)"\)\s*\./g)) {
    found.push({ id: match[1]!, how: `$("${match[1]}").…` });
  }
  for (const match of APP_HTML.matchAll(/getElementById\("([A-Za-z0-9_-]+)"\)\s*\./g)) {
    found.push({ id: match[1]!, how: `getElementById("${match[1]}").…` });
  }
  return found;
}

test("every element the script dereferences exists in the document", () => {
  const missing = referencedIds().filter(reference => !definedIds.has(reference.id));
  // Deduplicated so one absent element reports once rather than once per use.
  const names = [...new Set(missing.map(reference => `${reference.how}`))];
  assert.deepEqual(
    names,
    [],
    `the script dereferences elements the page does not contain, which throws at the top ` +
      `level and leaves a blank application:\n  ${names.join("\n  ")}`
  );
});

test("the ids this has already caught are present", () => {
  // Named individually, because the general check above passes vacuously if the parsing
  // ever stops finding references, and this is the feature that was silently lost.
  for (const id of ["setmcpadd", "setmcplabel", "setmcpnew", "setmcptokens", "setvision", "setsummarymodel", "seteffective"]) {
    assert.ok(definedIds.has(id), `${id} is missing from the settings dialog`);
  }
});

test("a round's calls are nested inside it, not laid beside it", () => {
  // The trace is rounds: the agent says what it is about to do, then does it. Rendering
  // those as siblings threw the structure away — six fetches with nothing to say they
  // belonged to the sentence above them — and folding one row did not fold its calls,
  // which is not what folding a node in a tree means.
  //
  // A browser cannot run here, so what this pins is the contract the two paths share:
  // rows are appended to the open round rather than to the chat, and a round has a place
  // to put them.
  assert.match(
    APP_HTML,
    /function stepHost\(\)\s*\{\s*return openStep && openStep\.isConnected \? openStep\.querySelector\("\.kids"\)/,
    "rows must target the open round, falling back to the chat only when none is open"
  );
  assert.match(APP_HTML, /var el = stepHost\(\);/, "collapsedRow must append into the round");
  assert.match(APP_HTML, /class="kids"/, "a round needs a container for its children");
  // The indent and the guide are what make the nesting visible rather than implied.
  assert.match(APP_HTML, /details\.step > \.kids \{ padding: [^}]*18px/, "children are indented");
  assert.match(APP_HTML, /details\.step \{[^}]*border-left/, "the guide line hangs off the parent");
});

test("the answer is not a node in the tree", () => {
  // Nesting the answer would bury the thing the rounds were for. Both paths close the
  // round before rendering prose that no call follows.
  // One renderer (docs/41 §2): prose closes any open work and is pushed as its own item,
  // never nested and never re-filed later.
  assert.match(APP_HTML, /if \(openWork\) \{ openWork\.done = true;[^\n]*\n\s*if \(openAgent\)[^\n]*\n\s*pushItem\(\{ kind: entry\.role === "user" \? "person" : "agent"/, "replay closes work before prose");
  assert.match(APP_HTML, /function closeOpen\(\) \{/, "closing is explicit");
});

test("no backtick reaches the page script", () => {
  // Three separate edits have terminated this template literal by writing a backtick in
  // a comment, twice in CSS and once in prose. It compiles into gibberish or fails to
  // compile, and neither failure names the cause.
  const script = APP_HTML.slice(APP_HTML.indexOf("<script"));
  assert.ok(!script.includes("`"), "a backtick in the page script ends the template early");
});

test("a structured tool argument is summarised, not stringified", () => {
  // SetTodos takes a list of objects, and String() on it rendered
  // "[object Object],[object Object]" in the row — which is what shipped and what a
  // screenshot caught. The row has to be identifiable without being expanded.
  assert.match(APP_HTML, /function describeArg\(value\)/, "structured args need their own reader");
  assert.match(
    APP_HTML,
    /item\.text \|\| item\.title \|\| item\.name/,
    "a list of objects is labelled by what the objects call themselves"
  );
  assert.ok(
    !/return values\.length \? values\[0\] : ""/.test(APP_HTML),
    "the String()-the-first-value fallback is what produced [object Object]"
  );
});

test("a step's heading is not repeated inside its own body", () => {
  // The summary carried the first sentence and the body carried the whole text, so the
  // first sentence appeared twice, directly under itself — which reads as a rendering
  // fault rather than as a heading and its detail.
  assert.match(APP_HTML, /function restAfter\(text, head\)/);
  assert.match(APP_HTML, /var rest = restAfter\(text, head\);/, "the body gets the rest only");
});

test("folding is offered per turn as well as per step", () => {
  // Two different wishes: put this piece of work away, and fold everything on the page.
  // The page-level link existed in the pane header and nobody found it, so the per-turn
  // control lives where the steps are.
  assert.match(APP_HTML, /function stepGroupBar\(\)/);
  assert.match(APP_HTML, /class="foldgroup"/);
  assert.match(APP_HTML, /group\.appendChild\(step\)/, "steps belong to their turn's group");
});

test("a control that says hide leaves nothing on screen to read", () => {
  // It shipped saying "hide 11 steps" and collapsing eleven rows that all stayed visible,
  // which is a label describing something other than what it does. A screenshot of the
  // running page is what caught it; this is what keeps it caught.
  assert.match(
    APP_HTML,
    /\.steps\.shut > details\.step \{ display: none; \}/,
    "a shut group renders as its one line, not as its collapsed children"
  );
  assert.match(
    APP_HTML,
    /group\.classList\.toggle\("shut"\)/,
    "the per-turn control hides the group rather than collapsing each step"
  );
  assert.ok(
    !/for \(var i = 0; i < panels\.length; i\+\+\) panels\[i\]\.open = !shut;/.test(APP_HTML),
    "reopening must give back the view the reader left, so per-step state is not overwritten"
  );
});

test("the page-wide control and the per-turn control mean the same thing", () => {
  // Two links both labelled some form of "fold" that did different things is worse than
  // either alone: the header one collapsed bodies while the group one claimed to hide.
  assert.match(APP_HTML, /works\[b\]\.open = !folded/, "folding the page is folding every work item");
  assert.match(
    APP_HTML,
    /det\.open = item\.open !== undefined \? item\.open : !folded/,
    "work that starts while the page is folded arrives folded"
  );
});

test("every CSS content escape is what a browser will accept", () => {
  // Shipped twice broken. The template literal halves backslashes, so a rule written with
  // one too many reaches the browser as an escaped backslash and the chevron is drawn as
  // the literal text \25b8 in front of every heading. Reasoning about the layers got it
  // wrong in both directions; this asserts the bytes that actually ship.
  const values = [...APP_HTML.matchAll(/content: "([^"]*)"/g)].map(match => match[1]!);
  assert.ok(values.length > 0, "the check must be looking at something");
  const wrong = values.filter(value => !/^\\[0-9a-f]{4}$/.test(value));
  assert.deepEqual(wrong, [], "a CSS unicode escape is one backslash and four hex digits");
});

test("desktop context stays discoverable and opens the desktop tab", () => {
  assert.match(APP_HTML, /<a href="#" id="desktoptitle"><\/a>/);
  assert.match(APP_HTML, /"desktoptitle"\)\.title = desktopLabel \+ " — open Desktop tab"/);
  assert.match(APP_HTML, /getElementById\("desktoptitle"\)\.addEventListener\("click", function \(e\) \{ e\.preventDefault\(\); showTab\("desktop"\); \}\)/);
  assert.match(APP_HTML, /badge\.textContent = box\.access === "shared" \? t\("ui\.access\.shared"\)/, "the shared-box badge must not inherit a potentially long group name");
  assert.match(APP_HTML, /badge\.title = \(box\.group \? box\.group/, "the full group must remain available on hover");
});

test("long waiting lists scroll within Tasks instead of overlapping Activity", () => {
  assert.match(APP_HTML, /\.attention-body\{max-height:28vh;overflow:auto/);
  assert.match(APP_HTML, /<details id="attention"[^>]*>\s*<summary>/);
  assert.match(APP_HTML, /<details id="activity-panel"[^>]*>\s*<summary>/);
  assert.match(APP_HTML, /<div id="taskreading" class="scroll task-reading"><div id="tasklist" title="[^"]+"><\/div>/); // titled since INV-1647: the board, under the waiting list
});

test("the feed renders the plain-language phrase and falls back to the tool name (INV-783)", () => {
  // A browser cannot run here, so the page's activityLine is lifted out and run with the
  // helpers it reaches for stubbed: the contract is "phrase in the reader's language when
  // present, `→ tool` when not", and an event stored before phrases existed must still draw.
  const source = /function activityLine\(e\) \{[\s\S]*?\n\}/.exec(APP_HTML)?.[0];
  assert.ok(source, "activityLine is on the page");
  const activityLine = new Function(
    "who",
    "esc",
    "nameOf",
    "MSG_LOCALE",
    `${source}; return activityLine;`
  )(
    (name: string) => `<b>${name}</b>`,
    (text: string) => String(text).replace(/</g, "&lt;"),
    (id: string) => id,
    "zh"
  ) as (event: Record<string, unknown>) => { html: string; cls: string } | null;

  const phrased = activityLine({
    type: "tool_start",
    agentName: "Ada",
    tool: "bash",
    input: { command: "python batch.py --token secret" },
    phrase: { en: "running a command (python)", zh: "运行命令(python)" },
  });
  assert.equal(phrased?.html, "<b>Ada</b> 运行命令(python)");
  assert.ok(!phrased?.html.includes("secret"));

  const bare = activityLine({ type: "tool_start", agentName: "Ada", tool: "bash", input: { command: "ls" } });
  assert.equal(bare?.html, "<b>Ada</b> &rarr; bash");

  // A phrase without the page's language falls to English rather than to nothing.
  const enOnly = activityLine({ type: "tool_start", agentName: "Ada", tool: "x", phrase: { en: "using x" } });
  assert.equal(enOnly?.html, "<b>Ada</b> using x");
});

test("the setup card grades the model key first, and first run has one save button (INV-857)", () => {
  // The welcome note promises "a provider with a key" — the card has to ask for it too,
  // before an agent dies on its first word pages away from the cause.
  assert.match(APP_HTML, /done: s\.key/);
  assert.match(APP_HTML, /ui\.setup\.key/);
  assert.match(APP_HTML, /ui\.setup\.keyWhy/);
  assert.match(APP_HTML, /ui\.setup\.keyAct/);
  // First run shows Save & restart only; plain Save comes back once onboarded.
  assert.match(APP_HTML, /\$\("setsave"\)\.style\.display = "none"/);
  assert.match(APP_HTML, /\$\("setsave"\)\.style\.display = ""/);
});

test("the box image override is settable from the page (INV-856)", () => {
  // A Finder-launched app has no environment to set AGENTBOX_IMAGE in, so the mirror
  // needs its own input, its load line, and a place in the save body.
  assert.match(APP_HTML, /id="setboximage"/);
  assert.match(APP_HTML, /data\.config && data\.config\.boxImage/);
  assert.match(APP_HTML, /setboximage"\)\.value\.trim\(\)/);
});

test("the box section can say what is actually wrong with Docker (INV-855)", () => {
  // Three environment states, each with its own sentence. The no-binary one carries the
  // download links, because a fresh machine's next step is installing Docker Desktop or
  // OrbStack — not reading `docker version`.
  assert.match(APP_HTML, /dockerState\.state === "no-binary"/);
  assert.match(APP_HTML, /dockerState\.state === "no-engine"/);
  assert.match(APP_HTML, /ui\.box\.dockerMissing/);
  assert.match(APP_HTML, /ui\.box\.dockerStopped/);
  assert.match(APP_HTML, /https:\/\/www\.docker\.com\/products\/docker-desktop\//);
  assert.match(APP_HTML, /https:\/\/orbstack\.dev\//);
  // The welcome note names the prerequisite before the first click, not after a failure.
  assert.match(APP_HTML, /Docker Desktop or OrbStack must be installed/);
});


test("selecting an agent and refreshing hidden panes do not open desktops", () => {
  const elements = new Map<string, { style: Record<string, string>; attrs: Map<string, string>; [key: string]: unknown }>();
  const element = (id: string) => {
    if (!elements.has(id)) {
      const attrs = new Map<string, string>();
      elements.set(id, { style: {}, attrs, getAttribute: (key: string) => attrs.get(key),
        setAttribute: (key: string, value: string) => attrs.set(key, value), removeAttribute: (key: string) => attrs.delete(key) });
    }
    return elements.get(id)!;
  };
  const source = APP_HTML.slice(APP_HTML.indexOf("var openedDesktops ="), APP_HTML.indexOf('$("vnc").onload'));
  assert.ok(source.length > 0);
  const context = { $: element, current: "a", agents: [
    { id: "a", name: "Ada", displayIndex: 1, desktopUrl: "/desktop/1/vnc.html?autoconnect=1" },
    { id: "b", name: "Bea", displayIndex: 2, desktopUrl: "/desktop/2/vnc.html?autoconnect=1" },
  ], boxesSeen: [] };
  runInNewContext(`${source}; showDesktop("a");`, context);
  assert.equal(element("vnc").attrs.has("src"), false);
  (element("opendesktop").onclick as () => void)();
  assert.match(element("vnc").attrs.get("src")!, /desktop\/1/);
  runInNewContext('showDesktop("b")', context);
  assert.equal(element("vnc").attrs.has("src"), false, "selecting another agent does not prewarm it");
  element("desktopview").style.display = "none";
  runInNewContext('showDesktop("a")', context);
  assert.equal(element("vnc").attrs.has("src"), false, "hidden desktop pane releases its viewing connection");
});

test("resource status distinguishes unavailable, dormant and retained desktops without inventing memory", () => {
  const source = APP_HTML.slice(APP_HTML.indexOf("function renderDesktopResources(box)"), APP_HTML.indexOf('\ndocument.addEventListener("click", function (event)', APP_HTML.indexOf("function renderDesktopResources(box)")));
  const context = { agents: [], myRole: "viewer", esc: (value: unknown) => String(value).replaceAll("<", "&lt;") };
  const unavailable = runInNewContext(`${source}; renderDesktopResources({})`, context);
  assert.match(unavailable, /unavailable/);
  assert.doesNotMatch(unavailable, /MiB/);
  const rendered = runInNewContext(`${source}; renderDesktopResources({resources:{idle_ms:900000,starts:2,reclaims:1,desktops:[{index:2,state:"dormant"},{index:3,state:"ready",retained_reason:"<unknown>"},{index:4,state:"failed"}]}})`, context);
  assert.match(rendered, /1 running · 1 retained/);
  assert.match(rendered, /dormant/);
  assert.match(rendered, /1 failed \(process state unknown\)/);
  assert.match(rendered, /&lt;unknown>/);
  assert.doesNotMatch(rendered, /data-pin-agent|MiB/);
});

test("the Secrets form can say where a secret may be typed, and the list says so back (INV-967)", () => {
  // browser_fill_secret refuses a secret with no sites; before this the only way to add them was
  // the admin API, and the refusal pointed at a tab that did not exist.
  assert.match(APP_HTML, /<a href="#" class="tab" data-settab="team">Team<\/a>/);
  assert.match(APP_HTML, /id="setsecsites"/);
  assert.match(APP_HTML, /domains: sites/);
  assert.match(APP_HTML, /not fillable in a browser \(no sites\)/);
  assert.doesNotMatch(APP_HTML, /Settings → Vault/);
});

test("a card the agent composed is one item per surface, loaded lazily, and a press is one action line (docs/79)", () => {
  // The bundle is not in the page's <script> tags: most threads show no card, and it is as big as markdown-it.
  assert.doesNotMatch(APP_HTML, /<script src="\/vendor\/a2ui\.js">/);
  assert.match(APP_HTML, /script\.src = "\/vendor\/a2ui\.js"/);
  // The same surface id updates in place rather than stacking.
  assert.match(APP_HTML, /var item = surfaces\.get\(e\.surfaceId\);/);
  assert.match(APP_HTML, /if \(e\.type === "surface"\) \{\s*if \(!inView\(e\)\) return;/);
  // The replay and the live stream draw through the same function, and a refused call draws nothing.
  assert.match(APP_HTML, /if \(c\.surface && !c\.isError\) drawn\.push\(c\.surface\);/);
  assert.equal((APP_HTML.match(/showSurface\(\{/g) ?? []).length, 2, "replay and live both call showSurface");
  // The action line is the host's format (show-ui-catalog.ts actionText), byte for byte.
  assert.match(APP_HTML, /'\[Action "' \+ action\.name \+ '" on card ' \+ item\.surfaceId \+ context \+ "\]"/);
  assert.match(APP_HTML, /\.surface \{ border: 1px solid var\(--border-strong\)/);
});

test("a card press always has a line to land on, and the same press again within the window sends nothing (INV-1275)", () => {
  // The feedback element is never removed: the first press writes into it.
  assert.doesNotMatch(APP_HTML, /else sdone\.remove\(\);/);
  assert.match(APP_HTML, /var SURFACE_PRESS_WINDOW_MS = 5000;/);
  assert.match(APP_HTML, /item\.lastSent\.text === text && now - item\.lastSent\.at < SURFACE_PRESS_WINDOW_MS/);
  // A repeat inside the window returns before the fetch.
  const body = APP_HTML.slice(APP_HTML.indexOf("function sendSurfaceAction"), APP_HTML.indexOf("function pushItem"));
  assert.ok(body.indexOf("already sent") < body.indexOf('fetch("/api/prompt"'), "the repeat check comes before the send");
});

test("a work path in a reply becomes a link under the box's own work directory, as /api/files names it (INV-1737)", async () => {
  // The page's linkifyWorkPaths, lifted out with the one call it makes stubbed: on a host box the
  // agent writes `<work>/x.md`, and only the image's `/home/box/work/...` used to become a link.
  const source = /function linkifyWorkPaths\(html\) \{[\s\S]*?\n\}/.exec(APP_HTML)?.[0];
  assert.ok(source, "linkifyWorkPaths is on the page");
  const work = "/Users/ada/lumen.box", asked: string[] = [];
  const fetchStub = (url: string) => { asked.push(url); return Promise.resolve({ json: () => Promise.resolve({ root: work }) }); };
  const linkify = new Function("fetch", `var filesRoot = "", filesRootAsked = false; ${source}; return linkifyWorkPaths;`)(fetchStub) as (html: string) => string;
  const reply = `<p>wrote ${work}/x.md, and /home/box/work/y.md and /Users/ada/lumenXbox/z.md</p>`;
  const before = linkify(reply);
  assert.match(before, /<a href="\/api\/file\?path=%2Fhome%2Fbox%2Fwork%2Fy\.md"/, "the image's until the page knows the box");
  await new Promise(resolve => setImmediate(resolve));
  const after = linkify(reply);
  assert.ok(after.includes(`<a href="/api/file?path=${encodeURIComponent(`${work}/x.md`)}" target="_blank" rel="noopener">${work}/x.md</a>,`), after);
  assert.equal((after.match(/<a /g) ?? []).length, 1, "the image's path and a look-alike sibling are not this box's files");
  assert.deepEqual(asked, ["/api/files"], "asked once");
});
