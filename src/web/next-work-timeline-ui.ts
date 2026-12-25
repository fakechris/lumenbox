/**
 * One piece of work on one real time axis (INV-3592), opened from a turn's call details and from a piece of work on the
 * usage page. One row per execution, indented under whoever asked for it; a row's model calls and tool calls are where
 * they began and as long as they took. The rows and times are the host's (work-timeline.ts); here they are drawn.
 *
 * What is not known is not drawn: a call with no end has a start mark and no length, an engine's own tool is a ceiling
 * and looks like one, an execution whose starting tool call is not on record stands in a group of its own.
 * The three colours are the first three of the chart palette the context view uses, told apart by pattern as well.
 */
export const NEXT_WORK_TIMELINE_CSS = `
.wtl { --w-model:#257de0; --w-tool:#f47230; --w-wait:#00b894; --w-label: 180px;
  margin: 8px 0; padding: 12px; border: 1px solid var(--border); border-radius: 10px; background: var(--bg); color: var(--text); font-size: 13px; line-height: 1.5; min-width: 0; }
html[data-theme="dark"] .wtl { --w-model:#338ced; --w-tool:#e76624; --w-wait:#00a888; }
.wtl .why { color: var(--muted); }
.call-records > button[data-timeline] { margin-left: 12px; }
.wtl-facts { margin: 0 0 10px; display: grid; grid-template-columns: max-content minmax(0,1fr); gap: 2px 12px; } .wtl-facts dt { color: var(--muted); } .wtl-facts dd { margin: 0; overflow-wrap: anywhere; }
.wtl-legend { display: flex; flex-wrap: wrap; gap: 2px 14px; margin: 6px 0; padding: 0; list-style: none; color: var(--muted); }
.wtl-legend i { display: inline-block; width: 14px; height: 10px; margin-right: 5px; border-radius: 2px; vertical-align: -1px; }
.wtl-bar { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 10px; margin: 6px 0; } .wtl-bar .why { flex: 1 1 220px; min-width: 0; white-space: normal; }
.wtl button.wtl-act { padding: 2px 9px; border: 1px solid var(--border-strong); border-radius: 999px; background: none; color: var(--text); font: inherit; font-size: 12px; cursor: pointer; }
.wtl-scroll { overflow-x: auto; padding: 2px 0 6px; }
.wtl-rows { min-width: calc(var(--w-label) + 320px); }
.wtl-row { display: grid; grid-template-columns: var(--w-label) minmax(0,1fr); align-items: center; min-height: 34px; border-top: 1px solid var(--border); }
.wtl-row.axis { min-height: 20px; border-top: 0; color: var(--muted); font-size: 11px; font-variant-numeric: tabular-nums; }
.wtl-name { position: sticky; left: 0; z-index: 1; min-width: 0; padding: 3px 8px 3px calc(var(--d, 0) * 12px); background: var(--bg); }
.wtl-name > :first-child { display: block; max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.wtl-name button { padding: 0; border: 0; background: none; color: inherit; font: inherit; text-align: left; text-decoration: underline; text-underline-offset: 3px; cursor: pointer; }
.wtl-name small { display: block; color: var(--muted); font-size: 11px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.wtl-track { position: relative; height: 26px; touch-action: pan-y; }
.wtl-row.axis .wtl-track { height: 18px; } .wtl-row.axis span { position: absolute; top: 0; transform: translateX(-50%); white-space: nowrap; }
.wtl-row.axis span:first-child { transform: none; } .wtl-row.axis span:last-child { transform: translateX(-100%); }
.wtl-span { position: absolute; top: 6px; height: 14px; min-width: 3px; padding: 0; border: 0; border-radius: 3px; box-shadow: 0 0 0 1px var(--bg); cursor: pointer; }
.wtl-span[data-kind="model"] { background: var(--w-model); } .wtl-span[data-kind="tool"] { top: 9px; height: 8px; background: var(--w-tool); }
.wtl-span[data-kind="wait"], .wtl-legend i[data-kind="wait"] { background: repeating-linear-gradient(135deg, var(--w-wait) 0 4px, color-mix(in srgb, var(--w-wait) 45%, var(--bg)) 4px 7px); }
.wtl-span[data-kind="wait"] { top: 9px; height: 8px; }
.wtl-span.most, .wtl-legend i.most { background: repeating-linear-gradient(90deg, var(--w-tool) 0 3px, transparent 3px 6px); }
.wtl-span.open, .wtl-legend i.open { width: 8px; min-width: 8px; height: 8px; top: 9px; border-radius: 50%; }
.wtl-span.open { transform: translateX(-4px); }
.wtl-span:focus-visible, .wtl button:focus-visible { outline: 2px solid var(--blue); outline-offset: 1px; }
.wtl-span[aria-pressed="true"] { outline: 2px solid var(--text); outline-offset: 1px; }
.wtl-from, .wtl-legend i.from { position: absolute; top: 4px; bottom: 4px; width: 0; border-left: 2px solid var(--muted); }
.wtl-legend i.from { position: static; height: 12px; width: 0; margin-right: 7px; border-radius: 0; }
.wtl-lead { position: absolute; top: 12px; height: 0; border-top: 1px solid var(--muted); }
.wtl-hid, .wtl-legend i.hid { background: color-mix(in srgb, var(--text) 18%, var(--bg)); } .wtl-hid { position: absolute; top: 9px; height: 8px; min-width: 3px; border-radius: 3px; }
.wtl-pick { position: absolute; top: 0; bottom: 0; background: color-mix(in srgb, var(--text) 12%, transparent); pointer-events: none; }
.wtl-group { margin: 12px 0 2px; font-weight: 600; } .wtl-group, .wtl-rows > .why { position: sticky; left: 0; max-width: min(100%, calc(100vw - 56px)); white-space: normal; }
.wtl-open { margin: 8px 0; padding: 0 10px 8px; border: 1px solid var(--border-strong); border-radius: 8px; background: var(--surface); }
@media (max-width: 720px) { .wtl { --w-label: 128px; padding: 8px; } }
@media (forced-colors: active) { .wtl-span, .wtl-hid, .wtl-legend i { forced-color-adjust: none; } }
`;

