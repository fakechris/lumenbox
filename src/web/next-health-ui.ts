/**
 * The health page (docs/136): how the work went over time — how turns ended and why, how long they took, which tools
 * failed, how long people were waited for, and what became of the routines.
 *
 * It stands where the usage page does, opened from System, and is drawn with that page's parts (next-spend-ui.ts). What has
 * no known end is listed apart and is in no rate; a figure with nothing behind it is a dash, never a zero. The page's state
 * hangs on `next`, the page's own record of where the reader is.
 */
export const NEXT_HEALTH_CSS = `
.health-page { --h-finished: #257de0; --h-stopped: #b8860b; --h-failed: #b04545; --h-unknown: #9a9ca3; }
html[data-theme="dark"] .health-page { --h-finished: #338ced; --h-stopped: #bf931c; --h-failed: #d9485f; --h-unknown: #7d8089; }
.health-page .usage-tiles { grid-template-columns: repeat(3,minmax(0,1fr)); } @media (min-width: 1400px) { .health-page .usage-tiles { grid-template-columns: repeat(6,minmax(0,1fr)); } }
@media (max-width: 640px) { .health-page .usage-tiles { grid-template-columns: repeat(2,minmax(0,1fr)); } }
.health-pair { display: grid; grid-template-columns: repeat(auto-fit,minmax(min(100%,360px),1fr)); gap: 26px 32px; } .health-pair h3 { margin: 14px 0 0; font-size: 13px; font-weight: 600; }
.health-pair .usage-chart { height: 150px; margin-bottom: 26px; }
.health-band { position: absolute; inset: 0; width: 100%; height: 100%; overflow: visible; pointer-events: none; }
.health-band path { fill: none; stroke: var(--h-finished); stroke-width: 2; stroke-linejoin: round; stroke-linecap: round; vector-effect: non-scaling-stroke; }
.health-band .slow { stroke-width: 1; opacity: .6; } .health-band .between { fill: var(--h-finished); stroke: none; opacity: .14; }
.health-dot { position: absolute; left: 50%; width: 8px; height: 8px; margin: 0 0 -4px -4px; border-radius: 50%; background: var(--h-finished); }
.health-dot[data-at="slow"] { width: 6px; height: 6px; margin: 0 0 -3px -3px; opacity: .6; }
.health-line, .health-line-slow { display: inline-block; width: 14px; height: 0; margin-right: 6px; vertical-align: middle; border-top: 2px solid var(--h-finished); } .health-line-slow { border-top-width: 1px; opacity: .6; }
`;

