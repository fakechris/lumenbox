/**
 * A routine's detail on the rebuilt page's Automation tab (INV-2352): the two things only the classic page had.
 *
 * - A webhook routine's address and secret, from `GET /api/hooks`, which answers an Admin only (a viewer who can see
 *   a hook secret can drive the box through it). The secret is dots until a deliberate Show, lives in this tab's memory
 *   only, and is never in a list line, a toast or the page's address. Copy puts the whole call on the clipboard.
 *   New secret (`POST /api/hooks/rotate`) asks first; the old secret keeps working for a day, and Stop it now
 *   (`POST /api/hooks/revoke-previous`) ends that, also after asking.
 * - How far the routine is trusted to act (docs/93): Observe records what it would run and runs nothing; Let it run
 *   (`POST /api/schedules/mode`). Anyone who may drive agents may switch it; a viewer is refused by the server.
 *
 * The routes decide who may; the page only offers what they would allow.
 */
import { NEXT_AUTO_CHECK_JS } from "./next-auto-check-ui.ts";

export const NEXT_AUTO_HOOKS_CSS = `
.hook { margin: 4px 0 10px; padding: 8px 10px; border: 1px solid var(--border); border-radius: 8px; }
.hook .why { white-space: normal; } .hook .acts { flex-wrap: wrap; margin-top: 6px; align-items: center; }
.hook .card-code { margin-top: 4px; }
.auto-mode { align-items: center; } .auto-mode .body { flex: 1; min-width: 0; } .auto-mode .body .why { display: block; white-space: normal; text-align: left; }
`;

