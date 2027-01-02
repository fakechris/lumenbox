import { NEXT_COMPOSER_JS } from "./next-composer-ui.ts";
import { SETTINGS_READ_JS } from "./pane-poll-ui.ts";
import { NEXT_SET_DIRECTORY_JS } from "./next-set-directory-ui.ts";
import { NEXT_SET_CHAT_CHANNELS_JS } from "./next-set-chat-channels-ui.ts";
import { NEXT_SET_SHARED_CATALOG_JS } from "./next-set-shared-catalog-ui.ts";
import { NEXT_SET_ORG_CONNECTORS_JS } from "./next-set-org-connectors-ui.ts";
import { NEXT_SET_CONNECTORS_JS } from "./next-set-connectors-ui.ts";
/**
 * Regression tests for Settings → Team, Audit, Guests and Supervision refactored onto docs/138:
 *   1. Team renders sub-tabs, auto-routes org-admin deep links, surfaces read errors and links secrets to Secure store.
 *   2. Audit puts the export strip above the timeline, uses .event-row, shows honest paging and wraps sandbox commands.
 *   3. Guests renders sub-tabs, surfaces audit errors instead of hiding the block and pages past 60 rows honestly.
 *   4. Supervision hides the sub-tab bar for drivers, replaces the buried fold with sub-tabs for admins, surfaces permission
 *      read failures without fake 0 counts, and moves calibration into its own sub-tab.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import vm from "node:vm";
import { tr } from "../i18n/messages.ts";
import { NEXT_SET_TEAM_JS } from "./next-set-team-ui.ts";
import { NEXT_SET_AUDIT_JS } from "./next-set-audit-ui.ts";
import { NEXT_ACTIVITY_JS } from "./next-activity-ui.ts";
import { NEXT_AGENT_CONFIG_JS } from "./next-agent-config-ui.ts";
import { NEXT_SET_GUESTS_JS } from "./next-set-guests-ui.ts";
import { PAGE_READ_JS } from "./page-read.ts";
import { pageFunctions } from "./testing/first-screen-page.ts";
import { NEXT_SET_ORG_SKILLS_JS } from "./next-set-org-skills-ui.ts";
import { NEXT_SET_PHONES_JS } from "./next-set-phones-ui.ts";
import { NEXT_SHELF_JS } from "./next-shelf-ui.ts";
import { NEXT_COMMENTS_JS } from "./next-comments-ui.ts";
import { NEXT_MANAGE_JS } from "./next-manage-ui.ts";
import { NEXT_TEACH_JS } from "./next-teach-ui.ts";
import { NEXT_REMINDER_JS } from "./next-reminder-ui.ts";
import { NEXT_SET_SIGN_INS_JS } from "./next-set-sign-ins-ui.ts";
import { NEXT_EVENTS_JS } from "./next-events-ui.ts";
import { NEXT_SYSTEM_JS } from "./next-system-ui.ts";
import { NEXT_SET_THIS_COMPUTER_JS } from "./next-set-this-computer-ui.ts";
import { NEXT_SET_CLIENT_TOKENS_JS } from "./next-set-client-tokens-ui.ts";
import { NEXT_STOP_WORK_JS } from "./next-stop-work-ui.ts";
import { NEXT_MANAGE_OPERATION_JS } from "./next-manage-operation-ui.ts";
import { NEXT_HISTORY_SEARCH_JS } from "./next-history-search-ui.ts";
import { NEXT_SPEND_JS } from "./next-spend-ui.ts";
import { NEXT_HEALTH_JS } from "./next-health-ui.ts";
import { NEXT_AUTO_HOOKS_JS } from "./next-auto-hooks-ui.ts";
import { ROUTINE_CHAT_JS } from "./next-routine-chat-ui.ts";
import { NEXT_SET_HELP_HOOK_JS } from "./next-set-help-hook-ui.ts";
import { NEXT_SET_LIMITS_JS } from "./next-set-limits-ui.ts";
import { NEXT_SET_PERMISSIONS_JS } from "./next-set-permissions-ui.ts";
import { NEXT_SET_SUPERVISION_JS } from "./next-set-supervision-ui.ts";
import { NEXT_CALIBRATION_JS } from "./next-calibration-ui.ts";
import { NEXT_SET_MINE_JS } from "./next-set-mine-ui.ts";
import { NEXT_RECAP_JS } from "./next-recap-ui.ts";
import { NEXT_SET_MODEL_JS } from "./next-set-model-ui.ts";
import { NEXT_SET_MEMORY_JS } from "./next-set-memory-ui.ts";
import { NEXT_SET_DEVICES_JS } from "./next-set-devices-ui.ts";
import { NEXT_SET_BOXES_MORE_JS } from "./next-set-boxes-more-ui.ts";
import { NEXT_SET_BOXES_JS } from "./next-set-boxes-ui.ts";
import { NEXT_SET_VAULT_JS } from "./next-set-vault-ui.ts";
import { NEXT_SET_TOPOLOGY_JS } from "./next-set-topology-ui.ts";
import { NEXT_SETTINGS_WORKSPACE_CSS } from "./next-settings-workspace-ui.ts";

class FakeNode {
  children: FakeNode[] = [];
  handlers = new Map<string, () => void>();
  attrs = new Map<string, string>();
  dataset: Record<string, string> = {};
  style: Record<string, string> = {};
  classList = {
    add: (...names: string[]) => {
      const cur = new Set(this.className.split(/\s+/).filter(Boolean));
      for (const n of names) cur.add(n);
      this.className = [...cur].join(" ");
    },
  };
  id = "";
  value = "";
  type = "";
  checked = false;
  disabled = false;
  hidden = false;
  open = false;
  rows = 0;
  placeholder = "";
  autocomplete = "";
  inputMode = "";
  maxLength = 0;
  max = "";
  selected = false;
  href = "";
  download = "";
  constructor(readonly tag: string, public className = "", public textContent = "") {}
  appendChild(child: FakeNode) { this.children.push(child); return child; }
  replaceChildren(...items: FakeNode[]) { this.children = items; }
  dispatchEvent() {}
  replaceWith(other: FakeNode) { void other; }
  remove() {}
  focus() {}
  click() { this.handlers.get("click")?.(); }
  addEventListener(name: string, fn: () => void) { this.handlers.set(name, fn); }
  setAttribute(name: string, value: string) { this.attrs.set(name, value); }
  getAttribute(name: string) { return this.attrs.get(name) ?? null; }
  get childNodes() { return this.children; }
  all(): FakeNode[] { return [this, ...this.children.flatMap(c => c.all())]; }
  text(): string { return this.all().map(n => n.textContent).join(" "); }
}

const el = (tag: string, cls?: string, text?: string) => new FakeNode(tag, cls ?? "", text ?? "");
const settle = async () => { for (let i = 0; i < 6; i++) await new Promise(r => setImmediate(r)); };
const t = (key: string, args?: Record<string, unknown>) => tr(key, "zh", args as Record<string, string>);
const tCount = (key: string, n: number) => tr(key, "zh", { n: String(n) });

function baseCtx(overrides: Record<string, unknown>) {
  return {
    el,
    document: { createTextNode: (s: string) => new FakeNode("#text", "", s), body: new FakeNode("body") },
    URLSearchParams,
    location: { search: "", href: "http://127.0.0.1/" },
    history: { replaceState() {} },
    navigator: {},
    setTimeout: () => 0,
    clearTimeout: () => {},
    MSG: new Proxy({}, { get: () => true }),
    t,
    tCount,
    agoText: () => "刚刚",
    clock: () => "12:00",
    isOrganisation: () => false,
    canDriveAgents: () => true,
    clip: (s: string, n: number) => String(s || "").slice(0, n),
    selectOf: (opts: Array<[string, string]>, value: string) => {
      const s = el("select");
      s.value = value;
      for (const [id, label] of opts) {
        const o = el("option", "", label);
        o.value = id;
        o.selected = id === value;
        s.appendChild(o);
      }
      return s;
    },
    labelled: (label: string, input: FakeNode) => {
      const w = el("label", "", label);
      w.appendChild(input);
      return w;
    },
    fact: (k: string, v: string) => el("div", "fact", `${k} ${v}`),
    agentName: (id: string) => id === "ada" ? "Ada" : id,
    canOperateInstallation: () => true,
    toast: () => {},
    failed: (e: Error) => { throw e; },
    refresh: () => {},
    postJson: () => Promise.resolve({}),
    boxes: { list: [{ id: "b1", name: "Sandbox 1" }], own: "b1" },
    chat: { box: "b1" },
    ...overrides,
  };
}

test("Team pane renders 4 sub-tabs, auto-routes org-admin targets, surfaces read errors and links Secure store", async () => {
  let view = new FakeNode("div");
  const opened: string[] = [];
  const ctx = vm.createContext(baseCtx({
    next: { view: "settings", agents: { ada: { id: "ada", name: "Ada" } } },
    settings: { pane: "team", me: { role: "admin" } },
    openSettingsPane: (pane: string) => opened.push(pane),
    removeMemberComputerDialog() {},
    orgSkills: { offers: [{ id: "o1" }] },
    limits: { review: { pending: [{ text: "x" }] }, error: "" },
    organisationPendingTarget: "",
    focusOrganisationTarget() {},
    orgSkillsBlock: () => el("section", "setting", "ORG_SKILLS"),
    limitsBlock: () => el("section", "setting", "LIMITS"),
    memoryReviewBlock: () => el("section", "setting", "MEM_REVIEW"),
    helpHookBlock: () => el("section", "setting", "HELP_HOOK"),
    serviceTokensBlock: () => { const s = el("section", "setting", "TOKENS"); s.id = "org-admin-tokens"; return s; },
    loadLimits() {},
    getJson: (path: string) => {
      if (path === "/api/people") return Promise.resolve({
        people: [{ id: "ada", name: "Ada", role: "admin", identities: ["web:1"], lastAdmin: true, doors: [], boxes: { held: 0, quota: null } }],
        installation: { mode: "organisation" },
        invites: [],
        disk: { level: "warn", percent: 85, usedBytes: 85e8, freeBytes: 15e8, totalBytes: 100e8, volume: "local" },
      });
      if (path === "/api/scopes") return Promise.reject(new Error("scopes boom"));
      if (path === "/api/vault") return Promise.resolve({ secrets: [{ id: "k1", name: "API Key", grants: [] }] });
      if (path === "/api/mcp") return Promise.resolve({ servers: [] });
      return Promise.resolve({});
    },
    render: () => { view = new FakeNode("div"); vm.runInContext("renderTeamPane(view)", Object.assign(ctx, { view })); },
  }));
  vm.runInContext(PAGE_READ_JS + "\n" + NEXT_SET_TEAM_JS, ctx);
  ctx.render();
  await settle();

  // Disk alert uses CSS class, never inline borderLeft
  const disk = view.all().find(n => n.attrs.get("data-disk") === "warn")!;
  assert.ok(disk.className.includes("setting-alert"));
  assert.equal(disk.style.borderLeft, undefined);

  // Skill approvals live only in the administration console.
  const tabs = view.all().filter(n => n.dataset.teamTab);
  assert.deepEqual(tabs.map(n => n.dataset.teamTab), ["people", "access", "limits", "integrations"]);
  assert.match(tabs[2]!.text(), /1/);
  assert.doesNotMatch(tabs[3]!.text(), /1/);
  assert.ok(view.all().some(n => n.id === "org-admin-people"));

  // Deep link to org-admin-tokens switches straight to access tab and surfaces scopes read error + Secure store button
  ctx.organisationPendingTarget = "org-admin-tokens";
  ctx.isOrganisation = () => true;
  ctx.render();
  assert.ok(!view.all().some(n => n.id === "org-admin-tokens"), "an organisation's tokens are on the console's Secrets and tokens only");
  ctx.isOrganisation = () => false;
  ctx.render();
  assert.ok(view.all().some(n => n.id === "org-admin-tokens"), "a personal installation keeps them here");
  assert.match(view.text(), /scopes boom/);
  const vaultBtn = view.all().find(n => n.tag === "button" && n.textContent === t("ui.next.team.openVault"))!;
  vaultBtn.click();
  assert.deepEqual(opened, ["vault"]);

  // Clicking another tab clears organisationPendingTarget so it doesn't snap back
  view.all().find(n => n.dataset.teamTab === "integrations")!.click();
  assert.equal(ctx.organisationPendingTarget, "");
  assert.doesNotMatch(view.text(), /ORG_SKILLS/);
});

test("Audit pane places export strip above timeline, uses event-row and honest paging", async () => {
  let view = new FakeNode("div");
  const ctx = vm.createContext(baseCtx({
    next: { view: "settings" },
    settings: { pane: "audit", me: { role: "admin" } },
    getJson: (path: string) => {
      if (path.startsWith("/api/audit?")) {
        return Promise.resolve({
          rows: [{ at: "2026-12-25T04:00:00Z", by: "ada", byName: "Ada", act: "role.change", ledger: "admin" }],
          next: "cursor-2",
          kinds: ["role"],
          people: [{ id: "ada", name: "Ada" }],
          boxes: [],
        });
      }
      if (path.startsWith("/api/xwatchdog/events?")) {
        return Promise.resolve({ events: [
          { time: "2026-12-25T04:00:00Z", type: "exec", detail: { cmd: "echo ok" } },
          { time: "2026-12-25T04:00:01Z", type: "system", detail: { action: "heartbeat" } },
          { time: "2026-12-25T04:00:02Z", type: "system", detail: { action: "startup" } },
        ], next_seq: 2, epoch: "e1" });
      }
      return Promise.resolve({});
    },
    render: () => { view = new FakeNode("div"); vm.runInContext("renderAuditPane(view)", Object.assign(ctx, { view })); },
  }));
  vm.runInContext(NEXT_ACTIVITY_JS, ctx);
  vm.runInContext(PAGE_READ_JS + "\n" + NEXT_SET_AUDIT_JS, ctx);
  ctx.render();
  await settle();

  const sections = view.children.filter(n => n.tag === "section");
  assert.equal(sections.length, 2);
  assert.ok(sections[0]!.all().some(n => n.className === "export-strip"), "Export strip precedes timeline");
  assert.equal(sections[1]!.id, "org-admin-audit");
  assert.match(sections[1]!.text(), /已加载 1 条（还有更早记录）/);
  assert.ok(sections[1]!.all().some(n => n.className.includes("event-row")));

  const originalGet = ctx.getJson;
  let late!: (answer: unknown) => void;
  ctx.getJson = () => new Promise(resolve => { late = resolve; });
  ctx.loadAudit(true);
  let exports = 0;
  ctx.postJson = async () => { exports++; return { url: "/download" }; };
  ctx.toast = () => {};
  ctx.getJson = async () => ({ rows: [{ act: "audit.export", ledger: "admin", at: new Date().toISOString() }] });
  view.all().find(n => n.textContent === t("ui.next.audit.export.window"))!.click();
  await settle();
  late({ rows: [{ act: "older" }] });
  await settle();
  assert.equal(ctx.auditView.rows.length, 1);
  assert.equal(ctx.auditView.rows[0].act, "audit.export");
  ctx.auditFilter("to", "2000-01-01");
  assert.ok(view.text().includes(t("ui.next.audit.export.badRange")));
  ctx.auditFilter("to", "");
  assert.ok(view.text().includes(t("ui.next.audit.export.badRange")));
  ctx.exportAudit(ctx.auditView.from, "");
  ctx.auditFilter("to", ctx.auditDay(0));
  await settle();
  assert.equal(ctx.auditView.rows[0].act, "audit.export");
  assert.equal(exports, 1);
  ctx.getJson = originalGet;

  view.all().find(n => n.dataset.auditTab === "sandbox")!.click();
  await settle();
  assert.ok(view.all().some(n => n.className === "audit-cmd-row"));
  assert.match(view.text(), /echo ok/);
  assert.match(view.text(), /startup/);
  assert.doesNotMatch(view.text(), /heartbeat/);
  view.all().find(n => n.textContent === t("ui.next.audit.showProbes"))!.click();
  assert.match(view.text(), /heartbeat/);
  ctx.boxes.list.push({ id: "b2", name: "Sandbox 2" });
  ctx.render();
  let old!: (value: unknown) => void;
  ctx.getJson = () => new Promise(resolve => { old = resolve; });
  ctx.readAudit();
  ctx.getJson = async () => ({ events: [{ type: "exec", detail: { cmd: "second box" } }], next_seq: 4, epoch: "two" });
  const picker = view.all().find(n => n.tag === "select" && n.text().includes("Sandbox 2"))!;
  picker.value = "b2"; picker.handlers.get("change")!();
  await settle();
  old({ events: [{ type: "exec", detail: { cmd: "old command" } }], next_seq: 99, epoch: "one" });
  await settle();
  assert.match(view.text(), /second box/);
  assert.doesNotMatch(view.text(), /old command|echo ok/);
  assert.equal(ctx.activity.epoch, "two");
  assert.equal(ctx.activity.next, 4);
  let resumed = "";
  ctx.getJson = async (path: string) => { resumed = path; return { events: [] }; };
  view.all().find(n => n.dataset.auditTab === "admin")!.click();
  await settle();
  view.all().find(n => n.dataset.auditTab === "sandbox")!.click();
  await settle();
  assert.match(resumed, /boxId=b2&since=4.*epoch=two/);
  let reject!: (reason: Error) => void;
  ctx.getJson = () => new Promise((_, fail) => { reject = fail; });
  ctx.readAudit();
  ctx.render();
  const stale = reject;
  ctx.getJson = originalGet;
  view.all().find(n => n.dataset.auditTab === "admin")!.click();
  stale(new Error("obsolete error")); await settle();
  assert.equal(ctx.activity.auditError, "");
  assert.equal(ctx.activity.next, 4);
  assert.match(ctx.auditRowLine({ act: "vault.read", secretUse: "sandbox" }).text(), /沙盒命令 · 未记录关联请求/);
});

test("Guests pane splits into 3 sub-tabs, shows audit read failure and pages past 60 rows", async () => {
  let view = new FakeNode("div");
  let failAudit = true;
  const rows = Array.from({ length: 65 }, (_, i) => ({
    turnId: `t${i}`,
    at: "2026-12-25T04:00:00Z",
    senderLabel: `Guest ${i}`,
    agentName: "Ada",
    question: `Q${i}`,
    answer: `A${i}`,
    review: i === 0 ? { status: "held", flagged: true, category: "promise", reason: "check" } : { status: "sent" },
  }));
  const ctx = vm.createContext(baseCtx({
    next: { view: "settings", agents: { ada: { id: "ada", name: "Ada" } } },
    settings: { pane: "guests", me: { role: "admin" } },
    getJson: (path: string) => {
      if (path === "/api/guests") return Promise.resolve({
        available: true,
        agents: { ada: "guests" },
        collections: [{ id: "general", name: "General" }],
        knowledge: [],
        ticks: { ada: ["general"] },
        perGroupPerDay: 20,
        window: { exchanges: 5, minutes: 60 },
      });
      if (path.startsWith("/api/guests/audit?")) {
        return failAudit ? Promise.reject(new Error("audit down")) : Promise.resolve({ groups: [], rows });
      }
      return Promise.resolve({});
    },
    render: () => { view = new FakeNode("div"); vm.runInContext("renderGuestsPane(view)", Object.assign(ctx, { view })); },
  }));
  vm.runInContext(PAGE_READ_JS + "\n" + NEXT_SET_LIMITS_JS + NEXT_SET_GUESTS_JS, ctx);
  ctx.render();
  await settle();

  assert.deepEqual(view.all().filter(n => n.dataset.guestsTab).map(n => n.dataset.guestsTab), ["policy", "knowledge", "review"]);
  assert.match(view.text(), /1\s*个智能体接待访客/);

  assert.doesNotMatch(view.text(), /无法检索任何知识集/);
  vm.runInContext("guests.data.ticks.ada = []", ctx);
  ctx.render();
  assert.match(view.text(), /仍接待访客，但无法检索任何知识集/);

  // Failed audit fetch renders explicit error instead of hiding the block
  view.all().find(n => n.dataset.guestsTab === "review")!.click();
  assert.match(view.text(), /audit down/);

  // Loaded 65 rows discloses first 60 and expands on Show more
  failAudit = false;
  vm.runInContext("loadGuestAudit()", ctx);
  await settle();
  assert.match(view.text(), /当前显示前\s*60\s*条，共\s*65\s*条/);
  view.all().find(n => n.tag === "button" && n.textContent.includes("显示更多"))!.click();
  assert.match(view.text(), /Guest 64/);
});

test("Supervision pane hides sub-tabs for drivers, removes buried fold for admins and routes calibration to its tab", async () => {
  let view = new FakeNode("div");
  let role = "driver";
  const ctx = vm.createContext(baseCtx({
    next: { view: "settings", agents: { ada: { id: "ada", name: "Ada" } } },
    settings: { pane: "supervision", me: { role: "driver" } },
    NATIVE_PANES: {},
    canOperateInstallation: () => role === "admin",
    getJson: (path: string) => {
      if (path === "/api/permissions") return Promise.reject(new Error("perm offline"));
      if (path === "/api/supervision") return Promise.resolve({
        settings: { watchdog: { enabled: true, stallMinutes: 10, pausedMinutes: 30 }, supervisor: { provider: "p", model: "m", maxMinutes: 60, maxModelCalls: 10 } },
        providers: [{ name: "p", label: "P", hasKey: true, defaultModel: "m" }],
        agents: ["ada"],
      });
      if (path === "/api/supervision/runs") return Promise.resolve({
        runs: Array.from({ length: 22 }, (_, i) => ({ id: `r${i}`, objective: `Obj ${i}`, state: "done", modelCalls: 1 })),
      });
      if (path === "/api/calibration") return Promise.resolve({
        labels: 3,
        judges: [],
        sheet: { items: [{ question: "q1", digest: "d1", agent: "Ada", at: "2026-12-25T04:00:00Z", parts: [] }], unshown: 0 },
      });
      return Promise.resolve({});
    },
    render: () => {
      view = new FakeNode("div");
      vm.runInContext("NATIVE_PANES.supervision(view)", Object.assign(ctx, { view }));
    },
  }));
  vm.runInContext(PAGE_READ_JS + "\n" + NEXT_SET_PERMISSIONS_JS, ctx);
  vm.runInContext(NEXT_SET_SUPERVISION_JS, ctx);
  vm.runInContext(NEXT_CALIBRATION_JS, ctx);

  // Driver sees permissions only (no sub-tabs) and failed fetch never shows fake 0 counts
  ctx.render();
  await settle();
  assert.equal(view.all().filter(n => n.dataset.supervisionTab).length, 0);
  assert.match(view.text(), /perm offline/);
  assert.match(view.text(), /计数暂不可用/);
  assert.doesNotMatch(view.text(), /0 项/);

  // Admin sees 3 sub-tabs; watchdog & runs are directly rendered (no outer <details> wrapper)
  const read = ctx.getJson;
  role = "admin";
  ctx.settings.me.role = "admin";
  ctx.render();
  assert.deepEqual(view.all().filter(n => n.dataset.supervisionTab).map(n => n.dataset.supervisionTab), ["permissions", "watchdog", "calibration"]);

  view.all().find(n => n.dataset.supervisionTab === "watchdog")!.click();
  await settle();
  assert.equal(view.all().filter(n => n.tag === "details").length, 0, "watchdog & runs are no longer buried in <details>");
  assert.match(view.text(), /当前显示前\s*20\s*条，共\s*22\s*次运行/);
  assert.match(view.text(), /已启用/);

  let finish!: (value: unknown) => void;
  ctx.getJson = () => new Promise(resolve => { finish = resolve; });
  ctx.loadSupervisionRuns();
  ctx.getJson = async () => ({ runs: [{ id: "r1", objective: "latest run", state: "done" }] });
  ctx.loadSupervisionRuns(); await settle();
  finish({ runs: [] }); await settle();
  assert.match(view.text(), /latest run/);
  let staleDetail!: (value: unknown) => void;
  ctx.getJson = () => new Promise(resolve => { staleDetail = resolve; });
  const toggleRun = () => view.all().find(n => n.className === "sup-run-head")!.click();
  toggleRun(); toggleRun();
  ctx.getJson = async () => ({ summary: "current summary" });
  toggleRun(); await settle();
  staleDetail({ summary: "stale summary" }); await settle();
  assert.match(view.text(), /current summary/);
  assert.doesNotMatch(view.text(), /stale summary/);

  ctx.getJson = read;
  // Calibration loads inside its own sub-tab
  view.all().find(n => n.dataset.supervisionTab === "calibration")!.click();
  await settle();
  assert.match(view.text(), /待标\s*1/);
  view.all().find(n => n.dataset.supervisionTab === "watchdog")!.click();
  await settle();
  assert.match(view.text(), /Obj 0/);
  ctx.getJson = (path: string) => path === "/api/supervision" ? Promise.reject(new Error("offline")) : read(path);
  ctx.loadSupervision(); await settle();
  assert.match(view.text(), /offline/);
  ctx.getJson = read;
  view.all().find(n => n.textContent === t("ui.next.system.retry"))!.click();
  await settle();
  assert.match(view.text(), /Obj 0/);
});

test("Mine pane separates personal experiments, pins skill links and surfaces partial read failures", async () => {
  let view = new FakeNode("div");
  const ctx = vm.createContext(baseCtx({
    next: { view: "settings", agents: { ada: { id: "ada", name: "Ada" } } },
    settings: { pane: "mine", me: { role: "admin" } },
    skillLinkBlock: () => el("section", "setting", "SKILL_LINK"),
    recapSetting: () => el("section", "setting", "RECAP"),
    phonesBlock: () => el("section", "setting", "PHONES"),
    personalTokensBlock: () => el("section", "setting", "PERSONAL_TOKENS"),
    consentBlock: () => null,
    offerSkillBlock: () => null,
    signInAgainNotice: (m: string) => el("div", "needbox", m),
    myConsents: { data: { boxes: [{ skills: [{ state: "waiting" }] }] } },
    getJson: (path: string) => {
      if (path === "/api/person") return Promise.resolve({ entries: [{ id: "e1", field: "goals", text: "Ship clean UI", source: "agent:ada" }] });
      if (path === "/api/mcp") return Promise.reject(new Error("mcp down"));
      if (path === "/api/policy") return Promise.resolve({ standing: [], tierShadow: {} });
      return Promise.resolve({});
    },
    render: () => { view = new FakeNode("div"); vm.runInContext("renderMinePane(view)", Object.assign(ctx, { view })); },
  }));
  vm.runInContext(PAGE_READ_JS + "\n" + NEXT_SET_MINE_JS, ctx);
  ctx.render();
  await settle();

  assert.match(view.text(), /SKILL_LINK/);
  assert.match(view.text(), /mcp down/);
  const tabs = view.all().filter(n => n.dataset.mineTab);
  assert.deepEqual(tabs.map(n => n.dataset.mineTab), ["profile", "devices", "notifications", "tokens", "approvals", "labs"]);
  assert.match(tabs[4]!.text(), /1/, "waiting consent badge shown on approvals tab");
  assert.match(view.text(), /Ship clean UI/);

  tabs[4]!.click();
  assert.match(view.text(), /暂无长期批准/);
  vm.runInContext(NEXT_COMPOSER_JS, ctx);
  tabs[5]!.click();
  const tick = () => view.all().find(n => n.dataset.historyLab)!;
  assert.equal(tick().disabled, true);
  const sent: unknown[] = [];
  Object.assign(ctx, { postJson: async (path: string, body: unknown) => {
    sent.push(JSON.parse(JSON.stringify([path, body])));
    return { historyLab: true };
  } });
  vm.runInContext("settings.me.principalId = 'reader'; settings.me.historyLab = false; render()", ctx);
  assert.equal(tick().checked, false);
  tick().checked = true;
  tick().handlers.get("change")!();
  await settle();
  assert.deepEqual(sent, [["/api/me/preferences", { historyLab: true, person: "reader" }]]);
  assert.equal(tick().checked, true);
  Object.assign(ctx, { getJson: async () => ({ role: "admin", principalId: "reader", historyLab: false }) });
  vm.runInContext("rereadRole()", ctx);
  await settle();
  assert.equal(tick().checked, false, "another device turned it off");
  Object.assign(ctx, { failed: () => {}, postJson: async () => { throw Error("lost reply"); },
    getJson: async () => ({ role: "admin", principalId: "reader", historyLab: true }) });
  tick().checked = true;
  tick().handlers.get("change")!();
  await settle();
  assert.equal(vm.runInContext("settings.me.historyLab", ctx), true);
});

test("Mine: an Admin chooses which alerts reach them, a member has no such page, and a viewer has only their phones", async () => {
  let view = new FakeNode("div"), role = "admin";
  const posts: unknown[] = [], reads: string[] = [];
  const chats = (level: string) => ({ chats: [{ key: "k1", door: "feishu", type: "feishu", level }] });
  const ctx = vm.createContext(baseCtx({
    next: { view: "settings", agents: {} }, settings: { pane: "mine", me: { role } },
    canOperateInstallation: () => role === "admin", canDriveAgents: () => role !== "viewer",
    recapSetting: () => null, phonesBlock: () => el("section", "setting", "PHONES"), myConsents: { data: null },
    getJson: (path: string) => { reads.push(path); return Promise.resolve(path === "/api/me/alerts" ? chats("all") : path === "/api/person" ? { entries: [] } : {}); },
    postJson: (path: string, body: unknown) => { posts.push([path, body]); return Promise.resolve(chats("off")); },
    render: () => { view = new FakeNode("div"); vm.runInContext("renderMinePane(view)", Object.assign(ctx, { view })); },
  }));
  vm.runInContext(PAGE_READ_JS + "\n" + NEXT_SET_MINE_JS, ctx);
  const me = ctx.settings.me; ctx.settings.me = null; role = "";
  ctx.render();
  assert.equal(vm.runInContext("mine.tab", ctx), "profile", "before it is known who reads this, no tab is chosen for them");
  ctx.settings.me = me; role = "admin";
  ctx.render(); await settle();
  const tabs = () => view.all().filter(n => n.dataset.mineTab).map(n => n.dataset.mineTab);
  assert.ok(tabs().includes("notifications"));
  view.all().find(n => n.dataset.mineTab === "notifications")!.click();
  await settle(); ctx.render();
  const choice = () => view.all().find(n => n.dataset.alertChat === "k1")!;
  assert.equal(choice().value, "all");
  choice().value = "off"; choice().handlers.get("change")!();
  await settle();
  assert.deepEqual(JSON.parse(JSON.stringify(posts)), [["/api/me/alerts", { key: "k1", level: "off" }]]);
  assert.equal(choice().value, "off");
  role = "driver"; ctx.render();
  assert.ok(!tabs().includes("notifications"));
  assert.ok(!view.all().some(n => n.dataset.ownAlerts), "nor its contents, when the address still names them");
  role = "viewer"; reads.length = 0; ctx.render(); await settle();
  assert.deepEqual(tabs(), []);
  assert.match(view.text(), /PHONES/);
  assert.deepEqual(reads, [], "a viewer's page reads nothing it does not show");
});

test("Model pane renders 3 sub-tabs for admins, hides sub-tabs for drivers and surfaces aux read errors", async () => {
  let view = new FakeNode("div");
  const ctx = vm.createContext(baseCtx({
    next: { view: "settings" },
    settings: { pane: "model", me: { role: "driver" } },
    refreshModelReadiness() {},
    agentConfig: { presets: null },
    modelReadiness: { agent: "" },
    getJson: (path: string) => {
      if (path === "/api/config") return Promise.resolve({
        effective: { configured: true, provider: "anthropic", label: "Anthropic", model: "claude" },
        presets: [{ name: "anthropic", label: "Anthropic", model: "claude", defaultModel: "claude", keyPresent: true, keySource: "saved", models: ["claude"] }],
        config: { provider: "anthropic", model: "claude" },
        search: { providers: [] },
      });
      if (path === "/api/provider/fallbacks") return Promise.reject(new Error("fb err"));
      if (path === "/api/prompt-parts") return Promise.resolve({ parts: [{ key: "r1", title: "Rule", titleZh: "规则", text: "ok", status: "default" }] });
      if (path === "/api/jev") return Promise.resolve({ keyPresent: false, points: [] });
      return Promise.resolve({});
    },
    render: () => { view = new FakeNode("div"); vm.runInContext("renderModelPane(view)", Object.assign(ctx, { view })); },
  }));
  vm.runInContext(PAGE_READ_JS + "\n" + NEXT_SET_MODEL_JS, ctx);
  ctx.render();
  await settle();
  assert.equal(view.all().filter(n => n.dataset.modelTab).length, 0, "driver sees modelForm only");

  ctx.settings.me.role = "admin";
  vm.runInContext("loadModel({ force: true })", ctx);
  await settle();
  assert.deepEqual(view.all().filter(n => n.dataset.modelTab).map(n => n.dataset.modelTab), ["provider", "fallbacks", "advanced"]);
  assert.match(view.text(), /已配置/);
  assert.ok(view.all().some(n => n.id === "set-provider"));
  assert.ok(view.all().some(n => n.id === "set-save"));

  view.all().find(n => n.dataset.modelTab === "fallbacks")!.click();
  assert.match(view.text(), /fb err/);
  assert.match(view.text(), /当前没有处于冷却中的账号/);

  view.all().find(n => n.dataset.modelTab === "advanced")!.click();
  assert.match(view.text(), /规则/);
  const rule = ctx.model.parts[0];
  rule.status = "overridden";
  rule.override = { text: "retain this edit" };
  ctx.render();
  const editor = () => view.all().find(n => n.tag === "textarea")!;
  assert.equal(editor().value, "retain this edit");
  rule.override.text = "";
  rule.status = "default-updated";
  ctx.render();
  assert.equal(editor().value, "");
  assert.ok(view.all().some(n => n.tag === "pre" && n.textContent === rule.text));
  delete rule.override;
  rule.status = "default";
  ctx.render();
  assert.equal(editor().value, rule.text);
});

test("Memory pane separates agents, org review and org knowledge with explicit error and empty states", async () => {
  let view = new FakeNode("div");
  const ctx = vm.createContext(baseCtx({
    next: { view: "settings" },
    settings: { pane: "memory", me: { role: "admin" } },
    isOrganisation: () => true,
    canOperateInstallation: () => true,
    getJson: (path: string) => {
      if (path === "/api/memory") return Promise.resolve({ agents: [{ agentId: "ada", agentName: "Ada", boxId: "b1", live: 2, retracted: 0, held: 0 }], boxes: [{ id: "b1", name: "Box 1" }] });
      if (path === "/api/org-knowledge/review") return Promise.reject(new Error("review down"));
      if (path === "/api/memory/org/items") return Promise.resolve({ items: [] });
      return Promise.resolve({});
    },
    render: () => { view = new FakeNode("div"); vm.runInContext("renderMemoryPane(view)", Object.assign(ctx, { view })); },
  }));
  vm.runInContext(NEXT_SET_MEMORY_JS, ctx);
  ctx.render();
  await settle();

  assert.deepEqual(view.all().filter(n => n.dataset.memoryTab).map(n => n.dataset.memoryTab), ["agents", "review", "org"]);
  assert.match(view.text(), /Ada/);

  view.all().find(n => n.dataset.memoryTab === "review")!.click();
  assert.match(view.text(), /review down/);

  view.all().find(n => n.dataset.memoryTab === "org")!.click();
  assert.match(view.text(), /组织知识库暂无条目/);
  assert.match(view.text(), /供全组织使用/);
  ctx.memory.open = "ada"; ctx.memory.lines = { own: [], shared: [] };
  assert.match(ctx.agentMemoryBlock().text(), /原对话仍保留/);
  ctx.memory.lines = { error: "unavailable" };
  assert.doesNotMatch(ctx.agentMemoryBlock().text(), /原对话仍保留/);
  let late!: (value: unknown) => void;
  const read = ctx.getJson;
  ctx.getJson = (path: string) => path === "/api/memory" ? new Promise(done => { late = done; }) : read(path);
  vm.runInContext("loadMemory(); resetMemory()", ctx);
  ctx.getJson = (path: string) => path === "/api/memory" ? Promise.resolve({ agents: [{ agentId: "new", agentName: "New member" }] }) : read(path);
  ctx.render(); await settle();
  late({ agents: [] }); await settle();
  assert.match(view.text(), /New member/);
});

test("Sandboxes removes unavailable Browser bridge card, uses sub-tabs and folds legacy hostExec; Secrets & Topology show honest error states; CSS exposes --set-* tokens", async () => {
  assert.match(NEXT_SETTINGS_WORKSPACE_CSS, /--set-radius-card:/, "exposes semantic --set-* token layer for theme tuning");
  assert.match(NEXT_SETTINGS_WORKSPACE_CSS, /--set-surface-card:/, "exposes surface alias token");

  let view = new FakeNode("div");
  const boxReads: string[] = [];
  const boxSettings = { pane: "boxes", me: { role: "admin" }, setup: null as { edition: string } | null };
  const boxCtx = vm.createContext(baseCtx({
    next: { view: "settings" },
    settings: boxSettings,
    canOperateInstallation: () => true,
    isOrganisation: () => boxSettings.setup?.edition === "organisation",
    settingsPanes: () => ["boxes", "machine", "mine"],
    boxesKnown: () => [{ id: "b1", name: "Sandbox 1", connected: true }],
    mySandboxes: (x: object[]) => [...x.map(box => ({ ...box, state: "ready", yours: true })), { id: "team", name: "Front desk", state: "ready", yours: false }],
    boxById: () => ({ version: "1.2.3", updateAvailable: true }),
    thisComputer: { view: { enabled: false, grants: [] } },
    getJson: (path: string) => {
      boxReads.push(path);
      if (path === "/api/config") return Promise.resolve({ config: { boxRegion: "global", startupItem: false }, hostExec: { enabled: false } });
      if (path.startsWith("/api/boxes")) return Promise.resolve({ backend: "docker", boxes: [] });
      if (path === "/api/devices") return Promise.resolve({ devices: [] });
      return Promise.resolve({});
    },
    render: () => { view = new FakeNode("div"); vm.runInContext("renderBoxesPane(view)", Object.assign(boxCtx, { view })); },
  }));
  vm.runInContext([PAGE_READ_JS, NEXT_SET_DEVICES_JS, NEXT_SET_BOXES_MORE_JS, NEXT_SET_BOXES_JS].join("\n"), boxCtx);
  boxCtx.render();
  await settle();
  const orgReads = () => boxReads.filter(path => ["/api/nodes", "/api/quotas", "/api/directories"].includes(path)).sort();
  assert.deepEqual(orgReads(), [], "wait for the edition before requesting organisation data");
  boxSettings.setup = { edition: "organisation" };
  boxCtx.render();
  await settle();
  assert.deepEqual(orgReads(), ["/api/directories", "/api/nodes", "/api/quotas"]);

  assert.deepEqual(view.all().filter(n => n.dataset.boxesTab).map(n => n.dataset.boxesTab), ["overview", "environment", "quotas"]);
  assert.equal(view.all().some(n => n.dataset.deviceCard === "browser-bridge"), false, "removes dead unavailable Browser bridge card");
  assert.ok(view.all().some(n => n.tag === "section" && n.dataset.devicesCard === "sandboxes"), "renders Sandboxes gateway inside a .setting card");
  assert.ok(view.all().some(n => n.tag === "button" && n.dataset.devicesLayer === "sandboxes"), "keeps clickable sandboxes gateway button");

  const summary = view.all().find(n => n.dataset.devicesCard === "sandboxes")!.text();
  for (const word of ["Sandbox 1", "可用", "1.2.3", "有可用更新", "管理沙盒", "我的沙盒"]) assert.ok(summary.includes(word), word);
  assert.ok(!summary.includes("Front desk"), "a Team sandbox is everybody's, so not among one's own in an organisation");
  const folders = () => view.all().find(n => n.dataset.deviceCard === "this-computer")!.text();
  assert.match(folders(), /未授权文件夹，不影响沙盒运行/);
  assert.match(folders(), /查看本机文件夹权限/);
  boxCtx.tcShell = () => ({});
  boxCtx.render();
  assert.match(folders(), /管理本机文件夹/);
  assert.doesNotMatch(folders(), /未连接/);
  vm.runInContext('thisComputer.view = { enabled: true, online: false, grants: [{ name: "Docs" }] }; render()', boxCtx);
  assert.match(folders(), /本机文件夹暂不可用/);
  assert.doesNotMatch(folders(), /未授权文件夹/);
  vm.runInContext('thisComputer.view = { error: "offline" }; render()', boxCtx);
  assert.match(folders(), /无法读取文件夹权限/);
  assert.doesNotMatch(folders(), /未授权文件夹/);

  view.all().find(n => n.dataset.boxesTab === "environment")!.click();
  const legacyFold = view.all().find(n => n.tag === "details" && n.text().includes("旧版机器命令执行"));
  assert.ok(legacyFold, "folds legacy hostExec under Environment & network");
  assert.equal(legacyFold.open, false, "keeps legacy hostExec collapsed when disabled");

  // Topology honest error state: renders .setting-error and no fake 0 stat cards
  let topoView = new FakeNode("div");
  const topoCtx = vm.createContext(baseCtx({
    next: { view: "settings" },
    settings: { pane: "topology", me: { role: "admin" } },
    canOperateInstallation: () => true,
    getJson: () => Promise.reject(new Error("topology offline")),
    render: () => { topoView = new FakeNode("div"); vm.runInContext("renderTopologyPane(view)", Object.assign(topoCtx, { view: topoView })); },
  }));
  vm.runInContext(NEXT_SET_TOPOLOGY_JS, topoCtx);
  topoCtx.render();
  await settle();
  assert.ok(topoView.all().some(n => n.className.includes("setting-error") && n.textContent.includes("topology offline")));
  assert.equal(topoView.all().some(n => n.className.includes("topo-stats")), false, "must not render fake 0 stat cards on read error");
  const machine = { id: "m", label: "attached", backend: "attached", affectedSandboxes: [] };
  Object.assign(topoCtx.topoUi, { error: "", data: { viewMode: "admin", machines: [machine] }, pivot: "machines", impactMachine: "m" });
  topoCtx.render();
  assert.match(topoView.text(), /受影响成员：未知/);
  Object.assign(machine, { affectedMembers: [] });
  topoCtx.render();
  assert.match(topoView.text(), /受影响成员：无/);
  topoCtx.topoUi.data.viewMode = "collaboration_map";
  topoCtx.render();
  assert.doesNotMatch(topoView.text(), /受影响成员|维护影响面预览/);

  // Secrets honest error state & count chips
  let vaultView = new FakeNode("div");
  const vaultCtx = vm.createContext(baseCtx({
    next: { view: "settings" },
    settings: { pane: "vault", me: { role: "driver" } },
    canOperateInstallation: () => false,
    getJson: () => Promise.reject(new Error("vault offline")),
    render: () => { vaultView = new FakeNode("div"); vm.runInContext("renderVaultPane(view)", Object.assign(vaultCtx, { view: vaultView })); },
  }));
  vm.runInContext(PAGE_READ_JS + "\n" + NEXT_SET_VAULT_JS, vaultCtx);
  vaultCtx.render();
  await settle();
  assert.ok(vaultView.all().some(n => n.className.includes("setting-error") && n.textContent.includes("vault offline")));
});

test("only a deliberate scope selection changes the binding, even if the admin read fails", async () => {
  let refused = true;
  const ctx = vm.createContext(baseCtx({
    field: (_name: string, value: string) => { const input = el("input"), label = el("label"); input.value = value; label.appendChild(input); return { input, label }; },
    modelPicker: () => ({ row: el("label"), fill() {} }),
    getJson: async () => {
      if (refused) throw new Error("admin only");
      return { scopes: [{ id: "maps", tools: ["read_file", "list_dir"] }] };
    },
  }));
  vm.runInContext(NEXT_AGENT_CONFIG_JS, ctx);
  ctx.agentConfig.presets = [];
  const agent = { scopeId: "maps" };
  const unavailable = ctx.modelFields(agent);
  assert.ok(!("scopeId" in unavailable.value()));
  await settle();
  assert.match(unavailable.scopeHint.text(), /无法读取/);
  assert.ok(!("scopeId" in unavailable.value()));
  refused = false;
  const form = ctx.modelFields(agent);
  await settle();
  assert.match(form.scopeHint.text(), /read_file, list_dir/);
  assert.ok(!("scopeId" in form.value()));
  form.teams[0].children[0].value = "青禾站， 补货复核, , 夜班";
  assert.deepEqual(Array.from(form.value().tags), ["青禾站", "补货复核", "夜班"]);
  const select = form.teams[1].children[0];
  select.value = "";
  select.handlers.get("change")();
  assert.equal(form.value().scopeId, "");
  assert.equal(form.scopeHint.hidden, true);
});

test("explicit refresh after a write supersedes an in-flight list, including a late failure", async () => {
  for (const [script, load, owner, key] of [
    [NEXT_SET_CONNECTORS_JS, "loadAppsConnectors", "appsUi", "data"],
    [NEXT_SET_ORG_CONNECTORS_JS, "loadOrgConnUi", "orgConnUi", "items"],
    [NEXT_SET_SHARED_CATALOG_JS, "loadShcatUi", "shcatUi", "data"],
    [NEXT_SET_CHAT_CHANNELS_JS, "loadChatChannelsSummary", "chatChanUi", "summary"],
  ] as const) {
    let reject!: (reason: Error) => void;
    const ctx = vm.createContext(baseCtx({ next: { view: "settings" }, settings: { pane: "doors" }, render() {},
      getJson: () => new Promise((_, fail) => { reject = fail; }) }));
    vm.runInContext(SETTINGS_READ_JS + script, ctx);
    ctx[load]();
    const latest = { items: ["saved"] };
    ctx.getJson = async () => latest;
    ctx[load](); await settle();
    reject(new Error("obsolete")); await settle();
    assert.equal(ctx[owner][key], key === "items" ? latest.items : latest, load);
    assert.equal(ctx[owner].loading, false);
    assert.ok(!ctx[owner].error);
  }
});

test("changing directories retires the old tree, department reads, progress and confirmations together", async () => {
  const pending: Array<(got: unknown) => void> = [];
  const ctx = vm.createContext(baseCtx({ next: { view: "settings" }, render() {},
    getJson: () => new Promise(resolve => pending.push(resolve)) }));
  vm.runInContext(SETTINGS_READ_JS + NEXT_SET_DIRECTORY_JS, ctx);
  const a = { channelId: "A", doors: [{ channelId: "A" }, { channelId: "B" }] };
  Object.assign(ctx.directory, { data: a, channelId: "A", ask: { sales: {} }, role: { sales: "admin" } });
  ctx.loadDirectory();
  ctx.loadDepartmentPeople("sales", 0);
  ctx.loadDirectoryProgress();
  const pick = ctx.directorySyncLine(a).children[0];
  pick.value = "B"; pick.handlers.get("change")();
  assert.equal(ctx.directory.data, null);
  assert.equal(ctx.directory.ask.sales, undefined);
  assert.equal(ctx.directory.role.sales, undefined);
  pending[3]!({ ...a, channelId: "B" }); await settle();
  ctx.loadDepartmentPeople("sales", 0);
  pending[4]!({ ready: 2 }); pending[5]!({ total: 1, people: ["Ben"] });
  await settle();
  pending[0]!(a); pending[1]!({ total: 1, people: ["Ada"] }); pending[2]!({ ready: 9 });
  await settle();
  assert.equal(ctx.directory.channelId, "B");
  assert.equal(ctx.directory.people.sales.people.join(), "Ben");
  assert.equal(ctx.directory.progress.ready, 2);
});

test("shared skill and MCP preflights follow their draft through redraw, refusal, retry and cancellation", async () => {
  for (const kind of ["skill", "mcp"]) {
    const calls: Array<{ body: Record<string, string>; resolve: (answer: unknown) => void; reject: (error: Error) => void }> = [];
    let form: FakeNode | null = null;
    const ctx = vm.createContext(baseCtx({
      render: () => { form = ctx.renderShareToOrgForm(); },
      postJson: (_path: string, body: Record<string, string>, _signal: unknown, options: { keepEdits: boolean }) => {
        assert.ok(options.keepEdits, "a catalog post cannot clear edits belonging to another form");
        return new Promise((resolve, reject) => calls.push({ body, resolve, reject }));
      },
      failed() {},
    }));
    vm.runInContext(NEXT_SET_SHARED_CATALOG_JS, ctx);
    ctx.loadShcatUi = ctx.render;
    const inputs = () => form!.all().filter(n => n.tag === "input");
    const click = (i: number) => form!.all().filter(n => n.tag === "button")[i]!.click();
    function type(i: number, value: string) {
      const field = inputs()[i]!;
      field.value = value;
      field.handlers.get("input")!();
    }
    ctx.startShareToOrg(kind);
    type(0, "Notes"); type(1, "Initial"); type(2, "source");
    click(0); type(1, "Revised"); ctx.render();
    calls[0]!.resolve({ redactedCount: 1 }); await settle();
    assert.ok(!ctx.shcatUi.sharing.preview);
    click(0); calls[1]!.resolve({ redactedCount: 0 }); await settle();
    assert.deepEqual(inputs().map(n => n.value), ["Notes", "Revised", "source"]);
    click(1); calls[2]!.reject(new Error("refused")); await settle();
    assert.equal(inputs()[1]!.value, "Revised");
    click(1); calls[3]!.resolve({}); await settle();
    assert.deepEqual(calls[3]!.body, calls[1]!.body);
    assert.equal(calls[3]!.body[kind === "skill" ? "command" : "endpointUrl"], "source");
    assert.equal(ctx.shcatUi.sharing, null);
    ctx.startShareToOrg(kind); click(0); click(2);
    ctx.startShareToOrg(kind);
    calls[4]!.resolve({ redactedCount: 2 }); await settle();
    assert.ok(!ctx.shcatUi.sharing.preview);
    assert.equal(inputs()[0]!.value, "");
  }
});

/** Requests that wait until the test answers them, in the order they were sent. */
function heldRequests() {
  const sent: { path: string; body?: unknown; answer: (got: unknown) => void; refuse: (error: Error) => void }[] = [];
  const hold = (path: string, body?: unknown) => new Promise<unknown>((answer, refuse) => { sent.push({ path, body, answer, refuse }); });
  return { sent, hold, last: (path: string) => sent.filter(request => request.path === path).at(-1)! };
}

