/**
 * The conversation's context at a glance (INV-3406), opened from a turn's call details: what fills the latest request, one
 * column per request, where the time went and the tool calls. The numbers are the host's (context-view.ts); here they are
 * drawn. A column opens the same call card the turn's own details show.
 */
export const NEXT_CONTEXT_VIEW_CSS = `
.ctx { --f-instructions:#257de0; --f-tools:#f47230; --f-summary:#00b894; --f-person:#f2a600; --f-host:#ee7fac; --f-assistant:#008a17; --f-results:#6a4ce2; --f-images:#ec4647; --f-history:#8b8d94;
  margin: 8px 0; padding: 12px; border: 1px solid var(--border); border-radius: 10px; background: var(--bg); color: var(--text); font-size: 13px; line-height: 1.5; min-width: 0; }
html[data-theme="dark"] .ctx { --f-instructions:#338ced; --f-tools:#e76624; --f-summary:#00a888; --f-person:#d28e05; --f-host:#e24d8b; --f-assistant:#0aac23; --f-results:#9887ef; --f-images:#eb6263; --f-history:#85878f; }
.ctx h4 { margin: 16px 0 4px; font-size: 13px; font-weight: 600; }
.ctx .why { color: var(--muted); } .ctx-steps li > .why, .ctx-pick > .why { display: inline; }
.ctx-notable { margin: 0 0 12px; padding: 0 0 10px; border-bottom: 1px solid var(--border); } .ctx-notable h4 { margin-top: 0; }
.ctx-notable ul { margin: 0; padding: 0; list-style: none; } .ctx-notable li { padding: 4px 0; overflow-wrap: anywhere; }
.ctx-facts { margin: 0; display: grid; grid-template-columns: max-content minmax(0,1fr); gap: 2px 12px; }
.ctx-facts dt { color: var(--muted); } .ctx-facts dd { margin: 0; }
.ctx button.ctx-go { padding: 0; border: 0; background: none; color: inherit; font: inherit; text-align: left; text-decoration: underline; text-underline-offset: 3px; cursor: pointer; }
.ctx-bar { position: relative; margin: 14px 0 6px; height: 14px; border-radius: 4px; background: color-mix(in srgb, var(--text) 8%, var(--bg)); }
.ctx-parts { display: flex; gap: 2px; height: 100%; }
.ctx-parts span { min-width: 1px; border-radius: 2px; }
.ctx-line { position: absolute; top: -5px; bottom: -5px; border-left: 2px dashed var(--soft); }
.ctx-legend { display: flex; flex-wrap: wrap; gap: 2px 14px; margin: 6px 0; padding: 0; list-style: none; }
.ctx-legend i { display: inline-block; width: 10px; height: 10px; margin-right: 5px; border-radius: 2px; }
.ctx-scroll { overflow-x: auto; padding: 2px 2px 6px; }
.ctx-cols { display: flex; align-items: stretch; width: max-content; min-width: 100%; }
.ctx-col { flex: 0 0 auto; width: 12px; padding: 0 1px; border: 0; background: none; color: var(--text); font: inherit; cursor: pointer; }
.ctx-cols.few .ctx-col { width: 24px; padding: 0 2px; }
.ctx-col.turn { box-sizing: content-box; margin-left: 4px; border-left: 1px solid var(--border-strong); padding-left: 4px; }
.ctx-col:hover, .ctx-col[aria-pressed="true"] { background: color-mix(in srgb, var(--text) 10%, transparent); }
.ctx-col:focus-visible, .ctx button:focus-visible { outline: 2px solid var(--blue); outline-offset: 1px; }
.ctx-marks { display: flex; flex-direction: column; justify-content: flex-end; height: 34px; font-size: 10px; line-height: 11px; text-align: center; }
.ctx-stack { position: relative; display: flex; flex-direction: column-reverse; gap: 1px; height: 120px; border-bottom: 1px solid var(--border-strong); }
.ctx-stack span { flex: 0 0 auto; } .ctx-stack span:last-of-type { border-radius: 2px 2px 0 0; }
.ctx-stack b { position: absolute; left: -1px; right: -1px; border-top: 1.5px dashed var(--soft); }
.ctx-stack.blank::after { content: ""; position: absolute; inset: auto 0 0; height: 16px; border: 1px dashed var(--muted); border-bottom: 0; }
.ctx-strip { position: relative; display: block; height: 28px; margin-top: 4px; }
.ctx-strip span { position: absolute; inset: auto 0 0; background: var(--muted); border-radius: 2px 2px 0 0; }
.ctx-strip.blank { border-bottom: 1px dashed var(--muted); }
.ctx-readout { min-height: 4.5em; margin: 4px 0; }
.ctx-pick { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; margin: 4px 0; }
.ctx-pick button { padding: 2px 9px; border: 1px solid var(--border-strong); border-radius: 999px; background: none; color: var(--text); font: inherit; font-size: 12px; cursor: pointer; }
.ctx-pick button[aria-pressed="true"] { background: var(--accent); border-color: var(--accent); color: var(--bg); }
.ctx-time { display: grid; grid-template-columns: max-content minmax(0,1fr) max-content; gap: 4px 10px; align-items: center; }
.ctx-time i { display: block; height: 8px; min-width: 1px; border-radius: 0 3px 3px 0; background: var(--f-instructions); }
.ctx-steps { max-height: 260px; margin: 6px 0 0; padding: 0; overflow-y: auto; list-style: none; }
.ctx-steps li { padding: 4px 0; border-bottom: 1px solid var(--border); overflow-wrap: anywhere; }
.ctx-table { max-height: 320px; overflow: auto; } .ctx-table table { border-collapse: collapse; font-variant-numeric: tabular-nums; }
.ctx-table :is(th,td) { padding: 3px 10px 3px 0; text-align: left; white-space: nowrap; border-bottom: 1px solid var(--border); }
.ctx-open { margin: 8px 0; padding: 0 10px 8px; border: 1px solid var(--border-strong); border-radius: 8px; background: var(--surface); }
@media (forced-colors: active) { .ctx-parts span, .ctx-stack span, .ctx-strip span, .ctx-legend i, .ctx-time i { forced-color-adjust: none; } }
`;

