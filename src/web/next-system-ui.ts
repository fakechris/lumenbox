/**
 * Settings → System (INV-1825, docs/99 §6, docs/138): runtime & component versions, paired same-definition
 * Usage & Health report gateways, open runtime exceptions, the external event intake ledger, and global
 * execution & archive governance — rendered inside the unified two-column Settings workspace shell.
 */
export const NEXT_SYSTEM_JS = `
var system = { state: null, exceptions: null, history: null, archive: null, archived: null, usageToday: null, usageWeek: null, healthWeek: null, wrongLimit: 30, failed: false, loading: false, tab: "overview" };

function systemWindowQuery(daysBack) {
  var tz = "UTC";
  try { tz = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC"; } catch (error) {}
  var from = new Date();
  from.setHours(0, 0, 0, 0);
  from.setDate(from.getDate() - daysBack);
  return "tz=" + encodeURIComponent(tz) + "&from=" + from.getTime();
}

/** A draw or an event asks once; after an exception was answered or the archive changed ("afterWrite") it is asked anew, and the read from before is dropped. */
function loadSystem(afterWrite) {
  if (system.loading && afterWrite !== true) return;
  system.loading = true;
  var none = function () { return null; }, todayQ = systemWindowQuery(0), weekQ = systemWindowQuery(6);
  askLatest(slotIn(system, "slot"), "system", Promise.all([
    getJson("/api/state").catch(none),
    getJson("/api/exceptions").catch(none),
    getJson("/api/tasks/list?records=internal&limit=1").catch(none),
    getJson("/api/tasks/archive").catch(none),
    getJson("/api/v1/meta").catch(none),
    getJson("/api/usage-report?" + todayQ + "&by=when&group=origin").catch(none),
    getJson("/api/usage-report?" + weekQ + "&by=when&group=origin").catch(none),
    getJson("/api/health-report?" + weekQ).catch(none),
  ]), function (got) {
    system.loading = false;
    // A read that failed is kept as "not known", never shown as an empty, healthy answer.
    system.failed = got[0] === null;
    if (got[0] !== null) system.state = got[0];
    system.exceptions = got[1]; system.history = got[2]; system.archive = got[3]; system.meta = got[4];
    system.usageToday = got[5]; system.usageWeek = got[6]; system.healthWeek = got[7];
    eventsUi.list = null; eventsUi.more = false; eventsUi.failed = false;
    if (next.view === "system") render();
  }, function () { system.loading = false; });
}

function fact(label, value) {
  var row = el("div", "fact");
  row.appendChild(el("span", "why", label)); row.appendChild(el("span", "", value));
  return row;
}

/**
 * A failure's reason in the page's words (INV-3241). A run that reported nothing says so, not which host call was missing; a
 * service's error body is kept for the row's detail and its first words stand for it.
 */
function exceptionWhy(entry) {
  if (entry.subject?.startsWith("Recovery interrupted · ")) return { words: t("ui.next.boxset.recovery") };
  // The names follow the last colon (skills-unread.ts).
  if (entry.subject?.startsWith("Skills not read · ")) return { words: t("ui.next.system.unreadWhy", { names: entry.reason.split(": ").pop() }) };
  if (entry.outcome === "unreported") return { words: t("ui.next.system.why.unreported") };
  // The start of a JSON body, spelled without the character so this function's own braces stay paired for whoever reads it out.
  var reason = String(entry.reason || ""), at = reason.indexOf(String.fromCharCode(123) + '"');
  if (at < 0) return { words: reason };
  var head = reason.slice(0, at).replace(/[\\s:：-]+$/, "");
  return { words: head ? t("ui.next.system.why.service", { code: head }) : t("ui.next.system.why.serviceBare"), raw: reason };
}

/** Which sandbox, when there is more than one to be. */
function unreadTitle(id) {
  var box = boxes.list.length > 1 && boxes.list.find(function (one) { return one.id === id; });
  return box ? t("ui.next.system.unreadIn", { box: box.name }) : t("ui.next.system.unread");
}

function exceptionRow(entry) {
  var row = el("div", "row exception-row"), body = el("span", "body"), acts = el("span", "acts");
  // A routine's skipped windows say how many in their own sentence (INV-2646); a failure says its reason and how many times.
  var said = entry.skip ? { words: "" } : exceptionWhy(entry);
  var why = entry.skip ? stallWay(entry.skip, agentName(entry.agent)) : said.words + (entry.attempt > 1 ? " ×" + entry.attempt : "");
  // The routine's name; which sandbox it is in is the row's hover, not slug@box in its title (INV-3241).
  var subject = String(entry.subject || ""), named = el("div", "title", entry.skip ? stallTitle(entry.skip) : subject.startsWith("Recovery interrupted · ") ? t("ui.next.boxset.interrupted")
    : subject.startsWith("Skills not read · ") ? unreadTitle(subject.split(" · ")[1]) : subject.split("@")[0]);
  if (!entry.skip && subject.indexOf("@") > 0) named.title = subject;
  body.appendChild(named);
  var handed = !entry.handedAt ? "" : entry.handedBy === "host" || !entry.handedBy ? t("ui.next.system.handedHost") : t("ui.next.system.handed", { name: entry.handedBy });
  body.appendChild(el("div", "why", why + (handed ? " · " + handed : "")));
  // A run an outside event started has no Retry (INV-2098): the host keeps no copy of the request, so its sender repeats it.
  if (entry.work && entry.work.event) body.appendChild(el("div", "why", t("ui.next.system.resend")));
  if (!entry.skip && said.raw) { // what the service answered, word for word, for whoever diagnoses it
    var more = el("details");
    more.appendChild(el("summary", "", t("ui.next.system.why.detail")));
    more.appendChild(el("pre", "said", said.raw));
    body.appendChild(more);
  }
  row.appendChild(el("span", "who", initial(agentName(entry.agent))));
  row.appendChild(body);
  // The card a routine waits behind opens from the entry that names it (INV-2676): it is stopped on its panel.
  var card = entry.skip && entry.skip.card && isTask(entry.skip.card.id) ? entry.skip.card.id : "";
  if (card) {
    var open = el("button", "act-primary", t("ui.next.inbox.go", { place: card }));
    open.addEventListener("click", function () { openPanel(card); });
    acts.appendChild(open);
  }
  var owned = entry.help && entry.help.owner && system.exceptions.shifts;
  if (owned) {
    row.appendChild(el("span", "why", t("ui.next.duty.inbox")));
  }
  // Taking it on yourself is offered once: an entry somebody already took says who.
  // A Retry the host would refuse (routine-retry-policy.ts) is not offered: the server marks it retryable: false.
  var retry = entry.retryable === false ? [] : [["retry", t("ui.next.system.retry")]];
  (owned || entry.operational ? [] : retry.concat(entry.handedAt ? [] : [["hand", t("ui.next.system.hand")]])).concat([["dismiss", t("ui.next.card.dismiss")]]).forEach(function (pair) {
    var button = el("button", "act", pair[1]);
    button.addEventListener("click", function () {
      // One press, one request: the row's buttons stay off until this one has answered.
      acts.querySelectorAll("button").forEach(function (other) { other.disabled = true; });
      postJson("/api/exceptions/" + pair[0], { id: entry.id }).then(function () { loadSystem(true); }, function (error) { failed(error); loadSystem(true); });
    });
    acts.appendChild(button);
  });
  row.appendChild(acts);
  row.appendChild(el("span", "when", agoText(entry.at)));
  return row;
}

function reportsGatewayBlock() {
  var section = el("section", "setting"), grid = el("div", "settings-grid-2");
  section.appendChild(el("h2", "group", t("ui.next.system.reportsTitle")));

  var uCard = el("div", "gateway-card"), uHead = el("div", "gateway-head");
  uHead.appendChild(el("h3", "", t("ui.next.nav.usage")));
  uHead.appendChild(el("span", "chip", t("ui.usage.range.week")));
  uCard.appendChild(uHead);
  var uWeek = system.usageWeek && system.usageWeek.totals, uToday = system.usageToday && system.usageToday.totals;
  var fmtTok = typeof usageShort === "function" ? usageShort : function (n) { return (n || 0).toLocaleString(); };
  if (uWeek) {
    var uKpi = el("div", "gateway-kpi", fmtTok(uWeek.tokens));
    uKpi.title = (uWeek.tokens || 0).toLocaleString();
    uCard.appendChild(uKpi);
    uCard.appendChild(el("div", "gateway-meta", t("ui.next.system.usageMeta", {
      input: fmtTok(uWeek.input), output: fmtTok(uWeek.output),
      hit: typeof cachePercent === "function" ? cachePercent(uWeek.hit) : "–", calls: (uWeek.calls || 0).toLocaleString(),
    })));
    if (uToday) {
      uCard.appendChild(el("div", "gateway-meta", t("ui.next.system.usageTodaySame", {
        tokens: fmtTok(uToday.tokens), input: fmtTok(uToday.input), output: fmtTok(uToday.output),
      })));
    }
  } else if (system.usageWeek === null) {
    uCard.appendChild(el("div", "gateway-meta", t("ui.next.system.unreadable")));
  }
  uCard.appendChild(el("p", "gateway-scope", t("ui.next.system.usageScope")));
  var uFoot = el("div", "gateway-foot"), uOpen = el("button", "act", t("ui.usage.open"));
  uOpen.addEventListener("click", function () { spend.top = 0; loadUsage(); navigateView("usage"); });
  uFoot.appendChild(uOpen);
  uCard.appendChild(uFoot);

  var hCard = el("div", "gateway-card"), hHead = el("div", "gateway-head");
  hHead.appendChild(el("h3", "", t("ui.next.nav.health")));
  hHead.appendChild(el("span", "chip", t("ui.usage.range.week")));
  hCard.appendChild(hHead);
  var hData = system.healthWeek;
  if (hData && hData.turns && typeof usageShare === "function") {
    var turns = hData.turns, ended = turns.finished + turns.stopped + turns.failed;
    hCard.appendChild(el("div", "gateway-kpi", ended ? usageShare(turns.finished, ended) : "–"));
    hCard.appendChild(el("div", "gateway-meta", ended ? t("ui.next.system.healthMeta", {
      ended: ended.toLocaleString(), failed: turns.failed, stopped: turns.stopped,
      time: typeof healthTime === "function" ? healthTime(turns.time && turns.time.typical) : "–",
    }) : t("ui.health.nothing")));
    var toolsAll = (hData.tools && hData.tools.all) || {}, runsAll = (hData.routines && hData.routines.all) || {};
    hCard.appendChild(el("div", "gateway-meta", t("ui.next.system.healthToolsRoutines", {
      toolRate: typeof healthRate === "function" ? healthRate(toolsAll.rate) : "–",
      routineDone: runsAll.done || 0, routineRuns: runsAll.runs || 0,
    })));
  } else if (system.healthWeek === null) {
    hCard.appendChild(el("div", "gateway-meta", t("ui.next.system.unreadable")));
  }
  hCard.appendChild(el("p", "gateway-scope", t("ui.next.system.healthScope")));
  var hFoot = el("div", "gateway-foot"), hOpen = el("button", "act", t("ui.health.open"));
  hOpen.addEventListener("click", function () { healthState().top = 0; loadHealth(); navigateView("health"); });
  hFoot.appendChild(hOpen);
  hCard.appendChild(hFoot);

  grid.appendChild(uCard);
  grid.appendChild(hCard);
  section.appendChild(grid);
  return section;
}

function exceptionsBlock() {
  var open = [];
  ((system.exceptions && system.exceptions.groups) || []).forEach(function (group) {
    group.entries.forEach(function (entry) { if (!entry.resolvedAt) open.push(entry); });
  });
  var wrong = el("section", "setting"), head = el("div", "setting-head"), left = el("div", "setting-head-left");
  left.appendChild(el("h2", "group", t("ui.next.system.wrongTitle")));
  if (system.exceptions !== null) {
    var countChip = el("span", "chip", String(open.length));
    countChip.classList.add(open.length ? "stuck" : "done");
    left.appendChild(countChip);
  }
  head.appendChild(left);
  wrong.appendChild(head);
  wrong.appendChild(el("p", "guidance", t("ui.next.system.wrongAbout")));
  if (system.exceptions === null) {
    wrong.appendChild(el("p", "why", t("ui.next.system.unreadable")));
    return wrong;
  }
  if (open.length === 0) {
    wrong.appendChild(el("p", "why", t("ui.next.system.nothingWrong")));
    return wrong;
  }
  var limit = system.wrongLimit || 30, shown = open.slice(0, limit), holder = el("div", "setting-list");
  shown.forEach(function (entry) { holder.appendChild(exceptionRow(entry)); });
  wrong.appendChild(holder);
  if (open.length > shown.length) {
    wrong.appendChild(el("p", "why", t("ui.next.system.wrongShown", { shown: shown.length, total: open.length })));
    var acts = el("div", "acts"), more = el("button", "act", t("ui.next.system.showMore", { n: Math.min(30, open.length - shown.length) }));
    more.addEventListener("click", function () { system.wrongLimit = limit + 30; render(); });
    acts.appendChild(more);
    wrong.appendChild(acts);
  }
  return wrong;
}

function drawSystemStage(stage) {
  if (!system.state) {
    if (!system.failed) { loadSystem(); return; }
    var again = el("button", "act", t("ui.next.system.retry"));
    again.addEventListener("click", function () { system.failed = false; loadSystem(); });
    stage.appendChild(el("p", "empty", t("ui.next.system.unreadable"))); stage.appendChild(again);
    return;
  }
  var openCount = 0;
  ((system.exceptions && system.exceptions.groups) || []).forEach(function (group) {
    group.entries.forEach(function (entry) { if (!entry.resolvedAt) openCount++; });
  });
  var active = system.tab || "overview";
  var tabs = el("div", "settings-subtabs");
  [
    ["overview", t("ui.next.system.tab.overview"), openCount],
    ["events", t("ui.next.system.tab.events"), 0],
    ["governance", t("ui.next.system.tab.governance"), 0],
  ].forEach(function (entry) {
    var btn = el("button", "seg", entry[1]);
    btn.dataset.systemTab = entry[0];
    btn.setAttribute("aria-pressed", String(active === entry[0]));
    if (entry[2] > 0) btn.appendChild(el("span", "subtab-badge", String(entry[2])));
    btn.addEventListener("click", function () { system.tab = entry[0]; render(); });
    tabs.appendChild(btn);
  });
  stage.appendChild(tabs);

  if (active === "events") {
    stage.appendChild(eventsBlock());
    return;
  }
  if (active === "governance") {
    stage.appendChild(systemGovernanceBlock());
    var diag = typeof diagnosticsBlock === "function" ? diagnosticsBlock() : null;
    if (diag) stage.appendChild(diag);
    return;
  }
  stage.appendChild(componentVersions(system.state, boxes.list, system.meta));
  stage.appendChild(reportsGatewayBlock());
  stage.appendChild(exceptionsBlock());
}

function renderSystem(view) {
  if (typeof renderSettings === "function") {
    renderSettings(view, drawSystemStage);
    return;
  }
  drawSystemStage(view);
}

function systemArchivePanel() {
  var panel = el("div", "gov-subcard"), total = (system.history && system.history.total) || 0;
  var ended = (system.archive && system.archive.ended) || 0, live = (system.archive && system.archive.live) || 0;
  panel.appendChild(el("b", "", t("ui.next.system.archiveTitle")));
  if (system.history === null || system.archive === null) {
    panel.appendChild(el("p", "why", t("ui.next.system.unreadable")));
  } else {
    panel.appendChild(el("div", "gateway-meta", t("ui.next.system.archiveCounts", { total: total, live: live, ended: ended })));
  }
  panel.appendChild(el("p", "why", t("ui.next.system.archiveExplain")));
  var acts = archiveActs(ended);
  var unfinished = el("button", "act", t("ui.next.system.openSystemWork"));
  unfinished.addEventListener("click", function () { showSystemWork(true); });
  acts.insertBefore(unfinished, acts.firstChild);
  panel.appendChild(acts);
  return panel;
}

/** Ended internal records go to an archive file, not away: asked twice, and undone with one press. */
function archiveActs(ended) {
  var acts = el("div", "acts"), move = function (action, done) {
    acts.querySelectorAll("button").forEach(function (other) { other.disabled = true; });
    postJson("/api/tasks/archive", { action: action }).then(function (got) { system.archived = action === "archive" ? got : null; toast(done(got)); loadSystem(true); }, function (error) { failed(error); loadSystem(); });
  };
  if (ended > 0) {
    var ask = el("button", "act", t("ui.next.system.archive", { n: ended }));
    ask.addEventListener("click", function () {
      var sure = el("button", "act-danger", t("ui.next.system.archiveSure", { n: ended }));
      sure.addEventListener("click", function () { move("archive", function (got) { return t("ui.next.system.archived", { n: got.archived, file: got.file || "" }); }); });
      ask.replaceWith(sure);
    });
    acts.appendChild(ask);
  }
  if (system.archived) {
    var undo = el("button", "act", t("ui.next.system.restore", { n: system.archived.archived }));
    undo.addEventListener("click", function () { move("restore", function (got) { return t("ui.next.system.restored", { n: got.restored }); }); });
    acts.appendChild(undo);
  }
  return acts;
}
`;
