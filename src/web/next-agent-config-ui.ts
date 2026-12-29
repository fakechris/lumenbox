/**
 * The rest of an agent's configuration on the rebuilt page (INV-1825): which model it runs on and
 * which teams it is in, the files it reads every turn, and the versions its configuration has been
 * through. Each is a fold on the agent's page, read when opened; none is on a default surface.
 */
export const NEXT_AGENT_CONFIG_JS = `
var agentConfig = { presets: null, files: null, file: "AGENTS.md", cap: 0, versions: null, current: null, forId: "", template: null, templateRequest: 0 };
/** The models changed: what is held of them is forgotten, with any read of them still on its way. */
function agentConfigForget() { agentConfig.presets = null; readDrop(slotIn(agentConfig, "presetsSlot")); }
var STANDING_NAMES = ["AGENTS.md", "SOUL.md", "USER.md", "HEARTBEAT.md"];

/** Opened on another agent, what was read for the last one is not this one's. */
function agentConfigFor(id, visit) {
  if (agentConfig.visit === visit && agentConfig.forId === id) return;
  agentConfig.visit = visit;
  agentConfig.read = null; agentConfig.readError = "";
  agentConfig.forId = id; agentConfig.template = null;
  agentConfig.templateRequest = (agentConfig.templateRequest || 0) + 1;
  agentConfig.files = null; agentConfig.versions = null; agentConfig.current = null; agentConfig.file = STANDING_NAMES[0];
}

function invalidateAgentTemplate(agentId) {
  if (agentConfig.forId !== agentId) return;
  agentConfig.template = null;
  agentConfig.templateRequest = (agentConfig.templateRequest || 0) + 1;
  var panel = $("member");
  if (member.id !== agentId || panel.hidden) return;
  var fold = panel.querySelector('details[data-lazy-fold="template"]');
  if (fold && fold.open) fold.refresh();
}

/** A fold whose body is drawn, and its data asked for, the first time it is opened. */
function lazyFold(title, key, draw) {
  var fold = el("details", "fold"), body = el("div", "fold-body");
  fold.dataset.lazyFold = key;
  fold.appendChild(el("summary", "", title)); fold.appendChild(body);
  fold.open = member.open === key;
  fold.refresh = function () { if (fold.open) draw(body); };
  fold.addEventListener("toggle", function () { member.open = fold.open ? key : (member.open === key ? "" : member.open); if (fold.open) draw(body); });
  if (fold.open) draw(body);
  return fold;
}

/** Model, teams and scope: part of the same save as the name. Empty means the installation's default. */
function scopeToolsText(names) {
  return t("ui.next.team.scopeList", { n: names.length, names: names.join(", ") });
}
function modelFields(agent) {
  var provider = el("select"), scope = el("select"), model = field(t("ui.next.config.model"), agent.model || "");
  var teams = field(t("ui.next.config.teams"), (agent.tags || []).join(", "));
  var providerLabel = el("label", "", t("ui.next.config.provider")), scopeLabel = el("label", "", t("ui.next.config.scope"));
  var option = function (select, value, text, chosen) { var node = el("option", "", text); node.value = value; node.selected = chosen; select.appendChild(node); };
  var picker = modelPicker(model.label, model.input, "agent-model-names");
  var suggest = function () {
    var chosen = (agentConfig.presets || []).find(function (p) { return p.name === (provider.value || agentConfig.defaultProvider); });
    picker.fill(chosen);
  };
  var backups = el("details", "fold"), picks = [], order = (agent.fallbackProviders || []).slice();
  var summary = el("summary");
  backups.appendChild(summary);
  backups.appendChild(el("p", "why", t("ui.next.config.backupHint")));
  var drawOrder = function () {
    var names = order.filter(Boolean);
    summary.textContent = t("ui.next.model.fallbacks") + " · " + (names.length ? names.map(function (id) {
      var row = (agentConfig.shared || []).find(function (r) { return r.name === id; }); return row ? row.label : id;
    }).join(" → ") : t("ui.next.config.default"));
    picks.forEach(function (pick, index) {
      var value = order[index] || "";
      pick.replaceChildren();
      option(pick, "", t("ui.next.model.noFallback"), !value);
      var found = false;
      (agentConfig.presets || []).concat(agentConfig.shared || []).forEach(function (row) {
        if (row.name !== value && (row.name === (provider.value || agentConfig.defaultProvider) || names.includes(row.name))) return;
        if (row.name === value) found = true;
        option(pick, row.name, row.label + ((row.defaultModel || row.model) ? " · " + (row.defaultModel || row.model) : ""), row.name === value);
      });
      if (value && !found) option(pick, value, value, true);
      pick.value = value;
    });
  };
  [0, 1, 2].forEach(function (index) {
    var pick = el("select");
    pick.addEventListener("change", function () { order[index] = pick.value; drawOrder(); });
    picks.push(pick);
    backups.appendChild(labelled(t("ui.next.model.fallbackN", { n: index + 1 }), pick));
  });
  var selectedProvider, selectedScope;
  provider.addEventListener("change", function () {
    selectedProvider = provider.value;
    model.input.value = selectedProvider === (agent.provider || "") ? agent.model || "" : "";
    order = order.filter(function (id) { return id !== (selectedProvider || agentConfig.defaultProvider); });
    suggest(); drawOrder();
  });
  var scopes = [], scopeHint = el("p", "why");
  function showScope() {
    var id = selectedScope === undefined ? agent.scopeId : selectedScope;
    var row = scopes.find(function (item) { return item.id === id; });
    scopeHint.textContent = id && !row ? t("ui.next.team.scopeUnknown") : row && row.tools ? scopeToolsText(row.tools) + " · " + t("ui.next.team.profileTools") : "";
    scopeHint.hidden = !scopeHint.textContent;
  }
  scope.addEventListener("change", function () { selectedScope = scope.value; showScope(); });
  var fill = function () {
    provider.replaceChildren(); scope.replaceChildren();
    option(provider, "", t("ui.next.config.default"), !agent.provider);
    (agentConfig.presets || []).forEach(function (preset) {
      option(provider, preset.name, preset.label + (preset.keyPresent === undefined ? "" : " · " + modelKeySource(preset, agentConfig.desktop)), preset.name === agent.provider);
    });
    // A provider this installation no longer lists is still the agent's until somebody changes it.
    if (agent.provider && !(agentConfig.presets || []).some(function (preset) { return preset.name === agent.provider; })) option(provider, agent.provider, agent.provider, true);
    option(scope, "", t("ui.next.config.noScope"), !agent.scopeId);
    scopes.forEach(function (row) { option(scope, row.id, row.name || row.id, row.id === agent.scopeId); });
    if (selectedProvider !== undefined) provider.value = selectedProvider;
    if (selectedScope !== undefined) scope.value = selectedScope;
    suggest(); drawOrder();
    scopeLabel.hidden = !scopes.length;
    showScope();
  };
  providerLabel.appendChild(provider); scopeLabel.appendChild(scope);
  model.input.placeholder = t("ui.next.config.modelPlaceholder");
  fill();
  agentConfig.fill = fill; // the form open when the read is answered is the one filled, whichever form asked
  // Asked once while none are held; a change to the models forgets them (agentConfigForget), and a read asked before it is dropped.
  if (agentConfig.presets === null && !readAsking(slotIn(agentConfig, "presetsSlot"), "/api/config")) {
    readLatest(slotIn(agentConfig, "presetsSlot"), "/api/config", function (got) {
      agentConfig.shared = (got.sharedModels || []).map(function (id) {
        try { var parts = JSON.parse(id.slice(7)); return { name: id, label: parts.join(" · ") }; } catch (_) { return null; }
      }).filter(Boolean);
      agentConfig.desktop = got.desktop; agentConfig.defaultProvider = (got.effective || {}).provider;
      agentConfig.presets = (got.presets || []).filter(function (row) { return row.name !== "custom" || !got.customModelSlots; });
      (got.customModelSlots || []).forEach(function (row) {
        agentConfig.presets.push({ name: "custom:" + row.name, label: t("ui.next.model.slotLabel", { name: row.name }), model: row.model, keySource: row.keySource, keyPresent: row.keyPresent });
      });
      agentConfig.fill();
    }, function () {});
  }
  // A late or refused read must never turn an unrelated edit into a scope removal.
  getJson("/api/scopes").then(function (got) { scopes = got.scopes || []; fill(); }, function () {});
  return {
    models: [providerLabel, picker.row, backups], teams: [teams.label, scopeLabel], scopeHint: scopeHint,
    value: function () {
      var body = { provider: provider.value, model: model.input.value.trim(), tags: teams.input.value.split(/[,，]/).map(function (tag) { return tag.trim(); }).filter(Boolean) };
      var names = order.filter(Boolean);
      if (JSON.stringify(names) !== JSON.stringify(agent.fallbackProviders || [])) body.fallbackProviders = names;
      if (selectedScope !== undefined) body.scopeId = selectedScope;
      return body;
    },
  };
}

/** One snapshot for the editor and preview. A new visit or a write retires any pending read. */
function readStanding(id, body) {
  if (agentConfig.files !== null || agentConfig.read) return;
  agentConfig.readError = "";
  var request = agentConfig.read = getJson("/api/standing?agent=" + encodeURIComponent(id));
  request.then(function (got) {
    if (agentConfig.read !== request) return;
    agentConfig.read = null; agentConfig.files = got.files || {}; agentConfig.cap = got.cap || 0;
    if (member.id === id && !$("member").hidden && (agentDrawer.tab === "identity" || member.open === "standing")) renderMember();
  }, function (error) {
    if (agentConfig.read !== request) return;
    agentConfig.read = null; agentConfig.readError = error.message;
    if (body) body.replaceChildren(el("p", "why", error.message));
  });
}

/** The files the agent reads every turn: one shown at a time, saved on its own. */
function standingFold(agent) {
  return lazyFold(t("ui.next.config.standing"), "standing", function (body) {
    if (agentConfig.files === null) {
      body.replaceChildren(el("p", "why", t("ui.next.auto.reading")));
      readStanding(agent.id, body);
      return;
    }
    var pick = el("select"), text = el("textarea"), save = el("button", "act", t("ui.next.config.saveFile")), row = el("div", "acts");
    STANDING_NAMES.forEach(function (name) { var node = el("option", "", name); node.value = name; node.selected = name === agentConfig.file; pick.appendChild(node); });
    text.value = agentConfig.files[agentConfig.file] || ""; text.rows = 12;
    pick.addEventListener("change", function () { agentConfig.file = pick.value; text.value = agentConfig.files[pick.value] || ""; });
    save.addEventListener("click", function () {
      save.disabled = true;
      var visit = member.visit;
      postJson("/api/standing", { agent: agent.id, name: agentConfig.file, text: text.value }).then(function (got) {
        if (visit !== member.visit) return;
        agentConfig.read = null; agentConfig.files = got.files || null; agentConfig.versions = null;
        if (agentDrawer.tab === "identity" && !$("member").hidden) renderMember();
        save.disabled = false; toast(t("ui.next.settings.saved2"));
      }, function (error) { save.disabled = false; failed(error); });
    });
    row.appendChild(pick); row.appendChild(save);
    body.replaceChildren(el("p", "why", t("ui.next.config.standingNote", { name: agent.name })), row, text);
  });
}

/** What one version changed, in a line. */
function versionField(change) {
  if (change.field === "role") return t("ui.next.mine.field.responsibilities");
  if (change.field === "persona") return t("ui.next.member.persona");
  return change.field;
}
function versionLine(version) {
  var fields = (version.changes || []).map(versionField);
  return (version.restoredFrom ? t("ui.next.config.backTo", { n: version.restoredFrom }) + " · " : "") + (fields.length ? fields.join(", ") : t(version.n > 1 ? "ui.next.config.snapshot" : "ui.next.config.first"));
}

/** Every saved configuration, newest first; an earlier one can be gone back to. */
function historyFold(agent) {
  return lazyFold(t("ui.next.config.history"), "history", function (body) {
    if (agentConfig.versions === null) {
      body.replaceChildren(el("p", "why", t("ui.next.auto.reading")));
      var visit = member.visit;
      getJson("/api/agents/config-versions?agent=" + encodeURIComponent(agent.id)).then(function (got) {
        if (visit !== member.visit || agentConfig.versions !== null) return;
        agentConfig.versions = got.versions || []; agentConfig.current = got.current;
        if (member.id === agent.id) renderMember();
      }, function (error) { body.replaceChildren(el("p", "why", error.message)); });
      return;
    }
    body.replaceChildren();
    body.appendChild(el("p", "why", t("ui.next.config.historyScope")));
    if (agentConfig.versions.length === 0) body.appendChild(el("p", "why", t("ui.next.config.noHistory")));
    agentConfig.versions.slice().sort(function (a, b) { return b.n - a.n; }).slice(0, 30).forEach(function (version) {
      var line = el("div", "fact"), left = el("span", "why", "v" + version.n + " · " + new Date(version.at).toLocaleString() + " · " + agentName(version.by));
      line.appendChild(left); line.appendChild(el("span", "", versionLine(version)));
      if (version.config && version.config.title === undefined) left.textContent += " · " + t("ui.next.config.legacyRole");
      if (version.n === agentConfig.current) left.textContent += " · " + t("ui.next.config.now");
      else {
        var back = el("button", "act", t("ui.next.config.restore"));
        back.addEventListener("click", function () {
          back.disabled = true;
          postJson("/api/agents/config-versions/restore", { agent: agent.id, version: version.n }).then(function () {
            if (visit !== member.visit) { refresh(); return; }
            agentConfig.versions = null; agentConfig.files = null; agentConfig.read = null;
            toast(t("ui.next.config.restored", { n: version.n })); refresh().then(renderMember);
          }, function (error) { back.disabled = false; failed(error); });
        });
        var compare = el("button", "act", t("ui.next.archive.compare")), diff = el("div", "fold-body");
        var current = agentConfig.current;
        compare.addEventListener("click", function () {
          compare.disabled = true;
          getJson("/api/agents/config-versions/diff?agent=" + encodeURIComponent(agent.id) + "&from=" + version.n + "&to=" + current).then(function (got) {
            compare.disabled = false; diff.replaceChildren();
            diff.appendChild(el("b", "", "v" + got.from + " → v" + got.to));
            (got.changes || []).forEach(function (c) { diff.appendChild(el("div", "why", versionField(c) + ": " + c.before + " → " + c.after)); });
            if (!got.changes.length) diff.appendChild(el("div", "why", t("ui.next.archive.same")));
            line.after(diff);
          }, function (error) { compare.disabled = false; failed(error); });
        });
        line.appendChild(compare); line.appendChild(back);
      }
      body.appendChild(line);
    });
  });
}

/**
 * The agent as something others can start from: it drafts a template of itself, a person looks at
 * what was staged, and only a person publishes it or takes it down.
 */
function templateFold(agent) {
  var draw = function (body) {
    var again = function () {
      agentConfig.template = null;
      agentConfig.templateRequest = (agentConfig.templateRequest || 0) + 1;
      if (member.id === agent.id) fold.refresh();
    };
    if (agentConfig.template === null) {
      body.replaceChildren(el("p", "why", t("ui.next.auto.reading")));
      var request = agentConfig.templateRequest = (agentConfig.templateRequest || 0) + 1;
      getJson("/api/templates/mine?agent=" + encodeURIComponent(agent.id)).then(function (got) {
        if (request !== agentConfig.templateRequest || agentConfig.forId !== agent.id) return;
        agentConfig.template = got;
        draw(body);
      }, function (error) {
        if (request === agentConfig.templateRequest && agentConfig.forId === agent.id) body.replaceChildren(el("p", "why", error.message));
      });
      return;
    }
    var mine = agentConfig.template, versions = mine.versions || [], draft = el("button", "act", t("ui.next.template.draft", { name: agent.name }));
    body.replaceChildren(el("p", "why", t("ui.next.template.note")));
    draft.addEventListener("click", function () {
      draft.disabled = true;
      postJson("/api/templates/share", { agent: agent.id }).then(function () { toast(t("ui.next.template.asked", { name: agent.name })); }, function (error) { draft.disabled = false; failed(error); });
    });
    body.appendChild(draft);
    versions.slice().reverse().forEach(function (version) {
      var line = el("div", "fact"), get = el("a", "act", t("ui.next.template.download"));
      get.href = "/api/templates/download?agent=" + encodeURIComponent(agent.id) + "&version=" + encodeURIComponent(version.version);
      line.appendChild(el("span", "why", "v" + version.version + " · " + (version.name || "") + " · " + new Date(version.stagedAt).toLocaleDateString()));
      line.appendChild(get); body.appendChild(line);
    });
    if (mine.share && mine.share.published) {
      var down = el("button", "act", t("ui.next.template.unpublish"));
      down.addEventListener("click", function () { postJson("/api/templates/unpublish", { agent: agent.id }).then(again, failed); });
      body.appendChild(fact(t("ui.next.template.published", { version: mine.share.version }), mine.share.url || ""));
      body.appendChild(down);
    } else if (versions.length && mine.canPublish) {
      var who = el("select"), publish = el("button", "act-primary", t("ui.next.template.publish")), row = el("div", "acts");
      ["tenant", "public"].forEach(function (value) { var node = el("option", "", t("ui.next.template.to." + value)); node.value = value; who.appendChild(node); });
      publish.addEventListener("click", function () {
        publish.disabled = true;
        postJson("/api/templates/publish", { agent: agent.id, visibility: who.value }).then(again, function (error) { publish.disabled = false; failed(error); });
      });
      row.appendChild(who); row.appendChild(publish); body.appendChild(row);
    } else if (versions.length) body.appendChild(el("p", "why", t("ui.next.template.cannotPublish")));
  };
  var fold = lazyFold(t("ui.next.template.title"), "template", draw);
  return fold;
}
`;
