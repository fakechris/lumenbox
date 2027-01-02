/**
 * What a person has written and not sent, by conversation: in the page while it is open, and in this browser so that a reload,
 * a closed window or a new sign-in does not lose it.
 *
 *   - A draft belongs to one person and one conversation. The slot in this browser is named by both, and nothing is written or
 *     read before the page knows who is signed in: another account in the same browser never sees it.
 *   - It is words, a long text pasted beside them (next-pasted-ui.ts) and the message they quote. Files are uploads of this page and are chosen again; a reply to a card is dropped,
 *     as it is when the person turns to another agent: the words come back, as an ordinary message.
 *   - It goes when it is sent, when the box is emptied, when that person signs out here, and after thirty days.
 *   - Only a person's own change is written: turning to another conversation, or a box this window has not filled, says nothing
 *     about the draft. Another window of theirs follows such a change while it still shows what was there before it.
 *   - A message being sent keeps beside it the id it goes under and the conversation it goes to. A page reloaded before the
 *     answer came finds that id there and lets the draft go, instead of offering words that were already said.
 */

import { NEXT_PASTED_JS } from "./next-pasted-ui.ts";

/** Where the drafts are, and signing out: the sign-in page has a way to do that as well (login-html.ts). */
export const DRAFTS_FORGET_JS = `
function draftSlots(owner) { return "lumen-draft:" + (owner ? encodeURIComponent(owner) + ":" : ""); }
function draftSlotsHeld(prefix) {
  try { return Object.keys(localStorage).filter(function (slot) { return slot.indexOf(prefix) === 0; }); } catch (error) { return []; }
}
/** Signing out on purpose leaves nothing written behind; "" is everybody's. A sign-in that ran out is not that, and keeps them. */
function draftsForget(owner) { draftSlotsHeld(draftSlots(owner)).forEach(function (slot) { localStorage.removeItem(slot); }); }
`;

