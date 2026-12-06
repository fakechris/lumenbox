/**
 * Organisation 3-Pivot Topology Console UI (INV-2782):
 *   - Top summary bar (Members, Sandboxes, Team Sandboxes, Compute Machines)
 *   - Pivot 1: By Member (Member -> Personal & Team Sandboxes -> Hosting Machine + handover action)
 *   - Pivot 2: By Sandbox (Filter: All / Personal / Team Shared Sandbox)
 *   - Pivot 3: By Compute Machine (Machine health, hosted sandboxes, Admin blast-radius preview)
 * Regular members (`driver`) see a privacy-redacted Organisation Collaboration Map.
 */

export const NEXT_SET_TOPOLOGY_CSS = `
.topo-stats { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 10px; }
.topo-stat { padding: 12px 14px; border-radius: 12px; border: 1px solid var(--border); background: var(--surface); display: flex; flex-direction: column; gap: 2px; }
.topo-stat-val { font-size: 20px; font-weight: 700; }
.topo-stat-lbl { font-size: 12px; color: var(--muted); }
.topo-tabs { display: flex; gap: 6px; flex-wrap: wrap; align-items: center; }
.topo-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(290px, 1fr)); gap: 10px; }
.topo-card { display: flex; flex-direction: column; gap: 8px; padding: 13px 14px; border-radius: 12px; border: 1px solid var(--border); background: var(--surface); }
.topo-card-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.topo-card-title { font-weight: 600; font-size: 14px; display: flex; align-items: center; gap: 8px; }
.topo-chips { display: flex; flex-wrap: wrap; gap: 6px; }
.topo-impact { padding: 10px 12px; border-radius: 10px; background: var(--warn-soft); font-size: 12.5px; display: flex; flex-direction: column; gap: 4px; }
@media (max-width: 720px) { .topo-stats { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
`;

