/**
 * The recap on the page (docs/137): under the last thing said, where a person who comes back starts reading.
 *
 * The page knows one thing the host cannot: that somebody has just come to this conversation, or is looking at it while a
 * scheduled task ends. It says which, and the host decides whether there is anything to write (host/recap.ts). So this file
 * holds no rule about when a recap is worth it, only what counts as coming back: the conversation opened, or a page that was
 * hidden, or left without focus for a while, looked at again.
 *
 * What a run came to is drawn from the host's record in the page's own words, beside the model's sentences and never from them.
 */
export const NEXT_RECAP_CSS = `
.recap { align-self: stretch; padding: 10px 14px 12px; border: 1px solid var(--border); border-radius: 12px; background: var(--rail); font-size: 13.5px; }
.recap-head { display: flex; align-items: baseline; gap: 8px; color: var(--muted); font-size: 12px; }
.recap-head b { color: var(--soft); font-weight: 600; }
.recap-text { margin: 3px 0 0; overflow-wrap: anywhere; }
.recap-tasks { list-style: none; margin: 8px 0 0; padding: 0; display: flex; flex-direction: column; gap: 2px; }
.recap-tasks button { display: flex; flex-wrap: wrap; align-items: baseline; gap: 2px 8px; width: 100%; min-height: 28px; padding: 4px 8px; margin: 0 -8px; box-sizing: content-box; border-radius: 8px; text-align: left; }
.recap-tasks button:hover { background: var(--border); } .recap-tasks button:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
.recap-name { min-width: 0; overflow-wrap: anywhere; } .recap-more { color: var(--muted); font-size: 12px; margin: 4px 0 0; }
.recap-state { font-weight: 500; } .recap-state[data-kind="ok"] { color: var(--ok); } .recap-state[data-kind="wrong"] { color: var(--warn); }
.recap-facts { color: var(--muted); font-size: 12px; }
@media (pointer: coarse) { .recap-tasks button { min-height: 36px; } }
`;

/** How long a page may be without focus before looking at it again is coming back to it. */
const AWAY_MS = 5 * 60_000;

