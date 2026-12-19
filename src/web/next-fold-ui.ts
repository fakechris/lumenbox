/**
 * The folded line of work in a thread (INV-3303), the same in every session: how long it took to the second, how many
 * steps and how many went wrong, without opening it; opened, a run of looking-at-things is one line, each step says when,
 * and a step opens on the whole of what it was given and what came back. A delivered file and something committed to
 * memory are not steps to find inside a fold: each is a line of its own.
 *
 * Every fold here is a <details> with a key, so what a person opened stays open across the page's redraws (keepEdits).
 */
export const NEXT_FOLD_CSS = `
.fold > summary .fold-n, .fold > summary .fold-bad { margin-left: 8px; padding: 0 6px; border: 1px solid var(--border); border-radius: 4px; font-size: 11.5px; color: var(--muted); }
.fold > summary .fold-bad { color: var(--bad); border-color: var(--bad); }
.fold li > details > summary { cursor: pointer; list-style: none; display: flex; gap: 8px; align-items: baseline; }
.fold li > details > summary::-webkit-details-marker { display: none; }
.fold li > details > summary .step-what { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.fold li > details[open] > summary .step-what { white-space: normal; overflow-wrap: anywhere; }
.fold li time { flex: none; color: var(--soft); font-size: 11.5px; }
.fold .step-full { margin: 4px 0 8px; padding: 8px 10px; border-radius: 8px; background: var(--bg); white-space: pre-wrap; overflow-wrap: anywhere; }
.fold .step-full { font: 12px/1.5 "IBM Plex Mono", ui-monospace, monospace; max-height: 320px; overflow: auto; }
.fold .fold-group > summary { cursor: pointer; color: var(--muted); }
.fold .fold-group > ul { margin: 2px 0 2px 2px; padding-left: 14px; }
.made-row { display: flex; align-items: center; gap: 8px; width: 100%; max-width: var(--thread, 720px); margin: 0 auto 10px; padding: 7px 12px; }
.made-row { border: 1px solid var(--border); border-radius: 10px; background: var(--bg); font: inherit; color: inherit; text-align: left; }
button.made-row { cursor: pointer; }
.made-row .made-what { flex: 1; min-width: 0; overflow-wrap: anywhere; }
.made-row .why { flex: none; }
`;