export const NEXT_SET_TOPOLOGY_JS = `
var topoUi = { data: null, loading: false, error: "", pivot: "members", sandboxFilter: "all", impactMachine: "" };

function loadTopoUi() {
  if (topoUi.loading) return;
  topoUi.loading = true;
  getJson("/api/org-topology").then(function (got) {
    topoUi.data = got;
    topoUi.error = "";
  }, function (error) {
    topoUi.error = error.message || "";
    topoUi.data = { viewMode: "collaboration_map", summary: { memberCount: 0, sandboxCount: 0, teamSandboxes: 0, machineCount: 0 }, members: [], sandboxes: [], machines: [] };
  }).then(function () {
    topoUi.loading = false;
    if (next.view === "settings" && settings.pane === "topology") render();
  });
}

function topoStatCard(label, value) {
  var card = el("div", "topo-stat");
  card.appendChild(el("span", "topo-stat-val", String(value)));
  card.appendChild(el("span", "topo-stat-lbl", label));
  return card;
}

function renderTopoMembers(data, admin) {
  var grid = el("div", "topo-grid");
  (data.members || []).forEach(function (m) {
    var card = el("div", "topo-card");
    card.dataset.topoMember = m.id;
    var head = el("div", "topo-card-head");
    var title = el("div", "topo-card-title");
    title.appendChild(el("span", "who", String(m.name || m.id).slice(0, 1).toUpperCase()));
    title.appendChild(el("span", "", m.name || m.id));
    head.appendChild(title);
    head.appendChild(el("span", "chip", m.active ? t("ui.next.topo.active") : t("ui.next.topo.inactive")));
    card.appendChild(head);

    if (m.teams && m.teams.length) {
      var tChips = el("div", "topo-chips");
      m.teams.forEach(function (team) { tChips.appendChild(el("span", "chip", team)); });
      card.appendChild(tChips);
    }
    var pCount = (m.personalSandboxes || []).length, teamCount = (m.teamSandboxes || []).length;
    card.appendChild(el("p", "why", t("ui.next.topo.memberSummary", { personal: pCount, team: teamCount })));

    var list = (m.personalSandboxes || []).concat(m.teamSandboxes || []);
    if (list.length) {
      var sChips = el("div", "topo-chips");
      list.forEach(function (sb) { sChips.appendChild(el("span", "chip", sb.name + " · " + sb.machineLabel)); });
      card.appendChild(sChips);
    }
    if (admin && !m.active && pCount > 0) {
      var acts = el("div", "acts");
      var ho = el("button", "act-primary", t("ui.next.topo.handoverBtn"));
      ho.addEventListener("click", function () { openSettingsPane("boxes"); });
      acts.appendChild(ho);
      card.appendChild(acts);
    }
    grid.appendChild(card);
  });
  return grid;
}

function renderTopoSandboxes(data, admin) {
  var wrap = el("div");
  var filters = el("div", "topo-tabs");
  ["all", "personal", "team"].forEach(function (f) {
    var btn = el("button", "seg", t("ui.next.topo.filter." + f));
    btn.setAttribute("aria-pressed", String(topoUi.sandboxFilter === f));
    btn.addEventListener("click", function () { topoUi.sandboxFilter = f; render(); });
    filters.appendChild(btn);
  });
  wrap.appendChild(filters);

  var grid = el("div", "topo-grid");
  var list = (data.sandboxes || []).filter(function (sb) {
    return topoUi.sandboxFilter === "all" || sb.kind === topoUi.sandboxFilter;
  });
  list.forEach(function (sb) {
    var card = el("div", "topo-card");
    card.dataset.topoSandbox = sb.id;
    var head = el("div", "topo-card-head");
    head.appendChild(el("span", "topo-card-title", sb.name || sb.id));
    head.appendChild(el("span", "chip", t(sb.kind === "team" ? "ui.next.devices.sandboxTeam" : "ui.next.devices.sandboxPersonal")));
    card.appendChild(head);
    card.appendChild(el("p", "why", sb.machineLabel + " · " + t("ui.first.state." + (sb.state || "ready"))));
    if (sb.agentNames && sb.agentNames.length) {
      var chips = el("div", "topo-chips");
      sb.agentNames.forEach(function (a) { chips.appendChild(el("span", "chip", a)); });
      card.appendChild(chips);
    }
    var acts = el("div", "acts");
    if (sb.isMine) {
      var filesBtn = el("button", "act", t("ui.next.devices.browseFiles"));
      filesBtn.addEventListener("click", function () { if (typeof files !== "undefined") files.boxId = sb.id; navigateView("files"); });
      acts.appendChild(filesBtn);
    }
    if (admin) {
      var manageBtn = el("button", "act", t("ui.next.topo.manageBoxes"));
      manageBtn.addEventListener("click", function () { openSettingsPane("boxes"); });
      acts.appendChild(manageBtn);
    }
    if (acts.childNodes.length) card.appendChild(acts);
    grid.appendChild(card);
  });
  wrap.appendChild(grid);
  return wrap;
}

function renderTopoMachines(data, admin) {
  var grid = el("div", "topo-grid");
  (data.machines || []).forEach(function (m) {
    var card = el("div", "topo-card");
    card.dataset.topoMachine = m.id;
    var head = el("div", "topo-card-head");
    head.appendChild(el("span", "topo-card-title", m.label || m.id));
    var st = el("span", "chip");
    if (m.status === "online") st.classList.add("done");
    else st.classList.add("need");
    st.textContent = t("ui.next.topo.machineStatus." + (m.status || "online"));
    head.appendChild(st);
    card.appendChild(head);
    card.appendChild(el("p", "why", m.backend + " · " + tCount("ui.next.topo.hostedCount", m.sandboxCount || 0)));

    if (admin) {
      var acts = el("div", "acts");
      var preview = el("button", "act", t("ui.next.topo.previewImpact"));
      preview.addEventListener("click", function () {
        topoUi.impactMachine = topoUi.impactMachine === m.id ? "" : m.id;
        render();
      });
      acts.appendChild(preview);
      card.appendChild(acts);
      if (topoUi.impactMachine === m.id) {
        var box = el("div", "topo-impact");
        box.appendChild(el("b", "", t("ui.next.topo.impactTitle")));
        var sbNames = (m.affectedSandboxes || []).map(function (s) { return s.name; }).join(", ") || "—";
        var memNames = (m.affectedMembers || []).join(", ") || "—";
        box.appendChild(el("span", "", t("ui.next.topo.impactSandboxes", { list: sbNames })));
        box.appendChild(el("span", "", t("ui.next.topo.impactMembers", { list: memNames })));
        card.appendChild(box);
      }
    }
    grid.appendChild(card);
  });
  return grid;
}

function renderTopologyPane(view) {
  if (topoUi.data === null && !topoUi.loading) {
    view.appendChild(el("p", "empty", t("ui.next.auto.reading")));
    loadTopoUi();
    return;
  }
  var admin = canOperateInstallation();
  var data = topoUi.data || { summary: {}, members: [], sandboxes: [], machines: [] };
  var sum = data.summary || {};

  var sec = el("section", "setting");
  sec.dataset.topologyWorkspace = "1";
  if (!admin) {
    sec.appendChild(el("p", "why", t("ui.next.topo.privacyNote")));
  }
  if (topoUi.error) sec.appendChild(el("p", "why", topoUi.error));

  var stats = el("div", "topo-stats");
  stats.appendChild(topoStatCard(t("ui.next.topo.statMembers"), sum.memberCount || 0));
  stats.appendChild(topoStatCard(t("ui.next.topo.statSandboxes"), sum.sandboxCount || 0));
  stats.appendChild(topoStatCard(t("ui.next.topo.statTeamSandboxes"), sum.teamSandboxes || 0));
  stats.appendChild(topoStatCard(t("ui.next.topo.statMachines"), sum.machineCount || 0));
  sec.appendChild(stats);

  var tabs = el("div", "topo-tabs");
  ["members", "sandboxes", "machines"].forEach(function (pivot) {
    var btn = el("button", "seg", t("ui.next.topo.pivot." + pivot));
    btn.dataset.topoPivot = pivot;
    btn.setAttribute("aria-pressed", String(topoUi.pivot === pivot));
    btn.addEventListener("click", function () { topoUi.pivot = pivot; render(); });
    tabs.appendChild(btn);
  });
  sec.appendChild(tabs);

  if (topoUi.pivot === "members") sec.appendChild(renderTopoMembers(data, admin));
  else if (topoUi.pivot === "sandboxes") sec.appendChild(renderTopoSandboxes(data, admin));
  else sec.appendChild(renderTopoMachines(data, admin));

  view.appendChild(sec);
}
`;