test("guest audit shows the rows of the filters now chosen: not an earlier filter's late answer or failure, not what a discard answered with (INV-3827)", async () => {
  let view = new FakeNode("div");
  const { sent, hold, last } = heldRequests();
  const row = (turnId: string, status: string) => ({ turnId, at: "2026-12-25T04:00:00Z", senderLabel: `Guest ${turnId}`, agentName: "Ada", question: "q", answer: "a", review: { status } });
  const ctx = vm.createContext(baseCtx({
    next: { view: "settings", agents: {} }, settings: { pane: "guests", me: { role: "admin" } }, toast() {}, failed() {},
    getJson: (path: string) => path === "/api/guests" ? Promise.resolve({ available: true, agents: {}, collections: [], knowledge: [], ticks: {} }) : hold(path),
    postJson: hold,
    render: () => { view = new FakeNode("div"); vm.runInContext("renderGuestsPane(view)", Object.assign(ctx, { view })); },
  }));
  vm.runInContext(PAGE_READ_JS + "\n" + NEXT_SET_LIMITS_JS + NEXT_SET_GUESTS_JS + "\nguests.tab = 'review';", ctx);
  const shown = () => view.all().filter(n => n.className === "title").map(n => n.textContent.split(" ")[1]);
  const choose = (days: string) => { const pick = view.all().find(n => n.tag === "select")!; pick.value = days; pick.handlers.get("change")!(); };
  ctx.render(); await settle();
  last("/api/guests/audit?days=7").answer({ groups: [], rows: [row("week", "sent")] }); await settle();
  assert.deepEqual(shown(), ["week"]);

  // Thirty days, then one: the first answer arrives last, as rows and as a failure.
  for (const late of ["rows", "failure"]) {
    choose("30"); choose("1");
    const [month, day] = [last("/api/guests/audit?days=30"), last("/api/guests/audit?days=1")];
    day.answer({ groups: [], rows: [row("today", "sent")] }); await settle();
    if (late === "rows") month.answer({ groups: [], rows: [row("month", "sent")] }); else month.refuse(new Error("slow and down"));
    await settle();
    assert.deepEqual(shown(), ["today"], `the late ${late} of the thirty days is not what one day shows`);
    assert.doesNotMatch(view.text(), /slow and down/);
  }

  // Only what is held, and one of them discarded: the write answers with every row under no filter.
  const held = view.all().find(n => n.tag === "input" && n.type === "checkbox")!;
  held.checked = true; held.handlers.get("change")!();
  last("/api/guests/audit?days=1&held=1").answer({ groups: [], rows: [row("h1", "held"), row("h2", "held")] }); await settle();
  assert.deepEqual(shown(), ["h1", "h2"]);
  const reads = sent.length;
  view.all().find(n => n.tag === "button" && n.textContent === t("ui.next.guests.discard"))!.click();
  last("/api/guests/audit/discard").answer({ groups: [], rows: [row("today", "sent"), row("h1", "discarded"), row("h2", "held"), row("month", "sent")] }); await settle();
  assert.deepEqual(shown(), ["h1", "h2"], "what the write answered is not put in the list");
  assert.deepEqual(sent.slice(reads).map(request => request.path), ["/api/guests/audit/discard", "/api/guests/audit?days=1&held=1"], "the list is read again under the filters chosen; the write is sent once");
  last("/api/guests/audit?days=1&held=1").answer({ groups: [], rows: [row("h2", "held")] }); await settle();
  assert.deepEqual(shown(), ["h2"]);
});

