/**
 * Password & Secret Vault (Secure Store) pane for Settings (INV-2778).
 * Accessible to both Admins and regular organisation members (`driver`), with strict per-member
 * isolation enforced by `/api/secure-store`. Plaintext secret values are never returned or shown.
 */

export const NEXT_SET_VAULT_CSS = `
.vault-banner { display: flex; align-items: flex-start; gap: var(--set-card-gap); padding: var(--set-card-pad); border-radius: var(--set-radius-card); background: var(--ok-soft); color: var(--ok); font-size: var(--set-fs-body); }
.vault-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(280px, 1fr)); gap: var(--set-card-gap); }
.vault-card { display: flex; flex-direction: column; gap: 8px; padding: var(--set-card-pad); border-radius: var(--set-radius-card); border: var(--set-border-card); background: var(--set-surface-card); box-shadow: var(--set-shadow-card); }
.vault-card-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.vault-card-title { font-weight: 600; font-size: var(--set-fs-card); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.vault-meta { font-size: var(--set-fs-meta); color: var(--muted); display: flex; flex-wrap: wrap; gap: 6px; align-items: center; }
.vault-form { display: flex; flex-direction: column; gap: var(--set-card-gap); padding: var(--set-card-pad-lg); border-radius: var(--set-radius-card); border: var(--set-border-strong); background: var(--set-surface-card); }
.vault-form-row { display: grid; grid-template-columns: 1fr 1fr; gap: var(--set-card-gap); }
@media (max-width: 720px) { .vault-form-row { grid-template-columns: 1fr; } }
`;

