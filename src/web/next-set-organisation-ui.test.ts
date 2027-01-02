import assert from "node:assert/strict";
import { test } from "node:test";
import vm from "node:vm";
import { tr } from "../i18n/messages.ts";
import { pageFunctions } from "./testing/first-screen-page.ts";
import { NEXT_SET_TOPOLOGY_JS } from "./next-set-topology-ui.ts";
import { NEXT_SET_AUDIT_JS } from "./next-set-audit-ui.ts";
import { NEXT_SET_BOXES_JS } from "./next-set-boxes-ui.ts";
import { NEXT_SET_CLIENT_TOKENS_JS } from "./next-set-client-tokens-ui.ts";
import { NEXT_SET_PHONES_JS } from "./next-set-phones-ui.ts";
import { NEXT_SET_ORGANISATION_JS } from "./next-set-organisation-ui.ts";
import { PAGE_READ_JS } from "./page-read.ts";

class Node {
  dataset: Record<string, string> = {};
  children: Node[] = [];
  get childNodes() { return this.children; }
  handlers = new Map<string, () => void>();
  attributes = new Map<string, string>();
  classes = new Set<string>();
  classList = { add: (name: string) => { this.classes.add(name); } };
  id = "";
  href = "";
  scrolled = false;
  focused = false;
  constructor(readonly tag: string, readonly cls = "", public textContent = "") { this.classes = new Set(cls.split(/\s+/).filter(Boolean)); }
  appendChild(child: Node) { this.children.push(child); }
  addEventListener(name: string, run: () => void) { this.handlers.set(name, run); }
  setAttribute(name: string, value: string) { this.attributes.set(name, value); }
  all(): Node[] { return [this, ...this.children.flatMap(child => child.all())]; }
  text(): string { return this.all().map(node => node.textContent).join(" "); }
  button(words: string): Node {
    const found = this.all().find(node => node.tag === "button" && node.text().includes(words));
    assert.ok(found, `a button "${words}"`);
    return found;
  }
  querySelector(selector: string): Node | null { return this.all().find(node => "#" + node.id === selector) || null; }
  scrollIntoView() { this.scrolled = true; }
  focus() { this.focused = true; activeElement = this; }
}

let activeElement: Node | null = null;
const t = (key: string, args?: Record<string, unknown>) => tr(key, "en", args as Record<string, string>);
const emptyTokens = { tokens: [], scopes: [], serviceScopes: [], maxDays: 365 };
const emptyAudit = { rows: [], kinds: [] };