test("guest settings and box quotas keep what a save left: a read asked before it, or the other of two saves at once, does not put the old values back (INV-3827)", async () => {
  // Quotas: a read on its way, a save, then the read's answer.
  let view = new FakeNode("div");
  const quotas = heldRequests(), settings = { pane: "boxes", me: { role: "admin" }, setup: { edition: "organisation" } };
  const boxCtx = vm.createContext(baseCtx({
    next: { view: "settings" }, settings, isOrganisation: () => true, toast() {}, failed() {}, labelled: (_words: string, node: FakeNode) => node,
    getJson: (path: string) => path === "/api/quotas" ? quotas.hold(path) : Promise.resolve({}), postJson: quotas.hold,
    render: () => { view = new FakeNode("div"); const block = vm.runInContext("quotaBlock()", boxCtx); if (block) view.appendChild(block); },
  }));
  vm.runInContext([PAGE_READ_JS, NEXT_SET_BOXES_MORE_JS].join("\n"), boxCtx);
  const quota = () => view.all().find(n => n.tag === "input")?.value;
  vm.runInContext("loadBoxMore()", boxCtx);
  quotas.sent[0]!.answer({ personalBoxQuota: 2, people: [], departments: [] }); await settle();
  assert.equal(quota(), "2");
  for (const order of [["read", "save"], ["save", "read"]]) {
    vm.runInContext("readQuotas()", boxCtx);
    const read = quotas.sent.at(-1)!;
    view.all().find(n => n.tag === "input")!.value = "5";
    view.all().find(n => n.tag === "button" && n.textContent === t("ui.next.settings.save"))!.click();
    const save = quotas.sent.at(-1)!;
    assert.equal(JSON.stringify(save.body), JSON.stringify({ personBoxQuotas: {}, departmentBoxQuotas: {}, personalBoxQuota: 5 }));
    for (const which of order) { (which === "read" ? read : save).answer({ personalBoxQuota: which === "read" ? 2 : 5, people: [], departments: [] }); await settle(); }
    assert.equal(quota(), "5", `answered ${order.join(" then ")}`);
    quotas.sent.length = 0;
    vm.runInContext("boxMore.quotas = { personalBoxQuota: 2, people: [], departments: [] }", boxCtx); boxCtx.render();
  }

  // Guest settings: two saves on their way at once, answered in the other order. Each answer lacks the other's change.
  const guest = heldRequests();
  const ctx = vm.createContext(baseCtx({ next: { view: "settings", agents: {} }, settings: { pane: "guests" }, toast() {}, failed() {}, getJson: guest.hold, postJson: guest.hold, render() {} }));
  vm.runInContext(PAGE_READ_JS + "\n" + NEXT_SET_LIMITS_JS + NEXT_SET_GUESTS_JS, ctx);
  vm.runInContext("guests.data = { available: false, agents: {} }; guestWrite('/api/guests/answers', { id: 'ada', mode: 'guests' }); guestWrite('/api/guests/answers', { id: 'bo', mode: 'guests' });", ctx);
  guest.sent[1]!.answer({ available: false, agents: { ada: "guests", bo: "guests" } }); await settle();
  guest.sent[0]!.answer({ available: false, agents: { ada: "guests" } }); await settle();
  assert.deepEqual(JSON.parse(JSON.stringify(vm.runInContext("guests.data.agents", ctx))), {}, "neither answer is taken for the whole");
  assert.deepEqual(guest.sent.map(request => request.path), ["/api/guests/answers", "/api/guests/answers", "/api/guests"], "it is read again, once");
  guest.sent[2]!.answer({ available: false, agents: { ada: "guests", bo: "guests" } }); await settle();
  assert.deepEqual(JSON.parse(JSON.stringify(vm.runInContext("guests.data.agents", ctx))), { ada: "guests", bo: "guests" });

  // A limit saved from its own field while another save is on its way: the other's answer, from before the limit changed, is not the whole.
  guest.sent.length = 0;
  Object.assign(ctx.document, { querySelectorAll: () => [] });
  vm.runInContext("guests.data.perGroupPerDay = 20; guestWrite('/api/guests/answers', { id: 'cy', mode: 'guests' });", ctx);
  Object.assign(ctx, { capField: Object.assign(new FakeNode("input"), { value: "21", dataset: { editKey: "guest:day" } }) });
  vm.runInContext("guestLimitWrite(capField, '/api/guests/cap', { perGroupPerDay: 21 })", ctx);
  guest.sent[1]!.answer({}); await settle();
  guest.sent[0]!.answer({ available: false, agents: { cy: "guests" }, perGroupPerDay: 20 }); await settle();
  assert.equal(vm.runInContext("guests.data.perGroupPerDay", ctx), 20, "nothing taken in yet");
  assert.deepEqual(guest.sent.map(request => request.path), ["/api/guests/answers", "/api/guests/cap", "/api/guests"], "read again once, after both");
  guest.sent[2]!.answer({ available: false, agents: { cy: "guests" }, perGroupPerDay: 21 }); await settle();
  assert.equal(vm.runInContext("guests.data.perGroupPerDay", ctx), 21);
});