export const NEXT_DRAFT_JS = `${DRAFTS_FORGET_JS}${NEXT_PASTED_JS}
/** What the box of a conversation holds: the words alone. */
function boxDraft(key) {
  return key === chatComposer.key ? $("composer-text").value : chatComposer.drafts.get(key) || "";
}
/** The draft of a conversation, whole: the words and the piece pasted beside them. What is sent, kept and compared. */
function chatDraft(key) { return draftWhole(boxDraft(key), pastedOf(key)); }

/** What the box of a conversation holds, on this page alone. */
function putChatDraft(key, value) {
  if (key === chatComposer.key) {
    var input = $("composer-text");
    input.value = value; sizeChatComposer(input);
    if (typeof resetComposerMenu === "function") resetComposerMenu();
    else $("composer-menu").hidden = true; // No input event closes it after a programmatic draft change.
  } else if (value) chatComposer.drafts.set(key, value);
  else chatComposer.drafts.delete(key);
}
/** The whole draft becomes these words: a piece pasted beside the old ones goes with them. */
function setChatDraft(key, value) { chatComposer.pasted.delete(key); putChatDraft(key, value); draftKeep(key); renderPasted(); }

function syncChatComposer(key) {
  if (chatComposer.key !== key) {
    var previous = chatComposer.key, value = boxDraft(previous), draft = boxDraft(key);
    chatComposer.capture = false; chatComposer.key = key; chatComposer.drafts.delete(key);
    if (previous) putChatDraft(previous, value);
    putChatDraft(key, draft);
    $("composer-menu").hidden = true;
    if (key && chatComposer.lend) setTimeout(chatComposer.lend, 0, "open"); // next-typing-ui.ts
  }
  chatComposer.pastedOpen = -1; renderMessageQuote(key); renderPasted();
  renderChatSend();
}

/** Whose drafts these are: "" until the page knows, and for somebody who may only watch. */
function draftOwner() {
  var me = typeof settings === "undefined" ? null : settings.me;
  return me && me.role && !watchOnly() ? me.principalId || me.identity || "operator" : "";
}

/** The draft of a conversation as it is now, put in this browser; nothing written is nothing kept. "sending" is the id it goes under and the conversation it goes to. */
function draftKeep(key, sending) {
  var owner = draftOwner();
  if (!key || !owner || chatComposer.restored !== owner) return; // until theirs are back, an empty box says nothing about them
  var slot = draftSlots(owner) + key, text = chatDraft(key), quote = chatComposer.quotes.get(key);
  try {
    if (text.trim() || quote) localStorage.setItem(slot, JSON.stringify({ text: text, pasted: pastedLengths(key), quote: quote, at: Date.now(), sending: sending }));
    else localStorage.removeItem(slot);
  } catch (error) {
    try { localStorage.removeItem(slot); } catch (denied) {} // no room for it: an older version would come back as if it were this one
  }
}

/** How many conversations hold something that person wrote and did not send: in this browser, or only in this page where there was no room to keep it. "" is everybody's. */
function draftsUnsent(owner) {
  var mine = draftOwner(), slots = new Set(draftSlotsHeld(draftSlots(owner)));
  if (mine && chatComposer.restored === mine && (!owner || owner === mine)) Array.from(chatComposer.drafts.keys()).concat(chatComposer.key).forEach(function (key) {
    if (key && (chatDraft(key).trim() || chatComposer.quotes.get(key))) slots.add(draftSlots(mine) + key);
  });
  return slots.size;
}

/** One slot's draft, or null for what is not one, or is too old to be about anything. */
function draftIn(text) {
  var kept = null; try { kept = JSON.parse(text || "null"); } catch (error) {}
  if (!kept || typeof kept.text !== "string" || !(Date.now() - kept.at < 30 * 86400000)) return null;
  var quote = kept.quote;
  if (!quote || typeof quote.author !== "string" || typeof quote.text !== "string") kept.quote = null;
  if (!Array.isArray(kept.pasted) || !kept.pasted.every(function (length) { return typeof length === "number"; })) kept.pasted = [];
  return kept;
}

/** Words, pasted piece and quote as another window left them, or as they came back. */
function draftPut(key, kept) {
  var parts = draftParts(kept ? kept.text : "", kept ? kept.pasted : []);
  if (kept && kept.quote) chatComposer.quotes.set(key, kept.quote); else chatComposer.quotes.delete(key);
  pastedSet(key, parts.pieces);
  putChatDraft(key, parts.typed);
  if (key === chatComposer.key) { renderMessageQuote(key); renderPasted(); renderChatSend(); }
}

/** Once the page knows who this is, and that they may write: what they had written comes back, each to its own conversation. */
function draftsRestore() {
  var owner = draftOwner(), mine = draftSlots(owner);
  if (!owner || chatComposer.restored === owner) return;
  if (chatComposer.restored) { // somebody else was here until now: what they wrote is not this person's
    chatComposer.drafts.clear(); chatComposer.quotes.clear(); chatComposer.pasted.clear(); chatComposer.sending.clear(); draftPut(chatComposer.key, null);
  }
  chatComposer.restored = owner;
  draftSlotsHeld(draftSlots("")).forEach(function (slot) {
    var kept = draftIn(localStorage.getItem(slot));
    if (!kept) { localStorage.removeItem(slot); return; }
    if (slot.indexOf(mine) !== 0) return;
    var key = slot.slice(mine.length);
    if (kept.sending && kept.sending.id) chatComposer.sending.set(key, { id: kept.sending.id, to: kept.sending.to, text: kept.text });
    // Something typed before the page knew whose box it is: both are the person's, so both stay, and an input method is not cut off.
    var put = function () {
      var typed = chatDraft(key), quote = chatComposer.quotes.get(key);
      if (!typed && !quote) { draftPut(key, kept); return; }
      // Joined with words typed since, the kept pieces are words too: only a draft that is the kept one alone keeps them apart.
      draftPut(key, { text: typed && kept.text ? kept.text + String.fromCharCode(10) + typed : kept.text || typed, pasted: typed ? [] : kept.pasted, quote: quote || kept.quote });
      draftKeep(key);
    };
    if (key === chatComposer.key && chatComposing) $("composer-text").addEventListener("compositionend", put, { once: true }); else put();
  });
  if (chat.loadedFor === chat.agentId) draftHeard(chat.entries.concat(chat.unread)); // the conversation may have been read first
}

/** A conversation was read: what came back as a draft and is in it was sent after all. */
function draftHeard(entries) {
  chatComposer.sending.forEach(function (was, key) {
    if (was.to !== chatTarget() || !entries.some(function (entry) { return (entry.causedBy || []).indexOf(was.id) >= 0; })) return;
    chatComposer.sending.delete(key);
    if (chatDraft(key) === was.text) { draftPut(key, null); draftKeep(key); }
  });
}

function draftsStart() {
  var input = $("composer-text");
  // Half a syllable is not a draft: with an input method it is kept once the word is chosen.
  input.addEventListener("input", function () { if (!chatComposing) draftKeep(chatComposer.key); });
  input.addEventListener("compositionend", function () { draftKeep(chatComposer.key); });
  input.addEventListener("paste", pastedPaste);
  // Written on, sent or emptied in another window: this one follows while it shows what was there before.
  window.addEventListener("storage", function (event) {
    var mine = draftSlots(draftOwner());
    if (!draftOwner() || chatComposer.restored !== draftOwner() || !event.key || event.key.indexOf(mine) !== 0) return;
    var key = event.key.slice(mine.length), was = draftIn(event.oldValue);
    if (chatDraft(key) !== (was ? was.text : "") || key === chatComposer.key && chatComposing) return;
    draftPut(key, draftIn(event.newValue));
  });
}
`;
