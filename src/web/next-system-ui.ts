/**
 * The system page of the rebuilt view (INV-1825, docs/99 §6): what is running this installation and
 * what went wrong in it. Nothing here asks for attention — what needs a person is in their inbox —
 * so it is one click into Settings and never on a default surface.
 */
export const NEXT_SYSTEM_JS = `
var system = { state: null, exceptions: null, history: null, archive: null, archived: null, failed: false, loading: false };

function loadSystem() {
  if (system.loading) return;
  system.loading = true;
  var none = function () { return null; };
  Promise.all([
    getJson("/api/state").catch(none),
    getJson("/api/exceptions").catch(none),
    getJson("/api/tasks/list?records=internal&limit=1").catch(none),
    getJson("/api/tasks/archive").catch(none),
    getJson("/api/v1/meta").catch(none),
  ]).then(function (got) {
    system.loading = false;
    // A read that failed is kept as "not known", never shown as an empty, healthy answer.
    system.failed = got[0] === null;
    if (got[0] !== null) system.state = got[0];
    system.meta = got[4];
    system.exceptions = got[1]; system.history = got[2]; system.archive = got[3]; eventsUi.list = null; eventsUi.failed = false;
    if (next.view === "system") render();
  });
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
  var row = el("div", "row"), body = el("span", "body"), acts = el("span", "acts");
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
      postJson("/api/exceptions/" + pair[0], { id: entry.id }).then(loadSystem, function (error) { failed(error); loadSystem(); });
    });
    acts.appendChild(button);
  });
  row.appendChild(acts);
  row.appendChild(el("span", "when", agoText(entry.at)));
  return row;
}

function renderSystem(view) {
  if (!system.state) {
    // Asked for once; a failure is said, with the way to ask again, rather than asked for on every redraw.
    if (!system.failed) { loadSystem(); return; }
    var again = el("button", "act", t("ui.next.system.retry"));
    again.addEventListener("click", function () { system.failed = false; loadSystem(); });
    view.appendChild(el("p", "empty", t("ui.next.system.unreadable"))); view.appendChild(again);
    return;
  }
  var state = system.state, health = el("section", "setting"), usage = state.usageToday || {};
  health.appendChild(el("h2", "group", t("ui.next.system.health")));
  health.appendChild(fact(t("ui.next.system.model"), String(state.provider || "")));
  boxes.list.forEach(function (box) { health.appendChild(fact(box.name, sandboxVersion(box) + " · " + t(box.connected ? "ui.next.box.on" : "ui.next.box.off"))); });
  health.appendChild(fact(t("ui.next.system.today"), t("ui.next.diag.tokens", { input: usage.inputTokens || 0, output: usage.outputTokens || 0, cache: usage.cacheReadTokens || 0 })));
  if (state.build) health.appendChild(fact(t("ui.next.system.version"), [state.build.version, state.build.commit].filter(Boolean).join(" · ")));
  view.appendChild(health);
  view.appendChild(componentVersions(state, boxes.list, system.meta));

  view.appendChild(spendBlock());
  view.appendChild(healthBlock());

  var open = [];
  ((system.exceptions && system.exceptions.groups) || []).forEach(function (group) {
    group.entries.forEach(function (entry) { if (!entry.resolvedAt) open.push(entry); });
  });
  var wrong = el("div", "list");
  wrong.appendChild(el("h2", "group", t("ui.next.system.wrong", { n: open.length })));
  if (system.exceptions === null) wrong.appendChild(el("p", "why", t("ui.next.system.unreadable")));
  else if (open.length === 0) wrong.appendChild(el("p", "why", t("ui.next.system.nothingWrong")));
  open.slice(0, 30).forEach(function (entry) { wrong.appendChild(exceptionRow(entry)); });
  view.appendChild(wrong);
  view.appendChild(eventsBlock()); // what happened and how each was handled (INV-2695)

  view.appendChild(activityBlock());
  view.appendChild(manageBlock2());
  view.appendChild(teachBlock());

  var kept = el("section", "setting"), total = (system.history && system.history.total) || 0;
  kept.appendChild(el("h2", "group", t("ui.next.system.history")));
  kept.appendChild(el("p", "", system.history === null ? t("ui.next.system.unreadable") : t("ui.next.system.historyNote", { n: total })));
  // The ones not finished can be opened and stopped: they are a filter of "All work" (INV-2676).
  var unfinished = el("button", "act", t("ui.next.work.system"));
  unfinished.addEventListener("click", function () { showSystemWork(true); });
  kept.appendChild(unfinished);
  var ended = (system.archive && system.archive.ended) || 0;
  if (ended > 0 || system.archived) kept.appendChild(archiveActs(ended));
  view.appendChild(kept);
}

/** Ended internal records go to an archive file, not away: asked twice, and undone with one press. */
function archiveActs(ended) {
  var acts = el("div", "acts"), move = function (action, done) {
    acts.querySelectorAll("button").forEach(function (other) { other.disabled = true; });
    postJson("/api/tasks/archive", { action: action }).then(function (got) { system.archived = action === "archive" ? got : null; toast(done(got)); loadSystem(); }, function (error) { failed(error); loadSystem(); });
  };
  if (ended > 0) {
    var ask = el("button", "act", t("ui.next.system.archive", { n: ended }));
    ask.addEventListener("click", function () {
      var sure = el("button", "act-danger", t("ui.next.system.archiveSure", { n: ended }));
      sure.addEventListener("click", function () { move("archive", function (got) { return t("ui.next.system.archived", { n: got.archived, file: got.file || "" }); }); });
      acts.replaceChildren(sure);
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
