/**
 * Unified "Sandboxes, Browser & Devices" layered workspace (INV-2779).
 * Sandbox management lives on the linked page.
 * Layer 2: My devices (This computer online status & folder chips, Browser bridge policy, Paired phones).
 * Strictly follows docs/112 vocabulary ("沙盒 / sandbox" vs "本机 / this computer").
 */

export const NEXT_SET_DEVICES_CSS = `
.dev-layer { display: flex; flex-direction: column; gap: var(--set-card-gap); }
.dev-head { display: flex; align-items: center; justify-content: space-between; gap: var(--set-card-gap); flex-wrap: wrap; }
.dev-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(290px, 100%), 1fr)); gap: var(--set-card-gap); }
.dev-card { display: flex; flex-direction: column; gap: 8px; padding: var(--set-card-pad); border-radius: var(--set-radius-card); border: var(--set-border-card); background: var(--set-surface-card); box-shadow: var(--set-shadow-card); }
.dev-card-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.dev-card-title { display: flex; align-items: center; gap: 8px; font-weight: 600; font-size: var(--set-fs-card); min-width: 0; }
.dev-dot { width: 8px; height: 8px; border-radius: var(--set-radius-pill); flex: none; background: var(--muted); }
.dev-dot-ok { background: var(--ok); }
.dev-dot-warn { background: var(--warn); }
.dev-sandbox { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; padding: 10px 0; border-top: var(--set-border-card); }
.dev-sandbox-name { flex: 1 1 10em; min-width: 0; overflow-wrap: anywhere; font-weight: 600; }
.dev-meta { font-size: var(--set-fs-meta); color: var(--muted); display: flex; flex-wrap: wrap; gap: 6px; align-items: center; }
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

function renderThisComputerCard() {
  var card = el("div", "dev-card");
  card.dataset.deviceCard = "this-computer";
  if (settings.setup && !isOrganisation() && settingsPanes().indexOf("machine") >= 0 && typeof thisComputer !== "undefined" && thisComputer.view === null && typeof loadThisComputer === "function") {
    loadThisComputer();
  }
  var view = (typeof thisComputer !== "undefined" && thisComputer.view) || {};
  var grants = view.grants || [];
  var head = el("div", "dev-card-head");
  var title = el("div", "dev-card-title");

  title.appendChild(el("span", "", t("ui.next.devices.thisComputer")));
  head.appendChild(title);
  var status = !grants.length ? "optional" : !view.enabled ? "disabled" : view.online ? "online" : "offline";
  head.appendChild(el("span", "chip", t("ui.next.devices." + (view.error ? "unavailable" : status))));
  card.appendChild(head);

  card.appendChild(el("p", "why", t("ui.next.devices.thisComputerDesc")));
  if (grants.length) {
    var chips = el("div", "dev-chips");
    grants.slice(0, 5).forEach(function (g) {
      chips.appendChild(el("span", "chip", (g.name || g.display) + " · " + t("ui.tc.mode." + (g.mode || "ro"))));
    });
    card.appendChild(chips);
  } else if (!view.error && typeof thisComputer !== "undefined" && thisComputer.view) {
    card.appendChild(el("p", "why", t("ui.next.devices.noFolders")));
  }

  var acts = el("div", "acts");
  if (settingsPanes().indexOf("machine") >= 0) {
    var manageBtn = el("button", "act", t(typeof tcShell === "function" && tcShell() ? "ui.next.devices.manageFolders" : "ui.next.devices.viewFolders"));
    manageBtn.addEventListener("click", function () { openSettingsPane("machine"); });
    acts.appendChild(manageBtn);
  }
  card.appendChild(acts);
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
  var sandboxes = typeof mySandboxes === "function" ? mySandboxes(known) : known, ownOnly = isOrganisation() && !(typeof orgEditor !== "undefined" && orgEditor);
  // In an organisation Settings is about oneself: a Team sandbox is everybody's, so it is on the Sandboxes page and in the console, which draws this too and lists all.
  if (ownOnly) sandboxes = sandboxes.filter(function (box) { return box.yours; });

  // Layer 1: Sandbox workspace gateway card (no naked button outside .setting)
  var gw = el("section", "setting"), gwHead = el("div", "setting-head"), gwLeft = el("div", "setting-head-left");
  gw.dataset.devicesCard = "sandboxes";
  gwLeft.appendChild(el("h2", "group", t(ownOnly ? "ui.next.boxes.mineTitle" : "ui.next.boxes.gatewayTitle")));
  gwLeft.appendChild(el("span", "chip", tCount("ui.next.boxes.sandboxCount", sandboxes.length)));
  gwHead.appendChild(gwLeft);
  var link = el("button", "act-primary", t("ui.next.boxes.manage"));
  link.dataset.devicesLayer = "sandboxes";
  link.addEventListener("click", function () { navigateView("boxes"); });
  gwHead.appendChild(link);
  gw.appendChild(gwHead);
  sandboxes.forEach(function (box) {
    var item = box.id && typeof boxById === "function" && boxById(box.id);
    var row = el("div", "dev-sandbox");
    var state = !item && box.state === "ready" ? "" : box.state;
    row.appendChild(el("span", "dev-dot" + (state === "ready" ? " dev-dot-ok" : state === "failed" ? " dev-dot-warn" : "")));
    row.appendChild(el("span", "dev-sandbox-name", box.name || t("ui.first.yours")));
    row.appendChild(el("span", "chip", t(state ? "ui.first.state." + state : "ui.next.boxes.statusUnknown")));
    if (item && item.version) row.appendChild(el("span", "dev-meta", t("ui.personal.image", { image: item.version })));
    if (item && item.updateAvailable) row.appendChild(el("span", "chip", t("ui.next.boxes.updateAvailable")));
    gw.appendChild(row);
  });
  if (ownOnly && !sandboxes.length) gw.appendChild(el("p", "empty", t("ui.next.boxes.mineNone")));
  gw.appendChild(el("p", "why", t("ui.next.boxes.gatewayDesc")));
  if (ownOnly) gw.appendChild(el("p", "why", t("ui.next.boxes.mineDesc")));
  view.appendChild(gw);

  // Layer 2: My devices (This computer & Paired phones; expired unavailable Browser bridge card removed)
  var layer2 = el("section", "setting"), l2Head = el("div", "setting-head");
  layer2.dataset.devicesLayer = "devices";
  l2Head.appendChild(el("h2", "group", t("ui.next.devices.layer2Title")));
  layer2.appendChild(l2Head);
  layer2.appendChild(el("p", "why", t("ui.next.devices.layer2Desc")));
  var grid2 = el("div", "dev-grid");
  grid2.appendChild(renderThisComputerCard());
  grid2.appendChild(renderPhonesCard());
  layer2.appendChild(grid2);
  view.appendChild(layer2);
}
`;
