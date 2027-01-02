/**
 * An organisation's code for phones, and its directory: who in the company may come in (INV-2311, docs/112 §4). An
 * Admin's, and drawn only under the admin console's Sign-in and directory, below the public address and the app people
 * sign in with, which that page edits itself (org-settings-ui.ts). Activating from the directory is `directoryBlock`
 * (next-set-directory-ui.ts). Tokens and the audit, once summed up here too, are on the console's own pages.
 */
export const NEXT_SET_ORGANISATION_CSS = `
.org-part .why { white-space: normal; } .org-part .fact > div:first-child { flex: 1; min-width: 0; } .org-part .fact .acts { align-items: flex-start; }
`;

export const NEXT_SET_ORGANISATION_JS = `
var organisationPendingTarget = "";
var organisationFocusGuardInstalled = false, organisationFocusingTarget = false;

function openOrganisationTarget(pane, target) {
  if (!canOperateInstallation() || !isOrganisation()) return;
  organisationPendingTarget = target || "";
  if (target === "org-access") {
    topoUi.pivot = "sandboxes"; topoUi.sandboxFilter = "all";
  }
  openSettingsPane(pane);
}

function focusOrganisationTarget(view) {
  if (!organisationPendingTarget || !view || typeof view.querySelector !== "function") return;
  if (!organisationFocusGuardInstalled && typeof document !== "undefined" && typeof document.addEventListener === "function") {
    document.addEventListener("pointerdown", function () { organisationPendingTarget = ""; }, true);
    document.addEventListener("click", function () { organisationPendingTarget = ""; }, true);
    document.addEventListener("keydown", function () { organisationPendingTarget = ""; }, true);
    document.addEventListener("focusin", function (event) {
      if (organisationFocusingTarget || event.target === document.body) return;
      organisationPendingTarget = "";
    }, true);
    organisationFocusGuardInstalled = true;
  }
  var target = view.querySelector("#" + organisationPendingTarget);
  if (!target) return;
  if (typeof target.scrollIntoView === "function") target.scrollIntoView({ block: "start" });
  if (typeof target.focus === "function") {
    organisationFocusingTarget = true;
    try { target.focus({ preventScroll: true }); } finally { organisationFocusingTarget = false; }
  }
}

/** A part's heading with its state beside it. */
function organisationHead(section, words, state, tone) {
  section.classList.add("org-part");
  var head = el("h2", "group", words + " · ");
  head.appendChild(el("span", tone ? "chip " + tone : "chip", state));
  section.appendChild(head);
}

function organisationDiscoveryBlock(data) {
  var qr = data.organisationDiscoveryQr, box = el("div", "needbox");
  box.appendChild(el("h3", "", t("ui.org.discoveryQr")));
  if (!qr || !qr.link) {
    box.appendChild(el("p", "why", t(qr && qr.unavailableReason === "too-long" ? "ui.org.discoveryTooLong" : "ui.org.discoveryNeedsHttps")));
    return box;
  }
  var image = el("img", "pair-qr"), actions = el("div", "acts");
  image.src = "data:image/svg+xml;base64," + btoa(qr.qrSvg);
  image.alt = t("ui.org.discoveryAlt");
  box.appendChild(image);
  box.appendChild(el("p", "why", t("ui.org.discoveryDestination")));
  box.appendChild(el("code", "", qr.serverOrigin));
  box.appendChild(el("p", "why", t("ui.org.discoveryNote")));
  box.appendChild(el("code", "", qr.link));
  var copy = el("button", "act", t("ui.org.discoveryCopyLink"));
  copy.addEventListener("click", function () {
    if (!navigator.clipboard) { copy.textContent = t("ui.org.discoveryCopyFailed"); return; }
    navigator.clipboard.writeText(qr.link).then(function () {
      copy.textContent = t("ui.org.discoveryCopied");
    }, function () { copy.textContent = t("ui.org.discoveryCopyFailed"); });
  });
  var download = el("a", "act", t("ui.org.discoveryDownload"));
  download.href = "data:image/svg+xml;base64," + btoa(qr.qrSvg);
  download.download = "lumenbox-organisation-server.svg";
  actions.appendChild(copy);
  actions.appendChild(download);
  box.appendChild(actions);
  return box;
}

function organisationActivateBlock() {
  var section = el("section", "setting"), tree = directoryBlock();
  if (directory.data === null) { section.appendChild(tree || el("p", "empty", t("ui.next.auto.reading"))); return section; } // being read
  organisationHead(section, t("ui.org.activate"), t(tree ? "ui.org.state.connected" : "ui.org.state.needsApp"), tree ? "done" : "need");
  if (tree) section.appendChild(tree);
  return section;
}

function renderOrganisationPane(view) {
  if (!canOperateInstallation() || !isOrganisation()) return;
  if (!doors.data) { view.appendChild(el("p", "empty", t("ui.next.auto.reading"))); if (!doors.loading) loadDoors(); return; }
  if (doors.error) view.appendChild(el("p", "why", doors.error));
  var qr = el("section", "setting");
  qr.appendChild(organisationDiscoveryBlock(doors.data));
  view.appendChild(qr); view.appendChild(organisationActivateBlock());
}
`;
