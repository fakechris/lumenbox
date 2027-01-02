/**
 * Permissions & Guardrails Ledger UI for Settings (INV-2778).
 * Replaces technical jargon with:
 *   1. Two intuitive global default modes ("Ask before important actions" vs "Ask before every step")
 *   2. Four countable drill-down rows (Apps/MCP, Websites & browser logins, Local/sandbox standing grants, Routines)
 *   3. One-click "Clear sandbox browser cookies" and "Reset default policy" actions
 * Admin supervision watchdog & runs remain available underneath in a collapsible `<details>` block.
 */

export const NEXT_SET_PERMISSIONS_CSS = `
.perm-modes { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: var(--set-card-gap); }
.perm-mode {
  display: flex; flex-direction: column; gap: 4px; text-align: left; padding: var(--set-card-pad);
  border-radius: var(--set-radius-card); border: var(--set-border-card); background: var(--set-surface-card); box-shadow: var(--set-shadow-card);
}
.perm-mode:hover { border-color: var(--border-strong); }
.perm-mode[aria-pressed="true"] { border-color: var(--accent); background: var(--accent-soft); }
.perm-mode-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; font-weight: 600; font-size: var(--set-fs-nav); }
.perm-mode-desc { font-size: var(--set-fs-meta); color: var(--muted); }
.perm-ledger { display: flex; flex-direction: column; gap: 6px; }
.perm-drill {
  display: flex; align-items: center; justify-content: space-between; gap: var(--set-card-gap); width: 100%;
  padding: var(--set-card-pad); border-radius: var(--set-radius-card); border: var(--set-border-card); background: var(--set-surface-card); text-align: left;
}
.perm-drill:hover { border-color: var(--border-strong); }
.perm-drill-right { display: flex; align-items: center; gap: 8px; flex: none; }
.perm-detail { padding: var(--set-inset-pad); border-radius: var(--set-radius-inset); background: var(--set-surface-inset); border: var(--set-border-card); display: flex; flex-direction: column; gap: 6px; }
.perm-reset-bar { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
@media (max-width: 720px) { .perm-modes { grid-template-columns: 1fr; } }
`;