export const NEXT_AUTO_HOOKS_JS = `
// rows: routine key → { url, secret, previousUntil, fired, lastFiredAt, lastResult }, or null until read.
var autoHooks = { rows: null, reachable: true, failed: "", read: 0, shown: "", asking: null };
var AUTO_HOOK_DOTS = "\\u2022".repeat(24);

/** Forget what was read, and hide a secret that was shown: the next render reads afresh. */
function autoHooksForget() { autoHooks.rows = null; autoHooksHide(); }
function autoHooksHide() { autoHooks.shown = ""; autoHooks.asking = null; }

function loadAutoHooks() {
  var read = ++autoHooks.read;
  autoHooks.rows = {}; autoHooks.failed = "";
  getJson("/api/hooks").then(function (got) {
    if (read !== autoHooks.read) return;
    var rows = {};
    (got.hooks || []).forEach(function (row) { rows[autoKey(row)] = row; });
    autoHooks.rows = rows; autoHooks.reachable = got.reachable !== false;
    if (next.view === "auto") render();
  }, function (error) {
    if (read !== autoHooks.read) return;
    autoHooks.failed = error.message || String(error);
    if (next.view === "auto") render();
  });
}

/** The whole call, ready to paste into a terminal or a shortcut. */
function autoHookCall(row) {
  return "curl -X POST " + row.url + " \\\\\\n  -H 'Authorization: Bearer " + row.secret + "' \\\\\\n  -H 'Content-Type: text/plain' \\\\\\n  --data 'https://example.com/the-thing'";
}

/** Asked before it is done: a new secret, or ending the old one's day of grace now. */
function autoHookConfirm(routine, asking) {
  var box = el("div", "needbox"), acts = el("div", "acts"), rotate = asking === "rotate";
  var sure = el("button", "act-primary", t(rotate ? "ui.next.auto.hook.rotate" : "ui.next.auto.hook.revoke")), cancel = el("button", "act", t("ui.next.auto.cancel"));
  box.setAttribute("role", "alert");
  box.appendChild(el("div", "", t(rotate ? "ui.next.auto.hook.rotateAsk" : "ui.next.auto.hook.revokeAsk")));
  cancel.addEventListener("click", function () { autoHooks.asking = null; render(); });
  sure.addEventListener("click", function () {
    sure.disabled = cancel.disabled = true;
    postJson(rotate ? "/api/hooks/rotate" : "/api/hooks/revoke-previous", { slug: routine.slug, ...(routine.boxId ? { boxId: routine.boxId } : {}) }).then(function () {
      toast(t(rotate ? "ui.next.auto.hook.rotated" : "ui.next.auto.hook.revoked"));
      autoHooksForget(); render();
    }, function (error) { autoHooks.asking = null; render(); failed(error); });
  });
  acts.appendChild(cancel); acts.appendChild(sure); box.appendChild(acts);
  return box;
}

/** A webhook routine's address and secret, for an Admin; anyone else is told who sees it. */
function autoHookBlock(routine) {
  if (routine.kind !== "webhook") return null;
  if (!canOperateInstallation()) return el("p", "why", t("ui.next.auto.hook.adminOnly"));
  if (autoHooks.rows === null) loadAutoHooks();
  if (autoHooks.failed) return el("p", "why", t("ui.next.auto.hook.failed", { error: autoHooks.failed }));
  var row = autoHooks.rows[autoKey(routine)];
  if (!row) return el("p", "why", t("ui.next.auto.reading"));
  var box = el("div", "hook"), keys = el("div", "acts"), shown = autoHooks.shown === autoKey(routine);
  box.setAttribute("data-hook", routine.slug);
  box.appendChild(el("div", "why", t("ui.next.auto.hook.postHere")));
  box.appendChild(el("code", "card-code", row.url));
  if (!autoHooks.reachable) box.appendChild(el("p", "why", t("ui.next.auto.hook.unreachable")));
  box.appendChild(el("code", "card-code", shown ? row.secret : AUTO_HOOK_DOTS));
  var show = el("button", "act", t(shown ? "ui.next.auto.hook.hide" : "ui.next.auto.hook.show"));
  var copy = el("button", "act", t("ui.next.auto.hook.copy")), rotate = el("button", "act", t("ui.next.auto.hook.rotate"));
  show.addEventListener("click", function () { autoHooks.shown = shown ? "" : autoKey(routine); render(); });
  copy.addEventListener("click", function () {
    navigator.clipboard.writeText(autoHookCall(row)).then(function () { toast(t("ui.next.auto.hook.copied")); }, failed);
  });
  rotate.addEventListener("click", function () { autoHooks.asking = { slug: autoKey(routine), what: "rotate" }; render(); });
  [show, copy, rotate].forEach(function (button) { keys.appendChild(button); });
  if (row.previousUntil) {
    var revoke = el("button", "act", t("ui.next.auto.hook.revoke"));
    keys.appendChild(el("span", "why", t("ui.next.auto.hook.oldUntil", { when: new Date(row.previousUntil).toLocaleString() })));
    revoke.addEventListener("click", function () { autoHooks.asking = { slug: autoKey(routine), what: "revoke" }; render(); });
    keys.appendChild(revoke);
  }
  box.appendChild(keys);
  var called = row.fired ? t("ui.next.auto.hook.called", { n: row.fired }) : t("ui.next.auto.hook.neverCalled");
  if (row.lastFiredAt) called += " · " + t("ui.next.auto.hook.last", { when: new Date(row.lastFiredAt).toLocaleString() });
  if (row.lastFiredAt && row.lastResult && row.lastResult !== "ran") called += " (" + row.lastResult + ")";
  box.appendChild(el("div", "why", called));
  var asking = autoHooks.asking;
  if (asking && asking.slug === autoKey(routine)) box.appendChild(autoHookConfirm(routine, asking.what));
  return box;
}

/** The mode as a chip on the row, when it is not the plain "runs". */
function autoModeChip(routine) {
  if (routine.ended) return el("span", "chip", t(routine.ended.code === "missed" ? "ui.next.auto.missed.chip" : "ui.next.auto.end.chip"));
  if (routine.mode !== "observe" && routine.mode !== "off") return null;
  return el("span", "chip", t("ui.next.auto.mode.chip." + routine.mode));
}

/** How far it is trusted to act, what it would have done meanwhile, and the one switch: Observe, or Let it run. */
function autoModeBlock(routine) {
  var mode = routine.mode || "auto", line = el("div"), body = el("div", "body"), observed = routine.observed || [];
  line.className = "fact auto-mode";
  var words = mode === "auto" ? t(routine.modeDefaulted ? "ui.next.auto.mode.defaulted" : "ui.next.auto.mode.auto") : t("ui.next.auto.mode." + mode + ".note");
  body.appendChild(el("span", "why", words));
  if (observed.length) {
    var last = new Date(observed[0].at).toLocaleString();
    // Said in the reader's words, naming the agent as people know it (INV-2398): the host's English line and the agent's id are the log's.
    var who = next.agents && next.agents[observed[0].agent] ? next.agents[observed[0].agent].name : "";
    body.appendChild(el("span", "why", t("ui.next.auto.mode.wouldHave" + (who ? "" : "Someone") + (observed.length === 1 ? "One" : ""), { n: observed.length, when: last, name: who })));
  }
  line.appendChild(body);
  if (canDriveAgents()) {
    var to = mode === "auto" ? "observe" : "auto", go = el("button", "act", t(to === "observe" ? "ui.next.auto.mode.observe" : "ui.next.auto.mode.letRun"));
    go.title = t(to === "observe" ? "ui.next.auto.mode.observeHint" : "ui.next.auto.mode.letRunHint");
    go.addEventListener("click", function () {
      go.disabled = true;
      postJson("/api/schedules/mode", { slug: routine.slug, boxId: routine.boxId, mode: to }).then(function () {
        toast(t(to === "observe" ? "ui.next.auto.mode.nowObserving" : "ui.next.auto.mode.nowRunning")); reloadAuto();
      }, function (error) { go.disabled = false; failed(error); });
    });
    line.appendChild(go);
  }
  return line;
}

/** The end its file declares (until a day, for so many runs, while a task is open), or the one it has reached and that it runs no more (INV-2654); for a one-time routine, that it was missed. */
function autoEndBlock(routine) {
  var end = routine.end, ended = routine.ended, missed = ended && ended.code === "missed";
  if (!end && !missed) return null;
  var line = el("div"), parts = [];
  line.className = "fact auto-end";
  // A one-time routine whose time passed without a run (INV-2854): why nothing is to come, and what a person can still do.
  if (missed) { line.appendChild(el("span", "why", t("ui.next.auto.missed", { when: new Date(ended.value).toLocaleString() }))); return line; }
  if (end.until) parts.push(t("ui.next.auto.end.until", { value: end.until }));
  if (end.maxRuns) parts.push(t("ui.next.auto.end.max_runs", { value: end.maxRuns, n: routine.runsCounted || 0 }));
  if (end.for) parts.push(t("ui.next.auto.end.for", { value: end.for }));
  line.appendChild(el("span", "why", ended ? t("ui.next.auto.end.ended", { why: t("ui.next.auto.end.why." + ended.code, { value: ended.value }) }) : t("ui.next.auto.end.declared", { ends: parts.join(" · ") })));
  return line;
}

/** What an open routine shows above its runs. */
function autoDetailHead(box, routine) {
  box.appendChild(autoModeBlock(routine));
  var ending = autoEndBlock(routine);
  if (ending) box.appendChild(ending);
  var checking = autoCheckBlock(routine);
  if (checking) box.appendChild(checking);
  var hook = autoHookBlock(routine);
  if (hook) box.appendChild(hook);
}
${NEXT_AUTO_CHECK_JS}`;
