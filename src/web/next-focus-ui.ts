import { NEXT_LAND_CSS, NEXT_LAND_JS } from "./next-land-ui.ts";
/**
 * The centered focus decision popover, and how a checklist in a message is drawn (INV-2546, docs/115).
 *
 * Instead of pinning a permanent 160–200 px dock box above the composer whenever anything waits,
 * the conversation keeps a single-line pill above the composer ("<agent> · N needs you").
 * Pressing it (or picking an item from the sidebar's inline pending list) lands on the message the
 * item is about (next-land-ui.ts, INV-2739); the centered focus card — 1/N paging, Esc dismiss and
 * automatic "Replying to" binding on the composer — opens from beside that message, from a checklist
 * in a message, or by itself for what is about no message (a secret, a consent held here).
 *
 * Multi-item decisions inside an agent message render an inline status badge ("Needs you" ->
 * "Addressed") with per-item strikethrough as each decision is settled.
 */
export const NEXT_FOCUS_CSS = `${NEXT_LAND_CSS}
.need-pill-bar { display: flex; justify-content: center; padding: 6px 14px 9px; border-top: 1px solid var(--border); flex: none; min-width: 0; }
.need-pill-bar[hidden] { display: none; }
.need-pill { display: inline-flex; align-items: center; gap: 8px; padding: 5px 14px 5px 8px; border-radius: 999px; }
.need-pill { background: var(--surface); border: 1px solid var(--border-strong); box-shadow: 0 4px 14px rgba(0,0,0,.08); font-size: 13px; }
.need-pill:hover { border-color: var(--warn); background: var(--warn-soft); }
.need-pill .who { width: 22px; height: 22px; font-size: 11px; }
.need-pill { max-width: 100%; }
.need-pill .pill-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 600; color: var(--text); }
.need-pill .pill-count { flex: none; color: var(--warn); font-weight: 500; }
.need-scrim { position: fixed; inset: 0; z-index: 40; background: rgba(15,18,24,.36); backdrop-filter: blur(2px); }
.need-scrim[hidden] { display: none; }
.need-focus { position: fixed; top: 68px; left: 50%; transform: translateX(-50%); z-index: 45; width: min(560px, calc(100vw - 32px)); }
.need-focus { max-height: calc(100vh - 168px); display: flex; flex-direction: column; overflow: hidden; }
.need-focus { background: var(--surface); border: 1px solid var(--border-strong); border-radius: 16px; box-shadow: 0 16px 56px rgba(0,0,0,.15); }
.need-focus[hidden] { display: none; }
.need-focus-head { display: flex; align-items: center; gap: 8px; padding: 12px 16px; border-bottom: 1px solid var(--border); font-size: 13px; color: var(--muted); }
.need-focus-head .focus-title { font-weight: 600; color: var(--text); }
.need-focus-head .focus-nav { margin-left: auto; display: flex; align-items: center; gap: 4px; }
.need-focus-head button { width: 26px; height: 26px; border-radius: 7px; display: grid; place-items: center; color: var(--soft); }
.need-focus-head button:hover { background: var(--rail); color: var(--text); }
.need-focus-body { padding: 20px; overflow: auto; display: flex; flex-direction: column; gap: 10px; }
.need-focus-body .card-need, .need-focus-body .card-plain, .need-focus-body .card-stuck { max-width: none; align-self: stretch; background: transparent; border: 0; padding: 0; }
.need-focus-body .elsewhere { color: var(--blue); text-decoration: none; overflow-wrap: anywhere; }
.need-focus-body .elsewhere:hover { text-decoration: underline; }
.need-focus-body .acts { margin-top: 6px; gap: 8px; }
.need-focus-body .more { display: flex; flex-direction: column; gap: 8px; }
.decision-item { list-style: none; }
.decision-item.decision-done { color: var(--muted); text-decoration: line-through; }
.decision-mark { color: var(--muted); }

.side-needs-box { display: flex; flex-direction: column; gap: 4px; }
.side-needs-box[hidden] { display: none; }
.side-needs-list { display: flex; flex-direction: column; gap: 2px; padding: 0 2px; }
.side-need-item { display: flex; align-items: center; gap: 6px; padding: 5px 8px; border-radius: 8px; font-size: 12.5px; color: var(--soft); text-align: left; }
#join-requests { background: var(--accent-soft); color: var(--accent); text-decoration: none; font-weight: 600; padding: 8px 10px; }
#join-requests:hover { text-decoration: underline; }
#join-requests b { margin-left: auto; font-variant-numeric: tabular-nums; }
@media (min-width: 721px) {
  body[data-side-collapsed="1"] #join-requests span { display: none; }
  body[data-side-collapsed="1"] #join-requests { max-width: 100%; padding: 8px; overflow-wrap: anywhere; }
}
#join-requests[hidden] { display: none; }
.side-need-item:hover { background: var(--surface); color: var(--text); }
.side-need-item span { min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.side-needs-meta { display: flex; gap: 10px; padding: 2px 10px; font-size: 11.5px; color: var(--muted); }
.row .ignored { color: var(--soft); font-size: 12.5px; white-space: normal; } /* what happens if nobody acts (INV-2738) */
.agent .role.role-warn { color: var(--warn); font-weight: 500; }
.agent .deliver-mark { font-size: 11px; color: var(--muted); margin-left: 6px; flex: none; }
`;

