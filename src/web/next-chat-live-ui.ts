/**
 * In-place streaming bubble & livebar patching with requestAnimationFrame coalescing.
 *
 * Updates the active assistant bubble (`[data-live-bubble]`) and status bar (`[data-live-bar]`)
 * directly in place during streaming text deltas and tool status transitions so the rest of the
 * conversation DOM (user text selection, expanded `<details>` folds, scrollbars) stays untouched.
 */
export const NEXT_CHAT_LIVE_JS = String.raw`
function liveTold(event) {
  if (event.routine && auto.chatCards) auto.chatCards.at = 0;
  chat.entries = chat.entries.concat([{ kind: "text", role: "assistant", text: event.text, told: true, routine: event.routine, files: event.files || [], messageAt: event.at }]);
  render();
}

function liveBarText(agent) {
  var name = agent ? agent.name : "";
  if (!chat.live) return "";
  if (chatStopping()) return stoppingLine();
  if (chat.live.interrupting) {
    return chat.live.doing
      ? t("ui.next.chat.interruptingStep", { name: name, step: chat.live.doing })
      : t("ui.next.chat.interrupting");
  }
  // A step is said as going on — "正在查看后台任务", never "查看后台任务", which reads as a link to press (INV-2568).
  var doing = chat.live.doing && chat.live.step ? t("ui.next.chat.doingStep", { step: chat.live.doing }) : chat.live.doing;
  return ownTurn() ? doing || t("ui.next.chat.working", { name: name }) : t("ui.next.chat.busyElsewhere", { name: name });
}

var livePatchFrame = 0;
function cancelLivePatch() {
  if (!livePatchFrame) return;
  if (typeof window !== "undefined" && typeof window.cancelAnimationFrame === "function") window.cancelAnimationFrame(livePatchFrame);
  livePatchFrame = 0;
}

function patchLiveInPlace() {
  if (next.view !== "chat" || chat.find || !chat.live) return false;
  var view = typeof $ === "function" ? $("view") : null;
  if (!view || !view.querySelector) return false;
  var thread = view.querySelector(".thread");
  var bar = thread && thread.querySelector ? thread.querySelector("[data-live-bar]") : null;
  if (!thread || !bar) return false;

  var agent = next.agents[chat.agentId], own = ownTurn();
  var existing = thread.querySelector("[data-live-bubble]");
  if (own && chat.live.text) {
    var nextBubble = bubble({ role: "assistant", text: chat.live.text, messageAt: chat.live.at }, true);
    if (nextBubble.dataset) nextBubble.dataset.liveBubble = "1";
    if (existing && existing.parentNode) existing.parentNode.replaceChild(nextBubble, existing);
    else {
      // Where the full draw puts them (renderThread): before every message the agent has not taken yet, sending or unread (INV-2821).
      var anchor = thread.querySelector("[data-queued]") || bar;
      thread.insertBefore(nextBubble, anchor);
    }
  } else if (existing && existing.parentNode) {
    existing.parentNode.removeChild(existing);
  }

  var textNode = bar.querySelector ? bar.querySelector(".live-text") : null;
  if (textNode) textNode.textContent = liveBarText(agent);

  var following = typeof chatScroll !== "undefined" ? chatScroll.mode === "follow" : !!next.atEnd;
  if (following) {
    if (typeof scrollToEnd === "function") scrollToEnd(view);
  } else if (typeof renderChatJump === "function") {
    renderChatJump(view);
  }
  return true;
}

function flushLivePatch() {
  livePatchFrame = 0;
  if (!patchLiveInPlace()) render();
}

function scheduleLivePatch() {
  if (typeof window !== "undefined" && typeof window.requestAnimationFrame === "function") {
    if (!livePatchFrame) livePatchFrame = window.requestAnimationFrame(flushLivePatch);
    return;
  }
  flushLivePatch();
}
`;
