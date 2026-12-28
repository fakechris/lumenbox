/**
 * Organisation Dual-Track Shared MCP & Skills Catalog UI (INV-2783):
 *   - `renderSharedCatalogBlock(view, kind)`: opt-in "Shared Catalog" + "Org Required" cards
 *     mounted inside Settings -> Skills (`skill`) and Settings -> Connect apps -> Org provided (`mcp`).
 *   - `renderOrgCatalogAdminBlock(view)`: Admin review queue (approve to Shared / promote to Required / reject)
 *     and direct-share policy toggle ("Allow members to publish directly to Shared Catalog").
 *   - `openShareToOrgModal(kind, preset)`: sanitized preview + persistence precheck submission helper.
 */

export const NEXT_SET_SHARED_CATALOG_CSS = `
.shcat-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(290px, 1fr)); gap: 10px; }
.shcat-card { display: flex; flex-direction: column; gap: 8px; padding: 13px 14px; border-radius: 12px; border: 1px solid var(--border); background: var(--surface); }
.shcat-runs { margin: 0; padding: 8px 10px; border-radius: 8px; background: var(--surface-2, rgba(127,127,127,.08));
  font: 12px/1.45 ui-monospace, SFMono-Regular, Menlo, monospace; white-space: pre-wrap; overflow-wrap: anywhere; max-height: 16em; overflow: auto; }
.shcat-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.shcat-title { font-weight: 600; font-size: 14px; }
.shcat-badges { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; }
.shcat-share-box { display: flex; flex-direction: column; gap: 10px; padding: 14px; border-radius: 12px; border: 1px solid var(--border-strong); background: var(--surface); }
`;

