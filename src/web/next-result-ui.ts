/**
 * A finished piece of work, as the person meets it on the rebuilt page (INV-1825).
 *
 * On 2026-11-12 four cards said "Bob delivered a result" at the foot of Bob's main conversation, each
 * with a title, Accept, Request changes and Open, and nothing else. The work had been asked for in
 * Feishu chats, produced by another agent and checked by Bob; what was reported sat in the record
 * where the card did not look. The person was asked to accept something they could not see, from a
 * request they could not place, with three buttons two of which did the same thing.
 *
 * So a card says where the work came from and what was reported, and its three buttons do three
 * things. It stands in the agent's one conversation, wherever the work was asked (INV-1896).
 *
 * Where the agent wrote what it needs of the person (person-ask.ts, INV-1923), that is the card's
 * title, over the delivery in its short form; the fixed line and the reasons from the table are what
 * is shown where it did not. The files open where the card stands, and the look can be put off
 * (next-need-ui.ts). The card stands above the conversation with whatever else waits (next-dock-ui.ts).
 */
import { NOTHING_TO_RUN_REASON } from "../agents/turn-outcome.ts";
import { DELIVERY_BRIEF, DELIVERY_SECTIONS } from "../host/delivery-report.ts";

export const NEXT_RESULT_JS = `
/** The parts of a delivery in their fixed order, and the few shown before anything is opened (delivery-report.ts, INV-1922). */
var REPORT_ORDER = ${JSON.stringify(DELIVERY_SECTIONS)}, REPORT_BRIEF = ${JSON.stringify(DELIVERY_BRIEF)};
/** Markdown as the agent wrote it; raw HTML is off in the renderer, so what is said cannot become markup. */
function rich(text, name) {
  var node = el("div", name);
  if (markdown) node.innerHTML = markdown.render(String(text || "")); else node.textContent = String(text || "");
  node.querySelectorAll("a").forEach(function (link) { link.target = "_blank"; link.rel = "noopener noreferrer"; });
  return node;
}

/** Where a piece of work came from, in a line: who asked, through which door, when. */
function originOf(row) {
  var who = String(row.requester || ""), door = who.split(":")[0].split("-")[0];
  var from = next.agents[who] ? t("ui.next.origin.agent", { name: agentName(who) }) : MSG["ui.next.origin." + door] ? t("ui.next.origin." + door) : t("ui.next.origin.other");
  return from + (row.createdAt ? " · " + agoText(row.createdAt) : "");
}

/** First lines of conversations read by name, for those older than the loaded list (INV-1904). */
var conversationNames = {};
/** The name on a conversation: what was first said in it, else the door it came through. */
function conversationLabel(id) {
  if (!id || id === "main") return t("ui.next.chat.main");
  var row = chat.conversations.concat(chat.topicExtra || []).filter(function (entry) { return entry.id === id; })[0];
  var first = (row && row.firstLine) || conversationNames[id];
  if (first) return clip(first, 40);
  return doorOf(id) ? t("ui.next.chat.anotherAt", { channel: t("ui.next.door." + doorOf(id)) }) : t("ui.next.chat.another");
}
/** Reads one conversation's first line by id, once, and says when it has it. */
function nameConversation(agentId, id, then) {
  if (!agentId || !id || id === "main" || conversationNames[id] !== undefined) return;
  conversationNames[id] = "";
  getJson("/api/conversations?agent=" + encodeURIComponent(agentId) + "&ids=" + encodeURIComponent(id)).then(function (got) {
    var row = (got.conversations || [])[0];
    if (row && row.firstLine) { conversationNames[id] = row.firstLine; then(); }
  }, function () {});
}

/** Why a result waits for the person, one line per reason, saying what their word changes (INV-1904). */
function signOffLines(task) {
  return (task.signOffBecause || []).map(function (reason) {
    var n = reason === "blocks" ? (task.blocks || []).length : 0;
    return el("div", "why", t("ui.next.because." + reason, n ? { n: n } : undefined));
  });
}

/** Something the chat was sent that is not the agent speaking: a notice in LumenBox's own voice, a card, a file. */
function sentRow(entry) {
  var what = entry.what === "card" ? t("ui.next.sent.card." + (MSG["ui.next.sent.card." + entry.card] ? entry.card : "task")) : t("ui.next.sent." + entry.what);
  var row = el("div", "sent"), label = el("div", "why", t("ui.next.sent.label", { what: what, when: agoText(entry.at) }));
  row.appendChild(label);
  if (entry.what === "text") row.appendChild(rich(entry.text, "report"));
  else if (entry.text || entry.name) row.appendChild(el("div", "", entry.name || clip(entry.text, 160)));
  return row;
}

/** Whether the newest thing in the thread is the person's own request: then what runs now is theirs to watch. */
function ownTurn() {
  if ((chat.unread || []).some(function (entry) { return entry.sending; })) return true; // just sent here, and not in the record yet (INV-2367)
  for (var i = chat.entries.length - 1; i >= 0; i--) {
    var entry = chat.entries[i];
    if (entry.kind === "background") return false;
    if (entry.kind === "text" && entry.role === "user") return true;
  }
  return true; // nothing said yet: whatever starts here was started from here
}

/** Feedback is a message in the current conversation, independent of any draft, choice or approval. */
function planFeedback(card, todos) {
  var target = chatTarget(), version = JSON.stringify(todos), key = "plan:" + target;
  var form = store.ui.forms[key], edit = el("button", "act", t("ui.next.plan.edit"));
  edit.type = "button";
  if (!form) {
    edit.addEventListener("click", function () {
      store.ui.forms[key] = { text: "", version: version };
      edit.remove(); planFeedback(card, todos);
      card.querySelector("textarea").focus();
    });
    card.appendChild(edit);
    return;
  }
  var field = el("textarea"), send = el("button", "act-primary", t("ui.next.plan.submit")), cancel = el("button", "act", t("ui.next.act.cancel"));
  field.placeholder = t("ui.next.panel.changesPlaceholder"); field.value = form.text;
  field.dataset.editKey = key; field.disabled = cancel.disabled = !!form.pending;
  function update() { send.disabled = !!form.pending || !form.text.trim() || version !== form.version; }
  if (form.version !== version) card.appendChild(el("p", "why", t("ui.next.plan.changed")));
  field.addEventListener("input", function () { form.text = field.value; form.version = version; delete form.messageId; update(); });
  cancel.addEventListener("click", function () { if (!form.pending) { delete store.ui.forms[key]; render(); } });
  send.addEventListener("click", async function () {
    function current() {
      return next.view === "chat" && !watchOnly() && chatTarget() === target &&
        store.ui.forms[key] === form && JSON.stringify(chat.plan && chat.plan.todos) === version && planIsMine();
    }
    if (send.disabled || form.pending || !current()) return;
    field.disabled = cancel.disabled = send.disabled = form.pending = true;
    var agent = chat.agentId, conversation = chat.conversation;
    try {
      if (!await composerCanSend(agent) || !current()) return;
      var text = t("ui.next.plan.feedback", { text: form.text.trim() });
      var messageId = form.messageId || (form.messageId = newMessageId());
      var body = { agent: agent, conversation: conversation, messageId: messageId, text: text };
      var model = modelReadiness.picks.get(target);
      if (model) body.chatModel = model;
      var accepted = await postJson("/api/prompt", body);
      delete store.ui.forms[key];
      noteSent(agent, conversation, messageId, text, null, accepted && accepted.at);
      if (chatTarget() === target) loadThread();
    } catch (error) { failed(error); }
    finally { form.pending = false; render(); }
  });
  update(); card.appendChild(field); card.appendChild(send); card.appendChild(cancel);
}

/**
 * A request here that was interrupted, with something on record about this interruption in particular — who did not
 * finish, why, who could not be told (work-attention.ts \`interruptionSaid\`): the same kind of line a failed turn gets,
 * the page's own words and the host's sentence under them as it was written. Read from the progress answer the thread
 * already has; while a turn runs it is that turn's line that speaks.
 *
 * A request that waits on a fork's report nobody is coming to read (\`unread\`, INV-3603) is shown here too, with the two
 * things there are to do: go on — the person's word, sent as they would type it, which opens the turn that reads the
 * report — or stop, where a piece of work is stopped: its panel. Neither is a new way of doing either.
 */
function interruptedLine() {
  var attention = chat.plan && chat.plan.attention;
  if (!attention || attention.status !== "waiting" || attention.wait !== "interrupted" || !attention.said) return null;
  // Older records do not say whether this was a redundant notification. Claim neither failure nor success.
  if (!attention.unread?.length && attention.said === ${JSON.stringify(NOTHING_TO_RUN_REASON)}) {
    var note = el("div", "receipt", t("ui.work.noStart"));
    if (note.dataset) note.dataset.interrupted = "1";
    return note;
  }
  var line = el("div", "status-fail"), said = el("div", "receipt"), detail = el("details", "fold");
  if (line.dataset) line.dataset.interrupted = "1";
  var unread = attention.unread && attention.unread.length;
  said.appendChild(el("span", "mark-off", "!")); said.appendChild(el("span", "what-said", t(unread ? "ui.work.unreadReport" : "ui.work.interrupted")));
  detail.appendChild(el("summary", "", t("ui.next.chat.ended.detail"))); detail.appendChild(el("pre", "card-code", attention.said));
  detail.open = true;
  line.appendChild(said); line.appendChild(detail);
  if (unread && !watchOnly()) line.appendChild(unreadReportActs(attention));
  return line;
}

function unreadReportActs(attention) {
  var acts = el("div", "acts"), go = el("button", "act-primary", t("ui.work.unreadReport.continue"));
  go.type = "button"; if (go.dataset) go.dataset.unreadContinue = "1";
  go.addEventListener("click", function () {
    var key = chatTarget();
    // Their own draft is theirs: with one in the box, it is left as it is and they send what they wrote.
    if (chatDraft(key).trim()) { $("composer-text").focus(); return; }
    go.disabled = true; setChatDraft(key, t("ui.work.unreadReport.continue")); sendMessage(false);
  });
  acts.appendChild(go);
  if (attention.taskId) {
    var stop = el("button", "act", t("ui.work.unreadReport.stop"));
    stop.type = "button"; if (stop.dataset) stop.dataset.unreadStop = "1";
    stop.addEventListener("click", function () { openPanel(attention.taskId); });
    acts.appendChild(stop);
  }
  return acts;
}

/** Whether the plan on record was made for something the person asked: its newest SetTodos is in their request, not behind a fold of other work. */
function planIsMine() {
  for (var i = chat.entries.length - 1; i >= 0; i--) {
    var entry = chat.entries[i];
    if (entry.kind === "background") return false;
    if (entry.kind === "tools" && (entry.tools || []).some(function (tool) { return tool.name === "SetTodos"; })) return true;
  }
  return false;
}

/** Work nobody asked for in this conversation, as one line: how much there was, and the way into it. */
function backgroundRow(entry, conversation) {
  var box = el("details", "fold"), body = el("ul"), when = entry.to || entry.from;
  if (box.dataset) box.dataset.span = entry.first + "-" + entry.last; // which stretch of the record it folds: how a request that landed in it is found (next-delegate-ui.ts)
  box.appendChild(el("summary", "", t("ui.next.chat.background", { turns: tCount("ui.next.diag.turns", entry.turns), steps: tCount("ui.next.chat.steps", entry.steps) }) + (when ? " · " + agoText(when) : "")));
  box.appendChild(el("div", "why", t("ui.next.chat.backgroundWhy")));
  box.appendChild(body);
  box.addEventListener("toggle", function () {
    if (!box.open || box.dataset.read) return;
    box.dataset.read = "1";
    getJson("/api/transcript?agent=" + encodeURIComponent(chat.agentId) + "&conversation=" + encodeURIComponent(conversation || chat.conversation) + "&span=" + entry.first + "-" + entry.last).then(function (got) {
      if (got.more) body.appendChild(el("li", "why", t("ui.next.chat.backgroundMore", { n: got.more })));
      (got.entries || []).forEach(function (row) {
        var line = el("li");
        if (row.kind === "tools") line.appendChild(el("span", "why", (row.tools || []).map(function (tool) { return tool.name; }).join(" · ")));
        else if (row.kind === "peer") (row.messages || []).forEach(function (message) { line.appendChild(el("b", "", message.from)); line.appendChild(el("span", "", " " + clip(message.text, 200))); });
        else if (row.kind === "trigger") line.appendChild(el("span", "why", clip(row.text, 200)));
        else if (row.text) line.appendChild(el("span", "", clip(row.text, 300)));
        if (line.childNodes.length) body.appendChild(line);
      });
    }, failed);
  });
  return box;
}

/** How a turn ended when the agent did not end it. The sentence is the host's; the stored English stays behind the line. */
function statusRow(entry) {
  // Stopped (INV-2421) is a settled line like a consent's: what happened · who · when. The text is the host's note to the agent.
  if (entry.what === "stopped") {
    var line = el("div", "receipt");
    line.appendChild(el("span", "mark-off", "■")); line.appendChild(el("span", "what", t("ui.next.chat.ended.stopped")));
    line.appendChild(el("span", "why", t("ui.next.consent.you") + (entry.at ? " · " + agoText(entry.at) : "")));
    return line;
  }
  // A failed turn (INV-2824) is the same kind of line, not a fold that hides the sentence and not something the agent said.
  if (entry.what === "connection" || entry.what === "failed" || entry.what === "empty") {
    var fail = el("div", "status-fail");
    var said = el("div", "receipt");
    said.appendChild(el("span", "mark-off", entry.what === "connection" ? "⊘" : "!"));
    said.appendChild(el("span", "what-said", t("ui.next.chat.ended." + entry.what)));
    if (entry.at) said.appendChild(el("span", "why", agoText(entry.at)));
    fail.appendChild(said);
    var nl = String.fromCharCode(10);
    var raw = String(entry.text || "").split(nl).slice(1).join(nl).trim();
    if (entry.what === "failed" && String(entry.text).startsWith("This turn did not finish (auth).")) {
      said.appendChild(el("span", "why", t("ui.next.chat.ended.auth")));
    }
    if (raw) {
      var detail = el("details", "fold");
      detail.appendChild(el("summary", "", t("ui.next.chat.ended.detail")));
      detail.appendChild(el("pre", "card-code", raw));
      fail.appendChild(detail);
    }
    return fail;
  }
  var box = el("details", "fold");
  box.appendChild(el("summary", "", t("ui.next.chat.ended." + entry.what)));
  box.appendChild(rich(entry.text, "report"));
  return box;
}

/** What is older than what is drawn: asked for, it is read, in the conversation or the open topic it stands in. */
function earlierRow(entry, conversation) {
  var more = el("button", "elsewhere", t("ui.next.chat.earlier", { n: entry.skipped }));
  more.addEventListener("click", function () {
    if (typeof chatOlder === "function") chatOlder(); // in a topic as in the conversation
    if (conversation && conversation !== chat.conversation) { openTopic(conversation, false, ((chat.topics[conversation] || {}).tail || 400) * 4); return; }
    // The same conversation, read further back: what is shown stays, and so does the place in it (INV-3544).
    more.disabled = true;
    chat.tail = (chat.tail || 400) * 4; loadThread();
  });
  return more;
}

/** Everything the person asked in this conversation, newest first: the way back to a request among everything else. */
function askedList() {
  var asked = chat.entries.map(function (entry, index) { return { entry: entry, index: index }; }).filter(function (row) { return row.entry.kind === "text" && row.entry.role === "user"; });
  if (asked.length < 3) return null;
  var box = el("details", "fold"), list = el("ul");
  box.appendChild(el("summary", "", t("ui.next.chat.yours", { n: asked.length })));
  asked.reverse().forEach(function (row) {
    var line = el("li"), go = el("button", "elsewhere", clip(row.entry.text, 80));
    var key = entryKey(row.entry); // the message itself, wherever a longer read has put it (04-F7)
    go.addEventListener("click", function () {
      var node = Array.prototype.slice.call(document.querySelectorAll("[data-entry-key]")).filter(function (one) { return one.dataset.entryKey === key; })[0];
      if (!node) return;
      node.scrollIntoView({ block: "center" }); if (typeof chatStay === "function") chatStay();
    });
    if (row.entry.at) line.appendChild(el("span", "why", agoText(row.entry.at) + " "));
    line.appendChild(go); list.appendChild(line);
  });
  box.appendChild(list);
  return box;
}

/**
 * What was reported, drawn part by part when it was written as a delivery, else as it was written.
 * What was not done or not verified is always drawn, never behind a fold or a scroll: when the member
 * left it out, the line says so rather than letting silence read as "nothing".
 */
function reportBlock(report, keys) {
  if (!report.parts) return rich(report.note, "report");
  var box = el("div", "parts");
  keys.forEach(function (key) {
    var part = report.parts.filter(function (row) { return row.key === key; })[0];
    if (!part && key !== "limits") return;
    var row = el("div", "part");
    row.dataset.part = key;
    if (key !== "result") row.appendChild(el("b", "", t("ui.next.report." + key)));
    row.appendChild(part ? rich(part.text, "said") : el("div", "why", t("ui.next.report.unstated")));
    box.appendChild(row);
  });
  return box;
}

/**
 * A result waiting for the person, as one card: what to decide, the delivery in its short form, the decision.
 *
 * Where the agent wrote what it needs (person-ask.ts), its action is the title and the delivery says the rest: the
 * request's own sentences are not stacked on the delivery's parts, which tell the same facts, and stand in the work's
 * panel. A result with no delivery to read shows those sentences instead. Where the agent wrote neither, the card is the
 * fixed line, why it waits and the note, as before. What was not done or not verified is on the card in every case, one
 * "Show more" away where the card waits above the box you type in (INV-2422): folded, it is the title and the decision.
 */
function resultCard(row) {
  var card = el("div", "card-plain"), files = row.deliverables || [], report = row.report, maker = agentName(row.assigneeId), ask = row.ask;
  card.dataset.result = row.id;
  card.appendChild(el("div", "card-head", ask ? ask.title : t("ui.next.chat.review")));
  var more = cardMore(card), open = el("button", "elsewhere", row.title + " · " + originOf(row));
  if (!ask) signOffLines(row).forEach(function (line) { more.appendChild(line); });
  // Which work this is, and the way into everything the card leaves out: the work's panel.
  open.addEventListener("click", function () { openPanel(row.id); });
  more.appendChild(open);
  if (report && report.parts) more.appendChild(reportBlock(report, REPORT_BRIEF));
  else {
    if (ask) askBrief(more, ask);
    if (report && report.note) {
      if (!ask) more.appendChild(el("div", "why", t("ui.next.chat.reported", { name: agentName(report.by) || maker, when: agoText(report.at) })));
      more.appendChild(reportBlock(report, REPORT_BRIEF));
    }
  }
  embedInto(more, row);
  if (files.length === 0 && !(report && (report.note || report.parts)) && !ask) more.appendChild(el("div", "why", t("ui.next.chat.noReport")));
  resultActs(card, row, true);
  return card;
}

/**
 * Confirm, send back with a note, put off, each saying in its title what follows; the inbox row also has the details, which
 * the card reaches through the work's name. The card and the inbox row draw them from here (INV-2189). \`box\` carries
 * data-result, which is how sending back finds its field again.
 */
function resultActs(box, row, card) {
  var acts = el("div", "acts"), maker = agentName(row.assigneeId);
  var accept = el("button", "act-primary", t("ui.next.act.accept")), changes = el("button", "act", t("ui.next.act.changes")), open = el("button", "act", t("ui.next.act.details"));
  accept.title = t("ui.next.need.title.accept"); changes.title = t("ui.next.need.title.changes", { name: maker });
  box.dataset.result = row.id;
  accept.addEventListener("click", function () {
    postJson("/api/tasks/update", { id: row.id, status: "done" }).then(function () { toast(t("ui.next.done.accepted")); readAgain(["attention", "state"], row.id); }, failed);
  });
  open.addEventListener("click", function () { openPanel(row.id); });
  if (chat.changing === row.id) {
    // Said here, beside what it is about; the page's own redraw keeps what is being typed.
    var input = el("textarea"), send = el("button", "act-primary", t("ui.next.act.send")), back = el("button", "act", t("ui.next.act.cancel"));
    input.placeholder = t("ui.next.panel.changesPlaceholder"); input.dataset.editKey = "result:" + row.id + ":changes";
    send.addEventListener("click", function () {
      if (!input.value.trim()) return;
      postJson("/api/tasks/update", { id: row.id, status: "doing", note: input.value.trim() }).then(function () {
        chat.changing = ""; laterClose(row.id); toast(t("ui.next.done.sent", { name: maker })); readAgain(["attention", "state"], row.id);
      }, failed);
    });
    back.addEventListener("click", function () { chat.changing = ""; render(); });
    box.appendChild(input); acts.appendChild(send); acts.appendChild(back); box.appendChild(acts);
    return;
  }
  changes.addEventListener("click", function () { chat.changing = row.id; render(); var field = document.querySelector("[data-result='" + row.id + "'] textarea"); if (field) field.focus(); });
  if (row.mayAccept !== false) acts.appendChild(accept); // only for whom the press would be taken (INV-2941)
  acts.appendChild(changes); if (!card) acts.appendChild(open);
  acts.appendChild(laterButton(row.id, refreshSoon)); box.appendChild(acts);
}
`;
