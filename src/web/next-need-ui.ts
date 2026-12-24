/**
 * Work that waits on the person, as the card they meet in the conversation (INV-1923).
 *
 * The card used to be assembled from a table: one sentence per category of reason and the same
 * buttons whatever was in the way. Now the agent that asks writes it (person-ask.ts). What the card
 * shows first is what there is to decide: the action as its title and the buttons (INV-2422). The
 * agent's sentences, as one running paragraph, and what it did not verify, set apart, are one "Show
 * more" away: it has just said them in the thread. The names the agent wrote its sentences under are
 * its writing format, not reading matter: the labelled breakdown is in the work's panel. Where the
 * agent wrote nothing, its note or the fixed sentence is what is shown, as before.
 *
 * The buttons follow what is in the way (next-logic-ui.ts `nextNeedOf`), not the category: something
 * only the person can do elsewhere is "Done"; a go-ahead is the two outcomes
 * the agent named, else approve and refuse; a result to look at keeps confirm and send back
 * (next-result-ui.ts). A press is the person's word written on the work it answers, so it need not
 * say again what it is about: the host tells
 * the agent and starts its turn (person-word.ts), and the card becomes one line (next-dock-ui.ts).
 * It changes no permission. Every family can be put off to one of a few ready times. Each button says in its
 * title what follows; there is no paragraph under them explaining the buttons: a button that needs one is misnamed.
 *
 * What was handed over is one row of names, one per file: each opens where the card stands (next-delivered-ui.ts).
 */
import { ASK_SENTENCES, askProse } from "../host/person-ask.ts";

