/** Settings sections and access by role. */
import { SETTINGS_READ_JS } from "./pane-poll-ui.ts";

export const NEXT_SETTINGS_JS = `${SETTINGS_READ_JS}
var settings = { long: null, routines: null, setup: null, pane: "", returnView: "chat", me: null, filter: "" };

function canOperateInstallation() { return !!settings.me && settings.me.role === "admin"; }
function canDriveAgents() { return canOperateInstallation() || (!!settings.me && settings.me.role === "driver"); }
function settingsPanes() {
  var extra = typeof shellPanes === "function" ? shellPanes() : [];
  var org = typeof isOrganisation === "function" && isOrganisation();
  if (canOperateInstallation()) {
    // Settings → Organisation leads an Admin's list on an organisation (INV-2311).
    if (org && typeof inOrganisationApp === "function" && inOrganisationApp()) {
      return ["mine","appearance","memory","doors","boxes","skills","vault","supervision"].concat(extra);
    }
    var base = SETTING_PANES.filter(function (key) { return key !== "topology" || org; });
    return (org ? ["organisation"] : []).concat(base, extra);
  }
  if (canDriveAgents()) {
    var member = typeof DRIVER_SETTINGS_PANES !== "undefined" ? DRIVER_SETTINGS_PANES.slice() : ["mine", "memory", "doors", "boxes", "skills", "vault", "supervision"];
    return member.concat(["appearance"], org ? ["topology"] : [], extra);
  }
  return ["mine", "appearance"]; // a viewer may connect a phone, so they see and remove theirs here
}
/** What a page is for, for whoever reads it: in an organisation Settings holds only their own things, a viewer's fewest. */
function settingsPaneAbout(key) {
  if (key === "mine" && settings.me && !canDriveAgents()) return t("ui.next.mine.viewerAbout");
  return t("ui.pane." + key + (isOrganisation() ? ".about.org" : ".about"));
}

function numberField(labelText, value, min, max) {
  var label = el("label", "", labelText), input = el("input");
  input.type = "number"; input.min = String(min); input.max = String(max); input.step = "1"; input.value = String(value);
  label.appendChild(input);
  return { label: label, input: input };
}

function settingsPane(key) { return Object.hasOwn(NATIVE_PANES, key) ? key : ""; }
function leaveSettingsPane() {
  var key = settings.pane;
  settings.pane = "";
  if (key === "memory") resetMemory();
  if (key === "audit") activity.poll.close();
  if (key === "supervision") closeSupervisionRuns();
}

function openSettingsPane(key, tab) {
  if (typeof orgEditor !== "undefined" && orgEditor) {
    var target = {team:"access",organisation:"identity",boxes:"boxes",doors:orgEditor==="extensions"?"apps":"channels",vault:"credentials",skills:"skills",topology:"topology",audit:"audit"}[key];
    if (target) window.parent.location.hash=target;
    return;
  }
  if (typeof adminDestination === "function") {
    var href = adminDestination(key,tab);
    if (href) { location.assign(href); return; }
  }
  if (key && settingsPanes().indexOf(key) < 0) return;
  if (key === "model" && typeof model !== "undefined") {
    model.draft = null; model.draftDirty = false; model.defaultsDraft = null; model.defaultsDirty = false; model.fallbackDraft = null; model.fallbackDirty = false;
    if (model.config !== null) loadModel({ force: true, resetAll: true });
  }
  if (key === "doors" && tab === "chat") doorsTab = tab;
  if (key === "boxes" && tab === "environment") boxSet.tab = tab;
  if (key === "topology") { topoUi.data = null; topoUi.error = ""; }
  if (key === "boxes" && boxSet.config !== null) loadBoxSet();
  if (key === "machine") thisComputer.view = null; // read afresh: the switch and the list change from the app
  navigateView("settings", key);
}

function renderSettingsPaneContent(stage, key, admin) {
  // The roster signals a change, but only the pane's own endpoint decides which
  // agents it may offer. Refresh once per visible membership, name or box change.
  function followRoster(cache, populated, load) {
    var stamp = JSON.stringify(Object.values(next.agents || {}).map(function (a) { return [a.id, a.name, a.boxId]; }));
    var previous = cache.roster;
    cache.roster = stamp;
    if (previous !== undefined && previous !== stamp && (populated || cache.request)) load();
  }
  if (admin && (key === "doors" || key === "organisation") && typeof doors !== "undefined") followRoster(doors, doors.data, loadDoors);
  if (key === "memory" && typeof memory !== "undefined") followRoster(memory, memory.agents, loadMemory);
  if (key === "supervision" && typeof supervision !== "undefined") followRoster(supervision, supervision.data, loadSupervision);
  if (NATIVE_PANES[key]) NATIVE_PANES[key](stage);
}

/** The pane Settings shows: the one chosen, or the first when none is (Settings opened from the side has chosen none). */
function settingsShown() { var panes = settingsPanes(); return panes.indexOf(settings.pane) >= 0 ? settings.pane : panes[0]; }

function renderSettings(view, sysStage) {
  var panes = settingsPanes(), admin = canOperateInstallation(), isSys = typeof sysStage === "function";
  if (typeof adminDestination === "function" && admin) {
    if (!settings.setup) { view.appendChild(el("p","empty",t("ui.next.auto.reading"))); return; }
    var destination = adminDestination(isSys ? "system" : settings.pane);
    if (destination) { location.replace(destination); return; }
  }
  if (!panes.length && !isSys) return;
  var active = isSys ? "system" : settingsShown();
  var shell = el("div", "settings-shell"), nav = el("nav", "settings-nav"), stage = el("div", "settings-stage");
  nav.setAttribute("aria-label", t("ui.next.side.settings"));
  var filterInput = el("input", "settings-nav-search");
  filterInput.type = "search";
  filterInput.value = settings.filter || "";
  filterInput.placeholder = t("ui.next.settings.filterPlaceholder");
  filterInput.dataset.settingsFilter = "1";
  filterInput.dataset.focusOnly = "1"; // its words are settings.filter, which Clear changes too; somebody typing in it stays in it when the page is drawn again (INV-3905)
  filterInput.setAttribute("aria-label", t("ui.next.settings.filterPlaceholder"));
  filterInput.addEventListener("input", function () {
    settings.filter = filterInput.value;
    render();
  });
  filterInput.addEventListener("keydown", function (event) {
    if (event.key === "Escape" && (filterInput.value || settings.filter)) {
      event.preventDefault();
      event.stopPropagation();
      filterInput.value = "";
      settings.filter = "";
      render();
    }
  });
  nav.appendChild(filterInput);
  // An organisation's Admin finds only their own things here; what is the organisation's is in the console, one item away.
  var console2 = typeof inOrganisationApp === "function" && inOrganisationApp();
  var q = String(settings.filter || "").trim().toLowerCase();
  var matchesPane = function (key) {
    if (!q) return true;
    return (t("ui.pane." + key) + " " + settingsPaneAbout(key) + " " + key).toLowerCase().indexOf(q) >= 0;
  };
  var groups = typeof settingsGroupsFor === "function" ? settingsGroupsFor(panes) : [{ key: "general", panes: panes }];
  var compact = el("select", "settings-compact");
  compact.setAttribute("aria-label", t("ui.next.side.settings"));
  function addOption(parent, key) {
    var option = el("option", "", t("ui.pane." + key));
    option.value = key;
    option.selected = key === active;
    parent.appendChild(option);
  }
  compact.addEventListener("change", function () {
    settings.filter = "";
    if (compact.value === "admin") location.assign("/admin#home");
    else if (compact.value === "system") { system.state = null; navigateView("system"); }
    else openSettingsPane(compact.value);
  });
  nav.appendChild(compact);
  var shownNav = 0;
  groups.forEach(function (group) {
    var options = el("optgroup");
    options.label = t("ui.next.settings.group." + group.key);
    group.panes.forEach(function (key) { addOption(options, key); });
    compact.appendChild(options);
    var matched = group.panes.filter(matchesPane);
    if (!matched.length) return;
    shownNav += matched.length;
    var box = el("div", "settings-group");
    box.dataset.settingsGroup = group.key;
    box.appendChild(el("div", "settings-group-title", t("ui.next.settings.group." + group.key)));
    matched.forEach(function (key) {
      var item = el("button", "settings-item");
      item.dataset.settingsPane = key;
      if (key === active) item.setAttribute("aria-current", "page");
      item.appendChild(el("span", "", t("ui.pane." + key)));
      item.addEventListener("click", function () { openSettingsPane(key); });
      box.appendChild(item);
    });
    nav.appendChild(box);
  });
  if (console2) {
    var toConsole = el("option", "", t("ui.org.console.everything") + " ↗");
    toConsole.value = "admin"; compact.appendChild(toConsole);
    // With words typed into the filter, the console's pages of that name too: what moved there is still found from here.
    var pages = q ? adminPagesFor(q) : ["home"];
    if (pages.length) {
      var beside = el("div", "settings-group");
      beside.dataset.settingsGroup = "console";
      beside.appendChild(el("div", "settings-group-title", t("ui.next.settings.group.org")));
      pages.forEach(function (key) {
        var go = el("a", "settings-item", t(q ? ADMIN_PAGES[key] : "ui.org.console.everything"));
        go.href = "/admin#" + key; go.target = "_blank"; go.rel = "noopener"; go.dataset.consolePage = key;
        beside.appendChild(go);
      });
      shownNav += pages.length;
      nav.appendChild(beside);
    }
  }
  if (admin && !console2) addOption(compact, "system");
  if (admin && !console2 && matchesPane("system")) {
    shownNav += 1;
    var sysGroup = el("div", "settings-group"), status = el("button", "settings-item");
    sysGroup.dataset.settingsGroup = "system";
    sysGroup.appendChild(el("div", "settings-group-title", t("ui.next.settings.group.system")));
    status.dataset.settingsPane = "system";
    if (active === "system") status.setAttribute("aria-current", "page");
    status.appendChild(el("span", "", t("ui.next.side.system")));
    status.addEventListener("click", function () { system.state = null; navigateView("system"); });
    sysGroup.appendChild(status);
    nav.appendChild(sysGroup);
  }
  if (!q || (t("ui.next.help") + " " + t("ui.manual")).toLowerCase().includes(q)) {
    nav.appendChild($("settings-help").content.cloneNode(true));
    shownNav++;
  }
  if (q && shownNav === 0) {
    var emptyNav = el("div", "settings-nav-empty");
    emptyNav.setAttribute("data-settings-filter-empty", "1");
    emptyNav.appendChild(el("span", "", t("ui.next.settings.filterEmpty")));
    var clearBtn = el("button", "act", t("ui.next.settings.filterClear"));
    clearBtn.addEventListener("click", function () { settings.filter = ""; render(); });
    emptyNav.appendChild(clearBtn);
    nav.appendChild(emptyNav);
  }
  var head = el("div", "settings-stage-head"), headCopy = el("div");
  headCopy.appendChild(el("h2", "", t("ui.pane." + active)));
  headCopy.appendChild(el("p", "", settingsPaneAbout(active)));
  head.appendChild(headCopy);
  if (typeof returnFromSettings === "function") {
    var back = el("button", "act", t("ui.next.settings.backToChat"));
    back.addEventListener("click", returnFromSettings);
    head.appendChild(back);
  }
  stage.appendChild(head);
  if (isSys) {
    sysStage(stage);
  } else {
    if (!admin && new URLSearchParams(location.search).has("orgOffer")) {
      var permission = el("p", "note", t("ui.next.orgSkills.reviewPermission"));
      permission.setAttribute("role", "status");
      stage.appendChild(permission);
    }
    if (active !== "model" && typeof model !== "undefined") { model.draft = null; model.draftDirty = false; model.defaultsDraft = null; model.defaultsDirty = false; model.fallbackDraft = null; model.fallbackDirty = false; }
    renderSettingsPaneContent(stage, active, admin);
  }
  shell.appendChild(nav);
  shell.appendChild(stage);
  view.appendChild(shell);
  // All shortcut destinations, including asynchronously loaded ones, must be mounted before focus.
  if (!isSys && typeof focusOrganisationTarget === "function") focusOrganisationTarget(stage);
}

/** The long-work settings, read whole through their slot (page-read.ts) and written through it: a save's answer is what is shown, or they are read again. */
function loadLongWork() { readLatest(slotIn(settings, "longRead"), "/api/long-work", function (got) { settings.long = got; if (next.view === "settings") render(); }, failed); }
function saveLongWork(body) {
  writeLatest(slotIn(settings, "longRead"), postJson("/api/long-work", body), { whole: function (got) { settings.long = got; render(); }, again: loadLongWork, done: function () { toast(t("ui.next.settings.saved")); }, failed: failed });
}
function renderLongWork(view) {
  if (!settings.long) {
    if (!readAsking(slotIn(settings, "longRead"), "/api/long-work")) loadLongWork();
    return;
  }
  // One rough choice; the numbers behind it are for whoever wants them, folded away.
  var long = el("section", "setting"), head = el("div", "setting-head"), left = el("div", "setting-head-left");
  long.setAttribute("data-setting-card", "long-work");
  var fields = el("div", "fields"), save = el("button", "act-primary", t("ui.next.settings.save")), levels = el("div", "acts"), own = el("details", "fold");
  var slices = numberField(t("ui.next.settings.slices"), settings.long.continuations, 0, 1000);
  var hours = numberField(t("ui.next.settings.hours"), settings.long.activeHours, 1, 168);
  left.appendChild(el("h2", "group", t("ui.next.settings.long")));
  var effortWord = settings.long.custom ? t("ui.next.model.effortCustom") : t("ui.next.settings.effort." + (settings.long.effort || "standard"));
  left.appendChild(el("span", "chip", effortWord));
  head.appendChild(left);
  long.appendChild(head);
  long.appendChild(el("p", "why", t("ui.next.settings.effortNote")));
  ["lean", "standard", "open"].forEach(function (level) {
    var pick = el("button", "seg", t("ui.next.settings.effort." + level));
    pick.setAttribute("aria-pressed", String(!settings.long.custom && settings.long.effort === level));
    pick.addEventListener("click", function () { saveLongWork({ effort: level }); });
    levels.appendChild(pick);
  });
  long.appendChild(levels);
  long.appendChild(el("p", "why", t("ui.next.settings.default", { slices: settings.long.continuations, hours: settings.long.activeHours })));
  own.appendChild(el("summary", "", t("ui.next.settings.ownNumbers")));
  own.appendChild(el("p", "why", t("ui.next.settings.longNote")));
  fields.appendChild(slices.label); fields.appendChild(hours.label);
  own.appendChild(fields);
  save.addEventListener("click", function () {
    saveLongWork({ continuations: Number(slices.input.value), activeHours: Number(hours.input.value) });
  });
  own.appendChild(save); own.open = !!settings.long.custom;
  long.appendChild(own);
  view.appendChild(long);
}

function renderAppearancePane(stage) {
  var content = $("preferences").content.cloneNode(true);
  var theme = content.querySelector("#theme"), lang = content.querySelector("#lang");
  theme.value = document.documentElement.getAttribute("data-theme");
  theme.addEventListener("change", function () {
    document.documentElement.setAttribute("data-theme", theme.value);
    try { localStorage.setItem("lumen-theme", theme.value); } catch (error) {}
  });
  lang.value = "{{@locale}}";
  lang.addEventListener("change", function () {
    document.cookie = "lumen-lang=" + lang.value + "; path=/; max-age=31536000; samesite=lax";
    var url = new URL(location.href);
    url.searchParams.delete("lang");
    location.replace(url.href);
  });
  stage.appendChild(content);
}

var SETTING_PANES = ["model", "appearance", "boxes", "doors", "skills", "vault", "topology", "team", "audit", "mine", "memory", "supervision", "guests"];
var NATIVE_PANES = {
  appearance: renderAppearancePane,
  mine: renderMinePane, model: renderModelPane, doors: renderDoorsPane, team: renderTeamPane, audit: renderAuditPane, boxes: renderBoxesPane,
  memory: renderMemoryPane, supervision: renderSupervisionPane, guests: renderGuestsPane, machine: renderMachinePane, organisations: renderOrganisationsPane, organisation: renderOrganisationPane,
  skills: renderSkillsPane, vault: renderVaultPane, topology: renderTopologyPane,
};
`;
