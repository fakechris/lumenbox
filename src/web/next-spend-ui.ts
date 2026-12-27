/**
 * The usage page (INV-3563, docs/135): where the tokens went, cut any way, down to the single call.
 *
 * It stands in the middle, opened from System. A row that narrows the page sets a filter; a row that is a piece of work
 * opens on the right, one level at a time — a routine's runs, how one ran, one execution's calls — and each level goes
 * back to the one before. Every read carries the page's own filters, so what opens from a row adds up to the row.
 *
 * What is not known is said where the figure stands: unlinked use, calls with no count, tokens with no rate, and where
 * the record starts. The page's nodes are its own and survive a redraw of the view, so an event never moves the reader.
 */
import { CACHE_INSIGHTS_JS, CACHE_INSIGHTS_CSS } from "./next-cache-insights-ui.ts";
export const NEXT_SPEND_CSS = `
${CACHE_INSIGHTS_CSS}
.usage-page { --u-request: #257de0; --u-routine: #f47230; --u-event: #00b894; --u-proactive: #f2a600; --u-shared: #ee7fac; --u-unlinked: #9a9ca3;
  max-width: 1440px; margin-inline: auto; display: grid; grid-template-columns: minmax(0,1fr); gap: 24px; align-items: start; font-variant-numeric: tabular-nums; }
html[data-theme="dark"] .usage-page { --u-request: #338ced; --u-routine: #e76624; --u-event: #00a888; --u-proactive: #d28e05; --u-shared: #e24d8b; --u-unlinked: #7d8089; }
.usage-page[data-detail] { grid-template-columns: minmax(0,1fr) minmax(360px,440px); }
.usage-page h2 { font-size: 14px; font-weight: 600; margin: 0; } .usage-main > section { margin-top: 26px; }
.usage-main > section:has(.usage-chart) { padding-bottom: 24px; }
.usage-page p { margin: 6px 0 0; color: var(--muted); font-size: 13px; line-height: 1.55; }
.usage-line { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 12px; } .usage-line > .usage-end { margin-left: auto; }
.usage-segs { display: inline-flex; background: var(--rail); border-radius: 9px; padding: 2px; }
.usage-page select { max-width: 220px; font-size: 13px; }
.usage-page select[data-on="1"] { border-color: var(--accent); font-weight: 600; }
.usage-page label { display: inline-flex; align-items: center; gap: 6px; color: var(--muted); font-size: 13px; }
.usage-link { min-height: 28px; padding: 2px 4px; border: 0; background: none; color: var(--soft); font: inherit; font-size: 13px; cursor: pointer; } .usage-link:hover { color: var(--text); text-decoration: underline; }
.usage-page :is(button,select,[tabindex]):focus-visible { outline: 2px solid var(--blue); outline-offset: 2px; }
.usage-tiles { display: grid; grid-template-columns: repeat(auto-fit,minmax(168px,1fr)); gap: 1px; margin-top: 16px; border: 1px solid var(--border); border-radius: 12px; background: var(--border); overflow: hidden; }
.usage-tile { padding: 14px 16px; background: var(--surface); min-width: 0; } .usage-tile span { display: block; color: var(--muted); font-size: 12px; line-height: 1.5; }
.usage-tile b { display: block; font-size: 24px; font-weight: 600; letter-spacing: -.02em; line-height: 1.35; }
.usage-cover { margin-top: 10px; color: var(--muted); font-size: 13px; } .usage-cover summary { cursor: pointer; } .usage-cover ul { margin: 6px 0 0; padding-left: 18px; line-height: 1.7; }
.usage-legend { display: flex; flex-wrap: wrap; gap: 4px 16px; margin: 10px 0 0; padding: 0; list-style: none; color: var(--soft); font-size: 12px; }
.usage-key { display: inline-block; width: 9px; height: 9px; margin-right: 6px; border-radius: 2px; background: var(--c); }
.usage-chart { position: relative; height: 200px; margin: 14px 0 0 52px; border-bottom: 1px solid var(--border-strong); }
.usage-grid { position: absolute; left: 0; right: 0; border-top: 1px solid var(--border); } .usage-grid span { position: absolute; right: 100%; top: -9px; margin-right: 8px; color: var(--muted); font-size: 11px; white-space: nowrap; }
.usage-cols { position: absolute; inset: 0; display: flex; } .usage-col { position: relative; flex: 1 1 0; min-width: 0; display: flex; align-items: flex-end; justify-content: center; }
.usage-col[data-at="1"] { background: var(--rail); } .usage-bar { width: 68%; max-width: 24px; min-width: 1px; display: flex; flex-direction: column; gap: 2px; border-radius: 4px 4px 0 0; overflow: hidden; }
.usage-bar i { flex: var(--n) 1 0; min-height: 0; background: var(--c); } .usage-col em { position: absolute; top: calc(100% + 6px); left: 50%; transform: translateX(-50%); color: var(--muted); font-size: 11px;
  font-style: normal; white-space: nowrap; }
.usage-tip { position: absolute; z-index: 3; bottom: calc(100% - 60px); min-width: 160px; padding: 8px 10px; border: 1px solid var(--border-strong); border-radius: 8px; background: var(--surface);
  color: var(--text); font-size: 12px; line-height: 1.7; box-shadow: 0 6px 20px rgba(0,0,0,.14); pointer-events: none; }
.usage-tip div { display: flex; align-items: center; } .usage-tip div b { margin-left: auto; padding-left: 14px; font-weight: 600; }
.usage-scroll { overflow-x: auto; margin-top: 10px; } .usage-table { width: 100%; border-collapse: collapse; font-size: 13px; }
.usage-table :is(th,td) { padding: 8px 10px; border-bottom: 1px solid var(--border); text-align: right; white-space: nowrap; } .usage-table th { color: var(--muted); font-weight: 500; font-size: 12px; }
.usage-table :is(th,td):first-child { text-align: left; padding-left: 0; white-space: normal; min-width: 150px; } .usage-table :is(th,td):last-child { padding-right: 2px; }
.usage-table tbody tr:hover, .usage-table tr[data-on="1"] { background: var(--rail); } .usage-name { padding: 0; border: 0; background: none; color: var(--text); font: inherit; font-weight: 500; text-align: left;
  overflow-wrap: anywhere; }
button.usage-name { cursor: pointer; } button.usage-name:hover { text-decoration: underline; text-underline-offset: 3px; } .usage-sub { display: block; color: var(--muted); font-size: 12px; }
.usage-meter { display: block; height: 4px; margin-top: 5px; border-radius: 2px; background: var(--border); overflow: hidden; } .usage-meter i { display: block; height: 100%; width: var(--w); border-radius: 2px;
  background: var(--c,var(--muted)); }
.usage-detail { position: sticky; top: 0; min-width: 0; max-height: calc(100dvh - 120px); overflow: auto; padding: 16px; border: 1px solid var(--border); border-radius: 12px; background: var(--surface); }
.usage-detail h2 { margin-top: 6px; overflow-wrap: anywhere; } .usage-detail h3 { margin: 18px 0 0; font-size: 13px; font-weight: 600; }
.usage-as-file { margin: 10px 0 0; font-size: 12px; color: var(--muted); white-space: normal; overflow-wrap: anywhere; } .usage-as-file code { user-select: all; }
.usage-facts { display: grid; grid-template-columns: max-content minmax(0,1fr); gap: 3px 16px; margin: 12px 0 0; font-size: 13px; } .usage-facts dt { color: var(--muted); } .usage-facts dd { margin: 0; text-align: right; }
.usage-tree, .usage-tree ul { margin: 0; padding: 0; list-style: none; } .usage-tree { margin-top: 8px; } .usage-tree ul { margin-left: 11px; padding-left: 13px; border-left: 1px solid var(--border-strong); }
.usage-node { display: grid; grid-template-columns: 20px minmax(0,1fr) auto auto; gap: 0 10px; align-items: baseline; padding: 8px 0; border-bottom: 1px solid var(--border); font-size: 13px; }
.usage-node > .usage-num { min-width: 58px; text-align: right; } .usage-node > .usage-num span { display: block; color: var(--muted); font-size: 11px; }
.usage-twist { width: 20px; height: 20px; padding: 0; border: 0; background: none; color: var(--muted); cursor: pointer; } .usage-warn { color: var(--warn); }
@media (max-width: 1240px) {
  .usage-page[data-detail] { grid-template-columns: minmax(0,1fr); } .usage-page[data-detail] > .usage-main { display: none; } .usage-detail { position: static; max-height: none; }
}
@media (max-width: 640px) { .usage-page { gap: 14px; } .usage-tiles { grid-template-columns: repeat(2,minmax(0,1fr)); } .usage-tile { padding: 11px 12px; } .usage-tile b { font-size: 20px; } .usage-page select {
  max-width: 100%; } .usage-line > label { flex: 1 1 42%; flex-direction: column; align-items: stretch; gap: 3px; } }
`;

