/**
 * Reviewing what an agent learned from being shown (INV-1825, docs/138).
 *
 * Lives under Settings → Skills so drafted skills are reviewed, tried and published where all skills
 * are managed. Publishing or rolling back refreshes the Skills health grid in place.
 */
export const NEXT_TEACH_JS = `
var teach = { drafts: null, loading: false, error: "", open: "", versions: null, busy: false };

/** Reads the drafts. A draw asks once; after a decision ("afterWrite") it is asked anew, and the read from before it is dropped (page-read.ts). */
function loadTeach(afterWrite) {
  if (teach.loading && afterWrite !== true) return;
  teach.loading = true;
  readLatest(slotIn(teach, "slot"), "/api/teaching-drafts", function (got) { teach.drafts = got.drafts || []; teach.error = ""; }, function (error) { teach.drafts = []; teach.error = error.message; })
    .then(function (outcome) {
      if (outcome === "old") return;
      teach.loading = false;
      if (next.view === "system" || (next.view === "settings" && settings.pane === "skills")) render();
    });
}

/** Whether a draft carries an operation, which can be run on its cases before it is published. */
function teachHasOperation(draft) { return !!(draft.files && draft.files["operation.json"]); }

/** One decision on a draft: said to the server with the digest that was read, so a draft changed meanwhile is not decided blind. */
function teachDecide(draft, action, extra, done) {
  teach.busy = true; render();
  postJson("/api/teaching-drafts/" + action, Object.assign({ id: draft.id, digest: draft.digest }, extra || {})).then(function () {
    toast(done);
    if (action === "approve" && typeof skillsUi !== "undefined") { skillsUi.data = null; if (typeof loadSkillsUi === "function") loadSkillsUi(); }
  }, failed).then(function () { teach.busy = false; teach.versions = null; loadTeach(true); });
}

function teachDetail(draft) {
  var box = el("div", "fold-body"), acts = el("div", "acts");
  if (draft.question) {
    var answer = el("textarea"), send = el("button", "act-primary", t("ui.next.teach.answer"));
    answer.rows = 3; answer.placeholder = t("ui.next.teach.answerPlaceholder"); answer.dataset.editKey = "teach:" + draft.id + ":answer";
    send.disabled = teach.busy;
    send.addEventListener("click", function () { if (answer.value.trim()) teachDecide(draft, "clarify", { answer: answer.value.trim() }, t("ui.next.teach.redrafted")); });
    box.appendChild(el("div", "needbox", draft.question)); box.appendChild(answer); box.appendChild(send);
  }
  if (draft.source && draft.source.kind === "import") {
    box.appendChild(el("p", "why", draft.source.from));
    if (draft.unknownTools && draft.unknownTools.length) box.appendChild(el("p", "warn", draft.unknownTools.join(", ")));
  }
  if (draft.skill) { var text = el("pre", "raw"); text.textContent = draft.skill; box.appendChild(text); }
  (draft.hints || []).forEach(function (hint) { box.appendChild(el("p", "why", typeof hint === "string" ? hint : hint.message || hint.text || "")); });
  Object.keys(draft.files || {}).forEach(function (name) {
    var file = el("details", "fold"), body = el("pre", "raw");
    body.textContent = draft.files[name];
    file.appendChild(el("summary", "", name)); file.appendChild(body); box.appendChild(file);
  });
  if (draft.dryRun) {
    box.appendChild(fact(t("ui.next.teach.tried"), draft.dryRun.passed + " / " + draft.dryRun.total));
    (draft.dryRun.failures || []).slice(0, 10).forEach(function (line) { box.appendChild(el("p", "why", line)); });
  }
  if (draft.status === "draft") {
    var publish = el("button", "act-primary", t("ui.next.teach.publish")), reject = el("button", "act", t("ui.next.act.deny"));
    publish.disabled = reject.disabled = teach.busy || !draft.skill;
    publish.addEventListener("click", function () { teachDecide(draft, "approve", null, t("ui.next.teach.published")); });
    reject.addEventListener("click", function () { teachDecide(draft, "reject", null, t("ui.next.done.denied")); });
    acts.appendChild(publish); acts.appendChild(reject);
    if (teachHasOperation(draft)) {
      var tryIt = el("button", "act", t("ui.next.teach.try"));
      tryIt.disabled = teach.busy;
      tryIt.addEventListener("click", function () { teachDecide(draft, "dryrun", null, t("ui.next.teach.triedDone")); });
      acts.appendChild(tryIt);
    }
  }
  if (acts.childNodes.length) box.appendChild(acts);
  if (draft.status === "published") {
    if (teach.versions === null) {
      teach.versions = [];
      readLatest(slotIn(teach, "versionsSlot"), "/api/teaching-drafts/versions?id=" + encodeURIComponent(draft.id), function (got) { if (teach.open !== draft.id) return; teach.versions = got.versions || []; render(); }, function () {});
    }
    var newest = Math.max.apply(null, teach.versions.map(function (version) { return version.version; }));
    teach.versions.forEach(function (version) {
      var line = el("div", "fact");
      line.appendChild(el("span", "why", "v" + version.version + " · " + new Date(version.at).toLocaleString() + " · " + (version.author || "") + " · " + (version.message || "")));
      if (version.version !== newest) {
        var back = el("button", "act", t("ui.next.config.restore"));
        back.addEventListener("click", function () {
          postJson("/api/teaching-drafts/rollback", { id: draft.id, version: version.version }).then(function () {
            toast(t("ui.next.config.restored", { n: version.version })); teach.versions = null;
            if (typeof skillsUi !== "undefined") { skillsUi.data = null; if (typeof loadSkillsUi === "function") loadSkillsUi(); }
            render();
          }, failed);
        });
        line.appendChild(back);
      }
      box.appendChild(line);
    });
  }
  return box;
}

function drawTeachRows(body) {
  if (teach.error) { body.appendChild(el("p", "why", teach.error)); return; }
  if (!teach.drafts || !teach.drafts.length) { body.appendChild(el("p", "why", t("ui.next.teach.none"))); return; }
  teach.drafts.slice().sort(function (a, b) { return String(b.createdAt).localeCompare(String(a.createdAt)); }).forEach(function (draft) {
    var line = el("button", "fact"), state = MSG["ui.next.teach.status." + draft.status] ? t("ui.next.teach.status." + draft.status) : draft.status;
    line.appendChild(el("span", "", agentName(draft.agentId) + " · " + new Date(draft.createdAt).toLocaleString()));
    line.appendChild(el("span", draft.status === "draft" ? "warn" : "why", draft.question ? t("ui.next.teach.asks") : state));
    line.addEventListener("click", function () { teach.open = teach.open === draft.id ? "" : draft.id; teach.versions = null; render(); });
    body.appendChild(line);
    if (teach.open === draft.id) body.appendChild(teachDetail(draft));
  });
}

function teachPendingCount() {
  return (teach.drafts || []).filter(function (draft) { return draft.status === "draft"; }).length;
}

function renderSkillsTeachingSection(view) {
  if (!canOperateInstallation()) return;
  if (teach.drafts === null && !teach.loading) loadTeach();
  var box = el("section", "setting"), head = el("div", "setting-head"), left = el("div", "setting-head-left"), pending = teachPendingCount();
  left.appendChild(el("h2", "group", t("ui.next.teach.skillsTitle")));
  if (pending > 0) {
    var pendingChip = el("span", "chip", t("ui.next.teach.pendingBadge", { n: pending }));
    pendingChip.classList.add("need");
    left.appendChild(pendingChip);
  }
  head.appendChild(left);
  box.appendChild(head);
  box.appendChild(el("p", "guidance", t("ui.next.teach.skillsAbout")));
  if (teach.drafts === null) box.appendChild(el("p", "why", t("ui.next.auto.reading")));
  else drawTeachRows(box);
  view.appendChild(box);
}

function teachBlock() {
  var box = el("section", "setting");
  drawTeachRows(box);
  return box;
}
`;