test("a list read again while its first read is on its way shows the later answer, whichever arrives last, as rows or as a failure (INV-3831)", async () => {
  // Each: the script, what starts a read, the address read, what is shown of an answer, and an answer saying `mark`.
  const cases: { name: string; script: string; read: string; path: string; shown: string; answer: (mark: string) => unknown; globals?: Record<string, unknown> }[] = [
    { name: "work management", script: NEXT_MANAGE_JS, read: "loadManage()", path: "/api/work-management?", shown: "manage.error || manage.data.mark", answer: mark => ({ mark }) },
    { name: "spend limits", script: NEXT_SET_LIMITS_JS, read: "loadLimits()", path: "/api/agents/spend-limits", shown: "limits.spend ? limits.spend.mark : limits.error", answer: mark => ({ mark }) },
    { name: "people", script: NEXT_SET_LIMITS_JS + NEXT_SET_TEAM_JS, read: "loadPeople()", path: "/api/people", shown: "team.error || team.installation.mark", answer: mark => ({ people: [], installation: { mark } }),
      globals: { removing: {}, settings: { pane: "organisation" } } },
    { name: "permissions", script: NEXT_SET_PERMISSIONS_JS, read: "loadPermUi()", path: "/api/permissions", shown: "permUi.failed ? permUi.error : permUi.data.mark", answer: mark => ({ mark }) },
    { name: "sandbox settings", script: NEXT_SET_BOXES_JS, read: "loadBoxSet()", path: "/api/config", shown: "boxSet.error || boxSet.config.mark", answer: mark => ({ mark }), globals: { boxMore: {}, loadBoxMore() {} } },
    { name: "phones", script: NEXT_SET_PHONES_JS, read: "loadPhones()", path: "/api/devices", shown: "phones.failed || phones.lan", answer: mark => ({ lan: mark, devices: [] }) },
    // Read again after each change with nothing compared, until batch 4.
    { name: "client tokens", script: NEXT_SET_CLIENT_TOKENS_JS, read: "loadClientTokens()", path: "/api/client-tokens", shown: "clientTokens.failed || clientTokens.list[0]", answer: mark => ({ tokens: [mark] }) },
    { name: "secure store", script: NEXT_SET_VAULT_JS, read: "loadVaultUi()", path: "/api/secure-store", shown: "vaultUi.error || vaultUi.data.mark", answer: mark => ({ mark }) },
    { name: "mine", script: NEXT_SET_MINE_JS, read: "loadMine()", path: "/api/person", shown: "mine.error || mine.person.mark", answer: mark => ({ mark }) },
    // These held to the read asked last by a count of their own; they now do it through the same slot as the rest.
    { name: "past operations", script: NEXT_MANAGE_OPERATION_JS, read: "loadManagePast()", path: "/api/work-management/operations?", shown: "managePast.error || managePast.data.mark", answer: mark => ({ mark }) },
    { name: "history search", script: NEXT_HISTORY_SEARCH_JS, read: "historySearch.q = 'words'; runHistorySearch()", path: "/api/history/search?", shown: "historySearch.error || historySearch.hits[0]", answer: mark => ({ hits: [mark] }) },
    { name: "spend", script: NEXT_SPEND_JS + "\nfunction usagePaint() {}", read: "loadUsage()", path: "/api/usage-report?", shown: "spend.error || spend.data.mark", answer: mark => ({ mark, goneFilters: [] }) },
    { name: "spend detail", script: NEXT_SPEND_JS + "\nfunction usagePaint() {}", read: "spend.path = [level]; usageRead(level)", path: "/api/usage-report?", shown: "level.error || level.got.mark", answer: mark => ({ mark }),
      globals: { level: { query: { group: "agent" } } } },
    { name: "health", script: NEXT_HEALTH_JS + "\nfunction healthPaint() {}", read: "loadHealth()", path: "/api/health-report?", shown: "healthState().error || healthState().data.mark", answer: mark => ({ mark }) },
    { name: "webhook addresses", script: NEXT_AUTO_HOOKS_JS + "\nfunction autoKey(row) { return row.slug; }", read: "loadAutoHooks()", path: "/api/hooks", shown: "autoHooks.failed || autoHooks.rows.daily.mark", answer: mark => ({ hooks: [{ slug: "daily", mark }] }) },
    { name: "routine cards", script: ROUTINE_CHAT_JS, read: "refreshRoutineCards(true)", path: "/api/schedules", shown: "auto.chatCards.snapshot.mark", answer: mark => ({ mark }),
      globals: { auto: {}, document: { querySelectorAll: () => [], querySelector: () => null } } },
    // Already held to the read asked last by its own count; now by the same slot as the rest.
    { name: "audit timeline", script: NEXT_SET_AUDIT_JS, read: "loadAudit(false)", path: "/api/audit?", shown: "auditView.error || auditView.rows[0]", answer: mark => ({ rows: [mark] }) },
    { name: "comments", script: NEXT_COMMENTS_JS + "\nfunction drawComments() {}", read: "loadComments(held)", path: "/api/comments?", shown: "held.threads.length ? held.threads[0].mark : 'none'", answer: mark => ({ threads: [{ mark }] }),
      globals: { held: { target: { kind: "deliverable", taskId: "t1", deliveryId: "d1" }, threads: [{ mark: "before" }] } } },
  ];
  for (const one of cases) {
    for (const late of ["rows", "failure"]) {
      const { sent, hold } = heldRequests();
      const ctx = vm.createContext(baseCtx({ next: { view: "elsewhere" }, settings: { pane: "" }, toast() {}, failed() {}, render() {}, store: { ui: { comments: {} } },
        getJson: (path: string) => path.startsWith(one.path) ? hold(path) : Promise.resolve({}), postJson: hold, ...one.globals }));
      vm.runInContext(PAGE_READ_JS + "\n" + one.script, ctx);
      vm.runInContext(one.read + ";" + one.read, ctx);
      assert.equal(sent.length, 2, `${one.name}: two reads on their way`);
      sent[1]!.answer(one.answer("later")); await settle();
      if (late === "rows") sent[0]!.answer(one.answer("earlier")); else sent[0]!.refuse(new Error("earlier failed"));
      await settle();
      assert.equal(vm.runInContext(one.shown, ctx), "later", `${one.name}: the earlier read's late ${late}`);
    }
  }
});

