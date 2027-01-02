/**
 * A long text pasted into the message box is held beside the words as a piece of its own, so the box stays a place to write (INV-4031).
 *
 *   - The draft is still one text: the words typed, then each piece, a blank line between them. That is what is sent, what is
 *     kept in this browser, and what every reader of the draft reads (next-draft-ui.ts chatDraft). How long each piece at its
 *     end is, is kept beside it: a window that does not know of pieces shows the same draft as ordinary words.
 *   - Long is a thousand characters or twenty lines: less fits in the box and is pasted as it always was.
 *   - Each paste is one piece, in the order pasted. A piece can be opened to read, removed, or put back in the box as words to
 *     edit, each on its own: a paste the person thinks better of is taken out without the others.
 *   - Nothing is cut or rewritten: only the blank space after its last character is dropped, as it is from any message sent.
 */
export const NEXT_PASTED_CSS = `
.composer-pasted { max-width: 780px; margin: 0 auto 6px; display: flex; flex-direction: column; gap: 4px; font-size: 12.5px; }
.composer-pasted[hidden] { display: none; }
.composer-pasted-piece { box-sizing: border-box; border: 1px solid var(--border-strong); border-radius: 10px; background: var(--surface); }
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
/** The pieces a conversation's draft holds, in the order pasted. */
function pastedList(key) { return chatComposer.pasted.get(key) || []; }
/** The same as they are sent: one after another, a blank line between. "" for none. */
function pastedOf(key) { var nl = String.fromCharCode(10); return pastedList(key).join(nl + nl); }
/** How long each is, kept beside the draft so the pieces can be told apart again. Nothing for none. */
function pastedLengths(key) { var list = pastedList(key); return list.length ? list.map(function (piece) { return piece.length; }) : undefined; }
function pastedSet(key, list) { if (list.length) chatComposer.pasted.set(key, list); else chatComposer.pasted.delete(key); }
/** The draft as one text: the words, a blank line, the pieces. */
function draftWhole(typed, pasted) { var nl = String.fromCharCode(10); return pasted ? (typed ? typed + nl + nl + pasted : pasted) : typed; }
/**
 * The same, taken apart again by the lengths of its pieces, read from its end. Lengths that do not fit the text name no
 * pieces: all of it is words.
 */
function draftParts(text, lengths) {
  var gap = String.fromCharCode(10) + String.fromCharCode(10), rest = text, pieces = [];
  for (var i = lengths.length - 1; i >= 0; i--) {
    var length = lengths[i];
    if (!(length > 0) || length > rest.length) return { typed: text, pieces: [] };
    pieces.unshift(rest.slice(rest.length - length)); rest = rest.slice(0, rest.length - length);
    if (rest) { if (rest.slice(-2) !== gap) return { typed: text, pieces: [] }; rest = rest.slice(0, -2); }
    else if (i > 0) return { typed: text, pieces: [] };
  }
  return { typed: rest, pieces: pieces };
}

function pastedChanged(key) { chatComposer.pastedOpen = -1; draftKeep(key); renderPasted(); renderChatSend(); }
function pastedAdd(key, text) {
  var more = text.trimEnd();
  if (!more) return;
  pastedSet(key, pastedList(key).concat(more)); chatComposer.notices.delete(key); pastedChanged(key);
}
/** Words pasted into the box with no file beside them: long ones are held as a piece, and the box is left as it was. */
function pastedPaste(event) {
  var data = event.clipboardData;
  if (!data || (data.files && data.files.length) || !chatComposer.key || watchOnly()) return;
  var words = data.getData("text/plain");
  if (words && pastedIsLong(words)) { event.preventDefault(); pastedAdd(chatComposer.key, words); }
}
/** One piece taken out; the others stay as they are. */
function pastedDrop(key, at) {
  var list = pastedList(key);
  if (at < 0 || at >= list.length) return;
  pastedSet(key, list.filter(function (_, index) { return index !== at; })); pastedChanged(key); $("composer-text").focus();
}
/** One piece back in the box as words, after what was typed: to edit it, or to send part of it. */
function pastedInline(key, at) {
  var list = pastedList(key), typed = boxDraft(key);
  if (at < 0 || at >= list.length) return;
  pastedSet(key, list.filter(function (_, index) { return index !== at; })); putChatDraft(key, draftWhole(typed, list[at]));
  pastedChanged(key); $("composer-text").focus();
}

function renderPasted() {
  var box = $("composer-pasted"), key = chatComposer.key, list = pastedList(key);
  if (!box) return;
  box.hidden = !list.length; box.replaceChildren();
  list.forEach(function (text, at) {
    var open = chatComposer.pastedOpen === at, piece = el("div", "composer-pasted-piece"), head = el("div", "composer-pasted-head");
    function act(cls, label, run) { var button = el("button", cls, label); button.type = "button"; button.addEventListener("click", run); head.appendChild(button); return button; }
    function toggle() { chatComposer.pastedOpen = open ? -1 : at; renderPasted(); }
    var name = act("composer-pasted-name", clip(text, 80), toggle);
    name.title = t(open ? "ui.next.pasted.hide" : "ui.next.pasted.show"); name.setAttribute("aria-expanded", String(open));
    head.appendChild(el("span", "composer-pasted-size", t("ui.next.pasted.size", { n: text.length })));
    act("", t(open ? "ui.next.pasted.hide" : "ui.next.pasted.show"), toggle);
    act("", t("ui.next.pasted.inline"), function () { pastedInline(key, at); });
    var drop = act("", "×", function () { pastedDrop(key, at); });
    drop.title = t("ui.next.pasted.remove"); drop.setAttribute("aria-label", t("ui.next.pasted.remove"));
    piece.appendChild(head);
    if (open) piece.appendChild(el("pre", "composer-pasted-text", text));
    box.appendChild(piece);
  });
}
`;