export const NEXT_RECAP_JS = `
/** Asks the host for this conversation's recap. "run" names the timed task's conversation whose turn just ended. */
function recapAsk(moment, conversation, tries) {
  clearTimeout(chat.recapTimer);
  if (!chat.agentId || !sessionIsMain() || chat.loadedFor !== chat.agentId || !chatVisible()) return;
  var key = chatTarget(), body = { agent: chat.agentId, moment: moment };
  if (conversation) body.conversation = conversation;
  postJson("/api/recap", body, undefined, { keepEdits: true }).then(function (got) {
    if (chatTarget() !== key) return;
    var had = JSON.stringify(chat.recap || null);
    chat.recap = got && got.recap ? { key: key, recap: got.recap } : null;
    if (JSON.stringify(chat.recap) !== had && next.view === "chat") render();
    // Only the moment was wrong: a run still being settled, or a person in the middle of something. Asked again a few times, then left for the next visit.
    if (got && got.again > 0 && (tries || 0) < 5) {
      clearTimeout(chat.recapTimer);
      chat.recapTimer = setTimeout(function () { recapAsk("run", conversation, (tries || 0) + 1); }, Math.min(got.again + 500, 1900000));
    }
  }, function () {}); // the conversation is whole without it
}

/** Called wherever the conversation may have come into view, its own drawing first; asks once for each time a person comes to it. */
function recapLook() {
  if (!chatVisible()) { recapLeft(); return; } // drawn behind a phone's list of agents: opening it again is coming back
  if (!chat.agentId || chat.loadedFor !== chat.agentId) return;
  if (chat.recapHere === chatTarget()) return;
  chat.recapHere = chatTarget();
  recapAsk("return");
}
function recapLeft() { chat.recapHere = ""; }

/** A turn ended in one of this agent's timed tasks: the run it was may now be over, and the person is here to be told. */
function recapEvent(event) {
  if (event.type === "turn_finished" && String(event.conversation || "").indexOf("routine/") === 0) recapAsk("run", event.conversation);
}

/** Whether anything has been said since the recap was written: then it is no longer where things stand. */
function recapPassed(recap) {
  if (chat.live || chat.unread.length) return true;
  var through = Date.parse(recap.through || "");
  return chat.entries.some(function (entry) {
    if (entry.background || (entry.kind !== "status" && (entry.kind !== "text" || (entry.aside && !entry.opening) || entry.source === "routine"))) return false;
    var at = Date.parse(entry.messageAt || entry.at || "");
    return Number.isFinite(at) && !(at <= through);
  });
}

function recapAgo(at) { var age = nextAgo(at, Date.now()); return t("ui.next.time." + age.key, { n: age.n }); }

function recapRow(run) {
  var item = el("li"), open = el("button"), state = el("span", "recap-state", runOutcome(run)), facts = [recapAgo(run.endedAt)];
  open.type = "button"; state.dataset.kind = nextRunKind(run.outcome);
  if (run.count > 1) facts.push(t("ui.next.recap.count", { n: run.count }));
  if (run.count > 1 && run.wrong) facts.push(t("ui.next.recap.wrong", { n: run.wrong }));
  if (run.toChat) facts.push(t("ui.next.recap.toChat"));
  open.appendChild(el("span", "recap-name", run.name)); open.appendChild(state); open.appendChild(el("span", "recap-facts", facts.join(" · ")));
  open.title = t("ui.next.run.open") + " · " + runWhen(run.endedAt);
  open.addEventListener("click", function () {
    openRun({ slug: run.slug, boxId: run.boxId, name: run.name }, { run: run.run, own: !!run.conversation, conversation: run.conversation, agentId: run.agentId, at: run.at, outcome: run.outcome });
  });
  item.appendChild(open);
  return item;
}

/** The card under the thread, or null when there is none to show here. */
function recapCard() {
  var held = chat.recap;
  if (!held || held.key !== chatTarget() || recapPassed(held.recap)) return null;
  var recap = held.recap, card = el("section", "recap"), head = el("div", "recap-head");
  card.setAttribute("aria-label", t("ui.next.recap.title"));
  head.appendChild(el("b", "", t("ui.next.recap.title"))); head.appendChild(el("span", "", recapAgo(recap.at)));
  card.appendChild(head);
  if (recap.text) card.appendChild(el("p", "recap-text", recap.text)); // plain text, whatever the model wrote
  if (recap.runs.length) {
    var list = el("ul", "recap-tasks");
    list.setAttribute("aria-label", t("ui.next.recap.tasks"));
    recap.runs.forEach(function (run) { list.appendChild(recapRow(run)); });
    card.appendChild(list);
    if (recap.more) card.appendChild(el("p", "recap-more", t("ui.next.recap.more", { n: recap.more })));
  }
  return card;
}

/** Drawn last in the thread, and the look that asks for it: a conversation being drawn is one that has come into view. */
function recapUnder(thread) {
  var card = recapCard();
  if (card) thread.appendChild(card);
  recapLook();
}

/** Settings, Mine: whether this person is given recaps. */
function recapSetting() {
  if (!settings.me) return null;
  var box = el("section", "setting"), label = el("label", "fact"), tick = el("input"), kept = settings.me.preferences || {};
  box.appendChild(el("h2", "group", t("ui.next.recap.setting")));
  box.appendChild(el("p", "why", t("ui.next.recap.settingNote")));
  tick.type = "checkbox"; tick.checked = kept.recap !== "off"; tick.dataset.recap = "1";
  tick.addEventListener("change", function () {
    // Ticked and unticked quickly, the answers may come in either order: the preferences are then read back, not taken from the one that came last.
    var slot = slotIn(settings, "homeSlot");
    writeLatest(slot, postJson("/api/me/preferences", { recap: tick.checked ? null : "off" }), {
      whole: function (got) { settings.me.preferences = got.preferences; },
      again: function () { readLatest(slot, "/api/me", function (got) { settings.me.preferences = got.preferences || {}; render(); }, function (error) { failed(error); render(); }); },
      done: function () { if (kept.recap !== "off") chat.recap = null; recapLeft(); }, // turned on again: the next look asks
      failed: function (error) { tick.checked = !tick.checked; failed(error); } });
  });
  label.appendChild(tick); label.appendChild(el("span", "", t("ui.next.recap.settingOn"))); box.appendChild(label);
  return box;
}

if (typeof document !== "undefined" && document.addEventListener) {
  document.addEventListener("visibilitychange", function () { if (document.visibilityState === "visible") recapLook(); else recapLeft(); });
  window.addEventListener("blur", function () { chat.recapBlur = Date.now(); });
  window.addEventListener("focus", function () { if (chat.recapBlur && Date.now() - chat.recapBlur > ${AWAY_MS}) recapLeft(); chat.recapBlur = 0; recapLook(); });
}
`;