export const NEXT_SPEND_JS = `
${CACHE_INSIGHTS_JS}
var spend = { range: "week", by: "when", group: "agent", filters: {}, more: false, table: false, data: null, error: "", asked: 0, path: [], folded: {}, node: null, top: 0 };

/** The system view says what was used today; this opens the page from there. */
function spendBlock() {
  var box = el("section", "setting"), open = el("button", "act", t("ui.usage.open"));
  box.appendChild(el("h2", "group", t("ui.next.nav.usage")));
  open.addEventListener("click", function () { spend.top = 0; loadUsage(); navigateView("usage"); });
  box.appendChild(open);
  return box;
}

function usageQuery(more) {
  var query = new URLSearchParams({ tz: Intl.DateTimeFormat().resolvedOptions().timeZone, by: spend.by }), days = { today: 0, week: 6, month: 29 }[spend.range];
  if (days !== undefined) { var from = new Date(); from.setHours(0, 0, 0, 0); from.setDate(from.getDate() - days); query.set("from", from.getTime()); }
  Object.keys(spend.filters).forEach(function (key) { query.append("f." + key, spend.filters[key]); });
  Object.keys(more || {}).forEach(function (key) { query.set(key, more[key]); });
  return "/api/usage-report?" + query;
}
/** Reads the page, and again whatever is open beside it: both under the same filters. An answer that was overtaken is dropped. */
function loadUsage() {
  var asked = ++spend.asked;
  spend.error = "";
  getJson(usageQuery({ group: spend.group })).then(function (got) {
    if (asked !== spend.asked) return;
    // A filter on something that is no longer this reader's to see would keep its name on the page, over figures of nothing.
    if (got.goneFilters.length) { got.goneFilters.forEach(function (one) { delete spend.filters[one]; }); loadUsage(); return; }
    spend.data = got; usagePaint();
  }, function (error) {
    if (asked !== spend.asked) return;
    spend.data = null; spend.error = error.message;
    if (error.status === 401 || error.status === 403) { spend.filters = {}; spend.path = []; }
    usagePaint();
  });
  if (spend.path.length && spend.path[0].kind !== "gone") usageRead(spend.path[spend.path.length - 1]);
  usagePaint();
}
function usageRead(level) {
  var asked = level.asked = (level.asked || 0) + 1;
  getJson(usageQuery(level.query)).then(function (got) {
    if (asked !== level.asked || spend.path.indexOf(level) < 0) return;
    if (got.gone) usageGone(); else { level.got = got; level.error = ""; }
    usagePaint();
  }, function (error) {
    if (asked !== level.asked || spend.path.indexOf(level) < 0) return;
    if (error.status === 401 || error.status === 403) usageGone(); else level.error = error.message;
    usagePaint();
  });
}
/** What was open is no longer this reader's to see, or no longer on record: every name on the way to it goes, and the page
    behind it, read when it still was, is taken down and read again. */
function usageGone() { spend.path = [{ kind: "gone", name: t("ui.usage.detail") }]; spend.data = null; loadUsage(); }
function usageOpen(level, path) { spend.path = (path || []).concat([level]); usageRead(level); usagePaint("usage-detail"); }
function usageSet(change) { change(); loadUsage(); }

/** What a value of a dimension is called. A value the server holds back has one name, whichever it was. */
function usageWord(dimension, value) {
  if (value === "(hidden)") return t("ui.usage.hidden");
  if (dimension === "agent") return next.agents[value] ? agentName(value) : spend.data && spend.data.names[value] || value;
  if (value === "") return t(dimension === "engine" ? "ui.usage.unknown" : "ui.usage.unlabelled");
  if (dimension === "origin" || dimension === "role" || dimension === "kind") { var key = "ui.usage." + dimension + "." + value; return MSG[key] === undefined ? value : t(key); }
  return value;
}
function usageAt(at) { return new Date(at).toLocaleString("{{@locale}}", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" }); }
function usageShare(part, whole) { return whole > 0 ? (part > 0 && part / whole < 0.001 ? "<0.1%" : (part / whole * 100).toFixed(1) + "%") : "–"; }
function usageWorkName(row) {
  if (row.value === "(hidden)") return t("ui.usage.hidden");
  if (row.name) return row.name;
  if (row.value === "origin:unlinked" || row.value === "origin:shared") return usageWord("origin", row.value.slice(7));
  var key = { request: "requestAt", proactive: "ownAt", event: "eventAt", routine: "routineAt" }[row.origin];
  return key ? t("ui.usage." + key, { agent: usageWord("agent", row.agent), at: usageAt(row.last) }) : t("ui.usage.unnamed");
}

function usageButton(text, press, cls) { var node = el("button", cls || "usage-link", text); node.type = "button"; node.addEventListener("click", press); return node; }
function usageSelect(id, label, value, options, pick) {
  var wrap = el("label", "", label), select = el("select");
  select.id = id; options.forEach(function (one) { var option = el("option", "", one.label); option.value = one.value; select.appendChild(option); });
  select.value = value; select.addEventListener("change", function () { pick(select.value); });
  wrap.appendChild(select);
  return wrap;
}
function usageFilter(dimension) {
  if (!spend.data) return null; // what a filter names is shown only beside an answer that still has it
  var set = spend.filters[dimension], known = (spend.data.options[dimension] || []).slice();
  if (set !== undefined && !known.some(function (one) { return one.value === set; })) known.push({ value: set, tokens: 0 });
  if (known.length < 2 && set === undefined) return null;
  // The empty value is a value here (no label), so "any" is told by its place, not by being empty.
  var wrap = usageSelect("usage-f-" + dimension, t("ui.usage.dim." + dimension), set === undefined ? "any" : "=" + set,
    [{ value: "any", label: t("ui.usage.any") }].concat(known.map(function (one) { return { value: "=" + one.value, label: usageWord(dimension, one.value) + " · " + usageShort(one.tokens) }; })),
    function (value) { usageSet(function () { if (value === "any") delete spend.filters[dimension]; else spend.filters[dimension] = value.slice(1); }); });
  if (set !== undefined) wrap.lastChild.dataset.on = "1";
  return wrap;
}
function usageControls() {
  var top = el("div", "usage-line"), segs = el("div", "usage-segs"), filters = el("div", "usage-line"), more = ["provider", "engine", "env", "experiment", "arm", "box", "door"];
  segs.setAttribute("role", "group"); segs.setAttribute("aria-label", t("ui.usage.range"));
  ["today", "week", "month", "all"].forEach(function (range) {
    var pick = usageButton(t("ui.usage.range." + range), function () { usageSet(function () { spend.range = range; }); }, "seg");
    pick.id = "usage-r-" + range; pick.setAttribute("aria-pressed", String(range === spend.range)); segs.appendChild(pick);
  });
  top.appendChild(usageButton(t("ui.usage.back"), function () { navigateView("system"); })); top.appendChild(segs);
  top.appendChild(usageSelect("usage-by", t("ui.usage.by"), spend.by, ["when", "work"].map(function (by) { return { value: by, label: t("ui.usage.by." + by) }; }), function (by) { usageSet(function () { spend.by = by; }); }));
  var again = usageButton(t("ui.usage.again"), loadUsage); again.id = "usage-again"; again.classList.add("usage-end"); top.appendChild(again);
  filters.style.marginTop = "10px";
  filters.dataset.ownState = "1";
  var expandable = false;
  ["origin", "agent", "role", "kind", "model"].concat(more).forEach(function (dimension) {
    var one = usageFilter(dimension);
    if (!one) return;
    if (more.includes(dimension) && spend.filters[dimension] === undefined) {
      expandable = true;
      if (!spend.more) return;
    }
    filters.appendChild(one);
  });
  if (expandable) {
    var open = usageButton(t("ui.usage.more"), function () { spend.more = !spend.more; usagePaint(); });
    open.id = "usage-more"; open.setAttribute("aria-expanded", String(spend.more)); filters.appendChild(open);
  }
  if (Object.keys(spend.filters).length) { var clear = usageButton(t("ui.usage.clear"), function () { usageSet(function () { spend.filters = {}; }); }); clear.id = "usage-clear"; filters.appendChild(clear); }
  return [top, filters];
}

function usageTiles(data) {
  var box = el("div", "usage-tiles"), all = data.totals;
  function tile(key, value, sub, whole) { var one = el("div", "usage-tile"), figure = el("b", "", value); if (whole) figure.title = whole; one.appendChild(el("span", "", t("ui.usage." + key)));
    one.appendChild(figure); one.appendChild(el("span", "", sub)); box.appendChild(one); }
  tile("tokens", usageShort(all.tokens), t("ui.usage.tokensSub", { input: usageShort(all.input), output: usageShort(all.output) }), all.tokens.toLocaleString());
  tile("works", all.works.toLocaleString(), data.each ? t("ui.usage.worksSub", { median: usageShort(Math.round(data.each.median)), p90: usageShort(data.each.p90) }) : "");
  tile("calls", all.calls.toLocaleString(), t("ui.usage.callsSub", { n: all.starts.toLocaleString() }));
  tile("hit", cachePercent(all.hit), t("ui.usage.hitSub", { read: usageShort(all.cacheRead), write: usageShort(all.cacheWrite) }));
  if (typeof all.money === "number") tile("money", all.money.toFixed(2), all.unpriced ? t("ui.usage.moneyPart", { n: usageShort(all.unpriced) }) : t("ui.usage.moneySub"));
  return box;
}
function usageCoverage(data) {
  var box = el("details", "usage-cover"), list = el("ul"), all = data.totals, record = data.record, linked = t("ui.usage.linked", { share: usageShare(data.linked.tokens, all.tokens) });
  box.open = !!spend.cover; box.addEventListener("toggle", function () { spend.cover = box.open; });
  box.appendChild(el("summary", "", t("ui.usage.cover") + " · " + linked + (record.cut && record.from ? " · " + t("ui.usage.from", { at: usageAt(record.from) }) : "")));
  function say(words) { list.appendChild(el("li", "", words)); }
  say(linked + (data.linked.found ? " · " + t("ui.usage.found", { share: usageShare(data.linked.found, all.tokens) }) : ""));
  say(t("ui.usage.metered", { share: usageShare(all.calls - all.uncounted, all.calls) }));
  if (all.cacheUnknown) say(t("ui.usage.cacheUnknown", { n: usageShort(all.cacheUnknown) }));
  if (all.outside) say(t("ui.usage.outside", { n: all.outside }));
  if (data.unpricedModels.length) say(t("ui.usage.unpriced", { models: data.unpricedModels.join(", ") }));
  if (record.from) say(t("ui.usage.from", { at: usageAt(record.from) }) + (record.cut ? " · " + t("ui.usage.cut") : ""));
  if (record.detailFrom) say(t("ui.usage.detailFrom", { at: usageAt(record.detailFrom) }));
  if (data.beside.length) say(t("ui.usage.beside", { list: data.beside.map(function (one) {
    return t("ui.usage.besideOne", { kind: usageWord("kind", one.value), calls: one.calls.toLocaleString(), tokens: usageShort(one.tokens) });
  }).join("{{ui.usage.besideAnd}}") }));
  if (record.damaged) say(t("ui.usage.damaged"));
  say(t("ui.usage.elsewhere"));
  box.appendChild(list);
  return box;
}

function usageTable(heads, rows) {
  var wrap = el("div", "usage-scroll"), table = el("table", "usage-table"), head = el("tr"), body = el("tbody"), top = el("thead");
  heads.forEach(function (one) { var cell = el("th", "", one); cell.scope = "col"; head.appendChild(cell); });
  rows.forEach(function (row) { body.appendChild(row); }); top.appendChild(head); table.appendChild(top); table.appendChild(body); wrap.appendChild(table);
  return wrap;
}
function usageRow(first, cells) {
  var row = el("tr"), name = el("td"); name.appendChild(first); row.appendChild(name);
  cells.forEach(function (cell) { row.appendChild(el("td", "", cell)); });
  return row;
}
/** The top of the axis: the next round figure over the highest column. */
function usageCeiling(most) { var unit = Math.pow(10, Math.floor(Math.log10(most))), step = [1, 2, 3, 4, 5, 6, 8, 10].find(function (one) { return one * unit >= most; }); return step * unit; }

/** What a period of a trend is called: in full, or as short as an axis needs. */
function usageStepName(step) { return function (at, short) { return step === "hour" ? (short ? at.slice(11) : at.slice(5)) + ":00" : step === "month" ? at.slice(0, 7) : at.slice(5); }; }
function usageTrend(data) {
  var box = el("section"), line = el("div", "usage-line"), points = data.trend.points, origins = ["request", "routine", "event", "proactive", "shared", "unlinked"];
  var sum = function (point) { return origins.reduce(function (all, one) { return all + (point.origins[one] || 0); }, 0);
    }, used = origins.filter(function (one) { return points.some(function (point) { return point.origins[one]; }); });
  var named = usageStepName(data.trend.step);
  line.appendChild(el("h2", "", t("ui.usage.trend")));
  var flip = usageButton(t(spend.table ? "ui.usage.asChart" : "ui.usage.asTable"), function () { spend.table = !spend.table; usagePaint(); }); flip.id = "usage-flip"; flip.classList.add("usage-end");
    line.appendChild(flip); box.appendChild(line);
  if (spend.table) {
    box.appendChild(usageTable([t("ui.usage.time")].concat(used.map(function (one) { return usageWord("origin", one); }), [t("ui.usage.total")]), points.slice().reverse().map(function (point) {
      return usageRow(el("span", "", named(point.at)), used.map(function (one) { return (point.origins[one] || 0).toLocaleString(); }).concat([sum(point).toLocaleString()]));
    })));
    return box;
  }
  var legend = el("ul", "usage-legend");
  used.forEach(function (one) { var item = el("li"), key = el("i", "usage-key"); key.style.setProperty("--c", "var(--u-" + one + ")");
    item.appendChild(key); item.appendChild(document.createTextNode(usageWord("origin", one))); legend.appendChild(item); });
  box.appendChild(legend);
  var top = usageCeiling(Math.max.apply(null, points.map(sum).concat([1])));
  box.appendChild(usageFrame("usage-chart", t("ui.usage.trendAria", { n: points.length }), points, named, function (part) { return usageShort(top * part).replace(/\\.0+(?=[KMB]$)/, ""); }, function (col, point) {
    var bar = el("div", "usage-bar"); bar.style.height = sum(point) / top * 100 + "%";
    used.slice().reverse().forEach(function (one) { if (!point.origins[one]) return; var part = el("i");
      part.style.setProperty("--n", point.origins[one]); part.style.setProperty("--c", "var(--u-" + one + ")"); bar.appendChild(part); });
    if (sum(point)) col.appendChild(bar);
  }, function (point) {
    return used.filter(function (one) { return point.origins[one]; }).map(function (one) { return [usageWord("origin", one), point.origins[one].toLocaleString(), "var(--u-" + one + ")"]; })
      .concat([[t("ui.usage.total"), sum(point).toLocaleString(), ""]]);
  }));
  return box;
}
/** The frame of a chart over time: two rules with what they stand for, a column for each period, and what stands in one, by pointer or by arrow key.
    fill draws into a column; rows says a column in words, each a name, a figure and the colour that stands for it. */
function usageFrame(id, aria, points, named, tick, fill, rows) {
  var chart = el("div", "usage-chart"), cols = el("div", "usage-cols"), every = Math.ceil(points.length / 8), at = -1, tip = null;
  [1, 0.5].forEach(function (part) { var rule = el("div", "usage-grid"); rule.style.top = (1 - part) * 100 + "%"; rule.appendChild(el("span", "", tick(part))); chart.appendChild(rule); });
  points.forEach(function (point, i) {
    var col = el("div", "usage-col"); fill(col, point, i);
    if (i % every === 0) col.appendChild(el("em", "", named(point.at, true)));
    col.addEventListener("pointerenter", function () { show(i); });
    cols.appendChild(col);
  });
  function show(i) {
    if (at >= 0) cols.children[at].removeAttribute("data-at"); if (tip) tip.remove();
    at = i; tip = null; if (i < 0) return;
    cols.children[i].dataset.at = "1"; tip = el("div", "usage-tip"); tip.setAttribute("role", "status"); tip.appendChild(el("strong", "", named(points[i].at)));
    rows(points[i]).forEach(function (row) {
      var part = el("div"), key = el("i", row[2] ? "usage-key" : ""); if (row[2]) key.style.setProperty("--c", row[2]);
      part.appendChild(key); part.appendChild(el("span", "", row[0])); part.appendChild(el("b", "", row[1])); tip.appendChild(part);
    });
    var place = (i + 0.5) / points.length * 100; if (place < 50) tip.style.left = place + "%"; else tip.style.right = 100 - place + "%";
    chart.appendChild(tip);
  }
  chart.tabIndex = 0; chart.id = id; chart.setAttribute("role", "group"); chart.setAttribute("aria-label", aria);
  chart.addEventListener("pointerleave", function () { show(-1); }); chart.addEventListener("blur", function () { show(-1); }); chart.addEventListener("focus", function () { if (at < 0) show(points.length - 1); });
  chart.addEventListener("keydown", function (event) { var step = { ArrowLeft: -1, ArrowRight: 1 }[event.key]; if (!step) return; event.preventDefault(); show(Math.min(points.length - 1, Math.max(0, at + step))); });
  chart.appendChild(cols);
  return chart;
}

function usageMeter(cell, part, whole, origin) { var meter = el("span", "usage-meter"), fill = el("i"); fill.style.setProperty("--w", (whole > 0 ? part / whole * 100 : 0) + "%");
  if (origin) fill.style.setProperty("--c", "var(--u-" + origin + ")"); meter.appendChild(fill); cell.appendChild(meter); }
function usageGroups(data) {
  var box = el("section"), line = el("div", "usage-line"), money = typeof data.totals.money === "number", dimension = data.group;
  line.appendChild(el("h2", "", t("ui.usage.split")));
  line.appendChild(usageSelect("usage-group", t("ui.usage.splitBy"), spend.group, ["origin", "agent", "role",
    "kind", "model", "provider", "engine", "env", "experiment", "arm", "box", "door"].map(function (one) { return { value: one, label: t("ui.usage.dim." + one) }; }),
    function (group) { usageSet(function () { spend.group = group; }); }));
  box.appendChild(line);
  box.appendChild(usageTable([t("ui.usage.dim." + dimension)].concat(["tokens", "share", "calls", "output", "hit"].map(function (key) { return t("ui.usage." + key); }))
    .concat(money ? [t("ui.usage.moneyShort")] : []), data.groups.map(function (one) {
    var name = usageWord(dimension, one.value), chosen = spend.filters[dimension] === one.value, first = el("div");
    var press = chosen ? el("span", "usage-name", name) : usageButton(name, function () { usageSet(function () { spend.filters[dimension] = one.value; }); }, "usage-name");
    if (!chosen) press.title = t("ui.usage.only", { name: name });
    first.appendChild(press); usageMeter(first, one.tokens, data.groups[0].tokens, dimension === "origin" ? one.value : "");
    return usageRow(first, [usageShort(one.tokens), usageShare(one.tokens, data.totals.tokens), one.calls.toLocaleString(), usageShort(one.output), cachePercent(one.hit)].concat(money ? [one.money.toFixed(2)] : []));
  })));
  usageRest(box, "groupsRest", data.groupsRest);
  return box;
}
/** What a list does not draw, in the same figures: the rows and this line are the total. */
function usageRest(box, key, rest) { if (rest.n) box.appendChild(el("p", "", t("ui.usage." + key, { n: rest.n.toLocaleString(), tokens: usageShort(rest.tokens) }))); }
/** Whether a ranked row opens: a named piece of work does; what is hidden, shared or unlinked has no one thing to open. */
function usageLevelOf(row) {
  if (row.value.indexOf("routine:") === 0) return { kind: "runs", name: usageWorkName(row), query: { work: row.value }, of: row.value };
  if (row.value.indexOf("root:") === 0) return { kind: "tree", name: usageWorkName(row), query: { root: row.value.slice(5) }, of: row.value };
  return null;
}
function usageRanking(data) {
  var box = el("section"), open = spend.path[0] && spend.path[0].of;
  box.appendChild(el("h2", "", t("ui.usage.ranking")));
  box.appendChild(usageTable(["dim.work", "tokens", "share", "runs", "each", "last"].map(function (key) { return t("ui.usage." + key); }), data.ranking.map(function (one) {
    var level = usageLevelOf(one), first = el("div"), name = usageWorkName(one), who = one.value.indexOf("origin:") === 0 || one.value === "(hidden)" ? "" : usageWord("origin", one.origin) + " · " + usageWord("agent", one.agent);
    first.appendChild(level ? usageButton(name, function () { usageOpen(level); }, "usage-name") : el("span", "usage-name", name));
    if (who) first.appendChild(el("span", "usage-sub", who + (one.sharedOnly ? " · " + t("ui.usage.sharedOnly") : "")));
    var row = usageRow(first, [usageShort(one.tokens), usageShare(one.tokens, data.totals.tokens), one.works ? one.works.toLocaleString() : "–",
      one.each && one.works > 1 ? usageShort(Math.round(one.each.median)) : "–", usageAt(one.last)]);
    if (level && one.value === open) row.dataset.on = "1";
    return row;
  })));
  usageRest(box, "rest", data.rankingRest);
  return box;
}

function usageFacts(all) {
  var list = el("dl", "usage-facts");
  function row(key, value) { list.appendChild(el("dt", "", t("ui.usage." + key))); list.appendChild(el("dd", "", value)); }
  row("tokens", all.tokens.toLocaleString()); row("input", all.input.toLocaleString()); row("output", all.output.toLocaleString()); row("hit", cachePercent(all.hit)); row("calls", all.calls.toLocaleString());
  if (all.uncounted) row("notCounted", all.uncounted.toLocaleString());
  if (typeof all.money === "number") row("money", all.money.toFixed(2) + (all.unpriced ? " · " + t("ui.usage.moneyPart", { n: usageShort(all.unpriced) }) : ""));
  return list;
}
function usageNodeName(node) {
  if (node.id === "(hidden)") return t("ui.usage.hidden");
  return node.role === "delegate" ? node.engine || usageWord("role", "delegate") : usageWord("agent", node.agent);
}
function usageTree(level, path) {
  var nodes = level.got.nodes, tree = el("ul", "usage-tree");
  function draw(into, parent) {
    nodes.filter(function (node) { return node.parent === parent; }).forEach(function (node) {
      var item = el("li"), line = el("div", "usage-node"), below = nodes.some(function (one) { return one.parent === node.id; }), name = usageNodeName(node), key = level.query.root + " " + node.id, folded = spend.folded[key];
      if (below) { var twist = usageButton(folded ? "▸" : "▾", function () { spend.folded[key] = !folded; usagePaint(); }, "usage-twist"); twist.id = "usage-t-" + node.id;
        twist.setAttribute("aria-expanded", String(!folded)); twist.setAttribute("aria-label", t(folded ? "ui.usage.unfold" : "ui.usage.fold", { name: name })); line.appendChild(twist); }
      else line.appendChild(el("span"));
      var words = el("div"), opens = node.id !== "(hidden)" && node.own.calls + node.own.outside > 0;
      words.appendChild(opens ? usageButton(name, function () { usageOpen({ kind: "calls", name: name, node: node, query: {
        root: level.query.root, node: node.id }, of: level.of }, path); }, "usage-name") : el("span", "usage-name", name));
      words.appendChild(el("span", "usage-sub", usageWord("role", node.role) + " · " + t("ui.usage.startsCalls", { starts: node.own.starts, calls: node.own.calls })));
      if (node.kinds.length > 1) words.appendChild(el("span", "usage-sub", node.kinds.map(function (one) { return usageWord("kind", one.value) + " " + usageShort(one.tokens); }).join(" · ")));
      if (node.loose) words.appendChild(el("span", "usage-sub usage-warn", t("ui.usage.loose")));
      if (node.own.outside) words.appendChild(el("span", "usage-sub usage-warn", t("ui.usage.kind.outside")));
      line.appendChild(words);
      [["own", node.own], ["within", node.within]].forEach(function (pair) { var figure = el("div", "usage-num", usageShort(pair[1].tokens)); figure.appendChild(el("span", "", t("ui.usage." + pair[0]))); line.appendChild(figure); });
      item.appendChild(line);
      if (below && !folded) { var list = el("ul"); draw(list, node.id); item.appendChild(list); }
      into.appendChild(item);
    });
  }
  draw(tree, undefined);
  var parts = [usageFacts(level.got.totals), el("h3", "", t("ui.usage.tree")), el("p", "", t("ui.usage.treeHint")), tree], shared = level.got.shared || [];
  if (shared.length) { var also = el("section"); also.id = "usage-shared"; also.appendChild(el("h3", "", t("ui.usage.sharedTurns"))); also.appendChild(el("p", "", t("ui.usage.sharedHint")));
    also.appendChild(usageTable([t("ui.usage.time"), t("ui.usage.dim.agent"), t("ui.usage.sharedWith"), t("ui.usage.tokens")], shared.map(function (one) {
      return usageRow(el("span", "", usageAt(one.at)), [usageWord("agent", one.agent), t("ui.usage.sharedOthers", { n: one.others }), usageShort(one.tokens)]);
    }))); parts.push(also); }
  return parts;
}
function usageCalls(level) {
  var got = level.got, unknown = t("ui.usage.unknown"), node = level.node, parts = [usageFacts(got.totals)];
  if (node.conversation && node.agent !== "(hidden)" && next.agents[node.agent]) { var go = usageButton(t("ui.usage.goto"), function () { showConversation(node.agent, node.conversation); }, "act");
    go.style.marginTop = "12px"; parts.push(go); }
  parts.push(el("h3", "", t("ui.usage.callList")));
  if (got.total > got.calls.length) parts.push(el("p", "", t("ui.usage.callsShown", { n: got.calls.length, total: got.total })));
  parts.push(usageTable(["time", "input", "cacheRead", "output"].map(function (key) { return t("ui.usage." + key); }), got.calls.map(function (call) {
    var first = el("div", "", usageAt(call.at));
    first.appendChild(el("span", "usage-sub", [call.summed ? t("ui.usage.summedCall", { n: call.calls }) : usageWord("kind", call.kind), call.model].concat(typeof call.money === "number" ? [call.money.toFixed(4)] : []).join(" · ")));
    var none = call.uncounted ? t("ui.usage.notCounted") : "";
    return usageRow(first, [none || call.input.toLocaleString(), none ? "–" : call.cacheRead === undefined ? unknown : call.cacheRead.toLocaleString(), none ? "–" : call.output.toLocaleString()]);
  })));
  return parts;
}
function usageRuns(level, path) {
  var got = level.got, rest = el("div");
  if (got.runsRest.n) rest.appendChild(el("p", "", t("ui.usage.runsShown", { n: got.runs.length, total: got.total.toLocaleString() })));
  usageRest(rest, "runsRest", got.runsRest);
  return [usageFacts(got.totals), el("h3", "", t("ui.usage.runList")), rest, usageTable(["time", "tokens", "calls", "output"].map(function (key) { return t("ui.usage." + key); }), got.runs.map(function (run) {
    return usageRow(usageButton(usageAt(run.at), function () { usageOpen({ kind: "tree", name: t("ui.usage.runAt", { at: usageAt(run.at) }), query: { root: run.root }, of: level.of }, path); }, "usage-name"),
      [usageShort(run.tokens), run.calls.toLocaleString(), usageShort(run.output)]);
  }))];
}
function usageDetail() {
  var path = spend.path, level = path[path.length - 1], box = el("aside", "usage-detail"), line = el("div", "usage-line");
  box.id = "usage-detail"; box.tabIndex = -1; box.setAttribute("aria-label", t("ui.usage.detail"));
  if (path.length > 1) line.appendChild(usageButton(t(path[path.length - 2].kind === "runs" ? "ui.usage.toRuns" : "ui.usage.toTree"),
    function () { spend.path = path.slice(0, -1); usageRead(spend.path[spend.path.length - 1]); usagePaint("usage-detail"); }));
  var close = usageButton("×", function () { spend.path = []; usagePaint(); }); close.id = "usage-close"; close.setAttribute("aria-label", t("ui.usage.close")); close.classList.add("usage-end"); line.appendChild(close);
  box.appendChild(line); box.appendChild(el("h2", "", level.name));
  if (level.kind === "gone") { box.appendChild(el("p", "", t("ui.usage.gone"))); return box; }
  if (path.length > 1) box.appendChild(el("p", "", path[0].name));
  if (level.error) { box.appendChild(el("p", "", t("ui.usage.failed", { why: level.error }))); return box; }
  if (!level.got) { box.appendChild(el("p", "", t("ui.usage.reading"))); return box; }
  if (Object.keys(spend.filters).length) box.appendChild(el("p", "", t("ui.usage.filtered")));
  var empty = !(level.got.runs || level.got.nodes || level.got.calls || []).length && !(level.got.shared || []).length;
  (empty ? [el("p", "", t("ui.usage.none"))] : level.kind === "runs" ? usageRuns(level, path) : level.kind === "tree" ? usageTree(level, path) : usageCalls(level)).forEach(function (part) { box.appendChild(part); });
  // The same piece of work on one time axis (INV-3592): who ran when, and who waited.
  if (!empty && level.kind === "tree" && level.query.root && typeof timelineEntry === "function")
    timelineEntry("/api/usage-report?" + new URLSearchParams({ root: level.query.root, timeline: "1" })).forEach(function (part) { box.appendChild(part); });
  // The command that writes this piece of work as a file names it by an id nothing else on the page shows (INV-3593).
  if (!empty && level.kind === "tree" && level.query.root) {
    var asFile = el("p", "usage-as-file", t("ui.usage.asFile") + " ");
    asFile.appendChild(el("code", "", "lumenbox usage export " + level.query.root));
    box.appendChild(asFile);
  }
  return box;
}

/** Draws the page into its own node. Focus stays on the control that was used, or goes to what just opened. */
function usagePaint(focus) {
  if (!spend.node) spend.node = el("div", "usage-page");
  var page = spend.node, data = spend.data, main = el("div", "usage-main"), had = document.activeElement && page.contains(document.activeElement) ? document.activeElement.id : "";
  var beside = page.querySelector(".usage-detail"), read = beside && !focus ? beside.scrollTop : 0;
  usageControls().forEach(function (part) { main.appendChild(part); });
  if (spend.error) main.appendChild(el("p", "", t("ui.usage.failed", { why: spend.error })));
  else if (!data) main.appendChild(el("p", "", t("ui.usage.reading")));
  else {
    if (typeof canOperateInstallation === "function" && canOperateInstallation()) main.appendChild(cacheInsights());
    main.appendChild(usageTiles(data)); main.appendChild(usageCoverage(data));
    if (data.totals.calls + data.totals.outside === 0) main.appendChild(el("p", "", t("ui.usage.none")));
    else [usageTrend, usageGroups, usageRanking].forEach(function (part) { main.appendChild(part(data)); });
  }
  page.toggleAttribute("data-detail", spend.path.length > 0);
  page.replaceChildren.apply(page, [main].concat(spend.path.length ? [usageDetail()] : []));
  var now = page.querySelector(".usage-detail"), to = focus || had ? document.getElementById(focus || had) : null;
  if (now) now.scrollTop = read;
  if (to) to.focus({ preventScroll: !focus });
}
function readSpendBookmark() {
  if (!/^#spend(?:[?]|$)/.test(location.hash || "")) return null;
  var linkedBill = new URLSearchParams(location.hash.slice(6));
  spend.linked = null; spend.summary = null;
  ["task", "work", "day"].some(function (key) {
    if (!linkedBill.get(key)) return false;
    spend.linked = key + "=" + encodeURIComponent(linkedBill.get(key)); return true;
  });
  var address = new URL(location.href); address.hash = spend.linked ? "#spend?" + spend.linked : ""; address.searchParams.set("view", "usage");
  history.replaceState(history.state, "", address.href);
  return "usage";
}
function renderUsagePage(view) {
  if (!spend.node) usagePaint();
  if (!spend.asked) loadUsage();
  if (spend.linked) {
    if (!spend.summary) {
      var summary = spend.summary = el("section", "needbox", t("ui.next.archive.bill"));
      getJson("/api/spend?" + spend.linked).then(function (got) {
        var totals = got.report.totals;
        summary.appendChild(el("b", "", got.task ? got.task.title : got.report.scope));
        summary.appendChild(el("div", "why", t("ui.usage.input") + " " + totals.inputTokens + " · " +
          t("ui.usage.output") + " " + totals.outputTokens + " · " + t("ui.usage.cacheRead") + " " + totals.cacheReadTokens));
      }, function (error) { summary.textContent = error.message; });
    }
    view.appendChild(spend.summary);
  }
  view.appendChild(spend.node); view.scrollTop = spend.top;
  if (spend.watching) return;
  spend.watching = true;
  view.addEventListener("scroll", function () { if (next.view === "usage" && spend.node.isConnected) spend.top = view.scrollTop; });
}
`;