export const NEXT_SET_SHARED_CATALOG_JS = `
var shcatUi = { data: null, loading: false, sharing: null };

function loadShcatUi() {
  readSettingsSnapshot(shcatUi, "/api/org-catalog", function (got) {
    shcatUi.data = got;
  }, function () {
    shcatUi.data = { items: [], pending: [], policy: { allowDirectMemberShare: false }, isAdmin: false };
  });
}

function startShareToOrg(kind, preset) {
  shcatUi.sharing = Object.assign({ kind: kind, name: "", description: "", endpointUrl: "", command: "" }, preset || {});
  render();
}

function renderShareToOrgForm() {
  var s = shcatUi.sharing;
  if (!s) return null;
  var box = el("div", "shcat-share-box");
  box.dataset.shcatShareForm = "1";
  box.appendChild(el("b", "", t("ui.next.shcat.shareTitle")));
  box.appendChild(el("p", "why", t("ui.next.shcat.shareHint")));

  var nameIn = el("input"), descIn = el("input"), extraIn = el("input");
  nameIn.value = s.name || "";
  descIn.value = s.description || "";
  descIn.placeholder = t("ui.next.shcat.descPlaceholder");
  extraIn.value = s.endpointUrl || s.command || "";
  extraIn.placeholder = t(s.kind === "mcp" ? "ui.next.shcat.mcpEndpointPlaceholder" : "ui.next.shcat.skillCmdPlaceholder");

  box.appendChild(labelled(t("ui.next.shcat.nameLabel"), nameIn));
  box.appendChild(labelled(t("ui.next.shcat.descLabel"), descIn));
  box.appendChild(labelled(t(s.kind === "mcp" ? "ui.next.shcat.mcpEndpointLabel" : "ui.next.shcat.skillCmdLabel"), extraIn));

  // A preflight describes one version of this form. No other redraw or POST
  // owns its fields, and a previous preview cannot approve a later edit.
  var summary = el("p", "why");
  function bind(input, field) {
    input.dataset.focusOnly = "1";
    input.disabled = !!s.saving;
    input.addEventListener("input", function () {
      s[field] = input.value;
      s.preview = s.check = null;
      summary.hidden = true;
    });
  }
  bind(nameIn, "name"); bind(descIn, "description"); bind(extraIn, s.kind === "mcp" ? "endpointUrl" : "command");
  if (s.preview) {
    var p = s.preview;
    var note = p.persistence && !p.persistence.ok
      ? t("ui.next.shcat.persistBlocked", { list: (p.persistence.issues || []).join("; ") })
      : t("ui.next.shcat.sanitizeSummary", { n: p.redactedCount || 0, slots: (p.strippedSlots || []).join(", ") || "—" });
    summary.textContent = note; box.appendChild(summary);
  }

  var acts = el("div", "acts");
  var previewBtn = el("button", "act", t("ui.next.shcat.previewBtn"));
  var submitBtn = el("button", "act-primary", t("ui.next.shcat.submitBtn"));
  var cancelBtn = el("button", "act", t("ui.next.auto.cancel"));
  submitBtn.disabled = previewBtn.disabled = cancelBtn.disabled = !!s.saving;

  function buildPayload() {
    var payload = { kind: s.kind, name: nameIn.value.trim(), description: descIn.value.trim() };
    if (s.kind === "mcp") payload.endpointUrl = extraIn.value.trim();
    else payload.command = extraIn.value.trim();
    return payload;
  }

  previewBtn.addEventListener("click", function () {
    var check = s.check = {};
    postJson("/api/org-catalog/preview", buildPayload(), undefined, { keepEdits: true }).then(function (got) {
      if (shcatUi.sharing !== s || s.check !== check) return;
      s.preview = got;
      render();
    }, function (error) { if (shcatUi.sharing === s && s.check === check) failed(error); });
  });
  submitBtn.addEventListener("click", function () {
    if (s.saving || shcatUi.sharing !== s) return;
    var payload = buildPayload();
    s.saving = true; s.check = null;
    render();
    postJson("/api/org-catalog/submit", payload, undefined, { keepEdits: true }).then(function (got) {
      if (shcatUi.sharing === s) shcatUi.sharing = null;
      toast(t(got.item && got.item.status === "published" ? "ui.next.shcat.publishedToast" : "ui.next.shcat.submittedToast"));
      loadShcatUi();
    }, function (error) {
      s.saving = false;
      failed(error);
      render();
    });
  });
  cancelBtn.addEventListener("click", function () { shcatUi.sharing = null; render(); });
  acts.appendChild(previewBtn); acts.appendChild(submitBtn); acts.appendChild(cancelBtn);
  box.appendChild(acts);
  return box;
}

function renderSharedCatalogBlock(view, kind) {
  if (shcatUi.data === null && !shcatUi.loading) loadShcatUi();
  var data = shcatUi.data || { items: [], pending: [], policy: {} };
  var items = (data.items || []).filter(function (i) { return !kind || i.kind === kind; });

  var sec = el("section", "setting");
  sec.dataset.sharedCatalog = kind || "all";
  var head = el("div", "shcat-head");
  var copy = el("div");
  copy.appendChild(el("h2", "group", t("ui.next.shcat.title")));
  copy.appendChild(el("p", "why", t("ui.next.shcat.desc")));
  head.appendChild(copy);
  var shareBtn = el("button", "act", t("ui.next.shcat.shareBtn"));
  shareBtn.dataset.shcatShareBtn = kind || "skill";
  shareBtn.disabled = !!shcatUi.sharing && shcatUi.sharing.kind === (kind || "skill");
  shareBtn.addEventListener("click", function () { startShareToOrg(kind || "skill"); });
  head.appendChild(shareBtn);
  sec.appendChild(head);

  if (shcatUi.sharing && (!kind || shcatUi.sharing.kind === kind)) {
    sec.appendChild(renderShareToOrgForm());
  }

  if (items.length) {
    var grid = el("div", "shcat-grid");
    items.forEach(function (item) {
      var card = el("div", "shcat-card");
      card.dataset.shcatItem = item.id;
      var ch = el("div", "shcat-head");
      ch.appendChild(el("span", "shcat-title", item.name));
      var trackChip = el("span", "chip");
      trackChip.textContent = t("ui.next.shcat.trackShared");
      ch.appendChild(trackChip);
      card.appendChild(ch);

      var badges = el("div", "shcat-badges");
      badges.appendChild(el("span", "chip", "v" + (item.version || "1.0.0")));
      badges.appendChild(el("span", "why", t("ui.next.shcat.byAuthor", { author: item.authorName || "" })));
      if (item.track === "shared") badges.appendChild(el("span", "why", tCount("ui.next.shcat.enabledCount", item.enabledCount || 0)));
      card.appendChild(badges);
      if (item.description) card.appendChild(el("p", "why", item.description));

      if (item.track === "shared") {
        var acts = el("div", "acts");
        var btn = el("button", item.enabledForMe ? "act" : "act-primary", t(item.enabledForMe ? "ui.next.apps.pause" : "ui.next.orgc.enableTemplate"));
        btn.addEventListener("click", function () {
          postJson("/api/org-catalog/toggle", { id: item.id, enabled: !item.enabledForMe }).then(function () {
            toast(t(item.enabledForMe ? "ui.next.shcat.disabledToast" : "ui.next.shcat.enabledToast"));
            loadShcatUi();
          }, failed);
        });
        acts.appendChild(btn);
        card.appendChild(acts);
      }
      grid.appendChild(card);
    });
    sec.appendChild(grid);
  } else {
    sec.appendChild(el("p", "why", t("ui.next.shcat.empty")));
  }
  view.appendChild(sec);
}

function renderOrgCatalogAdminBlock(view) {
  if (!canOperateInstallation()) return;
  if (shcatUi.data === null && !shcatUi.loading) loadShcatUi();
  var data = shcatUi.data || { items: [], pending: [], policy: { allowDirectMemberShare: false } };
  var sec = el("section", "setting");
  sec.dataset.shcatAdmin = "1";
  sec.appendChild(el("h2", "group", t("ui.next.shcat.adminTitle")));
  sec.appendChild(el("p", "why", t("ui.next.shcat.adminDesc")));

  var polCheck = el("input"), polLbl = el("label", "tool");
  polCheck.type = "checkbox";
  polCheck.checked = Boolean(data.policy && data.policy.allowDirectMemberShare);
  polCheck.addEventListener("change", function () {
    postJson("/api/org-catalog/policy", { allowDirectMemberShare: polCheck.checked }).then(function () {
      toast(t("ui.next.settings.saved2"));
      loadShcatUi();
    }, failed);
  });
  polLbl.appendChild(polCheck);
  polLbl.appendChild(document.createTextNode(" " + t("ui.next.shcat.allowDirectShare")));
  sec.appendChild(polLbl);

  var pending = data.pending || [];
  if (pending.length) {
    var grid = el("div", "shcat-grid");
    pending.forEach(function (item) {
      var card = el("div", "shcat-card");
      card.appendChild(el("span", "shcat-title", item.name + " (" + item.kind.toUpperCase() + ")"));
      card.appendChild(el("p", "why", t("ui.next.shcat.byAuthor", { author: item.authorName || "" }) + (item.description ? " · " + item.description : "")));
      // What approving it runs, as members will get it: nobody approves a thing they were not shown (INV-2811).
      var runs = [item.endpointUrl, [item.command].concat(item.args || []).filter(Boolean).join(" "), item.body].filter(Boolean).join("\\n\\n");
      if (runs) { card.appendChild(el("p", "why", t("ui.next.shcat.runs"))); card.appendChild(el("pre", "shcat-runs", runs)); }
      if ((item.secretSlots || []).length) card.appendChild(el("p", "why", t("ui.next.shcat.secretsAsked", { slots: item.secretSlots.join(", ") })));
      var acts = el("div", "acts");
      var okShared = el("button", "act-primary", t("ui.next.shcat.approveShared"));
      var rej = el("button", "act-danger", t("ui.next.shcat.reject"));
      okShared.addEventListener("click", function () { postJson("/api/org-catalog/review", { id: item.id, action: "approve_shared" }).then(loadShcatUi, failed); });
      rej.addEventListener("click", function () { postJson("/api/org-catalog/review", { id: item.id, action: "reject" }).then(loadShcatUi, failed); });
      acts.appendChild(okShared); acts.appendChild(rej);
      card.appendChild(acts);
      grid.appendChild(card);
    });
    sec.appendChild(grid);
  } else {
    sec.appendChild(el("p", "why", t("ui.next.shcat.noPending")));
  }
  // Items kept as stored because their credentials could not be cleaned: shown to the admin only, by name and why (INV-2811).
  (data.needsAttention || []).forEach(function (item) {
    sec.appendChild(el("p", "why", t("ui.next.shcat.notCleaned", { name: item.name, reason: item.reason })));
  });
  view.appendChild(sec);
}
`;