export const NEXT_FOCUS_JS = `${NEXT_LAND_JS}
/** Opens the centered focus decision popover for the current agent (optional target entry id). */
function openFocusNeed(entryId) {
  var agent = next.agents[chat.agentId];
  if (!agent) return;
  if (entryId) need.page[agent.id] = entryId;
  if (!need.focusOpen && typeof document !== "undefined") need.focusFrom = document.activeElement; // where the keyboard goes back to (INV-2563)
  need.focusOpen = true;
  var shown = dockShown(agent);
  if (shown.entry && shown.entry.row) need.replying = shown.entry.row.id;
  render();
}

function closeFocusNeed(keepReply) {
  if (!need.focusOpen) return;
  need.focusOpen = false;
  if (keepReply !== true && need.replying) need.replying = "";
  var from = need.focusFrom;
  need.focusFrom = null;
  render();
  focusBack(from);
}

/** What the keyboard can stop on inside a box, in order: what is drawn and enabled. */
function focusStops(root) {
  var all = root.querySelectorAll("a[href], button, input, textarea, select, summary, [tabindex]");
  return Array.prototype.slice.call(all).filter(function (node) { return !node.disabled && node.tabIndex >= 0 && node.getClientRects().length > 0; });
}

/**
 * The dialog holds the keyboard while it is open (INV-2563). Called before it is drawn again, the returned function, called
 * after, puts the focus back on the same stop — paging with ‹ › keeps it on the arrow — or, when the focus was not in the
 * dialog (it has just opened), on the decision itself: the card's first control, else the dialog's first.
 */
function dialogFocus(modal) {
  var was = focusStops(modal).indexOf(document.activeElement);
  return function () {
    var stops = focusStops(modal), body = modal.querySelector(".need-focus-body"), first = body ? focusStops(body)[0] : null;
    var to = was >= 0 ? stops[Math.min(was, stops.length - 1)] : first || stops[0];
    if (to) to.focus();
  };
}

/** After the dialog closes, back where the person was: what opened it, else the pill that reopens it, else the composer. */
function focusBack(from) {
  if (typeof document === "undefined") return;
  var pill = $("need-pill") && $("need-pill").querySelector("button"), composer = $("composer-text");
  var to = from && from.isConnected && from !== document.body && from.getClientRects().length ? from : pill && pill.getClientRects().length ? pill : composer;
  if (to && to.focus) to.focus();
}

/** Above-composer single-line floating pill + centered focus decision popover replacing the permanent dock box (INV-2546). */
function renderFocusNeed(agent) {
  var pillBar = $("need-pill"), scrim = $("need-scrim"), modal = $("need-focus");
  if (!pillBar || !scrim || !modal) return false;
  // renderView() calls placeDock(null) before renderChat() mounts the active agent: hide the DOM temporarily without clearing focusOpen.
  if (!agent || next.view !== "chat") {
    pillBar.hidden = true; pillBar.replaceChildren();
    scrim.hidden = true; modal.hidden = true; modal.replaceChildren();
    return true;
  }
  var shown = dockShown(agent), total = shown.entries.length;
  if (total === 0) {
    need.focusOpen = false;
    pillBar.hidden = true; pillBar.replaceChildren();
    scrim.hidden = true; modal.hidden = true; modal.replaceChildren();
    return true;
  }
  var pill = el("button", "need-pill");
  pill.type = "button";
  pill.setAttribute("aria-expanded", String(!!need.focusOpen));
  pill.appendChild(el("span", "who", initial(agent.name)));
  pill.appendChild(el("span", "pill-name", agent.name));
  pill.appendChild(el("span", "pill-count", tCount("ui.next.need.pillCount", total)));
  pill.addEventListener("click", function () { if (need.focusOpen) closeFocusNeed(); else pressNeedPill(shown); }); // lands on its message (next-land-ui.ts)
  pillBar.replaceChildren(pill);
  pillBar.hidden = false;

  if (!need.focusOpen) {
    scrim.hidden = true; modal.hidden = true; modal.replaceChildren();
    return true;
  }
  var entry = shown.entry;
  var card = entryCard(entry);
  var head = el("div", "need-focus-head"), nav = el("div", "focus-nav"), body = el("div", "need-focus-body");
  head.appendChild(el("span", "focus-title", t("ui.next.need.focusHead", { n: shown.at + 1, m: total })));
  if (total > 1) {
    var prev = el("button", "", "‹"), nextBtn = el("button", "", "›");
    prev.type = "button"; nextBtn.type = "button";
    prev.setAttribute("aria-label", t("ui.next.need.previous")); nextBtn.setAttribute("aria-label", t("ui.next.need.following"));
    var step = function (by) {
      var target = shown.entries[(shown.at + by + total) % total];
      need.page[agent.id] = target.id;
      need.replying = target.row ? target.row.id : "";
      render();
    };
    prev.addEventListener("click", function () { step(-1); });
    nextBtn.addEventListener("click", function () { step(1); });
    nav.appendChild(prev); nav.appendChild(nextBtn);
  }
  var close = el("button", "", "×");
  close.type = "button"; close.setAttribute("aria-label", t("ui.next.act.close"));
  close.addEventListener("click", function () { closeFocusNeed(false); });
  nav.appendChild(close);
  head.appendChild(nav);
  body.appendChild(card);
  var keepFocus = dialogFocus(modal);
  modal.dataset.focus = entry.id;
  modal.setAttribute("role", "dialog"); modal.setAttribute("aria-modal", "true"); modal.setAttribute("aria-label", t("ui.next.need.focusHead", { n: shown.at + 1, m: total }));
  modal.replaceChildren(head, body);
  scrim.hidden = false; modal.hidden = false;
  keepFocus();
  return true;
}

/**
 * A checklist in an agent's message (INV-2561): each \`[ ]\` / \`[x]\` line of the list the message renders is given a mark in
 * place of its brackets. Only the brackets change: the line's own words, formatting, links and continuation lines stay as
 * rendered. The mark is the one the agent wrote, and a line is words, never a control (INV-2562). The host says nothing of
 * its own here, neither that a line waits on the person nor that it is done: which work a line is about is recorded nowhere
 * (INV-2565). What waits on a person is in "Needs you", which reads the work itself.
 */
function drawChecklist(node) {
  if (node.querySelectorAll) Array.prototype.slice.call(node.querySelectorAll("li")).forEach(markChecklistLine);
}

/** A rendered list item that opens with \`[ ]\` or \`[x]\`: the brackets become a mark; the rest of the item is not touched. */
function markChecklistLine(li) {
  var first = (function textIn(parent) {
    for (var kid = parent.firstChild; kid; kid = kid.nextSibling) {
      if (kid.nodeType === 3 && /\\S/.test(kid.nodeValue)) return kid;
      if (kid.nodeType === 1 && kid.tagName !== "UL" && kid.tagName !== "OL") { var found = textIn(kid); if (found) return found; }
    }
    return null;
  })(li);
  var marker = first && /^\\s*\\[([ xX])\\]\\s+/.exec(first.nodeValue);
  if (!marker) return;
  var done = marker[1] !== " ";
  first.nodeValue = first.nodeValue.slice(marker[0].length);
  first.parentNode.insertBefore(el("span", "decision-mark", done ? "☑ " : "☐ "), first);
  li.classList.add("decision-item");
  if (done) li.classList.add("decision-done");
}

/** Sidebar inline pending preview + Snoozed / Resolved today counts (INV-2546). */
function renderSideNeeds() {
  if (typeof refreshJoinRequests === "function") {
    var viewer = isOrganisation() ? settings.me : null;
    if (settings.joinViewer !== viewer) { settings.joinViewer = viewer; refreshJoinRequests(); }
  }
  var box = $("needs-box"), needs = $("needs"), list = $("needs-list"), meta = $("needs-meta");
  if (!needs) return;
  var groups = inboxGroups(next.mine), count = next.mine.length, toRead = (next.unread || []).length; // only what needs the person is counted (docs/121 §3)
  var link = $("inbox-link"), read = $("to-read");
  if (link) link.hidden = !count && !toRead;
  if (read) { read.hidden = !toRead; read.textContent = t("ui.next.side.toRead", { n: toRead }); }
  needs.hidden = count === 0;
  needs.textContent = t("ui.next.side.needs", { n: count });
  var snoozed = taskRows().filter(function (row) { return putOff(row); }).length;
  var todayStart = new Date(); todayStart.setHours(0, 0, 0, 0);
  var resolvedToday = taskRows().filter(function (row) { return row.receipt && Date.parse(row.receipt.at || "") >= todayStart.getTime(); }).length;
  if (box) box.hidden = count === 0 && snoozed === 0 && resolvedToday === 0 && toRead === 0;
  if (list) {
    list.replaceChildren();
    groups.slice(0, 3).forEach(function (rows) {
      var item = rows[0];
      var btn = el("button", "side-need-item");
      btn.type = "button";
      btn.appendChild(el("span", "", (itemTitle(item) || owedText(item)) + (rows.length > 1 ? " (" + rows.length + ")" : "")));
      btn.addEventListener("click", function () {
        if (rows.length > 1) { showInboxRow(item); return; }
        if (goToItem(item)) return; // its message, else the place that resolves it, as its inbox row (next-land-ui.ts)
        // Neither: it is in its agent's conversation, as an entry of the pill (INV-2871); open that entry. Never a press that shows nothing.
        var targetAgent = itemAgent(item), targetConv = itemConversation(item);
        if (!targetAgent) { showInboxRow(item); return; }
        if (typeof besideOwn === "function" && besideOwn(targetConv)) { showConversation(targetAgent, targetConv); return; } // on the right, with what waits there
        if (targetConv !== "main" && typeof showConversation === "function") showConversation(targetAgent, targetConv); else openChat(targetAgent);
        var agent = next.agents[chat.agentId], entry = agent ? entryFor(dockEntries(agent), item) : null;
        // No entry of the pill stands for it in the conversation that opened: its row of the inbox, never a chat that says nothing (INV-3239).
        if (!entry) { showInboxRow(item); return; }
        openFocusNeed(entry.id);
      });
      list.appendChild(btn);
    });
    list.hidden = list.childNodes.length === 0;
  }
  if (meta) {
    meta.replaceChildren();
    if (snoozed > 0) meta.appendChild(el("span", "", t("ui.next.side.snoozed", { n: snoozed })));
    if (resolvedToday > 0) meta.appendChild(el("span", "", t("ui.next.side.resolvedToday", { n: resolvedToday })));
    meta.hidden = meta.childNodes.length === 0;
  }
}

function refreshJoinRequests() {
  var link = $("join-requests"), me = settings.me;
  if (!link) return;
  function clear() {
    link.hidden = true;
    link.replaceChildren();
    link.removeAttribute("title");
    link.removeAttribute("aria-label");
  }
  if (!me || me.role !== "admin" || !isOrganisation()) return clear();
  readLatest(slotIn(settings, "joinRequests"), "/api/activations?view=count", function (data) {
    if (settings.me !== me || me.role !== "admin" || !isOrganisation()) return;
    var n = data.count + data.held;
    if (!(n > 0)) return clear();
    var label = t("ui.org.console.reviewJoin");
    link.title = label + " · " + n;
    link.setAttribute("aria-label", link.title);
    link.replaceChildren(el("span", "", label), el("b", "", String(n)));
    link.hidden = false;
  }, clear);
}

function focusStart() {
  window.addEventListener("focus", refreshJoinRequests);
  setInterval(function () { if (!document.hidden) refreshJoinRequests(); }, 30000);
  var scrim = $("need-scrim");
  if (scrim) scrim.addEventListener("click", function () { closeFocusNeed(false); });
  document.addEventListener("keydown", function (event) {
    if (event.key === "Escape" && need.focusOpen) { event.preventDefault(); closeFocusNeed(false); }
    if (event.key === "Tab" && need.focusOpen) trapTab(event);
  });
}

/** Tab and Shift+Tab go round the dialog's own controls, never to the page behind the scrim (INV-2563). */
function trapTab(event) {
  var modal = $("need-focus");
  if (!modal || modal.hidden) return;
  var stops = focusStops(modal), at = stops.indexOf(document.activeElement);
  if (!stops.length) { event.preventDefault(); return; }
  var to = at < 0 ? (event.shiftKey ? stops.length - 1 : 0) : event.shiftKey ? (at === 0 ? stops.length - 1 : -1) : (at === stops.length - 1 ? 0 : -1);
  if (to >= 0) { event.preventDefault(); stops[to].focus(); }
}
`;
