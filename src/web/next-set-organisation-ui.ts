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
`;

export const NEXT_SET_ORGANISATION_JS = `
var organisationSecurity = { loading: false, loaded: false, tokens: null, audit: null, tokenError: "", auditError: "" };
var organisationPendingTarget = "";

function openOrganisationTarget(pane, target) {
  if (!canOperateInstallation() || !isOrganisation()) return;
  organisationPendingTarget = target || "";
  openSettingsPane(pane);
}

function focusOrganisationTarget(view) {
  if (!organisationPendingTarget || !view || typeof view.querySelector !== "function") return;
  var target = view.querySelector("#" + organisationPendingTarget);
  if (!target) return;
  if (typeof target.scrollIntoView === "function") target.scrollIntoView({ block: "start" });
  if (typeof target.focus === "function") target.focus({ preventScroll: true });
  organisationPendingTarget = "";
}

function organisationAdminBlock() {
  var section = el("section", "setting"), links = el("div", "list");
  var entries = [
    { title: t("ui.org.admin.people"), about: t("ui.org.admin.people.about"), pane: "team", target: "org-admin-people" },
    { title: t("ui.org.admin.skills"), about: t("ui.org.admin.skills.about"), pane: "team", target: "org-admin-skills" },
    { title: t("ui.org.admin.tokens"), about: t("ui.org.admin.tokens.about"), pane: "team", target: "org-admin-tokens" },
    { title: t("ui.org.admin.boxes"), about: t("ui.org.admin.boxes.about"), pane: "boxes" },
    { title: t("ui.org.admin.audit"), about: t("ui.org.admin.audit.about"), pane: "audit" },
  ];
  section.appendChild(el("h2", "group", t("ui.org.admin.title")));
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

function organisationDate(value) {
  if (value === undefined || value === null || value === "") return "";
  var date = new Date(value);
  return isNaN(date.getTime()) ? "" : date.toLocaleString();
}

function organisationSecurityError(error) {
  var message = error && error.message ? String(error.message) : String(error || "");
  return /401|unauthori[sz]ed|unauthenticated|authentication[-_ ]required|sign[-_ ]?in/i.test(message)
    ? t("ui.org.security.signedOut") : t("ui.org.security.error");
}

function loadOrganisationSecurity() {
  if (organisationSecurity.loading) return;
  organisationSecurity.loading = true;
  organisationSecurity.tokenError = ""; organisationSecurity.auditError = "";
  var tokens = Promise.resolve().then(function () { return getJson("/api/client-tokens"); }).then(function (got) {
    organisationSecurity.tokens = got && Array.isArray(got.tokens) ? got.tokens : [];
  }, function (error) {
    organisationSecurity.tokens = []; organisationSecurity.tokenError = organisationSecurityError(error);
  });
  var audit = Promise.resolve().then(function () { return getJson("/api/audit?limit=5"); }).then(function (got) {
    organisationSecurity.audit = got && Array.isArray(got.rows) ? got.rows.slice(0, 5) : [];
  }, function (error) {
    organisationSecurity.audit = []; organisationSecurity.auditError = organisationSecurityError(error);
  });
  Promise.all([tokens, audit]).then(function () {
    organisationSecurity.loading = false; organisationSecurity.loaded = true;
    if (next.view === "settings" && settings.pane === "organisation") render();
  });
}

function organisationTokenSummary(token) {
  var scopes = (token.scopes || []).map(function (scope) {
    return typeof clientScopeWords === "function" ? clientScopeWords(scope) : t("ui.next.apitok.scope." + scope);
  }).join(t("ui.next.apitok.and"));
  var expires = organisationDate(token.expiresAt), lastUsed = token.lastUsedAt ? organisationDate(token.lastUsedAt) : "";
  var details = [
    scopes,
    expires ? t("ui.next.apitok.expires", { when: expires }) : "",
    lastUsed ? t("ui.next.mine.lastUsed", { when: lastUsed }) : t("ui.next.apitok.neverUsed"),
  ].filter(Boolean).join(" · ");
  var line = el("div", "fact");
  line.appendChild(el("div", "title", (token.label || t("ui.next.apitok.unnamed")) + " · " + t("ui.next.apitok.kind." + token.kind)));
  line.appendChild(el("div", "why", details));
  return line;
}

function organisationAuditSummary(row) {
  var action = typeof auditActWords === "function" ? auditActWords(row.act) : t("ui.next.audit.act." + row.act);
  var line = el("div", "fact"), who = row.who || "";
  line.appendChild(el("div", "title", [who, action].filter(Boolean).join(" · ")));
  var at = organisationDate(row.at);
  if (at) line.appendChild(el("div", "why", at));
  return line;
}

function organisationSecurityList(title, rows, error, empty, renderRow) {
  var section = el("section", "setting");
  section.appendChild(el("h3", "group", title));
  if (error) section.appendChild(el("p", "needbox", error));
  else if (!organisationSecurity.loaded) return section;
  else if (!rows.length) section.appendChild(el("p", "empty", empty));
  else rows.forEach(function (row) { section.appendChild(renderRow(row)); });
  return section;
}

function retryOrganisationSecurity() {
  organisationSecurity.loaded = false; organisationSecurity.tokens = null; organisationSecurity.audit = null;
  loadOrganisationSecurity();
  render();
}

function organisationSecurityBlock() {
  if (!organisationSecurity.loading && !organisationSecurity.loaded) loadOrganisationSecurity();
  var section = el("section", "setting"), retry = el("button", "act", t("ui.org.security.retry"));
  section.appendChild(el("h2", "group", t("ui.org.security.title")));
  section.appendChild(el("p", "why", t("ui.org.security.about")));
  if (organisationSecurity.loading) section.appendChild(el("p", "empty", t("ui.org.security.loading")));
  section.appendChild(organisationSecurityList(t("ui.org.security.tokens"), organisationSecurity.tokens || [], organisationSecurity.tokenError, t("ui.org.security.tokensEmpty"), organisationTokenSummary));
  section.appendChild(organisationSecurityList(t("ui.org.security.audit"), organisationSecurity.audit || [], organisationSecurity.auditError, t("ui.org.security.auditEmpty"), organisationAuditSummary));
  if (organisationSecurity.tokenError || organisationSecurity.auditError) {
    retry.addEventListener("click", retryOrganisationSecurity);
    section.appendChild(retry);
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
  open.addEventListener("click", function () { openSettingsPane("doors"); });
  section.appendChild(open);
  return section;
}

function organisationAddressBlock(data) {
  var section = el("section", "setting");
  organisationHead(section, t("ui.org.publicAddress"), t(data.publicUrl ? "ui.org.state.set" : "ui.org.state.notSet"), data.publicUrl ? "done" : "need");
  section.appendChild(publicUrlBlock(data));
  return section;
}

function organisationActivateBlock() {
  var section = el("section", "setting"), tree = directoryBlock();
  if (directory.data === null) { section.appendChild(el("p", "empty", t("ui.next.auto.reading"))); return section; } // being read
  organisationHead(section, t("ui.org.activate"), t(tree ? "ui.org.state.connected" : "ui.org.state.needsApp"), tree ? "done" : "need");
  if (tree) { section.appendChild(tree); return section; }
  var open = el("button", "act", t("ui.org.openChannels"));
  open.addEventListener("click", function () { openSettingsPane("doors"); });
  section.appendChild(open);
  return section;
}

/** A channel app is connected when it has its credentials and its channel is running. */
function appConnected(data, record) {
  return !!record.credentialsSet && (data.channels || []).some(function (channel) { return channel.running && (channel.name === record.id || channel.name === record.name); });
}

function renderOrganisationPane(view) {
  if (!canOperateInstallation() || !isOrganisation()) return;
  if (typeof organisationAdminBlock === "function") view.appendChild(organisationAdminBlock());
  if (typeof organisationSecurityBlock === "function") view.appendChild(organisationSecurityBlock());
  if (!doors.data) { view.appendChild(el("p", "empty", t("ui.next.auto.reading"))); loadDoors(); return; }
  if (doors.error) view.appendChild(el("p", "why", doors.error));
  var data = doors.data, connected = organisationApps(data).some(function (record) { return appConnected(data, record); });
  [organisationAppBlock(data, connected), organisationAddressBlock(data), organisationActivateBlock()].forEach(function (block) { view.appendChild(block); });
}
`;
