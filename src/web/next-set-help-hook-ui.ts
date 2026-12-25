/**
 * The help webhook in Settings → Team (INV-3000): the organisation's HTTPS address, its signing secret
 * (shown when it is set and when it is rotated, never again), a test event, and the latest deliveries
 * with how each went. An agent's own address is set through the same route with `scope`.
 */
export const NEXT_SET_HELP_HOOK_JS = `
function helpHookBlock() {
  var hook = limits.hook;
  if (!hook) return null;
  var box = el("section", "setting"), head = el("div", "setting-head"), left = el("div", "setting-head-left"), org = (hook.targets || []).filter(function (target) { return target.scope === "org"; })[0];
  left.appendChild(el("h2", "group", t("ui.next.hook.title")));
  head.appendChild(left); box.appendChild(head);
  box.appendChild(el("p", "why", t("ui.next.hook.note")));
  var url = el("input"), acts = el("div", "acts");
  url.value = org ? org.url : "";
  box.appendChild(labelled(t("ui.next.hook.url"), url));
  var shown = function (got) { if (got && got.secret) box.appendChild(el("p", "fact", t("ui.next.hook.secret", { secret: got.secret }))); };
  var act = function (said, path, body, after) {
    var go = el("button", "act", said);
    go.addEventListener("click", function () { postJson(path, body()).then(function (got) { after(got); loadLimits(); }, failed); });
    acts.appendChild(go);
  };
  act(t("ui.next.hook.save"), "/api/help-webhook", function () { return { url: url.value.trim() }; }, function (got) { toast(t("ui.next.settings.saved2")); shown(got); });
  if (org) {
    act(t("ui.next.hook.test"), "/api/help-webhook/test", function () { return {}; }, function (got) { toast(t(got && got.delivered ? "ui.next.hook.tested" : "ui.next.hook.untested")); });
    act(t("ui.next.hook.rotate"), "/api/help-webhook/rotate", function () { return {}; }, shown);
    act(t("ui.next.hook.remove"), "/api/help-webhook/remove", function () { return {}; }, function () { toast(t("ui.next.settings.saved2")); });
  }
  box.appendChild(acts);
  (hook.deliveries || []).slice(0, 10).forEach(function (row) {
    var line = el("div", "fact");
    line.appendChild(el("div", "", (row.type || "") + " · " + t(row.status === "sent" ? "ui.next.hook.sent" : row.status === "pending" ? "ui.next.hook.pending" : "ui.next.hook.dropped", { n: row.attempts })));
    line.appendChild(el("div", "why", new Date(row.at).toLocaleString() + (row.lastError ? " · " + row.lastError : "")));
    box.appendChild(line);
  });
  return box;
}
`;
