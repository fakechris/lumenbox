/**
 * Settings → Team → Organisation skills (INV-2222, docs/109 §6): what the organisation has
 * published, each with its version, who published it and when, and whether it is required; how many
 * boxes hold what the library says and which are behind, offline, or were changed from inside;
 * and publishing, updating, withdrawing and marking required. An Admin's block, on an organisation only.
 *
 * A skill is published from a folder on the Admin's computer, from a template file, or from a box
 * the Admin may enter. Publishing a name already there is an update. Nothing here is typed as
 * text: a skill is its files.
 *
 * What members offered waits here too, each with its files as they would be published, what the
 * checks say of them, what its set-up does (`orgSkillSetupBlock`) and the warnings about where its install goes; Approve publishes it as the
 * Admin's act, Decline asks for the reason the member reads. A member offers from Settings → Mine
 * (`offerSkillBlock`), and reads there what became of each offer.
 */
export const NEXT_SET_ORG_SKILLS_CSS = `
[data-org-skills=offer] .offer-note:not([hidden]),[data-org-skills=offer] .offer-finder input{display:block;width:100%;max-width:none;box-sizing:border-box}
[data-org-skills=offer] .offer-note{margin:12px 0;min-height:72px;resize:vertical}
[data-org-skills=offer] details{border-top:var(--set-border-card);padding:10px 0}
[data-org-skills=offer] h3{margin-top:18px}
[data-org-skills=offer] .offer-results{max-height:15rem}
.offer-finder:not([hidden]){display:grid;gap:8px;flex:1 0 100%;min-width:0}
.offer-results{display:grid;gap:4px;max-height:18rem;overflow:auto;align-content:start}
.offer-option:not([hidden]){display:grid;text-align:left;gap:3px;padding:12px;border:1px solid transparent;border-radius:9px;background:transparent;color:inherit;overflow-wrap:anywhere}
.offer-option:hover,.offer-option[aria-pressed=true]{background:var(--set-surface-inset);border-color:var(--blue)}
[data-org-skills=offer]>.dept-row{flex-wrap:wrap}
[data-org-skills] p.why { white-space: normal; } [data-org-skills] .dept-row > label { flex: 1; min-width: 200px; }
[data-shared-skill] p.why { white-space: normal; overflow-wrap: anywhere; }
`;

