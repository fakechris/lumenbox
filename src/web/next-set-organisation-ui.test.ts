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
import { NEXT_SET_ORGANISATION_CSS, NEXT_SET_ORGANISATION_JS } from "./next-set-organisation-ui.ts";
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
    ...context, settingsPanes: () => ["boxes", "audit", "topology"],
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

test("the organisation hub is admin-only and its links open the existing panes and team sections", async () => {
  const admin = page("admin", emptyTokens, emptyAudit);
  let view = admin.draw();
  await admin.settle();
  view = admin.draw();

  assert.ok(view.all().some(node => node.tag === "a" && node.href === "/admin"));
  for (const title of ["ui.org.admin.people", "ui.org.admin.skills", "ui.org.admin.tokens", "ui.org.admin.boxes", "ui.org.admin.audit"]) {
    assert.ok(view.text().includes(tr(title, "en")));
  }
  view.button(tr("ui.org.openChannels", "en")).handlers.get("click")!();
  assert.equal(admin.opened.pop(), "doors/chat");
  view.button(tr("ui.org.admin.people", "en")).handlers.get("click")!();
  assert.deepEqual(admin.opened, ["team"]);
  assert.equal(vm.runInContext("organisationPendingTarget", admin.context), "org-admin-people");
  const target = new Node("section"); target.id = "org-admin-people"; view.appendChild(target);
  vm.runInContext("focusOrganisationTarget(view)", admin.context);
  assert.equal(target.scrolled, true);
  assert.equal(target.focused, true);

  for (const [title, pane, targetId] of [
    ["ui.org.admin.boxes", "topology", "org-access"],
    ["ui.org.admin.audit", "audit", "org-admin-audit"],
  ] as const) {
    view.button(tr(title, "en")).handlers.get("click")!();
    assert.equal(admin.opened[admin.opened.length - 1], pane);
    assert.equal(vm.runInContext("organisationPendingTarget", admin.context), targetId);
  }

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

test("the security overview reads public token metadata and API-shaped audit rows", async () => {
  const auditRows = Array.from({ length: 5 }, (_, index) => ({
    key: "admin:" + index, ledger: "admin", by: index === 4 ? "synthetic-admin-fallback" : "synthetic-admin",
    byName: index === 4 ? undefined : "Synthetic actor " + (index + 1),
    person: "synthetic-person", personName: "Synthetic person", subject: "Synthetic subject " + (index + 1),
    act: "people.role", phase: index === 0 ? "requested" : index === 1 ? "completed" : undefined, at: "2026-12-01T12:00:00Z",
  }));
  const admin = page("admin", {
    tokens: [{
      id: "synthetic-token-id", kind: "service", principalId: "synthetic-admin", label: "Synthetic monitor",
      mine: true, scopes: ["agents:read"], createdAt: "2026-11-01T12:00:00Z", expiresAt: "2099-01-01T00:00:00Z",
      view: { allAgents: true, agentIds: [], allWork: true, workIds: [], conversationText: false },
    }], scopes: ["agents:read"], serviceScopes: ["agents:read"], maxDays: 365,
  }, { rows: auditRows, kinds: ["people"] });
  const overview = admin.draw();
  assert.ok(overview.all().some(node => node.classes.has("org-security")));
  await admin.settle();
  const rendered = admin.draw().text();

  assert.deepEqual(admin.reads, ["/api/client-tokens", "/api/audit?limit=5"]);
  assert.match(rendered, /Requested/);
  assert.match(rendered, /Completed/);
  assert.match(rendered, /Synthetic monitor/);
  assert.match(rendered, /Synthetic actor 4/);
  assert.match(rendered, /Synthetic subject 5/);
  assert.match(rendered, /synthetic-admin-fallback/);
  assert.doesNotMatch(rendered, /synthetic-token-id|secretHash|token value/i);
  assert.ok(rendered.includes(vm.runInContext('auditActWords("people.role")', admin.context)));
  assert.ok(rendered.includes(tr("ui.next.apitok.view.allAgents", "en")));
  assert.ok(rendered.includes(tr("ui.next.apitok.view.allWork", "en")));
  assert.match(rendered, /Never used/i);

  const refresh = admin.draw().button(tr("ui.org.security.refresh", "en"));
  refresh.handlers.get("click")!();
  await admin.settle();
  assert.equal(admin.reads.length, 4, "Refresh performs only the same two read-only requests again");

  admin.context.settings.me = { id: "admin-b", name: "Another synthetic admin", role: "admin" };
  const switched = admin.draw();
  assert.doesNotMatch(switched.text(), /Synthetic monitor|Synthetic actor/);
  assert.match(switched.text(), /Loading the security overview/);
  await admin.settle();
  assert.equal(admin.reads.length, 6, "a changed identity discards the old view and reloads it");
});

test("the overview read again is drawn when it is answered, with Settings opened on this pane by choice or with no pane chosen (INV-3884)", async () => {
  for (const pane of ["organisation", ""]) {
    const admin = page("admin", emptyTokens, emptyAudit);
    admin.context.settings.pane = pane;
    admin.draw(); await admin.settle();
    const before = admin.draws.count;
    vm.runInContext("retryOrganisationSecurity()", admin.context); await admin.settle();
    assert.ok(admin.draws.count >= before + 2, `pane ${JSON.stringify(pane)}: drawn when asked and again when answered`);
    assert.ok(!admin.draw().all().some(n => n.textContent === t("ui.org.security.loading")), `pane ${JSON.stringify(pane)}: no longer loading`);
  }
  // Another pane chosen meanwhile: its answer draws nothing over that pane.
  const away = page("admin", emptyTokens, emptyAudit);
  away.draw(); await away.settle();
  vm.runInContext("retryOrganisationSecurity()", away.context);
  const asked = away.draws.count;
  away.context.settings.pane = "audit"; await away.settle();
  assert.equal(away.draws.count, asked);
});

test("empty, failed, and signed-out overview reads have distinct retry and sign-in actions", async () => {
  const empty = page("admin", emptyTokens, emptyAudit);
  empty.draw();
  await empty.settle();
  const emptyText = empty.draw().text();
  assert.match(emptyText, /No organisation tokens/);
  assert.match(emptyText, /No audit entries/);
  const refresh = empty.draw().button(tr("ui.org.security.refresh", "en"));
  refresh.handlers.get("click")!();
  await empty.settle();
  assert.equal(empty.reads.length, 4);

  const forbiddenError = Object.assign(new Error("Forbidden"), { status: 403, data: { code: "not-authorized", error: "Forbidden" } });
  const failed = page("admin", forbiddenError, new Error("offline"));
  failed.draw();
  await failed.settle();
  const failedView = failed.draw();
  assert.match(failedView.text(), /could not be loaded/i);
  assert.ok(failedView.button(tr("ui.org.security.retry", "en")));
  assert.equal(failedView.all().some(node => node.tag === "a"), false);

  const expiredSession = Object.assign(new Error("Not signed in"), { status: 401, data: { code: "not-signed-in", error: "Not signed in" } });
  const signedOut = page("admin", expiredSession, expiredSession);
  signedOut.draw();
  await signedOut.settle();
  const signedOutView = signedOut.draw();
  assert.match(signedOutView.text(), /sign-in has expired/i);
  assert.equal(signedOutView.all().find(node => node.tag === "a")?.href, "/login");
  assert.equal(signedOutView.all().some(node => node.tag === "button" && node.text().includes("Retry")), false);
});

test("the new organisation labels have Chinese and English wording", () => {
  assert.equal(tr("ui.org.admin.title", "zh"), "组织管理");
  assert.equal(tr("ui.org.security.title", "en"), "Security overview");
  assert.match(NEXT_SET_ORGANISATION_CSS, /\.org-security \.fact \{[^}]*flex-direction: column/);
  assert.match(NEXT_SET_ORGANISATION_CSS, /\.org-security \.fact > \.title, \.org-security \.fact > \.why \{[^}]*overflow-wrap: anywhere/);
  assert.match(NEXT_SET_ORGANISATION_CSS, /@media \(max-width: 560px\)/);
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