test("a pane drawn again and again while its first read is on its way asks once, and takes that answer in; another choice asks anew (INV-3831)", async () => {
  // Team: each read that ends draws the pane, as other parts of the page do while it waits.
  let view = new FakeNode("div"), draws = 0;
  const team = heldRequests();
  const ctx = vm.createContext(baseCtx({
    next: { view: "settings", agents: {} }, settings: { pane: "team", me: { role: "admin" } }, toast() {}, failed() {}, removing: {}, getJson: team.hold, postJson: team.hold,
    render: () => { draws++; view = new FakeNode("div"); vm.runInContext("renderTeamPane(view)", Object.assign(ctx, { view })); },
  }));
  vm.runInContext(PAGE_READ_JS + "\n" + NEXT_SET_LIMITS_JS + NEXT_SET_TEAM_JS, ctx);
  for (let turn = 0; turn < 4; turn++) { ctx.render(); await settle(); }
  assert.equal(team.sent.filter(request => request.path === "/api/people").length, 1, "four draws, one read of the people");
  for (const request of team.sent.filter(other => other.path !== "/api/people")) request.answer({});
  await settle();
  assert.equal(team.sent.filter(request => request.path === "/api/people").length, 1, "the other reads ending draw the pane; it still waits for the one read");
  const before = draws;
  team.sent.find(request => request.path === "/api/people")!.answer({ people: [], installation: { mode: "personal" } }); await settle();
  assert.ok(draws > before && vm.runInContext("team.people !== null", ctx), "the answer is taken in and drawn");

  // Guests and work management: the same, and a new section is a new question while the old one is on its way.
  const guest = heldRequests();
  const guestCtx = vm.createContext(baseCtx({ next: { view: "settings", agents: {} }, settings: { pane: "guests" }, toast() {}, failed() {}, getJson: guest.hold, postJson: guest.hold, render() {} }));
  vm.runInContext(PAGE_READ_JS + "\n" + NEXT_SET_LIMITS_JS + NEXT_SET_GUESTS_JS, guestCtx);
  for (let turn = 0; turn < 3; turn++) vm.runInContext("renderGuestsPane(view)", Object.assign(guestCtx, { view: new FakeNode("div") }));
  assert.deepEqual(guest.sent.map(request => request.path), ["/api/guests"]);
  const work = heldRequests();
  const workCtx = vm.createContext(baseCtx({ next: { view: "system" }, toast() {}, failed() {}, getJson: work.hold, postJson: work.hold, render() {} }));
  vm.runInContext(PAGE_READ_JS + "\n" + NEXT_MANAGE_JS, workCtx);
  for (let turn = 0; turn < 3; turn++) vm.runInContext("manageBody(view)", Object.assign(workCtx, { view: new FakeNode("div") }));
  vm.runInContext("manage.section = 'history'; manageBody(view); manageBody(view); loadManage();", workCtx);
  assert.deepEqual(work.sent.map(request => request.path.replace(/&offset=0$/, "")), ["/api/work-management?section=running", "/api/work-management?section=history", "/api/work-management?section=history"],
    "one read per section drawn, and one more for the read a write asks for");
});