export const NEXT_HEALTH_JS = `
function healthState() { return next.health || (next.health = { range: "week", agent: undefined, table: false, cover: false, data: null, error: "", asked: 0, node: null, top: 0 }); }

/** The system view opens the page from here. */
function healthBlock() {
  var box = el("section", "setting"), open = el("button", "act", t("ui.health.open"));
  box.appendChild(el("h2", "group", t("ui.next.nav.health")));
  open.addEventListener("click", function () { healthState().top = 0; loadHealth(); navigateView("health"); });
  box.appendChild(open);
  return box;
}

/** Reads the page. What is shown stays, dimmed, until the answer is here; an answer that was overtaken is dropped. */
function loadHealth() {
  var health = healthState(), asked = ++health.asked, from = new Date(), query = new URLSearchParams({ tz: Intl.DateTimeFormat().resolvedOptions().timeZone });
  from.setHours(0, 0, 0, 0); from.setDate(from.getDate() - { today: 0, week: 6, month: 29, quarter: 89 }[health.range]); query.set("from", from.getTime());
  if (health.agent !== undefined) query.set("f.agent", health.agent);
  health.error = ""; health.reading = true;
  getJson("/api/health-report?" + query).then(function (got) {
    if (asked !== health.asked) return;
    // An agent that is no longer this reader's to see would keep its name in the filter, over figures of nothing.
    if (got.gone) { health.agent = undefined; loadHealth(); return; }
    health.reading = false; health.data = got; healthPaint();
  }, function (error) {
    if (asked !== health.asked) return;
    health.reading = false; health.data = null; health.error = error.message;
    if (error.status === 401 || error.status === 403) health.agent = undefined;
    healthPaint();
  });
  healthPaint();
}

function healthAgent(value) { return value === "(hidden)" ? t("ui.usage.hidden") : next.agents[value] ? agentName(value) : t("ui.health.removed", { id: value.slice(0, 8) }); }
function healthTime(ms) { return typeof ms === "number" ? ctxTime(ms) : "–"; }
/** One in ten took this long or longer. Too few times to say is said, not guessed. */
function healthSlow(spread) { return typeof spread.slow === "number" ? t("ui.health.slowSub", { time: ctxTime(spread.slow) }) : t(spread.n ? "ui.health.slowFew" : "ui.health.nothing"); }
function healthRate(rate) { return typeof rate === "number" ? usageShare(rate, 1) : "–"; }
function healthWhy(end, why) { var key = "ui.health.why." + end + "." + why; return MSG[key] === undefined ? why : t(key); }

function healthControls(health) {
  var line = el("div", "usage-line"), segs = el("div", "usage-segs"), agents = ((health.data && health.data.agents) || []).slice();
  line.appendChild(usageButton(t("ui.usage.back"), function () { navigateView("system"); }));
  segs.setAttribute("role", "group"); segs.setAttribute("aria-label", t("ui.usage.range"));
  ["today", "week", "month", "quarter"].forEach(function (range) {
    var pick = usageButton(t(range === "quarter" ? "ui.health.range.quarter" : "ui.usage.range." + range), function () { health.range = range; loadHealth(); }, "seg");
    pick.id = "health-r-" + range; pick.setAttribute("aria-pressed", String(range === health.range)); segs.appendChild(pick);
  });
  line.appendChild(segs);
  if (health.agent !== undefined && !agents.some(function (one) { return one.value === health.agent; })) agents.push({ value: health.agent, turns: 0 });
  if (health.data && (agents.length > 1 || health.agent !== undefined)) {
    var pick = usageSelect("health-agent", t("ui.usage.dim.agent"), health.agent === undefined ? "any" : "=" + health.agent, [{ value: "any", label: t("ui.usage.any") }]
      .concat(agents.map(function (one) { return { value: "=" + one.value, label: healthAgent(one.value) + " · " + one.turns.toLocaleString() }; })),
      function (value) { health.agent = value === "any" ? undefined : value.slice(1); loadHealth(); });
    if (health.agent !== undefined) pick.lastChild.dataset.on = "1";
    line.appendChild(pick);
  }
  var again = usageButton(t("ui.usage.again"), loadHealth); again.id = "health-again"; again.classList.add("usage-end"); line.appendChild(again);
  return line;
}

function healthTiles(data) {
  var box = el("div", "usage-tiles"), turns = data.turns, ended = turns.finished + turns.stopped + turns.failed, waits = data.waits.all, runs = data.routines.all;
  function tile(key, value, sub) { var one = el("div", "usage-tile"); one.appendChild(el("span", "", t("ui.health." + key))); one.appendChild(el("b", "", value)); one.appendChild(el("span", "", sub)); box.appendChild(one); }
  tile("finished", ended ? usageShare(turns.finished, ended) : "–", ended ? t("ui.health.finishedSub", { n: ended.toLocaleString(), failed: turns.failed, stopped: turns.stopped }) : t("ui.health.nothing"));
  tile("turnTime", healthTime(turns.time.typical), healthSlow(turns.time));
  tile("firstText", healthTime(data.calls.firstText.typical), healthSlow(data.calls.firstText));
  tile("toolFailures", healthRate(data.tools.all.rate), data.tools.all.calls ? t("ui.health.toolFailuresSub", { failed: data.tools.all.failed, n: data.tools.all.calls.toLocaleString() }) : t("ui.health.nothing"));
  tile("waited", healthTime(waits.time.typical), waits.total ? t("ui.health.waitedSub", { n: waits.total, expired: waits.expired }) : t("ui.health.nobodyAsked"));
  tile("routines", runs.runs ? t("ui.health.routinesValue", { done: runs.done, n: runs.runs }) : "–", runs.runs ? t("ui.health.routinesSub", { partial: runs.partial, failed: runs.failed }) : t("ui.health.nothing"));
  return box;
}
/** What the figures leave out, said where they stand. */
function healthCoverage(health) {
  var data = health.data, box = el("details", "usage-cover"), list = el("ul"), open = data.turns.unknown + data.calls.unknown + data.tools.all.unknown;
  box.open = !!health.cover; box.addEventListener("toggle", function () { health.cover = box.open; });
  box.appendChild(el("summary", "", t("ui.usage.cover") + (data.record.damaged ? " · " + t("ui.health.damaged") : open ? " · " + t("ui.health.openEnds", { n: open.toLocaleString() }) : "")));
  function say(words) { list.appendChild(el("li", "", words)); }
  say(t("ui.health.meaning"));
  if (data.turns.unknown) say(t("ui.health.turnsUnknown", { n: data.turns.unknown.toLocaleString() }));
  if (data.turns.running) say(t("ui.health.turnsRunning", { n: data.turns.running }));
  if (data.calls.unknown) say(t("ui.health.callsUnknown", { n: data.calls.unknown.toLocaleString() }));
  if (data.tools.all.unknown) say(t("ui.health.toolsUnknown", { n: data.tools.all.unknown.toLocaleString() }));
  say(t("ui.health.rounded"));
  if (data.record.callsFrom) say(t(data.record.cut ? "ui.health.callsCut" : "ui.health.callsFrom", { at: usageAt(data.record.callsFrom) }));
  if (data.record.damaged) say(t("ui.health.damaged"));
  box.appendChild(list);
  return box;
}

function healthLegend(items) {
  var legend = el("ul", "usage-legend");
  items.forEach(function (one) { var item = el("li"), key = el("i", one[1]); if (one[2]) key.style.setProperty("--c", one[2]); item.appendChild(key); item.appendChild(document.createTextNode(one[0])); legend.appendChild(item); });
  return legend;
}
function healthEnds(health) {
  var box = el("section"), line = el("div", "usage-line"), data = health.data, points = data.trend.points, named = usageStepName(data.trend.step);
  var used = ["finished", "stopped", "failed", "unknown"].filter(function (one) { return points.some(function (point) { return point[one]; }); });
  var sum = function (point) { return used.reduce(function (all, one) { return all + point[one]; }, 0); }, word = function (one) { return t("ui.health.end." + one); };
  line.appendChild(el("h2", "", t("ui.health.ends")));
  var flip = usageButton(t(health.table ? "ui.usage.asChart" : "ui.usage.asTable"), function () { health.table = !health.table; healthPaint(); }); flip.id = "health-flip"; flip.classList.add("usage-end"); line.appendChild(flip);
  box.appendChild(line);
  if (health.table) {
    box.appendChild(usageTable([t("ui.usage.time")].concat(used.map(word), ["turnTime", "turnSlow", "firstText", "firstSlow"].map(function (key) { return t("ui.health." + key); })), points.slice().reverse().map(function (point) {
      return usageRow(el("span", "", named(point.at)), used.map(function (one) { return point[one].toLocaleString(); }).concat([point.turn.typical, point.turn.slow, point.firstText.typical, point.firstText.slow].map(healthTime)));
    })));
    return box;
  }
  var top = Math.max(2, usageCeiling(Math.max.apply(null, points.map(sum).concat([1]))));
  box.appendChild(healthLegend(used.map(function (one) { return [word(one), "usage-key", "var(--h-" + one + ")"]; })));
  box.appendChild(usageFrame("health-ends", t("ui.health.endsAria", { n: points.length }), points, named, function (part) { return (top * part).toLocaleString(); }, function (col, point) {
    var bar = el("div", "usage-bar"); bar.style.height = sum(point) / top * 100 + "%";
    used.slice().reverse().forEach(function (one) { if (!point[one]) return; var part = el("i"); part.style.setProperty("--n", point[one]); part.style.setProperty("--c", "var(--h-" + one + ")"); bar.appendChild(part); });
    if (sum(point)) col.appendChild(bar);
  }, function (point) { return used.map(function (one) { return [word(one), point[one].toLocaleString(), "var(--h-" + one + ")"]; }).concat([[t("ui.usage.total"), sum(point).toLocaleString(), ""]]); }));
  return box;
}

/** The next time over the highest that a person reads as round. */
function healthCeiling(ms) {
  return [100, 200, 500, 1e3, 2e3, 5e3, 1e4, 2e4, 3e4, 6e4, 12e4, 3e5, 6e5, 12e5, 18e5, 36e5, 72e5, 144e5, 288e5, 432e5, 864e5].find(function (one) { return one >= ms; }) || Math.ceil(ms / 864e5) * 864e5;
}
function healthTick(ms) {
  var unit = ms < 1e3 ? ["ms", 1] : ms < 6e4 ? ["s", 1e3] : ms < 36e5 ? ["min", 6e4] : ["h", 36e5];
  return t("ui.health.tick." + unit[0], { n: Math.round(ms / unit[1] * 10) / 10 });
}
/** Typical time as a line, and up to the slowest tenth as a band. A period with nothing timed is a gap: no line runs through it. */
function healthSpeed(id, title, points, key, named) {
  var box = el("div"), times = points.map(function (point) { return point[key]; }), most = Math.max.apply(null, times.map(function (one) { return one.slow || one.typical || 0; }));
  box.appendChild(el("h3", "", title));
  if (!most) { box.appendChild(el("p", "", t("ui.health.nothing"))); return box; }
  var top = healthCeiling(most), has = function (i, what) { return times[i] !== undefined && typeof times[i][what] === "number"; }, y = function (ms) { return ms / top * 100; };
  var chart = usageFrame(id, title + ". " + t("ui.health.speedAria", { n: points.length }), points, named, function (part) { return healthTick(top * part); }, function (col, point, i) {
    Object.keys({ slow: 1, typical: 1 }).forEach(function (what) { // a point with no neighbour has no line to be seen by
      if (!has(i, what) || has(i - 1, what) || has(i + 1, what)) return;
      var dot = el("i", "health-dot"); dot.dataset.at = what; dot.style.bottom = y(times[i][what]) + "%"; col.appendChild(dot);
    });
  }, function (point) { return [[t("ui.health.typical"), healthTime(point[key].typical), ""], [t("ui.health.slowest"), healthTime(point[key].slow), ""], [t("ui.health.timed"), point[key].n.toLocaleString(), ""]]; });
  var svg = document.createElementNS("http://www.w3.org/2000/svg", "svg"), at = function (i, what) { return (i + 0.5) + " " + (100 - y(times[i][what])); };
  svg.setAttribute("class", "health-band"); svg.setAttribute("viewBox", "0 0 " + points.length + " 100"); svg.setAttribute("preserveAspectRatio", "none"); svg.setAttribute("aria-hidden", "true");
  function draw(cls, path) { if (!path) return; var node = document.createElementNS("http://www.w3.org/2000/svg", "path"); node.setAttribute("class", cls); node.setAttribute("d", path); svg.appendChild(node); }
  function line(what) { return times.map(function (one, i) { return has(i, what) ? (has(i - 1, what) ? "L" : "M") + at(i, what) : ""; }).join(""); }
  draw("between", times.map(function (one, i) { return has(i, "slow") && has(i + 1, "slow") ? "M" + at(i, "slow") + "L" + at(i + 1, "slow") + "L" + at(i + 1, "typical") + "L" + at(i, "typical") + "Z" : ""; }).join(""));
  draw("slow", line("slow")); draw("typical", line("typical"));
  chart.insertBefore(svg, chart.lastChild); box.appendChild(chart);
  return box;
}
function healthSpeeds(data) {
  var box = el("section"), pair = el("div", "health-pair"), named = usageStepName(data.trend.step);
  box.appendChild(el("h2", "", t("ui.health.speed")));
  box.appendChild(healthLegend([[t("ui.health.typical"), "health-line"], [t("ui.health.slowest"), "health-line-slow"]]));
  pair.appendChild(healthSpeed("health-turn", t("ui.health.turnTime"), data.trend.points, "turn", named));
  pair.appendChild(healthSpeed("health-first", t("ui.health.firstText"), data.trend.points, "firstText", named));
  box.appendChild(pair);
  return box;
}

/** A section with a table: its heads are named by key, its rows by a name with a word under it and their figures. */
function healthTable(title, hint, heads, rows, rest) {
  var box = el("section");
  box.appendChild(el("h2", "", t("ui.health." + title)));
  if (hint) box.appendChild(el("p", "", t("ui.health." + hint)));
  if (!rows.length) { box.appendChild(el("p", "", t("ui.health.nothing"))); return box; }
  box.appendChild(usageTable(heads.map(function (key) { return t("ui.health." + key); }), rows.map(function (row) {
    var first = el("div"); first.appendChild(el("span", "usage-name", row[0])); if (row[1]) first.appendChild(el("span", "usage-sub", row[1]));
    return usageRow(first, row.slice(2).map(function (cell) { return typeof cell === "number" ? cell.toLocaleString() : cell; }));
  })));
  if (rest && rest.n) box.appendChild(el("p", "", t("ui.health.rest", { n: rest.n.toLocaleString(), count: rest.count.toLocaleString() })));
  return box;
}
function healthTables(data) {
  var ended = data.turns.finished + data.turns.stopped + data.turns.failed;
  return [
    healthTable("reasons", "", ["reason", "turns", "share"], data.why.map(function (one) { return [healthWhy(one.end, one.why), t("ui.health.end." + one.end), one.n, usageShare(one.n, ended)]; })),
    healthTable("models", "modelsHint", ["model", "calls", "failureRate", "firstText", "slowest", "took", "slowest"], data.models.rows.map(function (one) {
      return [one.model, one.provider, one.calls, healthRate(one.rate), healthTime(one.firstText.typical), healthTime(one.firstText.slow), healthTime(one.took.typical), healthTime(one.took.slow)]; }), data.models.rest),
    healthTable("tools", "toolsHint", ["tool", "calls", "failureRate", "failed", "refused", "toolAsked", "notRun", "noResult", "typical", "slowest"], data.tools.rows.map(function (one) {
      return [one.tool === "(hidden)" ? t("ui.usage.hidden") : one.tool === "(not offered)" ? t("ui.health.notOffered") : one.tool, "", one.calls, healthRate(one.rate), one.failed,
        one.refused, one.asked, one.notRun, one.unknown, healthTime(one.took.typical), healthTime(one.took.slow)]; }), data.tools.rest),
    healthTable("waits", "waitsHint", ["askedFor", "asked", "answered", "refusedBy", "expired", "withdrawn", "waiting", "typical", "slowest"], data.waits.rows.map(function (one) {
      return [t("ui.health.wait." + one.kind), "", one.total, one.answered, one.refused, one.expired, one.withdrawn, one.waiting, healthTime(one.time.typical), healthTime(one.time.slow)]; })),
    healthTable("runs", "runsHint", ["routine", "runCount", "done", "partial", "failed", "blocked", "noResult", "skipped", "typical"], data.routines.rows.map(function (one) {
      return [one.routine === "(hidden)" ? t("ui.usage.hidden") : one.name || one.routine, "", one.runs, one.done, one.partial, one.failed, one.blocked, one.unknown, one.skipped, healthTime(one.time.typical)]; }), data.routines.rest),
  ];
}

/** Draws the page into its own node, which survives a redraw of the view. Focus stays on the control that was used. */
function healthPaint() {
  var health = healthState();
  if (!health.node) health.node = el("div", "usage-page health-page");
  var page = health.node, data = health.data, main = el("div", "usage-main"), had = document.activeElement && page.contains(document.activeElement) ? document.activeElement.id : "";
  main.appendChild(healthControls(health));
  if (health.error) main.appendChild(el("p", "", t("ui.health.failedRead", { why: health.error })));
  else if (!data) main.appendChild(el("p", "", t("ui.health.reading")));
  else {
    main.appendChild(healthTiles(data)); main.appendChild(healthCoverage(health));
    if (data.turns.total + data.calls.calls + data.waits.all.total + data.routines.all.runs === 0) main.appendChild(el("p", "", t("ui.health.none")));
    else { main.appendChild(healthEnds(health)); if (!health.table) main.appendChild(healthSpeeds(data)); healthTables(data).forEach(function (part) { main.appendChild(part); }); }
  }
  page.setAttribute("aria-busy", String(!!health.reading)); page.style.opacity = health.reading && data ? ".6" : "";
  page.replaceChildren(main);
  var to = had ? document.getElementById(had) : null; if (to) to.focus({ preventScroll: true });
}
function renderHealthPage(view) {
  var health = healthState();
  if (!health.node) healthPaint();
  if (!health.asked) loadHealth();
  view.appendChild(health.node); view.scrollTop = health.top;
  if (health.watching) return;
  health.watching = true;
  view.addEventListener("scroll", function () { if (next.view === "health" && health.node.isConnected) health.top = view.scrollTop; });
}
`;