function page(role: "admin" | "driver" | "viewer", tokenResponse: unknown, auditResponse: unknown, organisation = true) {
  const draws = { count: 0 };
  const reads: string[] = [], opened: string[] = [], documentListeners = new Map<string, ((event: { target: Node }) => void)[]>();
  const document = { body: new Node("body"), addEventListener(name: string, handler: (event: { target: Node }) => void) {
    documentListeners.set(name, [...(documentListeners.get(name) || []), handler]);
  } };
  activeElement = document.body;
  const answer = (path: string): Promise<unknown> => {
    reads.push(path);
    const response = path === "/api/client-tokens" ? tokenResponse : path === "/api/audit?limit=5" ? auditResponse : new Error("unexpected request");
    return response instanceof Error ? Promise.reject(response) : Promise.resolve(response);
  };
  const context = vm.createContext({
    el: (tag: string, cls?: string, words?: string) => new Node(tag, cls, words ?? ""),
    t,
    getJson: answer,
    canOperateInstallation: () => role === "admin",
    isOrganisation: () => organisation,
    openPhoneCode: () => {},
    openSettingsPane: (pane: string, tab?: string) => opened.push(tab ? pane + "/" + tab : pane),
    settings: { pane: "organisation", me: { id: "admin-a", name: "Synthetic admin", role }, setup: { edition: organisation ? "organisation" : "personal" } },
    document,
    next: { view: "settings" },
    doors: { data: { records: [], channels: [], publicUrl: "" }, error: "" },
    directory: { data: {} },
    directoryBlock: () => null,
    publicUrlBlock: () => new Node("div"),
    render() { draws.count++; },
    // As next-settings-ui.ts has it: the pane chosen, or the first.
    settingsShown: () => context.settings.pane || "organisation",
  });
  vm.runInContext(PAGE_READ_JS + "\n" + NEXT_SET_TOPOLOGY_JS + "\n" + NEXT_SET_PHONES_JS + "\n" + NEXT_SET_CLIENT_TOKENS_JS + "\n" + NEXT_SET_BOXES_JS + "\n" + NEXT_SET_AUDIT_JS + "\n" + NEXT_SET_ORGANISATION_JS, context);
  const { renderSettings } = pageFunctions(["renderSettings", "settingsShown"], {
    ...context, settingsPaneAbout: String, settingsPanes: () => ["boxes", "audit", "topology"],
    $: () => ({ content: { cloneNode: () => new Node("div") } }),
    renderSettingsPaneContent: (stage: Node, key: string) => {
      const panes = { boxes: context.renderBoxesPane, audit: context.renderAuditPane, topology: context.renderTopologyPane };
      panes[key as keyof typeof panes](stage);
    },
  });
  const draw = () => {
    const view = new Node("main");
    context.view = view;
    vm.runInContext("renderOrganisationPane(view)", context);
    return view;
  };
  const settle = () => new Promise(resolve => setImmediate(resolve));
  return { reads, opened, draw, draws, renderSettings: renderSettings!, settle, context, document, documentListeners };
}

test("a device list needing a person directs the operator to setup and recovers after sign-in", async () => {
  const { context, settle } = page("admin", emptyTokens, emptyAudit);
  context.settings.setup.bootstrapPending = true;
  context.getJson = async () => { throw Object.assign(new Error("sign in"), { data: { code: "token-needs-person" } }); };
  context.loadPhones();
  await settle();
  const refused = context.phonesBlock() as Node;
  assert.ok(refused.all().some(n => n.href === "/bootstrap"));
  assert.ok(!refused.text().includes(t("ui.next.mine.connectPhone")));
  context.getJson = async () => ({ devices: [] });
  context.loadPhones();
  await settle();
  const ready = context.phonesBlock() as Node;
  assert.ok(!ready.all().some(n => n.href === "/bootstrap"));
  assert.ok(ready.text().includes(t("ui.next.mine.connectPhone")));
});

test("the enrolment editor is admin-only and no longer nests a second admin navigation", async () => {
  const admin = page("admin", emptyTokens, emptyAudit);
  let view = admin.draw();
  await admin.settle();
  view = admin.draw();

  assert.ok(!view.all().some(node => node.tag === "a" && node.href === "/admin"));
  assert.match(view.text(), new RegExp(tr("ui.org.activate", "en")));
  assert.deepEqual(admin.reads, [], "no second copy of the tokens or the audit is read for this page");
  assert.ok(!view.text().includes(tr("ui.org.admin.skills", "en")));

  for (const role of ["driver", "viewer"] as const) {
    const member = page(role, emptyTokens, emptyAudit);
    assert.equal(member.draw().text(), "");
    await member.settle();
    assert.deepEqual(member.reads, []);
  }
  const personal = page("admin", emptyTokens, emptyAudit, false);
  assert.equal(personal.draw().text(), "");
  await personal.settle();
  assert.deepEqual(personal.reads, []);
});

