/**
 * Withdrawing a memory source on the rebuilt Settings → Memory (INV-2352; the act is INV-894's). A remembered line
 * says where it was learned (`from`: a message, a moment of a conversation, or a whole conversation). Withdrawing one
 * of those places stops every live line learned from it being used, in the agent's own memory and in what it shares
 * with its team, and blocks the same place from being learned from again.
 *
 * The page asks the server first (`POST /api/memory/source`, action `preview`) and shows the person exactly which
 * lines would stop, and how many, before it sends `withdraw` with the preview's version; if anything changed in
 * between the server refuses and the person looks again. What it does not do is said too: the conversation itself
 * stays on record, the lines stay in the list marked withdrawn, and there is no way back. Who may is the server's
 * answer (`refused` in server.ts): anyone who may drive the agent and is in its box.
 */
export const NEXT_SET_MEMORY_SOURCE_JS = `
// asking: { agentId, line: scope + ":" + version, source, impact } once a preview has answered, until it is sent or cancelled.
var memorySource = { asking: null, group: 0 };

function memorySourceAsk(agentId, scope, line, source) {
  var preview = memory.preview = {};
  postJson("/api/memory/source", { agent: agentId, action: "preview", source: source }, undefined, { keepEdits: true }).then(function (impact) {
    if (memory.preview !== preview || memory.open !== agentId) return;
    var count = (impact.own || []).length + (impact.shared || []).length;
    if (!count) { toast(t("ui.next.memory.source.nothing")); return; }
    memorySource.asking = { agentId: agentId, line: scope + ":" + line.version, source: source, impact: impact };
    render();
  }, function (error) { if (memory.preview === preview && memory.open === agentId) failed(error); });
}

/** What will stop, said before it is sent: the count, the lines themselves, what stays, and that it cannot be undone. */
function memorySourceConfirm(agentId, asking) {
  var impact = asking.impact, own = (impact.own || []).length, shared = (impact.shared || []).length;
  var box = el("div", "needbox"), acts = el("div", "acts");
  var sure = el("button", "act-danger", t("ui.next.memory.source.sure", { n: own + shared })), cancel = el("button", "act", t("ui.next.auto.cancel"));
  box.setAttribute("role", "alert");
  box.appendChild(el("div", "", t("ui.next.memory.source.ask", { source: asking.source, own: own, shared: shared })));
  (impact.own || []).concat(impact.shared || []).forEach(function (hit) { box.appendChild(el("div", "why", "· " + clip(hit.text, 120))); });
  box.appendChild(el("div", "", t("ui.next.memory.source.stays")));
  cancel.addEventListener("click", function () { memorySource.asking = null; render(); });
  sure.addEventListener("click", function () {
    sure.disabled = cancel.disabled = true;
    postJson("/api/memory/source", { agent: agentId, action: "withdraw", source: asking.source, version: impact.version }).then(function () {
      if (memorySource.asking === asking) memorySource.asking = null;
      toast(t("ui.next.memory.source.done", { n: own + shared, source: asking.source }));
      refreshMemoryAfterWrite();
    }, function (error) {
      if (memorySource.asking === asking) memorySource.asking = null;
      failed(error); refreshMemoryAfterWrite();
    });
  });
  acts.appendChild(cancel); acts.appendChild(sure); box.appendChild(acts);
  return box;
}

/** Where a line was learned, and — while it is live — a way to withdraw each of those places and all learned from it, under the line. */
function memorySourceInto(agentId, scope, line, text, item) {
  var from = line.from || [];
  if (!from.length) return;
  if (line.status !== "live") {
    text.appendChild(el("div", "why", t("ui.next.memory.source.from", { from: from.join(", ") })));
    return;
  }
  var under = el("details", "memory-source-under"), asking = memorySource.asking;
  item.appendChild(under);
  under.appendChild(el("summary", "", t("ui.next.memory.source.manage", { n: from.length })));
  if (asking && asking.agentId === agentId && asking.line === scope + ":" + line.version) {
    under.open = true;
    under.appendChild(memorySourceConfirm(agentId, asking));
    return;
  }
  var list = el("div", "memory-source-list"), group = "source-" + (++memorySource.group);
  var selected = el("p", "why"), go = el("button", "act", t("ui.next.memory.source.preview"));
  go.disabled = true;
  selected.setAttribute("aria-live", "polite");
  var rows = from.map(function (source) {
    var label = el("label"), pick = el("input");
    pick.type = "radio"; pick.name = group; pick.value = source;
    label.appendChild(pick); label.appendChild(el("span", "", source)); list.appendChild(label);
    pick.addEventListener("change", function () {
      selected.textContent = t("ui.next.memory.source.selected", { source: source });
      go.disabled = false;
    });
    return { label: label, pick: pick };
  });
  if (rows.length > 5) {
    var search = el("input");
    search.type = "search"; search.placeholder = t("ui.next.memory.source.search");
    search.setAttribute("aria-label", search.placeholder);
    search.addEventListener("input", function () {
      var query = search.value.trim().toLowerCase();
      rows.forEach(function (row) {
        row.label.hidden = !row.pick.value.toLowerCase().includes(query);
        row.pick.checked = false;
      });
      go.disabled = true;
      selected.textContent = rows.every(function (row) { return row.label.hidden; }) ? t("ui.next.memory.source.noMatch") : "";
    });
    under.appendChild(search);
  }
  go.addEventListener("click", function () {
    var row = rows.find(function (entry) { return entry.pick.checked && !entry.label.hidden; });
    if (row) memorySourceAsk(agentId, scope, line, row.pick.value);
  });
  under.appendChild(list); under.appendChild(selected); under.appendChild(go);
}
`;