export const NEXT_WORK_TIMELINE_JS = `
/** What a person chose on a timeline, by the address it was read from: a redraw, or coming back to it, finds it again. */
function wtlHeld(key) { wtlHeld.all = wtlHeld.all || {}; return wtlHeld.all[key] || (wtlHeld.all[key] = { open: false, scroll: 0 }); }
function wtlClock(at, span) {
  var date = new Date(at), options = span > 86400000 ? {month:"numeric", day:"numeric", hour:"2-digit", minute:"2-digit"} : {hour:"2-digit", minute:"2-digit", second:"2-digit"};
  return date.toLocaleTimeString("{{@locale}}" === "zh" ? "zh-CN" : "en-US", Object.assign({hourCycle:"h23"}, options));
}
function wtlWho(row) {
  if (row.id === "(hidden)") return t("ui.usage.hidden");
  var name = next.agents && next.agents[row.agent] ? agentName(row.agent) : row.agent;
  return row.engine ? name + " · " + row.engine : name;
}
function wtlStart(row) {
  var starts = row.spans.map(function (span) { return span.at; });
  if (typeof row.at === "number") starts.push(row.at);
  if (typeof row.from === "number") starts.push(row.from);
  return starts.length ? Math.min.apply(null, starts) : undefined;
}
/**
 * Whether anything of a row is drawn between two times: a call or a tool of it overlaps them. A call with no end on record
 * counts where it began, as it is drawn. Not from its first start to its last end, which would keep a row that did
 * nothing in between. A row with no call details, or one this reader may not read, has only the usage record's first and
 * last call to go by.
 */
function wtlBusy(row, lo, hi) {
  if (row.spans.length) return row.spans.some(function (span) { return span.at <= hi && span.at + (span.ms || 0) >= lo; });
  return typeof row.at === "number" && row.at <= hi && (typeof row.until === "number" ? row.until : row.at) >= lo;
}
function wtlSpanTitle(span) {
  var name = span.name || t("ui.next.ctx.steps.unnamed"), kind = t("ui.next.wtl.kind." + span.kind);
  var length = typeof span.ms !== "number" ? t("ui.next.wtl.noEnd") : span.atMost ? t("ui.next.wtl.atMost", {time:ctxTime(span.ms)}) : ctxTime(span.ms);
  var waited = span.waitedMs ? " · " + t("ui.next.wtl.waited", {time:ctxTime(span.waitedMs)}) : "";
  return kind + " · " + name + " · " + wtlClock(span.at, 0) + " · " + length + waited;
}
function wtlFacts(view, pick) {
  var list = el("dl", "wtl-facts"), time = view.time, whole = typeof view.from === "number" ? view.to - view.from : undefined;
  function fact(key, node) { list.appendChild(el("dt", "", t("ui.next.wtl." + key))); var value = el("dd"); value.appendChild(node); list.appendChild(value); }
  fact("elapsed", el("span", "", whole === undefined ? t("ui.next.ctx.unknown") : ctxTime(whole) + " · " + wtlClock(view.from, whole) + " – " + wtlClock(view.to, whole)));
  var parts = ["model","tools","waiting"].map(function (key) { return t(key === "waiting" ? "ui.next.wtl.kind.wait" : "ui.next.ctx.time." + key) + " " + ctxTime(time[key]); });
  if (time.unknown) parts.push(t("ui.next.ctx.time.unknown") + " " + ctxTime(time.unknown));
  fact("went", el("span", "", parts.join(" · ")));
  var slow = view.slowest, found = null;
  if (slow) view.rows.forEach(function (row) { row.spans.forEach(function (span) { if (!found && span.call === slow.request && span.ms === slow.ms) found = { row: row, span: span }; }); });
  var said = slow ? (slow.name || t("ui.next.ctx.steps.unnamed")) + " " + ctxTime(slow.ms) : t("ui.next.ctx.unknown");
  fact("longest", found ? ctxGo(said + " · " + wtlWho(found.row), function () { pick(found.row, found.span); }) : el("span", slow ? "" : "why", said));
  return list;
}
function wtlLegend() {
  var list = el("ul", "wtl-legend");
  [["model", "", "model"], ["tool", "", "tool"], ["wait", "", "wait"], ["tool", "most", "most"], ["model", "open", "open"], ["", "from", "from"], ["", "hid", "hid"]].forEach(function (one) {
    var item = el("li"), mark = el("i", one[1]);
    if (one[0]) { mark.dataset.kind = one[0]; if (one[1] !== "most" && one[0] !== "wait") mark.style.background = "var(--w-" + one[0] + ")"; }
    item.appendChild(mark); item.appendChild(document.createTextNode(t("ui.next.wtl.legend." + one[2]))); list.appendChild(item);
  });
  return list;
}
function wtlRow(row, lo, hi, held, pick) {
  var line = el("div", "wtl-row"), name = el("div", "wtl-name"), track = el("div", "wtl-track"), width = Math.max(1, hi - lo);
  var at = function (time) { return Math.max(0, Math.min(100, 100 * (time - lo) / width)); };
  name.style.setProperty("--d", String(row.depth)); line.dataset.row = row.id;
  var opens = row.depth > 0 && row.conversation && row.where && next.agents && next.agents[row.where.agentId], who = wtlWho(row);
  if (opens) {
    var go = el("button", "", who); go.type = "button"; go.title = t("ui.next.wtl.openBeside");
    go.onclick = function () { if (typeof besideOpen === "function" && chat.agentId) besideOpen(row.where.agentId, row.conversation, {}); else showConversation(row.where.agentId, row.conversation); };
    name.appendChild(go);
  } else name.appendChild(el("span", "", who));
  if (row.conversation) name.firstChild.title = (name.firstChild.title ? name.firstChild.title + " · " : "") + row.conversation;
  name.appendChild(el("small", "", [t("ui.usage.role." + row.role), t("ui.next.wtl.used", {calls:row.calls, tokens:row.tokens.toLocaleString("en-US")}), row.partial ? t("ui.next.wtl.partial") : ""].filter(Boolean).join(" · ")));
  if (row.id === "(hidden)") {
    if (typeof row.at === "number") { var shade = el("span", "wtl-hid"); shade.style.left = at(row.at) + "%"; shade.style.width = (at(row.until) - at(row.at)) + "%"; shade.title = t("ui.usage.hidden"); track.appendChild(shade); }
  } else {
    var first = wtlStart(row);
    if (typeof row.from === "number" && row.from >= lo && row.from <= hi) {
      var mark = el("span", "wtl-from"); mark.style.left = at(row.from) + "%"; mark.title = t("ui.next.wtl.legend.from") + " · " + wtlClock(row.from, 0); track.appendChild(mark);
      var firstSpan = row.spans.length ? row.spans[0].at : first;
      if (typeof firstSpan === "number" && firstSpan > row.from) { var lead = el("span", "wtl-lead"); lead.style.left = at(row.from) + "%"; lead.style.width = (at(firstSpan) - at(row.from)) + "%"; track.appendChild(lead); }
    }
    row.spans.forEach(function (span) {
      var end = span.at + (span.ms || 0);
      if (end < lo || span.at > hi) return;
      var bar = el("button", "wtl-span" + (typeof span.ms !== "number" ? " open" : span.atMost ? " most" : "")), label = wtlSpanTitle(span);
      bar.type = "button"; bar.dataset.kind = span.kind; bar.dataset.call = span.call; bar.title = label; bar.setAttribute("aria-label", label);
      bar.setAttribute("aria-pressed", String(held.call === span.call && held.at === span.at));
      bar.style.left = at(span.at) + "%"; if (typeof span.ms === "number") bar.style.width = (at(end) - at(span.at)) + "%";
      bar.onclick = function () { pick(row, span); };
      track.appendChild(bar);
    });
  }
  line.appendChild(name); line.appendChild(track);
  return line;
}
function wtlAxis(lo, hi) {
  var line = el("div", "wtl-row axis"), track = el("div", "wtl-track");
  for (var i = 0; i <= 4; i++) { var tick = el("span", "", wtlClock(lo + (hi - lo) * i / 4, hi - lo)); tick.style.left = (25 * i) + "%"; track.appendChild(tick); }
  line.appendChild(el("div", "wtl-name")); line.appendChild(track);
  return line;
}
/** Dragging across the tracks chooses a stretch of time. The rows then show only that stretch, and only those busy in it. */
function wtlDrag(rows, range, choose) {
  var from = null, shade = null, track = null;
  function timeAt(event) { var box = track.getBoundingClientRect(), lo = range()[0], hi = range()[1]; return lo + (hi - lo) * Math.max(0, Math.min(1, (event.clientX - box.left) / Math.max(1, box.width))); }
  rows.addEventListener("pointerdown", function (event) {
    var over = event.target.closest && event.target.closest(".wtl-track");
    if (!over || event.button !== 0 || (event.target.closest(".wtl-span") && event.pointerType !== "mouse")) return;
    track = over; from = { x: event.clientX, time: timeAt(event) };
  });
  rows.addEventListener("pointermove", function (event) {
    if (!from || Math.abs(event.clientX - from.x) < 6) return;
    if (!shade) { shade = el("span", "wtl-pick"); track.appendChild(shade); if (rows.setPointerCapture) try { rows.setPointerCapture(event.pointerId); } catch (e) {} }
    var box = track.getBoundingClientRect(), a = Math.min(event.clientX, from.x), b = Math.max(event.clientX, from.x);
    shade.style.left = Math.max(0, a - box.left) + "px"; shade.style.width = Math.max(0, Math.min(b, box.right) - Math.max(a, box.left)) + "px";
  });
  function end(event) {
    if (!from) return;
    var began = from, chose = !!shade && !!track.isConnected, to = chose ? timeAt(event) : 0;
    if (shade) shade.remove(); from = null; shade = null;
    if (!chose || to === began.time) return;
    rows.dataset.dragged = "1"; setTimeout(function () { delete rows.dataset.dragged; }, 0);
    choose(Math.min(to, began.time), Math.max(to, began.time));
  }
  rows.addEventListener("pointerup", end); rows.addEventListener("pointercancel", function () { if (shade) shade.remove(); from = null; shade = null; });
  // A drag that ended over a span is not a press of that span.
  rows.addEventListener("click", function (event) { if (rows.dataset.dragged) { event.stopPropagation(); event.preventDefault(); delete rows.dataset.dragged; } }, true);
}
function drawWorkTimeline(view, held, again) {
  var box = el("div", "wtl"), details = el("div", "wtl-open"), bar = el("div", "wtl-bar"), fresh = el("button", "wtl-act", t("ui.next.wtl.refresh"));
  details.hidden = true; fresh.type = "button"; fresh.onclick = again;
  if (!view.rows.length || typeof view.from !== "number") { box.appendChild(el("div", "why", t("ui.next.wtl.none"))); bar.appendChild(fresh); box.appendChild(bar); return box; }
  if (view.partial) box.appendChild(el("div", "why", t("ui.next.calls.partial")));
  if (view.truncated) box.appendChild(el("div", "why", t("ui.next.diag.truncated")));
  function pick(row, span) {
    held.call = span.call; held.at = span.at;
    paint();
    var close = el("button", "quiet", t("ui.next.ctx.close")), wait = el("div", "why", t("ui.next.calls.loading")), from = document.activeElement;
    close.type = "button"; close.onclick = function () { held.call = ""; details.hidden = true; details.replaceChildren(); paint(); if (from && from.isConnected) from.focus(); };
    details.hidden = false; details.replaceChildren(close, el("div", "why", wtlSpanTitle(span)), wait);
    if (!row.where || !span.turn) { wait.textContent = t("ui.next.calls.none"); return; }
    getJson(callsUrl(row.where.agentId, row.where.conversation, span.turn) + (row.where.job ? "&job=" + encodeURIComponent(row.where.job) : "")).then(function (got) {
      if (held.call !== span.call) return;
      var call = got.calls.filter(function (one) { return one.id === span.call; })[0];
      if (!call) { wait.textContent = t("ui.next.calls.none"); return; }
      var card = drawModelCall(call); card.open = true; wait.replaceWith(card);
    }, function () { if (held.call === span.call) wait.textContent = t("ui.next.calls.error"); });
  }
  var rowsBox = el("div", "wtl-rows"), scroll = el("div", "wtl-scroll"), note = el("span", "why");
  function paint() {
    var chosen = held.window, lo = chosen ? chosen[0] : view.from, hi = chosen ? chosen[1] : Math.max(view.to, view.from + 1);
    var busy = function (row) { return !chosen || wtlBusy(row, lo, hi); };
    var placed = view.rows.filter(function (row) { return !row.noStart && busy(row); }), apart = view.rows.filter(function (row) { return row.noStart && busy(row); });
    rowsBox.replaceChildren(wtlAxis(lo, hi));
    placed.forEach(function (row) { rowsBox.appendChild(wtlRow(row, lo, hi, held, pick)); });
    if (apart.length) {
      var head = el("div", "wtl-group", t("ui.next.wtl.noStart")); rowsBox.appendChild(head); rowsBox.appendChild(el("div", "why", t("ui.next.wtl.noStartWhy")));
      apart.forEach(function (row) { rowsBox.appendChild(wtlRow(row, lo, hi, held, pick)); });
    }
    note.textContent = chosen ? t("ui.next.wtl.window", {from:wtlClock(lo, hi - lo), to:wtlClock(hi, hi - lo), shown:placed.length + apart.length, all:view.rows.length}) : t("ui.next.wtl.dragHint");
    clear.hidden = !chosen;
  }
  var clear = el("button", "wtl-act", t("ui.next.wtl.clear")); clear.type = "button";
  clear.onclick = function () { held.window = null; paint(); fresh.focus(); };
  wtlDrag(rowsBox, function () { return held.window || [view.from, Math.max(view.to, view.from + 1)]; }, function (from, to) { held.window = [from, to]; paint(); clear.focus(); });
  box.appendChild(wtlFacts(view, pick)); box.appendChild(wtlLegend());
  bar.appendChild(note); bar.appendChild(clear); bar.appendChild(fresh); box.appendChild(bar);
  scroll.appendChild(rowsBox); box.appendChild(scroll); box.appendChild(details);
  scroll.addEventListener("scroll", function () { held.scroll = scroll.scrollLeft; });
  paint();
  box.settle = function () { scroll.scrollLeft = held.scroll || 0; };
  return box;
}
/** The button and the place the timeline opens in. "address" is what it is read from, and what its choices are kept under. */
function timelineEntry(address) {
  var open = el("button", "quiet", t("ui.next.wtl.open")), hold = el("div"), held = wtlHeld(address);
  open.type = "button"; open.dataset.timeline = "1"; hold.hidden = true; open.setAttribute("aria-expanded", "false");
  function read() {
    var pending = el("div", "why", t("ui.next.calls.loading")); hold.replaceChildren(pending);
    getJson(address).then(function (view) {
      if (hold.firstChild !== pending) return;
      var box = drawWorkTimeline(view, held, read); hold.replaceChildren(box); if (box.settle) box.settle();
    }, function () { if (hold.firstChild === pending) pending.textContent = t("ui.next.calls.error"); });
  }
  function show(on) {
    held.open = on; hold.hidden = !on; open.setAttribute("aria-expanded", String(on));
    if (on) read(); else hold.replaceChildren();
  }
  open.onclick = function () { show(hold.hidden); };
  if (held.open) show(true);
  return [open, hold];
}
`;
