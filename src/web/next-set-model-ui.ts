/**
 * The model the installation runs on, on the rebuilt page (INV-1825): the provider and its key, the
 * model, what sees pictures and what summarises, the key for web search, the providers to fall back
 * to, and which accounts are resting after running out. An admin's to change; a key is typed, saved
 * and never shown again.
 */
export const NEXT_SET_MODEL_JS = `
var model = {
  config: null, error: "", fallbacks: null, rests: null, note: "", test: "", testNote: null,
  parts: null, jev: null, loadSeq: 0, loading: false,
  draft: null, draftRev: 0, draftDirty: false,
  defaultsDraft: null, defaultsRev: 0, defaultsDirty: false,
  fallbackDraft: null, fallbackRev: 0, fallbackDirty: false,
  refreshing: false, refreshHint: null, refreshedModels: {},
  tab: "provider", auxErrors: {},
};

/** The judge's settings read again on their own, whatever else the pane is reading: after saves whose answers were not taken in, or one refused. */
function readJudge() {
  readLatest(slotIn(model, "read:jev"), "/api/jev", function (got) { model.jev = got; if (next.view === "settings" && model.config !== null) render(); }, function (error) {
    // What is held stays and is drawn again: a choice the server never took does not stay on screen.
    failed(error); if (next.view === "settings" && model.config !== null) render();
  });
}

function loadModel(options) {
  var opts = options || {}, force = !!(opts.force || opts.resetAll || opts.resetDraft || opts.resetMainAt !== undefined || opts.resetDefaultsAt !== undefined);
  if (!force && model.loading) return;
  refreshModelReadiness();
  var seq = (model.loadSeq = (model.loadSeq || 0) + 1);
  model.loading = true;
  var resetAll = !!(opts.resetAll || opts.resetDraft);
  getJson("/api/config").then(function (got) {
    if (seq !== model.loadSeq) return;
    if (model.refreshedModels && got && Array.isArray(got.presets)) {
      got.presets.forEach(function (row) { if (model.refreshedModels[row.name]) row.models = model.refreshedModels[row.name]; });
    }
    model.config = got; model.error = "";
    if (resetAll || !model.draftDirty || (opts.resetMainAt !== undefined && (model.draftRev || 0) === opts.resetMainAt)) {
      model.draft = null; model.draftDirty = false;
      if (resetAll) model.refreshHint = null;
    }
    if (resetAll || !model.defaultsDirty || (opts.resetDefaultsAt !== undefined && (model.defaultsRev || 0) === opts.resetDefaultsAt)) {
      model.defaultsDraft = null; model.defaultsDirty = false;
    }
    if (resetAll || !model.fallbackDirty) {
      model.fallbackDraft = null; model.fallbackDirty = false;
    }
  }, function (error) {
    if (seq !== model.loadSeq) return;
    model.error = error.message; model.config = model.config || {};
  }).then(function () {
    if (seq !== model.loadSeq) return;
    model.loading = false;
    if (next.view === "settings") render();
  });
  // An admin's to read: for anybody else these simply are not shown. Only redraw once the main config has landed.
  var readAux = function (key, path, take, empty) {
    // Through its own slot as well (page-read.ts): what a save to it left is not replaced by this load's read from before.
    readLatest(slotIn(model, "read:" + key), path, function (got) {
      if (seq !== model.loadSeq) return;
      if (model.auxErrors) delete model.auxErrors[key];
      take(got);
      if (next.view === "settings" && model.config !== null) render();
    }, function (error) {
      if (seq !== model.loadSeq) return;
      empty();
      var admin = typeof settings !== "undefined" && settings.me && settings.me.role === "admin";
      if (admin && model.auxErrors && (!error || Number(error.status) !== 403)) {
        model.auxErrors[key] = (error && error.message) || String(error);
      }
      if (next.view === "settings" && model.config !== null) render();
    });
  };
  readAux("fallbacks", "/api/provider/fallbacks", function (got) { model.fallbacks = got; }, function () { model.fallbacks = null; });
  readAux("rests", "/api/provider/rests", function (got) { model.rests = got; }, function () { model.rests = null; });
  readAux("parts", "/api/prompt-parts", function (got) { model.parts = got.parts || []; }, function () { model.parts = null; });
  readAux("jev", "/api/jev", function (got) { model.jev = got; }, function () { model.jev = null; });
}

/** What a save sends for the model settings. An empty model or address clears it; a key is sent only when one was typed. */
function modelBody(form, savedProvider) {
  var body = { provider: form.provider, model: form.model.trim() || null, vision: form.vision, summaryModel: form.summaryModel.trim() || null };
  if (form.provider === "custom") body.baseUrl = form.baseUrl.trim() || null;
  else {
    if (form.provider !== savedProvider) body.baseUrl = null;
    if (form.options) Object.assign(body, form.options);
  }
  if (form.wire !== undefined) body.wire = form.provider === "custom" ? (form.wire || null) : null;
  if (form.provider === "custom" && form.customModelSlot !== undefined) {
    body.customModelSlot = form.customModelSlot;
    Object.assign(body, form.options);
    if (form.createCustomModelSlot) body.createCustomModelSlot = true;
  }
  // INV-2325: sent only when changed, like the search choice; an emptied field is null, which is LumenBox's own.
  if (form.userAgent !== undefined && form.userAgent.trim() !== (form.userAgentWas || "")) body.userAgent = form.userAgent.trim() || null;
  if (form.key.trim()) body.key = form.key.trim();
  if (form.searchKey.trim()) { body.searchProvider = form.searchProvider; body.searchKey = form.searchKey.trim(); }
  else if (form.searchProvider !== form.searchWas) body.searchProvider = form.searchProvider;
  return body;
}

function selectOf(rows, chosen) {
  var select = el("select");
  rows.forEach(function (row) { var node = el("option", "", row[1]); node.value = row[0]; node.selected = row[0] === chosen; select.appendChild(node); });
  return select;
}
function labelled(text, control) { var label = el("label", "", text); label.appendChild(control); return label; }

function modelKeySource(preset, desktop) {
  return t(preset.keySource === "environment" ? (desktop ? "ui.next.config.keyLocal" : "ui.next.config.keyEnvironment") :
    preset.keySource === "saved" ? "ui.next.config.keySaved" : "ui.next.config.noKey");
}

/** Which wire protocol the custom provider uses now and what decided it (INV-2963); a variable of the shell wins over a saved choice, and says so. */
function wireNote(preset) {
  var vars = { wire: preset.wire === "openai" ? t("ui.next.model.wire.openai") : t("ui.next.model.wire.anthropic") };
  if (preset.wireSource === "saved") return t("ui.next.model.wireSaved", vars);
  if (preset.wireSource === "environment") return t("ui.next.model.wireEnvironment", vars);
  return preset.wireSource === "default" ? t("ui.next.model.wireDefault", vars) : "";
}

/** The native text suggestions match what's typed. A separate select always contains every ID. */
function modelPicker(label, input, listId) {
  var list = el("datalist"); list.id = listId;
  var row = el("div", "model-picker"), menu = el("select"), title = t("ui.next.model.browse");
  menu.setAttribute("aria-label", title);
  input.setAttribute("list", list.id);
  row.appendChild(label); row.appendChild(menu); row.appendChild(list);
  menu.addEventListener("change", function () {
    if (!menu.value) return;
    var id = menu.value; menu.value = "";
    if (input.value === id) return;
    input.value = id;
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  return { row: row, fill: function (preset) {
    list.replaceChildren(); menu.replaceChildren();
    var prompt = el("option", "", title); prompt.value = ""; prompt.disabled = true; menu.appendChild(prompt);
    var ids = preset && preset.models || [];
    menu.hidden = !ids.length;
    ids.forEach(function (id) {
      var price = "";
      if (preset.name === "minimax") {
        if (["MiniMax-M4", "MiniMax-M3.1-Flash", "DeepSeek-Flash"].includes(id)) price = t("ui.next.model.plan");
        if (id === "MiniMax-M4-Highspeed") price = t("ui.next.model.metered");
      }
      var item = el("option", "", id + (price ? " · " + price : ""));
      item.value = id; menu.appendChild(item);
      var match = el("option"); match.value = id; if (price) match.label = price;
      list.appendChild(match);
    });
    menu.value = "";
  }};
}

function modelForm() {
  var config = model.config, presets = config.presets || [], saved = config.config || {}, search = (config.search || {}).providers || [];
  var box = el("section", "setting"), head = el("div", "setting-head"), left = el("div", "setting-head-left");
  var admin = settings.me && settings.me.role === "admin", effective = config.effective || {};
  box.dataset.ownState = "1";
  left.appendChild(el("h2", "group", t("ui.next.model.title")));
  var statusChip = el("span", "chip", t(effective.configured ? "ui.next.model.statusReady" : "ui.next.model.statusMissing"));
  statusChip.classList.add(effective.configured ? "done" : "need");
  left.appendChild(statusChip); head.appendChild(left); box.appendChild(head);
  var running = effective.customModelSlot ? Object.assign({}, effective, { label: effective.label + " / " + effective.customModelSlot }) : effective;
  box.appendChild(el("p", "why", effective.configured ? t("ui.next.model.now", running) : t("ui.next.model.notConfigured")));
  if (!admin) { box.appendChild(el("p", "why", t("ui.next.set.adminOnly"))); return box; }
  if (effective.compactAtTokens) box.appendChild(el("p", "why", t("ui.next.model.budget", {
    window: effective.contextWindow || t("ui.next.model.unknownWindow"), output: effective.maxTokens, tokens: effective.compactAtTokens, entries: effective.maxEntries
  })));
  if (effective.locked && effective.locked.length) box.appendChild(el("p", "why", t("ui.next.model.locked", { keys: effective.locked.join(", ") })));

  var chosen = saved.provider || effective.provider || "", searchWas = (search.filter(function (row) { return row.keyPresent; })[0] || {}).name || "";
  var overridesProvider = saved.modelOverridesProvider || saved.provider;
  if (chosen === "compatible") chosen = "custom";
  if (overridesProvider === "compatible") overridesProvider = "custom";
  var defaults = config.modelDefaults || { vision: "auto", summaryModel: null, userAgent: null };
  var byProvider = config.providerSettings || {};
  var custom = presets.filter(function (row) { return row.name === "custom"; })[0] || {}, wireWhy = el("p", "why", wireNote(custom));
  var customSlots = config.customModelSlots || [{ name: "default", model: saved.model, baseUrl: saved.baseUrl, wire: saved.wire || custom.wire,
    wireSource: custom.wireSource, keyPresent: custom.keyPresent, keySource: custom.keySource }];
  var defaultSlotName = saved.customModelSlot || "default";
  var presetOf = function (id) { return presets.find(function (row) { return row.name === id; }) || {}; };
  var slotOf = function (id) { return customSlots.find(function (row) { return row.name === id; }) || {}; };
  var budgetFor = function (provName, modelId) {
    var target = (modelId || "").trim() || presetOf(provName).defaultModel;
    return (config.modelBudgets || []).find(function (item) { return item.provider === provName && item.model === target; }) || {};
  };

  /** Builds a clean editing draft for one provider (and custom slot) from saved per-provider overrides + global defaults. */
  var draftFor = function (provName, slotId, keepSearch) {
    var isCustom = provName === "custom", activeSlot = isCustom ? (slotId !== undefined ? slotId : defaultSlotName) : defaultSlotName;
    var settingsKey = isCustom ? (activeSlot ? "custom:" + activeSlot : "") : provName;
    var hasOwn = !!(settingsKey && Object.hasOwn(byProvider, settingsKey));
    var own = hasOwn ? byProvider[settingsKey] : {};
    var isLegacyActive = !hasOwn && (isCustom
      ? (chosen === "custom" && activeSlot === defaultSlotName)
      : (provName === overridesProvider));
    var cfgSettings = config.settings || {};
    var opts = { auth: "bearer", contextWindow: "", compactAtTokens: "", maxTokens: "", promptCaching: false, adaptiveThinking: false, effort: false, allowWorkers: false };
    var modelId = "", baseUrl = "", wireVal = "anthropic", relaxedVal = false, visionVal = defaults.vision || "auto";
    var summaryVal = own.summaryModel !== undefined ? own.summaryModel : (isLegacyActive && cfgSettings.summaryModel ? cfgSettings.summaryModel : (defaults.summaryModel || ""));
    var uaVal = own.userAgent !== undefined ? own.userAgent : (isLegacyActive && cfgSettings.userAgent ? cfgSettings.userAgent : (defaults.userAgent || ""));

    if (isCustom) {
      var selected = slotOf(activeSlot);
      modelId = selected.model || ""; baseUrl = selected.baseUrl || "";
      wireVal = selected.wire || (activeSlot === "default" ? (saved.wire || custom.wire) : "") || "anthropic";
      relaxedVal = !!selected.nonStrictTools;
      visionVal = activeSlot === "default"
        ? (own.vision !== undefined ? own.vision : (isLegacyActive && cfgSettings.vision ? cfgSettings.vision : (defaults.vision || "auto")))
        : (selected.vision ? "on" : "off");
      opts.auth = selected.auth || "bearer";
      ["contextWindow", "compactAtTokens", "maxTokens"].forEach(function (k) { opts[k] = selected[k] !== undefined && selected[k] !== null ? String(selected[k]) : ""; });
      ["promptCaching", "adaptiveThinking", "effort", "allowWorkers"].forEach(function (k) { opts[k] = !!selected[k]; });
    } else {
      modelId = own.model !== undefined ? own.model : (provName === overridesProvider ? saved.model || "" : "");
      visionVal = own.vision !== undefined ? own.vision : (isLegacyActive && cfgSettings.vision ? cfgSettings.vision : (defaults.vision || "auto"));
      var budget = budgetFor(provName, modelId);
      ["contextWindow", "compactAtTokens", "maxTokens"].forEach(function (k) { opts[k] = budget[k] !== undefined && budget[k] !== null ? String(budget[k]) : ""; });
    }
    return {
      provider: provName, customModelSlot: activeSlot, slotName: "",
      model: modelId, baseUrl: baseUrl, wire: wireVal, key: "", relaxed: relaxedVal,
      vision: visionVal, summaryModel: summaryVal, userAgent: uaVal, userAgentWas: uaVal,
      searchProvider: keepSearch ? keepSearch.searchProvider : searchWas,
      searchKey: keepSearch ? keepSearch.searchKey : "",
      options: opts,
    };
  };

  var validDraft = model.draft && presets.some(function (row) { return row.name === model.draft.provider; });
  var draft = validDraft ? model.draft : (model.draft = draftFor(chosen || (presets[0] ? presets[0].name : ""), defaultSlotName));

  var provider = selectOf(presets.map(function (preset) { return [preset.name, preset.label + " · " + preset.model + " · " + modelKeySource(preset, config.desktop)]; }), draft.provider);
  var name = el("input"), address = el("input"), key = el("input"), keyNote = el("p", "why"), summary = el("input"), searchKey = el("input");
  var userAgent = el("input"); userAgent.id = "set-user-agent"; userAgent.spellcheck = false; userAgent.maxLength = 200;
  var slot = selectOf(customSlots.map(function (row) { return [row.name, row.name]; }).concat([["", t("ui.next.model.addCustomSlot")]]), draft.customModelSlot);
  var slotName = el("input"); slotName.id = "set-custom-slot-name"; slotName.maxLength = 64; slot.id = "set-custom-slot";
  var slotLabel = labelled(t("ui.next.model.customSlot"), slot), slotNameLabel = labelled(t("ui.next.model.customSlotName"), slotName);
  var slotHint = el("p", "why", t("ui.next.model.customSlotHint"));
  var wire = selectOf([["anthropic", t("ui.next.model.wire.anthropic")], ["openai", t("ui.next.model.wire.openai")]], draft.wire || "anthropic");
  var vision = selectOf([["auto", t("ui.next.model.vision.auto")], ["on", t("ui.next.model.vision.on")], ["off", t("ui.next.model.vision.off")]], draft.vision || "auto");
  var searchProvider = selectOf([["", t("ui.next.model.noSearch")]].concat(search.map(function (row) { return [row.name, row.name]; })), draft.searchProvider);
  key.type = "password"; searchKey.type = "password"; key.autocomplete = "off"; searchKey.autocomplete = "off";
  var relaxed = el("input"); relaxed.type = "checkbox";
  var relaxedLabel = labelled(t("ui.next.model.nonStrictTools"), relaxed);
  [name, address, wire].forEach(function (control) {
    control.addEventListener("input", function () { relaxed.checked = false; if (model.draft) model.draft.relaxed = false; });
  });
  // The Base URL's shape for each protocol (INV-2967): Anthropic stops before /v1 (a trailing one is dropped), OpenAI ends in it.
  var addressWhy = el("p", "why"), showAddressRule = function () {
    var openai = wire.value === "openai";
    address.placeholder = t(openai ? "ui.next.model.baseUrl.example.openai" : "ui.next.model.baseUrl.example.anthropic");
    addressWhy.textContent = t(openai ? "ui.next.model.baseUrl.openai" : "ui.next.model.baseUrl.anthropic");
  };
  wire.addEventListener("change", function () { relaxedLabel.hidden = wire.value !== "openai"; showAddressRule(); });
  var advanced = el("details", "fold model-options"), fields = {}, labels = {}, removeSlot = el("button", "act", t("ui.next.model.removeSlot"));
  advanced.appendChild(el("summary", "", t("ui.next.model.endpointOptions")));
  ["auth", "contextWindow", "compactAtTokens", "maxTokens", "promptCaching", "adaptiveThinking", "effort", "allowWorkers"].forEach(function (k) {
    var field = k === "auth" ? selectOf([["bearer", t("ui.next.model.bearer")], ["x-api-key", "x-api-key"]], draft.options.auth || "bearer") : el("input");
    if (k !== "auth") field.type = k === "contextWindow" || k === "compactAtTokens" || k === "maxTokens" ? "number" : "checkbox";
    if (field.type === "number") field.min = k === "compactAtTokens" ? "20000" : "1"; // MIN_COMPACT_AT_TOKENS (config-custom-models.ts)
    fields[k] = field;
    labels[k] = labelled(t("ui.next.model.option." + k), field);
    advanced.appendChild(labels[k]);
  });
  removeSlot.addEventListener("click", function () {
    if (!slot.value || slot.value === "default" || !window.confirm(t("ui.next.model.confirmDelete", { name: slot.value }))) return;
    var delRev = model.draftRev || 0;
    postJson("/api/config", { deleteCustomModelSlot: slot.value }).then(function () { if (typeof agentConfig !== "undefined") agentConfigForget(); loadModel({ force: true, resetMainAt: delRev }); }, failed);
  });
  advanced.appendChild(el("p", "why", t("ui.next.model.limitsHint")));
  var refreshList = el("button", "act", t("ui.next.model.refresh")), hint = el("p", "model-directory-note", t("ui.next.model.directory"));
  hint.setAttribute("role", "status");
  var picker = modelPicker(labelled(t("ui.next.model.name"), name), name, "model-names");
  var summaryPicker = modelPicker(labelled(t("ui.next.model.summary"), summary), summary, "summary-model-names");
  var currentProvider = function () { return provider.value || (model.draft && model.draft.provider) || chosen || ""; };
  var currentSlot = function () { return slot.value !== "" || (model.draft && model.draft.customModelSlot === "") ? slot.value : (model.draft ? model.draft.customModelSlot : defaultSlotName); };
  var showNames = function () { var p = presetOf(currentProvider()); picker.fill(p); summaryPicker.fill(p); };
  var applyDraft = function (d) {
    provider.value = d.provider; slot.value = d.customModelSlot; slotName.value = d.slotName || "";
    name.value = d.model || ""; address.value = d.baseUrl || ""; wire.value = d.wire || "anthropic";
    key.value = d.key || ""; relaxed.checked = !!d.relaxed;
    vision.value = d.vision || "auto"; summary.value = d.summaryModel || "";
    userAgent.value = d.userAgent || "";
    searchProvider.value = d.searchProvider || ""; searchKey.value = d.searchKey || "";
    Object.keys(fields).forEach(function (k) {
      var field = fields[k];
      if (field.type === "checkbox") field.checked = !!d.options[k];
      else field.value = d.options[k] !== undefined && d.options[k] !== null ? String(d.options[k]) : (k === "auth" ? "bearer" : "");
    });
  };
  var syncDraft = function () {
    if (!model.draft) return;
    model.draft.provider = currentProvider();
    model.draft.customModelSlot = slot.value;
    model.draft.slotName = slotName.value;
    model.draft.model = name.value;
    model.draft.baseUrl = address.value;
    model.draft.wire = wire.value;
    model.draft.key = key.value;
    model.draft.relaxed = !!relaxed.checked;
    model.draft.vision = vision.value;
    model.draft.summaryModel = summary.value;
    model.draft.userAgent = userAgent.value;
    model.draft.searchProvider = searchProvider.value;
    model.draft.searchKey = searchKey.value;
    Object.keys(fields).forEach(function (k) {
      var field = fields[k];
      model.draft.options[k] = field.type === "checkbox" ? !!field.checked : field.value;
    });
  };
  var fillBudget = function () {
    var prov = currentProvider();
    if (prov === "custom") return;
    var row = budgetFor(prov, name.value);
    ["contextWindow", "compactAtTokens", "maxTokens"].forEach(function (k) {
      var v = row[k] !== undefined && row[k] !== null ? String(row[k]) : "";
      fields[k].value = v;
      if (model.draft) model.draft.options[k] = v;
    });
  };
  name.addEventListener("input", function () { fillBudget(); model.draftRev = (model.draftRev || 0) + 1; model.draftDirty = true; syncDraft(); });

  refreshList.addEventListener("click", function () {
    var target = currentProvider();
    model.refreshing = true; refreshList.disabled = true;
    var request = target === "minimax" ? postJson("/api/config/models/minimax", {}, undefined, { keepEdits: true }) : getJson("/api/config?refreshModels=1");
    request.then(function (got) {
      var incoming = (got && got.models) || {};
      model.refreshedModels = model.refreshedModels || {};
      Object.keys(incoming).forEach(function (k) { if (incoming[k]) model.refreshedModels[k] = incoming[k]; });
      var applyModels = function (list) { (list || []).forEach(function (row) { if (incoming[row.name]) row.models = incoming[row.name]; }); };
      applyModels(presets);
      if (model.config && model.config.presets && model.config.presets !== presets) applyModels(model.config.presets);
      if (typeof agentConfig !== "undefined") agentConfigForget();
      var text = t(got.official ? "ui.next.model.official" : got.refreshed && incoming[target] ? "ui.next.model.refreshed" : "ui.next.model.noRefresh");
      model.refreshHint = { provider: target, text: text };
      showNames();
      if (currentProvider() === target) hint.textContent = text;
    }).catch(function () {
      var text = t("ui.next.model.noRefresh");
      model.refreshHint = { provider: target, text: text };
      if (currentProvider() === target) hint.textContent = text;
    }).finally(function () {
      model.refreshing = false; refreshList.disabled = false;
      if (typeof next !== "undefined" && next.view === "settings" && typeof render === "function") render();
    });
  });

  var addressLabel = labelled(t("ui.next.model.baseUrl"), address), wireLabel = labelled(t("ui.next.model.wire"), wire);
  var follow = function () {
    var prov = currentProvider(), activeSlot = currentSlot();
    var preset = presetOf(prov), isCustom = prov === "custom";
    addressLabel.hidden = addressWhy.hidden = wireLabel.hidden = slotLabel.hidden = slotHint.hidden = !isCustom;
    showAddressRule();
    relaxedLabel.hidden = !isCustom || wire.value !== "openai";
    slotNameLabel.hidden = !isCustom || activeSlot !== "";
    var named = isCustom && activeSlot !== "default";
    Object.keys(labels).forEach(function (k) { labels[k].hidden = !named && fields[k].type !== "number"; });
    refreshList.hidden = hint.hidden = isCustom;
    refreshList.disabled = !!model.refreshing;
    hint.textContent = model.refreshHint && model.refreshHint.provider === prov
      ? model.refreshHint.text
      : t(prov === "minimax" ? "ui.next.model.chinaDirectory" : "ui.next.model.directory");
    removeSlot.hidden = !named || !activeSlot || ((saved.provider === "custom" || saved.provider === "compatible") && activeSlot === saved.customModelSlot);
    wireWhy.hidden = !isCustom || !activeSlot;
    if (isCustom) { preset = slotOf(activeSlot); wireWhy.textContent = wireNote(preset); }
    name.placeholder = preset.defaultModel || preset.model || "";
    userAgent.placeholder = defaults.userAgent || (config.settings || {}).userAgentDefault || "";
    keyNote.textContent = preset.keyPresent ? modelKeySource(preset, config.desktop) : t(isCustom ? "ui.next.model.customKey" : "ui.next.model.keyMissing");
    showNames();
  };

  provider.addEventListener("change", function () {
    var target = provider.value;
    var nextSlot = target === "custom" ? (slot.value || defaultSlotName) : defaultSlotName;
    model.draft = draftFor(target, nextSlot, model.draft);
    model.draftRev = (model.draftRev || 0) + 1; model.draftDirty = true;
    applyDraft(model.draft);
    follow();
  });
  slot.addEventListener("change", function () {
    model.draft = draftFor("custom", slot.value, model.draft);
    model.draftRev = (model.draftRev || 0) + 1; model.draftDirty = true;
    applyDraft(model.draft);
    follow(); note.textContent = ""; model.test = "";
    if (!slot.value) slotName.focus();
  });

  applyDraft(draft);
  follow();
  // Named, because the first-run acceptance drives these four through the window (scripts/onboarding-e2e.mjs).
  provider.id = "set-provider"; key.id = "set-key";
  var form = function () {
    var prov = currentProvider(), activeSlot = slot.value;
    var options = prov === "custom" ? { nonStrictTools: wire.value === "openai" && relaxed.checked } : {};
    Object.keys(fields).forEach(function (k) {
      var field = fields[k];
      if (field.type !== "number" && (prov !== "custom" || activeSlot === "default")) return;
      options[k] = field.type === "checkbox" ? field.checked : field.type === "number" ? (field.value === "" ? null : Number(field.value)) : field.value;
    });
    return {
      options: options, provider: prov, model: name.value, baseUrl: address.value, wire: wire.value, key: key.value,
      vision: vision.value, summaryModel: summary.value, searchProvider: searchProvider.value,
      searchKey: searchKey.value, searchWas: searchWas,
      userAgent: userAgent.value, userAgentWas: model.draft ? model.draft.userAgentWas : ((config.settings || {}).userAgent || ""),
      customModelSlot: activeSlot || slotName.value.trim(), createCustomModelSlot: !activeSlot,
    };
  };
  var choice = el("div", "model-action");
  choice.appendChild(picker.row); choice.appendChild(refreshList);
  var modelGrid = el("div", "settings-grid-2");
  modelGrid.appendChild(labelled(t("ui.next.model.vision"), vision));
  modelGrid.appendChild(summaryPicker.row);
  modelGrid.appendChild(labelled(t("ui.next.model.search"), searchProvider));
  modelGrid.appendChild(labelled(t("ui.next.model.searchKey"), searchKey));
  [labelled(t("ui.next.config.provider"), provider), el("p", "why", t("ui.next.model.providerSavedNote")),
    slotLabel, slotNameLabel, slotHint, removeSlot, choice, hint, advanced,
    addressLabel, addressWhy, wireLabel, wireWhy, relaxedLabel, labelled(t("ui.next.model.key"), key), keyNote,
    modelGrid, labelled(t("ui.next.model.userAgent"), userAgent), el("p", "why", t("ui.next.model.userAgentNote"))].forEach(function (node) { box.appendChild(node); });
  var acts = el("div", "acts"), save = el("button", "act-primary", t("ui.next.settings.save")), test = el("button", "act", t("ui.next.model.test"));
  var revision = 0;
  var edited = function (event) {
    revision++; model.test = ""; note.textContent = "";
    if (!event || (event.target !== provider && event.target !== slot)) {
      model.draftRev = (model.draftRev || 0) + 1; model.draftDirty = true;
      syncDraft();
    }
  };
  box.addEventListener("input", edited);
  box.addEventListener("change", edited);
  save.addEventListener("click", function () {
    if (Object.values(fields).some(function (field) { return field.type === "number" && field.reportValidity && !field.reportValidity(); })) { advanced.open = true; return; }
    revision++; syncDraft();
    var savedRev = model.draftRev || 0;
    var prov = currentProvider();
    if (prov === "custom" && !slot.value && !slotName.value.trim()) { toast(t("ui.next.model.customSlotNameRequired")); slotName.focus(); return; }
    if (searchKey.value.trim() && !searchProvider.value) { toast(t("ui.next.model.searchNeedsProvider")); searchProvider.focus(); return; }
    save.disabled = true;
    // Getting started reads /api/setup, which only refresh() reads again: without it the list kept asking for a model (INV-2323).
    postJson("/api/config", modelBody(form(), overridesProvider)).then(function (got) {
      model.note = got.applied && !got.restartNeeded && !got.recreateNeeded && !got.locked?.length ? t("ui.next.model.applied") : got.note || t("ui.next.settings.saved2");
      model.test = ""; if (typeof agentConfig !== "undefined") agentConfigForget(); loadModel({ force: true, resetMainAt: savedRev }); refresh(); }, function (error) {
      save.disabled = false;
      if (error.data && error.data.saved === true) { model.note = error.message; toast(error.message); loadModel({ force: true, resetMainAt: savedRev }); refresh(); return; }
      note.textContent = t("ui.next.failed", { error: error.message });
    });
  });
  test.addEventListener("click", function () {
    var at = revision, asked = form(), body = { provider: asked.provider };
    if (asked.provider === "custom" && !asked.customModelSlot) { toast(t("ui.next.model.customSlotNameRequired")); slotName.focus(); return; }
    if (asked.model.trim()) body.model = asked.model.trim();
    else if (asked.provider !== "custom" && presetOf(asked.provider).defaultModel) body.model = presetOf(asked.provider).defaultModel;
    if (asked.provider === "custom" && asked.baseUrl.trim()) body.baseUrl = asked.baseUrl.trim();
    if (asked.provider === "custom" && asked.wire) body.wire = asked.wire;
    if (asked.provider === "custom") {
      body.customModelSlot = asked.customModelSlot;
      Object.assign(body, asked.options);
      if (asked.options.nonStrictTools) {
        body.model = asked.model.trim() || null;
        body.baseUrl = asked.baseUrl.trim() || null;
      }
      if (asked.createCustomModelSlot) body.createCustomModelSlot = true;
    }
    if (asked.key.trim()) body.key = asked.key.trim();
    test.disabled = true; model.test = ""; note.textContent = t("ui.next.model.testing");
    postJson("/api/config/test", body, undefined, { keepEdits: true }).then(function (got) {
      if (at !== revision || model.testNote !== note) return;
      model.test = got.ok ? t("ui.next.model.testOk", { model: got.model || "", ms: got.latencyMs || 0 }) : t("ui.next.model.testBad", { error: got.error || "" });
    }, function (error) { if (at === revision && model.testNote === note) model.test = t("ui.next.model.testBad", { error: error.message }); }).then(function () {
      test.disabled = false;
      if (at === revision) note.textContent = model.test;
    });
  });
  var note = el("p", "note", model.test || model.note);
  note.setAttribute("role", "status");
  model.testNote = note;
  save.id = "set-save"; note.id = "set-note";
  acts.appendChild(save); acts.appendChild(test); box.appendChild(acts); box.appendChild(note);
  return box;
}

/** Shared fallback defaults inherited by every provider that has not overridden a field (INV-3358). */
function modelDefaultsBlock() {
  var config = model.config, admin = settings.me && settings.me.role === "admin";
  if (!config || !admin) return null;
  var saved = config.modelDefaults || { vision: "auto", summaryModel: null, userAgent: null };
  var draft = model.defaultsDraft || (model.defaultsDraft = { vision: saved.vision || "auto", summaryModel: saved.summaryModel || "", userAgent: saved.userAgent || "" });
  var box = el("section", "setting"), fold = el("details", "fold"), body = el("div", "fold-body model-defaults");
  box.dataset.ownState = "1";
  fold.appendChild(el("summary", "", t("ui.next.model.defaultsTitle")));
  body.appendChild(el("p", "why", t("ui.next.model.defaultsNote")));
  var vision = selectOf([["auto", t("ui.next.model.vision.auto")], ["on", t("ui.next.model.vision.on")], ["off", t("ui.next.model.vision.off")]], draft.vision);
  var summary = el("input"), ua = el("input"), save = el("button", "act", t("ui.next.settings.save"));
  summary.value = draft.summaryModel; ua.value = draft.userAgent; ua.spellcheck = false; ua.maxLength = 200;
  ua.placeholder = (config.settings || {}).userAgentDefault || "";
  var sync = function () { model.defaultsRev = (model.defaultsRev || 0) + 1; model.defaultsDirty = true; model.defaultsDraft = { vision: vision.value, summaryModel: summary.value, userAgent: ua.value }; };
  [vision, summary, ua].forEach(function (c) { c.addEventListener("input", sync); c.addEventListener("change", sync); });
  save.addEventListener("click", function () {
    save.disabled = true;
    model.defaultsDraft = { vision: vision.value, summaryModel: summary.value, userAgent: ua.value };
    var savedRev = model.defaultsRev || 0;
    postJson("/api/config", { modelDefaults: { vision: vision.value, summaryModel: summary.value.trim() || null, userAgent: ua.value.trim() || null } }).then(function () {
      toast(t("ui.next.settings.saved2")); loadModel({ force: true, resetDefaultsAt: savedRev }); refresh();
    }, function (error) {
      save.disabled = false; failed(error);
      if (error.data && error.data.saved === true) { loadModel({ force: true, resetDefaultsAt: savedRev }); refresh(); }
    });
  });
  body.appendChild(labelled(t("ui.next.model.vision"), vision));
  body.appendChild(labelled(t("ui.next.model.summary"), summary));
  body.appendChild(labelled(t("ui.next.model.userAgent"), ua));
  body.appendChild(save); fold.appendChild(body); box.appendChild(fold);
  return box;
}

/** Up to three providers to turn to when the first runs out, in order; one with no key is said to be left out. */
function sharedModelEditor(box, data, picks, fbDraft) {
  var shared = fbDraft.shared, list = el("div"), controls = el("details", "fold");
  controls.appendChild(el("summary", "", t("ui.next.model.share") + " · " + shared.length));
  controls.appendChild(el("p", "why", t("ui.next.model.shareHint")));
  var providers = (data.presets || []).filter(function (row) { return row.name !== "custom" && row.name !== "compatible"; });
  var initialSource = fbDraft.shareSource && providers.some(function (r) { return r.name === fbDraft.shareSource; }) ? fbDraft.shareSource : (providers[0] ? providers[0].name : "");
  var source = selectOf(providers.map(function (row) { return [row.name, row.label]; }), initialSource);
  var input = el("input"), picker = modelPicker(labelled(t("ui.next.config.model"), input), input, "shared-model-names");
  var add = el("button", "act", t("ui.next.model.shareAdd"));
  function fill(keepInput) {
    fbDraft.shareSource = source.value;
    var row = providers.find(function (r) { return r.name === source.value; });
    picker.fill(((model.config || {}).presets || []).find(function (r) { return r.name === source.value; }));
    input.value = keepInput && fbDraft.shareModel !== null ? fbDraft.shareModel : (row && row.model || "");
    fbDraft.shareModel = input.value;
  }
  function draw() {
    list.replaceChildren();
    controls.firstChild.textContent = t("ui.next.model.share") + " · " + shared.length;
    picks.forEach(function (pick, idx) {
      var value = fbDraft.names[idx] || pick.value || "";
      Array.from(pick.options).forEach(function (option) { if (option.value.startsWith("shared:")) option.remove(); });
      shared.forEach(function (row) { var node = el("option", "", row.provider + " · " + row.model); node.value = row.id; pick.appendChild(node); });
      pick.value = value;
    });
    shared.forEach(function (row) {
      var line = el("div", "acts"), remove = el("button", "act", t("ui.next.doors.remove"));
      line.appendChild(el("span", "", row.provider + " · " + row.model)); line.appendChild(remove);
      remove.addEventListener("click", function () {
        shared = shared.filter(function (r) { return r.id !== row.id; });
        fbDraft.shared = shared; model.fallbackRev = (model.fallbackRev || 0) + 1; model.fallbackDirty = true; draw();
      });
      list.appendChild(line);
    });
  }
  add.addEventListener("click", function () {
    var name = input.value.trim(), id = "shared:" + JSON.stringify([source.value, name]);
    if (!name || !source.value || shared.some(function (row) { return row.id === id; })) return;
    shared.push({ id: id, provider: source.value, model: name }); fbDraft.shared = shared; model.fallbackRev = (model.fallbackRev || 0) + 1; model.fallbackDirty = true; draw();
  });
  source.addEventListener("change", function () { model.fallbackRev = (model.fallbackRev || 0) + 1; model.fallbackDirty = true; fill(false); });
  input.addEventListener("input", function () { model.fallbackRev = (model.fallbackRev || 0) + 1; model.fallbackDirty = true; fbDraft.shareModel = input.value; });
  controls.appendChild(list); controls.appendChild(labelled(t("ui.next.config.provider"), source));
  var choice = el("div", "model-action");
  choice.appendChild(picker.row); choice.appendChild(add);
  controls.appendChild(choice); box.appendChild(controls); fill(true); draw();
  return function () { return shared.map(function (row) { return row.id; }); };
}

function fallbackBlock() {
  if (!model.fallbacks) return null;
  var box = el("section", "setting"), head = el("div", "setting-head"), left = el("div", "setting-head-left");
  var data = model.fallbacks, picks = [], save = el("button", "act-primary", t("ui.next.settings.save"));
  box.dataset.ownState = "1";
  var fbDraft = model.fallbackDraft || (model.fallbackDraft = {
    names: [(data.names || [])[0] || "", (data.names || [])[1] || "", (data.names || [])[2] || ""],
    shared: (data.sharedModels || []).slice(), shareSource: "", shareModel: null,
  });
  var activeFb = fbDraft.names.filter(Boolean).length;
  left.appendChild(el("h2", "group", t("ui.next.model.fallbacks")));
  left.appendChild(el("span", "chip", t("ui.next.model.fallbackCount", { n: activeFb })));
  head.appendChild(left); box.appendChild(head);
  box.appendChild(el("p", "why", t("ui.next.model.fallbacksNote")));
  [0, 1, 2].forEach(function (index) {
    var rows = [["", t("ui.next.model.noFallback")]].concat((data.presets || []).map(function (preset) {
      return [preset.name, preset.label + " · " + preset.model + " · " + modelKeySource(preset, model.config && model.config.desktop)];
    }));
    fbDraft.shared.forEach(function (row) { rows.push([row.id, row.provider + " · " + row.model]); });
    var pick = selectOf(rows, fbDraft.names[index] || "");
    pick.addEventListener("change", function () { fbDraft.names[index] = pick.value; model.fallbackRev = (model.fallbackRev || 0) + 1; model.fallbackDirty = true; });
    picks.push(pick); box.appendChild(labelled(t("ui.next.model.fallbackN", { n: index + 1 }), pick));
  });
  var shared = sharedModelEditor(box, data, picks, fbDraft);
  (data.lastDay || []).forEach(function (row) {
    box.appendChild(fact(t("ui.next.model.stoodIn", { provider: row.provider, for: row.standingInFor }), t("ui.next.model.rounds", { n: row.rounds })));
  });
  save.addEventListener("click", function () {
    var savedRev = model.fallbackRev || 0;
    // The save answers with the list of stand-ins; of two saves on their way at once neither answer is the list, so it is read again.
    var slot = slotIn(model, "fallbackSlot");
    writeLatest(slot, postJson("/api/provider/fallbacks", { sharedModels: shared(), names: picks.map(function (pick) { return pick.value; }).filter(Boolean) }), {
      whole: function (got) { model.fallbacks = got; },
      again: function () { readLatest(slot, "/api/provider/fallbacks", function (got) { model.fallbacks = got; render(); }, function (error) { failed(error); render(); }); },
      done: function () {
        agentConfigForget(); modelReadiness.agent = "";
        if ((model.fallbackRev || 0) === savedRev) { model.fallbackDraft = null; model.fallbackDirty = false; }
        toast(t("ui.next.settings.saved2")); render();
      }, failed: failed });
  });
  var actions = el("div", "acts"); actions.appendChild(save); box.appendChild(actions);
  return box;
}

/** Accounts that ran out and are waiting for their allowance to come back, each with a way to try now. */
function restsBlock() {
  var rests = (model.rests && model.rests.rests) || [];
  if (!rests.length) return null;
  var box = el("section", "setting");
  box.appendChild(el("h2", "group", t("ui.next.model.resting")));
  rests.forEach(function (rest) {
    var line = el("div", "fact"), retry = el("button", "act", t("ui.next.model.retryNow"));
    line.appendChild(el("span", "", rest.label + " · " + t("ui.next.model.until", { when: new Date(rest.until).toLocaleString() }) + (rest.reason ? " · " + rest.reason : "")));
    retry.addEventListener("click", function () { postJson("/api/provider/rests/retry", { account: rest.account }).then(loadModel, failed); });
    line.appendChild(retry); box.appendChild(line);
  });
  if (model.rests.quota) box.appendChild(el("p", "why", model.rests.quota));
  return box;
}

/**
 * The rules every agent is given, which an admin may reword. One that the product has since updated
 * underneath an edited copy says so, and offers both ways out.
 */
function rulesBlock() {
  if (!model.parts || !model.parts.length) return null;
  var box = el("section", "setting"), head = el("div", "setting-head"), left = el("div", "setting-head-left"), zh = "{{@locale}}" === "zh";
  left.appendChild(el("h2", "group", t("ui.next.model.rules")));
  left.appendChild(el("span", "chip", t("ui.next.model.ruleCount", { n: model.parts.length })));
  head.appendChild(left); box.appendChild(head);
  box.appendChild(el("p", "why", t("ui.next.model.rulesNote")));
  model.parts.forEach(function (part) {
    var fold = el("details", "fold"), body = el("div", "fold-body"), text = el("textarea"), acts = el("div", "acts"), save = el("button", "act", t("ui.next.settings.save"));
    var decide = function (decision, extra) {
      postJson("/api/prompt-parts", Object.assign({ key: part.key, decision: decision }, extra || {})).then(function () { toast(t("ui.next.settings.saved2")); loadModel(); }, failed);
    };
    fold.appendChild(el("summary", "", ((zh && part.titleZh) || part.title) + (part.status === "default" ? "" : " · " + t("ui.next.model.rule." + part.status))));
    body.appendChild(el("p", "why", (zh && part.aboutZh) || part.about || ""));
    // The service returns the shipped default and the operator's override separately.
    text.rows = 10; text.value = part.override?.text ?? part.text;
    text.dataset.editKey = "rule:" + part.key + ":" + part.defaultHash + ":" + part.status;
    save.addEventListener("click", function () { decide("edit", { text: text.value }); });
    acts.appendChild(save);
    if (part.status === "overridden" || part.status === "default-updated") {
      var back = el("button", "act", t(part.status === "overridden" ? "ui.next.model.rule.toDefault" : "ui.next.model.rule.takeNew"));
      back.addEventListener("click", function () { decide("default"); });
      acts.appendChild(back);
    }
    if (part.status === "default-updated") {
      body.appendChild(el("pre", "raw", part.text));
      var keep = el("button", "act", t("ui.next.model.rule.keepMine"));
      keep.addEventListener("click", function () { decide("keep"); });
      acts.appendChild(keep);
    }
    body.appendChild(text); body.appendChild(acts); fold.appendChild(body); box.appendChild(fold);
  });
  return box;
}

/** The small model that makes yes-or-no judgements for the host, point by point: off, watching only, or deciding. */
function judgeBlock() {
  if (!model.jev) return null;
  var box = el("section", "setting"), head = el("div", "setting-head"), left = el("div", "setting-head-left");
  var key = el("input"), keep = el("button", "act", t("ui.next.settings.save")), row = el("div", "model-key-row");
  left.appendChild(el("h2", "group", t("ui.next.model.judge")));
  var kChip = el("span", "chip", t(model.jev.keyPresent ? "ui.next.model.keySet" : "ui.next.model.keyMissing"));
  kChip.classList.add(model.jev.keyPresent ? "done" : "need");
  left.appendChild(kChip); head.appendChild(left); box.appendChild(head);
  box.appendChild(el("p", "why", t("ui.next.model.judgeNote") + " " + t(model.jev.keyPresent ? "ui.next.model.keySet" : "ui.next.model.keyMissing")));
  (model.jev.points || []).forEach(function (point) {
    var pick = selectOf((point.modes || []).map(function (mode) { return [mode, t("ui.next.model.judge." + mode)]; }), point.mode), change = {};
    pick.addEventListener("change", function () {
      change[point.point] = pick.value;
      writeLatest(slotIn(model, "read:jev"), postJson("/api/jev", { points: change }), {
        whole: function (got) { model.jev = got; }, again: readJudge, done: function () { toast(t("ui.next.settings.saved2")); }, failed: function (error) { failed(error); readJudge(); } });
    });
    box.appendChild(labelled(point.label, pick));
  });
  key.type = "password"; key.autocomplete = "off"; key.placeholder = t("ui.next.model.key");
  keep.addEventListener("click", function () {
    if (!key.value.trim()) { key.focus(); return; }
    writeLatest(slotIn(model, "read:jev"), postJson("/api/jev", { key: key.value.trim() }), {
      whole: function (got) { model.jev = got; }, again: readJudge, done: function () { key.value = ""; toast(t("ui.next.settings.saved2")); render(); }, failed: failed });
  });
  row.appendChild(key); row.appendChild(keep); box.appendChild(row);
  return box;
}

function renderModelPane(view) {
  if (model.config === null) { view.appendChild(el("p", "empty", t("ui.next.auto.reading"))); if (!model.loading) loadModel(); return; }
  if (model.error) { view.appendChild(el("p", "setting-error", model.error)); return; }
  var admin = typeof settings !== "undefined" && settings.me && settings.me.role === "admin";
  var rests = typeof restsBlock === "function" ? restsBlock() : null;
  if (rests) view.appendChild(rests);
  if (!admin) {
    view.appendChild(modelForm());
    return;
  }
  var active = model.tab || "provider";
  var restingCount = model.rests && Array.isArray(model.rests.rests) ? model.rests.rests.length : 0;
  var tabs = el("div", "settings-subtabs");
  [
    ["provider", t("ui.next.model.tab.provider"), 0],
    ["fallbacks", t("ui.next.model.tab.fallbacks"), restingCount],
    ["advanced", t("ui.next.model.tab.advanced"), 0],
  ].forEach(function (entry) {
    var btn = el("button", "seg", entry[1]);
    btn.dataset.modelTab = entry[0];
    btn.setAttribute("aria-pressed", String(active === entry[0]));
    if (entry[2] > 0) btn.appendChild(el("span", "subtab-badge", String(entry[2])));
    btn.addEventListener("click", function () { model.tab = entry[0]; render(); });
    tabs.appendChild(btn);
  });
  view.appendChild(tabs);
  var errs = model.auxErrors || {};
  if (active === "provider") {
    [modelForm(), typeof modelDefaultsBlock === "function" ? modelDefaultsBlock() : null].forEach(function (b) { if (b) view.appendChild(b); });
    if (typeof renderLongWork === "function") renderLongWork(view);
  } else if (active === "fallbacks") {
    if (errs.fallbacks) view.appendChild(el("p", "setting-error", t("ui.next.model.auxFailed", { part: t("ui.next.model.fallbacks"), error: errs.fallbacks })));
    var fb = typeof fallbackBlock === "function" ? fallbackBlock() : null;
    if (fb) view.appendChild(fb);
    else if (!errs.fallbacks) view.appendChild(el("p", "empty", t("ui.next.model.noFallbacks")));
    if (!rests) {
      var noRest = el("section", "setting");
      noRest.appendChild(el("h2", "group", t("ui.next.model.resting")));
      noRest.appendChild(el("p", "empty", t("ui.next.model.noResting")));
      view.appendChild(noRest);
    }
  } else {
    var rb = typeof rulesBlock === "function" ? rulesBlock() : null;
    var jb = typeof judgeBlock === "function" ? judgeBlock() : null;
    if (errs.parts) view.appendChild(el("p", "setting-error", t("ui.next.model.auxFailed", { part: t("ui.next.model.rules"), error: errs.parts })));
    if (errs.jev) view.appendChild(el("p", "setting-error", t("ui.next.model.auxFailed", { part: t("ui.next.model.judge"), error: errs.jev })));
    if (rb) view.appendChild(rb);
    if (jb) view.appendChild(jb);
    if (!rb && !jb && !errs.parts && !errs.jev) view.appendChild(el("p", "empty", t("ui.next.model.noAdvanced")));
  }
}
`;