test("organisation shortcuts restore focus after async Team, Boxes, and Audit rerenders until the user acts", async () => {
  const admin = page("admin", emptyTokens, emptyAudit);
  vm.runInContext('organisationPendingTarget = "org-admin-people"', admin.context);
  const firstView = new Node("main"), firstTarget = new Node("section");
  firstTarget.id = "org-admin-people"; firstView.appendChild(firstTarget); admin.context.view = firstView;
  vm.runInContext("focusOrganisationTarget(view)", admin.context);
  assert.equal(activeElement, firstTarget);

  activeElement = admin.document.body;
  await admin.settle();
  const loadedView = new Node("main"), loadedTarget = new Node("section");
  loadedTarget.id = "org-admin-people"; loadedView.appendChild(loadedTarget); admin.context.view = loadedView;
  vm.runInContext("focusOrganisationTarget(view)", admin.context);
  assert.equal(activeElement, loadedTarget, "async Team redraw restores focus from BODY");

  for (const [pane, targetId] of [
    ["boxes", "org-admin-boxes"],
    ["audit", "org-admin-audit"],
  ] as const) {
    vm.runInContext(`openOrganisationTarget("${pane}", "${targetId}")`, admin.context);
    const pendingView = new Node("main"); admin.context.view = pendingView;
    if (pane === "boxes") {
      admin.context.boxSet.config = null;
      admin.context.loadBoxSet = () => {};
    } else {
      admin.context.auditView.rows = [];
    }
    admin.context.settings.pane = pane;
    admin.renderSettings(pendingView);
    const pendingTarget = pendingView.querySelector("#" + targetId);
    assert.ok(pendingTarget);
    assert.equal(activeElement, pendingTarget, `${pane} shortcut focuses its destination`);

    activeElement = admin.document.body;
    const loadedView = new Node("main"); admin.context.view = loadedView;
    if (pane === "boxes") {
      admin.context.boxSet.config = {};
      admin.context.boxSet.list = { backend: "kubernetes" };
      for (const name of ["strandedBlock", "clusterBlock", "attachBlock", "quotaBlock", "browserSitesBlock", "nodesBlock", "diagnosticsBlock"]) {
        admin.context[name] = () => new Node("section");
      }
    }
    admin.renderSettings(loadedView);
    const loadedTarget = loadedView.querySelector("#" + targetId);
    assert.ok(loadedTarget);
    assert.equal(activeElement, loadedTarget, `async ${pane} redraw restores focus from BODY`);
  }

  for (const handler of admin.documentListeners.get("pointerdown") || []) handler({ target: admin.document.body });
  activeElement = admin.document.body;
  const laterView = new Node("main"), laterTarget = new Node("section");
  laterTarget.id = "org-admin-people"; laterView.appendChild(laterTarget); admin.context.view = laterView;
  vm.runInContext("focusOrganisationTarget(view)", admin.context);
  assert.equal(activeElement, admin.document.body, "ordinary interaction ends the handoff");
});

test("the access shortcut starts at all sandboxes once and leaves subsequent filters and pivots alone", () => {
  const admin = page("admin", emptyTokens, emptyAudit);
  const ctx = admin.context;
  ctx.settings.pane = "topology";
  ctx.topoUi.sandboxFilter = "team";
  ctx.topoUi.loading = true;
  ctx.openOrganisationTarget("topology", "org-access");
  admin.renderSettings(new Node("main"));
  ctx.topoUi.loading = false;
  ctx.topoUi.data = { sandboxes: [{ id: "studio", kind: "team" }] };
  const draw = () => { const view = new Node("main"); admin.renderSettings(view); return view; };
  const view = draw();
  assert.equal(activeElement, view.querySelector("#org-access"));
  assert.match(view.text(), /studio/);
  assert.equal(ctx.topoUi.sandboxFilter, "all");
  const select = view.button(t("ui.next.topo.filter.personal"));
  for (const handler of admin.documentListeners.get("click") || []) handler({ target: select });
  select.handlers.get("click")!();
  assert.equal(ctx.organisationPendingTarget, "");
  const filtered = draw();
  assert.doesNotMatch(filtered.text(), /studio/);
  filtered.button(t("ui.next.topo.pivot.machines")).handlers.get("click")!();
  assert.equal(draw().button(t("ui.next.topo.pivot.machines")).attributes.get("aria-pressed"), "true");
  ctx.openOrganisationTarget("topology", "org-access");
  assert.match(draw().text(), /studio/);
});
