import { CREATE_WORK_JS } from "./next-create-work-ui.ts";
import { NEXT_DUTY_JS } from "./next-duty-ui.ts";
/**
 * Cross-agent inbox and work views (INV-1825). The inbox uses /api/attention, the work list /api/tasks/list?records=user.
 */
export const NEXT_VIEWS_JS = `
${NEXT_DUTY_JS}
${CREATE_WORK_JS}
var next = storeShowsLists({ view: "chat", layout: "list", loading: false, refreshAgain: false, records: "user", system: null, systemEnded: false });

function agentName(id) { return next.agents[id] ? next.agents[id].name : (id || ""); }
function initial(name) { return (name || "?").trim().slice(0, 1).toUpperCase(); }
function agoText(iso) { var ago = nextAgo(iso, Date.now()); return t("ui.next.time." + ago.key, { n: ago.n }); }
function isTask(ref) { return /^t\\d+$/.test(ref); }

/** What happens if the person does nothing (docs/121 §4), in the page's words and the person's clock. */
function ignoredLine(ignored) {
  // A deadline still ahead is said as time left ("in 59 min"), not as a clock time that reads like the past:
  // at 00:08 a card due at 23:20 looked already expired (INV-2869).
  if (ignored.code === "refused-at" && ignored.at) {
    var left = Date.parse(ignored.at) - Date.now();
    if (left > 60_000) {
      var minutes = Math.round(left / 60_000);
      var when = minutes < 60 ? t("ui.next.ignored.inMinutes", { n: minutes }) : t("ui.next.ignored.inHours", { n: Math.round(minutes / 60) });
      return minutes < 60
        ? t("ui.next.ignored.refused-near", { when: when, at: new Date(ignored.at).toLocaleString() })
        : t("ui.next.ignored.refused-in", { when: when });
    }
  }
  var at = ignored.at ? new Date(ignored.at).toLocaleString() : "";
  return t("ui.next.ignored." + ignored.code, { at: at, who: ignored.who || t("ui.next.stall.itsAgent"), value: ignored.value || "" });
}

/** What an inbox item asks, in the page's own words where the server's are bookkeeping. */
function owedText(item) {
  if (item.receiptCheck) return t(item.decision === false && !next.readOnly ? "ui.next.inbox.effectsDetail" : "ui.next.inbox.verifyDetail");
  if (item.duty) return item.duty.question || t("ui.next.duty.hint." + item.duty.kind);
  if (item.requestWait === "handoff") return t("ui.wr.blocker.handoff");
  if (item.expired) return t("ui.next.resolve.expired." + item.resolution.help, { at: new Date(item.expired.at).toLocaleString() });
  if (item.choice) return item.choice.question.split("\\n").slice(1).join("\\n").trim();
  if (item.resolution && item.resolution.kind !== "retry") return t("ui.next.resolve." + item.resolution.kind + "Detail");
  if (item.kind === "review") {
    // Why it waits for the person, in what their word changes (INV-1904); the plain phrase where the row is not loaded.
    var row = taskRows().filter(function (candidate) { return candidate.id === item.ref; })[0], because = row ? signOffLines(row) : [];
    return because.length ? because[0].textContent : t("ui.next.chat.review");
  }
  // Said plainly when silence archives it, and when (INV-2680): the chat's nudge says so, and this row is the same ask.
  if (item.requesterSignInRequired) return t("ui.next.inbox.requesterSignIn");
  if (item.kind === "nudged") return item.archiveAt ? t("ui.next.inbox.nudgedArchive", { when: new Date(item.archiveAt).toLocaleString() }) : t("ui.next.inbox.nudged");
  if (item.stall) return stallWay(item.stall, item.with);
  if (item.holds) return t("ui.next.inbox.holds", { agent: item.with || t("ui.next.stall.itsAgent") });
  // A question's choices are buttons on its row; its sentence is the question alone.
  if (item.answer && item.answer.options) return String(item.detail || "").split(" — ")[0];
  return item.kind === "reauthorize" ? reauthorizationLine(item) : item.detail || "";
}

/**
 * A routine whose windows keep being skipped, in the page's own words (INV-2646): how many and since when, then what is in
 * the way and what ends it. The server's sentence says the same in English; this is the one a person reads here.
 */
function stallTitle(stall) { return t("ui.next.stall.title", { name: stall.name, n: stall.count, since: agoText(stall.since) }); }

/**
 * An item's title in the page's own words (INV-2883). The host composes most of them (host/attention.ts, said) and cannot know
 * the language, so it gives the code and the facts (titleParts) and the words are ui.next.title.CODE, as a routine's stall
 * is above. A closed kind a blank names (a draft's, a failure's) is worded too; in Chinese a consent says what it asks in the host's
 * own phrase, as its card does. An item whose title is somebody's own words (a task, a question) has no parts and shows as it is.
 */
function titleVars(parts) {
  var vars = {}, name;
  for (name in parts) vars[name] = parts[name];
  if (parts.kind !== undefined && MSG["ui.next.title.kind." + parts.kind] !== undefined) vars.kind = t("ui.next.title.kind." + parts.kind);
  if (parts.phrase && "{{@locale}}" !== "en" && parts.phrase["{{@locale}}"]) vars.what = parts.phrase["{{@locale}}"];
  return vars;
}
function itemTitle(item) {
  if (item.kind === "exception" && item.title === "The execution record could not be verified after restart. Nothing was replayed. Check any previous results before starting a new request.") return t("ui.next.boxset.recovery");
  if (item.receiptCheck) return t("ui.next.inbox.verify", { name: item.receiptCheck.routine, n: item.receiptCheck.count });
  if (item.duty) return t("ui.next.duty." + item.duty.kind) + " · " + (item.with || item.place?.routine || item.duty.process);
  if (item.expired) return t(item.resolution.help === "unconfirmed" ? "ui.next.resolve.unconfirmed" : "ui.next.resolve.missed", { name: item.resolution.subject, target: item.expired.target });
  if (item.choice) return item.choice.question.split("\\n")[0];
  if (item.resolution && item.resolution.kind === "task") return t("ui.next.resolve.task", { title: item.resolution.subject });
  if (item.resolution && item.resolution.kind === "help") return item.resolution.subject + " · " + t("ui.next.duty." + item.resolution.help);
  if (item.resolution && (item.resolution.kind === "inspect" || item.resolution.kind === "resend")) return t("ui.next.resolve.checkRun", { name: item.resolution.subject });
  if (item.resolution && item.resolution.kind === "unreported") return t("ui.next.resolve.unknown", { name: item.resolution.subject });
  if (item.stall) return stallTitle(item.stall);
  var parts = item.titleParts, key = parts ? "ui.next.title." + parts.code : "";
  if (parts && parts.n === 1 && MSG[key + "One"] !== undefined) key += "One"; // one of it, said the way the language says one
  return parts && MSG[key] !== undefined ? t(key, titleVars(parts)) : item.title;
}
function stallWay(stall, who) {
  var known = ["member_paused", "member_busy", "overlap_in_flight", "host_down", "idle_owner", "runner_unavailable"].indexOf(stall.code) >= 0;
  var card = stall.card ? stall.card.id + (stall.card.title ? " “" + stall.card.title + "”" : "") : t("ui.next.stall.earlier");
  return t("ui.next.stall." + (known ? stall.code : stall.held ? "held" : "other"), {
    agent: who || t("ui.next.stall.itsAgent"), by: stall.by ? t("ui.next.stall.by", { by: stall.by }) : "", card: card, reason: stall.reason,
  });
}

/**
 * The records nobody asked for that hold a conversation with this agent (INV-2676), one line each on its page. The entry
 * above the box shows a person's own waiting work; a record the host opened is not theirs and was shown nowhere, while
 * nothing else was let into the conversation behind it. They are the ones "Needs you" lists (attention.ts, holds), so the
 * two cannot differ; pressing one opens its panel, where it is stopped.
 */
function heldLines() {
  return next.mine.filter(function (item) { return item.holds && item.agentId === chat.agentId && sessionIsMain(); }).map(function (item) {
    var pin = el("button", "pin"), body = el("span", "body");
    pin.dataset.holds = item.ref;
    body.appendChild(el("div", "title", itemTitle(item)));
    body.appendChild(el("div", "why", owedText(item)));
    pin.appendChild(chip({ tone: "need", key: "waiting" })); pin.appendChild(body);
    pin.addEventListener("click", function () { openPanel(item.ref); });
    return pin;
  });
}

function chip(state) { return el("span", "chip " + state.tone, t("ui.next.state." + state.key)); }

function meter(progress) {
  var bar = el("div", "meter"), fill = el("i");
  fill.style.width = Math.round((progress.done / progress.total) * 100) + "%";
  bar.appendChild(fill);
  return bar;
}

/** A row's word; on work that waits on somebody else, never "Needs your answer" (INV-2773). */
function workState(row, notMine) { var state = nextStateOf(row); return notMine && state.key === "answer" ? { key: "waiting", tone: "idle" } : state; }

function workRow(row, notMine) {
  var state = workState(row, notMine), node = el("div", "row"), open = el("button", "open");
  var body = el("span", "body");
  node.dataset.work = row.id;
  body.appendChild(el("div", "title", row.title));
  body.appendChild(lineNode("why", reasonOf(row, notMine))); // next-line-ui.ts
  var progress = nextProgressOf(row.progress);
  if (progress) body.appendChild(meter(progress));
  open.appendChild(el("span", "who", initial(agentName(row.assigneeId))));
  open.appendChild(body);
  open.addEventListener("click", function () { openPanel(row.id); });
  node.appendChild(open);
  node.appendChild(chip(state));
  node.appendChild(el("span", "when", agoText(row.updatedAt)));
  return node;
}

function workCard(row, notMine) {
  var card = el("button", "card"), foot = el("div", "foot"), progress = nextProgressOf(row.progress);
  card.appendChild(chip(workState(row, notMine)));
  card.appendChild(el("div", "title", row.title));
  card.appendChild(lineNode("why", reasonOf(row, notMine)));
  if (progress) card.appendChild(meter(progress));
  foot.appendChild(el("span", "who", initial(agentName(row.assigneeId))));
  foot.appendChild(el("span", "", agentName(row.assigneeId)));
  foot.appendChild(el("span", "", agoText(row.updatedAt)));
  card.appendChild(foot);
  card.addEventListener("click", function () { openPanel(row.id); });
  return card;
}

var WORK_GROUPS = ["running", "queued", "waiting", "you", "unassigned", "waitingElse", "shelved", "done"];

/* What LumenBox and the agents opened themselves (INV-2676): unfinished by default, so one holding a conversation can be stopped. */
function loadSystemWork() {
  readLatest(slotIn(next, "systemSlot"), "/api/tasks/list?records=internal&limit=100" + (next.systemEnded ? "" : "&open=1"), function (got) {
    next.system = got.tasks || [];
    if (next.view === "work") render();
  }, failed);
}
function showSystemWork(on) {
  next.records = on ? "system" : "user";
  if (on) loadSystemWork();
  if (next.view === "work") render(); else navigateView("work");
}
function systemWorkFoot() {
  var acts = el("div", "acts"), more = el("button", "act", t(next.systemEnded ? "ui.next.work.systemOpenOnly" : "ui.next.work.systemEnded"));
  more.dataset.systemEnded = "1";
  more.addEventListener("click", function () { next.systemEnded = !next.systemEnded; loadSystemWork(); });
  acts.appendChild(more);
  if (canOperateInstallation()) { var arch = el("button", "act", t("ui.next.work.openArchive")); arch.addEventListener("click", function () { system.state = null; navigateView("system"); }); acts.appendChild(arch); }
  return acts;
}

function renderWork(view) {
  var system = next.records === "system";
  $("work-create").hidden = system || !canDriveAgents();
  $("work-system").setAttribute("aria-pressed", String(system));
  if (next.search) $("view-hint").textContent = t("ui.next.work.searchHint");
  else if (system) $("view-hint").textContent = t("ui.next.work.systemHint");
  if (next.search) {
    var hits = el("div", "list");
    if (next.searchFailed) {
      var retry = el("button", "act", t("ui.next.system.retry"));
      retry.addEventListener("click", function () { refreshWorkSearch(0); render(); });
      hits.appendChild(retry);
    } else hits.appendChild(el("h2", "group", next.found ? t("ui.next.work.found", { n: next.found.length }) : t("ui.next.work.searching")));
    view.appendChild(hits);
    if (next.layout !== "board" || !next.found?.length) {
      (next.found || []).forEach(function (row) { hits.appendChild(workRow(row)); });
      return;
    }
  }
  if (!system && !next.search && next.noticeHistory?.length) {
    var notices = el("button", "act", t("ui.next.inbox.past"));
    notices.id = "work-notices";
    notices.addEventListener("click", function () {
      navigateView("inbox");
      var fold = view.querySelector('[data-fold-key="notice-history"]');
      if (fold) { fold.open = true; fold.querySelector("summary").focus(); fold.scrollIntoView({ block: "start" }); }
    });
    view.appendChild(notices);
  }
  var rows = next.search ? next.found : system ? next.system || [] : taskRows();
  // "Waiting on you" is what waits on this person, as /api/v1's waitsOnMe says (INV-2773): read off what needs them.
  var groups = nextWorkSections(nextWorkGroups(rows, next.mine), Date.now()); // by what each waits on (INV-3242)
  if (!system && !next.search) groups.done = groups.done.slice(0, 10);
  if (rows.length === 0) {
    view.appendChild(el("p", "empty", t(!system ? "ui.next.work.empty" : next.system ? "ui.next.work.systemEmpty" : "ui.next.work.searching")));
    if (system && next.system) view.appendChild(systemWorkFoot());
    return;
  }
  var holder = el("div", next.layout === "board" ? "board" : "list");
  WORK_GROUPS.forEach(function (name) {
    var folded = name === "shelved" ? groups.older : [], notMine = name === "waitingElse" || name === "shelved";
    if ((next.layout === "list" || name === "unassigned" || name === "queued" || name === "waiting") && groups[name].length === 0 && folded.length === 0) return;
    var into = next.layout === "board" ? el("div", "col") : holder;
    var draw = function (row) { return next.layout === "board" ? workCard(row, notMine) : workRow(row, notMine); };
    into.appendChild(el("h2", "group", t("ui.next.group." + name) + (next.layout === "board" ? " " + (groups[name].length + folded.length) : "")));
    groups[name].forEach(function (row) { into.appendChild(draw(row)); });
    if (folded.length) into.appendChild(workOlderFold(folded, draw)); // next-line-ui.ts
    if (into !== holder) holder.appendChild(into);
  });
  view.appendChild(holder);
  if (system && !next.search) view.appendChild(systemWorkFoot());
}

var INBOX_GROUPS = ["answer", "approve", "review", "stuck", "other"];

/**
 * Where a row that is not about a message is dealt with: the card a stalled routine waits behind, or the place the item
 * names (next-land-ui.ts, placeOf). Without it the row said the way in words ("Settings → Boxes → Apply update") and
 * pressing it did nothing. The place, the words on its button; none where the row opens what it is about itself.
 */
function inboxPlace(item) {
  // A stalled routine goes to what is in its way: the card it waits behind, else the agent that has to be resumed.
  var card = item.stall && item.stall.card && isTask(item.stall.card.id) ? item.stall.card.id : "";
  if (card) return { go: function () { openPanel(card); }, label: t("ui.next.inbox.go", { place: card }) };
  // A record nobody asked for that holds a conversation (INV-2676) goes to its own panel, where it is stopped.
  if (item.holds) return { go: function () { openPanel(item.ref); }, label: t("ui.next.inbox.go", { place: item.ref }) };
  // The place the item names comes before its agent's chat (INV-2871): a routine whose check was never tried is dealt with in
  // Automations, and a press that opened the chat a person is already in showed them nothing.
  var named = placeOf(item);
  if (named) return named;
  if (item.stall && next.agents[item.agentId] && !(next.view === "chat" && chat.agentId === item.agentId)) return { go: function () { openChat(item.agentId); }, label: t("ui.next.inbox.go", { place: agentName(item.agentId) }) };
  return null;
}

function settle(node, text) { node.replaceChildren(el("span", "body", text)); node.style.opacity = "0.6"; readAgain(["attention", "state"]); }

/** Reads an owed reply (for its words and the token that pins what is acted on), and sends it again or discards it: the recovery routes, which decide who may. */
function readReply(id) { return getJson("/api/deliveries/recovery?id=" + encodeURIComponent(id)).then(function (got) { return got.reply; }); }
function settleReply(id, action) { return readReply(id).then(function (row) { return postJson("/api/deliveries/recovery", { id: id, token: row.token, action: action }); }); }

/**
 * A reply that did not reach its chat (INV-2849), on its row under "Needs you": what is known of the send in the page's words and the
 * channel's own. Whose it is decides the rest (web/reply-owner.ts): the person it answers reads it and sends it again or discards it;
 * an Admin who is not that person is shown the channel's failure and nothing to press; one that is nobody's falls to an Admin, and says so.
 */
function unsentReplyActs(item, node, acts, under) {
  var reply = item.reply;
  under.appendChild(el("div", "why", t("ui.next.reply.fate." + reply.fate, { when: agoText(reply.at) })));
  if (reply.error) under.appendChild(el("div", "why", reply.error));
  if (reply.standing === "operational") return;
  if (reply.standing === "unowned") under.appendChild(el("div", "why", t("ui.next.reply.unowned")));
  // Where the reply's own bubble is on screen — this conversation's thread — the two acts are there and nowhere else: this row is
  // the pointer to it (a press lands on it). Anywhere else, the row is the only place to act, and keeps them.
  var here = next.view === "chat" && chat.agentId === item.agentId && chat.conversation === ((item.at && item.at.conversation) || "main");
  if (here && (chat.entries || []).some(function (entry) { return entry.undelivered && entry.undelivered.id === reply.id; })) {
    under.appendChild(el("div", "why", t("ui.next.reply.onBubble")));
    return;
  }
  var act = function (action, done) { return function () { settleReply(reply.id, action).then(function () { settle(node, done); }, failed); }; };
  var show = el("button", "act", t("ui.next.reply.show")), send = el("button", "act-primary", t("ui.next.reply.send")), discard = el("button", "act", t("ui.next.reply.discard"));
  show.addEventListener("click", function () { readReply(reply.id).then(function (row) { show.disabled = true; under.appendChild(el("div", "said", row.content)); }, failed); });
  send.addEventListener("click", act("send", t("ui.next.reply.sent")));
  discard.addEventListener("click", act("discard", t("ui.next.reply.discarded")));
  acts.appendChild(show); acts.appendChild(send); acts.appendChild(discard);
}

/**
 * The mark on a reply's own bubble in the thread (INV-2849): one quiet line saying it did not reach the chat it was for — or that it
 * was sent again, or given up, and when — so nobody reading the thread takes it for something the person saw. Whoever may settle it
 * (mark.may, decided by the server) has the two buttons here, where they are reading; the words are already above them.
 */
function undeliveredMark(mark) {
  var line = el("div", "msg-unsent"), open = mark.state === "unknown" || mark.state === "not-sent";
  line.dataset.state = mark.state;
  line.appendChild(el("span", "unsent-what", t("ui.next.reply.mark." + mark.state, { where: mark.where, when: agoText(mark.at) })));
  if (!open || !mark.may) return line;
  var act = function (action) { return function () { settleReply(mark.id, action).then(function () { loadThread(); readAgain(["attention", "state"]); }, failed); }; };
  var send = el("button", "act-primary", t("ui.next.reply.send")), discard = el("button", "act", t("ui.next.reply.discard"));
  send.type = "button"; discard.type = "button";
  send.addEventListener("click", act("send"));
  discard.addEventListener("click", act("discard"));
  line.appendChild(send); line.appendChild(discard);
  return line;
}

function inboxRow(item, readOnly) {
  var node = el("div", "row inbox-row"), open = el("button", "open"), body = el("span", "body"), acts = el("span", "acts"), under = el("div", "under");
  if (item.kind === "question" && item.answer && item.answer.questionId) node.dataset.questionId = item.answer.questionId;
  if (item.choice || item.resolution || item.duty) node.dataset.direct = "1";
  if (node.dataset) node.dataset.item = (item.kind || "") + ":" + (item.ref || ""); // the same words as inboxRowKey (next-land-ui.ts), which finds this row
  var headline = el("div", "title", itemTitle(item)), explanation = readOnly && item.kind !== "reauthorize" && item.resolution?.kind !== "notice" ? item.detail : owedText(item);
  if (item.choice || item.resolution) headline.style.whiteSpace = "normal";
  body.appendChild(headline);
  if ((item.choice || item.resolution && item.resolution.kind === "task") && explanation && !readOnly) {
    var more = el("details");
    more.appendChild(el("summary", "", t(item.choice ? "ui.next.resolve.context" : "ui.next.resolve.original")));
    more.appendChild(el("pre", "said", item.choice ? explanation : item.title));
    under.appendChild(more);
  } else if (explanation) {
    var info = el("div", "why", explanation);
    if (item.resolution) info.style.whiteSpace = "normal";
    body.appendChild(info);
  }
  if (item.ignored && !item.resolution && !item.duty) body.appendChild(el("div", "ignored", ignoredLine(item.ignored))); // what silence does: every item says it (docs/121 §4)
  open.appendChild(el("span", "who", initial(item.with || itemTitle(item))));
  open.appendChild(body);
  // A row about a message lands on it (INV-2739); one with a place goes there and nowhere else (a routine's slug can look
  // like a work id); else it opens the work when it is about work, or the conversation with the agent that asked.
  var place = item.at || item.resolution || item.duty ? null : inboxPlace(item);
  if (item.at) open.addEventListener("click", function () { landOn(item); });
  else if (place) open.addEventListener("click", place.go);
  else if (isTask(item.ref)) open.addEventListener("click", function () { openPanel(item.ref); });
  else if (item.answer) open.addEventListener("click", function () { openChat(item.answer.agentId); });
  node.appendChild(open);
  if (readOnly) return node;
  if (place) {
    var go = el("button", "act-primary", place.label);
    go.addEventListener("click", place.go);
    acts.appendChild(go);
  }
  var check = item.receiptCheck;
  if (item.decision === false && check && check.count > 0 && check.effectIds?.length === check.count && item.place?.view === "auto") {
    acts.appendChild(leaveEffectsButton({ slug: check.routine, boxId: item.place.boxId }, check.effectIds));
  }
  if (item.resolution) {
    var mode = item.resolution.kind;
    function resolveHere(action, label) {
      var button = el("button", "act", t("ui.next.resolve." + label));
      button.addEventListener("click", function () {
        acts.querySelectorAll("button").forEach(function (other) { other.disabled = true; });
        postJson(item.expired ? "/api/outbox/decide" : "/api/exceptions/" + action,
          item.expired ? { id: item.ref, decision: "acknowledge" } : { id: item.ref }).then(function (result) {
          if (result && result.ok === false) {
            under.replaceChildren(el("p", "why", result.detail || t("ui.next.resolve.retryFailed")));
            acts.querySelectorAll("button").forEach(function (other) { other.disabled = false; });
            return;
          }
          settle(node, t(action === "retry" ? "ui.next.auto.started" : "ui.next.resolve.closed"));
        }, function (error) { failed(error); render(); });
      });
      acts.appendChild(button);
    }
    if (mode === "inspect" || mode === "resend" || mode === "unreported" || mode === "retry" || mode === "help") {
      var inspect = el("button", "act", t("ui.next.resolve.inspect"));
      inspect.addEventListener("click", function () {
        showNoticeRuns(item, inspect, under);
      });
      acts.appendChild(inspect);
      if (mode === "retry") resolveHere("retry", "retry");
      resolveHere("dismiss", "close");
    } else resolveHere("dismiss", "read");
  }
  if (item.duty) dutyControls(item, node, open, body, acts, under);
  if (item.kind === "approval") {
    var approve = el("button", "act-primary", t("ui.next.act.approve")), deny = el("button", "act", t("ui.next.act.deny"));
    approve.addEventListener("click", function () { postJson("/api/approve", { id: item.ref, scope: "once" }).then(function () { settle(node, t("ui.next.done.approved")); }, failed); });
    deny.addEventListener("click", function () { postJson("/api/deny", { id: item.ref }).then(function () { settle(node, t("ui.next.done.denied")); }, failed); });
    acts.appendChild(approve); acts.appendChild(deny);
  }
  if (item.kind === "outbox") {
    var send = el("button", "act-primary", t("ui.next.act.approve")), change = el("button", "act", t("ui.next.act.editDraft")), refuse = el("button", "act", t("ui.next.act.deny"));
    // Changing or refusing a draft opens a form under its row; which one is held in the store, so a redraw draws it open again (04-F5).
    var formKey = "outbox:" + item.ref, held = store.ui.forms[formKey];
    var decide = function (body, done) { postJson("/api/outbox/decide", Object.assign({ id: item.ref }, body)).then(function () { delete store.ui.forms[formKey]; settle(node, done); }, failed); };
    var editForm = function (body) {
      var text = el("textarea"), go = el("button", "act-primary", t("ui.next.act.sendEdited"));
      store.ui.forms[formKey] = { form: "edit", body: body };
      text.value = body; text.dataset.editKey = formKey + ":body";
      go.addEventListener("click", function () { if (text.value.trim()) decide({ decision: "edit", body: text.value }, t("ui.next.done.approved")); });
      under.replaceChildren(text, go);
      return text;
    };
    var refuseForm = function () {
      var why = el("input"), go = el("button", "act-danger", t("ui.next.act.deny"));
      store.ui.forms[formKey] = { form: "refuse" };
      why.placeholder = t("ui.next.outbox.why"); why.dataset.editKey = formKey + ":why";
      go.addEventListener("click", function () { if (why.value.trim()) decide({ decision: "reject", reason: why.value.trim() }, t("ui.next.done.denied")); });
      under.replaceChildren(why, go);
      return why;
    };
    send.addEventListener("click", function () { decide({ decision: "approve" }, t("ui.next.done.approved")); });
    // The whole draft is read when it is to be changed: the row carries only its first line.
    change.addEventListener("click", function () {
      getJson("/api/outbox").then(function (got) {
        var draft = (got.drafts || []).filter(function (row) { return row.id === item.ref; })[0];
        if (!draft) { delete store.ui.forms[formKey]; settle(node, t("ui.next.done.gone")); return; }
        editForm(draft.body).focus();
      }, failed);
    });
    refuse.addEventListener("click", function () { refuseForm().focus(); });
    acts.appendChild(send);
    if (item.draft && item.draft.routine) {
      var r = item.draft.routine;
      var noteKey = "ui.next.outbox.routine." + r.reason;
      under.appendChild(el("div", "why", t(noteKey, { slug: r.slug, hash: (r.contentHash || "").slice(0, 8) })));
      if (r.reason !== "target_not_declared") {
        var grant = el("button", "act", t("ui.next.act.approveAndGrantRoutine"));
        grant.addEventListener("click", function () { decide({ decision: "approve_and_grant" }, t("ui.next.done.approvedAndGranted")); });
        acts.appendChild(grant);
      }
    }
    acts.appendChild(change); acts.appendChild(refuse);
    if (held && held.form === "edit") editForm(held.body); else if (held && held.form === "refuse") refuseForm();
  }
  // Not where no agent may run it: the host would refuse the rerun for the same cause (INV-3416).
  if (item.routine && item.routine.since && item.routine.missed > 0 && !(item.stall && item.stall.code === "runner_unavailable")) {
    var rerun = el("button", "act", t("ui.next.act.rerunMissed"));
    rerun.addEventListener("click", function () {
      rerun.disabled = true;
      postJson("/api/schedules/rerun-missed", { slug: item.routine.slug, boxId: item.routine.boxId, since: item.routine.since, count: item.routine.missed }).then(function () {
        settle(node, t("ui.next.done.reran"));
      }, function (error) { rerun.disabled = false; failed(error); });
    });
    acts.appendChild(rerun);
  }
  reminderEnds(item, node, acts);
  // Credentials a started task lacks are put in Settings → Team, as the card says (INV-2880); this row is all there is after a reload, when the card's event is gone.
  if (item.kind === "credentials" && canOperateInstallation()) {
    var fill = el("button", "act-primary", t("ui.next.card.credentialsOpen"));
    fill.addEventListener("click", function () { openSettingsPane("team"); });
    acts.appendChild(fill);
  }
  if (item.reply) unsentReplyActs(item, node, acts, under);
  if (item.unowned) under.appendChild(el("div", "why", t("ui.next.wait.unowned"))); // nobody is recorded as asking: an Admin's, as the operator (INV-2976)
  if (item.kind === "close-proposal") {
    var keep = el("button", "act", t("ui.next.act.keepOpen"));
    keep.addEventListener("click", function () { postJson("/api/tasks/oppose-close", { id: item.ref }).then(function () { settle(node, t("ui.next.done.kept")); }, failed); });
    acts.appendChild(keep);
  }
  if ((item.kind === "nudged" || item.kind === "reauthorize") && !item.requesterSignInRequired) {
    var clearNudge = function () { node.remove(); readAgain(["attention", "state"], item.ref); };
    acts.appendChild(markDoneButton(item.ref, function () { node.remove(); }));
    if (item.kind === "nudged") acts.appendChild(laterButton(item.ref, clearNudge));
  }
  ((item.answer && item.answer.options) || []).forEach(function (option) {
    var pick = el("button", "act", option);
    if (item.answer.questionId) pick.disabled = !!store.ui.forms["sending:" + item.answer.questionId];
    pick.addEventListener("click", function () {
      acts.querySelectorAll("button").forEach(function (other) { other.disabled = true; });
      if (item.answer.questionId) {
        sendQuestionAnswer(item, option, Array.prototype.slice.call(acts.querySelectorAll("button")), function () { settle(node, t("ui.next.done.sent", { name: item.with || "" })); });
      } else {
        postJson("/api/tasks/update", { id: item.ref, note: option, choiceId: item.choice && item.choice.id }).then(function () {
          settle(node, t("ui.next.done.sent", { name: item.with || "" }));
        }, function (error) { failed(error); render(); });
      }
    });
    acts.appendChild(pick);
  });
  if (item.kind === "question" && item.answer && item.answer.questionId && !((item.answer.options || []).length)) {
    under.appendChild(questionAnswerForm(item, function () { settle(node, t("ui.next.done.sent", { name: item.with || "" })); }));
  }
  if (acts.childNodes.length) node.appendChild(acts);
  if (item.deadline) node.appendChild(el("span", "when", agoText(item.deadline)));
  // Work that waits on the person is answered on its row with the buttons its card has, and the line saying what each
  // does (INV-2189): it had none here, and its card sat one page of several above a conversation.
  var work = !acts.childNodes.length && item.kind !== "nudged" && isTask(item.ref) ? taskRows().filter(function (row) { return row.id === item.ref; })[0] : null, family = work ? nextNeedOf(work) : "";
  var answer = el("div", "decide");
  if (family === "delivery") resultActs(answer, work);
  else if (family) needActs(answer, work);
  if (family) under.appendChild(answer);
  // Work stopped with nothing to choose from (a hand-over): it can be counted as done or put off here, as its panel offers.
  if (item.kind === "waiting" && !family && !acts.childNodes.length) {
    answer.appendChild(markDoneButton(item.ref, function () { node.remove(); }));
    answer.appendChild(laterButton(item.ref, function () { node.remove(); readAgain(["attention", "state"], item.ref); }));
    under.appendChild(answer);
  }
  node.appendChild(under);
  return node;
}

// Bundle only after viewer filtering. A group never replaces a card's identity or a decision.
function inboxGroups(items) {
  var groups = new Map();
  items.forEach(function (item) {
    var key, d = item.duty, e = item.expired, r = item.resolution;
    if (item.kind === "exception" && item.agentId && !item.urgent && !item.unowned) {
      if (d && !d.question && !d.version && item.place && item.place.view === "auto" && item.place.routine) {
        key = [item.agentId, item.for, item.place.boxId, item.place.routine, d.process, d.kind];
      } else if (!d && item.decision === false && e && e.unsent && r && r.kind === "expired" && r.help !== "unconfirmed") {
        key = [item.agentId, e.boxId, r.subject, e.target, r.help];
      }
    }
    var id = key ? JSON.stringify(key) : item;
    if (!groups.has(id)) groups.set(id, []);
    groups.get(id).push(item);
  });
  return Array.from(groups.values());
}
function appendInboxRows(list, items, unread) {
  inboxGroups(items).forEach(function (rows) {
    var parent = list, first = rows[0];
    if (rows.length > 1) {
      var times = rows.map(function (x) { return Date.parse((x.duty || x.expired).at); }).filter(Number.isFinite).sort(function (a,b) { return a-b; });
      var section = el("details", "inbox-cluster");
      if (unread) section.dataset.toRead = "1";
      var label = first.duty ? t("ui.next.duty." + first.duty.kind) : first.resolution.subject + " · " + first.expired.target + " · " + t("ui.next.inbox.unsent");
      section.appendChild(el("summary", "group", label + " (" + rows.length + ")" + (times.length ? " · " + runWhen(times[0]) + " – " + runWhen(times[times.length-1]) : "")));
      if (!first.duty && !next.readOnly) {
        var button = el("button", "act", t("ui.next.inbox.readGroup", { n: rows.length }));
        button.addEventListener("click", async function () {
          button.disabled = true;
          try {
            for (var row of rows) {
              var answer = await postJson("/api/outbox/decide", { id: row.ref, decision: "acknowledge" });
              if (!answer.ok) throw new Error(t("ui.next.resolve.retryFailed"));
            }
          } catch (error) { failed(error); }
          finally { readAgain(["attention", "state"]); }
        });
        section.appendChild(button);
      }
      list.appendChild(section);
      parent = section;
    }
    rows.forEach(function (item) {
      var row = inboxRow(item, unread && (next.readOnly || item.dutyView?.hidden));
      if (unread) row.dataset.toRead = "1";
      parent.appendChild(row);
    });
  });
}

function renderInbox(view) {
  if (next.mine.length === 0) view.appendChild(el("p", "empty", t("ui.next.inbox.empty")));
  var list = el("div", "list");
  var active = new Set();
  next.mine.forEach(function (item) {
    if (!item.duty) return;
    active.add("duty:" + item.ref + ":" + item.duty.version);
  });
  Object.keys(store.ui.forms).forEach(function (key) { if (key.startsWith("duty:") && !active.has(key)) delete store.ui.forms[key]; });
  dutySections(list, next.mine.filter(function (item) { return item.duty; }), false);
  INBOX_GROUPS.forEach(function (name) {
    var items = next.mine.filter(function (item) { return !item.duty && nextInboxGroupOf(item.kind) === name; });
    if (items.length === 0) return;
    list.appendChild(el("h2", "group", t("ui.next.group." + name)));
    appendInboxRows(list, items, false);
  });
  // What is only to read, under its own heading and counted nowhere: each says what happens by itself, with its one button (docs/121 §3).
  if (next.unread.length) {
    var told = el("h2", "group", t("ui.next.inbox.toRead"));
    told.dataset.toRead = "1";
    list.appendChild(told);
    appendInboxRows(list, next.unread.filter(function (item) { return !item.receiptCheck; }), true);
    var checks = next.unread.filter(function (item) { return item.receiptCheck; });
    if (checks.length) {
      var fold = el("details", "inbox-history");
      fold.dataset.foldKey = "routine-checks";
      fold.appendChild(el("summary", "group", t("ui.next.inbox.checks", { n: checks.length })));
      appendInboxRows(fold, checks, true);
      list.appendChild(fold);
    }
  }
  if (next.noticeHistory && next.noticeHistory.length) {
    var history = el("details", "inbox-history");
    history.dataset.foldKey = "notice-history";
    history.appendChild(el("summary", "group", t("ui.next.inbox.history", { n: next.noticeHistory.length })));
    history.appendChild(el("p", "why", t("ui.next.inbox.historyHint")));
    dutySections(history, next.noticeHistory.filter(function (item) { return item.duty; }), true);
    appendInboxRows(history, next.noticeHistory.filter(function (item) { return !item.duty; }), true);
    list.appendChild(history);
  }
  if (list.childNodes.length) view.appendChild(list);
  markInboxFocus(list);
}

/** The row a press elsewhere asked for (INV-3239): marked, its cluster opened, brought into view. Asked once. */
function markInboxFocus(list) {
  var key = next.inboxFocus;
  if (!key) return;
  var arriving = next.inboxFocusFresh; // marked while the inbox stays open; scrolled to once, or every poll would pull the page back
  next.inboxFocusFresh = false;
  var rows = typeof list.querySelectorAll === "function" ? list.querySelectorAll(".inbox-row") : [];
  for (var i = 0; i < rows.length; i++) {
    var row = rows[i];
    if (!row.dataset || row.dataset.item !== key) continue;
    row.classList.add("inbox-focus");
    for (var up = row.parentNode; up && up !== list; up = up.parentNode) if (up.tagName === "DETAILS") up.open = true;
    if (arriving && typeof row.scrollIntoView === "function") row.scrollIntoView({ block: "center" });
    return;
  }
}

/**
 * What a person has typed and opened survives a redraw. The view is rebuilt whenever something
 * changes — an agent's event, a read that landed — and a form in it would otherwise lose what was
 * being typed. Fields the person touched are found again by what they are (their label, their place
 * among fields so labelled) and given their value, caret and focus back; folds they opened stay open.
 * A different view, or a save that went through, starts clean.
 */
function foldKey(summary) {
  var foldKey = summary.parentNode.dataset.foldKey;
  if (foldKey !== undefined) return "fold:" + foldKey;
  var boxId = summary.parentNode.dataset.boxId;
  return boxId === undefined ? "summary:" + summary.textContent : "box:" + boxId;
}
function keepEdits(view) {
  var kept = { fields: {}, open: new Set(), focusedFold: "" };
  if (!view) return kept;
  eachField(view, function (node, key, own) {
    // Keep the actual picker only for an explicitly keyed form in the same drawing, even while the chooser is open.
    if (node.type === "file" && node.dataset.editKey) { kept.fields[key] = { picker: node }; return; }
    if (own || node.dataset.focusOnly) { if (document.activeElement === node) kept.fields[key] = { focus: true, at: node.selectionStart, end: node.selectionEnd }; return; }
    var focus = document.activeElement === node;
    if (node.dataset.edited) kept.fields[key] = { value: node.value, checked: node.checked };
    if (focus && (node.dataset.edited || node.dataset.editKey)) kept.fields[key] = Object.assign(kept.fields[key] || {}, { focus: true, at: node.selectionStart, end: node.selectionEnd });
  });
  view.querySelectorAll("details[open] > summary").forEach(function (summary) { kept.open.add(foldKey(summary)); });
  var active = document.activeElement;
  if (active && view.contains(active) && active.parentNode && active.parentNode.dataset.foldKey && active.parentNode.dataset.foldKey.indexOf("message-time:") === 0) kept.focusedFold = foldKey(active);
  return kept;
}
function restoreEdits(view, kept) {
  if (!view || !kept) return false;
  var focusedFold = null, reopened = false;
  view.querySelectorAll("details > summary").forEach(function (summary) {
    var key = foldKey(summary);
    if (kept.open.has(key)) {
      if (!summary.parentNode.open) reopened = true;
      summary.parentNode.open = true;
    }
    if (kept.focusedFold === key) focusedFold = summary;
  });
  eachField(view, function (node, key, own) {
    var was = kept.fields[key];
    if (!was || was.picker) return;
    if (!own && !node.dataset.focusOnly && "value" in was) {
      if (node.type === "checkbox" || node.type === "radio") node.checked = was.checked; else if (node.type !== "file") node.value = was.value;
      node.dataset.edited = "1";
      if (node.afterDraftRestore) node.afterDraftRestore();
    }
    if (was.focus) { try { node.focus({ preventScroll: true }); } catch (error) { node.focus(); } try { if (was.at != null) node.setSelectionRange(was.at, was.end); } catch (error) {} }
  });
  if (focusedFold) { try { focusedFold.focus({ preventScroll: true }); } catch (error) { focusedFold.focus(); } }
  return reopened;
}

function render() {
  if (typeof orgEditor !== "undefined" && orgEditor) return renderOrgEditor();
  var view = $("view"), drawing = [next.view, settings.pane, next.view === "chat" ? chat.agentId + "/" + chat.conversation : ""].join("|");
  if (store.ui.press && store.ui.press.drawing === drawing && pressHolds(render)) return;
  store.ui.press = null; // gone elsewhere: nothing of what was held down is there
  if (typeof cancelLivePatch === "function") cancelLivePatch();
  var kept = drawing === next.drawn ? [keepEdits(view), keepEdits($("dock")), keepEdits($("need-focus"))] : null; // cards in the dock or focus dialog hold fields too
  if (!kept && (next.view === "settings" || next.view === "system")) view.scrollTop = 0;
  next.drawn = drawing;
  // The conversation opens what was open before it places the reader (renderThread): a place measured on folds still
  // closed lands at the end and reads as following (INV-2821). Whatever no thread took is restored here.
  next.keptView = kept ? kept[0] : null;
  try { renderView(view); } finally {
    if (kept) {
      if (next.keptView) restoreEdits(view, next.keptView);
      restoreEdits($("dock"), kept[1]);
      restoreEdits($("need-focus"), kept[2]);
    }
    next.keptView = null;
  }
}

/**
 * Where the conversation was read is measured on the conversation, and only when it is what is on screen (04-F17).
 * Coming back from another page, that page's scroll is not the conversation's: what was measured when it was left stands.
 */
function measureChatPlace(view) {
  var onScreen = document.body.dataset.view || "chat";
  if (onScreen !== "chat") return;
  if (typeof syncChatScrollMode === "function") syncChatScrollMode(view);
  else next.atEnd = view.scrollHeight - view.scrollTop - view.clientHeight < 80;
  next.scrollTop = view.scrollTop;
  if (typeof chatScroll !== "undefined") {
    if (chatScroll.mode === "reading") chatScroll.older = "";
    chatScroll.anchor = next.view === "chat" && (chatScroll.mode === "reading" || (typeof chatHoldsEnd === "function" && chatHoldsEnd())) && typeof captureJumpPlace === "function" ? captureJumpPlace(view) : null;
  }
}

function renderView(view) {
  measureChatPlace(view);
  view.replaceChildren();
  if (settings.me && ["system", "usage", "health"].includes(next.view) && !canOperateInstallation()) enterChat();
  document.body.dataset.view = next.view;
  if (typeof syncSideCollapseForContext === "function") syncSideCollapseForContext();
  $("agent-new").hidden = !canDriveAgents() || !boxesKnown().length;
  renderSide(); memberTargetRedraw(false); // an open new-agent panel follows its sandbox starting (INV-2420)
  $("work-tools").hidden = next.view !== "work";
  $("composer").hidden = true; placeDock(null); $("local-band").hidden = true; if ($("jump-bar")) $("jump-bar").hidden = true; // the conversation puts back what waits at its end, and its folders
  document.querySelectorAll("[data-nav]").forEach(function (button) {
    button.setAttribute("aria-current", String(button.dataset.nav === next.view || (button.dataset.nav === "settings" && next.view === "system")));
  });
  document.querySelectorAll("[data-layout]").forEach(function (button) { button.setAttribute("aria-pressed", String(button.dataset.layout === next.layout)); });
  renderScreen(); renderThreadTools(0);
  if (next.view === "chat") { renderChat(view); return; }
  if ($("chat-agent-avatar")) $("chat-agent-avatar").hidden = true;
  $("view-title").title = "";
  var titleKey = next.view === "system" ? "ui.next.side.settings" : next.view === "boxes" ? "ui.next.side.boxes2"
    : next.view === "settings" || next.view === "auto" ? "ui.next.side." + next.view : "ui.next.nav." + next.view;
  $("view-title").textContent = t(titleKey);
  $("view-hint").textContent = next.view === "search" ? t("ui.next.search.pageHint") : (next.view === "settings" && !canOperateInstallation()) || next.view === "system" ? "" : t("ui.next." + next.view + ".hint");
  if (next.view === "inbox") renderInbox(view);
  else if (next.view === "search") renderSearch(view);
  else if (next.view === "settings") renderSettings(view);
  else if (next.view === "auto") renderAuto(view);
  else if (next.view === "files") renderFiles(view);
  else if (next.view === "boxes") renderBoxes(view);
  else if (["system", "usage", "health"].includes(next.view)) { if (canOperateInstallation()) ({ usage: renderUsagePage, health: renderHealthPage }[next.view] || renderSystem)(view); }
  else renderWork(view);
}

/* The page's lists, each read on its own (INV-2853): an event names the slices it changed (pageEventSlices), ordered by storeAsk/storeTake. */

/** Who is here and what each is doing: the agents, this computer's sandbox, and the turns in flight as of the stream position they were read at. */
function installState(got) {
  var how = storeInstallState(store, got);
  if (how === "again") sliceSoon("state");
  if (how !== "installed") return;
  boxes.state = got.box || null;
  boxes.starting = !!(boxes.state && boxes.state.starting);
  member.allTools = got.allTools || [];
  if (member.syncPause) member.syncPause();
  // An agent named in the address, or remembered, decides which computer is shown; one this person can no
  // longer see is not where they are (INV-2064).
  chat.defaultId = got.defaultChatAgentId;
  if (chat.agentId && !next.agents[chat.agentId]) { setChatTarget(""); chat.missingAgent = true; }
  if (chat.agentId && next.agents[chat.agentId]) chat.box = next.agents[chat.agentId].boxId || chat.box;
  // One that cannot be brought up to date is read again (page-store.ts).
  if (got.flight && storeInstallFlight(store, got.flight) === "again") sliceSoon("state");
}
/** What waits on the person (page-store.ts): installed unless a later read is held; one from before a gap is read again. */
function installAttention(got) {
  var how = storeInstallAttention(store, got);
  if (how === "again") sliceSoon("attention");
  if (how !== "installed") return;
  var clock = storeRead(store, "noticeRetirement");
  if (clock.timer !== undefined) { clearTimeout(clock.timer); delete clock.timer; }
  if (got.retireInMs > 0) clock.timer = setTimeout(function () { sliceSoon("attention"); }, Math.min(got.retireInMs + 1000, 2147483000));
}
// Reconcile the list with newer events by id (page-store.ts).
function installTasks(got) {
  var how = storeInstallTasks(store, got);
  if (how === "again") sliceSoon("tasks");
  if (how === "installed") { taskListInstalled(); }
}
function installBoxes(got) { boxes.list = got[0].boxes || []; boxes.own = got[0].own || ""; settings.setup = got[1];
  boxes.personal = settings.setup?.edition === "organisation" ? got[2] : {};
  if (next.view === "auto") invalidateAuto(); }

/** Reads one list and installs the answer, unless a newer one for it is already held. */
function sliceRead(name) {
  var asked = storeAsk(store, name), take = function (install) { return function (got) { if (storeTake(store, name, asked)) install(got); }; };
  if (name === "state") return getJson("/api/state").then(take(installState));
  if (name === "attention") return getJson("/api/attention").then(take(installAttention));
  if (name === "tasks") return getJson("/api/tasks/list?records=user&limit=100").then(take(installTasks));
  // A refused optional read must not prevent the rest of the page from drawing.
  var machines = getJson("/api/boxes?lang={{@locale}}").then(function (got) { return got; }, function () { return { boxes: [], own: "" }; });
  var setup = getJson("/api/setup").catch(function () { return settings.setup; });
  var personal = getJson("/api/personal-boxes/panel").catch(function () { return boxes.personal; });
  return Promise.all([machines, setup, personal]).then(take(installBoxes));
}

/**
 * One list read again soon after an event that may have changed it: once for a burst of events, and never two reads of it
 * at a time. A read is true at its position; an event after it marks the list again (page-store.ts), and it is read once more.
 */
function sliceSoon(name) {
  var slice = storeRead(store, name);
  if (slice.timer) return; // keep the first deadline even on a busy stream
  slice.timer = setTimeout(function () {
    slice.timer = null;
    if (slice.loading) { slice.again = true; return; }
    slice.loading = true;
    var read = false;
    sliceRead(name).then(function () {
      read = true;
      render();
      if (name === "tasks" && next.records === "system" && next.view === "work") loadSystemWork(); // what was stopped from its panel leaves this list too
    }, failed).finally(function () { slice.loading = false; if (slice.again || (read && storeListStale(store, name))) { slice.again = false; sliceSoon(name); } });
  }, 400);
}

/**
 * The lists an event can have changed. Who is here, what waits on the person and the cards are marked by the store
 * (page-store.ts storeEventLists); work is read by id; the sandboxes are read only when a sandbox moved. Nothing an
 * agent does reads all of them.
 */
function pageEventSlices(event, held) {
  var kind = event && event.type, lists = (held && held.lists) || [];
  if (kind === "box_status" || kind === "activation_progress") return ["boxes"].concat(lists);
  return lists;
}

/** Everything read again: at the start, after the person did something, and when the stream cannot say what it missed. */
function refresh() {
  if (next.loading) { next.refreshAgain = true; return Promise.resolve(); }
  next.loading = true;
  if (settings.me) rereadRole(); // a role changed by an admin reaches this page with everything else (INV-2047)
  var first = Object.keys(next.agents).length === 0;
  return Promise.all(["boxes", "state", "attention", "tasks"].map(sliceRead)).then(function () {
    render();
    if (next.records === "system" && next.view === "work") loadSystemWork(); // what was stopped from its panel leaves this list too
    // Work opened from a link was drawn before anybody's name was known.
    if (first && panel.task) renderPanel();
  }, failed).finally(function () {
    next.loading = false;
    if (next.refreshAgain) { next.refreshAgain = false; refreshSoon(); }
  });
}

var refreshTimer = 0, dueTimer = 0;
function refreshSoon() { clearTimeout(refreshTimer); refreshTimer = setTimeout(refresh, 400); }

/** Work put off comes back to "needs you" when its time is up (INV-2398): no event says so, so the page reads again then. */
function comeBackWhenDue() {
  var waits = taskRows().map(function (row) { return Date.parse(row.snoozeUntil || "") - Date.now(); }).filter(function (ms) { return ms > 0; });
  clearTimeout(dueTimer);
  if (waits.length) dueTimer = setTimeout(function () { readAgain(["attention", "state"]); }, Math.min(Math.min.apply(null, waits) + 1000, 2147483000));
}

function writeViewAddress(view, pane, href) {
  var url = new URL(href || location.href, location.href), wasSettings = new URLSearchParams(location.search).get("view") === "settings";
  ["token", "agent", "conversation", "task", "view", "pane", "fileBox"].concat(view !== "settings" && url.searchParams.has("skillDraft") ? ["skillDraft", "source", "digest"] : []).forEach(function (key) { url.searchParams.delete(key); });
  if (view !== "usage" && /^#spend(?:[?]|$)/.test(url.hash)) url.hash = "";
  sideForget(url); if (view !== "chat") url.searchParams.set("view", view); if (pane) url.searchParams.set("pane", pane);
  if (url.href === location.href) return;
  if (wasSettings || view === "settings") history.pushState(null, "", url);
  else history.replaceState(history.state, "", url);
}
function readViewAddress() {
  var params = new URLSearchParams(location.search), view = params.get("view");
  if (view === "usage" && typeof readSpendBookmark === "function") readSpendBookmark();
  selectView(["work", "inbox", "search", "settings", "auto", "files", "boxes", "system", "usage", "health"].includes(view) ? view : (typeof readSpendBookmark === "function" && readSpendBookmark()) || "chat", params.get("pane"));
  if (next.view !== "chat" || params.has("agent")) document.body.dataset.open = "1";
  else delete document.body.dataset.open;
}
function selectView(view, pane, beside) {
  if (next.view !== view && !beside && typeof panel !== "undefined" && panel.taskId) closePanel();
  if (settings.pane && (view !== "settings" || pane !== settings.pane)) leaveSettingsPane();
  if (view !== "usage" && typeof spend !== "undefined") { spend.linked = null; spend.summary = null; }
  if (view === "auto" && next.view !== "auto") invalidateAuto();
  if (view !== "chat" && typeof need !== "undefined") need.focusOpen = false;
  if (view === "chat") enterChat(); else next.view = view;
  settings.pane = view === "settings" ? settingsPane(pane) : "";
  if (settings.pane === "audit") invalidateAudit();
  if (settings.pane === "skills" && typeof skillsUi !== "undefined") skillsUi.data = null; // read as it is now, each time it is opened
  if (view === "files" && !workFiles.loading && boxById(workFiles.box)) readWorkFiles(workFiles.box, workFiles.dir);
}
function navigateView(view, pane, href) {
  if ((view === "settings" || view === "system") && typeof next !== "undefined" && !["settings", "system", "usage", "health"].includes(next.view)) settings.returnView = next.view || "chat";
  if (view !== "inbox" && typeof next !== "undefined") next.inboxFocus = "";
  selectView(view, pane);
  document.body.dataset.open = "1"; writeViewAddress(view, settings.pane, ...(href ? [href] : [])); renderOpenedView();
}
function renderOpenedView() {
  if (next.view === "boxes" && typeof boxSet !== "undefined") boxSet.request = null;
  render();
  if (next.view === "boxes") refresh();
}

function nextStart() {
  getJson("/api/me").then(function (got) {
    settings.me = got || {}; draftsRestore(); render(); var alertId = new URLSearchParams(location.search).get("adminAlert"); if (alertId) adminAlertDetail(alertId);
    if (panel.taskId && panel.task) renderPanel();
    if (canDriveAgents()) landSharedTemplate();
  }, function () {});
  document.querySelectorAll("[data-nav]").forEach(function (button) {
    button.addEventListener("click", function () { navigateView(button.dataset.nav); });
  });
  window.addEventListener("popstate", function () { if (sidePop()) return; readViewAddress(); renderOpenedView(); });
  // Clear the view route before chatStart's back handler returns to the agent list.
  $("back").addEventListener("click", function () {
    if (next.view === "chat") return;
    leaveSettingsPane(); writeViewAddress("chat", "");
  });
  $("work-create").addEventListener("click", function () { createWorkDialog(); });
  $("work-find").addEventListener("input", function () { findWork($("work-find").value.trim()); });
  $("work-system").addEventListener("click", function () { showSystemWork(next.records !== "system"); });
  document.querySelectorAll("[data-layout]").forEach(function (button) {
    button.addEventListener("click", function () { next.layout = button.dataset.layout; render(); });
  });
  var linked = new URLSearchParams(location.search).get("task");
  readViewAddress();
  panelStart();
  editsStart(); document.addEventListener("pointerdown", holdPress, true); // next-land-ui.ts
  dockStart();
  composerStart(); // first: its Enter, with the menu open, is not the composer's
  chatStart(); draftsStart(); typingStart();
  threadStart();
  screenStart();
  memberStart();
  if (typeof sideCollapseStart === "function") sideCollapseStart();
  if (typeof settingsShortcutStart === "function") settingsShortcutStart();
  cardsStart(); localStart(); attachStart();
  // Under the desktop app the header is also the window's title bar, and on a Mac its corner holds the window's buttons.
  if (navigator.userAgent.indexOf("Electron") >= 0) {
    document.body.classList.add("electron");
    if (/Macintosh/.test(navigator.userAgent)) document.body.classList.add("electron-mac");
  }
  // What the desktop app calls to show an agent, when a notification about it is pressed.
  window.select = function (agentId) { if (!next.agents[agentId]) return false; openChat(agentId); return true; };
  // A link to one piece of work — from a chat message, a notification — opens it.
  if (linked) openPanel(linked);
  refresh();
  // What changes a row or the inbox arrives as an event; the page re-reads rather than patching.
  streamOpen();
}

/**
 * Keep the event stream open (INV-2853, 04-F6). Show the person when it drops and retry if the browser gave up.
 * Compare each connection's checkpoint with the page's position and refresh on a gap, just as on a host reset.
 */
var stream = { source: null, state: "", tries: 0, timer: 0 };
function streamState(value) {
  stream.state = value;
  var line = $("stream-state");
  if (!line) return;
  line.hidden = value === "connected";
  line.textContent = value === "connected" ? "" : t(value === "offline" ? "ui.next.stream.offline" : "ui.next.stream.reconnecting");
}
function streamOpen() {
  var source = new EventSource("/api/events");
  stream.source = source;
  source.onopen = function () {
    if (stream.source !== source) return;
    if (stream.lostAt) console.info("[sse] reconnected after " + (Date.now() - stream.lostAt) + " ms");
    stream.lostAt = 0; stream.tries = 0; streamState("connected");
  };
  source.onmessage = function (message) {
    var event; try { event = JSON.parse(message.data); } catch (error) { return; }
    pageEvent(event, message.lastEventId);
  };
  // Where the stream stands as this connection begins. Ahead of the page with nothing replayed: events were missed.
  if (source.addEventListener) source.addEventListener("checkpoint", function (message) { if (storeCheckpoint(store, message.lastEventId) === "gap") pageEvent({ type: "reset" }, message.lastEventId); });
  source.onerror = function () {
    if (stream.source !== source) return;
    if (!stream.lostAt) stream.lostAt = Date.now();
    // Still trying by itself (readyState 0), or given up (2): then it is opened again here, a little later each time.
    if (source.readyState !== 2) { streamState("reconnecting"); return; }
    source.close(); streamState("offline");
    stream.tries++;
    clearTimeout(stream.timer);
    stream.timer = setTimeout(streamOpen, Math.min(30000, 1000 * Math.pow(2, stream.tries - 1)));
  };
}

/**
 * One event from the stream, with its position in it. The store takes it first (page-store.ts, INV-2853): an event
 * already applied goes no further, and what the store holds is drawn from the store. The rest are told as before.
 */
function pageEvent(event, id) {
  var kind = event && event.type, held = storeApply(store, event || {}, id);
  if (held.duplicate) return;
  if (kind === "turn_ended" || kind === "turn_failed") journeyTurn(event);
  if (held.flight) {
    renderSide(); // who is working: the dot beside each agent
    // Under a topic of the agent on screen, the line that it is being answered; on a message, that no turn could be started on it.
    if (next.view === "chat" && event.agentId === chat.agentId && (kind === "turn_failed" || (event.conversation || "main") !== chat.conversation)) render();
  }
  if (held.tasks) taskRowsSoon(); // work an event named: its row is read, not the list
  if (held.expired && next.view === "chat" && event.agentId === chat.agentId) render(); // a question lapsed, in whichever of its conversations
  if (held.reset && kind !== "reset") { refreshSoon(); loadCards(); } // the stream is another's (the host restarted) and said so only by its ids
  if (kind === "template_staged") invalidateAgentTemplate(event.agentId);
  // The lists this event can have changed are read again, each on its own; a gap in the stream reads everything.
  // What ended by its id left "Needs you" and its card in the store already: drawn now, not after a read.
  if (held.attention || (held.cards && next.view === "chat")) { render(); if (held.cards) cardsChanged(); }
  if (kind === "reset") { refreshSoon(); loadCards(); } else pageEventSlices(event, held).forEach(function (name) { if (name === "cards") loadCards(); else sliceSoon(name); });
  if (next.view === "files" && (kind === "turn_finished" || kind === "box_status") && workFiles.box === (event.boxId || next.agents[event.agentId]?.boxId)) {
    readWorkFiles(workFiles.box, workFiles.dir); render();
  }
  if ((kind === "task_changed" || kind === "task_execution") && event.taskId) panelChanged(event.taskId);
  chatEvent(event, id); if (typeof besideEvent === "function") besideEvent(event, id); // the conversation in the middle, and the sessions open beside it
  cardsEvent(event);
  boxSetupEvent(event);
  directoryEvent(event); // a computer an activation asked for moved (INV-2220)
  // The system page is a snapshot: what can change it re-reads it while it is the page being looked at.
  if (next.view === "system" && (kind === "turn_failed" || kind === "turn_finished" || kind === "error" || kind === "reset")) loadSystem();
}
`;
