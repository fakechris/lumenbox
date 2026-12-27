/**
 * Right-side Agent Work Drawer (INV-2776): opened from the chat header's agent avatar/name.
 * Presents Activity (recent work), Approvals (agent-scoped pending items with badge),
 * Identity (SOUL + MEMORY summary cards + mounted capabilities overview), and Config
 * (existing agent settings/standing files/history/template).
 */
export const NEXT_AGENT_DRAWER_CSS = `
.chat-avatar { width: 28px; height: 28px; border-radius: 50%; background: var(--accent-soft); color: var(--accent); display: inline-grid; place-items: center; font-weight: 600; font-size: 12px; flex: none; }
.chat-avatar:hover { box-shadow: 0 0 0 2px var(--accent); }
.drawer-hero { display: flex; align-items: center; gap: 12px; padding-bottom: 12px; margin-bottom: 12px; border-bottom: 1px solid var(--border); }
.drawer-hero .who { width: 38px; height: 38px; font-size: 15px; }
.drawer-hero-copy { flex: 1; min-width: 0; }
.drawer-hero-name { font-size: 15px; font-weight: 600; }
.drawer-hero-meta { font-size: 12.5px; color: var(--muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.drawer-tabs { display: flex; gap: 4px; flex-wrap: wrap; background: var(--bg); padding: 3px; border-radius: 10px; margin-bottom: 14px; }
.drawer-tabs .seg { display: inline-flex; align-items: center; gap: 5px; }
.drawer-cards { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px; margin-bottom: 14px; }
.drawer-card { background: var(--bg); border: 1px solid var(--border); border-radius: 12px; padding: 12px; display: flex; flex-direction: column; gap: 6px; min-width: 0; }
.drawer-card-head { display: flex; align-items: center; justify-content: space-between; gap: 6px; font-size: 12px; font-weight: 600; color: var(--soft); }
.drawer-card-body { font-size: 13px; color: var(--text); overflow-wrap: anywhere; display: -webkit-box; -webkit-line-clamp: 4; -webkit-box-orient: vertical; overflow: hidden; }
.drawer-card .acts { margin-top: auto; padding-top: 4px; }
.files-system { margin-top: 14px; padding-top: 10px; border-top: 1px solid var(--border); width: 100%; }
.files-system > summary { cursor: pointer; font-size: 12.5px; font-weight: 600; color: var(--muted); padding: 4px 0; }
.files-system-list { display: flex; flex-direction: column; gap: 2px; margin-top: 6px; opacity: .9; }
@media (max-width: 560px) {
  .drawer-cards { grid-template-columns: 1fr; }
}
`;

