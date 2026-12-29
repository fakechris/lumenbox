/**
 * The help webhook in Settings → Team (INV-3000): the organisation's HTTPS address, its signing secret
 * (shown when it is set and when it is rotated, until the person says they have it, never again), a test event, and the latest deliveries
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
  // Held, not put on what is drawn: the reads that follow draw this again (INV-3894).
  var shown = function (got) { if (got && got.secret) limits.hookSecret = got.secret; render(); };
  var act = function (said, path, body, after) {
    var go = el("button", "act", said);
    go.addEventListener("click", function () {
      var request = sendOnce(limits, "sending:" + path, function () { return postJson(path, body()); });
      if (request) request.then(function (got) { after(got); loadLimits(); }, failed);
    });
    acts.appendChild(go);
  };
  act(t("ui.next.hook.save"), "/api/help-webhook", function () { return { url: url.value.trim() }; }, function (got) { toast(t("ui.next.settings.saved2")); shown(got); });
  if (org) {
    act(t("ui.next.hook.test"), "/api/help-webhook/test", function () { return {}; }, function (got) { toast(t(got && got.delivered ? "ui.next.hook.tested" : "ui.next.hook.untested")); });
    act(t("ui.next.hook.rotate"), "/api/help-webhook/rotate", function () { return {}; }, shown);
    act(t("ui.next.hook.remove"), "/api/help-webhook/remove", function () { return {}; }, function () { limits.hookSecret = ""; toast(t("ui.next.settings.saved2")); });
  }
  box.appendChild(acts);
  if (limits.hookSecret) {
    var once = el("div", "needbox"), onceActs = el("div", "acts"), secret = limits.hookSecret;
    var copy = el("button", "act", t("ui.next.msg.copy")), done = el("button", "act", t("ui.next.apitok.copied"));
    once.setAttribute("role", "status");
    once.appendChild(el("div", "", t("ui.next.hook.secret", { secret: secret })));
    copy.addEventListener("click", function () { navigator.clipboard.writeText(secret).then(function () { toast(t("ui.next.msg.copied")); }, failed); });
    done.addEventListener("click", function () { limits.hookSecret = ""; render(); });
    onceActs.appendChild(copy); onceActs.appendChild(done); once.appendChild(onceActs); box.appendChild(once);
  }
  (hook.deliveries || []).slice(0, 10).forEach(function (row) {
    var line = el("div", "fact");
    line.appendChild(el("div", "", (row.type || "") + " · " + t(row.status === "sent" ? "ui.next.hook.sent" : row.status === "pending" ? "ui.next.hook.pending" : "ui.next.hook.dropped", { n: row.attempts })));
    line.appendChild(el("div", "why", new Date(row.at).toLocaleString() + (row.lastError ? " · " + row.lastError : "")));
    box.appendChild(line);
  });
  return box;
}
`;
