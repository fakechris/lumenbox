/**
 * What a person does in a session read on the right (INV-3533): answers what waits on them there, and in a side chat or timed task's
 * conversation says the next thing. What is said goes to that conversation, never to the one in the middle, and what is
 * half written stays with the conversation it was written for. A background run and a teammate's work are read only.
 */
export const NEXT_BESIDE_SAY_CSS = `
.beside-say { flex: none; display: flex; flex-direction: column; gap: 6px; padding: 10px 12px; border-top: 1px solid var(--border); background: var(--surface); }
.beside-say form { display: flex; align-items: flex-end; gap: 8px; }
.beside-say textarea { flex: 1; min-width: 0; min-height: 38px; max-height: 160px; resize: none; padding: 8px 10px; border: 1px solid var(--border-strong); border-radius: 10px;
  background: var(--bg); color: inherit; font: inherit; }
.beside-say .why { white-space: normal; overflow-wrap: anywhere; }
.beside-say .reply-line { display: flex; align-items: center; gap: 8px; } .beside-say .reply-line .why { flex: 1; min-width: 0; }
`;

export const NEXT_BESIDE_SAY_JS = `
/** What is being written to one conversation on the right: the words, the card they answer, what was sent and is not in the record yet. */
function besideSay(layer) {
  var key = layer.agentId + "/" + layer.conversation;
  return screen2.says[key] || (screen2.says[key] = { text: "", replying: "", sending: false, notice: "", sent: [] });
}
/** Whether something can be said here: in a side chat or a timed task, and from one run's page only once its own record has been read and says the run was done there: a list's row is not enough. */
function besideTalks(layer) {
  return !!layer && layer.agentId === layer.home && (isSideThread(layer.conversation) || layer.conversation.indexOf("routine/") === 0) && (!layer.run || pageReadHas(layer.read) && besideRunHere(layer)) && !watchOnly();
}

/** The record with what was sent from here and is not in it yet. One run's page shows its own record and nothing said since. */
function besideSent(layer) {
  if (layer.run) return layer.entries;
  return withSent(layer.entries, besideSay(layer).sent, layer.agentId, layer.conversation, !!layer.live).entries.map(function (entry) {
    return entry.agentId ? entry : Object.assign({}, entry, { agentId: layer.agentId, conversation: layer.conversation });
  });
}
/** A read landed: what it holds is no longer kept here. */
function besideHeard(layer) {
  var say = besideSay(layer);
  say.sent = withSent(layer.entries, say.sent, layer.agentId, layer.conversation, !!layer.live).sent;
  if (say.pending && !say.sending && layer.entries.some(function (row) { return (row.causedBy || []).includes(say.pending.id); })) {
    if (say.text.trim() === say.pending.text) say.text = "";
    say.pending = null; say.notice = "";
    if (chat.agentId === layer.agentId) loadThread();
  }
}

/** What waits on the person in this conversation and is not already in its thread: its work, then what "Needs you" lists for it. */
function besideWaits(layer) {
  if (layer.run || !pageReadHas(layer.read) || !besideOwn(layer.conversation)) return [];
  var agent = next.agents[layer.agentId], here = function (conversation) { return (conversation || "main") === layer.conversation; };
  var rows = taskRows().filter(function (row) { return row.assigneeId === layer.agentId && here(row.conversation) && waitsOnPerson(row); });
  var held = rows.map(function (row) { return { id: row.id, node: nextNeedOf(row) === "delivery" ? resultCard(row) : needCard(row) }; });
  var asked = {};
  layer.entries.forEach(function (entry) { (entry.tools || []).forEach(function (tool) { if (tool.question && !tool.isError) asked[tool.question.questionId] = true; }); });
  next.mine.forEach(function (item) {
    if (!agent || itemAgent(item) !== layer.agentId || !here(itemConversation(item)) || entryFor(held, item)) return;
    if (item.kind === "question" && item.answer && asked[item.answer.questionId]) return; // drawn where it was asked
    held.push(itemCard(item, agent) || { id: itemEntryId(item), node: inboxRow(item) });
  });
  return held.map(function (one) { return one.node; });
}

/** Reply, pressed on a card drawn on the right: the box there answers that card. False when the card is not one of these. */
function besideReply(row) {
  var layer = besideShown();
  if (!besideTalks(layer) || row.assigneeId !== layer.agentId || (row.conversation || "main") !== layer.conversation) return false;
  besideSay(layer).replying = row.id;
  besideSayDraw();
  var input = $("screen-say").querySelector("textarea"); if (input) input.focus();
  return true;
}

/** The box under a timed task's conversation. Made once per conversation and kept through redraws, so what is being typed is never touched. */
function besideSayDraw() {
  var box = $("screen-say"), layer = besideShown();
  if (!box) return;
  box.hidden = !besideTalks(layer);
  if (box.hidden) { box.replaceChildren(); box.dataset.talk = ""; return; }
  var talk = layer.agentId + "/" + layer.conversation, say = besideSay(layer), name = (next.agents[layer.agentId] || {}).name || "";
  if (box.dataset.talk !== talk) {
    box.dataset.talk = talk;
    var form = el("form"), input = el("textarea"), send = el("button", "act-primary");
    input.rows = 1; input.value = say.text; input.dataset.besideText = "1";
    var size = function () { input.style.height = ""; if (input.value) input.style.height = Math.min(input.scrollHeight + 2, 160) + "px"; };
    input.addEventListener("input", function () { say.text = input.value; say.notice = ""; size(); besideSayState(); });
    input.addEventListener("keydown", function (event) {
      if (event.key !== "Enter" || event.shiftKey || event.isComposing || event.keyCode === 229) return;
      event.preventDefault(); besideSend();
    });
    form.addEventListener("submit", function (event) { event.preventDefault(); besideSend(); });
    form.appendChild(input); form.appendChild(send);
    box.replaceChildren(el("div", "reply-line"), form, el("div", "why"));
    size();
  }
  var text = box.querySelector("textarea");
  if (text.value !== say.text) text.value = say.text; // sent, or drafted from a run's head
  text.placeholder = isSideThread(layer.conversation) ? t("ui.next.msg.sideSay") : t("ui.next.screen.sayTo", { name: name, talk: besideRoutine(layer).name || besideRoutine(layer).slug || "" });
  text.setAttribute("aria-label", text.placeholder);
  besideSayState();
}
/** Whether the button is Stop: it is working here and there is nothing to send (stopShown, next-stop-ui.ts). */
function besideStops(layer) { return !!layer.live && !!layer.live.turnId && !!layer.live.executionId && !besideSay(layer).text.trim(); }
function besideSayState() {
  var box = $("screen-say"), layer = besideShown();
  if (!box || box.hidden || !layer) return;
  var say = besideSay(layer), send = box.querySelector("form > button"), line = box.firstChild, stopping = storeStopping(store, layer.agentId, layer.conversation), stops = besideStops(layer);
  send.type = "submit"; send.disabled = say.sending || (stops ? stopping : !say.text.trim());
  send.textContent = t(say.sending ? "ui.next.chat.sending" : !stops ? "ui.next.act.send" : stopping ? "ui.next.chat.stopping" : "ui.next.chat.stop");
  box.lastChild.textContent = say.notice; box.lastChild.hidden = !say.notice;
  var row = say.replying ? taskRows().filter(function (one) { return one.id === say.replying && waitsOnPerson(one); })[0] : null;
  if (!row) say.replying = "";
  line.hidden = !row; line.replaceChildren();
  if (!row) return;
  var off = el("button", "", "×");
  off.type = "button"; off.setAttribute("aria-label", t("ui.next.need.detach")); off.title = t("ui.next.need.detach");
  off.addEventListener("click", function () { say.replying = ""; besideSayState(); });
  line.appendChild(el("span", "why", t("ui.next.need.replyTo", { title: row.ask ? row.ask.title : row.title }))); line.appendChild(off);
}

/** Sends what is written to the conversation on the right, or stops the turn there when nothing is. */
function besideSend() {
  var layer = besideShown();
  if (!besideTalks(layer)) return Promise.resolve();
  var say = besideSay(layer), written = say.text, text = written.trim(), agentId = layer.agentId, conversation = layer.conversation;
  if (besideStops(layer)) return besideStop(layer);
  if (!text || say.sending) return Promise.resolve();
  var row = say.replying ? taskRows().filter(function (one) { return one.id === say.replying; })[0] : null, messageId = newMessageId();
  var side = isSideThread(conversation);
  if (side && say.pending && say.pending.text === text) messageId = say.pending.id;
  say.sending = true; say.notice = ""; besideSayState();
  return composerCanSend(agentId).then(function (can) {
    if (!can) { say.notice = t("ui.next.screen.sayNoModel"); return; }
    if (side) say.pending = { id: messageId, text: text };
    return (row ? sayNeed(row, text) : postJson("/api/prompt", { agent: agentId, conversation: conversation, text: text, messageId: messageId }).then(function (got) {
      say.sent = say.sent.concat([{ agentId: agentId, conversation: conversation, messageId: messageId, text: text, at: new Date().toISOString(), messageAt: (got && got.at) || "" }]);
    })).then(function () {
      if (side) { say.pending = null; if (chat.agentId === agentId) loadThread(); }
      if (say.text === written) say.text = "";
      say.replying = "";
      // Said from an earlier run's page, the words are in the timed task's conversation: that is what is shown next, and back leads to the run.
      if (besideShown() === layer && besidePast(layer)) besideOpen(agentId, conversation, { routine: layer.about.routine }, layer);
      else { layer.placed = false; besideStale(layer); }
    });
  }).catch(function (error) {
    // A lost response is not proof that the server never got the message.
    var refused = error.status >= 400 && error.status < 500 && error.status !== 408;
    say.notice = t(refused ? "ui.next.chat.sendRefused" : "ui.next.chat.sendUnconfirmed", { error: error.message });
    if (refused) { say.pending = null; rereadRole(); }
    else if (side) besideStale(layer);
  }).then(function () { say.sending = false; renderScreen(); });
}
function besideStop(layer) {
  var agentId = layer.agentId, conversation = layer.conversation, live = layer.live;
  if (storeStopping(store, agentId, conversation)) return Promise.resolve();
  var press = storeStop(store, agentId, conversation);
  renderScreen();
  return postJson("/api/stop", { agent: agentId, conversation: conversation, turnId: live.turnId, executionId: live.executionId }).catch(function (error) {
    if (storeStopRefused(store, agentId, conversation, press)) renderScreen();
    failed(error);
  });
}
`;