export const NEXT_NEED_JS = `
var ASK_ORDER = ${JSON.stringify(ASK_SENTENCES)};
/** refusing: the request being refused, while a reason may be typed; previews: files opened on a card; page, replying, open and focusOpen: next-dock-ui.ts / next-focus-ui.ts. */
var need = { refusing: "", previews: {}, page: {}, replying: "", open: "", focusOpen: false };
${askProse.toString()}

/** Whether the person put this work off: nothing asks about it again until then. */
function putOff(row) { return Date.parse(row.snoozeUntil || "") > Date.now(); }

/** The agent's sentences under the names it wrote them with, in the fixed order: the breakdown the work's panel shows. */
function askBlock(ask) {
  var box = el("div", "parts");
  ASK_ORDER.forEach(function (key) {
    var said = (ask.said || []).filter(function (row) { return row.key === key; })[0];
    if (!said) return;
    var row = el("div", "part");
    row.dataset.part = key;
    row.appendChild(el("b", "", t("ui.next.ask." + key)));
    row.appendChild(rich(said.text, "said"));
    box.appendChild(row);
  });
  return box;
}

/** The same sentences as a person reads them on the card: one running paragraph, and apart from it what the agent did not verify. */
function askBrief(box, ask) {
  var prose = askProse(ask);
  if (prose.text) box.appendChild(rich(prose.text, "said"));
  if (prose.yours) {
    var yours = el("div", "yours");
    yours.appendChild(el("b", "", t("ui.next.ask.unverified")));
    yours.appendChild(rich(prose.yours, "said"));
    box.appendChild(yours);
  }
}

/** A file that was handed over, as its name: pressed, its kept copy opens under the row (next-delivered-ui.ts), whatever its kind. */
function fileRow(taskId, file, under) {
  var row = el("button", "chip-file", file.name);
  row.setAttribute("aria-expanded", String(!!need.previews[taskId + "/" + file.id]));
  row.addEventListener("click", function () { toggleDelivered(row, under, taskId, file); });
  return row;
}

/**
 * What the card carries beside the words, in one row: the files handed over by name, and the conclusion of a check of
 * the result. The evidence named and the files past the first few are in the work's panel.
 */
function embedInto(card, row) {
  // One chip per file, its newest delivery: the versions are in the work's panel (INV-2740).
  var files = deliveredFiles(row.deliverables || [], [], DELIVERED_WORK).files.map(function (file) { return file.newest; }), checked = row.reading && row.reading.checks && row.reading.checks.result;
  var told = checked && checked !== "notChecked";
  if (files.length === 0 && !told) return;
  var under = el("div", "embeds"), strip = el("div", "chips");
  under.appendChild(strip);
  files.slice(0, 4).forEach(function (file) { strip.appendChild(fileRow(row.id, file, under)); });
  if (files.length > 4) strip.appendChild(el("span", "why", t("ui.next.chat.moreFiles", { n: files.length - 4 })));
  if (told) strip.appendChild(el("span", "why", t("ui.next.need.check." + checked)));
  // Opened before this redraw: it stays open, the same node, so a recording keeps its place.
  files.slice(0, 4).forEach(function (file) { if (need.previews[row.id + "/" + file.id]) under.appendChild(need.previews[row.id + "/" + file.id]); });
  card.appendChild(under);
}

/**
 * Puts a request off until the time pressed, once: the times wait while it is on its way and are back if it is refused. Which
 * times are open, and that one was pressed, are the store's (INV-3549): the page draws the buttons again whenever something arrives.
 */
function putOffUntil(taskId, time, done) {
  var sending = "sending:later:" + taskId, until = new Date(time.at).toLocaleString([], { weekday: "short", hour: "2-digit", minute: "2-digit" });
  if (store.ui.forms[sending]) return;
  store.ui.forms[sending] = true;
  postJson("/api/tasks/update", { id: taskId, snoozeUntil: time.at }).then(function () {
    delete store.ui.forms[sending]; laterClose(taskId);
    toast(t("ui.next.done.snoozed", { when: until })); done();
  }, function (error) {
    delete store.ui.forms[sending]; render(); if (panel.taskId === taskId) renderPanel();
    failed(error);
  });
}

/** The times of a request that was put off, or answered another way, are not open on what it asks next. */
function laterClose(taskId) { delete store.ui.forms["later:" + taskId]; delete store.ui.forms["more:later:" + taskId]; }

/** A button for each ready time, into \`into\`: pressed, all of them wait for the answer. */
function laterTimes(into, taskId, cls, role, done) {
  var all = nextLaterTimes(new Date()).map(function (time) {
    var when = el("button", cls, t("ui.next.later." + time.key));
    when.type = "button"; when.disabled = !!store.ui.forms["sending:later:" + taskId];
    if (role) when.setAttribute("role", role);
    when.addEventListener("click", function () { all.forEach(function (one) { one.disabled = true; }); putOffUntil(taskId, time, done); });
    into.appendChild(when);
    return when;
  });
}

/** "Remind me later", as a few ready times: pressed, it becomes the choice, which says the card comes back then. */
function laterButton(taskId, done) {
  var key = "later:" + taskId, later = el("button", "act", t("ui.next.act.snooze"));
  var choice = function () {
    var pick = el("span", "acts");
    pick.appendChild(el("span", "why", t("ui.next.later.lead")));
    laterTimes(pick, taskId, "act", "", done);
    return pick;
  };
  if (store.ui.forms[key]) return choice();
  later.title = t("ui.next.need.title.later");
  later.addEventListener("click", function () { store.ui.forms[key] = true; later.replaceWith(choice()); });
  return later;
}

/**
 * The person's word on a piece of work, written on the work it answers: the host tells the agent in the conversation the
 * work belongs to and starts its turn, and the card is one line from then on (person-word.ts).
 */
function sayNeed(row, text, attachments, choiceId) {
  var name = agentName(row.assigneeId), body = { id: row.id, note: text };
  // A pressed option names the question it was offered for, so a card left open cannot answer a later question (choiceOf in task-meaning.ts).
  if (choiceId) body.choiceId = choiceId;
  // Files chosen for the reply go with it: uploaded to this conversation, named by id (INV-2492).
  if (attachments && attachments.length) Object.assign(body, { attachments: attachments, conversation: chat.conversation });
  return postJson("/api/tasks/update", body).then(function () {
    need.refusing = ""; laterClose(row.id);
    toast(t("ui.next.done.sent", { name: name })); render(); if (panel.taskId === row.id) loadPanel(); readAgain(["attention", "state"], row.id);
  });
}

/** What the agent wrote when it asked, as the board keeps it with the request: never the newest line, which may be anybody's (INV-3422). */
function askedNote(row) { return (row.choice && row.choice.note) || (row.wait && !row.wait.left && row.wait.note) || ""; }

/**
 * Fills a box with what is asked on a piece of work and the buttons that answer it: the agent's own
 * sentences where it wrote them, else what it noted, or the fixed sentence where it noted nothing. Used by the card
 * in the conversation and by the work panel, so the two cannot say different things: the card (not listed) shows the
 * running paragraph, the panel the same sentences under their names.
 */
function needInto(box, row, listed) {
  var ask = row.ask, asked = askedNote(row);
  // Answered, and the agent has not moved yet: the one line it became, in place of the request and its buttons.
  if (row.receipt && row.status === "blocked") { box.appendChild(receiptLine(row)); return; }
  // On the card all of it is "more": the title says what to do, and the agent has just said the rest in the thread (INV-2422).
  var words = listed ? box : cardMore(box);
  if (ask && listed) box.appendChild(askBlock(ask));
  else if (ask) askBrief(words, ask);
  else words.appendChild(asked ? rich(asked, "report") : el("div", "why", t("ui.wr.reason.needs")));
  if (!listed) embedInto(words, row); // the panel lists what was handed over under its own heading
  needActs(box, row, !listed); // Reply is the card's in the conversation, where the box it fills is
}

/**
 * The buttons that answer what is asked, each saying in its title what follows. The card, the work's panel and the inbox
 * row all draw them from here (INV-2189), so a decision looks and works the same wherever it is met.
 */
function needActs(box, row, reply) {
  var family = nextNeedOf(row), name = agentName(row.assigneeId), acts = el("div", "acts");
  var options = (row.choice && row.choice.options) || (row.wait && row.wait.options) || [];
  // A request put to somebody else is theirs to answer and to put off (INV-3422): here it is read, and spoken to in the conversation.
  if (row.status === "blocked" && row.mayAnswer === false) {
    // Asked of a name no member holds (INV-3434): nobody answers it, and an Admin is the one who can take it off the list.
    box.appendChild(el("div", "why", t(row.mayClose ? "ui.next.need.nobodys" : "ui.next.need.notYours")));
    if (!row.mayClose) return;
    var close = el("button", "act", t("ui.next.need.closeNobodys"));
    close.type = "button";
    close.addEventListener("click", function () {
      close.disabled = true;
      postJson("/api/tasks/update", { id: row.id, status: "dropped" }).then(function () { if (panel.taskId === row.id) loadPanel(); readAgain(["attention", "state"], row.id); }, function (error) { close.disabled = false; failed(error); });
    });
    acts.appendChild(close); box.appendChild(acts);
    return;
  }
  if (need.refusing === row.id) {
    // Refusing may carry a sentence of why, which the agent reads with the refusal; it is not required.
    var why = el("input"), no = el("button", "act-danger", options[1] || t("ui.next.act.deny")), back = el("button", "act", t("ui.next.act.cancel"));
    why.placeholder = t("ui.next.need.whyNot"); why.dataset.editKey = "need:" + row.id + ":why";
    no.addEventListener("click", function () {
      var reason = why.value.trim();
      sayNeed(row, (options[1] || t("ui.next.act.deny")) + (reason ? t("ui.next.need.say.reason", { reason: reason }) : "")).catch(failed);
    });
    back.addEventListener("click", function () { need.refusing = ""; render(); if (panel.taskId === row.id) renderPanel(); });
    box.appendChild(why); acts.appendChild(no); acts.appendChild(back); box.appendChild(acts);
    return;
  }
  // No "Skip": to have the agent go on without it, say so in the conversation; to set it aside quietly, "Remind me later" (INV-2491).
  if (family === "act" || family === "tell") {
    if (family === "act") {
      var did = el("button", "act-primary", t("ui.next.need.done"));
      did.title = t("ui.next.need.title.done", { name: name });
      did.addEventListener("click", function () { sayNeed(row, t("ui.next.need.say.done")).catch(failed); });
      acts.appendChild(did);
    } else if (reply) acts.appendChild(replyBelow(row)); // asked for words, you reply, as in any chat: no "Done" (INV-2384)
  } else if (family === "release") {
    // The two outcomes in the agent's words where it named them ("Send it", "Don't send"); secondary split button folds Remind me later (INV-2546).
    var yes = el("button", "act-primary", options[0] || t("ui.next.act.approve"));
    var split = el("span", "split-act"), refuse = el("button", "act", options[1] || t("ui.next.act.deny"));
    var caret = el("button", "act", "▾"), menu = el("div", "split-menu");
    if (refuse.classList && refuse.classList.add) refuse.classList.add("split-main");
    if (caret.classList && caret.classList.add) caret.classList.add("split-caret");
    yes.title = t("ui.next.need.title.yes", { name: name }); refuse.title = t("ui.next.need.title.no", { name: name });
    refuse.type = "button"; caret.type = "button";
    caret.setAttribute("aria-label", t("ui.next.need.moreActions"));
    yes.addEventListener("click", function () { sayNeed(row, options[0] || t("ui.next.act.approve")).catch(failed); });
    refuse.addEventListener("click", function () { need.refusing = row.id; render(); if (panel.taskId === row.id) renderPanel(); });
    var moreKey = "more:later:" + row.id, fill = function () {
      laterTimes(menu, row.id, "", "menuitem", function () { if (panel.taskId === row.id) loadPanel(); readAgain(["attention", "state"], row.id); });
    };
    if (store.ui.forms[moreKey]) fill();
    wireSplitMenu(caret, menu, !!store.ui.forms[moreKey], function (open) {
      if (open) store.ui.forms[moreKey] = true; else delete store.ui.forms[moreKey];
      if (open && !menu.childNodes.length) fill();
    });
    split.appendChild(refuse); split.appendChild(caret); split.appendChild(menu);
    acts.appendChild(yes); acts.appendChild(split);
  } else {
    options.forEach(function (option) {
      var pick = el("button", "act", option);
      pick.addEventListener("click", function () { sayNeed(row, option, undefined, row.choice && row.choice.id).catch(failed); });
      acts.appendChild(pick);
    });
  }
  if (reply && family !== "tell") {
    // Answered in words: Reply marks the box below as an answer to this card, as a quoted reply does in any chat (INV-2379).
    var answer = el("button", "act", t("ui.next.need.reply"));
    answer.title = t("ui.next.need.title.reply");
    answer.addEventListener("click", function () { replyOn(row); });
    acts.appendChild(answer);
  }
  // Away from its conversation a request for words had only "Remind me later" (INV-3249): it can be answered where it was
  // asked, or ended when the answer no longer matters, and one left for days says for how long.
  if (!reply && (family === "tell" || !acts.childNodes.length) && family !== "release") {
    var go = el("button", "act-primary", t("ui.next.need.answerThere"));
    go.dataset.needWay = "answer";
    go.addEventListener("click", function () { if (typeof closePanel === "function") closePanel(); showConversation(row.assigneeId, row.conversation || "main"); });
    var drop = el("button", "act", t("ui.next.need.notNeeded"));
    drop.dataset.needWay = "drop"; drop.title = t("ui.next.need.title.notNeeded", { name: name });
    drop.addEventListener("click", function () {
      drop.disabled = true;
      postJson("/api/tasks/update", { id: row.id, status: "done" }).then(function () { toast(t("ui.next.done.markedDone")); readAgain(["attention", "state"], row.id); }, function (error) { drop.disabled = false; failed(error); });
    });
    acts.appendChild(go); acts.appendChild(drop);
    var waited = Math.floor((Date.now() - Date.parse(row.updatedAt || "")) / 86400000);
    if (waited >= 3) box.appendChild(el("div", "why", t("ui.next.need.waited", { n: waited })));
  }
  if (family !== "release") acts.appendChild(laterButton(row.id, function () { if (panel.taskId === row.id) loadPanel(); readAgain(["attention", "state"], row.id); }));
  box.appendChild(acts);
}

/**
 * The button a request for words carries in place of "Done" (INV-2384): reply below. What is typed there next is the person's
 * message, and also the answer to the newest request that waits here, of any kind (person-word.ts \`answerTyped\`, INV-2491);
 * pressed, it puts the cursor in the box, and when this is not that newest request marks the box "Replying to" it, so this is
 * the one answered.
 */
function replyBelow(row) {
  var line = el("button", "act-primary", t("ui.next.need.replyBelow"));
  line.title = t("ui.next.need.title.replyBelow");
  line.addEventListener("click", function () {
    if (typeof besideReply === "function" && besideReply(row)) return; // its conversation is on the right: the box there answers it
    var newest = typedAnswers();
    if (newest && newest.id === row.id) { stopReplying(); $("composer-text").focus(); } else replyOn(row);
  });
  return line;
}

/** Work that waits on the person for something other than a look at its result: the request, as a card in the agent's conversation. */
function needCard(row) {
  var card = el("div", "card-need"), ask = row.ask, open = el("button", "elsewhere", row.title);
  card.dataset.need = row.id;
  card.appendChild(el("div", "card-head", ask ? ask.title : t("ui.next.need.head", { name: agentName(row.assigneeId) })));
  // Which work this is about, and the way into it and into everything the card leaves out: the title of the card is the action, not the work.
  open.addEventListener("click", function () { openPanel(row.id); });
  cardMore(card).appendChild(open);
  needInto(card, row);
  return card;
}
`;