export const NEXT_SET_VAULT_JS = `
var vaultUi = { data: null, loading: false, error: "", adding: false, kind: "website", saving: false, confirmRemove: "" };

function loadVaultUi() {
  vaultUi.loading = true;
  readLatest(slotIn(vaultUi, "slot"), "/api/secure-store", function (got) {
    vaultUi.data = got;
    vaultUi.error = "";
  }, function (error) {
    vaultUi.error = error.message || "";
    vaultUi.data = { websites: [], apiKeys: [] };
  }).then(function (outcome) {
    if (outcome === "old") return;
    vaultUi.loading = false;
    if (next.view === "settings" && settings.pane === "vault") render();
  });
}

function vaultCredentialCard(item) {
  var card = el("div", "vault-card");
  var head = el("div", "vault-card-head");
  head.appendChild(el("span", "vault-card-title", item.kind === "website" && item.domains && item.domains.length ? item.domains.join(", ") : item.name || item.id));
  var agentGrant = (item.grants || []).some(function (grant) { return grant.holder.indexOf("agent:") === 0; });
  var scopeBadge = el("span", "chip", t(item.restricted ? "ui.next.vault.restricted" : item.scope === "organisation" ? "ui.next.vault.scopeOrg" : agentGrant ? "ui.next.vault.byAgent" : "ui.next.vault.scopePersonal"));
  head.appendChild(scopeBadge);
  card.appendChild(head);

  var meta = el("div", "vault-meta");
  if (item.restricted) (item.grants || []).forEach(function (grant) { meta.appendChild(el("span", "", grant.holder)); });
  if (item.maskedAccount) meta.appendChild(el("span", "", t("ui.next.vault.accountMask", { account: item.maskedAccount })));
  if (item.label && item.label !== (item.name || item.id)) meta.appendChild(el("span", "", item.label));
  meta.appendChild(el("span", "", t("ui.next.vault.hiddenValue")));
  card.appendChild(meta);

  if (item.canRemove) {
    var acts = el("div", "acts");
    var rm = el("button", "act-danger", t(vaultUi.confirmRemove === item.id ? "ui.next.vault.removeSure" : "ui.next.vault.remove"));
    rm.addEventListener("click", function () {
      if (vaultUi.confirmRemove !== item.id) { vaultUi.confirmRemove = item.id; render(); return; }
      vaultUi.confirmRemove = "";
      postJson("/api/secure-store/remove", { id: item.id }).then(function () {
        toast(t("ui.next.vault.removed"));
        loadVaultUi();
      }, failed);
    });
    acts.appendChild(rm);
    card.appendChild(acts);
  }
  return card;
}

function vaultAddForm(admin) {
  var form = el("div", "vault-form");
  var tabs = el("div", "acts");
  ["website", "api"].forEach(function (mode) {
    var btn = el("button", "seg", t("ui.next.vault.kind." + mode));
    btn.setAttribute("aria-pressed", String(vaultUi.kind === mode));
    btn.addEventListener("click", function () { vaultUi.kind = mode; render(); });
    tabs.appendChild(btn);
  });
  form.appendChild(tabs);

  var siteInput = el("input"), accountInput = el("input"), idInput = el("input"), labelInput = el("input"), secretInput = el("input");
  secretInput.type = "password";
  secretInput.autocomplete = "new-password";
  secretInput.placeholder = t("ui.next.vault.secretPlaceholder");

  if (vaultUi.kind === "website") {
    siteInput.placeholder = t("ui.next.vault.sitePlaceholder");
    accountInput.placeholder = t("ui.next.vault.accountPlaceholder");
    var row = el("div", "vault-form-row");
    row.appendChild(labelled(t("ui.next.vault.siteLabel"), siteInput));
    row.appendChild(labelled(t("ui.next.vault.accountLabel"), accountInput));
    form.appendChild(row);
    form.appendChild(labelled(t("ui.next.vault.passwordLabel"), secretInput));
  } else {
    idInput.placeholder = t("ui.next.vault.envPlaceholder");
    labelInput.placeholder = t("ui.next.vault.descPlaceholder");
    var apiRow = el("div", "vault-form-row");
    apiRow.appendChild(labelled(t("ui.next.vault.envLabel"), idInput));
    apiRow.appendChild(labelled(t("ui.next.vault.descLabel"), labelInput));
    form.appendChild(apiRow);
    form.appendChild(labelled(t("ui.next.vault.keyLabel"), secretInput));
  }

  var scopeSel = null;
  if (admin) {
    scopeSel = selectOf([
      ["personal", t("ui.next.vault.scopePersonal")],
      ["organisation", t("ui.next.vault.scopeOrg")],
    ], vaultUi.data && vaultUi.data.personalScope === false ? "organisation" : "personal");
    if (typeof orgEditor !== "undefined" && orgEditor === "credentials") { scopeSel.value="organisation"; scopeSel.disabled=true; }
    form.appendChild(labelled(t("ui.next.vault.scopeLabel"), scopeSel));
  }

  var acts = el("div", "acts");
  var save = el("button", "act-primary", t("ui.next.vault.save"));
  var cancel = el("button", "act", t("ui.next.vault.cancel"));
  save.disabled = vaultUi.saving;
  save.addEventListener("click", function () {
    var payload = {
      kind: vaultUi.kind,
      value: secretInput.value, // as typed: a password may begin or end with a space (INV-2792)
      scope: scopeSel ? scopeSel.value : "personal",
    };
    if (vaultUi.kind === "website") {
      payload.site = siteInput.value.trim();
      payload.account = accountInput.value.trim();
    } else {
      payload.id = idInput.value.trim();
      payload.label = labelInput.value.trim();
    }
    vaultUi.saving = true;
    render();
    postJson("/api/secure-store/save", payload).then(function () {
      vaultUi.saving = false;
      vaultUi.adding = false;
      toast(t("ui.next.vault.saved"));
      loadVaultUi();
    }, function (error) {
      vaultUi.saving = false;
      failed(error);
      render();
    });
  });
  cancel.addEventListener("click", function () { vaultUi.adding = false; render(); });
  acts.appendChild(save);
  acts.appendChild(cancel);
  form.appendChild(acts);
  return form;
}

function renderVaultPane(view) {
  if (vaultUi.data === null && !vaultUi.loading) {
    view.appendChild(el("p", "empty", t("ui.next.auto.reading")));
    loadVaultUi();
    return;
  }
  var admin = canOperateInstallation() && !(typeof inOrganisationApp === "function" && inOrganisationApp());
  var data = vaultUi.data || { websites: [], apiKeys: [] };

  if (typeof inOrganisationApp === "function" && (inOrganisationApp() || orgEditor === "credentials")) {
    var organisation = orgEditor === "credentials";
    var visible = function(item) { return (item.scope === "organisation") === organisation; };
    data = Object.assign({},data,{ websites:(data.websites||[]).filter(visible), apiKeys:(data.apiKeys||[]).filter(visible) });
    if (!organisation) adminShortcut(view,"credentials");
  }
  var banner = el("div", "vault-banner");
  banner.appendChild(el("span", "", t("ui.next.vault.banner")));
  view.appendChild(banner);
  if (vaultUi.error) view.appendChild(el("p", "setting-error", vaultUi.error));

  var topActs = el("div", "acts");
  var addBtn = el("button", "act-primary", t("ui.next.vault.addBtn"));
  addBtn.addEventListener("click", function () { vaultUi.adding = !vaultUi.adding; render(); });
  topActs.appendChild(addBtn);
  if (admin) {
    var legacyBtn = el("button", "act", t("ui.next.vault.manageGrants"));
    legacyBtn.addEventListener("click", function () { openSettingsPane("team"); });
    topActs.appendChild(legacyBtn);
  }
  view.appendChild(topActs);

  if (vaultUi.adding) view.appendChild(vaultAddForm(admin));

  var webSec = el("section", "setting"), webHead = el("div", "setting-head"), webLeft = el("div", "setting-head-left");
  webLeft.appendChild(el("h2", "group", t("ui.next.vault.websitesTitle")));
  if (!vaultUi.error) webLeft.appendChild(el("span", "chip", t("ui.next.vault.count", { n: (data.websites || []).length })));
  webHead.appendChild(webLeft); webSec.appendChild(webHead);
  webSec.appendChild(el("p", "why", t("ui.next.vault.websitesDesc")));
  if (data.websites && data.websites.length) {
    var webGrid = el("div", "vault-grid");
    data.websites.forEach(function (item) { webGrid.appendChild(vaultCredentialCard(item)); });
    webSec.appendChild(webGrid);
  } else if (!vaultUi.error) {
    webSec.appendChild(el("p", "empty", t("ui.next.vault.websitesEmpty")));
  }
  view.appendChild(webSec);

  var apiSec = el("section", "setting"), apiHead = el("div", "setting-head"), apiLeft = el("div", "setting-head-left");
  apiLeft.appendChild(el("h2", "group", t("ui.next.vault.apiTitle")));
  if (!vaultUi.error) apiLeft.appendChild(el("span", "chip", t("ui.next.vault.count", { n: (data.apiKeys || []).length })));
  apiHead.appendChild(apiLeft); apiSec.appendChild(apiHead);
  apiSec.appendChild(el("p", "why", t("ui.next.vault.apiDesc")));
  if (data.apiKeys && data.apiKeys.length) {
    var apiGrid = el("div", "vault-grid");
    data.apiKeys.forEach(function (item) { apiGrid.appendChild(vaultCredentialCard(item)); });
    apiSec.appendChild(apiGrid);
  } else if (!vaultUi.error) {
    apiSec.appendChild(el("p", "empty", t("ui.next.vault.apiEmpty")));
  }
  view.appendChild(apiSec);
}
`;
