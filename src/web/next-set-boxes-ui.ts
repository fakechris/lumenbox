/**
 * The computers the agents work on, as an admin sets them up, on the rebuilt page (INV-1825): the
 * image this installation's own box runs and updating it, its CPU ceiling, starting it over, running
 * commands on the person's own machine, attaching another computer, and who may use each. What a
 * person does every day with a computer is in the computers view; this is its set-up.
 */
export const NEXT_SET_BOXES_JS = `
var boxSet = { config: null, image: null, limits: null, list: null, error: "", note: "", timer: 0, confirming: "", tab: "overview" };

function loadBoxImage() {
  clearTimeout(boxSet.timer);
  var request = boxSet.request = getJson("/api/box/image");
  request.then(function (image) {
    if (request !== boxSet.request) return;
    boxSet.image = image;
    if (next.view === "boxes" || (typeof orgEditor !== "undefined" && orgEditor === "resources")) {
      render();
      if (image.running) boxSet.timer = setTimeout(loadBoxImage, 3000);
      else if (boxSet.updating) { boxSet.updating = false; refresh(); }
    }
  }, function (error) {
    if (request !== boxSet.request) return;
    boxSet.image = null;
    if (next.view === "boxes" || (typeof orgEditor !== "undefined" && orgEditor === "resources")) failed(error);
  });
}
/** The sandbox's limits, read whole through their slot (page-read.ts): what a save left is not replaced by a read asked before it. */
function readBoxLimits() {
  readLatest(slotIn(boxSet, "limitsRead"), "/api/box/limits", function (got) {
    boxSet.limits = got;
    if (next.view === "boxes" || (typeof orgEditor !== "undefined" && orgEditor === "resources")) render();
  }, failed);
}
function loadBoxManagement() {
  loadBoxImage();
  readBoxLimits();
}

function loadBoxSet() {
  readLatest(slotIn(boxSet, "read:/api/config"), "/api/config", function (got) { boxSet.config = got; boxSet.error = ""; }, function (error) { boxSet.config = {}; boxSet.error = error.message; })
    .then(function (outcome) { if (outcome !== "old" && next.view === "settings") render(); });
  var also = function (path, keep) { readLatest(slotIn(boxSet, "read:" + path), path, function (got) { keep(got); if (next.view === "settings") render(); }, function () {}); };
  also("/api/boxes?lang={{@locale}}", function (got) {
    boxSet.list = got;
    if (got.backend === "kubernetes") {
      also("/api/boxes/stranded", function (stranded) { boxSet.stranded = stranded.agents; });
    }
  });
  loadBoxMore();
}

/** Whether an image has something newer to move to, and what to say of it. An image that has to be downloaded is not "ready", whether or not a box runs (INV-2896). */
function imageWord(state) {
  if (!state) return "unknown";
  if (state.ahead) return "ahead";
  if (state.runningId && state.expectedId && state.runningId === state.expectedId) return "current";
  return state.needsPull ? "pull" : state.available ? "ready" : "behind";
}

function imageBlock() {
  if (!boxSet.image) return null;
  var box = el("section", "setting"), image = boxSet.image, state = image.state || {}, acts = el("div", "acts"), backup = el("input"), keep = el("label", "tool");
  box.appendChild(el("h2", "group", t("ui.next.boxset.image")));
  var upgradeApp = state.compatibility === "upgrade-app";
  if (upgradeApp) box.appendChild(el("p", "needbox", t("ui.versions.upgradeApp")));
  else if (state.compatibility === "upgrade-box") box.appendChild(el("p", "needbox", t("ui.versions.incompatible")));
  else if (state.available && !image.running) box.appendChild(el("p", "why", t("ui.next.boxset.available")));
  box.appendChild(fact(t("ui.next.boxset.running"), state.runningVersion || state.runningRef || "—"));
  if (!upgradeApp) box.appendChild(fact(t("ui.next.boxset.expected"), (state.expectedVersion || state.expectedRef || "—") + " · " + t("ui.next.boxset.image." + imageWord(image.state))));
  if (image.last) {
    var last = image.last, outcome = t("ui.next.boxset.result." + last.outcome);
    box.appendChild(el("p", "why", t("ui.next.boxset.last", { outcome: outcome, when: new Date(last.at).toLocaleString("{{@locale}}") })));
    if (last.detail) {
      var details = el("details", "fold");
      details.appendChild(el("summary", "", t("ui.next.boxset.result.details")));
      details.appendChild(el("pre", "raw", last.detail));
      box.appendChild(details);
    }
  }
  if (image.running) {
    box.appendChild(el("div", "needbox", t("ui.next.boxset.updating")));
    // Every line the server kept, in a box that scrolls. It stays at the newest line until the person scrolls up to read,
    // and then stays where they are across the page's reads of the progress; back at the end, it follows again.
    var log = el("pre", "raw"); log.textContent = (image.progress || []).join(String.fromCharCode(10)); box.appendChild(log);
    log.addEventListener("scroll", function () { boxSet.logTop = log.scrollTop + log.clientHeight >= log.scrollHeight - 4 ? undefined : log.scrollTop; });
    var place = function () { log.scrollTop = boxSet.logTop === undefined ? log.scrollHeight : boxSet.logTop; };
    if (typeof requestAnimationFrame === "function") requestAnimationFrame(place); else setTimeout(place, 0); // after it is on the page: a node not yet there has nothing to scroll
    return box;
  }
  boxSet.logTop = undefined; // the next update's log starts at its newest line
  // The server's one default (INV-1906); a tick, once made, outlives the redraw "update now" asks through.
  backup.type = "checkbox"; backup.checked = boxSet.backup !== undefined ? boxSet.backup : image.backupByDefault === true;
  backup.addEventListener("change", function () { boxSet.backup = backup.checked; });
  keep.className = "box-backup-check";
  var keepCopy = el("span", "box-backup-copy");
  keepCopy.appendChild(el("span", "", t("ui.next.boxset.backup")));
  keepCopy.appendChild(el("span", "why", t("ui.next.boxset.backupWhy")));
  keep.appendChild(backup); keep.appendChild(keepCopy);
  var check = el("button", "act", t("ui.next.boxset.check")), later = el("button", "act-primary", t("ui.next.boxset.whenIdle")), now = el("button", "act", t("ui.next.boxset.now"));
  var start = function (body) {
    postJson("/api/box/image/update", body).then(function () {
      boxSet.confirming = ""; boxSet.backup = undefined; boxSet.updating = true; loadBoxImage();
    }, function (error) { failed(error); loadBoxImage(); });
  };
  check.addEventListener("click", function () { check.disabled = true; postJson("/api/box/image/check", {},
      undefined, { keepEdits: true }).then(function (got) { boxSet.image = got; refresh(); }, function (error) { check.disabled = false; failed(error); }); });
  later.addEventListener("click", function () { start({ whenIdle: true, backup: backup.checked }); });
  now.addEventListener("click", function () {
    // Interrupting running work is said, and asked for twice.
    if (boxSet.confirming !== "now") { boxSet.confirming = "now"; render(); return; }
    start({ interrupt: true, backup: backup.checked });
  });
  if (boxSet.confirming === "now") { now.className = "act-danger"; now.textContent = t("ui.next.boxset.nowSure"); }
  acts.appendChild(check);
  if (!upgradeApp && !state.ahead && imageWord(image.state) !== "current") { acts.appendChild(later); acts.appendChild(now); box.appendChild(keep); }
  box.appendChild(acts);
  return box;
}

function limitsAndResetBlock() {
  var box = el("section", "setting"), limits2 = boxSet.limits;
  box.appendChild(el("h2", "group", t("ui.next.boxset.resources")));
  if (limits2) {
    var cpus = el("input"), save = el("button", "act", t("ui.next.settings.save")), row = el("div", "acts");
    cpus.value = limits2.chosen || ""; cpus.placeholder = limits2.default || ""; cpus.disabled = !!limits2.fromEnvironment; cpus.inputMode = "decimal";
    save.disabled = cpus.disabled;
    save.addEventListener("click", function () {
      writeLatest(slotIn(boxSet, "limitsRead"), postJson("/api/box/limits", { cpus: cpus.value.trim() || null }), {
        whole: function (got) { boxSet.limits = got; render(); }, again: readBoxLimits, done: function () { toast(t("ui.next.settings.saved2")); }, failed: failed });
    });
    row.appendChild(cpus); row.appendChild(save);
    box.appendChild(labelled(t("ui.next.boxset.cpus", { engine: limits2.engine === null || limits2.engine === undefined ? "?" : limits2.engine }), row));
    if (limits2.fromEnvironment) box.appendChild(el("p", "why", t("ui.next.boxset.cpusFromEnv")));
    if (limits2.notApplied) box.appendChild(el("p", "why", limits2.notApplied));
  }
  var name = limits2 && limits2.container;
  if (!name) return box;
  var fold = el("details", "fold"), body = el("div", "fold-body"), typed = el("input"), reset = el("button", "act-danger", t("ui.next.boxset.reset"));
  fold.appendChild(el("summary", "", t("ui.next.boxset.resetTitle")));
  body.appendChild(el("p", "guidance", t("ui.next.boxset.resetNote")));
  typed.autocomplete = "off"; typed.spellcheck = false;
  reset.addEventListener("click", function () {
    if (!typed.value.trim()) { typed.focus(); return; }
    postJson("/api/box/reset", { confirm: typed.value.trim() }).then(function () { toast(t("ui.next.boxset.resetStarted")); loadBoxManagement(); }, failed);
  });
  body.appendChild(labelled(t("ui.next.boxset.resetLabel", { name: name }), typed));
  body.appendChild(reset); fold.appendChild(body); box.appendChild(fold);
  return box;
}

/** Settings of this pane that are saved with the installation's configuration and take effect after a restart. */
function hostBlock() {
  var config = boxSet.config || {}, saved = config.config || {}, host = config.hostExec || {}, box = el("section", "setting");
  if (!(settings.me && settings.me.role === "admin")) return null;
  var head = el("div", "setting-head");
  var on = el("input"), onLabel = el("label", "tool"), cwd = el("input"), startup = el("input"), startupLabel = el("label", "tool"), image = el("input"), save = el("button", "act-primary", t("ui.next.settings.save"));
  head.appendChild(el("h2", "group", t("ui.next.boxset.host")));
  box.appendChild(head);
  on.type = "checkbox"; on.checked = !!host.enabled; onLabel.appendChild(on); onLabel.appendChild(document.createTextNode(" " + t("ui.next.boxset.hostOn")));
  cwd.value = host.cwd || ""; cwd.placeholder = t("ui.next.boxset.hostDir");
  startup.type = "checkbox"; startup.checked = !!saved.startupItem; startupLabel.appendChild(startup); startupLabel.appendChild(document.createTextNode(" " + t("ui.next.boxset.startup")));
  image.value = saved.boxImage || ""; image.placeholder = t("ui.next.boxset.imageDefault");
  box.appendChild(startupLabel); box.appendChild(labelled(t("ui.next.boxset.imageOverride"), image));
  // Legacy hostExec door folded away unless still enabled; everyday local access lives in Settings → This computer (INV-2394).
  var legacy = el("details", "fold"), legacyBody = el("div", "fold-body");
  legacy.setAttribute("data-legacy-host-fold", "1");
  legacy.open = !!host.enabled;
  legacy.appendChild(el("summary", "", t("ui.next.boxes.legacyHostFold")));
  var moved = el("p", "tc-note", t("ui.tc.hostMoved")), goRow = el("div", "acts"), go = el("button", "act", t("ui.tc.openMachine"));
  go.addEventListener("click", function () { openSettingsPane("machine"); });
  goRow.appendChild(go);
  legacyBody.appendChild(moved); legacyBody.appendChild(goRow);
  legacyBody.appendChild(onLabel); legacyBody.appendChild(labelled(t("ui.next.boxset.hostDirLabel"), cwd));
  if (host.unavailableReason) legacyBody.appendChild(el("p", "guidance", host.unavailableReason === "Host execution is turned off. An operator enables it in Settings." ? t("ui.next.boxset.hostOff") : host.unavailableReason));
  legacy.appendChild(legacyBody); box.appendChild(legacy);
  if (boxSet.note) box.appendChild(el("p", "why", boxSet.note));
  var acts = el("div", "acts");
  save.addEventListener("click", function () {
    if (on.checked && !cwd.value.trim()) { cwd.focus(); toast(t("ui.next.boxset.hostNeedsDir")); return; }
    // Only this pane's settings are sent: what is not named, the server leaves as it is.
    var body = { hostExec: { enabled: on.checked, cwd: cwd.value.trim() || null }, startupItem: startup.checked, boxImage: image.value.trim() || null };
    postJson("/api/config", body).then(function (got) { boxSet.note = got.restartNeeded ? t("ui.next.doors.restart") : (got.note || t("ui.next.settings.saved2")); loadBoxSet(); }, function (error) {
      // The model may be what is not in effect; this pane's own settings were saved and wait for a restart.
      if (error.data && error.data.saved) { boxSet.note = t("ui.next.doors.restart"); loadBoxSet(); } else failed(error);
    });
  });
  acts.appendChild(save);
  if (boxSet.note === t("ui.next.doors.restart")) {
    var restart = el("button", "act", t("ui.next.boxset.restart"));
    restart.addEventListener("click", function () { postJson("/api/restart", {}).then(function () { toast(t("ui.next.boxset.restarting")); }, failed); });
    acts.appendChild(restart);
  }
  box.appendChild(acts);
  return box;
}

/** Another computer attached to this installation, and who may use each one. */
function attachBlock() {
  var box = el("section", "setting");
  box.appendChild(el("h2", "group", t("ui.next.boxset.attached")));
  var fold = el("details", "fold"), body = el("div", "fold-body"), name = el("input"), url = el("input"), token = el("input"), go = el("button", "act", t("ui.next.boxset.attach"));
  fold.appendChild(el("summary", "", t("ui.next.boxset.attachTitle")));
  token.type = "password"; token.autocomplete = "off"; url.placeholder = t("ui.next.boxset.urlPlaceholder");
  go.addEventListener("click", function () {
    var missing = [name, url, token].filter(function (input) { return !input.value.trim(); })[0];
    if (missing) { missing.focus(); return; }
    go.disabled = true;
    postJson("/api/boxes/attach", { name: name.value.trim(), baseUrl: url.value.trim(), token: token.value.trim(), displayFloor: 1 }).then(function () {
      token.value = ""; toast(t("ui.next.boxset.attachedOk")); readAgain(["boxes", "state"]);
    }, function (error) { token.value = ""; go.disabled = false; failed(error); });
  });
  [el("p", "why", t("ui.next.boxset.attachNote")), labelled(t("ui.next.member.name"), name), labelled(t("ui.next.boxset.url"), url), labelled(t("ui.next.boxset.token"), token), go].forEach(function (node) { body.appendChild(node); });
  fold.appendChild(body); box.appendChild(fold);
  return box;
}

function clusterBlock() {
  var section = el("section", "setting");
  section.appendChild(fact(t("ui.next.boxset.backend"), "Kubernetes"));
  section.appendChild(fact(t("ui.next.boxset.namespace"), boxSet.list.namespace));
  return section;
}

/**
 * Agents an earlier version made in this installation's own box, which cannot run here (INV-2310):
 * named, kept, and deleted on the Admin's word, their records archived.
 */
function strandedBlock() {
  var agents = boxSet.stranded || [];
  if (!agents.length) return null;
  var section = el("section", "setting"), remove = el("button", "act", t("ui.personal.strandedDelete"));
  section.appendChild(el("h2", "group", t("ui.personal.strandedTitle")));
  section.appendChild(el("p", "why", t("ui.personal.stranded", { names: agents.map(function (agent) { return agent.name; }).join(", ") })));
  remove.addEventListener("click", function () {
    var sure = el("button", "act-danger", t("ui.personal.strandedSure"));
    sure.addEventListener("click", function () {
      sure.disabled = true;
      postJson("/api/boxes/stranded/delete", { agentIds: agents.map(function (agent) { return agent.id; }) }).then(function () { boxSet.stranded = []; loadBoxSet(); readAgain(["boxes", "state"]); }, failed);
    });
    remove.replaceWith(sure);
  });
  section.appendChild(remove);
  return section;
}

/** The box region and timezone: which mirrors and clock the box uses. */
function regionBlock() {
  var config = boxSet.config || {}, saved = config.config || {}, box = el("section", "setting");
  if (!canOperateInstallation() || saved.boxRegion === undefined) return null;
  box.appendChild(el("h2", "group", t("ui.next.boxset.region")));
  box.appendChild(el("p", "guidance", t("ui.next.boxset.regionNote")));
  var region = el("select"), tz = el("input"), save = el("button", "act-primary", t("ui.next.settings.save"));
  [["", t("ui.next.boxset.regionNone")], ["cn", t("ui.next.boxset.regionCn")], ["global", t("ui.next.boxset.regionGlobal")]].forEach(function (pair) {
    var opt = el("option", "", pair[1]); opt.value = pair[0]; if (pair[0] === (saved.boxRegion || "")) opt.selected = true;
    region.appendChild(opt);
  });
  tz.value = saved.boxTimezone || ""; tz.placeholder = t("ui.next.boxset.tzPlaceholder");
  box.appendChild(labelled(t("ui.next.boxset.regionLabel"), region));
  box.appendChild(labelled(t("ui.next.boxset.tzLabel"), tz));
  save.addEventListener("click", function () {
    var body = { boxRegion: region.value || null, boxTimezone: tz.value.trim() || null };
    postJson("/api/config", body).then(function (got) {
      toast(t(got.recreateNeeded ? "ui.next.boxset.regionSaved" : "ui.next.settings.saved2"));
      loadBoxSet();
      readAgain(["boxes", "state"]);
    }, failed);
  });
  box.appendChild(save);
  return box;
}

function renderBoxesPane(view) {
  if (typeof inOrganisationApp === "function" && inOrganisationApp()) {
    adminShortcut(view,"resources"); renderDevicesLayeredWorkspace(view); return;
  }
  if (!canOperateInstallation()) {
    if (typeof renderDevicesLayeredWorkspace === "function") renderDevicesLayeredWorkspace(view);
    return;
  }
  if (boxSet.config === null) {
    if (typeof renderDevicesLayeredWorkspace === "function") renderDevicesLayeredWorkspace(view);
    var loading = el("p", "empty", t("ui.next.auto.reading"));
    loading.id = "org-admin-boxes"; loading.setAttribute("tabindex", "-1");
    view.appendChild(loading);
    if (!readAsking(slotIn(boxSet, "read:/api/config"), "/api/config")) loadBoxSet();
    return;
  }
  // Configuration may have arrived before the installation type on a direct link.
  if (typeof boxMore !== "undefined" && boxMore.waitingForSetup && isOrganisation()) loadBoxMore(true);
  if (boxSet.error) view.appendChild(el("p", "setting-error", boxSet.error));
  var hasQuotasTab = isOrganisation() || (typeof boxMore !== "undefined" && Array.isArray(boxMore.nodes) && boxMore.nodes.length > 0);
  var tabEntries = [
    ["overview", t("ui.next.boxes.tab.overview")],
    ["environment", t("ui.next.boxes.tab.environment")],
  ];
  if (hasQuotasTab) tabEntries.push(["quotas", t("ui.next.boxes.tab.quotas")]);
  if (typeof organisationPendingTarget !== "undefined" && organisationPendingTarget === "org-admin-boxes" && hasQuotasTab) {
    boxSet.tab = "quotas";
  }
  var active = tabEntries.some(function (e) { return e[0] === boxSet.tab; }) ? boxSet.tab : "overview";
  var tabs = el("div", "settings-subtabs");
  tabEntries.forEach(function (entry) {
    var btn = el("button", "seg", entry[1]);
    btn.setAttribute("data-boxes-tab", entry[0]);
    if (btn.dataset) btn.dataset.boxesTab = entry[0];
    btn.setAttribute("aria-pressed", String(active === entry[0]));
    btn.addEventListener("click", function () {
      if (typeof organisationPendingTarget !== "undefined") organisationPendingTarget = "";
      boxSet.tab = entry[0]; render();
    });
    tabs.appendChild(btn);
  });
  view.appendChild(tabs);

  var backend = boxSet.list && boxSet.list.backend;
  var anchor = el("div");
  anchor.id = "org-admin-boxes"; anchor.setAttribute("tabindex", "-1");
  if (active === "overview") {
    if (typeof orgEditor !== "undefined" && orgEditor) {
      renderBoxes(anchor);
    } else if (typeof renderDevicesLayeredWorkspace === "function") renderDevicesLayeredWorkspace(anchor);
    if (backend === "kubernetes") {
      [strandedBlock(), clusterBlock()].forEach(function (block) { if (block) anchor.appendChild(block); });
    }
  } else if (active === "environment") {
    (backend === "kubernetes" ? [browserSitesBlock()] : [regionBlock(), browserSitesBlock(), hostBlock()])
      .forEach(function (block) { if (block) anchor.appendChild(block); });
  } else {
    [isOrganisation() && !(typeof orgEditor !== "undefined" && orgEditor) ? quotaBlock() : null, nodesBlock()].forEach(function (block) { if (block) anchor.appendChild(block); });
  }
  view.appendChild(anchor);
}
`;
