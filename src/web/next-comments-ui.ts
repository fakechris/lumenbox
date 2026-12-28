/**
 * Anchored comments on the page (INV-3346, docs/79 §13): a delivered text file's lines, a picture's region, a card's
 * component or a Table's row. The person turns commenting on, points, writes; the threads sit under what they are on,
 * with the agent's answers in them, and "send" puts the unsent ones to the agent whose work it is
 * (comment-routes.ts). What the page holds is by target, in the page's store (`store.ui.comments`), and read again when
 * the server says a thread changed (`comments_changed`).
 */

export const NEXT_COMMENTS_JS = `
function commentKey(target) {
  return target.kind === "deliverable" ? "d:" + target.taskId + "/" + target.deliveryId : "s:" + target.agentId + "/" + target.conversation + "/" + target.surfaceId;
}

function commentQuery(target) {
  var q = target.kind === "deliverable" ? { task: target.taskId, delivery: target.deliveryId } : { agent: target.agentId, conversation: target.conversation, surface: target.surfaceId };
  return Object.keys(q).map(function (k) { return k + "=" + encodeURIComponent(q[k]); }).join("&");
}

/** One target's threads and the node they are drawn in; made once and kept, so a redraw moves the same node. */
function commentState(target) {
  var key = commentKey(target), state = store.ui.comments[key];
  if (!state) state = store.ui.comments[key] = { target: target, threads: [], box: el("div", "comments"), pick: null, on: false, marks: null };
  return state;
}

function loadComments(state) {
  return readLatest(slotIn(state, "read"), "/api/comments?" + commentQuery(state.target), function (got) {
    state.threads = got.threads || [];
    drawComments(state);
    if (state.marks) state.marks();
  }, function () { state.threads = []; drawComments(state); });
}

/** The server said a thread changed: read again what is held for that work, through the page's own access. */
function commentsChanged(event) {
  Object.keys(store.ui.comments).forEach(function (key) {
    var state = store.ui.comments[key], target = state.target;
    if (target.kind === "deliverable" ? event.taskId === target.taskId : event.agentId === target.agentId && event.conversation === target.conversation) loadComments(state);
  });
}

/** Where an anchor points, as the thread heads it. */
function anchorLabel(anchor) {
  if (anchor.kind === "lines") {
    var lines = anchor.from === anchor.to ? t("ui.next.comments.line", { from: anchor.from }) : t("ui.next.comments.lines", { from: anchor.from, to: anchor.to });
    return anchor.column ? lines + " · " + t("ui.next.comments.column", { column: anchor.column }) : lines;
  }
  if (anchor.kind === "region") return t("ui.next.comments.region");
  return t("ui.next.comments.component", { id: anchor.componentId }) + (anchor.row !== undefined ? " · " + t("ui.next.comments.row", { row: anchor.row }) : "");
}

function commentWhen(iso) {
  var at = new Date(iso || "");
  return isNaN(at.getTime()) ? "" : at.toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

function commentThreadNode(state, thread) {
  var node = el("div", "comment-thread");
  if (thread.status === "resolved") node.classList.add("resolved");
  node.dataset.comment = thread.id;
  var quote = thread.anchor.kind !== "region" && thread.anchor.quote ? " · “" + thread.anchor.quote + "”" : "";
  node.appendChild(el("div", "why", anchorLabel(thread.anchor) + quote));
  thread.entries.forEach(function (entry) { node.appendChild(el("div", "comment-entry" + (entry.agent ? " agent" : ""), entry.name + ": " + entry.text)); });
  node.appendChild(el("div", "why", thread.status === "resolved" ? t("ui.next.comments.resolvedBy", { name: thread.resolvedName || "" })
    : thread.queued ? t("ui.next.comments.queued", { at: commentWhen(thread.queued.at) })
    : thread.sent ? t("ui.next.comments.sent", { at: commentWhen(thread.sent.at) }) : t("ui.next.comments.unsent")));
  var row = el("div", "comment-actions"), input = el("input", "");
  input.placeholder = t("ui.next.comments.reply"); input.dataset.editKey = "comment:" + thread.id + ":reply";
  var reply = el("button", "act", t("ui.next.comments.reply"));
  reply.addEventListener("click", function () {
    if (!input.value.trim()) return;
    postJson("/api/comments/reply", { id: thread.id, text: input.value }).then(function () { loadComments(state); }, failed);
  });
  var flip = el("button", "act", thread.status === "resolved" ? t("ui.next.comments.reopen") : t("ui.next.comments.resolve"));
  flip.addEventListener("click", function () {
    postJson("/api/comments/status", { id: thread.id, status: thread.status === "resolved" ? "open" : "resolved" }).then(function () { loadComments(state); }, failed);
  });
  row.appendChild(input); row.appendChild(reply); row.appendChild(flip);
  node.appendChild(row);
  return node;
}

function commentComposer(state) {
  var box = el("div", "comment-composer"), text = el("textarea", "");
  text.placeholder = t("ui.next.comments.placeholder"); text.dataset.editKey = "comment:new"; // sent, the composer closes
  box.appendChild(el("div", "why", anchorLabel(state.pick) + (state.pick.quote ? " · “" + state.pick.quote + "”" : "")));
  box.appendChild(text);
  var add = el("button", "act", t("ui.next.comments.add")), cancel = el("button", "act", t("ui.next.comments.cancel"));
  add.addEventListener("click", function () {
    if (!text.value.trim()) return;
    postJson("/api/comments", { target: state.target, anchor: state.pick, text: text.value }).then(function () { state.pick = null; loadComments(state); }, failed);
  });
  cancel.addEventListener("click", function () { state.pick = null; drawComments(state); });
  box.appendChild(add); box.appendChild(cancel);
  setTimeout(function () { text.focus(); }, 0);
  return box;
}

/** The threads under what they are on, the composer when something is picked, and "send" for the open ones not yet sent. */
function drawComments(state) {
  var box = state.box;
  box.replaceChildren();
  if (state.pick) box.appendChild(commentComposer(state));
  state.threads.forEach(function (thread) { box.appendChild(commentThreadNode(state, thread)); });
  var unsent = state.threads.filter(function (thread) { return thread.status === "open" && !thread.sent && !thread.queued; });
  if (!unsent.length) return;
  var send = el("button", "act", t("ui.next.comments.send", { n: unsent.length }));
  send.classList.add("primary");
  send.addEventListener("click", function () {
    send.disabled = true;
    postJson("/api/comments/send", { ids: unsent.map(function (thread) { return thread.id; }) }).then(function (got) {
      toast(got.outcome === "queued" ? t("ui.next.comments.queuedToast") : t("ui.next.comments.sentToast"));
      loadComments(state);
    }, function (error) { send.disabled = false; failed(error); });
  });
  box.appendChild(send);
}

function pickComment(state, anchor) { state.pick = anchor; drawComments(state); }

/** One CSV line's cells, quotes honoured. */
function csvCells(line) {
  var cells = [], cell = "", quoted = false;
  for (var i = 0; i < line.length; i++) {
    var c = line.charAt(i);
    if (quoted) { if (c === '"' && line.charAt(i + 1) === '"') { cell += '"'; i++; } else if (c === '"') quoted = false; else cell += c; }
    else if (c === '"') quoted = true; else if (c === ",") { cells.push(cell); cell = ""; } else cell += c;
  }
  cells.push(cell);
  return cells;
}

/** A text file as numbered lines a click comments on: a line, a Shift-click range, or a CSV cell with its column. */
function commentableText(state, text, csv) {
  var view = el("div", "comment-lines"), lines = text.split("\\n"), header = csv ? csvCells(lines[0] || "") : [], last = 0;
  lines.forEach(function (line, index) {
    var n = index + 1, row = el("div", "comment-line");
    row.dataset.line = String(n);
    row.appendChild(el("span", "line-no", String(n)));
    var body = el("span", "line-text");
    if (csv) csvCells(line).forEach(function (cell, at) {
      var span = el("span", "csv-cell", cell);
      span.addEventListener("click", function (event) {
        event.stopPropagation(); last = n;
        pickComment(state, { kind: "lines", from: n, to: n, quote: cell.slice(0, 300), column: header[at] || String(at + 1) });
      });
      body.appendChild(span);
    }); else body.textContent = line;
    row.appendChild(body);
    row.addEventListener("click", function (event) {
      var from = event.shiftKey && last ? Math.min(last, n) : n, to = event.shiftKey && last ? Math.max(last, n) : n;
      last = n;
      pickComment(state, { kind: "lines", from: from, to: to, quote: lines.slice(from - 1, to).join("\\n").slice(0, 300) });
    });
    view.appendChild(row);
  });
  state.marks = function () {
    view.querySelectorAll(".comment-line.commented").forEach(function (node) { node.classList.remove("commented"); });
    state.threads.forEach(function (thread) {
      if (thread.status !== "open" || thread.anchor.kind !== "lines") return;
      for (var n = thread.anchor.from; n <= thread.anchor.to; n++) { var node = view.querySelector('[data-line="' + n + '"]'); if (node) node.classList.add("commented"); }
    });
  };
  state.marks();
  return view;
}

/** A picture a drag comments on: the region, as fractions of the picture. */
function commentablePicture(state, img) {
  var frame = el("div", "comment-picture"), box = el("div", "comment-region"), start = null;
  frame.appendChild(img); frame.appendChild(box); box.hidden = true;
  function at(event) { var r = img.getBoundingClientRect(); return { x: Math.min(1, Math.max(0, (event.clientX - r.left) / r.width)), y: Math.min(1, Math.max(0, (event.clientY - r.top) / r.height)) }; }
  function show(a, b) {
    var x = Math.min(a.x, b.x), y = Math.min(a.y, b.y), w = Math.abs(a.x - b.x), h = Math.abs(a.y - b.y);
    box.hidden = false; box.style.left = x * 100 + "%"; box.style.top = y * 100 + "%"; box.style.width = w * 100 + "%"; box.style.height = h * 100 + "%";
    return { kind: "region", x: x, y: y, w: w, h: h };
  }
  frame.addEventListener("mousedown", function (event) { if (!state.on) return; event.preventDefault(); start = at(event); });
  frame.addEventListener("mousemove", function (event) { if (start) show(start, at(event)); });
  frame.addEventListener("mouseup", function (event) {
    if (!start) return;
    var region = show(start, at(event)); start = null;
    if (region.w > 0.01 && region.h > 0.01) pickComment(state, region);
  });
  return frame;
}

/** The component a click on a card landed in, and the Table row when it was one: read off the rendered element itself. */
function cardAnchorAt(node, stop) {
  var row, id;
  for (var n = node; n && n !== stop; n = n.parentNode) {
    if (row === undefined && n.dataset && n.dataset.rowKey !== undefined) row = n;
    var model = n.context && n.context.componentModel;
    if (model && model.id) { id = model.id; break; }
  }
  if (!id) return null;
  var cells = row ? Array.prototype.map.call(row.children, function (cell) { return String(cell.textContent || "").trim(); }).filter(Boolean) : null;
  var quote = (cells ? cells.join(" · ") : String(n.textContent || "")).replace(/\\s+/g, " ").trim().slice(0, 300);
  return row ? { kind: "component", componentId: id, row: row.dataset.rowKey, quote: quote } : { kind: "component", componentId: id, quote: quote };
}

/** The rendered element of a component on a card, and the row when the anchor names one. */
function cardNodeFor(root, anchor) {
  var found = null;
  root.querySelectorAll("*").forEach(function (n) { if (!found && n.context && n.context.componentModel && n.context.componentModel.id === anchor.componentId) found = n; });
  if (found && anchor.row !== undefined) found = found.querySelector('tr[data-row-key="' + String(anchor.row).replace(/"/g, '\\\\"') + '"]');
  return found;
}

/** Commenting on a card: a head button turns it on; a click in the card then picks what it landed on instead of pressing it. */
function cardComments(item, agentId) {
  if (item.comments) return item.comments;
  var state = commentState({ kind: "surface", agentId: agentId, conversation: item.conversation, surfaceId: item.id });
  var toggle = el("button", "act", t("ui.next.comments.toggle")), hint = el("div", "why", t("ui.next.comments.hintCard"));
  toggle.classList.add("comment-toggle");
  hint.hidden = true;
  toggle.addEventListener("click", function () {
    state.on = !state.on;
    toggle.textContent = state.on ? t("ui.next.comments.stop") : t("ui.next.comments.toggle");
    hint.hidden = !state.on; item.node.classList.toggle("commenting", state.on);
  });
  item.body.addEventListener("click", function (event) {
    if (!state.on) return;
    event.preventDefault(); event.stopPropagation();
    var anchor = cardAnchorAt(event.target, item.body);
    if (anchor) pickComment(state, anchor);
  }, true);
  state.marks = function () {
    item.body.querySelectorAll(".commented").forEach(function (node) { node.classList.remove("commented"); });
    state.threads.forEach(function (thread) {
      if (thread.status !== "open" || thread.anchor.kind !== "component") return;
      var node = cardNodeFor(item.body, thread.anchor);
      if (node) node.classList.add("commented");
    });
  };
  // Below the card, not in its head: the head's text is set again on every draw.
  var tools = el("div", "comment-tools");
  tools.appendChild(toggle);
  item.node.appendChild(tools); item.node.appendChild(hint); item.node.appendChild(state.box);
  loadComments(state);
  return item.comments = state;
}
`;

