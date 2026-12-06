/**
 * Organisation Unified Connectors UI (INV-2781):
 *   - Admin management block (`renderOrgConnectorsAdminBlock`): configure Mode A (Org OAuth app),
 *     Mode B (Host-proxied managed public secret), Mode C (Shared MCP template with personal key slot),
 *     visibility scope (all members / teams / sandboxes), and policy floor locks.
 *   - Member consumption block (`renderOrgConnectorsMemberBlock`): mounted inside "Connect apps -> Org provided",
 *     offering 1-click personal bind for OAuth, zero-config ready badge for managed secrets, and 1-field key
 *     activation for shared templates, with "Policy locked by organisation" badges.
 */

export const NEXT_SET_ORG_CONNECTORS_CSS = `
.orgc-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(290px, 1fr)); gap: 10px; }
.orgc-card { display: flex; flex-direction: column; gap: 8px; padding: 13px 14px; border-radius: 12px; border: 1px solid var(--border); background: var(--surface); }
.orgc-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.orgc-title { font-weight: 600; font-size: 14px; }
.orgc-badges { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; }
.orgc-form { display: flex; flex-direction: column; gap: 10px; padding: 14px; border-radius: 12px; border: 1px solid var(--border-strong); background: var(--surface); }
.orgc-row { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; }
@media (max-width: 720px) { .orgc-row { grid-template-columns: 1fr; } }
`;

