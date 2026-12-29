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

// The live row owns its DOM. Freeze only complete top-level blocks, never a blank
// line inside a list, quote, table or fence. Reference definitions can change a
// much earlier link, so those documents take the ordinary whole-message path.
function liveBlockEnd(source) {
  if (!markdown || source.indexOf("\n\n") < 0 || source.indexOf("\r") >= 0) return 0;
  var blocks = markdown.parse(source, {}).filter(function (token) { return token.level === 0 && token.map; });
  if (blocks.length < 2) return 0;
  var last = blocks[blocks.length - 1].map[0], lines = source.split("\n");
  if (!last || lines[last - 1].trim()) return 0;
  // A partial ordered-list marker ("2" before the dot) still looks like
  // a new paragraph. It can join the previous list on the next frame.
  if (blocks[blocks.length - 2].type === "ordered_list_open" && /^ {0,3}\d{1,9}[.)]?$/.test(lines[last])) return 0;
  return lines.slice(0, last).join("\n").length + 1;
}

// Keep link destinations out of prose until the closing parenthesis arrives.
// Only the preview is shortened. The transcript always gets the original bytes.
function livePreview(text) {
  var at = text.lastIndexOf("](");
  if (at < 0 || !/^https?:\/\/[^\s)]*$/i.test(text.slice(at + 2))) return text;
  var start = text.lastIndexOf("[", at);
  if (start < 0 || text.slice(start, at).includes("\n") || /(^|\n) {0,3}(?:\x60{3}|~{3})/.test(text)) return text;
  return text.slice(0, start) + text.slice(start + 1, at);
}

function streamBubble(live) {
  // Reusing a row across a full redraw must not retain the old thread after switching chats.
  var rows = streamBubble.rows || (streamBubble.rows = new WeakMap());
  var text = live.text, state = rows.get(live);
  if (!state || !text.startsWith(state.text) || state.at !== live.at) {
    var node = el("div", "msg");
    node.dataset.liveBubble = "1";
    if (live.turnId) node.dataset.turn = live.turnId;
    state = { at: live.at, text: "", node: node, through: 0, count: 0 };
    rows.set(live, state);
  }
  var box = state.node;
  if (text === state.text) return box;
  // The bubble itself hugs short text. Only a change in the available column
  // width warrants reflow, not a line becoming a few pixels shorter.
  var oldHeight = box.offsetHeight, width = box.parentElement && box.parentElement.clientWidth;
  if (width && state.width && state.width !== width) { box.style.minHeight = ""; oldHeight = 0; }
  if (width) state.width = width;
  var references = /(^|\n) {0,3}\[[^\n]+\]:/.test(text);
  if (references) { state.count = 0; state.through = 0; }
  while (box.childNodes.length > state.count) box.lastChild.remove();
  var tail = text.slice(state.through);
  var end = references ? 0 : liveBlockEnd(tail);
  if (end) {
    var done = bubble({ role: "assistant", text: tail.slice(0, end) }, true, box);
    while (done.firstChild) box.appendChild(done.firstChild);
    state.through += end;
    state.count = box.childNodes.length;
    tail = tail.slice(end);
  }
  var draft = bubble({ role: "assistant", text: livePreview(tail), messageAt: live.at }, true, box);
  while (draft.firstChild) box.appendChild(draft.firstChild);
  // One temporary floor, never cumulative padding. A narrower/wider layout
  // measures afresh, and the final persisted message has no height constraint.
  if (oldHeight && width) box.style.minHeight = oldHeight + "px";
  state.text = text;
  return box;
}

function patchLiveInPlace() {
  if (next.view !== "chat" || chat.find || !chat.live) return false;
  var view = typeof $ === "function" ? $("view") : null;
  if (!view || !view.querySelector) return false;
  var thread = view.querySelector(".thread");
  var bar = thread && thread.querySelector ? thread.querySelector("[data-live-bar]") : null;
  if (!thread || !bar) return false;

  // A wheel movement may have landed before its scroll event. Sample before adding height.
  if (typeof chatScroll !== "undefined" && chatScroll.mode === "follow" && typeof chatIsAtEnd === "function" && !chatIsAtEnd(view)) syncChatScrollMode(view, "reading");
  var agent = next.agents[chat.agentId], own = ownTurn();
  var existing = thread.querySelector("[data-live-bubble]");
  if (own && chat.live.text) {
    var nextBubble = typeof streamBubble === "function" ? streamBubble(chat.live) : bubble({ role: "assistant", text: chat.live.text, messageAt: chat.live.at }, true);
    if (nextBubble.dataset) nextBubble.dataset.liveBubble = "1";
    if (existing && existing.parentNode) { if (existing !== nextBubble) existing.parentNode.replaceChild(nextBubble, existing); }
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
