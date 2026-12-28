/**
 * Recent UI activity feed and sandbox command/window audit stream (`GET /api/xwatchdog/events`, docs/138).
 *
 * The sandbox command/window audit lives under Settings → Audit ("Sandbox commands & windows" sub-tab) beside the
 * administration ledger; the rolling 80-event live UI feed is a quiet collapsible disclosure under Events.
 */
import { PANE_POLL_JS } from "./pane-poll-ui.ts";
import { AUDIT_CURSOR_JS } from "./audit-cursor-ui.ts";

export const NEXT_ACTIVITY_JS = `${AUDIT_CURSOR_JS}
var activity = { open: "", events: null, error: "", audit: [], auditError: "", next: 0, epoch: "", risk: false, box: "", poll: ${PANE_POLL_JS}, probes: false };

/** One activity event as a line: who, what, and whether it went wrong. Null for what the feed does not show. */
function activityLine(event, locale, nameOf, words) {
  var who = event.agentName || nameOf(event.agentId) || "";
  if (event.type === "prompt") return { who: words.you, text: "→ " + nameOf(event.agentId), tone: "" };
  if (event.type === "turn_started") return { who: who, text: words.started, tone: "" };
  if (event.type === "tool_start") return { who: who, text: (event.phrase && (event.phrase[locale] || event.phrase.en)) || "→ " + event.tool, tone: "" };
  if (event.type === "turn_failed") return { who: who, text: words.failed + " " + (event.error || ""), tone: "bad" };
  if (event.type === "turn_interrupted") return { who: who, text: words.interrupted + (event.reason ? " (" + event.reason + ")" : ""), tone: "warn" };
  if (event.type === "error") return { who: "", text: String(event.message || ""), tone: "bad" };
  if (event.type === "question") return { who: who, text: words.asked + " " + String(event.question || "").slice(0, 90), tone: "warn" };
  if (event.type === "told") return { who: who, text: words.told + " " + String(event.text || "").slice(0, 90), tone: "" };
  if (event.type === "surface") return { who: who, text: words.card + " " + String(event.title || event.surfaceId || "").slice(0, 90), tone: "" };
  if (event.type === "template_import") return { who: who, text: "← " + String(event.summary || ""), tone: "" };
  return null;
}

/** One audit event as what ran or what was looked at. */
function auditLine(event) {
  var detail = event.detail || {};
  if (event.type === "exec") return (detail.user ? detail.user + " " : "") + (detail.pwd ? detail.pwd + " $ " : "$ ") + (detail.cmd || "");
  if (event.type === "window_focus") return String(event.window || detail.title || detail.window || "");
  return String(detail.action || detail.message || event.type);
}

function systemFold(title, key, draw) {
  var fold = el("details", "fold"), body = el("div", "fold-body");
  fold.appendChild(el("summary", "", title)); fold.appendChild(body);
  fold.open = activity.open === key;
  fold.addEventListener("toggle", function () {
    if (fold.open === (activity.open === key)) return;
    activity.open = fold.open ? key : "";
    render();
  });
  if (fold.open) draw(body);
  return fold;
}

function sandboxAuditActive() {
  return (next.view === "settings" && settings.pane === "audit" && typeof auditView !== "undefined" && auditView.tab === "sandbox") ||
    (activity.open === "audit" && next.view === "system");
}

function readAudit() {
  if (!sandboxAuditActive() || !activity.box) return;
  var first = activity.next === 0 && !activity.epoch, query = "boxId=" + encodeURIComponent(activity.box) + "&" + auditQuery(activity, 200);
  activity.poll.read("/api/xwatchdog/events?" + query, function (got) {
    var reset = auditAdvance(activity, got);
    if (reset) activity.audit = [];
    activity.audit = activity.audit.concat(got.events || []).slice(-400);
    activity.risk = !!got.at_risk; activity.auditError = "";
    if ((got.events || []).length || first || reset) render();
    return true;
  }, function (error) { activity.auditError = error.message; render(); }, readAudit, 4000);
}

function auditEventVisible(event) {
  return activity.probes || !(event.probe || (event.type === "system" && event.detail?.action === "heartbeat"));
}

function selectAuditBox(id) {
  activity.poll.close();
  activity.box = id; activity.audit = []; activity.next = 0; activity.epoch = "";
  activity.auditError = ""; activity.risk = false;
}
function auditPlaces() {
  var places = boxes.list || [];
  if (!places.some(function (place) { return place.id === activity.box; })) {
    var selected = places.find(function (place) { return place.id === chat.box; }) || places.find(function (place) { return place.id === boxes.own; });
    selectAuditBox(selected?.id || (places.length === 1 ? places[0].id : ""));
  }
  return places;
}
function drawSandboxAuditBody(body, places) {
  var bar = el("div", "acts");
  if (places.length > 1) {
    var pick = el("select");
    pick.dataset.focusOnly = "1";
    if (!activity.box) { var empty = el("option", "", t("ui.next.files.box")); empty.disabled = empty.selected = true; pick.appendChild(empty); }
    places.forEach(function (place) { var node = el("option", "", place.name); node.value = place.id; node.selected = place.id === activity.box; pick.appendChild(node); });
    pick.addEventListener("change", function () { selectAuditBox(pick.value); render(); });
    bar.appendChild(pick);
  }
  if (bar.childNodes.length) body.appendChild(bar);
  if (!activity.poll.started()) readAudit();
  if (activity.auditError) { body.appendChild(el("p", "setting-error", activity.auditError)); return; }
  if (activity.risk) body.appendChild(el("div", "needbox", t("ui.next.audit.risk")));
  var shown = activity.audit.filter(auditEventVisible).slice(-120).reverse();
  if (!shown.length) {
    body.appendChild(el("p", "empty", t(activity.next === 0 && activity.box ? "ui.next.audit.sandboxLoading" : "ui.next.audit.none")));
    return;
  }
  var list = el("div", "setting-list");
  shown.forEach(function (event) {
    var item = el("div", "audit-cmd-row");
    item.appendChild(el("span", "why", clock(event.time) + " · " + (event.source || event.type)));
    item.appendChild(el("code", "", clip(auditLine(event), 200)));
    list.appendChild(item);
  });
  body.appendChild(list);
}

function renderSandboxAuditBlock() {
  var places = auditPlaces();
  var box = el("section", "setting"), head = el("div", "setting-head"), left = el("div", "setting-head-left");
  var shownCount = activity.audit.filter(auditEventVisible).length;
  left.appendChild(el("h2", "group", t("ui.next.audit.tab.sandbox")));
  if (!activity.auditError) left.appendChild(el("span", "chip", t("ui.next.audit.sandboxCount", { n: shownCount })));
  if (activity.risk) {
    var risk = el("span", "chip", t("ui.next.audit.risk"));
    risk.classList.add("stuck"); left.appendChild(risk);
  }
  head.appendChild(left);
  var probes = el("button", "act", t(activity.probes ? "ui.next.audit.hideProbes" : "ui.next.audit.showProbes"));
  probes.addEventListener("click", function () { activity.probes = !activity.probes; render(); });
  head.appendChild(probes);
  box.appendChild(head);
  box.appendChild(el("p", "guidance", t("ui.next.audit.sandboxAbout")));
  drawSandboxAuditBody(box, places);
  return box;
}

function renderLiveActivityFold() {
  return systemFold(t("ui.next.events.liveFeedToggle"), "activity", function (body) {
    body.appendChild(el("p", "why", t("ui.next.events.liveFeedNote")));
    if (activity.events === null && !activity.error) {
      body.appendChild(el("p", "why", t("ui.next.auto.reading")));
      getJson("/api/activity").then(function (got) { activity.events = got || []; }, function (error) { activity.error = error.message; })
        .then(function () { if (next.view === "system") render(); });
      return;
    }
    if (activity.error) { body.appendChild(el("p", "why", activity.error)); return; }
    var words = { you: t("ui.next.thread.you"), started: t("ui.next.activity.started"), failed: t("ui.next.activity.failed") };
    words.interrupted = t("ui.next.activity.interrupted"); words.asked = t("ui.next.activity.asked"); words.card = t("ui.next.activity.card"); words.told = t("ui.next.activity.told");
    var lines = activity.events.slice(-80).reverse().map(function (event) {
      return { at: event.at, line: activityLine(event, "{{@locale}}", agentName, words) };
    }).filter(function (row) { return row.line; });
    if (!lines.length) body.appendChild(el("p", "why", t("ui.next.activity.none")));
    lines.forEach(function (row) {
      var item = el("div", "fact");
      item.appendChild(el("span", "why", clock(row.at) + (row.line.who ? " · " + row.line.who : "")));
      item.appendChild(el("span", row.line.tone, row.line.text));
      body.appendChild(item);
    });
  });
}
`;
