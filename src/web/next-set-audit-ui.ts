/**
 * Settings → Audit (INV-2314, docs/111 §5): an Admin's pane. Today it exports the whole organisation's audit for a
 * window as one package (audit-export-routes.ts); the time-ordered view of the acts in it is INV-2315's.
 *
 * The export is two steps the page takes in one press: ask for it (the server writes `audit.export` first and
 * answers a link that works once, for five minutes) and follow the link, which the browser saves as it arrives.
 */
export const NEXT_SET_AUDIT_JS = `
var auditExport = { busy: false, error: "" };

function auditDay(offset) { var at = new Date(Date.now() + offset * 86400000); return at.getFullYear() + "-" + String(at.getMonth() + 1).padStart(2, "0") + "-" + String(at.getDate()).padStart(2, "0"); }

function auditDateField(words, value) {
  var label = el("label", "", words), input = el("input");
  input.type = "date"; input.value = value; input.max = auditDay(0);
  label.appendChild(input);
  return { label: label, input: input };
}

/** Asks for the package and saves it: the window is the two days, whole, in the person's own time zone. */
function exportAudit(fromDay, toDay) {
  var from = new Date(fromDay + "T00:00:00"), to = new Date(toDay + "T23:59:59.999");
  if (isNaN(from.getTime()) || isNaN(to.getTime()) || from > to) { auditExport.error = t("ui.next.audit.export.badRange"); render(); return; }
  auditExport.busy = true; auditExport.error = ""; render();
  postJson("/api/audit/export", { from: from.toISOString(), to: to.toISOString() }).then(function (got) {
    var link = el("a");
    link.href = got.url; link.download = ""; link.style.display = "none";
    document.body.appendChild(link); link.click(); link.remove();
    toast(t("ui.next.audit.export.started"));
  }, function (error) { auditExport.error = error.message || String(error); }).then(function () { auditExport.busy = false; if (next.view === "settings") render(); });
}

function auditExportBlock() {
  var box = el("section", "setting"), fields = el("div", "fields"), go = el("button", "act-primary", t(auditExport.busy ? "ui.next.audit.export.working" : "ui.next.audit.export.go"));
  var from = auditDateField(t("ui.next.audit.export.from"), auditDay(-30)), to = auditDateField(t("ui.next.audit.export.to"), auditDay(0));
  box.appendChild(el("h2", "group", t("ui.next.audit.export.title")));
  box.appendChild(el("p", "", t("ui.next.audit.export.why")));
  fields.appendChild(from.label); fields.appendChild(to.label);
  box.appendChild(fields);
  box.appendChild(el("p", "guidance", t("ui.next.audit.export.recorded")));
  box.appendChild(el("p", "guidance", t("ui.next.audit.export.verify")));
  go.disabled = auditExport.busy;
  go.addEventListener("click", function () { exportAudit(from.input.value, to.input.value); });
  box.appendChild(go);
  if (auditExport.error) box.appendChild(el("p", "needbox", auditExport.error));
  return box;
}

function renderAuditPane(view) { view.appendChild(auditExportBlock()); }
`;