export const NEXT_SET_PERMISSIONS_JS = `
var permUi = { data: null, loading: false, error: "", failed: false, openKey: "", confirming: "" };

function loadPermUi() {
  permUi.loading = true;
  readLatest(slotIn(permUi, "read"), "/api/permissions", function (got) {
    permUi.data = got;
    permUi.error = "";
    permUi.failed = false;
  }, function (error) {
    permUi.error = (error && error.message) || String(error);
    permUi.failed = true;
    permUi.data = { defaultMode: "important_only", counts: { connectors: 0, websites: 0, local: 0, routines: 0 }, items: { connectors: [], websites: [], local: [], routines: [] }, browserSessionCount: 0 };
  }).then(function (outcome) {
    if (outcome === "old") return;
    permUi.loading = false;
    if (next.view === "settings" && settings.pane === "supervision") render();
  });
}

function renderPermDrillDetail(key, items) {
  var box = el("div", "perm-detail");
  if (!items || !items.length) {
    box.appendChild(el("p", "why", t("ui.next.perm.empty." + key)));
    return box;
  }
  items.forEach(function (item) {
    var line = el("div", "fact");
    if (key === "connectors") {
      line.appendChild(el("span", "", item.name));
      line.appendChild(el("span", "why", item.enabled ? t("ui.next.apps.status.connected") : t("ui.next.apps.status.paused")));
    } else if (key === "websites") {
      line.appendChild(el("span", "", item.domain));
      line.appendChild(el("span", "why", item.kind === "session" ? t("ui.next.perm.siteSession", { n: item.cookieCount || 0 }) : t("ui.next.perm.siteAllowlist")));
    } else if (key === "local") {
      line.appendChild(el("span", "", agentName(item.agentId) + " · " + item.description));
      var revoke = el("button", "act", t("ui.next.mine.revoke"));
      revoke.addEventListener("click", function () {
        postJson("/api/policy/revoke", { fingerprint: item.fingerprint }).then(function () {
          toast(t("ui.next.perm.revoked"));
          loadPermUi();
        }, failed);
      });
      line.appendChild(revoke);
    } else if (key === "routines") {
      line.appendChild(el("span", "", agentName(item.agentId) + " · " + item.name));
      line.appendChild(el("span", "why", item.triggerType || ""));
    }
    box.appendChild(line);
  });
  return box;
}

function renderPermissionsLedger(view) {
  if (permUi.data === null && !permUi.loading) {
    view.appendChild(el("p", "empty", t("ui.next.auto.reading")));
    loadPermUi();
    return;
  }
  var data = permUi.data || { defaultMode: "important_only", counts: { connectors: 0, websites: 0, local: 0, routines: 0 }, items: { connectors: [], websites: [], local: [], routines: [] }, browserSessionCount: 0 };
  if (permUi.error) view.appendChild(el("p", "setting-error", permUi.error));

  // 1. Two intuitive global default modes
  var modeSec = el("section", "setting"), modeHead = el("div", "setting-head");
  modeHead.appendChild(el("h2", "group", t("ui.next.perm.defaultTitle")));
  modeSec.appendChild(modeHead);
  modeSec.appendChild(el("p", "why", t("ui.next.perm.defaultDesc")));
  var modes = el("div", "perm-modes");
  ["important_only", "always_ask"].forEach(function (mode) {
    var card = el("button", "perm-mode");
    card.dataset.permMode = mode;
    card.setAttribute("aria-pressed", String(data.defaultMode === mode));
    var head = el("div", "perm-mode-head");
    head.appendChild(el("span", "", t("ui.next.perm.mode." + mode)));
    if (mode === "important_only") head.appendChild(el("span", "chip", t("ui.next.perm.recommended")));
    card.appendChild(head);
    card.appendChild(el("span", "perm-mode-desc", t("ui.next.perm.modeDesc." + mode)));
    // Whether there is anything to save is asked of what is held when this choice's turn comes, not of what was drawn:
    // chosen back while the other choice is still on its way, it is sent after it and is what stays (INV-3848).
    card.addEventListener("click", function () {
      writeNext(slotIn(permUi, "read"), function () {
        return (permUi.data || data).defaultMode === mode ? null : postJson("/api/permissions/default", { defaultMode: mode });
      }, { whole: function (got) { permUi.data = Object.assign({}, permUi.data || data, { defaultMode: got.defaultMode || mode }); render(); },
        done: function () { toast(t("ui.next.perm.modeSaved")); }, failed: failed });
    });
    modes.appendChild(card);
  });
  modeSec.appendChild(modes);
  view.appendChild(modeSec);

  // 2. Four countable drill-down rows
  var ledgerSec = el("section", "setting"), ledgerHead = el("div", "setting-head");
  ledgerHead.appendChild(el("h2", "group", t("ui.next.perm.ledgerTitle")));
  ledgerSec.appendChild(ledgerHead);
  ledgerSec.appendChild(el("p", "why", permUi.failed ? t("ui.next.sup.countsUnavailable") : t("ui.next.perm.ledgerDesc")));
  var ledger = el("div", "perm-ledger");
  ["connectors", "websites", "local", "routines"].forEach(function (key) {
    var count = (data.counts && data.counts[key]) || 0;
    var row = el("button", "perm-drill");
    row.dataset.permDrill = key;
    row.appendChild(el("span", "", t("ui.next.perm.row." + key)));
    var right = el("span", "perm-drill-right");
    right.appendChild(el("span", "chip", permUi.failed ? "—" : tCount("ui.next.perm.count", count)));
    right.appendChild(el("span", "why", permUi.openKey === key ? "▾" : "›"));
    row.appendChild(right);
    row.addEventListener("click", function () {
      permUi.openKey = permUi.openKey === key ? "" : key;
      render();
    });
    ledger.appendChild(row);
    if (permUi.openKey === key) {
      ledger.appendChild(renderPermDrillDetail(key, data.items && data.items[key]));
    }
  });
  ledgerSec.appendChild(ledger);
  view.appendChild(ledgerSec);

  // 3. One-click clear sandbox browser cookies & reset defaults
  var resetSec = el("section", "setting"), resetHead = el("div", "setting-head");
  resetHead.appendChild(el("h2", "group", t("ui.next.perm.resetTitle")));
  resetSec.appendChild(resetHead);
  resetSec.appendChild(el("p", "why", t(data.quickActions === "own" ? "ui.next.perm.resetDescOwn" : "ui.next.perm.resetDesc")));
  var bar = el("div", "perm-reset-bar");
  var clearBtn = el("button", permUi.confirming === "clear" ? "act-danger" : "act", t(permUi.confirming === "clear" ? "ui.next.perm.clearBrowserSure" : "ui.next.perm.clearBrowser"));
  clearBtn.addEventListener("click", function () {
    if (permUi.confirming !== "clear") { permUi.confirming = "clear"; render(); return; }
    permUi.confirming = "";
    postJson("/api/permissions/clear-browser", {}).then(function (got) {
      toast(tCount("ui.next.perm.clearedBrowser", got.clearedCount || 0));
      loadPermUi();
    }, failed);
  });
  var resetBtn = el("button", "act-danger", t(permUi.confirming === "reset" ? "ui.next.perm.resetBtnSure" : "ui.next.perm.resetBtn"));
  resetBtn.addEventListener("click", function () {
    if (permUi.confirming !== "reset") { permUi.confirming = "reset"; render(); return; }
    permUi.confirming = "";
    postJson("/api/permissions/reset", {}).then(function (got) {
      toast(tCount("ui.next.perm.resetDone", got.revokedCount || 0));
      loadPermUi();
    }, failed);
  });
  bar.appendChild(clearBtn);
  bar.appendChild(resetBtn);
  resetSec.appendChild(bar);
  view.appendChild(resetSec);
}
`;
