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
var memorySource = { asking: null };

function memorySourceAsk(agentId, scope, line, source) {
  postJson("/api/memory/source", { agent: agentId, action: "preview", source: source }).then(function (impact) {
    var count = (impact.own || []).length + (impact.shared || []).length;
    if (!count) { toast(t("ui.next.memory.source.nothing")); return; }
    memorySource.asking = { agentId: agentId, line: scope + ":" + line.version, source: source, impact: impact };
    render();
  }, failed);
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
    postJson("/api/memory/source", { agent: agentId, action: "withdraw", source: asking.source, version: impact.version }).then(function (got) {
      memorySource.asking = null;
      memory.lines = { own: got.own || [], shared: got.shared || [] };
      toast(t("ui.next.memory.source.done", { n: own + shared, source: asking.source }));
      loadMemory(); render();
    }, function (error) { memorySource.asking = null; failed(error); loadMemoryOf(agentId); });
  });
  acts.appendChild(cancel); acts.appendChild(sure); box.appendChild(acts);
  return box;
}

/** Where a line was learned, and — while it is live — a way to withdraw each of those places and all learned from it, under the line. */
function memorySourceInto(agentId, scope, line, text, item) {
  var from = line.from || [];
  if (!from.length) return;
  var learned = el("div", "why", t("ui.next.memory.source.from", { from: from.join(", ") }));
  learned.style.whiteSpace = "normal"; learned.style.overflowWrap = "anywhere";
  text.appendChild(learned);
  if (line.status !== "live") return;
  var under = el("div", ""), acts = el("div", "acts"), asking = memorySource.asking;
  // The line wraps so the source acts sit under it; the words keep sharing the first row with the line's own acts.
  under.style.flexBasis = "100%"; item.style.flexWrap = "wrap"; text.style.flex = "1 1 0"; text.style.minWidth = "0";
  from.forEach(function (source) {
    var go = el("button", "act", t("ui.next.memory.source.withdraw", { source: source }));
    go.addEventListener("click", function () { memorySourceAsk(agentId, scope, line, source); });
    acts.appendChild(go);
  });
  under.appendChild(acts); item.appendChild(under);
  if (asking && asking.agentId === agentId && asking.line === scope + ":" + line.version) under.appendChild(memorySourceConfirm(agentId, asking));
}
`;