export const NEXT_FOLD_JS = `
/** Whether a step only looks: a run of such steps is one line, opened on demand. */
function stepLooks(step) {
  return !step.isError && /^(read_file|list_dir|ReadKept|ReadHistory|Recall|WebFetch|WebSearch|browser_read|browser_snapshot|browser_pages|lookup|OtherThreads|Teammates|ReadFeishuDoc|FindMcpTool)$/.test(step.name || "");
}

/** How long a stretch of work took, to the second: seconds under a minute, minutes and seconds under an hour, then hours. "" when the entries carry no times. */
function workedFor(from, to) {
  var ms = Date.parse(to) - Date.parse(from);
  if (!(ms >= 0)) return "";
  var seconds = Math.max(1, Math.round(ms / 1000));
  if (seconds < 60) return t("ui.next.chat.workedSeconds", { n: seconds });
  if (seconds < 3600) return seconds % 60 ? t("ui.next.chat.workedMinSec", { m: Math.floor(seconds / 60), s: seconds % 60 }) : t("ui.next.chat.worked", { n: seconds / 60 });
  return t("ui.next.chat.workedHours", { n: Math.round(seconds / 360) / 10 });
}

/** The steps of one entry, each knowing when: a step has no time of its own, its entry has. */
function stepsAt(tools, at) { return at ? tools.map(function (tool) { return tool.at ? tool : Object.assign({ at: at }, tool); }) : tools; }

/** One step as a line that opens: what it was, when, and inside it the whole of what it was given and what came back. */
function stepLine(step, key) {
  var item = el("li", step.isError ? "bad" : ""), head = (step.phrase && step.phrase["{{@locale}}"]) || step.name || "";
  var detail = String(step.detail || ""), result = typeof step.result === "string" ? step.result : "";
  var path = step.name === "read_file" && detail.charAt(0) === "/";
  var what = el("span", "step-what");
  what.appendChild(el("b", "", head));
  what.appendChild(path ? el("code", "", detail) : el("span", "", " " + clip(detail, 160)));
  var when = typeof clock === "function" && step.at ? clock(step.at) : "";
  // Nothing more to show than the line holds: it stays a plain line.
  if (!result && detail.replace(/\\s+/g, " ").length <= 160) {
    item.appendChild(what); if (when) item.appendChild(el("time", "", when));
    return item;
  }
  var box = el("details", "step"), top = el("summary", "");
  if (box.dataset) box.dataset.foldKey = key;
  top.appendChild(what); if (when) top.appendChild(el("time", "", when));
  box.appendChild(top);
  var full = (path || detail.replace(/\\s+/g, " ").length <= 160 ? "" : detail + (result ? String.fromCharCode(10, 10) : "")) + result;
  // The whole of it, up to what a page can hold: a longer result is read in the work's technical detail.
  box.appendChild(el("pre", "step-full", full.length > 20000 ? full.slice(0, 20000) + String.fromCharCode(10) + t("ui.next.chat.stepCut") : full));
  item.appendChild(box);
  return item;
}

/**
 * A stretch of work as one fold. Its line says how long, how many steps, and how many went wrong. Inside, four or more
 * steps in a row that only look are one line saying how many; a note the agent made between steps is a line of its own.
 * closedOf(step), when given, says what became of a step that never ran.
 */
function stepsFold(steps, from, to, key, closedOf) {
  var box = el("details", "fold"), top = el("summary", ""), list = el("ul");
  var tools = steps.filter(function (step) { return !step.note; }), bad = tools.filter(function (step) { return step.isError; }).length;
  if (box.dataset) box.dataset.foldKey = key;
  var took = workedFor(from, to), count = tCount("ui.next.chat.steps", tools.length || steps.length);
  top.appendChild(el("span", "", took || count));
  if (took && tools.length) top.appendChild(el("span", "fold-n", count));
  if (bad) top.appendChild(el("span", "fold-bad", tCount("ui.next.chat.stepsWrong", bad)));
  box.appendChild(top);
  // A step whose approval lapsed or was withdrawn is said as that (consentHistory, next-dock-ui.ts), in place of what it would have run.
  var closed = function (step) { return closedOf ? closedOf(step) : null; };
  var line = function (step, index) {
    var ended = closed(step), said;
    if (!ended) return stepLine(step, key + ":" + (step.toolUseId || index));
    said = el("li", ""); said.appendChild(el("b", "", ended.head)); said.appendChild(el("span", "", " " + ended.text));
    return said;
  }, at = 0;
  while (at < steps.length) {
    var step = steps[at];
    if (step.note) { list.appendChild(el("li", "step-note", clip(step.text, 240))); at++; continue; }
    var end = at;
    while (end < steps.length && !steps[end].note && stepLooks(steps[end]) && !closed(steps[end])) end++;
    if (end - at >= 4) {
      var group = el("details", "fold-group"), inside = el("ul"), holder = el("li", "");
      if (group.dataset) group.dataset.foldKey = key + ":looks:" + (steps[at].toolUseId || at);
      group.appendChild(el("summary", "", tCount("ui.next.chat.looked", end - at)));
      for (var i = at; i < end; i++) inside.appendChild(line(steps[i], i));
      group.appendChild(inside); holder.appendChild(group); list.appendChild(holder);
      at = end; continue;
    }
    list.appendChild(line(step, at)); at++;
  }
  box.appendChild(list);
  if (typeof foldLinks === "function") foldLinks(list);
  return box;
}

/** Whether a step is a line of its own in the thread, not a step inside a fold: something the agent committed to memory. */
function stepStands(tool) { return tool.name === "RememberFact" && !tool.isError; }
/** What the agent committed to memory, as a line of its own. */
function rememberedRow(tool) {
  var row = el("div", "made-row");
  row.appendChild(el("span", "made-what", t("ui.next.chat.remembered", { what: clip(tool.detail || "", 200) })));
  return row;
}

/**
 * The files delivered on this page's work, each a line at the time it was delivered, opening the delivery beside the page.
 * In the order they were made; before(entry) gives the ones older than an entry, rest() the others.
 */
function deliveredAmong() {
  var made = [];
  taskRows().forEach(function (row) {
    if (row.assigneeId !== chat.agentId || !sessionShows(row.conversation)) return;
    (row.deliverables || []).forEach(function (file) {
      var line = el("button", "made-row");
      line.type = "button"; if (line.dataset) line.dataset.delivered = row.id + "/" + file.id;
      line.appendChild(el("span", "made-what", t("ui.next.chat.delivered", { name: file.name, size: typeof bytes === "function" ? bytes(file.size) : "" })));
      line.appendChild(el("span", "why", t("ui.next.chat.deliveredOpen")));
      line.addEventListener("click", function () { openReviewPane(row.id); });
      made.push({ at: String(file.at || ""), node: line });
    });
  });
  made.sort(function (a, b) { return a.at.localeCompare(b.at); });
  return {
    before: function (entry) { var out = []; while (made.length && entry.at && made[0].at <= entry.at) out.push(made.shift().node); return out; },
    rest: function () { return made.splice(0).map(function (one) { return one.node; }); },
  };
}
`;
