/**
 * Calibration on Settings → Supervision (INV-1773): how far each of the product's judges agrees
 * with a person, and the sheet a person gives that agreement with.
 *
 * Two parts. First, per judge and question, what a person's labels say of it — labels, kappa, how
 * much of what the person called a failure it caught, how much of what they called fine it would
 * have stopped — and what that lets it decide: nothing changes until it is measured; measured under
 * 0.6 its verdict is a hint and a person decides; under 0.8 it may not let anything through on its
 * own where nobody watches. Second, the latest verdicts nobody has labelled, each as the judge's own
 * question about what it read, with yes and no — and without the judge's answer, which a person
 * shown it would agree with. What the sheet may show is judge-sheet.ts's to say.
 *
 * Drawn under the supervision settings by wrapping `renderSupervisionPane`
 * (next-set-supervision-ui.ts), as reminders are drawn under the routines, so that page's script
 * stays its own. Reading and labelling are an admin's; the routes are calibration-routes.ts.
 */
export const NEXT_CALIBRATION_JS = `
var calib = { data: null, reading: false, error: "" };

/** A draw asks once; after a label is saved ("afterWrite") it is asked anew, and the read from before it is dropped. */
function loadCalibration(afterWrite) {
  if (calib.reading && afterWrite !== true) return;
  calib.reading = true;
  readLatest(slotIn(calib, "slot"), "/api/calibration", function (got) { calib.data = got; calib.error = ""; }, function (error) { calib.data = null; calib.error = error.message; })
    .then(function (outcome) { if (outcome === "old") return; calib.reading = false; if (next.view === "settings" && settings.pane === "supervision") render(); });
}

function calibNumber(value) { return value === undefined || value === null ? "—" : (Math.abs(value) < 0.005 ? 0 : value).toFixed(2); }
function calibShare(value) { return value === undefined || value === null ? "—" : Math.round(value * 100) + "%"; }

/** What a judge's question may decide, in words, and whether that is a warning. */
function calibStanding(one) {
  if (!one.measured) return { text: t("ui.next.cal.notCalibrated"), cls: "note" };
  if (!one.mayGate) return { text: t("ui.next.cal.hint"), cls: "bad" };
  if (!one.mayReleaseUnattended) return { text: t("ui.next.cal.gateAttended"), cls: "warn" };
  return { text: t("ui.next.cal.gate"), cls: "" };
}

function calibStandings() {
  var box = el("section", "setting"), head = el("div", "setting-head"), data = calib.data;
  head.appendChild(el("h2", "group", t("ui.next.cal.title"))); box.appendChild(head);
  box.appendChild(el("p", "guidance", t("ui.next.cal.about")));
  if (data.problem) box.appendChild(el("p", "setting-error", t("ui.next.cal.problem", { problem: data.problem })));
  (data.judges || []).forEach(function (judge) {
    box.appendChild(el("h3", "group", t("ui.next.cal.judge." + judge.judge)));
    var model = (judge.versions || [])[0];
    box.appendChild(el("p", "why", (model ? t("ui.next.cal.model", { model: model.judgeModel, version: model.judgeVersion }) + " · " : "") +
      t("ui.next.cal.counts", { verdicts: judge.verdicts, matched: judge.matched })));
    var list = el("div", "setting-list");
    judge.questions.forEach(function (one) {
      var row = el("div", "calib-row"), top = el("div", "calib-row-head"), standing = calibStanding(one);
      row.dataset.question = one.question;
      var title = el("div", "");
      title.appendChild(el("b", "", t("ui.next.cal.q." + one.question)));
      if (one.dimension === "satisfaction") title.appendChild(el("span", "warn", " · " + t("ui.next.cal.satisfaction")));
      var chip = el("span", "chip", standing.text);
      if (standing.cls === "bad") chip.classList.add("stuck");
      else if (standing.cls === "warn") chip.classList.add("need");
      else if (standing.cls === "") chip.classList.add("done");
      top.appendChild(title); top.appendChild(chip); row.appendChild(top);
      row.appendChild(el("div", "why", t("ui.next.cal.numbers", { labels: one.labels, kappa: calibNumber(one.kappa), caught: calibShare(one.catchRate), killed: calibShare(one.falseKillRate) })));
      list.appendChild(row);
    });
    box.appendChild(list);
  });
  return box;
}

function calibSheet() {
  var box = el("section", "setting"), head = el("div", "setting-head"), left = el("div", "setting-head-left");
  var sheet = (calib.data && calib.data.sheet) || { items: [], unshown: 0 };
  left.appendChild(el("h2", "group", t("ui.next.cal.sheet")));
  if (sheet.items.length) {
    var badge = el("span", "chip", t("ui.next.cal.badge", { n: sheet.items.length }));
    badge.classList.add("need"); left.appendChild(badge);
  }
  head.appendChild(left); box.appendChild(head);
  box.appendChild(el("p", "guidance", t("ui.next.cal.sheetAbout", { n: calib.data.labels || 0 })));
  if (sheet.items.length === 0) box.appendChild(el("p", "empty", t("ui.next.cal.nothing")));
  var list = el("div", "setting-list");
  sheet.items.forEach(function (item) {
    var one = el("div", "calib-item");
    one.appendChild(el("b", "", t("ui.next.cal.q." + item.question)));
    one.appendChild(el("p", "why", item.agent + " · " + new Date(item.at).toLocaleString()));
    item.parts.forEach(function (part) {
      one.appendChild(el("div", "why", t("ui.next.cal.part." + part.key)));
      one.appendChild(el("pre", "raw", part.text));
    });
    var acts = el("div", "acts"), yes = el("button", "act", t("ui.next.cal.yes")), no = el("button", "act", t("ui.next.cal.no"));
    var send = function (label) {
      yes.disabled = true; no.disabled = true;
      postJson("/api/calibration/label", { question: item.question, digest: item.digest, label: label }).then(function () {
        toast(t("ui.next.cal.saved")); calib.data = null; loadCalibration(true);
      }, function (error) { yes.disabled = false; no.disabled = false; failed(error); });
    };
    yes.addEventListener("click", function () { send("present"); });
    no.addEventListener("click", function () { send("absent"); });
    acts.appendChild(yes); acts.appendChild(no); one.appendChild(acts);
    list.appendChild(one);
  });
  if (sheet.items.length) box.appendChild(list);
  if (sheet.unshown > 0) box.appendChild(el("p", "why", t("ui.next.cal.unshown", { n: sheet.unshown })));
  box.appendChild(el("p", "why", t("ui.next.cal.shows")));
  return box;
}

function renderCalibration(view) {
  if (!(settings.me && settings.me.role === "admin")) return;
  if (typeof supervision !== "undefined" && supervision.tab !== "calibration") return;
  if (calib.data === null) {
    if (calib.error) view.appendChild(el("p", "setting-error", calib.error));
    else { view.appendChild(el("p", "empty", t("ui.next.auto.reading"))); loadCalibration(); }
    return;
  }
  view.appendChild(calibStandings()); view.appendChild(calibSheet());
}

var renderSupervisionSettings = renderSupervisionPane;
renderSupervisionPane = function (view) {
  renderSupervisionSettings(view);
  renderCalibration(view);
};
// The settings table took the function itself when it was built: it is pointed at the wrapped one too.
NATIVE_PANES.supervision = renderSupervisionPane;
`;