test("what a save left stays: a read asked before it and answered after does not put the old values back (INV-3831, batch 2)", async () => {
  const button = "function (n) { return n.tag === 'button'; }";
  // Each: the script, what is held before, what starts the read, the press that saves, the two addresses, what is shown, and an answer saying `mark`.
  const cases: { name: string; script: string; functions?: string[]; before?: string; read: string; press: string; readPath: string; writePath: string; shown: string; answer: (mark: string) => unknown; globals?: Record<string, unknown> }[] = [
    { name: "long work", script: "", functions: ["loadLongWork", "saveLongWork", "readSlot", "slotIn", "readLatest", "askLatest", "writeLatest"], read: "loadLongWork()", press: "saveLongWork({ effort: 'lean' })", readPath: "/api/long-work", writePath: "/api/long-work",
      shown: "settings.long.mark", answer: mark => ({ mark }) },
    { name: "sandbox limits", script: NEXT_SET_BOXES_JS, before: "boxSet.limits = { chosen: '1' }", read: "readBoxLimits()", press: `limitsAndResetBlock().all().filter(${button})[0].click()`,
      readPath: "/api/box/limits", writePath: "/api/box/limits", shown: "boxSet.limits.mark", answer: mark => ({ mark }), globals: { boxMore: {}, loadBoxMore() {} } },
    { name: "browser sites", script: NEXT_SET_BOXES_MORE_JS, read: "readBrowserSites()", press: "changeBrowserSites(function () { return { sites: [] }; })", readPath: "/api/browser-sites", writePath: "/api/browser-sites",
      shown: "boxMore.sites.mark", answer: mark => ({ mark }) },
    { name: "judge model", script: NEXT_SET_MODEL_JS, before: "model.jev = { keyPresent: true, points: [{ point: 'p', label: 'P', modes: ['off', 'on'], mode: 'off' }] }", read: "loadModel({ force: true })",
      press: "var pick = judgeBlock().all().filter(function (n) { return n.tag === 'select'; })[0]; pick.value = 'on'; pick.handlers.get('change')()", readPath: "/api/jev", writePath: "/api/jev",
      shown: "model.jev.mark", answer: mark => ({ mark, keyPresent: true, points: [] }), globals: { refreshModelReadiness() {}, agentConfig: { presets: null }, modelReadiness: { agent: "" } } },
    { name: "skill consents", script: NEXT_SET_ORG_SKILLS_JS, read: "myConsents.data = null; consentBlock(); myConsents.data = { boxes: [{ boxId: 'b', name: 'B', skills: [{ slug: 's', version: 1, state: 'waiting', lines: ['installs a tool'] }] }] }",
      press: "consentBlock().all().filter(function (n) { return n.tag === 'button' && n.className === 'act-primary'; })[0].click()", readPath: "/api/org-skills/consents/mine", writePath: "/api/org-skills/consent",
      shown: "myConsents.data.mark", answer: mark => ({ mark, boxes: [] }) },
    { name: "installation name", script: NEXT_SET_PHONES_JS, before: "phones.identity = { name: 'before' }; phones.naming = true", read: "loadPhones()",
      press: `var line = el('div'); installationNameLine(line); line.all().filter(${button})[0].click()`, readPath: "/api/installation", writePath: "/api/installation/name",
      shown: "phones.identity.name", answer: mark => ({ identity: { name: mark } }), globals: { canOperateInstallation: () => true } },
  ];
  for (const one of cases) {
    const { sent, hold } = heldRequests();
    const globals: Record<string, unknown> = { next: { view: "elsewhere" }, settings: { pane: "", me: { role: "admin" } }, toast() {}, failed() {}, render() {},
      getJson: (path: string) => path === one.readPath ? hold("GET " + path) : Promise.resolve({}), postJson: (path: string) => hold("POST " + path), ...one.globals };
    const ctx = vm.createContext(baseCtx(globals));
    // A script that cannot stand alone gives its functions from the assembled page instead.
    if (one.functions) pageFunctions(one.functions, ctx); else vm.runInContext(PAGE_READ_JS + "\n" + one.script, ctx);
    if (one.before) vm.runInContext(one.before, ctx);
    vm.runInContext(one.read, ctx); await settle();
    vm.runInContext(one.press, ctx); await settle();
    assert.deepEqual(sent.map(request => request.path), ["GET " + one.readPath, "POST " + one.writePath], `${one.name}: a read on its way, then the save`);
    sent[1]!.answer(one.answer("saved")); await settle();
    sent[0]!.answer(one.answer("as it was")); await settle();
    assert.equal(vm.runInContext(one.shown, ctx), "saved", `${one.name}: the read from before the save, answered after it`);
  }
});

test("a template preview shown is the file chosen last, and none once the person went back (INV-3831, batch 2)", async () => {
  const { sent, hold } = heldRequests();
  const ctx = vm.createContext(baseCtx({ next: { view: "elsewhere" }, member: { creating: true, way: "import" }, renderMember() {}, toast() {}, failed() {}, getJson: hold, postJson: hold }));
  vm.runInContext(PAGE_READ_JS + "\n" + NEXT_SHELF_JS, ctx);
  vm.runInContext("readIncoming(previewOf({ template: 'first file' })); readIncoming(previewOf({ template: 'second file' }))", ctx);
  sent[1]!.answer({ name: "second" }); await settle();
  sent[0]!.answer({ name: "first" }); await settle();
  assert.deepEqual([vm.runInContext("shelf.incoming.name", ctx), vm.runInContext("shelf.reading", ctx)], ["second", false]);
  vm.runInContext("readIncoming(previewOf({ template: 'third file' })); readDrop(slotIn(shelf, 'incomingRead')); shelf.incoming = null", ctx);
  sent[2]!.answer({ name: "third" }); await settle();
  assert.equal(vm.runInContext("shelf.incoming", ctx), null, "a preview nobody is waiting for is not shown");
});

test("two files chosen one after the other: the one chosen last is shown, whichever was read from disk first (INV-3831, batch 2)", async () => {
  const { sent, hold } = heldRequests(), readers: { onload(): void; result: ArrayBuffer }[] = [];
  class FileReader { result = new ArrayBuffer(0); onload = () => {}; readAsArrayBuffer() { readers.push(this); } }
  const ctx = vm.createContext(baseCtx({ next: { view: "elsewhere" }, member: { creating: true, way: "import" }, renderMember() {}, toast() {}, failed() {}, getJson: hold,
    postJson: (path: string, body: { template: string }) => hold(body.template), FileReader, TextDecoder, btoa, Promise, memberTargetReady: () => true }));
  vm.runInContext(PAGE_READ_JS + "\n" + NEXT_SHELF_JS, ctx);
  for (const name of ["first.json", "second.json"]) {
    vm.runInContext(`var file = importBlock().all().filter(function (n) { return n.id === 'template-file'; })[0]; file.files = [{ name: '${name}', size: 20 }]; file.handlers.get('change')()`, ctx);
  }
  // The second file is read from disk before the first, and its preview answers last.
  for (const at of [1, 0]) { readers[at]!.result = new TextEncoder().encode(JSON.stringify({ file: at })).buffer as ArrayBuffer; readers[at]!.onload(); await settle(); }
  assert.deepEqual(sent.map(request => request.path), ['{"file":1}', '{"file":0}'], "both previews asked, the later choice's first");
  sent[1]!.answer({ name: "first" }); await settle();
  sent[0]!.answer({ name: "second" }); await settle();
  assert.deepEqual([vm.runInContext("shelf.incoming.name", ctx), vm.runInContext("shelf.reading", ctx)], ["second", false]);
});

