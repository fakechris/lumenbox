/**
 * Unified "Sandboxes, Browser & Devices" layered workspace (INV-2779).
 * Layer 1: Cloud & isolated sandboxes (personal + accessible team sandboxes, status, agents, quick actions).
 * Layer 2: My devices (This computer online status & folder chips, Browser bridge policy, Paired phones).
 * Strictly follows docs/112 vocabulary ("沙盒 / sandbox" vs "本机 / this computer").
 */

export const NEXT_SET_DEVICES_CSS = `
.dev-layer { display: flex; flex-direction: column; gap: 10px; }
.dev-head { display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap; }
.dev-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(290px, 1fr)); gap: 10px; }
.dev-card { display: flex; flex-direction: column; gap: 8px; padding: 13px 14px; border-radius: 12px; border: 1px solid var(--border); background: var(--surface); }
.dev-card-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.dev-card-title { display: flex; align-items: center; gap: 8px; font-weight: 600; font-size: 14px; min-width: 0; }
.dev-dot { width: 8px; height: 8px; border-radius: 50%; flex: none; background: var(--muted); }
.dev-dot-ok { background: var(--ok); }
.dev-dot-warn { background: var(--warn); }
.dev-meta { font-size: 12.5px; color: var(--muted); display: flex; flex-wrap: wrap; gap: 6px; align-items: center; }
.dev-chips { display: flex; flex-wrap: wrap; gap: 6px; }
`;