export const NEXT_AGENT_DRAWER_JS = `
var agentDrawer = {
  tab: "identity",
  memoryFor: "", memoryCount: null, memorySnippet: "", memoryLoading: false,
  soulFor: "", soulText: null, soulLoading: false,
};

function agentDrawerApprovals(agentId) {
  var mine = (typeof next !== "undefined" && next.mine) || [];
  return mine.filter(function (item) {
    return item.agentId === agentId || (item.answer && item.answer.agentId === agentId);
  });
}

function agentDrawerRows(agentId) {
  var rows = typeof taskRows === "function" ? taskRows() : [];
  return rows.filter(function (row) { return row.assigneeId === agentId; }).slice(0, 12);
}

function loadAgentDrawerMemory(agentId) {
  if (!agentId || (agentDrawer.memoryFor === agentId && (agentDrawer.memoryLoading || agentDrawer.memoryCount !== null))) return;
  agentDrawer.memoryFor = agentId;
  agentDrawer.memoryCount = null;
  agentDrawer.memorySnippet = "";
  agentDrawer.memoryLoading = true;
  getJson("/api/memory/agent?agent=" + encodeURIComponent(agentId)).then(function (got) {
    if (agentDrawer.memoryFor !== agentId) return;
    var items = (got && (got.own || got.entries || got.items || got.memories)) || [];
    agentDrawer.memoryCount = Array.isArray(items) ? items.length : 0;
    var first = Array.isArray(items) && items[0] ? (items[0].text || items[0].content || items[0].summary || "") : "";
    agentDrawer.memorySnippet = String(first || "").slice(0, 120);
    agentDrawer.memoryLoading = false;
    if (member.id === agentId && !$("member").hidden && agentDrawer.tab === "identity") renderMember();
  }, function () {
    if (agentDrawer.memoryFor !== agentId) return;
    agentDrawer.memoryCount = 0;
    agentDrawer.memoryLoading = false;
  });
}

function loadAgentDrawerSoul(agentId) {
  if (!agentId || (agentDrawer.soulFor === agentId && (agentDrawer.soulLoading || agentDrawer.soulText !== null))) return;
  agentDrawer.soulFor = agentId;
  agentDrawer.soulText = null;
  agentDrawer.soulLoading = true;
  getJson("/api/standing?agent=" + encodeURIComponent(agentId)).then(function (got) {
    if (agentDrawer.soulFor !== agentId) return;
    var files = (got && got.files) || {};
    agentDrawer.soulText = typeof files["SOUL.md"] === "string" ? files["SOUL.md"].trim() : "";
    agentDrawer.soulLoading = false;
    if (member.id === agentId && !$("member").hidden && agentDrawer.tab === "identity") renderMember();
  }, function () {
    if (agentDrawer.soulFor !== agentId) return;
    agentDrawer.soulText = "";
    agentDrawer.soulLoading = false;
  });
}

function agentDrawerMeta(agent, sandboxes) {
  var box = agent.boxId && boxById(agent.boxId);
  var sandbox = box && sandboxes.find(function (item) { return item.id === agent.boxId; });
  var activity = member.paused[agent.id] ? t("ui.next.agent.paused") : agentRunning(agent) ? t("ui.next.drawer.running") : "";
  var state = sandbox && box.connected != null ? t("ui.first.state." + sandbox.state) : "";
  return [agent.title, box && sandboxTitle(sandbox || box), state, activity].filter(Boolean).join(" · ");
}

// Refresh only the heading. Rebuilding the drawer here would discard edits.
function refreshAgentDrawerMeta(sandboxes) {
  if (!member.id || member.creating || $("member").hidden) return;
  var meta = $("member-inner").querySelector(".drawer-hero-meta"), agent = next.agents[member.id];
  if (meta && agent) meta.textContent = agentDrawerMeta(agent, sandboxes);
}

function renderAgentDrawerHeader(inner, agent, approvalsCount) {
  var hero = el("div", "drawer-hero"), copy = el("div", "drawer-hero-copy");
  hero.appendChild(el("span", "who", initial(agent.name)));
  copy.appendChild(el("div", "drawer-hero-name", agent.name));
  copy.appendChild(el("div", "drawer-hero-meta", agentDrawerMeta(agent, mySandboxes(boxesKnown()))));
  hero.appendChild(copy);
  inner.appendChild(hero);

  var tabs = el("div", "drawer-tabs");
  [
    { key: "activity", label: t("ui.next.drawer.tab.activity") },
    { key: "approvals", label: t("ui.next.drawer.tab.approvals"), count: approvalsCount },
    { key: "identity", label: t("ui.next.drawer.tab.identity") },
    { key: "config", label: t("ui.next.drawer.tab.config") },
  ].forEach(function (tab) {
    var btn = el("button", "seg");
    btn.dataset.drawerTab = tab.key;
    btn.setAttribute("aria-pressed", String(agentDrawer.tab === tab.key));
    btn.appendChild(el("span", "", tab.label));
    if (tab.count) btn.appendChild(el("span", "count", tab.count));
    btn.addEventListener("click", function () { agentDrawer.tab = tab.key; renderMember(); });
    tabs.appendChild(btn);
  });
  inner.appendChild(tabs);
}

function renderAgentDrawerIdentity(inner, agent) {
  loadAgentDrawerMemory(agent.id);
  loadAgentDrawerSoul(agent.id);
  var cards = el("div", "drawer-cards");

  var soul = el("div", "drawer-card");
  soul.appendChild(el("div", "drawer-card-head", t("ui.next.drawer.soul")));
  if (agent.description) soul.appendChild(el("div", "drawer-card-body", agent.description));
  var soulBody = agentDrawer.soulText === null
    ? (t("ui.next.auto.reading"))
    : (agentDrawer.soulText || t("ui.next.drawer.soulEmpty"));
  soul.appendChild(el("div", "drawer-card-body", "SOUL.md · " + soulBody));
  var soulActs = el("div", "acts"), editSoul = el("button", "act", t("ui.next.drawer.editConfig"));
  editSoul.addEventListener("click", function () { agentDrawer.tab = "config"; renderMember(); });
  soulActs.appendChild(editSoul);
  soul.appendChild(soulActs);
  cards.appendChild(soul);

  var mem = el("div", "drawer-card");
  mem.appendChild(el("div", "drawer-card-head", t("ui.next.drawer.memory")));
  var memText = agentDrawer.memoryCount === null
    ? t("ui.next.auto.reading")
    : tCount("ui.next.drawer.memoryCount", agentDrawer.memoryCount) + (agentDrawer.memorySnippet ? " · " + agentDrawer.memorySnippet : "");
  mem.appendChild(el("div", "drawer-card-body", memText));
  var memActs = el("div", "acts"), openMem = el("button", "act", t("ui.next.drawer.openMemory"));
  openMem.addEventListener("click", function () { closeMember(); openSettingsPane("memory"); });
  memActs.appendChild(openMem);
  mem.appendChild(memActs);
  cards.appendChild(mem);

  inner.appendChild(cards);

  var cap = el("section", "setting");
  cap.appendChild(el("h2", "group", t("ui.next.drawer.capabilities")));
  var box = typeof boxById === "function" && agent.boxId ? boxById(agent.boxId) : null;
  var boxLine = el("div", "fact");
  boxLine.appendChild(el("span", "", t("ui.next.files.box")));
  boxLine.appendChild(el("span", "why", box ? (typeof sandboxTitle === "function" ? sandboxTitle(box) : box.name) : t("ui.next.config.default")));
  cap.appendChild(boxLine);

  var toolsCount = Array.isArray(agent.tools) ? agent.tools.length : (member.allTools || []).length;
  var toolLine = el("div", "fact");
  toolLine.appendChild(el("span", "", t("ui.next.member.tools")));
  var count = el("span", "why", agent.scopeId ? t("ui.next.auto.reading") : String(toolsCount));
  toolLine.appendChild(count);
  if (agent.scopeId) getJson("/api/scopes").then(function (got) {
    var row = (got.scopes || []).find(function (item) { return item.id === agent.scopeId; });
    count.textContent = !row ? t("ui.next.team.scopeUnknown") : row.tools ? scopeToolsText(row.tools) : String(toolsCount);
  }, function () { count.textContent = t("ui.next.team.scopeUnknown"); });
  cap.appendChild(toolLine);

  var acts = el("div", "acts");
  var toApps = el("button", "act", t("ui.pane.doors")), toSkills = el("button", "act", t("ui.pane.skills"));
  toApps.addEventListener("click", function () { closeMember(); openSettingsPane("doors"); });
  toSkills.addEventListener("click", function () { closeMember(); openSettingsPane("skills"); });
  acts.appendChild(toApps);
  if (settingsPanes().indexOf("skills") >= 0) acts.appendChild(toSkills);
  cap.appendChild(acts);
  inner.appendChild(cap);
}

function renderAgentDrawerActivity(inner, agent) {
  var rows = agentDrawerRows(agent.id);
  if (!rows.length) {
    inner.appendChild(el("p", "why", t("ui.next.drawer.noActivity")));
    return;
  }
  var list = el("div", "list");
  rows.forEach(function (row) {
    var item = typeof workRow === "function" ? workRow(row, false) : el("div", "row", row.title);
    list.appendChild(item);
  });
  inner.appendChild(list);
}

function renderAgentDrawerApprovals(inner, agent) {
  var items = agentDrawerApprovals(agent.id);
  if (!items.length) {
    inner.appendChild(el("p", "why", t("ui.next.drawer.noApprovals")));
    return;
  }
  var list = el("div", "list");
  items.forEach(function (item) {
    list.appendChild(typeof inboxRow === "function" ? inboxRow(item) : el("div", "row", item.title));
  });
  inner.appendChild(list);
}
`;