test("two saves at once are read again on their own; if that read fails what was held stays, the person is told, and the pane answers again (INV-3831, batch 2)", async () => {
  const button = "function (n) { return n.tag === 'button' && n.className === 'act-primary'; }";
  const cases: { name: string; script: string; before: string; press: string; readPath: string; held: string; globals?: Record<string, unknown> }[] = [
    // The pane's own read of everything is still on its way (the configuration has not answered): the judge is read again all the same.
    { name: "judge model", script: NEXT_SET_MODEL_JS, before: "model.config = {}; model.jev = { mark: 'held', keyPresent: true, points: [{ point: 'p', label: 'P', modes: ['off', 'on'], mode: 'off' }] }; model.loading = true",
      press: "var pick = judgeBlock().all().filter(function (n) { return n.tag === 'select'; })[0]; pick.value = 'on'; pick.handlers.get('change')()", readPath: "/api/jev", held: "model.jev.mark",
      globals: { refreshModelReadiness() {}, agentConfig: { presets: null }, modelReadiness: { agent: "" } } },
    { name: "skill consents", script: NEXT_SET_ORG_SKILLS_JS, before: "myConsents.data = { mark: 'held', boxes: [{ boxId: 'b', name: 'B', skills: [{ slug: 's', version: 1, state: 'waiting', lines: ['installs a tool'] }] }] }",
      press: `consentBlock().all().filter(${button})[0].click()`, readPath: "/api/org-skills/consents/mine", held: "myConsents.data.mark" },
    // Saves that answer with the whole of what they changed, and took that answer in as it came (INV-3882): the earlier one, arriving last, was shown.
    { name: "scopes", script: NEXT_SET_LIMITS_JS + NEXT_SET_TEAM_JS, before: "team.scopes = [{ id: 'a', name: 'held', secretIds: [] }]; team.allTools = []",
      press: `scopesBlock().all().filter(${button})[0].click()`, readPath: "/api/scopes", held: "team.scopes[0].name" },
    { name: "the agent that answers in chat channels", script: NEXT_SET_CHAT_CHANNELS_JS, before: "next.agents = { ada: { id: 'ada', name: 'Ada' } }; settings.me.homeAgentId = 'held'",
      press: `var pick = renderDefaultAgentPicker(); pick.all().filter(function (n) { return n.tag === 'select'; })[0].value = 'ada'; pick.all().filter(${button})[0].click()`, readPath: "/api/me", held: "settings.me.homeAgentId" },
    { name: "recap preference", script: NEXT_RECAP_JS, before: "settings.me.preferences = { mark: 'held' }",
      press: "var tick = recapSetting().all().filter(function (n) { return n.tag === 'input'; })[0]; tick.checked = !tick.checked; tick.handlers.get('change')()", readPath: "/api/me", held: "settings.me.preferences.mark",
      globals: { chat: {} } },
  ];
  for (const one of cases) {
    for (const answered of [true, false]) {
      const { sent, hold } = heldRequests(), told: string[] = [];
      let draws = 0;
      const ctx = vm.createContext(baseCtx({ next: { view: "settings" }, settings: { pane: "", me: { role: "admin" } }, toast() {}, failed(error: Error) { told.push(error.message); }, render() { draws++; },
        getJson: (path: string) => hold("GET " + path), postJson: (path: string) => hold("POST " + path), ...one.globals }));
      vm.runInContext(PAGE_READ_JS + "\n" + one.script, ctx);
      vm.runInContext(one.before, ctx);
      vm.runInContext(one.press, ctx); vm.runInContext(one.press, ctx); await settle();
      sent[0]!.answer({ mark: "first save" }); sent[1]!.answer({ mark: "second save" }); await settle();
      assert.deepEqual(sent.map(request => request.path).slice(2), ["GET " + one.readPath], `${one.name}: read again once, after both saves`);
      const before = draws;
      if (answered) sent[2]!.answer({ mark: "what the server holds", keyPresent: true, points: [], boxes: [], sites: [], scopes: [{ id: "a", name: "what the server holds", secretIds: [] }], homeAgentId: "what the server holds", preferences: { mark: "what the server holds" } }); else sent[2]!.refuse(new Error("unreachable"));
      await settle();
      assert.equal(vm.runInContext(one.held, ctx), answered ? "what the server holds" : "held", `${one.name}: ${answered ? "the read again is shown" : "what was held stays"}`);
      assert.deepEqual(told, answered ? [] : ["unreachable"], `${one.name}: a failed read again is told`);
      assert.ok(draws > before, `${one.name}: drawn afresh, so its controls answer`);
    }
  }
});

test("a press that makes something new makes one: a second press while the first is on its way sends nothing (INV-3887, INV-3853)", async () => {
  const press = "function (text) { return function (n) { return n.tag === 'button' && n.textContent === text; }; }";
  const cases: { name: string; script: string; before?: string; make: string; path: string; answer: unknown; globals?: Record<string, unknown> }[] = [
    { name: "invitation", script: NEXT_SET_LIMITS_JS + NEXT_SET_TEAM_JS, make: "newCode({ role: 'viewer', note: 'Sam' })", path: "/api/channels/invite", answer: { code: "ONE" }, globals: { loadPeople() {} } },
    { name: "guest collection", script: NEXT_SET_GUESTS_JS, before: "guests.data = { available: true, agents: {}, collections: [], knowledge: [], ticks: {} }; var block = guestKnowledgeBlock(); block.all().filter(function (n) { return n.tag === 'input'; })[0].value = 'Prices'",
      make: `block.all().filter((${press})(t('ui.next.guests.addCollection')))[0].click()`, path: "/api/guests/collections", answer: { available: true, agents: {}, collections: [], knowledge: [], ticks: {} } },
    { name: "personal token", script: NEXT_SET_CLIENT_TOKENS_JS, make: "issueClientToken('personal')", path: "/api/client-tokens", answer: { credential: { id: "c1" }, token: "shown once" }, globals: { loadClientTokens() {} } },
    { name: "token for an outside tool", script: NEXT_SET_MINE_JS, before: "mine.tokens = []; mine.setup = null; var block = tokensBlock()",
      make: `block.all().filter((${press})(t('ui.next.mine.issue')))[0].click()`, path: "/api/mcp/tokens", answer: { token: "shown once" }, globals: { loadMine() {} } },
  ];
  for (const one of cases) {
    const { sent, hold } = heldRequests();
    const ctx = vm.createContext(baseCtx({ next: { view: "settings", agents: {} }, settings: { pane: "", me: { role: "admin" } }, toast() {}, failed() {}, render() {},
      getJson: () => new Promise(() => {}), postJson: (path: string) => hold(path), ...one.globals }));
    vm.runInContext(PAGE_READ_JS + "\n" + one.script, ctx);
    if (one.before) vm.runInContext(one.before, ctx);
    vm.runInContext(one.make, ctx); vm.runInContext(one.make, ctx); await settle();
    assert.deepEqual(sent.map(request => request.path), [one.path], `${one.name}: pressed twice, made once`);
    sent[0]!.answer(one.answer); await settle();
    vm.runInContext(one.make, ctx); await settle();
    assert.equal(sent.length, 2, `${one.name}: once it is answered, another can be made`);
    sent[1]!.refuse(new Error("refused")); await settle();
    vm.runInContext(one.make, ctx); await settle();
    assert.equal(sent.length, 3, `${one.name}: and after a refusal`);
  }
});

test("a read asked before a change is not what is shown after it: the change reads anew, and the earlier answer, arriving last, is dropped (INV-3831, batch 4)", async () => {
  // Each: the script, what starts the first read, what the person's change does (a save's own function, or what its handler calls once saved), the address read, what is shown.
  const cases: { name: string; script: string; read: string; change: string; path: string; write?: string; shown: string; answer: (mark: string) => unknown; globals?: Record<string, unknown> }[] = [
    { name: "teaching drafts", script: NEXT_TEACH_JS, read: "loadTeach()", change: "teachDecide({ id: 'd', digest: 'x' }, 'reject', null, '')", write: "/api/teaching-drafts/reject", path: "/api/teaching-drafts", shown: "teach.drafts[0]", answer: mark => ({ drafts: [mark] }) },
    { name: "sign-ins", script: NEXT_SET_SIGN_INS_JS, read: "loadSignIns()", change: "signInRevoke({ id: 'p', name: 'P' }, 'door:1', el('button'))", write: "/api/principals/revoke-sign-in", path: "/api/channels",
      shown: "Object.keys(signIns.byId)[0]", answer: mark => ({ principals: [{ id: mark }] }), globals: { loadPeople() {}, teamPaneOpen: () => false } },
    { name: "calibration", script: NEXT_CALIBRATION_JS, read: "loadCalibration()", change: "calib.data = null; loadCalibration(true)", path: "/api/calibration", shown: "calib.error || calib.data.mark", answer: mark => ({ mark }), globals: { renderSupervisionPane() {}, NATIVE_PANES: {} } },
    { name: "reminders", script: NEXT_REMINDER_JS, read: "renderReminders(el('div'))", change: "reloadReminders(); renderReminders(el('div'))", path: "/api/reminders", shown: "remind.list[0]", answer: mark => ({ reminders: [mark] }), globals: { renderAuto() {} } },
    { name: "events under another filter", script: NEXT_EVENTS_JS, read: "loadEvents(false)", change: "eventsBlock().all().filter(function (n) { return n.tag === 'button' && n.className === 'act'; })[0].click()", path: "/api/event-ledger?",
      shown: "eventsUi.failed || eventsUi.list[0].id", answer: mark => ({ events: [{ id: mark, at: 0 }] }) },
  ];
  for (const one of cases) {
    const { sent, hold } = heldRequests();
    const ctx = vm.createContext(baseCtx({ next: { view: "elsewhere" }, settings: { pane: "" }, toast() {}, failed() {}, render() {},
      getJson: (path: string) => path.startsWith(one.path) ? hold("GET " + path) : Promise.resolve({}), postJson: (path: string) => hold("POST " + path), ...one.globals }));
    vm.runInContext(PAGE_READ_JS + "\n" + one.script, ctx);
    vm.runInContext(one.read, ctx); await settle();
    vm.runInContext(one.change, ctx); await settle();
    if (one.write) { assert.equal(sent[1]!.path, "POST " + one.write, one.name); sent[1]!.answer({}); await settle(); }
    const reads = sent.filter(request => request.path.startsWith("GET "));
    assert.equal(reads.length, 2, `${one.name}: read anew after the change, though the first read is still on its way`);
    reads[1]!.answer(one.answer("after")); await settle();
    reads[0]!.answer(one.answer("before")); await settle();
    assert.equal(vm.runInContext(one.shown, ctx), "after", `${one.name}: the read from before the change, answered last`);
  }

  // The system page reads eight things together: after an exception is answered they are read together again, and the first eight are dropped.
  const system = heldRequests();
  const sys = vm.createContext(baseCtx({ next: { view: "elsewhere" }, settings: { pane: "" }, eventsUi: {}, getJson: (path: string) => system.hold(path), render() {} }));
  vm.runInContext(PAGE_READ_JS + "\n" + NEXT_SYSTEM_JS, sys);
  vm.runInContext("loadSystem(); loadSystem(true)", sys);
  assert.equal(system.sent.length, 16);
  for (const request of system.sent.slice(8)) request.answer({ mark: "after" });
  await settle();
  for (const request of system.sent.slice(0, 8)) request.answer({ mark: "before" });
  await settle();
  assert.deepEqual([vm.runInContext("system.state.mark", sys), vm.runInContext("system.archive.mark", sys), vm.runInContext("system.loading", sys)], ["after", "after", false]);

  // This computer is read every few seconds; what the app answers to a change is newer than a read asked before it.
  const computer = heldRequests();
  const mac = vm.createContext(baseCtx({ next: { view: "elsewhere" }, settings: { pane: "" }, window: {}, getJson: (path: string) => computer.hold(path), render() {} }));
  vm.runInContext(PAGE_READ_JS + "\n" + NEXT_SET_THIS_COMPUTER_JS, mac);
  vm.runInContext("loadThisComputer(); tcAnswer({ grants: [], mark: 'what the app answered' })", mac);
  computer.sent[0]!.answer({ grants: [], mark: "read before the change" }); await settle();
  assert.equal(vm.runInContext("thisComputer.view.mark", mac), "what the app answered");
  vm.runInContext("loadThisComputer()", mac);
  assert.equal(computer.sent.length, 2, "and the next read is asked as usual");

  // Stop pressed twice before its preview answers: one preview, so one stop.
  const stop = heldRequests(), stops: string[] = [];
  const work = vm.createContext(baseCtx({ store: { ui: { forms: {} } }, getJson: (path: string) => stop.hold(path), failed() {} }));
  vm.runInContext(PAGE_READ_JS + "\n" + NEXT_STOP_WORK_JS, work);
  Object.assign(work, { stopWorkSend: (task: { id: string }) => { stops.push(task.id); } });
  vm.runInContext("var task = { id: 't1' }, acts = el('div'); stopWorkStart(task, acts); stopWorkStart(task, acts)", work);
  assert.equal(stop.sent.length, 1);
  stop.sent[0]!.answer({ cancelled: true }); await settle();
  assert.deepEqual(stops, ["t1"]);

  // Two lent secrets changed one after the other before either is read: both changes are sent, each built from its own read, the second after the first.
  const lent = heldRequests();
  const held = { secrets: ["FIRST_KEY", "SECOND_KEY"].map(id => ({ id, grants: [{ holder: "agent:ada", sandbox: true }] })), neededBy: {}, lastUsed: {} };
  const vault = vm.createContext(baseCtx({ next: { view: "elsewhere", agents: { ada: { id: "ada", name: "Ada" } } }, settings: { pane: "" }, toast() {}, failed() {}, render() {},
    getJson: (path: string) => lent.hold("GET " + path), postJson: (path: string, body: unknown) => lent.hold("POST " + path, body) }));
  vm.runInContext(PAGE_READ_JS + "\n" + NEXT_SET_LIMITS_JS + NEXT_SET_TEAM_JS, vault);
  Object.assign(vault, { held });
  vm.runInContext("team.vault = held; secretsBlock().all().filter(function (n) { return n.tag === 'button' && n.textContent.indexOf('Ada') >= 0; }).forEach(function (flip) { flip.click(); })", vault);
  for (const id of ["FIRST_KEY", "SECOND_KEY"]) {
    await settle();
    const read = lent.sent.at(-1)!;
    assert.equal(read.path, "GET /api/vault", id);
    read.answer(held); await settle();
    const write = lent.sent.at(-1)!;
    assert.deepEqual([write.path, JSON.parse(JSON.stringify(write.body))], ["POST /api/vault", { id, grants: [{ holder: "agent:ada" }] }]);
    write.answer({ secrets: held.secrets }); await settle();
  }
  assert.equal(lent.sent.length, 4);

  // My own settings drawn again while their first read is on its way: that read is waited for, not asked again and dropped.
  const own = heldRequests();
  const me = vm.createContext(baseCtx({ next: { view: "settings" }, settings: { pane: "mine", me: { role: "member" } }, failed() {}, render() {}, getJson: (path: string) => own.hold(path) }));
  vm.runInContext(PAGE_READ_JS + "\n" + NEXT_SET_MINE_JS, me);
  vm.runInContext("renderMinePane(el('div')); renderMinePane(el('div'))", me);
  assert.equal(own.sent.length, 3);
  for (const request of own.sent) request.answer({ mark: "read" });
  await settle();
  assert.equal(vm.runInContext("mine.person.mark", me), "read");
});

