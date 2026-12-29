/**
 * Settings → Organisation (INV-2311, docs/112 §4): an organisation's own setup, the Admin's, and not
 * on getting started. Three parts, each with its state: the channel app members sign in with, the
 * public address, and activating members.
 *
 * Nothing here is a second copy. The public address is `publicUrlBlock` and activation is
 * `directoryBlock`, moved here from Channels and Team on an organisation; the channel app is edited
 * where every channel is, and this pane says its state and opens Settings → Channels.
 */
export const NEXT_SET_ORGANISATION_CSS = `
.org-part .why { white-space: normal; } .org-part .fact > div:first-child { flex: 1; min-width: 0; } .org-part .fact .acts { align-items: flex-start; }
.org-security .fact > .title, .org-security .fact > .why { min-width: 0; max-width: 100%; white-space: normal; overflow: visible; text-overflow: clip; overflow-wrap: anywhere; }
@media (max-width: 560px) { .org-security .fact { flex-direction: column; align-items: stretch; gap: 4px; } }
`;

export const NEXT_SET_ORGANISATION_JS = `
var organisationSecurity = { loading: false, loaded: false, tokens: null, audit: null, tokenError: "", auditError: "", signedOut: false, identity: "" };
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

function organisationAdminBlock() {
  var section = el("section", "setting"), links = el("div", "list");
  var head = el("div", "setting-head");
  head.appendChild(el("h2", "group", t("ui.org.admin.title")));
  if (!organisationSecurity.signedOut && !organisationSecurity.tokenError && !organisationSecurity.auditError) {
    var consoleLink = el("a", "act", t("ui.org.console.open"));
    consoleLink.href = "/admin"; consoleLink.target = "_blank"; consoleLink.rel = "noopener"; head.appendChild(consoleLink);
  }
  var entries = [
    { title: t("ui.org.admin.people"), about: t("ui.org.admin.people.about"), pane: "team", target: "org-admin-people" },
    { title: t("ui.org.admin.skills"), about: t("ui.org.admin.skills.about"), pane: "team", target: "org-admin-skills" },
    { title: t("ui.org.admin.tokens"), about: t("ui.org.admin.tokens.about"), pane: "team", target: "org-admin-tokens" },
    { title: t("ui.org.admin.boxes"), about: t("ui.org.admin.boxes.about"), pane: "topology", target: "org-access" },
    { title: t("ui.org.admin.audit"), about: t("ui.org.admin.audit.about"), pane: "audit", target: "org-admin-audit" },
  ];
  section.appendChild(head);
  section.appendChild(el("p", "why", t("ui.org.admin.about")));
  entries.forEach(function (entry) {
    var row = el("button", "row"), body = el("span", "body");
    body.appendChild(el("div", "title", entry.title));
    body.appendChild(el("div", "why", entry.about));
    row.appendChild(body);
    row.addEventListener("click", function () { openOrganisationTarget(entry.pane, entry.target); });
    links.appendChild(row);
  });
  section.appendChild(links);
  return section;
}

function organisationSecurityIdentity() {
  var current = typeof settings === "undefined" ? {} : settings;
  var me = current.me || {}, setup = current.setup || {};
  return JSON.stringify([me.id || "", me.name || "", me.role || "", setup.edition || "", setup.mode || "", isOrganisation()]);
}

function resetOrganisationSecurity(identity) {
  organisationSecurity = { loading: false, loaded: false, tokens: null, audit: null, tokenError: "", auditError: "", signedOut: false, identity: identity };
}

function syncOrganisationSecurityIdentity() {
  var identity = organisationSecurityIdentity();
  if (identity !== organisationSecurity.identity) resetOrganisationSecurity(identity);
}

function organisationDate(value, dateOnly) {
  if (value === undefined || value === null || value === "") return "";
  var date = new Date(value);
  return isNaN(date.getTime()) ? "" : dateOnly ? date.toLocaleDateString() : date.toLocaleString();
}

function organisationSecuritySignedOut(error) {
  var status = error && Number(error.status), code = error && error.data && error.data.code;
  return status === 401 || code === "not-signed-in" || code === "authentication-required" || code === "unauthenticated";
}

function loadOrganisationSecurity(force) {
  if (organisationSecurity.loading || (organisationSecurity.loaded && !force)) return;
  var identity = organisationSecurity.identity;
  organisationSecurity.loading = true;
  organisationSecurity.loaded = false; organisationSecurity.tokens = null; organisationSecurity.audit = null;
  organisationSecurity.tokenError = ""; organisationSecurity.auditError = ""; organisationSecurity.signedOut = false;
  var tokens = Promise.resolve().then(function () { return getJson("/api/client-tokens"); }).then(function (got) {
    if (identity === organisationSecurity.identity && !organisationSecurity.signedOut) organisationSecurity.tokens = got && Array.isArray(got.tokens) ? got.tokens : [];
  }, function (error) {
    if (identity !== organisationSecurity.identity) return;
    if (organisationSecuritySignedOut(error)) { organisationSecurity.signedOut = true; organisationSecurity.tokens = null; organisationSecurity.audit = null; }
    else { organisationSecurity.tokens = []; organisationSecurity.tokenError = t("ui.org.security.error"); }
  });
  var audit = Promise.resolve().then(function () { return getJson("/api/audit?limit=5"); }).then(function (got) {
    if (identity === organisationSecurity.identity && !organisationSecurity.signedOut) organisationSecurity.audit = got && Array.isArray(got.rows) ? got.rows.slice(0, 5) : [];
  }, function (error) {
    if (identity !== organisationSecurity.identity) return;
    if (organisationSecuritySignedOut(error)) { organisationSecurity.signedOut = true; organisationSecurity.tokens = null; organisationSecurity.audit = null; }
    else { organisationSecurity.audit = []; organisationSecurity.auditError = t("ui.org.security.error"); }
  });
  Promise.all([tokens, audit]).then(function () {
    if (identity !== organisationSecurity.identity) return;
    organisationSecurity.loading = false; organisationSecurity.loaded = true;
    // Drawn again where the pane is shown, chosen or not: opened from the side, Settings shows it with no pane chosen (INV-3884).
    if (next.view === "settings" && settingsShown() === "organisation") render();
  });
}

function organisationTokenSummary(token) {
  var scopes = (token.scopes || []).map(function (scope) {
    return typeof clientScopeWords === "function" ? clientScopeWords(scope) : t("ui.next.apitok.scope." + scope);
  }).join(t("ui.next.apitok.and"));
  var created = organisationDate(token.createdAt, true), expiresAt = organisationDate(token.expiresAt, true);
  var expires = expiresAt ? t(Date.parse(token.expiresAt) <= Date.now() ? "ui.next.apitok.expired" : "ui.next.apitok.expires", { when: expiresAt }) : "";
  var lastUsed = token.lastUsedAt ? organisationDate(token.lastUsedAt) : "";
  var view = token.view && typeof clientViewWords === "function" ? clientViewWords(token.view) : "";
  var details = [
    scopes,
    view,
    created ? t("ui.next.apitok.created", { when: created }) : "",
    expires,
    lastUsed ? t("ui.next.mine.lastUsed", { when: lastUsed }) : t("ui.next.apitok.neverUsed"),
  ].filter(Boolean).join(" · ");
  var line = el("div", "fact");
  line.appendChild(el("div", "title", (token.label || t("ui.next.apitok.unnamed")) + " · " + t("ui.next.apitok.kind." + token.kind)));
  line.appendChild(el("div", "why", details));
  return line;
}

function organisationAuditSummary(row) {
  var action = typeof auditActWords === "function" ? auditActWords(row.act, row.requestedMode) : t("ui.next.audit.act." + row.act);
  var line = el("div", "fact"), who = row.byName || row.by || t("ui.next.audit.nobody");
  var subject = [row.person && row.person !== row.by ? row.personName || row.person : "", row.subject, row.boxName,
    row.items ? t("ui.next.audit.items", { n: row.items.length }) : ""].filter(Boolean).join(" · ");
  line.appendChild(el("div", "title", [who, action, subject, row.phase ? t("ui.next.audit.phase." + row.phase) : ""].filter(Boolean).join(" · ")));
  var at = organisationDate(row.at);
  if (at) line.appendChild(el("div", "why", at));
  return line;
}

function organisationSecurityList(title, rows, error, empty, renderRow) {
  var section = el("section", "setting");
  section.classList.add("org-security");
  section.appendChild(el("h3", "group", title));
  if (error) section.appendChild(el("p", "needbox", error));
  else if (!organisationSecurity.loaded) return section;
  else if (!rows.length) section.appendChild(el("p", "empty", empty));
  else rows.forEach(function (row) { section.appendChild(renderRow(row)); });
  return section;
}

function retryOrganisationSecurity() {
  loadOrganisationSecurity(true);
  render();
}

function organisationSecurityBlock() {
  if (!organisationSecurity.loading && !organisationSecurity.loaded) loadOrganisationSecurity();
  var section = el("section", "setting");
  section.appendChild(el("h2", "group", t("ui.org.security.title")));
  section.appendChild(el("p", "why", t("ui.org.security.about")));
  if (organisationSecurity.signedOut) {
    section.appendChild(signInAgainNotice(t("ui.org.security.signedOut")));
    return section;
  }
  if (organisationSecurity.loading) section.appendChild(el("p", "empty", t("ui.org.security.loading")));
  section.appendChild(organisationSecurityList(t("ui.org.security.tokens"), organisationSecurity.tokens || [], organisationSecurity.tokenError, t("ui.org.security.tokensEmpty"), organisationTokenSummary));
  section.appendChild(organisationSecurityList(t("ui.org.security.audit"), organisationSecurity.audit || [], organisationSecurity.auditError, t("ui.org.security.auditEmpty"), organisationAuditSummary));
  if (organisationSecurity.loaded) {
    var action = el("button", "act", t(organisationSecurity.tokenError || organisationSecurity.auditError ? "ui.org.security.retry" : "ui.org.security.refresh"));
    action.addEventListener("click", retryOrganisationSecurity);
    section.appendChild(action);
  }
  return section;
}

/** The DingTalk and Feishu apps: the ones a member signs in with. */
function organisationApps(data) { return (data.records || []).filter(function (record) { return record.type === "dingtalk" || record.type === "feishu"; }); }

/** A part's heading with its state beside it. */
function organisationHead(section, words, state, tone) {
  section.classList.add("org-part");
  var head = el("h2", "group", words + " · ");
  head.appendChild(el("span", tone ? "chip " + tone : "chip", state));
  section.appendChild(head);
}

function organisationAppBlock(data, connected) {
  var section = el("section", "setting"), apps = organisationApps(data), open = el("button", "act", t("ui.org.openChannels"));
  organisationHead(section, t("ui.org.channelApp"), t(connected ? "ui.org.state.connected" : "ui.org.state.notConnected"), connected ? "done" : "need");
  section.appendChild(el("p", "why", t(apps.length ? "ui.org.channelApp.why" : "ui.org.channelApp.none")));
  // Each app by the name a person gave it and its state; the id and the vendor are Settings → Channels' detail.
  apps.forEach(function (record) {
    var name = record.name && record.name !== record.id ? record.name : t("ui.next.doors." + record.type);
    section.appendChild(el("div", "why", name + " · " + t(appConnected(data, record) ? "ui.org.state.connected" : "ui.org.state.notConnected")));
  });
  open.addEventListener("click", function () { openSettingsPane("doors", "chat"); });
  section.appendChild(open);
  return section;
}

function organisationAddressBlock(data) {
  var section = el("section", "setting");
  var secure = /^https:/i.test(data.publicUrl || "");
  var label = t(secure ? "ui.org.state.set" : data.publicUrl ? "ui.org.state.local" : "ui.org.state.notSet");
  organisationHead(section, t("ui.org.publicAddress"), label, secure ? "done" : "need");
  section.appendChild(publicUrlBlock(data));
  section.appendChild(organisationDiscoveryBlock(data));
  return section;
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
  if (tree) { section.appendChild(tree); return section; }
  var open = el("button", "act", t("ui.org.openChannels"));
  open.addEventListener("click", function () { openSettingsPane("doors", "chat"); });
  section.appendChild(open);
  return section;
}

/** A channel app is connected when it has its credentials and its channel is running. */
function appConnected(data, record) {
  return !!record.credentialsSet && (data.channels || []).some(function (channel) { return channel.running && (channel.name === record.id || channel.name === record.name); });
}

function renderOrganisationPane(view) {
  if (typeof syncOrganisationSecurityIdentity === "function") syncOrganisationSecurityIdentity();
  if (!canOperateInstallation() || !isOrganisation()) return;
  if (typeof organisationAdminBlock === "function") view.appendChild(organisationAdminBlock());
  if (typeof organisationSecurityBlock === "function") view.appendChild(organisationSecurityBlock());
  if (!doors.data) { view.appendChild(el("p", "empty", t("ui.next.auto.reading"))); if (!doors.loading) loadDoors(); return; }
  if (doors.error) view.appendChild(el("p", "why", doors.error));
  var data = doors.data, connected = organisationApps(data).some(function (record) { return appConnected(data, record); });
  [organisationAppBlock(data, connected), organisationAddressBlock(data), organisationActivateBlock()].forEach(function (block) { view.appendChild(block); });
  if (typeof renderOrgConnectorsAdminBlock === "function") renderOrgConnectorsAdminBlock(view);
  if (typeof renderOrgCatalogAdminBlock === "function") renderOrgCatalogAdminBlock(view);
}
`;
