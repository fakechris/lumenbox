/**
 * The keyboard and the message box: Up brings back the last message, and typing with the cursor nowhere lands in the box.
 *
 * Up, in an empty box, puts the person's last message of this conversation there to change and send again. With anything in the
 * box, or a quote, a file or a reply waiting to go, it is the arrow key it always was.
 *
 * Typing: a letter pressed while nothing has the keyboard goes to the box. "Nothing" is meant strictly (typingFree): another
 * field, a card, an open menu or dialog, the desktop and the panels beside the conversation keep their keys, and so does a
 * button reached with Tab, which is where a keyboard or screen reader user is. A button pressed with the mouse only happens to
 * hold the focus, and does not count. Space, Enter, arrows and every shortcut are left alone.
 *
 * An input method (Chinese, Japanese, Korean) starts only in a field that already has the cursor: moved there by the first
 * letter, the box gets that letter raw and the rest as a word: "nihao" is read as "n" and "ihao". So for a person seen using one in
 * this browser, the box takes the cursor before they type, as a conversation opens or is clicked. That cursor is lent, not
 * placed, until something is written or the box is clicked: the keys that scroll still scroll the conversation, Enter sends
 * nothing, Esc gives it back and stops nothing, a selection is never taken away, and on a touch screen, where it would open the
 * keyboard, it is not done.
 */
export const NEXT_TYPING_JS = `
/**
 * Whether the box may take what is typed now. "from" is what the pointer last pressed, "tabbed" whether Tab moved the focus
 * since, "field" the field that last had the cursor. A redraw can take a field away from under the person: the rest of what they
 * type was for it, a password for the desktop or an answer on a card, and must not become a message.
 */
function typingFree(from, tabbed, field) {
  if (next.view !== "chat" || !chat.agentId || $("composer").hidden || watchOnly() || !chatVisible() || document.querySelector("main").inert) return false;
  var drawn = function (node) { return node.getClientRects().length > 0; }, here = function (node) { return !!node.closest("main, nav.side"); };
  var over = document.querySelectorAll('dialog[open], [aria-modal="true"], .scrim, [role="menu"], .menu, .plusmenu');
  if (Array.prototype.some.call(over, drawn)) return false;
  if (field && !field.isConnected) return false;
  // Last at something beside the conversation: its keys, or nobody's, for as long as that is open, whatever is redrawn in it.
  if (from && !here(from) && drawn(from.closest("aside, dialog") || from)) return false;
  var at = document.activeElement;
  if (!at || at === document.body || at === document.documentElement) return true;
  return !!from && !tabbed && here(at) && !at.isContentEditable && !at.getAttribute("role") && /^(A|BUTTON|SUMMARY|DIV)$/.test(at.tagName);
}

/** The last thing the person said here themselves: not a timed task's instructions, nor an answer given on a card. */
function lastSaid() {
  var said = chat.loadedFor === chat.agentId ? chat.entries.concat(chat.unread) : [];
  for (var i = said.length - 1; i >= 0; i--) {
    var entry = said[i];
    if (entry.kind === "text" && entry.role === "user" && entry.text && !entry.agentId && !entry.answers && entry.source !== "routine") return entry.text;
  }
  return "";
}

/** What a key that scrolls would have done to the conversation, in pixels; 0 for any other key. */
function typingScroll(event, view) {
  if (event.metaKey || event.ctrlKey || event.altKey) return 0;
  if (event.key === " ") return view.clientHeight * (event.shiftKey ? -0.9 : 0.9);
  return event.shiftKey ? 0 : { ArrowUp: -40, ArrowDown: 40, PageUp: -0.9 * view.clientHeight, PageDown: 0.9 * view.clientHeight, Home: -view.scrollHeight, End: view.scrollHeight }[event.key] || 0;
}

function typingStart() {
  var input = $("composer-text"), from = null, tabbed = false, field = null, place = null;
  var mouse = window.matchMedia("(hover: hover) and (pointer: fine)");
  function inputMethod() { try { return localStorage.getItem("lumen-input-method") === "1"; } catch (error) { return false; } }
  /** Lends the box the cursor: "open" as a conversation is opened, "read" as it is clicked. */
  chatComposer.lend = function (how) {
    if (!inputMethod() || !mouse.matches || document.activeElement === input || !typingFree(from, tabbed, field)) return;
    var picked = window.getSelection();
    if (picked && !picked.isCollapsed) return;
    place = picked && picked.anchorNode ? { node: picked.anchorNode, at: picked.anchorOffset } : null;
    input.focus({ preventScroll: true });
    chatComposer.lent = how;
  };
  document.addEventListener("pointerdown", function (event) {
    from = event.target; tabbed = false; field = null;
    if (chatComposer.lent && event.shiftKey && from !== input && place && place.node.isConnected) {
      input.blur(); window.getSelection().collapse(place.node, place.at); // a selection from the last click to this one starts where it was clicked
    }
    if (from === input) chatComposer.lent = "";
  }, true);
  document.addEventListener("focusin", function (event) {
    var at = event.target;
    field = at !== input && (/^(INPUT|TEXTAREA|SELECT)$/.test(at.tagName) || at.isContentEditable) ? at : null;
  });
  document.addEventListener("click", function (event) {
    if (event.detail) setTimeout(chatComposer.lend, 0, $("view").contains(event.target) ? "read" : "open"); // 0: pressed from the keyboard
  });
  document.addEventListener("keydown", function (event) { if (event.key === "Tab") tabbed = true; }, true);
  document.addEventListener("keydown", function (event) {
    if (event.defaultPrevented || event.isComposing || event.keyCode === 229 || event.key === " " || Array.from(event.key || "").length !== 1) return;
    if (event.metaKey || (event.ctrlKey || event.altKey) && !event.getModifierState("AltGraph")) return;
    if (document.activeElement === input || !typingFree(from, tabbed, field)) return;
    if (input.selectionStart !== input.selectionEnd) input.selectionStart = input.selectionEnd; // left selected, it would be typed over
    input.focus({ preventScroll: true }); // the letter itself follows the focus
  });
  // After the box's own Enter and Esc (chatStart), and the skill menu's arrows (composerStart).
  input.addEventListener("keydown", function (event) {
    var lent = chatComposer.lent, view = $("view");
    if (event.defaultPrevented || chatImeActive(event)) return;
    if (lent && event.key === "Escape") { input.blur(); return; }
    var by = lent && !(lent === "open" && event.key === "ArrowUp") ? typingScroll(event, view) : 0;
    if (by) {
      event.preventDefault();
      if (by < 0) chatScroll.hand = true; // their own scroll (next-dock-ui.ts)
      view.scrollBy({ top: by });
      return;
    }
    if (event.key !== "ArrowUp" || event.shiftKey || event.altKey || event.metaKey || event.ctrlKey || composerHolds(chatComposer.key)) return;
    var said = lastSaid();
    if (!said) return;
    event.preventDefault();
    editMessageCopy(said);
  });
  // Writing in the box makes it theirs; a shortcut, Caps Lock or a switch of input method does not.
  ["input", "compositionstart"].forEach(function (what) { input.addEventListener(what, function () { chatComposer.lent = ""; }); });
  input.addEventListener("blur", function () { if (document.activeElement !== input) chatComposer.lent = ""; }); // still there: the window lost the focus, not the box
  input.addEventListener("compositionend", function (event) {
    if (/[\\u2e80-\\u9fff\\uac00-\\ud7af\\uf900-\\ufaff]/.test(event.data || "")) try { localStorage.setItem("lumen-input-method", "1"); } catch (error) {}
  });
}
`;