export const NEXT_SET_ORG_SKILLS_JS = `
var orgSkills = { read: readSlot(), offersRead: readSlot(), data: null,
  loading: false, from: "folder", box: "", boxSkills: null, template: null, note: "", changeNote: "", offers: null, declining: "", reviews: new Map(), histories: new Map(), rollingBack: "" };

/**
 * The library is read whole through its slot, the offers through theirs (page-read.ts), both asked at once: a later
 * load is then the question in both places from its start, and what a write answered is never replaced by a read
 * asked before it. The reading ends when neither answer was overtaken by a later load.
 */
function loadOrgSkills() {
  orgSkills.loading = true;
  Promise.all([
    readLatest(orgSkills.read, "/api/org-skills", function (got) { orgSkills.data = got; }, function () { orgSkills.data = false; }),
    readLatest(orgSkills.offersRead, "/api/org-skills/offers", function (got) { orgSkills.offers = got.offers || []; }, function () { orgSkills.offers = false; }),
  ]).then(function (outcomes) {
    if (outcomes.indexOf("old") >= 0) return;
    orgSkills.loading = false; if (next.view === "settings") render();
  });
}
/** What the Admin is told with a publish: where an install looks to land outside what a box keeps. */
function warnOf(got) { if (got && got.warnings && got.warnings.length) orgSkills.note = t("ui.next.orgSkills.warned") + " " + got.warnings.join(" "); }
/** One block of what a skill's set-up does, from its frontmatter lines: what it installs, where, where its state goes, who signs in, how each check decides. */
function orgSkillSetupBlock(setup) {
  if (!setup || (!setup.install && !setup.signIn)) return null;
  var part = el("div", ""), say = function (text) { part.appendChild(el("p", "why", text)); };
  part.setAttribute("data-org-skill-setup", "");
  part.appendChild(el("h4", "group", t("ui.next.orgSkills.setup.title")));
  if (setup.install) {
    say(t("ui.next.orgSkills.setup.install", { run: setup.install.run }));
    say(setup.programs.length ? t("ui.next.orgSkills.setup.programs", { paths: setup.programs.join(", ") }) : t("ui.next.orgSkills.setup.noPrograms"));
  }
  say(setup.state.length ? t("ui.next.orgSkills.setup.state", { paths: setup.state.join(", ") }) : t("ui.next.orgSkills.setup.stateDefault", { path: setup.stateDir }));
  if (setup.signIn) say(t("ui.next.orgSkills.setup.signIn", { name: setup.signIn.name, start: setup.signIn.start }));
  if (setup.install) say(t("ui.next.orgSkills.setup.installed", { check: setup.install.check }));
  if (setup.signIn) say(t("ui.next.orgSkills.setup.signedIn", { check: setup.signIn.check }));
  return part;
}
/** A write to the library, which answers with the whole of it: taken in, or read again if another write was on its way; then what this success does besides. */
function orgSkillsWrite(request, done, refused) {
  return writeLatest(orgSkills.read, request, { whole: function (got) { orgSkills.data = got; }, again: loadOrgSkills, failed: refused || orgSkillsRefused, done: function (got) {
    orgSkills.note = ""; orgSkills.histories.clear(); orgSkills.rollingBack = "";
    if (typeof invalidateSkillsUi === "function") invalidateSkillsUi();
    if (done) done(got);
    render();
  } });
}
function orgSkillsRefused(error) { orgSkills.note = error && error.message ? error.message : String(error); render(); }

/** A folder picked on this computer, as a skill's files: the folder's own name dropped, hidden files and anything that is not text left out. */
function readSkillFolder(list) {
  var picked = Array.prototype.filter.call(list, function (file) { return !/(^|\\/)\\./.test(file.webkitRelativePath || file.name); });
  return Promise.all(picked.map(function (file) {
    return file.text().then(function (text) { return [(file.webkitRelativePath || file.name).split("/").slice(1).join("/") || file.name, text]; });
  })).then(function (pairs) {
    var files = {};
    pairs.forEach(function (pair) { if (pair[1].indexOf("\\u0000") < 0) files[pair[0]] = pair[1]; });
    return files;
  });
}

function publishOrgSkill(body, button, picker) {
  if (orgSkills.publishing) return;
  orgSkills.publishing = true;
  button.disabled = true;
  if (picker) picker.disabled = true;
  function release() {
    orgSkills.publishing = false;
    if (picker) picker.disabled = false;
  }
  var payload = Object.assign({}, body);
  if (orgSkills.changeNote && orgSkills.changeNote.trim()) payload.note = orgSkills.changeNote.trim();
  var prepared = body === null ? readSkillFolder(picker.files).then(function (files) { payload.files = files; },
    function () { throw new Error(t("ui.next.orgSkills.unreadable")); }) : Promise.resolve();
  orgSkillsWrite(prepared.then(function () { return postJson("/api/org-skills/publish", payload); }), function (got) {
    release();
    toast(t("ui.next.orgSkills.published", { name: got.published }));
    if (picker) picker.value = "";
    orgSkills.template = null; orgSkills.changeNote = ""; warnOf(got); setTimeout(loadOrgSkills, 4000);
  }, function (error) { release(); button.disabled = false; orgSkillsRefused(error); });
}

// A team refresh can arrive during a native file dialog. Reuse the input only in the same pane and source.
function orgSkillPicker(source) {
  var key = "org-skill-" + source, kept = next.keptView && next.keptView.fields["key:" + key];
  if (kept && kept.picker) return kept.picker;
  var input = el("input");
  input.type = "file"; input.dataset.editKey = key;
  return input;
}

/** Where a new skill, or a new version of one, comes from. */
function orgSkillPublishForm() {
  var form = el("div", "fold-body"), from = selectOf([["folder", t("ui.next.orgSkills.fromFolder")], ["template", t("ui.next.orgSkills.fromTemplate")], ["box", t("ui.next.orgSkills.fromBox")]], orgSkills.from);
  var go = el("button", "act-primary", t("ui.next.orgSkills.publish")), line = el("div", "dept-row"), sources = (orgSkills.data || {}).sources || [];
  from.setAttribute("aria-label", t("ui.next.orgSkills.from"));
  from.addEventListener("change", function () { orgSkills.from = from.value; orgSkills.note = ""; render(); });
  line.appendChild(from);
  if (orgSkills.from === "folder") {
    var folder = orgSkillPicker("folder");
    folder.multiple = true; folder.setAttribute("webkitdirectory", ""); folder.setAttribute("aria-label", t("ui.next.orgSkills.fromFolder"));
    go.addEventListener("click", function () {
      if (!folder.files || !folder.files.length) { orgSkillsRefused(new Error(t("ui.next.orgSkills.pickFolder"))); return; }
      publishOrgSkill(null, go, folder);
    });
    line.appendChild(folder);
  } else if (orgSkills.from === "template") {
    var file = orgSkillPicker("template"); file.accept = ".json,application/json"; file.setAttribute("aria-label", t("ui.next.orgSkills.fromTemplate"));
    file.onchange = function () {
      var selected = file.files && file.files[0];
      if (!selected) return;
      orgSkills.template = null;
      selected.text().then(function (text) {
        if (file.files[0] !== selected || !file.isConnected) return;
        orgSkills.template = JSON.parse(text); orgSkills.note = "";
      }).catch(function () {
        if (file.files[0] === selected && file.isConnected) orgSkills.note = t("ui.next.orgSkills.notTemplate");
      }).then(render);
      render();
    };
    line.appendChild(file);
    if (orgSkills.template) {
      var tplSkills = orgSkills.template.skills || [];
      var which = selectOf(tplSkills.map(function (skill) { return [skill.slug, skill.name || skill.slug]; }), (tplSkills[0] && tplSkills[0].slug) || "");
      which.setAttribute("aria-label", t("ui.next.orgSkills.whichSkill"));
      go.addEventListener("click", function () { publishOrgSkill({ template: orgSkills.template, skill: which.value }, go, file); });
      line.appendChild(which);
    } else go.disabled = true;
  } else {
    if (typeof boxById === "function") sources=sources.filter(function(b){return boxById(b.id)?.connected;});
    var boxPick = selectOf([["", t("ui.next.orgSkills.pickBox")]].concat(sources.map(function (box,i) { return [box.id, offerBoxName(box,i)]; })), orgSkills.box);
    boxPick.dataset.focusOnly = "1";
    boxPick.setAttribute("aria-label", t("ui.next.orgSkills.fromBox"));
    boxPick.addEventListener("change", function () {
      orgSkills.boxSkills = null;
      readBoxSkills(orgSkills, boxPick.value, function (skills) { orgSkills.boxSkills = skills; render(); }, orgSkillsRefused);
    });
    line.appendChild(boxPick);
    if (orgSkills.box && orgSkills.boxSkills) {
      var skillPick = selectOf([["",t("ui.next.orgSkills.pickSkill")]].concat(orgSkills.boxSkills.map(function (slug) { return [slug, slug]; })), "");
      go.disabled=true;
      skillPick.addEventListener("change",function(){go.disabled=!skillPick.value || !!orgSkills.publishing;});
      skillPick.dataset.editKey = "publish-skill:" + orgSkills.box;
      skillPick.setAttribute("aria-label", t("ui.next.orgSkills.whichSkill"));
      go.addEventListener("click", function () { publishOrgSkill({ box: orgSkills.box, skill: skillPick.value }, go); });
      line.appendChild(skillPick);
      if (!orgSkills.boxSkills.length) go.disabled = true;
    } else go.disabled = true;
  }
  if (orgSkills.publishing) {
    go.disabled = true; from.disabled = true;
    if (folder || file) (folder || file).disabled = true;
  } else if (folder || file) (folder || file).disabled = false;
  line.appendChild(go);
  form.appendChild(line);
  var noteInput = el("input");
  noteInput.value = orgSkills.changeNote || "";
  noteInput.placeholder = t("ui.next.orgSkills.changeNotePlaceholder");
  noteInput.setAttribute("aria-label", t("ui.next.orgSkills.changeNotePlaceholder"));
  noteInput.addEventListener("input", function () { orgSkills.changeNote = noteInput.value; });
  form.appendChild(noteInput);
  form.appendChild(el("p", "why", t("ui.next.orgSkills.publishNote")));
  return form;
}

function organisationSkillLink(item, review) {
  var line = el("div", "dept-row"), link = el("a", "", t(review ? "ui.next.orgSkills.reviewLink" : "ui.next.orgSkills.shared"));
  var params = new URLSearchParams(review ? { orgOffer: item.id } : { view: "settings", pane: "mine", orgSkill: item.slug });
  params.set("digest", item.digest);
  params.set("lang", "{{@locale}}");
  link.href = review ? "/admin?" + params.toString() + "#skills" : "/?" + params.toString();
  if (review || (typeof orgEditor !== "undefined" && orgEditor)) { link.target="_blank"; link.rel="noopener"; }
  line.appendChild(link);
  if (navigator.clipboard && navigator.clipboard.writeText) {
    var copy = el("button", "act", t("ui.next.orgSkills.copyLink"));
    copy.addEventListener("click", function () {
      navigator.clipboard.writeText(link.href).then(function () { toast(t("ui.next.msg.copied")); }, failed);
    });
    line.appendChild(copy);
  }
  return line;
}

function linkedSkillOffer(waiting, params) {
  return waiting.find(function (offer) { return offer.id === params.get("orgOffer") && offer.digest === params.get("digest"); });
}

function orgSkillHistoryBlock(skill) {
  var hist = el("details", "fold"), body = el("div", "fold-body");
  var cacheKey = skill.slug + "@" + skill.version;
  hist.setAttribute("data-org-skill-history", skill.slug);
  hist.appendChild(el("summary", "", t("ui.next.orgSkills.historyTitle")));
  var cached = orgSkills.histories.get(cacheKey);
  var load = function () {
    if (orgSkills.histories.get(cacheKey) === "loading") return;
    orgSkills.histories.set(cacheKey, "loading");
    getJson("/api/org-skills/history?slug=" + encodeURIComponent(skill.slug)).then(function (got) {
      orgSkills.histories.set(cacheKey, got.versions || []);
      render();
    }, function () { orgSkills.histories.delete(cacheKey); render(); });
  };
  hist.addEventListener("toggle", function () { if (hist.open && !orgSkills.histories.has(cacheKey)) load(); });
  if (cached && cached !== "loading") {
    hist.open = true;
    if (!cached.length) body.appendChild(el("p", "why", t("ui.next.orgSkills.historyEmpty")));
    cached.slice().reverse().forEach(function (v) {
      var row = el("div", "dept-row");
      var label = "v" + v.version + " · " + (v.byName || v.by) + " · " + agoText(v.at)
        + (v.fromVersion ? " · " + t("ui.next.orgSkills.historyFrom", { version: v.fromVersion }) : "")
        + (v.note ? " — " + v.note : "");
      row.appendChild(el("span", "grow", label));
      if (v.version === skill.version) {
        row.appendChild(el("span", "chip", t("ui.next.orgSkills.historyCurrent")));
      } else if (v.digest !== skill.digest) {
        var key = cacheKey + ":" + v.version;
        var confirming = orgSkills.rollingBack === key;
        var btn = el("button", "act", confirming ? t("ui.next.orgSkills.rollbackSure", { name: skill.name, version: v.version }) : t("ui.next.orgSkills.rollback"));
        btn.addEventListener("click", function () {
          if (orgSkills.rollingBack !== key) { orgSkills.rollingBack = key; render(); return; }
          btn.disabled = true;
          orgSkillsWrite(postJson("/api/org-skills/rollback", { slug: skill.slug, version: v.version }), function (got) {
            toast(t("ui.next.orgSkills.rolledBack", { name: skill.name, from: v.version, version: got.version }));
            setTimeout(loadOrgSkills, 4000);
          }, function (err) { btn.disabled = false; orgSkills.rollingBack = ""; orgSkillsRefused(err); });
        });
        row.appendChild(btn);
      }
      body.appendChild(row);
    });
  } else {
    body.appendChild(el("p", "why", t("ui.next.auto.reading")));
  }
  hist.appendChild(body);
  return hist;
}

function orgSkillRow(skill) {
  var fold = el("details", "fold"), head = el("summary", ""), body = el("div", "fold-body"), acts = el("div", "dept-row");
  var need = el("label", ""), box = el("input"), gone = el("button", "act", t("ui.next.orgSkills.withdraw"));
  head.appendChild(el("span", "", skill.name + " · v" + skill.version + " · " + skill.byName + " · " + agoText(skill.at)));
  if (skill.required) { var chip = el("span", "chip", t("ui.next.orgSkills.required")); chip.classList.add("need"); head.appendChild(document.createTextNode(" ")); head.appendChild(chip); }
  fold.setAttribute("data-org-skill", skill.slug);
  fold.appendChild(head);
  body.appendChild(el("p", "why", skill.description));
  if (skill.note) {
    var noteLine = el("p", "why", t("ui.next.orgSkills.changeNote", { note: skill.note }));
    noteLine.setAttribute("data-org-skill-note", "");
    body.appendChild(noteLine);
  }
  body.appendChild(organisationSkillLink(skill, false));
  var setupBlock = orgSkillSetupBlock(skill.setup); if (setupBlock) body.appendChild(setupBlock);
  (skill.warnings || []).forEach(function (line) { var w = el("p", "why", line); w.setAttribute("data-org-skill-warning", ""); body.appendChild(w); });
  if (skill.consent) {
    // Where each box's person stands on what it runs: counts, and who declined by name. Nothing here asks them again.
    var c = el("p", "why", t("ui.next.orgSkills.consent", { agreed: skill.consent.agreed, waiting: skill.consent.waiting })
      + (skill.consent.declined.length ? " · " + t("ui.next.orgSkills.consentDeclined", { n: skill.consent.declined.length, names: skill.consent.declined.join(", ") }) : ""));
    c.setAttribute("data-org-skill-consent", ""); body.appendChild(c);
  }
  body.appendChild(el("p", "why", t("ui.next.orgSkills.files", { slug: skill.slug, files: (skill.files || []).join(", "), source: skill.source })));
  box.type = "checkbox"; box.checked = !!skill.required;
  box.addEventListener("change", function () { orgSkillsWrite(postJson("/api/org-skills/require", { slug: skill.slug, required: box.checked })); });
  need.appendChild(box); need.appendChild(document.createTextNode(" " + t("ui.next.orgSkills.requireLabel")));
  var sure = false;
  gone.addEventListener("click", function () {
    if (!sure) { sure = true; gone.textContent = t("ui.next.orgSkills.withdrawSure", { name: skill.name }); return; }
    gone.disabled = true;
    orgSkillsWrite(postJson("/api/org-skills/withdraw", { slug: skill.slug }), function () { toast(t("ui.next.orgSkills.withdrawn", { name: skill.name })); setTimeout(loadOrgSkills, 4000); });
  });
  acts.appendChild(need); acts.appendChild(gone);
  body.appendChild(acts);
  body.appendChild(orgSkillHistoryBlock(skill));
  fold.appendChild(body);
  return fold;
}

/** Which boxes hold what the library says: the count, and by name every box that does not, with why. */
function orgSkillBoxes(boxes) {
  var part = el("div", ""), again = el("button", "act", t("ui.next.orgSkills.lookAgain")), line = el("div", "dept-row");
  line.appendChild(el("span", "grow", t("ui.next.orgSkills.boxes", { current: boxes.current, behind: boxes.behind, offline: boxes.offline })));
  again.addEventListener("click", function () { again.disabled = true; orgSkillsWrite(postJson("/api/org-skills/sync", {})); });
  line.appendChild(again);
  part.setAttribute("data-org-skills", "boxes");
  part.appendChild(line);
  (boxes.each || []).forEach(function (box) {
    if (box.state === "current" && !(box.drift || []).length) return;
    var text = box.name + " — " + t("ui.next.orgSkills.state." + box.state) + (box.error ? ": " + box.error : "");
    if ((box.drift || []).length) text += (box.state === "current" ? " — " : "; ") + t("ui.next.orgSkills.drift", { paths: box.drift.join(", ") });
    part.appendChild(el("p", "why", text));
  });
  return part;
}

function orgSkillAssistantChoice(agent, box) {
  var name = box.name;
  return [agent.id, agent.name + " · " + (name && !/^personal-[0-9a-f-]{36}$/i.test(name) ? name : sandboxTitle(box))];
}

/** Offer files stay in an attachment. Only the review request goes into the person's draft. */
function offerReviewBlock(offer) {
  var pane = el("div", "fold-body");
  var mine = function (a) {
    var box = a && boxById(a.boxId);
    return box && box.yours && box.personal && box.connected;
  };
  var agents = Object.values(next.agents).filter(mine).map(function (a) { return orgSkillAssistantChoice(a, boxById(a.boxId)); });
  if (!agents.length) { pane.appendChild(el("p", "why", t("ui.next.orgSkills.needReviewer"))); return pane; }
  pane.appendChild(el("p", "why", t("ui.next.orgSkills.reviewNote")));
  var key = offer.id + ":" + offer.digest;
  var state = orgSkills.reviews.get(key) || { agent: "", request: false, error: "" };
  var pick = selectOf([["", t("ui.next.orgSkills.chooseAgent")]].concat(agents), state.agent);
  pick.dataset.editKey = "skill-review:" + key;
  var button = el("button", "act", t("ui.next.orgSkills.reviewDraft"));
  var status = el("p", "why");
  status.setAttribute("role", "status");
  function update() {
    pick.disabled = !!state.request;
    button.disabled = pick.disabled || !pick.value;
    button.textContent = t(state.request ? "ui.next.orgSkills.preparingReview" : "ui.next.orgSkills.reviewDraft");
    status.textContent = state.request ? button.textContent : state.error;
    status.hidden = !status.textContent;
  }
  update();
  pick.addEventListener("change", function () {
    state.agent = pick.value; state.error = "";
    orgSkills.reviews.set(key, state); update();
  });
  button.addEventListener("click", function () {
    var id = pick.value;
    if (state.request) return;
    function refuse(message) {
      state.error = message; update();
      if (!button.isConnected) render();
    }
    if (!mine(next.agents[id])) { refuse(t("ui.next.orgSkills.unavailable")); return; }
    var target = next.agents[id].boxId;
    var address = location.search;
    state.request = true; state.error = "";
    orgSkills.reviews.set(key, state); update();
    function here() {
      var library = settings.pane === "team" || (settings.pane === "skills" && new URLSearchParams(location.search).has("reviewDraft"));
      return next.view === "settings" && library && location.search === address && canOperateInstallation();
    }
    getJson("/api/org-skills/offers", AbortSignal.timeout(15000)).then(function (got) {
      state.request = false;
      if (!here()) return;
      var current = got.offers.find(function (row) { return row.id === offer.id && row.digest === offer.digest; });
      if (!current || !current.check.ok || !mine(next.agents[id]) || next.agents[id].boxId !== target) {
        refuse(t("ui.next.orgSkills.unavailable")); loadOrgSkills(); return;
      }
      var data = JSON.stringify({ offer: current.id, digest: current.digest, files: current.content }, null, 2);
      var file = new File([data], "skill-review.json", { type: "application/json" });
      openChat(id);
      var conversation = chatTarget();
      if (chat.agentId !== id || chatComposer.key !== conversation || watchOnly() || composerHolds(conversation)) {
        toast(t("ui.next.orgSkills.busyDraft")); return;
      }
      attachFiles([file]);
      setChatDraft(conversation, t("ui.next.orgSkills.reviewPrompt", { id: current.id }));
      orgSkills.reviews.delete(key);
    }).catch(function (error) {
      state.request = false;
      if (here()) refuse(t("ui.next.orgSkills.reviewPrepareFailed", { error: error.message }));
      else if (chat.agentId === id && next.view === "chat") failed(error);
    });
  });
  pane.appendChild(pick); pane.appendChild(button); pane.appendChild(status);
  return pane;
}

/** Renders per-file unified diff for an update offer when replacing a live version (INV-3393). */
function orgOfferDiffBlock(offer) {
  var diff = offer.diff;
  if (!diff || !diff.files || !diff.files.length) return null;
  var added = 0, removed = 0;
  diff.files.forEach(function (f) { added += f.addedLines || 0; removed += f.removedLines || 0; });
  var wrap = el("div", "");
  wrap.setAttribute("data-org-offer-diff", "");
  wrap.appendChild(el("h4", "group", t("ui.next.orgSkills.diffTitle", {
    version: offer.replaces || "", added: added, removed: removed, count: diff.files.length,
  })));
  diff.files.forEach(function (f) {
    var item = el("details", "fold");
    item.open = diff.files.length <= 3;
    var tag = t("ui.next.orgSkills.diff" + f.status.slice(0, 1).toUpperCase() + f.status.slice(1));
    item.appendChild(el("summary", "", f.path + " · " + tag + " (+" + (f.addedLines || 0) + " / -" + (f.removedLines || 0) + ")"));
    var pre = el("pre", "", f.patch || "");
    pre.style.whiteSpace = "pre-wrap"; pre.style.maxHeight = "240px"; pre.style.overflow = "auto";
    item.appendChild(pre);
    wrap.appendChild(item);
  });
  return wrap;
}

/** One offer a member made, as the Admin decides it: the diff, files in full, checks, and two answers. */
function orgOfferRow(offer) {
  var fold = el("details", "fold"), body = el("div", "fold-body"), acts = el("div", "dept-row");
  fold.setAttribute("data-org-offer", offer.id);
  fold.appendChild(el("summary", "", t("ui.next.orgSkills.offerHead", { name: offer.name, who: offer.byName, when: agoText(offer.at) })));
  body.appendChild(el("p", "why", offer.description));
  if (offer.note) {
    var change = el("p", "why", t("ui.next.orgSkills.changeNote", { note: offer.note }));
    change.setAttribute("data-org-offer-note", "");
    body.appendChild(change);
  }
  if (offer.replaces) body.appendChild(el("p", "why", t("ui.next.orgSkills.offerReplaces", { version: offer.replaces })));
  var refusal = offer.check || {};
  // A check line no rebuild keeps: the line, why, and how to fix it, as the publish would say it.
  body.appendChild(el("p", "why", refusal.ok ? t("ui.next.orgSkills.offerChecked") : refusal.code === "unkept" ? t("err.org-skill-unkept", { why: refusal.why || "" }) : t("ui.next.orgSkills.offerRefused", { why: refusal.why || "" })));
  var setupBlock = orgSkillSetupBlock(offer.setup); if (setupBlock) body.appendChild(setupBlock);
  (offer.warnings || []).forEach(function (line) { body.appendChild(el("p", "why", line)); });
  var diffBlock = orgOfferDiffBlock(offer); if (diffBlock) body.appendChild(diffBlock);
  Object.keys(offer.content || {}).sort().forEach(function (path) {
    var file = el("details", "fold"); file.appendChild(el("summary", "", path));
    var pre = el("pre", "", offer.content[path]); pre.style.whiteSpace = "pre-wrap"; pre.style.maxHeight = "240px"; pre.style.overflow = "auto";
    file.appendChild(pre); body.appendChild(file);
  });
  var yes = el("button", "act-primary", t("ui.next.orgSkills.approve")), no = el("button", "act", t("ui.next.orgSkills.decline"));
  yes.disabled = !(offer.check && offer.check.ok);
  if (!yes.disabled && typeof orgEditor !== "undefined" && orgEditor) {
    var draft = el("a","act",t("ui.next.orgSkills.reviewDraft"));
    draft.href="/?"+new URLSearchParams({view:"settings",pane:"skills",reviewDraft:offer.id,digest:offer.digest,lang:"{{@locale}}"}).toString();
    draft.target="_blank"; draft.rel="noopener"; body.appendChild(draft);
  } else if (!yes.disabled) body.appendChild(offerReviewBlock(offer));
  var decide = function (decision, reason) {
    orgSkillsWrite(postJson("/api/org-skills/offers/decide", { id: offer.id, decision: decision, reason: reason || "" }), function () {
      var url = new URL(location.href);
      if (linkedSkillOffer([offer], url.searchParams)) {
        url.searchParams.delete("orgOffer"); url.searchParams.delete("digest");
        history.replaceState(null, "", url);
        if (typeof orgEditor !== "undefined" && orgEditor) {
          var parentUrl = new URL(window.parent.location.href);
          parentUrl.searchParams.delete("orgOffer");parentUrl.searchParams.delete("digest");
          window.parent.history.replaceState(null,"",parentUrl);
        }
      }
      if (orgSkills.offers) orgSkills.offers = orgSkills.offers.filter(function (row) { return row.id !== offer.id; });
      toast(t(decision === "approved" ? "ui.next.orgSkills.approved" : "ui.next.orgSkills.declined", { name: offer.name }));
      orgSkills.declining = ""; loadOrgSkills();
    });
  };
  yes.addEventListener("click", function () { yes.disabled = true; decide("approved"); });
  if (orgSkills.declining === offer.id) {
    var why = el("input"), send = el("button", "act", t("ui.next.orgSkills.declineSend"));
    why.setAttribute("aria-label", t("ui.next.orgSkills.declineWhy")); why.placeholder = t("ui.next.orgSkills.declineWhy");
    send.addEventListener("click", function () { if (why.value.trim()) decide("declined", why.value.trim()); });
    acts.appendChild(why); acts.appendChild(send);
  } else {
    no.addEventListener("click", function () { orgSkills.declining = offer.id; fold.open = true; render(); });
    acts.appendChild(yes); acts.appendChild(no);
  }
  body.appendChild(acts);
  fold.appendChild(body);
  fold.open = orgSkills.declining === offer.id;
  return fold;
}

/**
 * Settings → Mine: what the organisation's required skills would run in the boxes you answer for —
 * the exact lines, who published which version — and your answer. Nothing runs until you agree,
 * and a changed version asks again. The agent asks once in a conversation; this is where you come back to it.
 */
var myConsents = { data: null };
/** What this person has agreed to, read whole through its slot (page-read.ts) and answered whole by each choice. */
function readMyConsents() {
  readLatest(slotIn(myConsents, "read"), "/api/org-skills/consents/mine", function (got) { myConsents.data = got; render(); }, function (error) {
    // Nothing held yet: the block stays away. Something held (a read again after choices): it stays, and the person is told.
    if (myConsents.data) { failed(error); render(); } else myConsents.data = false;
  });
}
function consentBlock() {
  if (myConsents.data === null) {
    myConsents.data = false;
    readMyConsents();
    return null;
  }
  var rows = ((myConsents.data || {}).boxes || []).flatMap(function (box) { return box.skills.map(function (skill) { return { box: box, skill: skill }; }); });
  if (!rows.length) return null;
  var section = el("section", "setting");
  section.setAttribute("data-org-skills", "consent");
  section.appendChild(el("h2", "group", t("ui.next.orgSkills.consentTitle")));
  section.appendChild(el("p", "why", t("ui.next.orgSkills.consentNote")));
  rows.forEach(function (row) {
    var fold = el("details", "fold"), body = el("div", "fold-body"), acts = el("div", "dept-row");
    fold.setAttribute("data-consent", row.skill.slug);
    // An answer given before the sandbox was handed to you is the previous holder's (INV-2755): it stands, and says whose it is.
    var given = row.skill.answer && row.skill.answer.beforeHandOver ? row.skill.answer : null;
    fold.open = row.skill.state === "waiting" || given !== null;
    var head = t("ui.next.orgSkills.consentHead", { name: row.skill.slug, box: row.box.name, version: row.skill.version, by: row.skill.publishedBy || "" });
    var state = given ? t("ui.next.orgSkills.consentStateBefore." + row.skill.state, { name: given.byName || given.by }) : t("ui.next.orgSkills.consentState." + row.skill.state);
    fold.appendChild(el("summary", "", head + " — " + state));
    if (given) body.appendChild(el("p", "why", t("ui.next.orgSkills.consentBefore." + row.skill.state, { name: given.byName || given.by, at: new Date(given.at).toLocaleString() })));
    var pre = el("pre", "", row.skill.lines.join("\\n")); pre.style.whiteSpace = "pre-wrap";
    body.appendChild(pre);
    [[true, "act-primary", t("ui.next.orgSkills.agree")], [false, "act", t("ui.next.orgSkills.disagree")]].forEach(function (pair) {
      var b = el("button", pair[1], pair[2]);
      b.disabled = row.skill.state === (pair[0] ? "agreed" : "declined");
      b.addEventListener("click", function () {
        b.disabled = true;
        writeLatest(slotIn(myConsents, "read"), postJson("/api/org-skills/consent", { box: row.box.boxId, slug: row.skill.slug, agree: pair[0] }), {
          whole: function (got) { myConsents.data = got; render(); }, again: readMyConsents, failed: failed });
      });
      acts.appendChild(b);
    });
    body.appendChild(acts);
    fold.appendChild(body);
    section.appendChild(fold);
  });
  return section;
}

/** Settings → Mine: offer a skill from a box you may enter, and what became of what you offered. On an organisation only. */
var mySkillOffers = { data: null, box: "", skill: "", skills: null, missingSkill: "", note: "", warned: "", boxSeq: 0, noteSeq: 0 };

function readBoxSkills(owner, boxId, accept, reject) {
  var seq = owner.boxSeq = (owner.boxSeq || 0) + 1;
  owner.box = boxId;
  render();
  if (!boxId) return;
  getJson("/api/org-skills/box?box=" + encodeURIComponent(boxId)).then(function (got) {
    if (seq === owner.boxSeq && owner.box === boxId) accept(got.skills || []);
  }, function (err) { if (seq === owner.boxSeq && owner.box === boxId) reject(err); });
}
function loadMyOfferBoxSkills(boxId, wantSkill, missingLabel) {
  if (mySkillOffers.box !== boxId || mySkillOffers.skill !== wantSkill) { mySkillOffers.note="";mySkillOffers.noteSeq++; }
  mySkillOffers.filter="";mySkillOffers.preview=null;mySkillOffers.warned="";
  mySkillOffers.skill = wantSkill || "";
  mySkillOffers.missingSkill = missingLabel || "";
  mySkillOffers.skills = null;
  readBoxSkills(mySkillOffers, boxId, function (skills) {
    mySkillOffers.skills = skills;
    if (wantSkill && mySkillOffers.skills.indexOf(wantSkill) < 0) {
      mySkillOffers.skill = "";
      mySkillOffers.missingSkill = wantSkill;
    }
    render();
  }, failed);
}
/** A link identifies a version, never the right to view or publish it. */
function readSharedSkill(slug, digest, signal) {
  return getJson("/api/org-skills/offers/mine?shared=" + encodeURIComponent(slug) + "&digest=" + encodeURIComponent(digest), signal);
}

function sharedSetupBox(agent) {
  var box = agent && boxById(agent.boxId);
  return box && box.connected && box;
}

function prepareSharedSkill(data, pick, button) {
  var id = pick.value, agent = next.agents[id];
  if (button.disabled || data.preparing) return;
  if (!sharedSetupBox(agent)) { toast(t("ui.next.orgSkills.needSetupAgent")); render(); return; }
  var box = agent.boxId, address = location.search;
  data.preparing = id;
  pick.disabled = button.disabled = true;
  function finish() {
    delete data.preparing;
    if (next.view !== "settings" || settings.pane !== "mine" || location.search !== address || !mySkillOffers.link || mySkillOffers.link.shared !== data) return false;
    if (button.isConnected) pick.disabled = button.disabled = false;
    else render();
    return true;
  }
  return readSharedSkill(data.slug, data.digest).then(function (result) {
    if (!finish()) return;
    var current = result.shared;
    if (!current || current.slug !== data.slug || current.digest !== data.digest || current.version !== data.version ||
        !sharedSetupBox(next.agents[id]) || next.agents[id].boxId !== box) {
      toast(t("ui.next.orgSkills.unavailable")); return;
    }
    openChat(id);
    var key = chatTarget();
    if (chat.agentId !== id || chatComposer.key !== key || watchOnly() || composerHolds(key)) { toast(t("ui.next.orgSkills.existingDraft")); return; }
    setChatDraft(key, t("ui.next.orgSkills.setupDraft", { slug: current.slug, version: current.version }) + " " + t("ui.next.orgSkills.setupSchedule"));
  }, function (error) { if (finish()) failed(error); });
}

function skillLinkBlock() {
  var q = new URLSearchParams(location.search), slug = q.get("skillDraft"), digest = q.get("digest");
  if (!slug && !q.get("orgSkill")) return null;
  var box = el("section", "setting"), key = q.toString();
  box.setAttribute("data-skill-link", "");
  box.appendChild(el("h2", "group", t(slug ? "ui.next.orgSkills.preview" : "ui.next.orgSkills.shared")));
  var request = { draft: true, box: q.get("source"), skill: slug };
  if (mySkillOffers.linkKey !== key) {
    mySkillOffers.linkKey = key;
    var pending = mySkillOffers.link = { pending: true }, signal = AbortSignal.timeout(15000);
    var read = slug ? postJson("/api/org-skills/offer", request, signal) : readSharedSkill(q.get("orgSkill"), digest, signal);
    read.then(function (got) {
      if (mySkillOffers.link === pending) { mySkillOffers.link = got || {}; render(); }
    }, function () { if (mySkillOffers.link === pending) { mySkillOffers.link = { error: true }; render(); } });
  }
  var got = mySkillOffers.link, data = got && (got.preview || got.shared);
  var superseded = !slug && got && got.superseded && got.shared && got.superseded.digest === digest ? got.superseded : null;
  if (!data || (!superseded && data.digest !== digest)) {
    var message = el("p", "why", t(got.pending ? "ui.next.auto.reading" :
      got.error ? "ui.next.orgSkills.previewFailed" : "ui.next.orgSkills.unavailable"));
    box.appendChild(message);
    if (got.error) {
      message.setAttribute("role", "alert");
      var retry = el("button", "act", t("ui.next.act.retry"));
      retry.addEventListener("click", function () {
        if (mySkillOffers.link !== got) return;
        mySkillOffers.linkKey = ""; render();
      });
      box.appendChild(retry);
    }
    return box;
  }
  box.appendChild(el("h3", "", slug ? data.slug : t("ui.next.orgSkills.sharedVersion", { slug: data.slug, version: data.version })));
  if (got.submitted) {
    box.appendChild(el("p", "why", t("ui.next.orgSkills.offered")));
    box.appendChild(organisationSkillLink(got.submitted, true));
    return box;
  }
  if (slug) {
    box.appendChild(el("p", "why", t("ui.next.orgSkills.checkDraft")));
    var draftNote = el("input");
    if (got.note === undefined) got.note = data.note || "";
    draftNote.value = got.note;
    draftNote.placeholder = t("ui.next.orgSkills.changeNotePlaceholder");
    draftNote.setAttribute("aria-label", t("ui.next.orgSkills.changeNotePlaceholder"));
    draftNote.addEventListener("input", function () { got.note = draftNote.value; });
    box.appendChild(draftNote);
    Object.keys(data.files).forEach(function (path) {
      var fold = el("details", "fold"), pre = el("pre", "", data.files[path]);
      fold.appendChild(el("summary", "", path));
      var source = data.relocations && data.relocations[path];
      if (source) fold.appendChild(el("p", "why", t("ui.next.orgSkills.relocated", { source: source })));
      pre.style.whiteSpace = "pre-wrap"; fold.appendChild(pre); box.appendChild(fold);
    });
    var go = el("button", "act-primary", t("ui.next.orgSkills.offer"));
    go.disabled = !!got.busy;
    go.addEventListener("click", function () {
      if (got.busy) return;
      go.disabled = got.busy = true;
      var payload = Object.assign({}, request, { digest: data.digest });
      if (got.note && got.note.trim()) payload.note = got.note.trim();
      postJson("/api/org-skills/offer", payload).then(function (result) {
        got.submitted = result.offer; mySkillOffers.data = null; render();
      }, function (e) { go.disabled = got.busy = false; failed(e); });
    });
    box.appendChild(go);
  } else {
    box.setAttribute("data-shared-skill", "");
    if (superseded) {
      var notice = el("p", "why", t("ui.next.orgSkills.sharedSuperseded", { old: superseded.version, current: data.version }));
      notice.setAttribute("role", "status");
      notice.setAttribute("data-shared-superseded", "");
      box.appendChild(notice);
      if (data.note) box.appendChild(el("p", "why", t("ui.next.orgSkills.sharedSupersededNote", { note: data.note })));
    }
    box.appendChild(el("p", "why", data.description));
    if (data.required === false) box.appendChild(el("p", "why", t("ui.next.orgSkills.sharedLocalNote")));
    var agents = Object.values(next.agents).flatMap(function (a) {
      var target = sharedSetupBox(a);
      return target ? [orgSkillAssistantChoice(a, target)] : [];
    });
    if (!agents.length) { box.appendChild(el("p", "why", t("ui.next.orgSkills.needSetupAgent"))); return box; }
    var pick = selectOf([["", t("ui.next.orgSkills.chooseAgent")]].concat(agents), data.preparing || data.agent || "");
    pick.dataset.editKey = "shared-skill:" + data.digest;
    var start = el("button", data.required === false ? "act" : "act-primary", t("ui.next.orgSkills.configure"));
    var installBtn = data.required === false ? el("button", "act-primary", t("ui.next.orgSkills.installToSandbox")) : null;
    var syncBtns = function () {
      pick.disabled = !!data.preparing || !!data.installing;
      start.disabled = pick.disabled || !pick.value;
      if (installBtn) installBtn.disabled = pick.disabled || !pick.value;
    };
    syncBtns();
    pick.addEventListener("change", function () { data.agent = pick.value; syncBtns(); });
    start.addEventListener("click", function () { prepareSharedSkill(data, pick, start); });
    box.appendChild(pick);
    if (installBtn) {
      installBtn.setAttribute("data-shared-install", data.slug);
      installBtn.addEventListener("click", function () {
        var agent = next.agents[pick.value];
        if (!sharedSetupBox(agent)) { toast(t("ui.next.orgSkills.needSetupAgent")); render(); return; }
        data.installing = true; syncBtns();
        postJson("/api/org-skills/install", { box: agent.boxId, slug: data.slug }).then(function (res) {
          delete data.installing; syncBtns();
          toast(t("ui.next.orgSkills.installedShared", { slug: data.slug, version: res.version || data.version }));
          if (typeof invalidateSkillsUi === "function") invalidateSkillsUi();
        }, function (err) { delete data.installing; syncBtns(); failed(err); });
      });
      box.appendChild(installBtn);
    }
    box.appendChild(start);
  }
  return box;
}

function offerBoxName(b, index) {
  if (typeof boxById === "function" && boxById(b.id)?.yours) return t("ui.next.orgSkills.personalBox");
  return !b.name || /^personal-|^agentbox-box$/.test(b.name) ? t("ui.next.orgSkills.otherBox", {n:index+1}) : b.name;
}
function offerSkillBlock(historyOnly) {
  if (mySkillOffers.data === null) {
    mySkillOffers.data = false; mySkillOffers.loading=true;
    readLatest(slotIn(mySkillOffers, "slot"), "/api/org-skills/offers/mine", function (got) {
      mySkillOffers.data = got; mySkillOffers.loading=false; render();
    }, function () { mySkillOffers.loading=false; render(); });
    return null;
  }
  if (!canDriveAgents()) return null;
  if (mySkillOffers.loading) return null;
  if (!mySkillOffers.data) {
    var retry = el("button", "act", t("ui.next.ask.retry"));
    retry.addEventListener("click", function () { mySkillOffers.data = null; render(); });
    return retry;
  }
  var box = el("section", "setting"), line = el("div", "dept-row"), sources = mySkillOffers.data.sources || [];
  var published = mySkillOffers.data.published || {};
  box.setAttribute("data-org-skills", "offer");
  if (historyOnly) return offerHistory(box, published);
  if (typeof boxById === "function") sources=sources.filter(function (b) {return boxById(b.id)?.connected;});
  box.appendChild(el("h2", "group", t("ui.next.orgSkills.offerTitle")));
  if (!sources.length) {
    box.appendChild(el("p","why",t("ui.next.orgSkills.offline")));
    var refreshBoxes=el("button","act",t("ui.next.ask.retry"));
    refreshBoxes.addEventListener("click",function () { mySkillOffers.data=null; readAgain(["boxes"]); render(); });
    box.appendChild(refreshBoxes); return box;
  }
  var own = sources.find(function (b) { return typeof boxById === "function" && boxById(b.id)?.yours; });
  if (!mySkillOffers.box && (own || sources.length === 1)) {
    var id = (own || sources[0]).id;
    Promise.resolve().then(function () { if (!mySkillOffers.box) loadMyOfferBoxSkills(id, "", ""); });
  }
  box.appendChild(el("p", "why", t("ui.next.orgSkills.offerNote")));
  var boxPick = selectOf([["", t("ui.next.orgSkills.pickBox")]].concat(sources.map(function (b,i) { return [b.id, offerBoxName(b,i)+" · "+t("ui.next.box.on")]; })), mySkillOffers.box);
  boxPick.setAttribute("aria-label", t("ui.next.orgSkills.fromBox"));
  boxPick.addEventListener("change", function () { loadMyOfferBoxSkills(boxPick.value, "", ""); });
  line.appendChild(boxPick);
  var go = el("button", "act-primary", t("ui.next.orgSkills.offer"));
  go.disabled = true;
  var selectedSlug = "";
  if (sources.some(function (b) {return b.id===mySkillOffers.box;}) && mySkillOffers.skills) {
    var hasChosen = mySkillOffers.skill && mySkillOffers.skills.indexOf(mySkillOffers.skill) >= 0;
    var chosen = hasChosen ? mySkillOffers.skill : "";
    selectedSlug = chosen;
    var finder = el("div","offer-finder"), search = el("input"), list = el("div","offer-results");
    search.type="search"; search.placeholder=t("ui.next.skills.searchPlaceholder");
    search.setAttribute("aria-label",t("ui.next.orgSkills.whichSkill"));
    search.value=mySkillOffers.filter || "";
    finder.appendChild(search); finder.appendChild(list);
    var data = typeof skillsUi !== "undefined" && skillsUi.data;
    var index = new Map((data && data.boxId === mySkillOffers.box && data.skills || []).map(function (s) { return [s.slug,s]; }));
    var options = mySkillOffers.skills.map(function (slug) {
      var item = index.get(slug) || {}, label = item.name || slug;
      var row = el("button","offer-option");
      row.setAttribute("data-offer-skill",slug);
      row.setAttribute("aria-pressed",String(chosen===slug));
      row.appendChild(el("b","",label));
      if (label !== slug) row.appendChild(el("small","why",slug));
      if (item.description) row.appendChild(el("span","why",item.description));
      row.addEventListener("click",function () {
        if (mySkillOffers.skill !== slug) {
          mySkillOffers.note="";mySkillOffers.noteSeq++;mySkillOffers.preview=null;
        }
        mySkillOffers.skill=slug;mySkillOffers.missingSkill="";render();
      });
      list.appendChild(row);
      return {row:row,text:[label,slug,item.description].join(" ").toLowerCase()};
    });
    function filterSkills(){
      var query=search.value.trim().toLowerCase();
      mySkillOffers.filter=search.value;
      options.forEach(function(o){o.row.hidden=o.text.indexOf(query)<0;});
    }
    filterSkills();search.addEventListener("input",filterSkills);
    line.appendChild(finder);
    var preview = mySkillOffers.preview;
    go.disabled = !chosen;
    if (!preview) go.textContent = t("ui.next.orgSkills.previewFiles");
    go.addEventListener("click", function () {
      if (!chosen || chosen !== mySkillOffers.skill || go.disabled) return;
      go.disabled = true;
      var submitBoxSeq = mySkillOffers.boxSeq, submitNoteSeq = mySkillOffers.noteSeq;
      var payload = { box: mySkillOffers.box, skill: chosen };
      if (!preview) {
        postJson("/api/org-skills/preview",payload).then(function (got) {
          if (submitBoxSeq !== mySkillOffers.boxSeq || mySkillOffers.skill !== payload.skill) return;
          if (!got.digest || !got.files) { go.disabled = false; return; }
          mySkillOffers.preview = got; render();
        },function (error) { go.disabled = false; failed(error); });
        return;
      }
      payload.digest = preview.digest;
      if (mySkillOffers.note && mySkillOffers.note.trim()) payload.note = mySkillOffers.note.trim();
      postJson("/api/org-skills/offer", payload).then(function (got) {
        toast(t("ui.next.orgSkills.offered"));
        if (mySkillOffers.boxSeq === submitBoxSeq && mySkillOffers.skill === payload.skill) {
          mySkillOffers.preview = null;
          if (typeof skillsUi !== "undefined" && skillsUi.tab === "offer") skillsUi.tab = "requests";
          if (mySkillOffers.noteSeq === submitNoteSeq) mySkillOffers.note = "";
          mySkillOffers.missingSkill = "";
          mySkillOffers.warned = got && got.warnings && got.warnings.length ? t("ui.next.orgSkills.offerWarned") + " " + got.warnings.join(" ") : "";
        }
        // Read again in the background: the warnings are this answer's, and need no second request to show.
        readLatest(slotIn(mySkillOffers, "slot"), "/api/org-skills/offers/mine", function (fresh) { mySkillOffers.data = fresh; mySkillOffers.loading=false; render(); }, function () {});
        render();
      }, function (error) { if (mySkillOffers.preview === preview) { mySkillOffers.preview = null; render(); } failed(error); });
    });
  }
  if (!preview) line.appendChild(go);
  box.appendChild(line);
  if (mySkillOffers.skills && !mySkillOffers.skills.length) box.appendChild(el("p","why",t("ui.next.orgSkills.noLocal")));
  if (selectedSlug && !preview) box.appendChild(el("p","why",selectedSlug));
  if (preview) {
    finder.hidden=true;
    var changeSelection=el("button","act",t("ui.next.orgSkills.reselect"));
    changeSelection.addEventListener("click",function(){mySkillOffers.preview=null;render();});
    line.appendChild(changeSelection);
    box.appendChild(el("h3","group",preview.name || selectedSlug));
    box.appendChild(el("p","why",preview.description || ""));
    box.appendChild(el("p","why",t("ui.next.orgSkills.previewHint")));
    (preview.warnings || []).forEach(function (w) { box.appendChild(el("p","warn",w)); });
    Object.keys(preview.files).sort().forEach(function (file) {
      var fold = el("details","fold"); fold.appendChild(el("summary","",file));
      fold.appendChild(el("pre","",preview.files[file])); box.appendChild(fold);
    });
  }
  if (mySkillOffers.missingSkill) {
    var miss = el("p", "why", t("ui.next.orgSkills.updateSourceMissing", { skill: mySkillOffers.missingSkill }));
    miss.setAttribute("role", "alert");
    miss.setAttribute("data-my-offer-missing", "");
    box.appendChild(miss);
  }
  var noteInput = el("textarea","offer-note");
  noteInput.value = mySkillOffers.note || "";
  noteInput.placeholder = t("ui.next.orgSkills.changeNotePlaceholder");
  noteInput.setAttribute("aria-label", t("ui.next.orgSkills.changeNotePlaceholder"));
  noteInput.addEventListener("input", function () { mySkillOffers.note = noteInput.value; mySkillOffers.noteSeq += 1; });
  noteInput.hidden = !preview; box.appendChild(noteInput);
  if (selectedSlug && published[selectedSlug]) {
    box.appendChild(el("p", "why", t("ui.next.orgSkills.updatingVersion", { version: published[selectedSlug].version })));
  }
  if (mySkillOffers.warned) { var warned = el("p", "why", mySkillOffers.warned); warned.setAttribute("role", "alert"); warned.setAttribute("data-my-offer-warning", ""); box.appendChild(warned); }
  if (preview) box.appendChild(go);
  return box;
}
function offerHistory(box, published) {
  var sources = mySkillOffers.data.sources || [];
  box.appendChild(el("h2","group",t("ui.next.orgSkills.requests")));
  if (mySkillOffers.warned) box.appendChild(el("p","warn",mySkillOffers.warned));
  if (!(mySkillOffers.data.offers || []).length) box.appendChild(el("p","why",t("ui.next.orgSkills.noRequests")));
  (mySkillOffers.data.offers || []).slice().reverse().forEach(function (offer) {
    var live = published[offer.slug];
    var text = offer.name + " · " + agoText(offer.at) + " — " + t("ui.next.orgSkills.offerState." + offer.state)
      + (offer.reason ? ": " + offer.reason : "")
      + (offer.state === "approved" && live ? " · " + t("ui.next.orgSkills.currentLive", { version: live.version }) : "");
    var p = el("p", "why", text); p.setAttribute("data-my-offer", offer.state); box.appendChild(p);
    if (offer.note) box.appendChild(el("p", "why", t("ui.next.orgSkills.changeNote", { note: offer.note })));
    if (offer.state === "approved" || offer.state === "waiting") {
      var linkRow = organisationSkillLink(offer, offer.state === "waiting");
      if (offer.state === "approved" && live && (offer.source || "").indexOf("box:") === 0 && (offer.source || "").indexOf("/") > 4) {
        var rest = offer.source.slice(4), slash = rest.indexOf("/");
        var boxId = rest.slice(0, slash), srcName = rest.slice(slash + 1);
        if (sources.some(function (s) { return s.id === boxId; })) {
          var upd = el("button", "act", t("ui.next.orgSkills.offerUpdate"));
          upd.addEventListener("click", function () {
            var want = srcName.indexOf("draft/") === 0 ? "" : srcName;
            if (typeof skillsUi !== "undefined") skillsUi.tab = "offer";
            loadMyOfferBoxSkills(boxId, want, want ? "" : offer.slug);
          });
          linkRow.appendChild(upd);
        }
      }
      box.appendChild(linkRow);
    }
  });
  return box;
}

function orgSkillsRetry() {
  var message = el("div", "dept-row"), retry = el("button", "act", t("ui.next.ask.retry"));
  message.appendChild(el("span", "why", t("ui.next.orgSkills.reviewFailed")));
  retry.disabled = orgSkills.loading;
  retry.addEventListener("click", function () { retry.disabled = true; loadOrgSkills(); });
  message.appendChild(retry);
  return message;
}

function orgSkillsBlock() {
  if ((team.installation || {}).mode === "single-machine" || !canOperateInstallation()) return null;
  if (orgSkills.data === null) { if (!orgSkills.loading) loadOrgSkills(); return null; }
  if (orgSkills.data === false) return orgSkillsRetry();
  var box = el("section", "setting"), head = el("div", "setting-head"), left = el("div", "setting-head-left"), skills = orgSkills.data.skills || [], add = el("details", "fold");
  box.id = "org-admin-skills"; box.setAttribute("tabindex", "-1");
  box.setAttribute("data-org-skills", "library");
  left.appendChild(el("h2", "group", t("ui.next.orgSkills.title")));
  if (orgSkills.offers && orgSkills.offers.length) {
    var badge = el("span", "chip", t("ui.next.team.pendingCount", { n: orgSkills.offers.length }));
    badge.classList.add("need"); left.appendChild(badge);
  }
  head.appendChild(left); box.appendChild(head);
  box.appendChild(el("p", "why", t("ui.next.orgSkills.note")));
  if (orgSkills.offers === false) box.appendChild(orgSkillsRetry());
  var waiting = orgSkills.offers || [], params = new URLSearchParams(location.search);
  var target = linkedSkillOffer(waiting, params);
  if (params.has("orgOffer") && orgSkills.offers && orgSkills.focused !== params.toString()) {
    orgSkills.focused = params.toString();
    organisationPendingTarget = target ? "org-skill-review" : "org-admin-skills";
  }
  if (params.has("orgOffer") && !target && orgSkills.offers) box.appendChild(el("p", "why", t("ui.next.orgSkills.reviewGone")));
  if (waiting.length) {
    var review = el("div", ""); review.setAttribute("data-org-skills", "offers");
    review.appendChild(el("h3", "group", t("ui.next.orgSkills.waiting", { n: waiting.length })));
    waiting.forEach(function (offer) {
      var row = orgOfferRow(offer);
      if (target === offer) { row.open = true; row.id = "org-skill-review"; row.setAttribute("tabindex", "-1"); }
      review.appendChild(row);
    });
    box.appendChild(review);
  }
  if (!skills.length && !waiting.length) box.appendChild(el("p", "empty", t("ui.next.orgSkills.none")));
  skills.forEach(function (skill) { box.appendChild(orgSkillRow(skill)); });
  if (skills.length) box.appendChild(orgSkillBoxes(orgSkills.data.boxes || {}));
  add.open = (!waiting.length && !skills.length) || !!orgSkills.note || orgSkills.from !== "folder" || !!orgSkills.template;
  add.appendChild(el("summary", "", t("ui.next.orgSkills.add")));
  add.appendChild(orgSkillPublishForm());
  box.appendChild(add);
  if (orgSkills.note) { var note = el("p", "why", orgSkills.note); note.setAttribute("role", "alert"); note.setAttribute("data-org-skills", "note"); box.appendChild(note); }
  return box;
}
`;