export const NEXT_SET_ORG_CONNECTORS_JS = `
var orgConnUi = { items: null, loading: false, error: "", adding: false, mode: "oauth_app", saving: false };

function loadOrgConnUi() {
  if (orgConnUi.loading) return;
  orgConnUi.loading = true;
  getJson("/api/org-connectors").then(function (got) {
    orgConnUi.items = got.items || [];
    orgConnUi.error = "";
  }, function (error) {
    orgConnUi.error = error.message || "";
    orgConnUi.items = [];
  }).then(function () {
    orgConnUi.loading = false;
    if (next.view === "settings") render();
  });
}

function orgConnPolicyBadges(item) {
  var badges = el("div", "orgc-badges");
  badges.appendChild(el("span", "chip", t("ui.next.orgc.mode." + item.mode)));
  if (item.visibility && item.visibility.kind === "teams") {
    badges.appendChild(el("span", "chip", t("ui.next.orgc.scopeTeams", { list: (item.visibility.teams || []).join(", ") })));
  } else if (item.visibility && item.visibility.kind === "boxes") {
    badges.appendChild(el("span", "chip", t("ui.next.orgc.scopeBoxes", { n: (item.visibility.boxIds || []).length })));
  } else {
    badges.appendChild(el("span", "chip", t("ui.next.orgc.scopeAll")));
  }
  if (item.policyFloor && (item.policyFloor.readOnly || item.policyFloor.requireWriteApproval)) {
    var lock = el("span", "chip");
    lock.classList.add("need");
    lock.textContent = t(item.policyFloor.readOnly ? "ui.next.orgc.floorReadOnly" : "ui.next.orgc.floorWriteApproval");
    badges.appendChild(lock);
  }
  return badges;
}

function renderOrgConnAdminForm() {
  var form = el("div", "orgc-form");
  form.dataset.orgcForm = "1";
  var modeTabs = el("div", "acts");
  ["oauth_app", "managed_secret", "shared_template"].forEach(function (mode) {
    var btn = el("button", "seg", t("ui.next.orgc.mode." + mode));
    btn.dataset.orgcMode = mode;
    btn.setAttribute("aria-pressed", String(orgConnUi.mode === mode));
    btn.addEventListener("click", function () { orgConnUi.mode = mode; render(); });
    modeTabs.appendChild(btn);
  });
  form.appendChild(modeTabs);

  var nameIn = el("input"), descIn = el("input");
  nameIn.placeholder = t("ui.next.orgc.namePlaceholder");
  descIn.placeholder = t("ui.next.orgc.descPlaceholder");
  var row1 = el("div", "orgc-row");
  row1.appendChild(labelled(t("ui.next.orgc.nameLabel"), nameIn));
  row1.appendChild(labelled(t("ui.next.orgc.descLabel"), descIn));
  form.appendChild(row1);

  var providerIn = el("input"), clientIdIn = el("input"), secretIn = el("input"), urlIn = el("input"), slotIn = el("input");
  secretIn.type = "password"; secretIn.autocomplete = "new-password";

  if (orgConnUi.mode === "oauth_app") {
    providerIn.placeholder = t("ui.next.orgc.providerPlaceholder");
    clientIdIn.placeholder = t("ui.next.orgc.clientIdPlaceholder");
    secretIn.placeholder = t("ui.next.orgc.clientSecretPlaceholder");
    var rA = el("div", "orgc-row");
    rA.appendChild(labelled(t("ui.next.orgc.providerLabel"), providerIn));
    rA.appendChild(labelled(t("ui.next.orgc.clientIdLabel"), clientIdIn));
    form.appendChild(rA);
    form.appendChild(labelled(t("ui.next.orgc.clientSecretLabel"), secretIn));
  } else if (orgConnUi.mode === "managed_secret") {
    urlIn.placeholder = t("ui.next.orgc.endpointPlaceholder");
    secretIn.placeholder = t("ui.next.orgc.managedSecretPlaceholder");
    var rB = el("div", "orgc-row");
    rB.appendChild(labelled(t("ui.next.orgc.endpointLabel"), urlIn));
    rB.appendChild(labelled(t("ui.next.orgc.managedSecretLabel"), secretIn));
    form.appendChild(rB);
  } else {
    urlIn.placeholder = t("ui.next.orgc.endpointPlaceholder");
    slotIn.placeholder = t("ui.next.orgc.slotPlaceholder");
    var rC = el("div", "orgc-row");
    rC.appendChild(labelled(t("ui.next.orgc.endpointLabel"), urlIn));
    rC.appendChild(labelled(t("ui.next.orgc.slotLabel"), slotIn));
    form.appendChild(rC);
  }

  var scopeSel = selectOf([
    ["all_members", t("ui.next.orgc.scopeAll")],
    ["teams", t("ui.next.orgc.scopeByTeams")],
  ], "all_members");
  var teamsIn = el("input");
  teamsIn.placeholder = t("ui.next.orgc.teamsPlaceholder");
  var rScope = el("div", "orgc-row");
  rScope.appendChild(labelled(t("ui.next.orgc.scopeLabel"), scopeSel));
  rScope.appendChild(labelled(t("ui.next.orgc.teamsLabel"), teamsIn));
  form.appendChild(rScope);

  var roCheck = el("input"), roLbl = el("label", "tool");
  roCheck.type = "checkbox";
  roLbl.appendChild(roCheck); roLbl.appendChild(document.createTextNode(" " + t("ui.next.orgc.floorReadOnlyCheck")));
  var waCheck = el("input"), waLbl = el("label", "tool");
  waCheck.type = "checkbox"; waCheck.checked = true;
  waLbl.appendChild(waCheck); waLbl.appendChild(document.createTextNode(" " + t("ui.next.orgc.floorWriteCheck")));
  form.appendChild(roLbl); form.appendChild(waLbl);

  var acts = el("div", "acts");
  var save = el("button", "act-primary", t("ui.next.orgc.saveBtn"));
  var cancel = el("button", "act", t("ui.next.auto.cancel"));
  save.disabled = orgConnUi.saving;
  save.addEventListener("click", function () {
    var vis = scopeSel.value === "teams" && teamsIn.value.trim()
      ? { kind: "teams", teams: teamsIn.value.split(",").map(function (s) { return s.trim(); }).filter(Boolean) }
      : { kind: "all_members" };
    var payload = {
      name: nameIn.value.trim(),
      description: descIn.value.trim(),
      mode: orgConnUi.mode,
      provider: providerIn.value.trim(),
      clientId: clientIdIn.value.trim(),
      clientSecret: orgConnUi.mode === "oauth_app" ? secretIn.value.trim() : "",
      managedSecret: orgConnUi.mode === "managed_secret" ? secretIn.value.trim() : "",
      endpointUrl: urlIn.value.trim(),
      secretSlotName: slotIn.value.trim(),
      visibility: vis,
      policyFloor: { readOnly: roCheck.checked, requireWriteApproval: waCheck.checked },
    };
    orgConnUi.saving = true;
    render();
    postJson("/api/org-connectors/save", payload).then(function () {
      orgConnUi.saving = false;
      orgConnUi.adding = false;
      toast(t("ui.next.orgc.saved"));
      loadOrgConnUi();
    }, function (error) {
      orgConnUi.saving = false;
      failed(error);
      render();
    });
  });
  cancel.addEventListener("click", function () { orgConnUi.adding = false; render(); });
  acts.appendChild(save); acts.appendChild(cancel);
  form.appendChild(acts);
  return form;
}

function renderOrgConnectorsAdminBlock(view) {
  if (!canOperateInstallation()) return;
  if (orgConnUi.items === null && !orgConnUi.loading) loadOrgConnUi();
  var items = orgConnUi.items || [];
  var sec = el("section", "setting");
  sec.dataset.orgConnectorsAdmin = "1";
  var head = el("div", "orgc-head");
  var copy = el("div");
  copy.appendChild(el("h2", "group", t("ui.next.orgc.adminTitle")));
  copy.appendChild(el("p", "why", t("ui.next.orgc.adminDesc")));
  head.appendChild(copy);
  var addBtn = el("button", "act-primary", t("ui.next.orgc.addBtn"));
  addBtn.dataset.orgcAdd = "1";
  addBtn.addEventListener("click", function () { orgConnUi.adding = !orgConnUi.adding; render(); });
  head.appendChild(addBtn);
  sec.appendChild(head);

  if (orgConnUi.adding) sec.appendChild(renderOrgConnAdminForm());

  if (items.length) {
    var grid = el("div", "orgc-grid");
    items.forEach(function (item) {
      var card = el("div", "orgc-card");
      card.dataset.orgcId = item.id;
      var ch = el("div", "orgc-head");
      ch.appendChild(el("span", "orgc-title", item.name));
      ch.appendChild(el("span", "why", tCount("ui.next.orgc.boundCount", item.bindingCount || 0)));
      card.appendChild(ch);
      card.appendChild(orgConnPolicyBadges(item));
      if (item.description) card.appendChild(el("p", "why", item.description));
      var acts = el("div", "acts");
      var rm = el("button", "act-danger", t("ui.next.vault.remove"));
      rm.addEventListener("click", function () {
        postJson("/api/org-connectors/remove", { id: item.id }).then(function () {
          toast(t("ui.next.orgc.removed"));
          loadOrgConnUi();
        }, failed);
      });
      acts.appendChild(rm);
      card.appendChild(acts);
      grid.appendChild(card);
    });
    sec.appendChild(grid);
  } else {
    sec.appendChild(el("p", "why", t("ui.next.orgc.empty")));
  }
  view.appendChild(sec);
}

function renderOrgConnectorsMemberBlock(view) {
  if (orgConnUi.items === null && !orgConnUi.loading) loadOrgConnUi();
  var items = orgConnUi.items || [];
  if (!items.length) return;
  var sec = el("section", "setting");
  sec.dataset.orgConnectorsMember = "1";
  sec.appendChild(el("h2", "group", t("ui.next.orgc.memberTitle")));
  sec.appendChild(el("p", "why", t("ui.next.orgc.memberDesc")));
  var grid = el("div", "orgc-grid");
  items.forEach(function (item) {
    var card = el("div", "orgc-card");
    card.dataset.orgcMemberId = item.id;
    var ch = el("div", "orgc-head");
    ch.appendChild(el("span", "orgc-title", item.name));
    if (item.mode === "managed_secret" || item.bound) {
      var ok = el("span", "chip");
      ok.classList.add("done");
      ok.textContent = t(item.mode === "managed_secret" ? "ui.next.orgc.readyManaged" : "ui.next.orgc.boundBadge");
      ch.appendChild(ok);
    }
    card.appendChild(ch);
    card.appendChild(orgConnPolicyBadges(item));
    if (item.description) card.appendChild(el("p", "why", item.description));

    var acts = el("div", "acts");
    if (item.mode === "oauth_app") {
      if (item.bound) {
        var unbind = el("button", "act", t("ui.next.orgc.unbindBtn"));
        unbind.addEventListener("click", function () {
          postJson("/api/org-connectors/unbind", { id: item.id }).then(function () { toast(t("ui.next.orgc.unbound")); loadOrgConnUi(); }, failed);
        });
        acts.appendChild(unbind);
      } else {
        var bind = el("button", "act-primary", t("ui.next.orgc.bindBtn"));
        bind.addEventListener("click", function () {
          postJson("/api/org-connectors/bind", { id: item.id }).then(function () { toast(t("ui.next.orgc.boundToast")); loadOrgConnUi(); }, failed);
        });
        acts.appendChild(bind);
      }
    } else if (item.mode === "shared_template") {
      if (item.bound) {
        var unbind2 = el("button", "act", t("ui.next.orgc.unbindBtn"));
        unbind2.addEventListener("click", function () {
          postJson("/api/org-connectors/unbind", { id: item.id }).then(function () { toast(t("ui.next.orgc.unbound")); loadOrgConnUi(); }, failed);
        });
        acts.appendChild(unbind2);
      } else {
        var keyIn = el("input");
        keyIn.type = "password";
        keyIn.placeholder = item.secretSlotName || t("ui.next.orgc.slotPlaceholder");
        var enable = el("button", "act-primary", t("ui.next.orgc.enableTemplate"));
        enable.addEventListener("click", function () {
          postJson("/api/org-connectors/bind", { id: item.id, personalSecret: keyIn.value.trim() }).then(function () {
            toast(t("ui.next.orgc.boundToast"));
            loadOrgConnUi();
          }, failed);
        });
        acts.appendChild(keyIn);
        acts.appendChild(enable);
      }
    }
    if (acts.childNodes.length) card.appendChild(acts);
    grid.appendChild(card);
  });
  sec.appendChild(grid);
  view.appendChild(sec);
}
`;
