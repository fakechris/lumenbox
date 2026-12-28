/**
 * The folded line of work in a thread (INV-3303), the same in every session: how long it took to the second, how many
 * steps and how many went wrong, without opening it; opened, a run of looking-at-things is one line, each step says when,
 * and a step opens on the whole of what it was given, what changed and what came back. A delivered file is not a step to
 * find inside a fold: it is a line of its own, from the record of the delivery.
 *
 * A line of its own is drawn only from a fact the host recorded. That a tool call returned is not one: a note sent for a
 * person's approval returns like one that was kept, so what an agent committed to memory stays a step, with what the
 * call answered inside it.
 *
 * Every fold here is a <details> with a key, so what a person opened stays open across the page's redraws (keepEdits).
 */
export const NEXT_FOLD_CSS = `
.fold > summary { display: flex; align-items: center; flex-wrap: wrap; gap: 6px 10px; list-style: none; line-height: 20px; }
.fold > summary::-webkit-details-marker { display: none; }
.fold > summary::before, .fork-strip .fork-chip::after { content: ""; width: 6px; height: 6px; border: solid currentColor; border-width: 1px 1px 0 0; transform: rotate(45deg); flex: none; }
.fold[open] > summary::before { transform: rotate(135deg); }
.fold-bad { display: inline-flex; align-items: center; gap: 5px; padding: 0; background: none; border: 0; color: var(--warn); font: inherit; }
.fold-bad:hover { text-decoration: underline; }
.fold-bad::before { content: "⚠︎"; font: 16px/1 system-ui; }
.fold li.bad:focus { outline: 2px solid var(--warn); outline-offset: 2px; }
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
/**
 * A fold's name, kept across redraws (what was opened stays open, where the person reads stays put): its first call (INV-2821).
 * One turn cut into several folds by what it said or showed between them gives each its own, and the name holds from the live
 * turn to the record. A fold with no call yet is named by where it began.
 */
function stepsKey(conversation, steps, origin) {
  var first = steps.filter(function (step) { return !step.note && step.toolUseId; })[0];
  return "steps:" + conversation + ":" + (first ? (first.turnId || "") + ":" + first.toolUseId : origin);
}
function stepsOrigin(entry, index) { return (entry.turnId || "") + "@" + (entry.at || entry.messageAt || String(index)); }

function stepsAt(tools, at) { return at ? tools.map(function (tool) { return tool.at ? tool : Object.assign({ at: at }, tool); }) : tools; }

/** Whether a long step is shown whole: asked for by its key, and kept with what else a person unfolded in this conversation. */
function stepWhole(key, show) {
  var kept = typeof chat !== "undefined" && chat.expandedMsgs ? chat.expandedMsgs : null;
  if (show && kept) kept["step:" + key] = true;
  return !!(kept && kept["step:" + key]);
}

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
  if (!result && !(step.diff && step.diff.lines && step.diff.lines.length) && detail.replace(/\\s+/g, " ").length <= 160) {
    item.appendChild(what); if (when) item.appendChild(el("time", "", when));
    return item;
  }
  var box = el("details", "step"), top = el("summary", "");
  if (box.dataset) box.dataset.foldKey = key;
  top.appendChild(what); if (when) top.appendChild(el("time", "", when));
  box.appendChild(top);
  var line = String.fromCharCode(10), parts = [];
  if (!path && detail.replace(/\\s+/g, " ").length > 160) parts.push(detail);
  // What an edit changed, as its lines (line-diff.ts): the change is the step, more than the call's answer is.
  if (step.diff && Array.isArray(step.diff.lines) && step.diff.lines.length) parts.push(step.diff.lines.map(function (one) { return one.op + " " + one.text; }).join(line));
  if (result) parts.push(result);
  var full = parts.join(line + line), all = full.length <= 20000 || stepWhole(key);
  box.appendChild(el("pre", "step-full", all ? full : full.slice(0, 20000)));
  if (!all) {
    // A page is not made to hold every long result at once; the rest of this one is one press away, and stays shown.
    var more = el("button", "act", t("ui.next.chat.stepAll", { n: full.length.toLocaleString() }));
    more.type = "button"; if (more.dataset) more.dataset.stepAll = key;
    more.addEventListener("click", function () { stepWhole(key, true); render(); });
    box.appendChild(more);
  }
  item.appendChild(box);
  return item;
}

/**
 * A stretch of work as one fold. Its line says how long, how many steps, and how many went wrong. Inside, four or more
 * steps in a row that only look are one line saying how many; a note the agent made between steps is a line of its own.
 * closedOf(step), when given, says what became of a step that never ran.
 */
function stepsFold(steps, from, to, key, closedOf, agentId) {
  var box = el("details", "fold"), top = el("summary", ""), list = el("ul");
  // Only the original call that stopped at the gate carries the card ID. A retry
  // that ran on the grant can also say "asked", but its errors are real.
  steps = steps.map(function (step) {
    return step.isError && step.gate && step.gate.approvalId ? Object.assign({}, step, { isError: false }) : step;
  });
  var tools = steps.filter(function (step) { return !step.note; }), bad = tools.filter(function (step) { return step.isError; }).length;
  if (box.dataset) box.dataset.foldKey = key;
  var took = workedFor(from, to), count = tCount("ui.next.chat.steps", tools.length || steps.length);
  top.appendChild(el("span", "fold-n", tools.length ? t("ui.next.chat.executed", { count: count }) : tCount("ui.next.chat.notes", steps.length)));
  if (took) top.appendChild(el("span", "", "· " + took));
  if (bad) {
    var warning = el("button", "fold-bad", tCount("ui.next.chat.stepsWrong", bad));
    warning.type = "button";
    warning.onclick = function (event) {
      event.preventDefault();
      box.open = true;
      var failed = list.querySelector("li.bad");
      if (!failed) return;
      var detail = failed.querySelector("details");
      if (detail) detail.open = true;
      failed.tabIndex = -1;
      failed.focus({ preventScroll: true });
      failed.scrollIntoView({ block: "nearest" });
    };
    box.onkeydown = function (event) {
      if (event.key !== "Escape" || !box.open) return;
      event.stopPropagation();
      box.open = false;
      top.focus();
    };
    top.appendChild(warning);
  }
  box.appendChild(top);
  // A step whose approval lapsed or was withdrawn is said as that (consentHistory, next-dock-ui.ts), in place of what it would have run.
  var closed = function (step) { return closedOf ? closedOf(step) : null; };
  var line = function (step, index) {
    var ended = closed(step), said;
    if (!ended || ended.approval) return stepLine(ended ? Object.assign({}, step, { result: ended.approval }) : step, key + ":" + (step.toolUseId || index));
    said = el("li", step.isError ? "bad" : "");
    said.appendChild(el("b", "", (step.phrase && step.phrase["{{@locale}}"]) || ended.head)); said.appendChild(el("span", "", " " + ended.text)); // in the reader's words, as any step is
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
  if (typeof foldLinks === "function") foldLinks(list, agentId);
  return box;
}

/**
 * The files delivered on this page's work, each a line at the time it was delivered, opening that file beside the page.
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
      // That delivery, by its id: two files of one name, or two versions of one file, each open their own (next-delivered-ui.ts).
      line.addEventListener("click", function () {
        var held = store.ui.deliveredPreviews.review, key = row.id + "/" + file.id;
        if (!held[key]) held[key] = deliverablePreview(row.id, file);
        openReviewPane(row.id);
      });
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
