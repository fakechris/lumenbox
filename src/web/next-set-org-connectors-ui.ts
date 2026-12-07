/**
 * Organisation connections UI (INV-2781, INV-2810):
 *   - Admin block (`renderOrgConnectorsAdminBlock`): records an OAuth app, a shared secret for an endpoint, or an MCP
 *     template with a personal key slot, visible to all members. It says plainly that no agent uses one yet, and a
 *     connection whose secret was lost to the old shared ids asks for it again in place.
 *   - Member block (`renderOrgConnectorsMemberBlock`), inside "Connect apps -> Org provided": what the organisation has
 *     recorded, each marked "not available yet". No bind, no enable, no "ready": none of them does anything for an
 *     agent yet. A personal key saved before INV-2810 can be removed.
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
[data-org-connectors-admin] .why, [data-org-connectors-member] .why { white-space: normal; }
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

function orgConnBadges(item) {
  var badges = el("div", "orgc-badges");
  badges.appendChild(el("span", "chip", t("ui.next.orgc.mode." + item.mode)));
  if (item.visibility && item.visibility.kind === "boxes") {
    badges.appendChild(el("span", "chip", t("ui.next.orgc.scopeBoxes", { n: (item.visibility.boxIds || []).length })));
  } else if (item.visibility && item.visibility.kind === "teams") {
    badges.appendChild(el("span", "chip", t("ui.next.orgc.scopeTeamsNone")));
  } else {
    badges.appendChild(el("span", "chip", t("ui.next.orgc.scopeAll")));
  }
  var idle = el("span", "chip", t("ui.next.orgc.notInUse"));
  idle.dataset.orgcNotInUse = "1";
  badges.appendChild(idle);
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
  form.appendChild(el("p", "why", t("ui.next.orgc.scopeAllNote")));

  var acts = el("div", "acts");
  var save = el("button", "act-primary", t("ui.next.orgc.saveBtn"));
  var cancel = el("button", "act", t("ui.next.auto.cancel"));
  save.disabled = orgConnUi.saving;
  save.addEventListener("click", function () {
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
      visibility: { kind: "all_members" },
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

/** A connection whose secret went with another connection's under the old shared ids: the admin enters it again here. */
function orgConnReenter(item) {
  var box = el("div", "acts");
  box.dataset.orgcReenter = item.id;
  var keyIn = el("input");
  keyIn.type = "password"; keyIn.autocomplete = "new-password";
  keyIn.placeholder = t(item.mode === "oauth_app" ? "ui.next.orgc.clientSecretPlaceholder" : "ui.next.orgc.managedSecretPlaceholder");
  var saveKey = el("button", "act-primary", t("ui.next.orgc.reenterBtn"));
  saveKey.addEventListener("click", function () {
    var value = keyIn.value.trim();
    if (!value) return;
    var payload = {
      id: item.id, name: item.name, description: item.description, mode: item.mode, provider: item.provider, clientId: item.clientId,
      scopes: item.scopes, endpointUrl: item.endpointUrl, authHeader: item.authHeader, transport: item.transport, command: item.command,
      args: item.args, secretSlotName: item.secretSlotName, visibility: item.visibility, enabled: item.enabled,
    };
    payload[item.mode === "oauth_app" ? "clientSecret" : "managedSecret"] = value;
    postJson("/api/org-connectors/save", payload).then(function () { toast(t("ui.next.orgc.saved")); loadOrgConnUi(); }, failed);
  });
  box.appendChild(keyIn);
  box.appendChild(saveKey);
  return box;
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
  var notice = el("p", "why", t("ui.next.orgc.notInUseNote"));
  notice.dataset.orgcNotice = "1";
  sec.appendChild(notice);

  if (orgConnUi.adding) sec.appendChild(renderOrgConnAdminForm());

  if (items.length) {
    var grid = el("div", "orgc-grid");
    items.forEach(function (item) {
      var card = el("div", "orgc-card");
      card.dataset.orgcId = item.id;
      var ch = el("div", "orgc-head");
      ch.appendChild(el("span", "orgc-title", item.name));
      if (item.secretNeeded) {
        var lost = el("span", "chip");
        lost.classList.add("need");
        lost.textContent = t("ui.next.orgc.secretNeeded");
        ch.appendChild(lost);
      }
      card.appendChild(ch);
      card.appendChild(orgConnBadges(item));
      if (item.description) card.appendChild(el("p", "why", item.description));
      if (item.secretNeeded) {
        card.appendChild(el("p", "why", t("ui.next.orgc.secretNeededWhy")));
        card.appendChild(orgConnReenter(item));
      }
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
    card.appendChild(ch);
    card.appendChild(orgConnBadges(item));
    if (item.description) card.appendChild(el("p", "why", item.description));
    if (item.hasSavedKey) {
      var acts = el("div", "acts");
      var forget = el("button", "act", t("ui.next.orgc.forgetKeyBtn"));
      forget.addEventListener("click", function () {
        postJson("/api/org-connectors/unbind", { id: item.id }).then(function () { toast(t("ui.next.orgc.keyForgotten")); loadOrgConnUi(); }, failed);
      });
      acts.appendChild(forget);
      card.appendChild(acts);
    }
    grid.appendChild(card);
  });
  sec.appendChild(grid);
  view.appendChild(sec);
}
`;