export const NEXT_COMMENTS_CSS = `
.comments { display: flex; flex-direction: column; gap: 6px; }
.comment-thread { border-left: 3px solid var(--accent); padding: 4px 8px; display: flex; flex-direction: column; gap: 3px; }
.comment-thread.resolved { opacity: .6; border-left-color: var(--line, #ccc); }
.comment-entry.agent { color: var(--accent); }
.comment-actions { display: flex; gap: 6px; align-items: center; } .comment-actions input { flex: 1; min-width: 0; }
.comment-composer { display: flex; flex-direction: column; gap: 4px; } .comment-composer textarea { min-height: 3em; }
.comment-lines { font-family: var(--mono, monospace); font-size: 12px; max-height: 420px; overflow: auto; cursor: pointer; }
.comment-line { display: flex; gap: 8px; white-space: pre-wrap; } .comment-line:hover { background: var(--accent-soft, rgba(0,0,0,.05)); }
.comment-line .line-no { color: var(--muted, #888); min-width: 3ch; text-align: right; user-select: none; }
.comment-line.commented, .commented { background: var(--warn-soft, #fff3cd); outline: 1px dashed var(--warn, #d9a400); }
.csv-cell + .csv-cell::before { content: ","; color: var(--muted, #888); }
.csv-cell:hover { text-decoration: underline; }
.comment-picture { position: relative; display: inline-block; } .comment-picture img { display: block; max-width: 100%; }
.comment-region { position: absolute; border: 2px solid var(--warn, #d9a400); background: rgba(217,164,0,.12); pointer-events: none; }
.card-plain.commenting { outline: 1px dashed var(--accent); } .comment-tools { display: flex; justify-content: flex-end; }
.comment-toggle { width: auto; align-self: flex-start; } .card-plain.commenting [class] { cursor: crosshair; }
`;