export const NEXT_CONTEXT_VIEW_JS = `
function ctxParts() { return ["instructions","tools","summary","person","host","assistant","results","images","history"]; }
function ctxNumber(n) { return typeof n === "number" ? Math.round(n).toLocaleString("en-US") : t("ui.next.ctx.unknown"); }
function ctxTime(ms) {
  if (typeof ms !== "number") return t("ui.next.ctx.unknown");
  if (ms < 1000) return Math.round(ms) + " ms";
  if (ms < 60000) return (ms / 1000).toFixed(1) + " s";
  var s = Math.round(ms / 1000);
  return s < 3600 ? t("ui.next.ctx.minutes", {m:Math.floor(s / 60), s:s % 60})
    : t("ui.next.ctx.hours", {h:Math.floor(s / 3600), m:Math.floor((s % 3600) / 60)});
}
function ctxShare(part, whole) {
  var share = 100 * part / whole;
  return share > 0 && share < 1 ? "<1%" : Math.round(share) + "%";
}
function ctxFailed(status) { return status === "failed" || status === "timeout"; }
function ctxStepName(step) { return step.name || t("ui.next.ctx.steps.unnamed"); }
function ctxStepState(step) { return step.status ? t("ui.next.ctx.state." + step.status) : t("ui.next.ctx.unknown"); }
function ctxMarks(r) {
  var marks = [];
  if (r.compacted) marks.push(["▼", t("ui.next.calls." + r.compacted.how, {count:r.compacted.covers})]);
  if (r.changedFrom) marks.push(["◆", t("ui.next.ctx.changedFrom", {name:r.changedFrom})]);
  if (ctxFailed(r.status)) marks.push(["✕", t("ui.next.calls." + r.status) + (r.failure ? " (" + r.failure + ")" : "")]);
  return marks;
}
function ctxPieces(r) {
  return ctxParts().filter(function (k) { return r.fills && r.fills[k] > 0; });
}
function ctxLines(r, n) {
  var head = [t("ui.next.ctx.request", {n:n}), new Date(r.at).toLocaleString(), r.model, r.status ? t("ui.next.calls." + r.status) : t("ui.next.calls.unknown")];
  if (r.cause) head.push(t("ui.next.ctx.trigger", {kind:t("ui.next.ctx.cause." + r.cause.kind)}));
  var size = [r.fills ? t("ui.next.ctx.total", {tokens:ctxNumber(r.total)}) : t("ui.next.ctx.fill.history") + " " + t("ui.next.ctx.unknown"),
    t("ui.next.ctx.reported", {tokens:ctxNumber(r.reported)}), t("ui.next.ctx.duration") + " " + ctxTime(r.ms),
    t("ui.next.ctx.cache") + " " + (typeof r.cacheShare === "number" ? ctxShare(r.cacheShare, 1) : t("ui.next.ctx.unknown"))];
  var parts = ctxPieces(r).map(function (k) { return t("ui.next.ctx.fill." + k) + " " + ctxNumber(r.fills[k]); });
  return [head, size, parts, ctxMarks(r).map(function (m) { return m[0] + " " + m[1]; })].filter(function (l) { return l.length; })
    .map(function (l) { return l.join(" · "); });
}
function ctxGo(text, run) {
  var go = el("button", "ctx-go", text); go.type = "button"; go.onclick = run; return go;
}
function ctxFacts(view, numbers, pick) {
  var list = el("dl", "ctx-facts"), last = view.largest && view.requests[numbers[view.largest.request] - 1];
  function fact(key, nodes) {
    list.appendChild(el("dt", "", t("ui.next.ctx." + key)));
    var value = el("dd"); nodes.forEach(function (node, i) { if (i) value.appendChild(el("span", "", " · ")); value.appendChild(node); }); list.appendChild(value);
  }
  function jump(text, id) { return ctxGo(text, function () { pick(id); }); }
  fact("largest", [last ? jump(t("ui.next.ctx.largestValue", {name:t("ui.next.ctx.fill." + view.largest.fill), tokens:ctxNumber(view.largest.tokens),
    share:ctxShare(view.largest.tokens, last.total)}), last.id) : el("span", "why", t("ui.next.ctx.unknown"))]);
  var cut = view.requests.filter(function (r) { return r.compacted && r.compacted.how !== "images"; });
  fact("compactions", cut.length ? cut.slice(-5).map(function (r) { return jump(t("ui.next.ctx.compactedAt", {n:numbers[r.id]}), r.id); })
    : [el("span", "", t("ui.next.ctx.compactedNone"))]);
  var slow = view.slowest;
  fact("slowest", [slow ? jump(t("ui.next.ctx.slowestValue", {name:slow.name || t("ui.next.ctx.steps.unnamed"), time:ctxTime(slow.ms), n:numbers[slow.request]}), slow.request)
    : el("span", "why", t("ui.next.ctx.unknown"))]);
  return list;
}
function ctxNoticed(n) {
  if (n.rule === "repeatedFailure") return t("ui.next.ctx.note." + (n.partial ? "seenFailing" : "repeated"), {source:t("ui.next.ctx.cause." + n.source), id:n.id, count:n.count}) +
    (n.failure ? t("ui.next.ctx.note.alike", {failure:t("ui.next.ctx.failure." + n.failure)}) : "");
  if (n.rule === "cacheAfterCompaction") return t("ui.next.ctx.note.cache", {count:n.count, before:ctxShare(n.before, 1), after:ctxShare(n.after, 1)});
  if (n.rule === "fixedPart") return t("ui.next.ctx.note.fixed", {fixed:ctxNumber(n.fixed), threshold:ctxNumber(n.threshold)});
  if (n.rule === "slowStep") return t("ui.next.ctx.note.slow", {name:n.name || t("ui.next.ctx.steps.unnamed"), time:ctxTime(n.ms)});
  if (n.rule === "failingTool") return t("ui.next.ctx.note.failing", {name:n.name || t("ui.next.ctx.steps.unnamed"), count:n.count, calls:n.calls});
  return (n.configured === undefined ? t("ui.next.ctx.note.used", {used:ctxNumber(n.used)})
    : t("ui.next.ctx.note.threshold", {used:ctxNumber(n.used), configured:ctxNumber(n.configured)})) + (n.held ? t("ui.next.ctx.note.held") : "");
}
function ctxNotable(view, numbers, pick) {
  var box = el("div", "ctx-notable"), list = el("ul");
  box.appendChild(el("h4", "", t("ui.next.ctx.notable")));
  view.notable.forEach(function (n) {
    var row = el("li", "", ctxNoticed(n)), from = new Date(n.from).toLocaleString(), to = new Date(n.to).toLocaleString();
    var where = el("div", "why", (from === to ? from : from + " – " + to) + " · ");
    // The first and the last of them bound the span; the columns between show the rest.
    [n.requests[0], n.requests[n.requests.length - 1]].filter(function (id, i, all) { return all.indexOf(id) === i; }).forEach(function (id, i) {
      if (i) where.appendChild(el("span", "", " · "));
      where.appendChild(ctxGo(t("ui.next.ctx.request", {n:numbers[id]}), function () { pick(id); }));
    });
    row.appendChild(where); list.appendChild(row);
  });
  box.appendChild(list);
  return box;
}
function ctxOccupancy(box, r) {
  box.appendChild(el("h4", "", t("ui.next.ctx.latest")));
  if (!r) { box.appendChild(el("div", "why", t("ui.next.ctx.unknown"))); return; }
  var words = [t("ui.next.ctx.total", {tokens:ctxNumber(r.total)})];
  words.push(r.window ? t("ui.next.ctx.window", {tokens:ctxNumber(r.window), source:r.windowSource ? t("ui.next.ctx.windowSource." + r.windowSource) : t("ui.next.ctx.sourceUnknown"), share:ctxShare(r.total, r.window)})
    : t("ui.next.ctx.windowUnknown"));
  words.push(t("ui.next.ctx.reported", {tokens:ctxNumber(r.reported)}));
  box.appendChild(el("div", "", words.join(" · ")));
  var full = Math.max(r.window || 0, r.total, r.window ? 0 : r.line * 1.05) || 1;
  var bar = el("div", "ctx-bar"), parts = el("div", "ctx-parts"), legend = el("ul", "ctx-legend");
  parts.style.width = (100 * r.total / full) + "%";
  ctxPieces(r).forEach(function (k) {
    var name = t("ui.next.ctx.fill." + k), piece = el("span"), item = el("li"), key = el("i");
    piece.style.flex = r.fills[k] + " 1 0"; piece.style.background = key.style.background = "var(--f-" + k + ")";
    piece.title = name + " " + ctxNumber(r.fills[k]);
    parts.appendChild(piece); item.appendChild(key); item.appendChild(el("span", "", name + " " + ctxNumber(r.fills[k]))); legend.appendChild(item);
  });
  bar.appendChild(parts);
  if (r.line <= full) { var line = el("div", "ctx-line"); line.style.left = (100 * r.line / full) + "%"; bar.appendChild(line); }
  bar.setAttribute("aria-hidden", "true");
  box.appendChild(bar);
  box.appendChild(el("div", "why", "┆ " + t("ui.next.ctx.line", {tokens:ctxNumber(r.threshold),
    source:[r.thresholdSource ? t("ui.next.ctx.source." + r.thresholdSource) : t("ui.next.ctx.sourceUnknown")].concat(r.thresholdHeld ? [t("ui.next.ctx.lineHeld")] : []).join(", ")})));
  box.appendChild(legend);
}
function ctxStrip(col, r, kind, top) {
  var strip = col.lastChild, value = kind === "cache" ? r.cacheShare : r.ms;
  strip.replaceChildren(); strip.className = "ctx-strip" + (typeof value === "number" ? "" : " blank");
  if (typeof value !== "number" || !value || !top) return;
  var fill = el("span"); fill.style.height = Math.max(3, 100 * value / top) + "%"; strip.appendChild(fill);
}
function ctxPicker(options, now, choose) {
  var nodes = options.map(function (option) {
    var node = el("button", "", option[1]); node.type = "button";
    node.setAttribute("aria-pressed", String(option[0] === now));
    node.onclick = function () { nodes.forEach(function (other) { other.setAttribute("aria-pressed", String(other === node)); }); choose(option[0]); };
    return node;
  });
  return nodes;
}
function ctxTimeline(box, view, pick) {
  box.appendChild(el("h4", "", t("ui.next.ctx.timeline")));
  box.appendChild(el("div", "why", t("ui.next.ctx.keys")));
  var most = Math.max.apply(null, view.requests.map(function (r) { return r.total || 0; })) || 1;
  var used = ctxParts().filter(function (k) { return view.requests.some(function (r) { return r.fills && r.fills[k] > 0; }); });
  var legend = el("ul", "ctx-legend");
  used.forEach(function (k) {
    var item = el("li"), key = el("i"); key.style.background = "var(--f-" + k + ")";
    item.appendChild(key); item.appendChild(el("span", "", t("ui.next.ctx.fill." + k))); legend.appendChild(item);
  });
  box.appendChild(legend);
  box.appendChild(el("div", "why", t("ui.next.ctx.top", {value:"≈ " + ctxNumber(most)})));
  var scroll = el("div", "ctx-scroll"), cols = el("div", "ctx-cols" + (view.requests.length <= 20 ? " few" : "")), readout = el("div", "ctx-readout why", t("ui.next.ctx.hint"));
  var nodes = view.requests.map(function (r, i) {
    var col = el("button", "ctx-col" + (i && view.requests[i - 1].turnId !== r.turnId ? " turn" : ""));
    col.type = "button"; col.tabIndex = i === view.requests.length - 1 ? 0 : -1;
    var lines = ctxLines(r, i + 1);
    col.setAttribute("aria-label", lines.join(". ")); col.setAttribute("aria-pressed", "false");
    var marks = el("div", "ctx-marks"); ctxMarks(r).forEach(function (m) { marks.appendChild(el("span", "", m[0])); });
    var stack = el("div", "ctx-stack" + (r.fills ? "" : " blank"));
    ctxPieces(r).forEach(function (k) {
      var piece = el("span"); piece.style.height = (100 * r.fills[k] / most) + "%"; piece.style.background = "var(--f-" + k + ")"; stack.appendChild(piece);
    });
    if (r.fills && r.line <= most) { var line = el("b"); line.style.bottom = (100 * r.line / most) + "%"; stack.appendChild(line); }
    col.appendChild(marks); col.appendChild(stack); col.appendChild(el("span", "ctx-strip"));
    function show() { readout.replaceChildren.apply(readout, lines.map(function (l) { return el("div", "", l); })); }
    col.onmouseenter = show; col.onfocus = show;
    col.onclick = function () { pick(r.id); };
    cols.appendChild(col);
    return col;
  });
  cols.onkeydown = function (event) {
    var at = nodes.indexOf(event.target), to = {ArrowLeft:at - 1, ArrowRight:at + 1, Home:0, End:nodes.length - 1}[event.key];
    if (at < 0 || to === undefined || !nodes[to]) return;
    event.preventDefault(); nodes[at].tabIndex = -1; nodes[to].tabIndex = 0; nodes[to].focus();
  };
  scroll.appendChild(cols); box.appendChild(scroll);
  var slowest = Math.max.apply(null, view.requests.map(function (r) { return r.ms || 0; })), top = el("span", "why");
  function strip(kind) {
    view.requests.forEach(function (r, i) { ctxStrip(nodes[i], r, kind, kind === "cache" ? 1 : slowest); });
    top.textContent = t("ui.next.ctx.top", {value:kind === "cache" ? "100%" : ctxTime(slowest)});
  }
  var choose = el("div", "ctx-pick"); choose.appendChild(el("span", "why", t("ui.next.ctx.below")));
  ctxPicker([["duration", t("ui.next.ctx.duration")], ["cache", t("ui.next.ctx.cache")]], "duration", strip).forEach(function (node) { choose.appendChild(node); });
  choose.appendChild(top); box.appendChild(choose); strip("duration");
  box.appendChild(readout);
  return {nodes:nodes, scroll:scroll};
}
function ctxTimes(box, time) {
  box.appendChild(el("h4", "", t("ui.next.ctx.time")));
  var keys = ["model","tools","waiting","other"].concat(time.unknown ? ["unknown"] : []);
  var most = Math.max.apply(null, keys.map(function (k) { return time[k] || 0; })) || 1, grid = el("div", "ctx-time");
  keys.forEach(function (k) {
    var track = el("div"), bar = el("i"); bar.style.width = (100 * (time[k] || 0) / most) + "%"; if (time[k]) track.appendChild(bar);
    grid.appendChild(el("span", "", t("ui.next.ctx.time." + k))); grid.appendChild(track); grid.appendChild(el("span", "", ctxTime(time[k])));
  });
  box.appendChild(grid);
  if (time.unrecorded) box.appendChild(el("div", "why", t("ui.next.ctx.time.unrecorded", {count:time.unrecorded})));
}
function ctxSteps(box, view, pick) {
  var all = [];
  view.requests.forEach(function (r, i) { r.steps.forEach(function (s) { all.push({step:s, n:i + 1, id:r.id}); }); });
  box.appendChild(el("h4", "", t("ui.next.ctx.steps")));
  if (!all.length) { box.appendChild(el("div", "why", t("ui.next.ctx.steps.none"))); return; }
  var kinds = {all:all, failed:all.filter(function (x) { return x.step.status === "failed"; }),
    unknown:all.filter(function (x) { return !x.step.status || x.step.status === "unknown"; }),
    slow:all.filter(function (x) { return x.step.ms >= 10000; }).sort(function (a, b) { return b.step.ms - a.step.ms; })};
  var choose = el("div", "ctx-pick"), list = el("ul", "ctx-steps");
  function show(kind) {
    list.replaceChildren();
    if (!kinds[kind].length) list.appendChild(el("li", "why", t("ui.next.ctx.steps.none")));
    (kind === "all" ? kinds.all.slice().reverse() : kinds[kind]).forEach(function (x) {
      var s = x.step, row = el("li"), words = [ctxStepState(s), ctxTime(s.ms)];
      if (typeof s.waitedMs === "number") words.push(t("ui.next.ctx.steps.waited", {time:ctxTime(s.waitedMs)}));
      if (typeof s.chars === "number") words.push(t("ui.next.ctx.steps.size", {count:ctxNumber(s.chars)}));
      row.appendChild(ctxGo(ctxStepName(s), function () { pick(x.id); }));
      row.appendChild(el("span", "why", " · " + words.concat(t("ui.next.ctx.request", {n:x.n})).join(" · "))); list.appendChild(row);
    });
  }
  ctxPicker(["all","failed","unknown","slow"].filter(function (k) { return k !== "unknown" || kinds.unknown.length; })
    .map(function (k) { return [k, t("ui.next.ctx.steps." + k, {count:kinds[k].length})]; }), "all", show).forEach(function (node) { choose.appendChild(node); });
  box.appendChild(choose); box.appendChild(list); show("all");
}
function ctxTable(view) {
  var box = el("details"), hold = el("div", "ctx-table");
  box.appendChild(el("summary", "", t("ui.next.ctx.table"))); box.appendChild(hold);
  box.ontoggle = function () {
    if (!box.open || hold.firstChild) return;
    var table = el("table"), head = el("tr"), body = el("tbody"), top = el("thead");
    [t("ui.next.ctx.col.n"), t("ui.next.ctx.col.total"), t("ui.next.ctx.col.reported"), t("ui.next.ctx.duration"), t("ui.next.ctx.cache")]
      .concat(ctxParts().map(function (k) { return t("ui.next.ctx.fill." + k); }), t("ui.next.ctx.col.marks"))
      .forEach(function (text) { head.appendChild(el("th", "", text)); });
    view.requests.forEach(function (r, i) {
      var row = el("tr");
      [String(i + 1), ctxNumber(r.total), ctxNumber(r.reported), ctxTime(r.ms), typeof r.cacheShare === "number" ? ctxShare(r.cacheShare, 1) : t("ui.next.ctx.unknown")]
        .concat(ctxParts().map(function (k) { return ctxNumber(r.fills && r.fills[k]); }), ctxMarks(r).map(function (m) { return m[0] + " " + m[1]; }).join(" "))
        .forEach(function (text) { row.appendChild(el("td", "", text)); });
      body.appendChild(row);
    });
    top.appendChild(head); table.appendChild(top); table.appendChild(body); hold.appendChild(table);
  };
  return box;
}
function drawContextView(view, agentId, conversation) {
  var box = el("div", "ctx");
  if (view.partial) box.appendChild(el("div", "why", t("ui.next.calls.partial")));
  if (!view.requests.length) { box.appendChild(el("div", "why", t("ui.next.ctx.none"))); return box; }
  if (view.earlier) box.appendChild(el("div", "why", t("ui.next.ctx.earlier", {count:view.requests.length, earlier:view.earlier})));
  var numbers = {}, details = el("div", "ctx-open"), timeline, picked = "";
  view.requests.forEach(function (r, i) { numbers[r.id] = i + 1; });
  details.hidden = true;
  function mark(id) {
    timeline.nodes.forEach(function (node, i) { node.setAttribute("aria-pressed", String(view.requests[i].id === id)); });
  }
  function pick(id) {
    var from = document.activeElement, r = view.requests[numbers[id] - 1], close = el("button", "quiet", t("ui.next.ctx.close")), wait = el("div", "why", t("ui.next.calls.loading"));
    picked = id; mark(id);
    close.type = "button";
    close.onclick = function () { picked = ""; mark(""); details.hidden = true; details.replaceChildren(); if (from && from.isConnected) from.focus(); };
    details.hidden = false; details.replaceChildren(close, wait);
    var col = timeline.nodes[numbers[id] - 1];
    timeline.scroll.scrollLeft = Math.max(0, col.offsetLeft - timeline.scroll.clientWidth / 2);
    getJson(callsUrl(agentId, conversation, r.turnId)).then(function (got) {
      if (picked !== id) return;
      var row = got.calls.filter(function (call) { return call.id === id; })[0];
      if (!row) { wait.textContent = t("ui.next.calls.none"); return; }
      var card = drawModelCall(row); card.open = true; details.replaceChildren(close, card);
      close.focus({preventScroll:true}); if (details.scrollIntoView) details.scrollIntoView({block:"nearest"});
    }, function () { if (picked === id) wait.textContent = t("ui.next.calls.error"); });
  }
  if (view.notable.length) box.appendChild(ctxNotable(view, numbers, pick));
  box.appendChild(ctxFacts(view, numbers, pick));
  ctxOccupancy(box, view.requests.filter(function (r) { return r.fills; }).slice(-1)[0]);
  timeline = ctxTimeline(box, view, pick);
  box.appendChild(details);
  ctxTimes(box, view.time);
  ctxSteps(box, view, pick);
  box.appendChild(ctxTable(view));
  box.toEnd = function () { timeline.scroll.scrollLeft = timeline.scroll.scrollWidth; };
  return box;
}
function contextEntry(agentId, conversation) {
  var open = el("button", "quiet", t("ui.next.ctx.open")), hold = el("div");
  open.type = "button"; hold.hidden = true; open.setAttribute("aria-expanded", "false");
  open.onclick = function () {
    hold.hidden = !hold.hidden; open.setAttribute("aria-expanded", String(!hold.hidden));
    if (hold.hidden) { hold.replaceChildren(); return; }
    var pending = el("div", "why", t("ui.next.calls.loading")); hold.replaceChildren(pending);
    getJson("/api/transcript?" + new URLSearchParams({agent:agentId, conversation:conversation, context:"1"})).then(function (view) {
      if (hold.firstChild !== pending) return;
      var box = drawContextView(view, agentId, conversation); hold.replaceChildren(box); if (box.toEnd) box.toEnd();
    }, function () { if (hold.firstChild === pending) pending.textContent = t("ui.next.calls.error"); });
  };
  return [open, hold];
}
`;
