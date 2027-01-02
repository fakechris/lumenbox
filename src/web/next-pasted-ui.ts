/**
 * A long text pasted into the message box is held beside the words as one piece, so the box stays a place to write (INV-4031).
 *
 *   - The draft is still one text: the words typed, a blank line, then what was pasted. That is what is sent, what is kept in
 *     this browser, and what every reader of the draft reads (next-draft-ui.ts chatDraft). How much of its end was pasted is
 *     kept beside it as a length: a window that does not know of it shows the same draft as ordinary words.
 *   - Long is a thousand characters or twenty lines: less fits in the box and is pasted as it always was.
 *   - The piece can be opened to read, removed, or put back in the box as words to edit. A second long paste joins the first.
 *   - Nothing is cut or rewritten: only the blank space after its last character is dropped, as it is from any message sent.
 */
export const NEXT_PASTED_CSS = `
.composer-pasted { max-width: 780px; margin: 0 auto 6px; box-sizing: border-box; border: 1px solid var(--border-strong); border-radius: 10px; background: var(--surface); font-size: 12.5px; }
.composer-pasted[hidden] { display: none; }
.composer-pasted-head { display: flex; align-items: center; gap: 8px; padding: 4px 6px 4px 10px; }
.composer-pasted-name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; text-align: left; font-weight: 500; }
.composer-pasted-size { flex: none; color: var(--muted); white-space: nowrap; }
.composer-pasted button { border: 0; background: none; cursor: pointer; color: var(--muted); font: inherit; padding: 2px 4px; }
.composer-pasted button:hover, .composer-pasted .composer-pasted-name { color: var(--text); }
.composer-pasted-text { margin: 0; padding: 8px 10px; max-height: 240px; overflow: auto; border-top: 1px solid var(--border-strong); white-space: pre-wrap; overflow-wrap: anywhere; font: inherit; line-height: 1.5; }
@media (hover: none) { .composer-pasted button { min-height: 32px; } }
`;

export const NEXT_PASTED_JS = `
/** Whether pasted words are held as a piece: too long to write around in the box. */
function pastedIsLong(text) { return text.length >= 1000 || text.split(String.fromCharCode(10)).length >= 20; }
/** The piece a conversation's draft holds, or "". */
function pastedOf(key) { return chatComposer.pasted.get(key) || ""; }
/** The draft as one text: the words, a blank line, the piece. */
function draftWhole(typed, pasted) { var nl = String.fromCharCode(10); return pasted ? (typed ? typed + nl + nl + pasted : pasted) : typed; }
/** The same, taken apart again by the length of its piece. A length that does not fit the text is no piece: all of it is words. */
function draftParts(text, length) {
  var nl = String.fromCharCode(10), flat = { typed: text, pasted: "" };
  if (!(length > 0) || length > text.length) return flat;
  var head = text.slice(0, text.length - length);
  if (head && head.slice(-2) !== nl + nl) return flat;
  return { typed: head.slice(0, -2), pasted: text.slice(text.length - length) };
}

function pastedAdd(key, text) {
  var nl = String.fromCharCode(10), held = pastedOf(key), more = text.trimEnd();
  if (!more) return;
  chatComposer.pasted.set(key, held ? held + nl + nl + more : more);
  chatComposer.notices.delete(key); draftKeep(key); renderPasted(); renderChatSend();
}
/** Words pasted into the box with no file beside them: long ones are held as the piece, and the box is left as it was. */
function pastedPaste(event) {
  var data = event.clipboardData;
  if (!data || (data.files && data.files.length) || !chatComposer.key || watchOnly()) return;
  var words = data.getData("text/plain");
  if (words && pastedIsLong(words)) { event.preventDefault(); pastedAdd(chatComposer.key, words); }
}
function pastedDrop(key) {
  if (!chatComposer.pasted.delete(key)) return;
  draftKeep(key); renderPasted(); renderChatSend(); $("composer-text").focus();
}
/** Back in the box as words, after what was typed: to edit it, or to send part of it. */
function pastedInline(key) {
  var text = pastedOf(key), typed = boxDraft(key);
  if (!text) return;
  chatComposer.pasted.delete(key); putChatDraft(key, draftWhole(typed, text));
  draftKeep(key); renderPasted(); renderChatSend(); $("composer-text").focus();
}

function renderPasted() {
  var box = $("composer-pasted"), key = chatComposer.key, text = pastedOf(key);
  if (!box) return;
  box.hidden = !text; box.replaceChildren();
  if (!text) { chatComposer.pastedOpen = false; return; }
  var open = chatComposer.pastedOpen === key, head = el("div", "composer-pasted-head");
  function act(cls, label, run) { var button = el("button", cls, label); button.type = "button"; button.addEventListener("click", run); head.appendChild(button); return button; }
  var name = act("composer-pasted-name", clip(text, 80), function () { chatComposer.pastedOpen = open ? false : key; renderPasted(); });
  name.title = t(open ? "ui.next.pasted.hide" : "ui.next.pasted.show"); name.setAttribute("aria-expanded", String(open));
  head.appendChild(el("span", "composer-pasted-size", t("ui.next.pasted.size", { n: text.length })));
  act("", t(open ? "ui.next.pasted.hide" : "ui.next.pasted.show"), function () { chatComposer.pastedOpen = open ? false : key; renderPasted(); });
  act("", t("ui.next.pasted.inline"), function () { pastedInline(key); });
  var drop = act("", "×", function () { pastedDrop(key); });
  drop.title = t("ui.next.pasted.remove"); drop.setAttribute("aria-label", t("ui.next.pasted.remove"));
  box.appendChild(head);
  if (open) box.appendChild(el("pre", "composer-pasted-text", text));
}
`;
