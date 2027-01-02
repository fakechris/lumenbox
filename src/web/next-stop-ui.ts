/**
 * Stop, where people look for it (INV-2421). While the agent works, the composer's send button is a stop button
 * — a square and "Stop" — as long as the box is empty and no file is chosen; with words in it, it sends them (queued, INV-2386). Esc in
 * an empty box is the same press, after the skill menu and a "Replying to" mark have had theirs. The press changes
 * the button and the working line in the same task, before the server answers, and the working line then names the
 * step it is waiting for: the model stream and a wait end at once, a step that cannot be cut short ends on its own.
 *
 * That it was pressed is kept in the page's store, by conversation and turn (page-store.ts storeStop): a new turn starts
 * unstopped, an ended one takes it away, and a read of the thread, which replaces the live turn's object, changes neither.
 */
export const NEXT_STOP_JS = `
/** Whether the send button is Stop now: the agent is working here and there is nothing to send — no words, no files (INV-2492). */
function stopShown() {
  return !!chat.live?.turnId && !!chat.live.executionId && !watchOnly() && !chatDraft(chatComposer.key).trim() && !chatComposer.quotes.has(chatComposer.key) && !attachCount();
}

function renderStopSend() {
  var button = $("composer-send"), input = $("composer-text"), stop = stopShown(), pressed = stop && chatStopping(), agent = next.agents[chat.agentId];
  var isMac = /Mac/i.test((typeof navigator !== "undefined" && navigator.platform) || "");
  if (agent && input) {
    input.placeholder = chat.live && !chatComposer.capture
      ? t("ui.next.chat.placeholderBusy", { name: agent.name, shortcut: isMac ? "⌘↵" : "Ctrl+Enter" })
      : t("ui.next.chat.placeholder", { name: agent.name });
  }
  button.classList.toggle("stop", stop); button.type = stop ? "button" : "submit";
  button.replaceChildren();
  if (stop && !pressed) button.appendChild(el("span", "square"));
  button.appendChild(document.createTextNode(t(!stop ? "ui.next.act.send" : pressed ? "ui.next.chat.stopping" : "ui.next.chat.stop")));
  button.title = stop ? t("ui.next.chat.stopHint", { name: agent ? agent.name : "" }) : chat.live && !chatComposer.capture && (chatDraft(chatComposer.key).trim() || chatComposer.quotes.has(chatComposer.key)) && !watchOnly()
    ? t("ui.next.chat.sendNowHint", { shortcut: isMac ? "⌘+Enter" : "Ctrl+Enter" }) : "";
  if (pressed) button.disabled = true;
}

/** The press: shown at once, then asked of the server. A refusal puts the button back and says why. */
function stopNow() {
  if (!stopShown() || chatStopping()) return;
  // Whose turn it was is captured at the press: the answer is for that agent and conversation, whoever is on screen when it comes.
  var agentId = chat.agentId, conversation = chat.conversation, press = storeStop(store, agentId, conversation);
  var turn = chat.live;
  render();
  postJson("/api/stop", { agent: agentId, conversation: conversation, turnId: turn.turnId, executionId: turn.executionId }).catch(function (error) {
    if (storeStopRefused(store, agentId, conversation, press)) render();
    failed(error);
  });
}

/** Esc in the box: it closes the skill menu first, then leaves a reply to a card, as × does; in an empty box while it works, it stops. */
function composerEscape() {
  var menu = $("composer-menu");
  if (chatComposer.lent) return false; // the cursor was not put here by the person: Esc gives it back (next-typing-ui.ts)
  if (!menu.hidden) { menu.hidden = true; return true; } // INV-2490
  if (stopReplying()) return true;
  if (clearMessageQuote()) return true;
  if (!stopShown()) return false;
  stopNow(); return true;
}

/** What the working line says once Stop is pressed: the step it waits on, when there is one. */
function stoppingLine() {
  return chat.live.doing ? t("ui.next.chat.stoppingStep", { step: chat.live.doing }) : t("ui.next.chat.stopping");
}

function stopStart() {
  $("composer-send").addEventListener("click", function (event) { if (this.classList.contains("stop")) { event.preventDefault(); stopNow(); } });
}
`;
