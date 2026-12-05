/**
 * The System page's Events view (INV-2695): the event ledger (`GET /api/event-ledger`, host/event-ledger.ts), beside what went
 * wrong — where each event came from, the words it arrived with, how urgent it was, where an answer goes and every step of
 * how it was handled. An event still owed whose work went to the background opens that work. The words are drawn as text:
 * they came from outside and are never read as anything else. It asks nothing of anybody, so it is here and not in the
 * sidebar or under "Needs you".
 */
export const NEXT_EVENTS_JS = `
var eventsUi = { list: null, openOnly: false, loading: false, failed: false };

/** Asked once at a time; a failed read leaves the list unknown, never shown as empty. */
function loadEvents() {
  if (eventsUi.loading || eventsUi.failed) return;
  eventsUi.loading = true;
  getJson("/api/event-ledger?limit=30" + (eventsUi.openOnly ? "&open=true" : "")).then(function (got) {
    eventsUi.loading = false;
    eventsUi.list = (got && got.events) || [];
    if (next.view === "system") render();
  }, function () { eventsUi.loading = false; eventsUi.failed = true; if (next.view === "system") render(); });
}

/** The background run an event is waiting on, in the conversation that took it, as a run opened from its work is (openTaskFork). */
function openEventWork(event, forkId) {
  if (event.agentId !== chat.agentId || event.conversation !== chat.conversation) chat.forks = [];
  forkUi.selectedId = forkId; forkUi.wanted = forkId; forkUi.entries = []; forkUi.live = null;
  screen2.open = true; screen2.tab = "worker";
  showConversation(event.agentId, event.conversation);
}

function eventRow(event) {
  var row = el("div", "row event-row"), body = el("span", "body"), acts = el("span", "acts");
  row.setAttribute("data-event", event.id);
  row.setAttribute("data-disposition", event.disposition);
  var source = t("ui.next.events.source." + event.source.kind) + " · " + event.source.name;
  body.appendChild(el("div", "title", (event.urgency === "urgent" ? t("ui.next.events.urgent") + " · " : "") + source));
  var words = el("div", "why");
  words.appendChild(el("span", "", t("ui.next.events.words")));
  words.appendChild(el("span", "", event.words));
  body.appendChild(words);
  var where = event.replyTo.kind === "chat" ? t("ui.next.events.toChat", { chat: event.replyTo.chat }) : t("ui.next.events.toPeople");
  var state = t("ui.next.events.how." + event.disposition) + (event.open ? " · " + t("ui.next.events.owed") : "");
  body.appendChild(el("div", "why", state + " · " + where));
  var steps = el("div", "why");
  event.steps.forEach(function (step) {
    steps.appendChild(el("div", "", agoText(step.at) + " · " + t("ui.next.events.how." + step.how) + (step.detail ? ": " + step.detail : "")));
  });
  body.appendChild(steps);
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
  if (eventsUi.list === null) loadEvents();
  var list = eventsUi.list || [], block = el("div", "list");
  block.id = "events";
  block.appendChild(el("h2", "group", t("ui.next.events.title", { n: list.length })));
  block.appendChild(el("p", "why", t("ui.next.events.hint")));
  var only = el("button", "act", t(eventsUi.openOnly ? "ui.next.events.all" : "ui.next.events.openOnly"));
  only.addEventListener("click", function () { eventsUi.openOnly = !eventsUi.openOnly; eventsUi.list = null; eventsUi.failed = false; loadEvents(); });
  block.appendChild(only);
  if (eventsUi.failed) block.appendChild(el("p", "why", t("ui.next.system.unreadable")));
  else if (eventsUi.list !== null && list.length === 0) block.appendChild(el("p", "why", t("ui.next.events.none")));
  list.forEach(function (event) { block.appendChild(eventRow(event)); });
  return block;
}
`;
