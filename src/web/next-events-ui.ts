/**
 * The System page's Events view (INV-2695, docs/138): the event ledger (`GET /api/event-ledger`, host/event-ledger.ts),
 * wrapped in a standard Settings section card with honest count/more pagination and structured multi-line `.event-row` layout.
 */
export const NEXT_EVENTS_JS = `
var eventsUi = { list: null, more: false, openOnly: false, loading: false, failed: false, feedOpen: false };

/** Asked once at a time, except when the filter changed ("anew"): that read is asked at once and the one before it is dropped. A failed read leaves the list unknown, never shown as empty. */
function loadEvents(more, anew) {
  if ((eventsUi.loading && anew !== true) || (eventsUi.failed && !more)) return;
  eventsUi.loading = true;
  var current = more && eventsUi.list ? eventsUi.list : [];
  var last = current.length ? current[current.length - 1].id : "";
  var query = "/api/event-ledger?limit=30" + (eventsUi.openOnly ? "&open=true" : "") + (last ? "&after=" + encodeURIComponent(last) : "");
  readLatest(slotIn(eventsUi, "slot"), query, function (got) {
    eventsUi.loading = false;
    eventsUi.list = current.concat((got && got.events) || []);
    eventsUi.more = !!(got && got.more);
    if (next.view === "system") render();
  }, function () { eventsUi.loading = false; eventsUi.failed = true; if (next.view === "system") render(); });
}

/** The background run an event is waiting on: its agent's conversation is opened, and the run's own page once the page knows the run (forkOpenWanted). */
function openEventWork(event, forkId) {
  if (typeof orgEditor !== "undefined" && orgEditor) { leaveForApp(Object.assign({ agent: event.agentId, fork: forkId }, event.conversation ? { conversation: event.conversation } : {})); return; } // from the console the address carries it
  forkUi.wanted = forkId; forkUi.wantedAt = "";
  showConversation(event.agentId, event.conversation);
  forkUi.wantedAt = sideSpot();
}

function eventRow(event) {
  var row = el("div", "row event-row"), body = el("span", "body"), acts = el("span", "acts");
  row.setAttribute("data-event", event.id);
  row.setAttribute("data-disposition", event.disposition);
  var source = t("ui.next.events.source." + event.source.kind) + " · " + event.source.name;
  body.appendChild(el("div", "title", (event.urgency === "urgent" ? t("ui.next.events.urgent") + " · " : "") + source));
  var where = event.replyTo.kind === "chat" ? t("ui.next.events.toChat", { chat: event.replyTo.chat }) : t("ui.next.events.toPeople");
  var state = t("ui.next.events.how." + event.disposition) + (event.open ? " · " + t("ui.next.events.owed") : "");
  body.appendChild(el("div", "why", state + " · " + where));
  var words = el("div", "event-words");
  words.appendChild(el("span", "why", t("ui.next.events.words")));
  words.appendChild(el("span", "", event.words));
  body.appendChild(words);
  if (event.steps && event.steps.length) {
    var steps = el("div", "event-steps");
    event.steps.forEach(function (step) {
      steps.appendChild(el("div", "", agoText(step.at) + " · " + t("ui.next.events.how." + step.how) + (step.detail ? ": " + step.detail : "")));
    });
    body.appendChild(steps);
  }
  row.appendChild(el("span", "who", initial(agentName(event.agentId))));
  row.appendChild(body);
  (event.background || []).filter(function (work) { return work.state === "pending"; }).slice(0, 1).forEach(function (work) {
    var open = el("button", "act", t("ui.next.events.openWork"));
    open.setAttribute("data-fork", work.fork);
    open.addEventListener("click", function () { openEventWork(event, work.fork); });
    acts.appendChild(open);
  });
  row.appendChild(acts);
  row.appendChild(el("span", "when", agoText(event.at)));
  return row;
}

function eventsBlock() {
  if (eventsUi.list === null) loadEvents(false);
  var list = eventsUi.list || [], block = el("section", "setting"), head = el("div", "setting-head"), left = el("div", "setting-head-left");
  block.id = "events";
  left.appendChild(el("h2", "group", t("ui.next.events.cardTitle")));
  if (eventsUi.list !== null && !eventsUi.failed) {
    var badge = eventsUi.openOnly ? t("ui.next.events.countOwed", { n: list.length })
      : t(eventsUi.more ? "ui.next.events.countLatest" : "ui.next.events.countAll", { n: list.length });
    var badgeChip = el("span", "chip", badge);
    if (eventsUi.openOnly && list.length) badgeChip.classList.add("need");
    left.appendChild(badgeChip);
  }
  head.appendChild(left);
  var only = el("button", "act", t(eventsUi.openOnly ? "ui.next.events.all" : "ui.next.events.openOnly"));
  only.addEventListener("click", function () { eventsUi.openOnly = !eventsUi.openOnly; eventsUi.list = null; eventsUi.more = false; eventsUi.failed = false; loadEvents(false, true); });
  head.appendChild(only);
  block.appendChild(head);
  block.appendChild(el("p", "guidance", t("ui.next.events.hint")));
  if (eventsUi.failed) block.appendChild(el("p", "why", t("ui.next.system.unreadable")));
  else if (eventsUi.list !== null && list.length === 0) block.appendChild(el("p", "why", t("ui.next.events.none")));
  if (list.length) {
    var holder = el("div", "setting-list");
    list.forEach(function (event) { holder.appendChild(eventRow(event)); });
    block.appendChild(holder);
  }
  if (eventsUi.more) {
    var moreActs = el("div", "acts"), moreBtn = el("button", "act", t("ui.next.events.loadMore"));
    moreBtn.disabled = eventsUi.loading;
    moreBtn.addEventListener("click", function () { loadEvents(true); });
    moreActs.appendChild(moreBtn);
    block.appendChild(moreActs);
  }
  if (typeof renderLiveActivityFold === "function") block.appendChild(renderLiveActivityFold());
  return block;
}
`;
