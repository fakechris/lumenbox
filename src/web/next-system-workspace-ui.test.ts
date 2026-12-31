/**
 * Unified Settings workspace & redesigned System, Audit, Skills and global Search views (docs/138):
 *   1. Settings → System renders inside the two-column `.settings-shell`, merges runtime & component versions,
 *      pairs Usage and Health report gateways on their exact report endpoints, paginates open exceptions and
 *      external events honestly (`more` / `after`), and unifies execution & archive governance counts.
 *   2. Settings → Audit switches between the administration ledger (`#org-admin-audit`) and sandbox commands/windows.
 *   3. Settings → Skills elevates pending teaching drafts (`status === "draft"`) above the skills grid.
 *   4. Global conversation search (`renderSearch`) stands on its own view outside Admin-only System.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import vm from "node:vm";
import { tr } from "../i18n/messages.ts";
import { COMPONENT_VERSIONS_JS } from "./component-versions.ts";
import { NEXT_ACTIVITY_JS } from "./next-activity-ui.ts";
import { NEXT_EVENTS_JS } from "./next-events-ui.ts";
import { NEXT_HEALTH_JS } from "./next-health-ui.ts";
import { NEXT_HISTORY_SEARCH_JS } from "./next-history-search-ui.ts";
import { NEXT_MANAGE_JS } from "./next-manage-ui.ts";
import { NEXT_SET_AUDIT_JS } from "./next-set-audit-ui.ts";
import { NEXT_SET_SKILLS_JS } from "./next-set-skills-ui.ts";
import { NEXT_SETTINGS_JS } from "./next-settings-ui.ts";
import { NEXT_SETTINGS_WORKSPACE_JS } from "./next-settings-workspace-ui.ts";
import { NEXT_SPEND_JS } from "./next-spend-ui.ts";
import { NEXT_SYSTEM_JS } from "./next-system-ui.ts";
import { NEXT_TEACH_JS } from "./next-teach-ui.ts";
import { NEXT_USAGE_JS } from "./next-usage-ui.ts";
import { PAGE_READ_JS } from "./page-read.ts";

class FakeNode {
  id = "";
  type = "";
  value = "";
  placeholder = "";
  title = "";
  disabled = false;
  open = false;
  rows = 0;
  checked = false;
  dataset: Record<string, string> = {};
  attributes: Record<string, string> = {};
  style: Record<string, string> = {};
  classes: Set<string>;
  children: FakeNode[] = [];
  handlers = new Map<string, (ev?: unknown) => void>();

  constructor(readonly tag: string, public className = "", public textContent = "") {
    this.classes = new Set(className.split(/\s+/).filter(Boolean));
  }
  get classList() {
    return {
      add: (...names: string[]) => {
        for (const n of names) if (n) this.classes.add(n);
        this.className = [...this.classes].join(" ");
      },
    };
  }
  get childNodes() { return this.children; }
  get firstChild(): FakeNode | null { return this.children[0] ?? null; }
  get lastChild(): FakeNode | null { return this.children[this.children.length - 1] ?? null; }
  appendChild(child: FakeNode) { this.children.push(child); return child; }
  insertBefore(child: FakeNode, ref: FakeNode | null) {
    const idx = ref ? this.children.indexOf(ref) : -1;
    if (idx < 0) this.children.push(child); else this.children.splice(idx, 0, child);
    return child;
  }
  replaceChildren(...nodes: FakeNode[]) { this.children = [...nodes]; }
  replaceWith(other: FakeNode) { Object.assign(this, other); }
  addEventListener(name: string, fn: (ev?: unknown) => void) { this.handlers.set(name, fn); }
  setAttribute(name: string, value: string) { this.attributes[name] = value; }
  toggleAttribute(name: string, force?: boolean) {
    if (force === false) delete this.attributes[name]; else this.attributes[name] = "";
  }
  querySelectorAll() { return []; }
  querySelector() { return null; }
  focus() {}
  all(): FakeNode[] { return [this, ...this.children.flatMap(c => c.all())]; }
  text(): string { return this.all().map(n => n.textContent).filter(Boolean).join(" "); }
}

const t = (key: string, vars?: Record<string, unknown>) => tr(key, "zh", vars as Record<string, string>);
const el = (tag: string, cls?: string, text?: string) => new FakeNode(tag, cls ?? "", text ?? "");
const settle = async () => { for (let i = 0; i < 6; i++) await new Promise(r => setImmediate(r)); };

test("Settings → System renders in two-column shell, reads same-source Usage & Health gateways, paginates events via more, and unifies archive counts", async () => {
  const reads: string[] = [], navigated: string[] = [];
  let view = new FakeNode("section");
  const ctx = vm.createContext({
    el, t, MSG: {}, URLSearchParams, location: { search: "" }, Intl, Date, Math, Object, String, Number, Array, Set,
    $: () => ({ content: { cloneNode: () => new FakeNode("section") } }),
    encodeURIComponent, setTimeout: () => 1, clearTimeout: () => {},
    document: { createTextNode: (s: string) => new FakeNode("#text", "", s), activeElement: null, addEventListener() {} },
    next: { view: "system", agents: { ada: { name: "Ada" } } },
    chat: { agentId: "ada", conversation: "main", box: "default" },
    boxes: { list: [{ id: "default", name: "我的沙盒", connected: true, identity: { protocol: 2, build: { version: "0.5.21", commit: "71471182" }, observedAt: "2026-12-25T04:00:00Z" } }], own: "default" },
    forkUi: {},
    isOrganisation: () => false,
    shellPanes: () => [],
    ...Object.fromEntries(["Mine", "Model", "Doors", "Team", "Audit", "Boxes", "Memory", "Supervision", "Guests", "Machine", "Organisations", "Organisation", "Skills", "Vault", "Topology"].map(n => [`render${n}Pane`, () => {}])),
    agentName: (id: string) => (id === "ada" ? "Ada" : id || "System"),
    initial: (s: string) => String(s || "?").slice(0, 1),
    agoText: () => "刚刚",
    clock: () => "12:00",
    clip: (s: string, n: number) => String(s).slice(0, n),
    ctxTime: (ms: number) => `${Math.round(ms / 1000)}s`,
    isTask: () => false,
    stallTitle: () => "",
    stallWay: () => "",
    sideSpot: () => "system",
    showConversation: (a: string, c: string) => navigated.push(`chat:${a}/${c}`),
    showSystemWork: () => navigated.push("work:system"),
    openPanel: (id: string) => navigated.push(`panel:${id}`),
    openChat: (id: string) => navigated.push(`openChat:${id}`),
    navigateView: (v: string, p?: string) => { navigated.push(p ? `${v}:${p}` : v); ctx.next.view = v; },
    readAgain: () => {},
    toast: () => {},
    failed: (e: Error) => { throw e; },
    postJson: () => Promise.resolve({}),
    getJson: (path: string) => {
      reads.push(path);
      if (path === "/api/state") return Promise.resolve({ provider: "anthropic · claude-sonnet-4-6", build: { version: "0.5.21", commit: "71471182" }, protocols: { box: 2, boxMin: 1 } });
      if (path === "/api/v1/meta") return Promise.resolve({ api: "1.12" });
      if (path === "/api/exceptions") return Promise.resolve({ groups: [{ entries: [{ id: "ex-1", agent: "ada", subject: "daily-brief@default", reason: "timeout", attempt: 2, at: "2026-12-25T04:00:00Z" }] }] });
      if (path === "/api/tasks/list?records=internal&limit=1") return Promise.resolve({ total: 42, tasks: [] });
      if (path === "/api/tasks/archive") return Promise.resolve({ ended: 35, live: 7 });
      if (path.startsWith("/api/usage-report?")) {
        return Promise.resolve({ totals: { tokens: 128000, input: 98000, output: 30000, cacheRead: 64000, cacheWrite: 4000, calls: 18, starts: 5, works: 4, hit: 0.653 } });
      }
      if (path.startsWith("/api/health-report?")) {
        return Promise.resolve({
          turns: { total: 10, finished: 8, failed: 1, stopped: 1, running: 0, unknown: 0, time: { typical: 12000, n: 10 } },
          calls: { calls: 15, failed: 0, cancelled: 0, unknown: 0, firstText: { typical: 900, n: 15 }, took: { typical: 4000, n: 15 } },
          tools: { all: { calls: 20, failed: 1, rate: 0.05 }, rows: [], rest: { n: 0, count: 0 } },
          waits: { all: { total: 2, expired: 0, time: { typical: 30000, n: 2 } }, rows: [] },
          routines: { all: { runs: 6, done: 5, partial: 0, failed: 1, skipped: 0 }, rows: [], rest: { n: 0, count: 0 } },
          why: [], models: { rows: [], rest: { n: 0, count: 0 } }, trend: { step: "day", points: [] }, agents: [], record: { cut: false, damaged: false },
        });
      }
      if (path.startsWith("/api/event-ledger?")) {
        const after = path.includes("after=ev-1");
        return Promise.resolve({
          events: [{
            id: after ? "ev-2" : "ev-1", at: "2026-12-25T04:10:00Z", agentId: "ada",
            source: { kind: "channel", name: "feishu" }, urgency: "normal", words: after ? "更早的提问" : "帮我核对日报",
            replyTo: { kind: "chat", chat: "feishu:oc_1" }, conversation: "feishu-oc_1",
            open: !after, disposition: after ? "delivered" : "accepted",
            steps: [{ at: "2026-12-25T04:10:00Z", how: after ? "delivered" : "accepted" }],
            background: after ? [] : [{ fork: "fk-1", state: "pending" }],
          }],
          more: !after,
        });
      }
      if (path.startsWith("/api/work-management?")) {
        return Promise.resolve({ rows: [], total: 0, offset: 0, limit: 50, counts: { running: 1, future: 3, history: 12, members: 2 }, unknown: [] });
      }
      return Promise.resolve({});
    },
    render: () => { view = new FakeNode("section"); vm.runInContext("renderSystem(view)", Object.assign(ctx, { view })); },
  });
  for (const script of [PAGE_READ_JS, COMPONENT_VERSIONS_JS, NEXT_USAGE_JS, NEXT_SETTINGS_WORKSPACE_JS, NEXT_SETTINGS_JS, NEXT_SPEND_JS, NEXT_HEALTH_JS, NEXT_ACTIVITY_JS, NEXT_MANAGE_JS, NEXT_EVENTS_JS, NEXT_SYSTEM_JS]) {
    vm.runInContext(script, ctx);
  }
  ctx.settings.me = { role: "admin" };
  ctx.render();
  await settle();

  // 1. Rendered inside `.settings-shell` with `system` active in left `.settings-nav`
  const shell = view.children[0]!;
  assert.equal(shell.className, "settings-shell");
  const activeNav = shell.children[0]!.all().find(n => n.dataset.settingsPane === "system");
  assert.ok(activeNav, "System entry exists in Settings left nav");
  assert.equal(activeNav.attributes["aria-current"], "page");

  // 2. Overview sub-tab shows same-source Usage & Health report gateways reading `/api/usage-report` and `/api/health-report`
  assert.ok(reads.some(r => r.startsWith("/api/usage-report?")), "reads /api/usage-report for System gateway");
  assert.ok(reads.some(r => r.startsWith("/api/health-report?")), "reads /api/health-report for System gateway");
  const fullText = view.text();
  assert.match(fullText, /128\.00K/, "shows 7-day token KPI from /api/usage-report");
  assert.match(fullText, /80\.0%/, "shows 7-day turn completion rate from /api/health-report");

  // 3. Governance & diagnostics sub-tab explains all three internal record counts without contradiction
  const govTab = view.all().find(n => n.dataset.systemTab === "governance");
  assert.ok(govTab, "renders Governance & diagnostics sub-tab");
  govTab.handlers.get("click")!();
  await settle();
  assert.match(view.text(), /在册内部记录共 42 条 · 当前仍在运行或被依赖 7 条 · 可安全归档 35 条/, "explains all three internal record counts without contradiction");

  // 4. Event intake sub-tab shows honest `more` badge ("最近 1 条（还有更早记录）") and loads older page via `after=ev-1`
  const eventsTab = view.all().find(n => n.dataset.systemTab === "events");
  assert.ok(eventsTab, "renders Event intake sub-tab");
  eventsTab.handlers.get("click")!();
  await settle();
  assert.match(view.text(), /最近 1 条（还有更早记录）/);
  const loadMoreBtn = view.all().find(n => n.tag === "button" && n.textContent === t("ui.next.events.loadMore"));
  assert.ok(loadMoreBtn, "renders Load older events button when more=true");
  loadMoreBtn.handlers.get("click")!();
  await settle();
  assert.ok(reads.some(r => r.includes("after=ev-1")), "fetches next page with after cursor");
  assert.match(view.text(), /共 2 条/, "switches to exact total label once more=false");
});

test("Settings → Audit sub-tabs switch between Administration ledger and Sandbox commands & windows, and Skills surfaces pending teaching drafts first", async () => {
  const reads: string[] = [];
  let view = new FakeNode("div");
  const ctx = vm.createContext({
    el, t, MSG: {}, URLSearchParams, Intl, Date, Math, Object, String, Number, Array, Set,
    encodeURIComponent, setTimeout: () => 99, clearTimeout: () => {},
    document: { createTextNode: (s: string) => new FakeNode("#text", "", s) },
    next: { view: "settings", agents: { ada: { name: "Ada" } } },
    settings: { pane: "audit", me: { role: "admin" } },
    chat: { box: "default" },
    boxes: { list: [{ id: "default", name: "我的沙盒" }], own: "default" },
    canOperateInstallation: () => true,
    agentName: () => "Ada",
    clock: () => "12:00",
    clip: (s: string, n: number) => String(s).slice(0, n),
    fact: (k: string, v: string) => el("div", "fact", `${k}:${v}`),
    toast: () => {},
    failed: (e: Error) => { throw e; },
    postJson: () => Promise.resolve({}),
    getJson: (path: string) => {
      reads.push(path);
      if (path.startsWith("/api/audit?")) return Promise.resolve({ rows: [], kinds: [], people: [], boxes: [] });
      if (path.startsWith("/api/xwatchdog/events?")) return Promise.resolve({ events: [{ time: "2026-12-25T04:00:00Z", type: "exec", detail: { user: "box", pwd: "/home/box/work", cmd: "ls -la" } }], next_seq: 2, epoch: "e1" });
      if (path === "/api/skills/health") return Promise.resolve({ skills: [{ slug: "demo-skill", name: "Demo Skill", health: "ready", enabled: true }], problems: [] });
      if (path === "/api/teaching-drafts") return Promise.resolve({ drafts: [{ id: "d1", agentId: "ada", status: "draft", createdAt: "2026-12-25T04:00:00Z", digest: "abc", skill: "---\nname: demo\n---" }] });
      return Promise.resolve({});
    },
    render: () => {
      view = new FakeNode("div");
      vm.runInContext(ctx.settings.pane === "audit" ? "renderAuditPane(view)" : "renderSkillsPane(view)", Object.assign(ctx, { view }));
    },
  });
  for (const script of [PAGE_READ_JS, NEXT_ACTIVITY_JS, NEXT_SET_AUDIT_JS, NEXT_TEACH_JS, NEXT_SET_SKILLS_JS, NEXT_HISTORY_SEARCH_JS]) {
    vm.runInContext(script, ctx);
  }

  // Audit default sub-tab = admin (#org-admin-audit), switching to sandbox loads xwatchdog stream
  ctx.render();
  await settle();
  assert.ok(view.all().some(n => n.id === "org-admin-audit"), "Administration ledger is default sub-tab with #org-admin-audit");
  const sandboxTab = view.all().find(n => n.tag === "button" && n.textContent === t("ui.next.audit.tab.sandbox"))!;
  sandboxTab.handlers.get("click")!();
  await settle();
  assert.ok(reads.some(r => r.startsWith("/api/xwatchdog/events?")), "Sandbox sub-tab reads xwatchdog events");
  assert.match(view.text(), /ls -la/);

  // Skills pane elevates pending teaching draft above the skills workspace
  ctx.settings.pane = "skills";
  ctx.render();
  await settle();
  const sections = view.children.filter(n => n.tag === "section");
  assert.ok(sections.length >= 2);
  assert.match(sections[0]!.text(), /技能草稿.*待审阅 1/, "pending teaching draft leads Settings → Skills");
  assert.equal(sections[1]!.dataset.skillsWorkspace, "1");

  ctx.team = { installation: { mode: "organisation" } };
  ctx.isOrganisation = () => true;
  ctx.location = { search: "" }; ctx.URLSearchParams = URLSearchParams;
  ctx.canDriveAgents = () => true;
  ctx.inOrganisationApp = () => true;
  ctx.adminShortcut = (parent: typeof view) => parent.appendChild(el("a","act","Open admin"));
  ctx.render();
  assert.ok(view.all().some(n => n.dataset.skillsTab === "offer"));
  assert.ok(view.text().includes("Open admin"));
  assert.ok(!view.all().some(n => n.dataset.skillsTab === "org"));
  ctx.team.installation.mode = "single-machine";
  ctx.inOrganisationApp = ctx.isOrganisation = () => false;
  ctx.render();
  assert.ok(!view.all().some(n => n.dataset.skillsTab === "offer"));
  assert.ok(!view.text().includes("Open admin"));

  const dutyCard = vm.runInContext(`renderSkillHealthCard({
    slug: "stream", name: "Stream", health: "ready", enabled: true,
    duty: { process: "listed", restart: "disabled", reportedBySkill: { observedAt: 1000, processed: 1, source: 3 } }
  }, "default")`, ctx) as FakeNode;
  assert.match(dutyCard.text(), /常驻进程运行中.*自动启动已停用.*程序自报.*已处理至 1，来源至 3.*未核实外部送达/);

  const gapCard = vm.runInContext(`renderSkillHealthCard({
    slug: "stream", name: "Stream", health: "ready", enabled: true,
    duty: { process: "listed", progress: "gap_at_sample", missingAtSample: { first: 2, last: 3 }, reportedBySkill: { observedAt: 1000, processed: 1, source: 5, nextReceived: 4 } }
  }, "default")`, ctx) as FakeNode;
  assert.match(gapCard.text(), /缺少序号 2 至 3.*未核实外部送达/);

  const stopping = vm.runInContext(`renderSkillHealthCard({
    slug: "stream", name: "Stream", health: "ready", enabled: true,
    duty: { process: "listed", restart: "disabled", stopRequested: true,
      progress: "gap_at_sample", missingAtSample: { first: 2, last: 2 }, reportedBySkill: { observedAt: 1000, processed: 1, source: 3, nextReceived: 3 } }
  }, "default")`, ctx) as FakeNode;
  assert.match(stopping.text(), /等待进程退出.*缺少序号 2.*未核实外部送达/);

  const expired = vm.runInContext(`renderSkillHealthCard({
    slug: "stream", name: "Stream", health: "ready", enabled: true,
    duty: { process: "listed", progress: "sample_overdue",
      reportedBySkill: { observedAt: 1000, processed: 1, source: 1, nextCheckBy: 2000 } }
  }, "default")`, ctx) as FakeNode;
  assert.match(expired.text(), /常驻进程运行中.*采样未按时更新.*已处理至 1，来源至 1.*未核实外部送达/);

  // Global Search view renders standalone search workspace
  const searchView = new FakeNode("div");
  vm.runInContext("renderSearch(searchView)", Object.assign(ctx, { searchView }));
  assert.equal(searchView.children[0]!.className, "search-shell");
  assert.ok(searchView.all().some(n => n.dataset.globalSearch === "1"));
});