export const NEXT_SET_DEVICES_JS = `
var devicesUi = {
  phones: null,
  loadingPhones: false,
};

function loadDevicesPhones() {
  if (devicesUi.loadingPhones) return;
  devicesUi.loadingPhones = true;
  getJson("/api/devices").then(function (got) {
    devicesUi.phones = got.devices || [];
  }, function () {
    devicesUi.phones = [];
  }).then(function () {
    devicesUi.loadingPhones = false;
    if (next.view === "settings" && settings.pane === "boxes") render();
  });
}

function sandboxStateDotClass(state) {
  if (state === "ready" || state === "connected" || state === "running") return "dev-dot-ok";
  if (state === "starting" || state === "updating") return "dev-dot-warn";
  return "";
}

function renderSandboxLayerCard(item) {
  var card = el("div", "dev-card");
  card.dataset.sandboxCard = item.id || "";
  var head = el("div", "dev-card-head");
  var title = el("div", "dev-card-title");
  var realState = item.state || (item.connected === false ? "stopped" : "ready");
  var dot = el("span", "dev-dot");
  var dotState = sandboxStateDotClass(realState);
  if (dotState) dot.classList.add(dotState);
  title.appendChild(dot);
  title.appendChild(el("span", "", typeof sandboxTitle === "function" ? sandboxTitle(item) : (item.name || item.id)));
  head.appendChild(title);
  var isTeam = item.members === "everyone" || (Array.isArray(item.members) && item.members.length > 1);
  head.appendChild(el("span", "chip", t(isTeam ? "ui.next.devices.sandboxTeam" : "ui.next.devices.sandboxPersonal")));
  card.appendChild(head);

  var agents = Object.keys((typeof next !== "undefined" && next.agents) || {})
    .map(function (id) { return next.agents[id]; })
    .filter(function (a) { return a && a.boxId === item.id; });
  var meta = el("div", "dev-meta");
  var stateText = item.connected === false && !item.state ? t("ui.next.devices.offline") : t("ui.first.state." + realState);
  meta.appendChild(el("span", "", stateText));
  meta.appendChild(el("span", "", tCount("ui.next.settings.agentCount", agents.length)));
  if (item.kind) meta.appendChild(el("span", "chip", String(item.kind)));
  card.appendChild(meta);

  if (agents.length) {
    var names = el("div", "dev-chips");
    agents.slice(0, 4).forEach(function (a) { names.appendChild(el("span", "chip", a.name || a.id)); });
    card.appendChild(names);
  }

  var acts = el("div", "acts");
  var mine = typeof boxes !== "undefined" && boxes.personal?.mine;
  var personal = mine && mine.canCreate && mine.boxes.find(function (box) { return box.id === item.id; });
  if (personal && personal.status === "ready" && personal.updateImage) acts.appendChild(personalUpdateButton(personal));
  if (typeof openScreen === "function") agents.forEach(function (agent) {
    var label = t("ui.next.devices.openDesktop");
    var screenBtn = el("button", "act", agents.length === 1 ? label : label + " · " + (agent.name || agent.id));
    screenBtn.addEventListener("click", function () { openScreen(agent.id); });
    acts.appendChild(screenBtn);
  });
  var filesBtn = el("button", "act", t("ui.next.devices.browseFiles"));
  filesBtn.addEventListener("click", function () {
    if (typeof files !== "undefined") files.boxId = item.id;
    navigateView("files");
  });
  acts.appendChild(filesBtn);
  card.appendChild(acts);
  return card;
}

function renderThisComputerCard() {
  var card = el("div", "dev-card");
  card.dataset.deviceCard = "this-computer";
  if (settingsPanes().indexOf("machine") >= 0 && typeof thisComputer !== "undefined" && thisComputer.view === null && typeof loadThisComputer === "function") {
    loadThisComputer();
  }
  var view = (typeof thisComputer !== "undefined" && thisComputer.view) || {};
  var grants = view.grants || [];
  var head = el("div", "dev-card-head");
  var title = el("div", "dev-card-title");
  var dot = el("span", "dev-dot");
  if (view.enabled && view.online) dot.classList.add("dev-dot-ok");
  title.appendChild(dot);
  title.appendChild(el("span", "", t("ui.next.devices.thisComputer")));
  head.appendChild(title);
  head.appendChild(el("span", "chip", t(view.enabled && view.online ? "ui.next.devices.online" : "ui.next.devices.offline")));
  card.appendChild(head);

  card.appendChild(el("p", "why", t("ui.next.devices.thisComputerDesc")));
  if (grants.length) {
    var chips = el("div", "dev-chips");
    grants.slice(0, 5).forEach(function (g) {
      chips.appendChild(el("span", "chip", (g.name || g.display) + " · " + t("ui.tc.mode." + (g.mode || "ro"))));
    });
    card.appendChild(chips);
  } else {
    card.appendChild(el("p", "why", t("ui.next.devices.noFolders")));
  }

  var acts = el("div", "acts");
  if (settingsPanes().indexOf("machine") >= 0) {
    var manageBtn = el("button", "act", t("ui.next.devices.manageFolders"));
    manageBtn.addEventListener("click", function () { openSettingsPane("machine"); });
    acts.appendChild(manageBtn);
  }
  card.appendChild(acts);
  return card;
}

function renderBrowserBridgeCard(sandboxes) {
  var card = el("div", "dev-card");
  card.dataset.deviceCard = "browser-bridge";
  var anyReady = Array.isArray(sandboxes) && sandboxes.some(function (b) {
    return b && b.connected !== false && b.state !== "stopped" && b.state !== "failed";
  });
  var head = el("div", "dev-card-head");
  var title = el("div", "dev-card-title");
  var dot = el("span", "dev-dot");
  if (anyReady) dot.classList.add("dev-dot-ok");
  title.appendChild(dot);
  title.appendChild(el("span", "", t("ui.next.devices.browserBridge")));
  head.appendChild(title);
  head.appendChild(el("span", "chip", t(anyReady ? "ui.next.devices.sandboxBrowserReady" : "ui.next.devices.offline")));
  card.appendChild(head);

  card.appendChild(el("p", "why", t("ui.next.devices.browserBridgeDesc")));
  var note = el("div", "dev-meta");
  note.appendChild(el("span", "chip", t("ui.next.devices.browserBridgeUnavailable")));
  card.appendChild(note);
  return card;
}

function renderPhonesCard() {
  var card = el("div", "dev-card");
  card.dataset.deviceCard = "phones";
  if (devicesUi.phones === null && !devicesUi.loadingPhones) loadDevicesPhones();
  var list = devicesUi.phones || [];
  var head = el("div", "dev-card-head");
  var title = el("div", "dev-card-title");
  var dot = el("span", "dev-dot");
  if (list.length) dot.classList.add("dev-dot-ok");
  title.appendChild(dot);
  title.appendChild(el("span", "", t("ui.next.devices.phones")));
  head.appendChild(title);
  head.appendChild(el("span", "chip", tCount("ui.next.devices.phoneCount", list.length)));
  card.appendChild(head);

  if (list.length) {
    var chips = el("div", "dev-chips");
    list.slice(0, 4).forEach(function (d) { chips.appendChild(el("span", "chip", d.name || d.id)); });
    card.appendChild(chips);
  } else {
    card.appendChild(el("p", "why", t("ui.next.devices.phonesEmpty")));
  }
  var acts = el("div", "acts");
  var pairBtn = el("button", "act", t("ui.next.devices.pairPhone"));
  pairBtn.addEventListener("click", function () { openSettingsPane("mine"); });
  acts.appendChild(pairBtn);
  card.appendChild(acts);
  return card;
}

function renderDevicesLayeredWorkspace(view) {
  var known = typeof boxesKnown === "function" ? boxesKnown() : [];
  var sandboxes = typeof mySandboxes === "function" ? mySandboxes(known) : known;

  // Layer 1: Cloud & isolated sandboxes
  var layer1 = el("section", "setting");
  layer1.dataset.devicesLayer = "sandboxes";
  var head1 = el("div", "dev-head");
  var copy1 = el("div");
  copy1.appendChild(el("h2", "group", t("ui.next.devices.layer1Title")));
  copy1.appendChild(el("p", "why", t("ui.next.devices.layer1Desc")));
  head1.appendChild(copy1);
  var newBtn = el("button", "act-primary", t("ui.next.devices.newSandbox"));
  newBtn.addEventListener("click", function () { navigateView("boxes"); });
  head1.appendChild(newBtn);
  layer1.appendChild(head1);

  if (sandboxes.length) {
    var grid1 = el("div", "dev-grid");
    sandboxes.forEach(function (item) { grid1.appendChild(renderSandboxLayerCard(item)); });
    layer1.appendChild(grid1);
  } else {
    layer1.appendChild(el("p", "why", t("ui.next.files.noBoxes")));
  }
  view.appendChild(layer1);

  // Layer 2: My devices (This computer, Browser bridge, Paired phones)
  var layer2 = el("section", "setting");
  layer2.dataset.devicesLayer = "devices";
  layer2.appendChild(el("h2", "group", t("ui.next.devices.layer2Title")));
  layer2.appendChild(el("p", "why", t("ui.next.devices.layer2Desc")));
  var grid2 = el("div", "dev-grid");
  grid2.appendChild(renderThisComputerCard());
  grid2.appendChild(renderBrowserBridgeCard(sandboxes));
  grid2.appendChild(renderPhonesCard());
  layer2.appendChild(grid2);
  view.appendChild(layer2);
}
`;
