/**
 * Admin console → Supervision → Everyone's approvals: what people let their agents do without asking, and the website
 * logins in their sandboxes, by whose they are, with taking them away (everyones-approvals.ts). Settings → Supervision
 * acts on one's own; this acts on other people, so every press names who it reaches before it does anything.
 */
export const NEXT_SET_EVERYONE_JS = `
var everyone = { holders: null, error: "", loading: false, confirming: "", busy: false };

function loadEveryone() {
  everyone.loading = true;
  readLatest(slotIn(everyone, "read"), "/api/permissions/everyone", function (got) { everyone.holders = got.holders || []; everyone.error = ""; },
    function (error) { everyone.holders = null; everyone.error = (error && error.message) || String(error); })
    .then(function (outcome) { if (outcome === "old") return; everyone.loading = false; if (next.view === "settings") render(); });
}

/** Who a holder is: a person, a Team sandbox, or nobody written down. */
function everyoneName(holder) {
  if (holder.key === "nobody") return t("ui.next.everyone.nobody");
  return holder.key.indexOf("box:") !== 0 ? holder.name : t(holder.team ? "ui.next.everyone.team" : "ui.next.everyone.kept", { name: holder.name });
}

/** The first names, and how many more there are. */
function everyoneNames(holders) {
  var names = holders.slice(0, 5).map(everyoneName).join("{{@locale}}" === "zh" ? "、" : ", ");
  return holders.length > 5 ? t("ui.next.everyone.more", { names: names, n: holders.length - 5 }) : names;
}

/** A button that asks first, in words that say who it reaches; pressed again it is done to those, and to nobody who came since. */
function everyoneAct(what, holders, label) {
  var held = holders.filter(function (holder) { return holder[what] > 0; }), key = what + ":" + (holders.length === 1 ? holders[0].key : "all");
  var n = held.reduce(function (sum, holder) { return sum + holder[what]; }, 0), wrap = el("div", "acts");
  if (everyone.confirming !== key) {
    var ask = el("button", "act", label);
    ask.disabled = !n || everyone.busy;
    ask.dataset.everyone = key;
    ask.addEventListener("click", function () { everyone.confirming = key; render(); });
    wrap.appendChild(ask);
    return wrap;
  }
  var box = el("div", "needbox"), acts = el("div", "acts"), sure = el("button", "act-danger", label), keep = el("button", "act", t("ui.next.auto.cancel"));
  box.setAttribute("role", "group");
  box.appendChild(el("p", "", t("ui.next.everyone.sure." + what, { n: n, who: everyoneNames(held) })));
  sure.disabled = everyone.busy;
  sure.dataset.everyoneSure = key;
  sure.addEventListener("click", function () {
    everyone.busy = true; render();
    writeLatest(slotIn(everyone, "read"), postJson("/api/permissions/everyone/" + (what === "approvals" ? "reset" : "clear-browser"), { holders: held.map(function (holder) { return holder.key; }) }), {
      whole: function (got) {
        everyone.holders = got.holders || []; everyone.confirming = "";
        toast(got.offline && got.offline.length ? t("ui.next.everyone.offline", { n: got.count, names: got.offline.join(", ") }) : t("ui.next.everyone.done." + what, { n: got.count }));
      },
      again: loadEveryone, done: function () { everyone.busy = false; render(); }, failed: function (error) { everyone.busy = false; failed(error); loadEveryone(); },
    });
  });
  keep.addEventListener("click", function () { everyone.confirming = ""; render(); });
  acts.appendChild(sure); acts.appendChild(keep); box.appendChild(acts); wrap.appendChild(box);
  return wrap;
}

function renderEveryonesApprovals(view) {
  if (everyone.error) {
    var retry = el("button", "act", t("ui.next.system.retry"));
    retry.addEventListener("click", function () { everyone.error = ""; loadEveryone(); render(); });
    view.appendChild(el("p", "setting-error", everyone.error)); view.appendChild(retry);
    return;
  }
  if (everyone.holders === null) { view.appendChild(el("p", "empty", t("ui.next.auto.reading"))); if (!everyone.loading) loadEveryone(); return; }
  var all = el("section", "setting"), head = el("div", "setting-head");
  all.setAttribute("data-everyones-approvals", "");
  head.appendChild(el("h2", "group", t("ui.next.everyone.title")));
  all.appendChild(head);
  all.appendChild(el("p", "why", t("ui.next.everyone.about")));
  if (!everyone.holders.length) { all.appendChild(el("p", "empty", t("ui.next.everyone.none"))); view.appendChild(all); return; }
  all.appendChild(everyoneAct("approvals", everyone.holders, t("ui.next.everyone.all.approvals")));
  all.appendChild(everyoneAct("logins", everyone.holders, t("ui.next.everyone.all.logins")));
  var list = el("div", "setting-list");
  everyone.holders.forEach(function (holder) {
    var row = el("div", "person-row"), line = el("div", "fact");
    row.dataset.holder = holder.key;
    line.appendChild(el("strong", "", everyoneName(holder)));
    row.appendChild(line);
    row.appendChild(el("div", "why", t("ui.next.everyone.counts", { approvals: holder.approvals, logins: holder.logins })));
    if (holder.approvals) row.appendChild(everyoneAct("approvals", [holder], t("ui.next.everyone.one.approvals")));
    if (holder.logins) row.appendChild(everyoneAct("logins", [holder], t("ui.next.everyone.one.logins")));
    list.appendChild(row);
  });
  all.appendChild(list);
  view.appendChild(all);
}
`;