test("an audit filter in force is shown as chosen even when the answer no longer lists it, and can be cleared (INV-3845)", async () => {
  const asked: string[] = [];
  const ctx = vm.createContext(baseCtx({ next: { view: "settings" }, settings: { pane: "audit", me: { role: "admin" } }, render() {},
    // The choices an answer carries are those found under its filters: nobody chosen has acted on a connector.
    getJson: (path: string) => { asked.push(path); return Promise.resolve({ rows: [], kinds: path.includes("person=sam") ? ["role"] : ["role", "mcp"], people: [{ id: "sam", name: "Sam" }], boxes: [] }); } }));
  vm.runInContext(PAGE_READ_JS + "\n" + NEXT_SET_AUDIT_JS, ctx);
  const chosen = () => (vm.runInContext("auditTimelineBlock()", ctx) as FakeNode).all().filter(n => n.tag === "select")
    .map(select => select.children.filter(option => option.selected).map(option => option.value).join());
  vm.runInContext("loadAudit(false)", ctx); await settle();
  vm.runInContext("auditFilter('kind', 'mcp')", ctx); await settle();
  vm.runInContext("auditFilter('person', 'sam')", ctx); await settle();
  assert.match(asked.at(-1)!, /person=sam.*kind=mcp/, "the read still asks for the kind");
  assert.deepEqual(chosen(), ["sam", "", "mcp"], "and the field says so");
  const kinds = (vm.runInContext("auditTimelineBlock()", ctx) as FakeNode).all().filter(n => n.tag === "select")[2]!;
  kinds.value = ""; kinds.handlers.get("change")!(); await settle();
  assert.doesNotMatch(asked.at(-1)!, /kind=/);
  assert.deepEqual(chosen(), ["sam", "", ""]);
});

test("a change worked out from what is held is worked out when its turn comes, one at a time; and a save sends only what was changed (INV-3847, INV-3848, INV-3850)", async () => {
  const start = (script: string, globals: Record<string, unknown> = {}) => {
    const requests = heldRequests(), told: string[] = [];
    const ctx = vm.createContext(baseCtx({ next: { view: "settings" }, settings: { pane: "supervision", me: { role: "admin" } }, toast() {}, failed(error: Error) { told.push(error.message); }, render() {},
      getJson: requests.hold, postJson: requests.hold, ...globals }));
    vm.runInContext(PAGE_READ_JS + "\n" + script, ctx);
    return { ctx, told, sent: requests.sent, bodies: () => requests.sent.map(request => JSON.parse(JSON.stringify(request.body))) };
  };
  const pressSite = (ctx: vm.Context, how: string) => vm.runInContext(`var block = browserSitesBlock(); ${how}`, ctx);
  const add = (site: string) => `block.all().filter(function (n) { return n.tag === 'input'; })[0].value = '${site}'; block.all().filter(function (n) { return n.tag === 'button' && n.className === 'act'; })[0].click()`;

  // Two sites added before the first is answered: the second is added to the list the first left.
  for (const firstSaved of [true, false]) {
    const sites = start(NEXT_SET_BOXES_MORE_JS);
    vm.runInContext("boxMore.sites = { sites: ['kept.example'], edition: 'organisation' }", sites.ctx);
    pressSite(sites.ctx, add("a.example")); pressSite(sites.ctx, add("b.example")); await settle();
    assert.deepEqual(sites.bodies(), [{ sites: ["kept.example", "a.example"] }], "the second waits for the first");
    if (firstSaved) sites.sent[0]!.answer({ sites: ["kept.example", "a.example"], edition: "organisation" }); else sites.sent[0]!.refuse(new Error("refused"));
    await settle();
    assert.deepEqual(sites.bodies()[1], { sites: firstSaved ? ["kept.example", "a.example", "b.example"] : ["kept.example", "b.example"] }, "built from what the first left");
    assert.deepEqual(sites.told, firstSaved ? [] : ["refused"]);
    // A site removed twice before the first is answered is removed once.
    sites.sent[1]!.answer({ sites: ["kept.example", "b.example"], edition: "organisation" }); await settle();
    const drop = "block.all().filter(function (n) { return n.className === 'tc-x'; })[0].click()";
    pressSite(sites.ctx, drop); pressSite(sites.ctx, drop); await settle();
    sites.sent[2]!.answer({ sites: ["b.example"], edition: "organisation" }); await settle();
    assert.deepEqual(sites.bodies().slice(2), [{ sites: ["b.example"] }], "the second removal finds it gone and sends nothing");
  }

  // The other approval policy chosen, then the first chosen back before that is answered: the last choice is what stays.
  const perm = start(NEXT_SET_PERMISSIONS_JS);
  vm.runInContext("permUi.data = { defaultMode: 'important_only', counts: {}, items: {} }", perm.ctx);
  const choose = (mode: string) => vm.runInContext(`var view = el('div'); renderPermissionsLedger(view); view.all().filter(function (n) { return n.dataset.permMode === '${mode}'; })[0].click()`, perm.ctx);
  choose("always_ask"); choose("important_only"); await settle();
  assert.deepEqual(perm.bodies(), [{ defaultMode: "always_ask" }]);
  perm.sent[0]!.answer({ defaultMode: "always_ask" }); await settle();
  assert.deepEqual(perm.bodies(), [{ defaultMode: "always_ask" }, { defaultMode: "important_only" }], "chosen back: sent once the first is answered");
  perm.sent[1]!.answer({ defaultMode: "important_only" }); await settle();
  assert.equal(vm.runInContext("permUi.data.defaultMode", perm.ctx), "important_only");
  choose("important_only"); await settle();
  assert.equal(perm.sent.length, 2, "what is held already says so: nothing is sent");

  // One person's number changed: the default shown, which may have been changed elsewhere since, is not sent back.
  const quota = start(NEXT_SET_BOXES_MORE_JS, { labelled: (_words: string, node: FakeNode) => node });
  vm.runInContext("boxMore.quotas = { personalBoxQuota: 2, departments: [], people: [{ id: 'ada', name: 'Ada', override: null, held: 0 }, { id: 'bo', name: 'Bo', override: 1, held: 0 }] }", quota.ctx);
  const block = vm.runInContext("quotaBlock()", quota.ctx) as FakeNode, fields = block.all().filter(n => n.tag === "input");
  assert.deepEqual(fields.map(field => field.value), ["2", "", "1"]);
  fields[1]!.value = "3";
  block.all().find(n => n.tag === "button" && n.textContent === t("ui.next.settings.save"))!.click(); await settle();
  assert.deepEqual(quota.bodies(), [{ personBoxQuotas: { ada: 3 }, departmentBoxQuotas: {} }]);
});

test("the help webhook's new signing secret stays on the page after the reads that follow it, and two presses make one", async () => {
  const { sent, hold } = heldRequests();
  let view = new FakeNode("div");
  const hook = { targets: [{ scope: "org", url: "https://hooks.example.test/a" }], deliveries: [] };
  const ctx = vm.createContext(baseCtx({
    next: { view: "settings", agents: {} }, settings: { pane: "team", me: { role: "admin" } }, toast() {}, failed() {}, labelled: (_words: string, node: FakeNode) => node,
    getJson: (path: string) => Promise.resolve(path === "/api/help-webhook" ? hook : {}), postJson: hold,
    render: () => { view = new FakeNode("div"); view.appendChild(vm.runInContext("helpHookBlock()", ctx)); },
  }));
  vm.runInContext(PAGE_READ_JS + NEXT_SET_LIMITS_JS + NEXT_SET_HELP_HOOK_JS + ";loadLimits()", ctx);
  await settle();
  const rotate = view.all().find(node => node.tag === "button" && node.textContent === t("ui.next.hook.rotate"))!;
  rotate.click(); rotate.click();
  assert.equal(sent.length, 1, "a second secret would make the one shown first wrong");
  sent[0]!.answer({ scope: "org", secret: "fixture-secret-one" });
  await settle();
  assert.match(view.text(), /fixture-secret-one/, "still there after the lists were read again and drawn");
  view.all().find(node => node.tag === "button" && node.textContent === t("ui.next.apitok.copied"))!.click();
  assert.doesNotMatch(view.text(), /fixture-secret-one/, "gone once the person has it");
  const again = () => view.all().find(node => node.tag === "button" && node.textContent === t("ui.next.hook.rotate"))!;
  again().click();
  sent[1]!.refuse(new Error("offline"));
  await settle();
  again().click();
  assert.equal(sent.length, 3, "after a refusal it can be pressed again");
});

test("a supervision model test names the model that was tested, not the one typed while it ran (INV-3895)", async () => {
  const { sent, hold } = heldRequests();
  const view = new FakeNode("div");
  const ctx = vm.createContext(baseCtx({
    next: { view: "settings", agents: {} }, settings: { pane: "supervision", me: { role: "admin" } }, toast() {}, failed() {}, render() {}, NATIVE_PANES: {}, labelled: (_words: string, node: FakeNode) => node,
    selectOf: (_rows: unknown, value: string) => Object.assign(new FakeNode("select"), { value }), getJson: () => new Promise(() => {}), postJson: hold,
  }));
  vm.runInContext(PAGE_READ_JS + NEXT_SET_SUPERVISION_JS, ctx);
  vm.runInContext(`supervision.data = { settings: { watchdog: {}, supervisor: { provider: "p", model: "model-a" } }, watchdog: {}, supervisor: { provider: "p", model: "model-a" }, providers: [{ name: "p", label: "P" }], agents: [] }`, ctx);
  for (const node of vm.runInContext("supervisionFormCards()", ctx) as FakeNode[]) view.appendChild(node);
  const name = view.all().find(node => node.value === "model-a")!;
  view.all().find(node => node.tag === "button" && node.textContent === t("ui.next.model.test"))!.click();
  name.value = "model-b";
  sent[0]!.answer({ ok: true, ms: 5 });
  await settle();
  assert.match(view.text(), /model-a/);
  assert.doesNotMatch(view.text(), /model-b/);
});
