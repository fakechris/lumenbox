/**
 * In-conversation entity pills and the right-hand structured Review / Diff pane (INV-2547, docs/115).
 *
 * Recognises repository PR/issue references (`owner/repo#123`, `PR #123`, `INV-1234`) in assistant
 * replies as compact clickable pills, and adds a third `Review` tab beside `Desktop` and `Files`
 * showing change intent, logical walkthrough parts, and collapsible file diffs built from the
 * conversation's `edit_file` diffs (line-diff.ts) and task delivery reports.
 */
export interface EntityRef {
  kind: "pr" | "issue";
  label: string;
}

/** Extracts deduplicated PR / issue entity references from markdown prose outside code fences. */
export function extractEntityRefs(text: string): EntityRef[] {
  const out: EntityRef[] = [];
  const seen = new Set<string>();
  let fence = false;
  for (const line of String(text || "").split("\n")) {
    if (/^\s*```/.test(line)) { fence = !fence; continue; }
    if (fence) continue;
    const stripped = line.replace(/`[^`]*`/g, " ");
    const repoRe = /\b([a-zA-Z0-9_.-]+\/[a-zA-Z0-9_.-]+#\d+|[a-z][a-z0-9_-]{1,30}#\d+)\b/g;
    for (const m of stripped.matchAll(repoRe)) {
      const label = m[1]!;
      if (!seen.has(label)) { seen.add(label); out.push({ kind: "pr", label }); }
    }
    const prRe = /\bPR\s*#(\d+)\b/gi;
    for (const m of stripped.matchAll(prRe)) {
      const label = `PR #${m[1]!}`;
      if (!seen.has(label)) { seen.add(label); out.push({ kind: "pr", label }); }
    }
    const invRe = /\b([A-Z]{2,6}-\d+)\b/g;
    for (const m of stripped.matchAll(invRe)) {
      const label = m[1]!;
      if (!seen.has(label)) { seen.add(label); out.push({ kind: "issue", label }); }
    }
    if (out.length >= 8) break;
  }
  return out.slice(0, 8);
}

export const NEXT_REVIEW_CSS = `
.entity-strip { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 8px; }
.entity-pill { display: inline-flex; align-items: center; gap: 4px; padding: 2px 9px; border-radius: 999px; font-size: 12px; font-weight: 500; }
.entity-pill { border: 1px solid var(--border-strong); background: var(--bg); color: var(--soft); cursor: pointer; }
.entity-pill:hover { border-color: var(--accent); color: var(--text); background: var(--accent-soft); }
.entity-pill[data-kind="pr"] { border-color: var(--blue); color: var(--blue); background: var(--blue-soft); }
.review-pane { display: flex; flex-direction: column; gap: 12px; padding: 12px; overflow: auto; }
.review-head { display: flex; flex-direction: column; gap: 4px; border-bottom: 1px solid var(--border); padding-bottom: 10px; }
.review-head h3 { margin: 0; font-size: 15px; font-weight: 600; overflow-wrap: anywhere; }
.review-section { display: flex; flex-direction: column; gap: 6px; }
.review-section h4 { margin: 0; font-size: 12px; font-weight: 600; color: var(--muted); text-transform: uppercase; letter-spacing: .04em; }
.review-summary { font-size: 13px; color: var(--soft); line-height: 1.5; white-space: pre-wrap; overflow-wrap: anywhere; }
.diff-file { border: 1px solid var(--border); border-radius: 10px; background: var(--surface); overflow: hidden; }
.diff-file summary { display: flex; align-items: center; gap: 8px; padding: 8px 10px; cursor: pointer; font-size: 12.5px; font-family: "IBM Plex Mono", ui-monospace, monospace; }
.diff-file .diff-path { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.diff-file .diff-add-stat { color: var(--ok); font-weight: 600; flex: none; }
.diff-file .diff-del-stat { color: var(--bad); font-weight: 600; flex: none; }
.diff-lines { margin: 0; padding: 6px 0; border-top: 1px solid var(--border); font: 12px/1.45 "IBM Plex Mono", ui-monospace, monospace; overflow: auto; max-height: 300px; }
.diff-line { display: block; padding: 0 10px; white-space: pre; }
.diff-line.diff-add { background: var(--ok-soft); color: var(--ok); }
.diff-line.diff-del { background: var(--bad-soft); color: var(--bad); }
.diff-line.diff-ctx { color: var(--muted); }
.local-host-tag { display: inline-flex; align-items: center; gap: 6px; padding: 3px 10px; border-radius: 999px; font-size: 12px; background: var(--ok-soft); color: var(--ok); font-weight: 500; }
.local-host-tag.host-off { background: var(--rail); color: var(--muted); }
.local-cli-hint { margin-top: 4px; font-size: 12px; color: var(--muted); }
.local-cli-hint code { font-family: "IBM Plex Mono", ui-monospace, monospace; background: var(--surface); padding: 1px 6px; border-radius: 5px; }
`;

export const NEXT_REVIEW_JS = `
${extractEntityRefs.toString()}

/** Opens the right-hand Review pane, optionally highlighting an entity reference clicked in chat. */
function openReviewPane(refLabel) {
  screen2.open = true;
  screen2.tab = "files"; screen2.filesOf = "session"; // what a conversation changed and delivered is the Files tab's (INV-3301)
  screen2.reviewRef = refLabel || "";
  screen2.reviewSig = "";
  renderScreen();
}

/** Appends compact clickable PR / issue entity pills under an assistant bubble (INV-2547). */
function renderEntityPills(node, text) {
  var refs = extractEntityRefs(text);
  if (!refs.length) return;
  var strip = el("div", "entity-strip");
  refs.forEach(function (ref) {
    var pill = el("button", "entity-pill", (ref.kind === "pr" ? "⎇ " : "◎ ") + ref.label);
    pill.type = "button";
    pill.dataset.kind = ref.kind;
    pill.addEventListener("click", function () { openReviewPane(ref.label); });
    strip.appendChild(pill);
  });
  node.appendChild(strip);
}

/** Collects completed, non-error file diffs recorded on edit_file tool steps in the open conversation. */
function collectThreadDiffs() {
  var byPath = {}, order = [];
  (chat.entries || []).forEach(function (entry) {
    if (entry.kind !== "tools") return;
    (entry.tools || []).forEach(function (tool) {
      if (tool.isError || tool.result === undefined) return;
      if (!tool.diff || !tool.diff.lines || !tool.diff.lines.length) return;
      var path = tool.diff.path || tool.name || "";
      if (!byPath[path]) { byPath[path] = { path: path, lines: [], edits: 0, lastAt: "" }; order.push(path); }
      byPath[path].lines = byPath[path].lines.concat(tool.diff.lines);
      // Which steps made it (INV-3243): how many edits, and when the last one was.
      byPath[path].edits++; if (entry.at) byPath[path].lastAt = entry.at;
    });
  });
  return order.map(function (path) { return byPath[path]; });
}

function countDiffStats(lines) {
  var add = 0, del = 0;
  (lines || []).forEach(function (line) { if (line.op === "+") add++; else if (line.op === "-") del++; });
  return { add: add, del: del };
}

/** Resolves a clicked entity reference against the agent's tasks using complete parsed references (not substrings). */
function matchReviewTask(mine, ref) {
  if (!ref) {
    return mine.filter(function (row) { return row.report || (row.deliverables && row.deliverables.length); })[0] || mine[0] || null;
  }
  var needle = String(ref).toLowerCase();
  return mine.filter(function (row) {
    if (String(row.id || "").toLowerCase() === needle) return true;
    var partsText = row.report && row.report.parts ? row.report.parts.map(function (p) { return p.text || ""; }).join("\\n") : "";
    var haystack = [row.title || "", row.description || "", (row.report && row.report.note) || "", partsText].join("\\n");
    return extractEntityRefs(haystack).some(function (found) { return found.label.toLowerCase() === needle; });
  })[0] || null;
}

/**
 * The work whose report and files stand beside this page: the agent's, and in a session that session's own (sessionHolds).
 * Beside one run of a timed task there is none: a piece of work records its conversation, not the run it was done in, and
 * the conversation's work is not offered as that run's.
 */
function reviewTasks(agent) {
  if (typeof sessionRunId === "function" && sessionRunId()) return [];
  return taskRows().filter(function (row) { return agent && row.assigneeId === agent.id && sessionHolds(row); });
}

/** Stable signature for the Review tab so streaming chat deltas do not tear down expanded files or scroll position. */
function reviewSignature(agent) {
  var mine = reviewTasks(agent);
  var target = matchReviewTask(mine, screen2.reviewRef || "");
  var diffs = collectThreadDiffs();
  var diffSig = diffs.map(function (f) { return f.path + ":" + f.lines.length; }).join("|");
  var taskSig = target ? [target.id, target.updatedAt || "", target.report ? target.report.at || "" : "", (target.deliverables || []).length].join(":") : "";
  return [typeof chatTarget === "function" ? chatTarget() : agent ? agent.id : "", screen2.reviewRef || "", taskSig, diffSig].join("::");
}

/** Structured Review tab in the right pane: delivery report via reportBlock() and collapsible applied file diffs (INV-2547). */
function reviewBlock(agent) {
  var box = el("div", "review-pane");
  var mine = reviewTasks(agent);
  var ref = screen2.reviewRef || "";
  var target = matchReviewTask(mine, ref);
  var diffs = collectThreadDiffs();

  if (ref && !target) {
    var missHead = el("div", "review-head");
    missHead.appendChild(el("h3", "", ref));
    box.appendChild(missHead);
    box.appendChild(el("p", "why", t("ui.next.review.noMatch", { ref: ref })));
    if (diffs.length || mine.length) {
      var showAll = el("button", "act", t("ui.next.review.showAll"));
      showAll.type = "button";
      showAll.addEventListener("click", function () { openReviewPane(""); });
      box.appendChild(showAll);
    }
    return box;
  }

  if (ref || target) {
    var head = el("div", "review-head");
    head.appendChild(el("h3", "", ref || (target ? target.title : "")));
    if (target) {
      // Which work this review is of, one press away (INV-3243): the tab said what changed and not what for.
      var ofWork = el("button", "elsewhere", t("ui.next.review.ofWork", { work: target.title || target.id }));
      ofWork.type = "button"; ofWork.dataset.reviewWork = target.id;
      ofWork.addEventListener("click", function () { openPanel(target.id); });
      head.appendChild(ofWork);
    }
    box.appendChild(head);
  }
  var hasReport = !!(target && target.report && ((target.report.parts && target.report.parts.length) || target.report.note));
  if (hasReport) {
    var sec = el("section", "review-section");
    sec.appendChild(el("h4", "", t("ui.next.review.analysis")));
    if (typeof reportBlock === "function") sec.appendChild(reportBlock(target.report, typeof REPORT_ORDER !== "undefined" ? REPORT_ORDER : ["result", "verification", "limits"]));
    else sec.appendChild(el("div", "review-summary", target.report.note || ""));
    box.appendChild(sec);
  }

  if (!ref && diffs.length) {
    var filesSec = el("section", "review-section");
    var openMap = (screen2 && screen2.reviewOpen) || {};
    filesSec.appendChild(el("h4", "", t("ui.next.review.changes", { n: diffs.length })));
    diffs.forEach(function (file, index) {
      var stats = countDiffStats(file.lines);
      var details = el("details", "diff-file");
      details.open = openMap[file.path] !== undefined ? !!openMap[file.path] : index === 0;
      details.addEventListener("toggle", function () { if (screen2 && screen2.reviewOpen) screen2.reviewOpen[file.path] = details.open; });
      var sum = el("summary", "");
      sum.appendChild(el("span", "diff-path", file.path));
      if (stats.add) sum.appendChild(el("span", "diff-add-stat", "+" + stats.add));
      if (stats.del) sum.appendChild(el("span", "diff-del-stat", "-" + stats.del));
      sum.appendChild(el("span", "diff-steps", t("ui.next.review.steps", { n: file.edits }) + (file.lastAt ? " · " + agoText(file.lastAt) : "")));
      details.appendChild(sum);
      var pre = el("div", "diff-lines");
      file.lines.forEach(function (line) {
        var cls = line.op === "+" ? "diff-add" : line.op === "-" ? "diff-del" : "diff-ctx";
        var row = el("span", "diff-line", (line.op || " ") + " " + line.text);
        if (row.classList && row.classList.add) row.classList.add(cls);
        pre.appendChild(row);
      });
      details.appendChild(pre);
      filesSec.appendChild(details);
    });
    // Where these changes were made: every edit in the open conversation, whatever work each was for.
    filesSec.appendChild(el("p", "why", t("ui.next.review.ofTalk", { talk: typeof conversationLabel === "function" ? conversationLabel(chat.conversation) : "" })));
    box.appendChild(filesSec);
  } else if (ref && diffs.length) {
    var viewChanges = el("button", "act", t("ui.next.review.showAll"));
    viewChanges.type = "button";
    viewChanges.addEventListener("click", function () { openReviewPane(""); });
    box.appendChild(viewChanges);
  }

  var hasDeliverables = !!(target && target.deliverables && target.deliverables.length);
  if (hasDeliverables) {
    // The same entries as the work's panel: one per file, opened in place, download beside it (INV-2740).
    var delSec = el("section", "review-section"), heading = el("h4", "");
    delSec.appendChild(heading);
    heading.textContent = t("ui.next.review.deliverables", { n: deliveredInto(delSec, target, [], "review").files.length });
    box.appendChild(delSec);
  }

  if (!diffs.length && !hasReport && !hasDeliverables) {
    box.appendChild(el("p", "empty", t("ui.next.review.empty")));
  }
  return box;
}
`;
