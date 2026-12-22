import { NEXT_LAND_CSS, NEXT_LAND_JS } from "./next-land-ui.ts";
/**
 * Inline decision checkpoints and the centered focus decision popover (INV-2546, docs/115).
 *
 * Instead of pinning a permanent 160–200 px dock box above the composer whenever anything waits,
 * the conversation keeps a single-line floating pill at the top ("<agent> · N needs you").
 * Pressing it (or picking an item from the sidebar's inline pending list) lands on the message the
 * item is about (next-land-ui.ts, INV-2739); the centered focus card — 1/N paging, Esc dismiss and
 * automatic "Replying to" binding on the composer — opens from beside that message, from a checklist
 * in a message, or by itself for what is about no message (a secret, a consent held here).
 *
 * Multi-item decisions inside an agent message render an inline status badge ("Needs you" ->
 * "Addressed") with per-item strikethrough as each decision is settled.
 */
export const NEXT_FOCUS_CSS = `${NEXT_LAND_CSS}
.need-pill-bar { display: flex; justify-content: center; padding: 6px 24px 0; flex: none; }
.need-pill-bar[hidden] { display: none; }
.need-pill { display: inline-flex; align-items: center; gap: 8px; padding: 5px 14px 5px 8px; border-radius: 999px; }
.need-pill { background: var(--surface); border: 1px solid var(--border-strong); box-shadow: 0 4px 14px rgba(0,0,0,.08); font-size: 13px; }
.need-pill:hover { border-color: var(--warn); background: var(--warn-soft); }
.need-pill .who { width: 22px; height: 22px; font-size: 11px; }
.need-pill .pill-name { font-weight: 600; color: var(--text); }
.need-pill .pill-count { color: var(--warn); font-weight: 500; }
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
.bubble-status { display: inline-flex; align-items: center; gap: 6px; font-size: 12px; font-weight: 600; margin-bottom: 6px; }
.bubble-status::before { content: ""; width: 7px; height: 7px; border-radius: 50%; flex: none; }
.bubble-status.status-need { color: var(--warn); } .bubble-status.status-need::before { background: var(--warn); }
.bubble-status.status-done { color: var(--ok); } .bubble-status.status-done::before { background: var(--ok); }
.decision-item { list-style: none; }
.decision-item.decision-done { color: var(--muted); text-decoration: line-through; }
.decision-mark { color: var(--muted); }

.side-needs-box { display: flex; flex-direction: column; gap: 4px; }
.side-needs-box[hidden] { display: none; }
.side-needs-list { display: flex; flex-direction: column; gap: 2px; padding: 0 2px; }
.side-need-item { display: flex; align-items: center; gap: 6px; padding: 5px 8px; border-radius: 8px; font-size: 12.5px; color: var(--soft); text-align: left; }
.side-need-item:hover { background: var(--surface); color: var(--text); }
.side-need-item span { min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.side-needs-meta { display: flex; gap: 10px; padding: 2px 10px; font-size: 11.5px; color: var(--muted); }
.side-to-read { color: inherit; font-size: inherit; text-decoration: underline dotted; text-underline-offset: 3px; }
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

/** Top single-line floating pill + centered focus decision popover replacing the permanent dock box (INV-2546). */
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

/** Whether a checklist line is done: by the agent's own mark, or by the work it is about, as the page holds that work now. */
function checkpointDone(line) {
  if (line.addressed || !line.task) return !!line.addressed;
  var row = taskRows().filter(function (one) { return one.id === line.task; })[0];
  return row ? row.status === "done" : !!line.done;
}

/**
 * A checklist in an agent's message (INV-2546): a badge — "Needs you" until every line is marked done — and each \`[ ]\` / \`[x]\`
 * line of the list the message renders given a mark in place of its brackets (INV-2561). Only the brackets change: the line's
 * own words, formatting, links and continuation lines stay as rendered, and nothing is drawn a second time. Each line is words
 * with a mark, never a control (INV-2562). The mark is the agent's, and a line the host's record ties to a piece of work
 * (checklist-work.ts, INV-2565) is also done once that work is: as the page's row has it, else as it stood when this was read.
 */
function renderDecisionCheckpoints(node, decisions) {
  if (!decisions || !decisions.length) return;
  var items = node.querySelectorAll ? Array.prototype.slice.call(node.querySelectorAll("li")).filter(checklistMarker) : [];
  // The host reads bullet lines only: where the message renders another number of them, which is which is not known, and each is as written.
  var bullets = items.filter(function (li) { return !li.parentNode || li.parentNode.tagName !== "OL"; }), matched = bullets.length === decisions.length;
  items.forEach(function (li) { var line = matched ? decisions[bullets.indexOf(li)] : null; markChecklistLine(li, !!line && checkpointDone(line)); });
  var allDone = decisions.every(matched ? checkpointDone : function (line) { return !!line.addressed; });
  node.insertBefore(el("div", "bubble-status " + (allDone ? "status-done" : "status-need"), t(allDone ? "ui.next.need.addressed" : "ui.next.need.pending")), node.firstChild);
}

/** The text a rendered list item opens with, when it is \`[ ]\` or \`[x]\`, and the match; null for any other item. */
function checklistMarker(li) {
  var first = (function textIn(parent) {
    for (var kid = parent.firstChild; kid; kid = kid.nextSibling) {
      if (kid.nodeType === 3 && /\\S/.test(kid.nodeValue)) return kid;
      if (kid.nodeType === 1 && kid.tagName !== "UL" && kid.tagName !== "OL") { var found = textIn(kid); if (found) return found; }
    }
    return null;
  })(li);
  var marker = first && /^\\s*\\[([ xX])\\]\\s+/.exec(first.nodeValue);
  return marker ? { first: first, marker: marker } : null;
}

/** The brackets a checklist line opens with become a mark; the rest of the item is not touched. */
function markChecklistLine(li, workDone) {
  var found = checklistMarker(li);
  if (!found) return;
  var first = found.first, marker = found.marker, done = marker[1] !== " " || workDone;
  first.nodeValue = first.nodeValue.slice(marker[0].length);
  first.parentNode.insertBefore(el("span", "decision-mark", done ? "☑ " : "☐ "), first);
  li.classList.add("decision-item");
  if (done) li.classList.add("decision-done");
}

/** Sidebar inline pending preview + Snoozed / Resolved today counts (INV-2546). */
function renderSideNeeds() {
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
  var past = next.noticeHistory && next.noticeHistory.length;
  if (box) box.hidden = count === 0 && snoozed === 0 && resolvedToday === 0 && toRead === 0 && !past;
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
    if (past && !count && !toRead) {
      var older = el("button", "side-to-read", t("ui.next.inbox.history", { n: past }));
      older.type = "button"; older.addEventListener("click", function () { navigateView("inbox"); });
      meta.appendChild(older);
    }
    if (snoozed > 0) meta.appendChild(el("span", "", t("ui.next.side.snoozed", { n: snoozed })));
    if (resolvedToday > 0) meta.appendChild(el("span", "", t("ui.next.side.resolvedToday", { n: resolvedToday })));
    meta.hidden = meta.childNodes.length === 0;
  }
}

function focusStart() {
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
