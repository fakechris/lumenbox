/**
 * Global conversation search (`GET /api/history/search`, INV-1751, docs/138): accessible directly from the
 * left sidebar (`data-nav="search"` or `⌘K` / `Ctrl+K`) to every person for the agents they may read,
 * on the same index and query grammar as the agents' `SearchHistory` tool.
 */
export const NEXT_HISTORY_SEARCH_JS = `
var historySearch = { q: "", agent: "", since: "", hosted: false, hits: null, more: false, incomplete: null, error: "", busy: false, asked: 0 };

/** Words, or /a regular expression/ between slashes. */
function runHistorySearch() {
  var state = historySearch, q = state.q.trim(), request = ++state.asked;
  if (!q) return;
  var regex = q.length > 2 && q.charAt(0) === "/" && q.charAt(q.length - 1) === "/";
  var query = (regex ? "regex=" + encodeURIComponent(q.slice(1, -1)) : "q=" + encodeURIComponent(q)) +
    (state.agent ? "&agent=" + encodeURIComponent(state.agent) : "") + (state.since ? "&since=" + state.since : "") +
    (state.hosted ? "&kinds=message,call,result,notice,summary,reminder" : "");
  state.busy = true; state.error = ""; render();
  getJson("/api/history/search?" + query).then(function (got) {
    if (request !== state.asked) return;
    state.hits = got.hits || []; state.more = !!got.more; state.incomplete = got.incomplete || null;
  }, function (error) { if (request === state.asked) { state.hits = null; state.error = error.message; } })
    .then(function () { if (request === state.asked) { state.busy = false; render(); } });
}

/** One hit: where and whose on one line, with the way to the conversation; what was said under it. */
function historyHitRow(hit) {
  var row = el("div", "search-hit"), head = el("div", "search-hit-head"), where = el("span", "why");
  var said = [clock(hit.at) ? new Date(hit.at).toLocaleDateString() + " " + clock(hit.at) : "", hit.agent, hit.conversation === "main" ? t("ui.next.search.main") : hit.conversation];
  where.textContent = said.filter(Boolean).join(" · ") + " · " + t("ui.next.search.role." + hit.role) + (hit.kind === "call" || hit.kind === "result" ? " (" + t("ui.next.search.kind." + hit.kind) + ")" : "");
  where.title = hit.anchor || "";
  var open = el("button", "act", t("ui.next.search.open"));
  open.addEventListener("click", function () { openChat(hit.agentId); if (hit.conversation !== "main") { chat.focus = hit.conversation; render(); } });
  head.appendChild(where); head.appendChild(open);
  var text = el("div", "search-hit-snippet", hit.snippet);
  row.appendChild(head); row.appendChild(text);
  return row;
}

function drawHistorySearchBody(body) {
  var state = historySearch, form = el("form", "search-bar");
  var words = el("input"); words.type = "search"; words.dataset.globalSearch = "1"; words.value = state.q;
  words.placeholder = t("ui.next.search.placeholder"); words.setAttribute("aria-label", t("ui.next.search.title"));
  words.dataset.editKey = "global-search:q";
  words.addEventListener("input", function () { state.q = words.value; });
  var who = el("select"); who.setAttribute("aria-label", t("ui.next.search.agent"));
  [{ id: "", name: t("ui.next.search.everyone") }].concat(Object.keys(next.agents).map(function (id) { return { id: id, name: next.agents[id].name }; })).forEach(function (agent) {
    var option = el("option", "", agent.name); option.value = agent.id; option.selected = agent.id === state.agent; who.appendChild(option);
  });
  who.addEventListener("change", function () { state.agent = who.value; });
  var when = el("select"); when.setAttribute("aria-label", t("ui.next.search.since"));
  [["", "anytime"], ["1d", "day"], ["7d", "week"], ["30d", "month"]].forEach(function (pair) {
    var option = el("option", "", t("ui.next.search." + pair[1])); option.value = pair[0]; option.selected = pair[0] === state.since; when.appendChild(option);
  });
  when.addEventListener("change", function () { state.since = when.value; });
  var go = el("button", "act-primary", t(state.busy ? "ui.next.search.searching" : "ui.next.search.go")); go.type = "submit"; go.disabled = state.busy;
  form.addEventListener("submit", function (event) { event.preventDefault(); runHistorySearch(); });
  [words, who, when, go].forEach(function (node) { form.appendChild(node); });
  body.appendChild(form);

  var hosted = el("label", "tool"), box = el("input"); box.type = "checkbox"; box.checked = state.hosted;
  box.addEventListener("change", function () { state.hosted = box.checked; });
  hosted.appendChild(box); hosted.appendChild(document.createTextNode(" " + t("ui.next.search.hosted")));
  body.appendChild(hosted);

  if (state.error) { body.appendChild(el("p", "why", state.error)); return; }
  if (state.hits === null) { body.appendChild(el("p", "why", t("ui.next.search.hint"))); return; }
  if (state.incomplete && state.incomplete.behind) body.appendChild(el("div", "needbox", t("ui.next.search.behind", { n: state.incomplete.behind })));
  if (state.incomplete && state.incomplete.reached) body.appendChild(el("div", "needbox", t("ui.next.search.reached", { at: new Date(state.incomplete.reached).toLocaleString() })));
  if (!state.hits.length) { body.appendChild(el("p", "why", t("ui.next.search.none"))); return; }
  body.appendChild(el("p", "why", t(state.more ? "ui.next.search.countMore" : "ui.next.search.count", { n: state.hits.length })));
  var list = el("div", "setting-list");
  state.hits.forEach(function (hit) { list.appendChild(historyHitRow(hit)); });
  body.appendChild(list);
}

function renderSearch(view) {
  var shell = el("div", "search-shell"), card = el("section", "setting");
  drawHistorySearchBody(card);
  shell.appendChild(card);
  view.appendChild(shell);
}

function historySearchFold() {
  return systemFold(t("ui.next.search.title"), "search", drawHistorySearchBody);
}
`;
