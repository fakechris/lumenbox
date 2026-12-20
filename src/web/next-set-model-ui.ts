/**
 * The model the installation runs on, on the rebuilt page (INV-1825): the provider and its key, the
 * model, what sees pictures and what summarises, the key for web search, the providers to fall back
 * to, and which accounts are resting after running out. An admin's to change; a key is typed, saved
 * and never shown again.
 */
export const NEXT_SET_MODEL_JS = `
var model = { config: null, error: "", fallbacks: null, rests: null, note: "", test: "", testNote: null, parts: null, jev: null };

function loadModel() {
  refreshModelReadiness();
  getJson("/api/config").then(function (got) { model.config = got; model.error = ""; }, function (error) { model.error = error.message; model.config = model.config || {}; })
    .then(function () { if (next.view === "settings") render(); });
  // An admin's to read: for anybody else these two simply are not shown.
  getJson("/api/provider/fallbacks").then(function (got) { model.fallbacks = got; if (next.view === "settings") render(); }, function () { model.fallbacks = null; });
  getJson("/api/provider/rests").then(function (got) { model.rests = got; if (next.view === "settings") render(); }, function () { model.rests = null; });
  getJson("/api/prompt-parts").then(function (got) { model.parts = got.parts || []; if (next.view === "settings") render(); }, function () { model.parts = null; });
  getJson("/api/jev").then(function (got) { model.jev = got; if (next.view === "settings") render(); }, function () { model.jev = null; });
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
  var box = el("section", "setting"), admin = settings.me && settings.me.role === "admin", effective = config.effective || {};
  box.appendChild(el("h2", "group", t("ui.next.model.title")));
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
  var provider = selectOf(presets.map(function (preset) { return [preset.name, preset.label + " · " + preset.model + " · " + modelKeySource(preset, config.desktop)]; }), chosen);
  var name = el("input"), address = el("input"), key = el("input"), keyNote = el("p", "why"), summary = el("input"), searchKey = el("input");
  var userAgent = el("input"); userAgent.id = "set-user-agent"; userAgent.spellcheck = false; userAgent.maxLength = 200;
  userAgent.value = (config.settings || {}).userAgent || ""; userAgent.placeholder = (config.settings || {}).userAgentDefault || "";
  // The protocol the custom provider runs on now, not the live model's: a preset's own protocol says nothing about the custom one (INV-2963).
  var custom = presets.filter(function (row) { return row.name === "custom"; })[0] || {}, wireWhy = el("p", "why", wireNote(custom));
  var customSlots = config.customModelSlots || [{ name: "default", model: saved.model, baseUrl: saved.baseUrl, wire: saved.wire || custom.wire,
    wireSource: custom.wireSource, keyPresent: custom.keyPresent, keySource: custom.keySource }];
  var slot = selectOf(customSlots.map(function (row) { return [row.name, row.name]; }).concat([["", t("ui.next.model.addCustomSlot")]]), saved.customModelSlot || "default");
  var slotName = el("input"); slotName.id = "set-custom-slot-name"; slotName.maxLength = 64; slot.id = "set-custom-slot";
  var slotLabel = labelled(t("ui.next.model.customSlot"), slot), slotNameLabel = labelled(t("ui.next.model.customSlotName"), slotName);
  var slotHint = el("p", "why", t("ui.next.model.customSlotHint"));
  var wire = selectOf([["anthropic", t("ui.next.model.wire.anthropic")], ["openai", t("ui.next.model.wire.openai")]], saved.wire || custom.wire || "anthropic");
  var vision = selectOf([["auto", t("ui.next.model.vision.auto")], ["on", t("ui.next.model.vision.on")], ["off", t("ui.next.model.vision.off")]], (config.settings || {}).vision || "auto");
  var searchProvider = selectOf([["", t("ui.next.model.noSearch")]].concat(search.map(function (row) { return [row.name, row.name]; })), searchWas);
  name.value = chosen === overridesProvider ? saved.model || "" : ""; summary.value = (config.settings || {}).summaryModel || "";
  key.type = "password"; searchKey.type = "password"; key.autocomplete = "off"; searchKey.autocomplete = "off";
  var relaxed = el("input"); relaxed.type = "checkbox";
  var relaxedLabel = labelled(t("ui.next.model.nonStrictTools"), relaxed);
  [name, address, wire].forEach(function (control) {
    control.addEventListener("input", function () { relaxed.checked = false; });
  });
  wire.addEventListener("change", function () { relaxedLabel.hidden = wire.value !== "openai"; });
  var advanced = el("details"), fields = {}, labels = {}, removeSlot = el("button", "act", t("ui.next.model.removeSlot"));
  advanced.appendChild(el("summary", "", t("ui.next.model.endpointOptions")));
  ["auth", "contextWindow", "compactAtTokens", "maxTokens", "promptCaching", "adaptiveThinking", "effort", "allowWorkers"].forEach(function (key) {
    var field = key === "auth" ? selectOf([["bearer", t("ui.next.model.bearer")], ["x-api-key", "x-api-key"]], "bearer") : el("input");
    if (key !== "auth") field.type = key === "contextWindow" || key === "compactAtTokens" || key === "maxTokens" ? "number" : "checkbox";
    if (field.type === "number") field.min = key === "compactAtTokens" ? "20000" : "1"; // MIN_COMPACT_AT_TOKENS (config-custom-models.ts)
    fields[key] = field;
    labels[key] = labelled(t("ui.next.model.option." + key), field);
    advanced.appendChild(labels[key]);
  });
  removeSlot.addEventListener("click", function () {
    if (!slot.value || slot.value === "default" || !window.confirm(t("ui.next.model.confirmDelete", { name: slot.value }))) return;
    postJson("/api/config", { deleteCustomModelSlot: slot.value }).then(function () { if (typeof agentConfig !== "undefined") agentConfig.presets = null; loadModel(); }, failed);
  });
  var selectedSlot = function () { return customSlots.find(function (row) { return row.name === slot.value; }) || {}; };
  var fillSlot = function () {
    var selected = selectedSlot();
    relaxed.checked = !!selected.nonStrictTools;
    vision.value = slot.value === "default" ? (config.settings || {}).vision || "auto" : selected.vision ? "on" : "off";
    Object.keys(fields).forEach(function (key) {
      var field = fields[key];
      if (field.type === "checkbox") field.checked = !!selected[key];
      else field.value = selected[key] || (key === "auth" ? "bearer" : "");
    });
    name.value = selected.model || ""; address.value = selected.baseUrl || ""; wire.value = selected.wire || "anthropic"; key.value = "";
  };
  advanced.appendChild(el("p", "why", t("ui.next.model.limitsHint")));
  var refreshList = el("button", "act", t("ui.next.model.refresh")), hint = el("p", "model-directory-note", t("ui.next.model.directory"));
  hint.setAttribute("role", "status");
  var picker = modelPicker(labelled(t("ui.next.model.name"), name), name, "model-names");
  var summaryPicker = modelPicker(labelled(t("ui.next.model.summary"), summary), summary, "summary-model-names");
  var presetForName = function () { return presets.find(function (row) { return row.name === provider.value; }) || {}; };
  var showNames = function () { picker.fill(presetForName()); summaryPicker.fill(presetForName()); };
  refreshList.addEventListener("click", function () {
    var target = provider.value;
    refreshList.disabled = true;
    var request = target === "minimax" ? postJson("/api/config/models/minimax", {}, undefined, { keepEdits: true }) : getJson("/api/config?refreshModels=1");
    request.then(function (got) {
      presets.forEach(function (row) { if (got.models[row.name]) row.models = got.models[row.name]; });
      if (typeof agentConfig !== "undefined") agentConfig.presets = null;
      showNames();
      if (provider.value !== target) return;
      hint.textContent = t(got.official ? "ui.next.model.official" : got.refreshed && got.models[target] ? "ui.next.model.refreshed" : "ui.next.model.noRefresh");
    }).catch(function () { if (provider.value === target) hint.textContent = t("ui.next.model.noRefresh"); }).finally(function () { refreshList.disabled = false; });
  });
  var fillBudget = function () {
    if (provider.value === "custom") return;
    var id = (name.value || "").trim() || presetForName().defaultModel;
    var row = (config.modelBudgets || []).find(function (item) { return item.provider === provider.value && item.model === id; }) || {};
    ["contextWindow", "compactAtTokens", "maxTokens"].forEach(function (k) { fields[k].value = row[k] || ""; });
  };
  name.addEventListener("input", fillBudget);
  var addressLabel = labelled(t("ui.next.model.baseUrl"), address), wireLabel = labelled(t("ui.next.model.wire"), wire), follow = function () {
    var preset = presets.filter(function (row) { return row.name === provider.value; })[0] || {};
    var isCustom = provider.value === "custom";
    addressLabel.hidden = wireLabel.hidden = slotLabel.hidden = slotHint.hidden = !isCustom;
    relaxedLabel.hidden = !isCustom || wire.value !== "openai";
    slotNameLabel.hidden = !isCustom || slot.value !== "";
    var named = isCustom && slot.value !== "default";
    Object.keys(labels).forEach(function (k) { labels[k].hidden = !named && fields[k].type !== "number"; });
    refreshList.hidden = hint.hidden = isCustom;
    hint.textContent = t(provider.value === "minimax" ? "ui.next.model.chinaDirectory" : "ui.next.model.directory");
    removeSlot.hidden = !named || !slot.value || ((saved.provider === "custom" || saved.provider === "compatible") && slot.value === saved.customModelSlot);
    wireWhy.hidden = !isCustom || !slot.value;
    if (isCustom) { preset = selectedSlot(); wireWhy.textContent = wireNote(preset); }
    name.placeholder = preset.defaultModel || preset.model || "";
    keyNote.textContent = preset.keyPresent ? modelKeySource(preset, config.desktop) : t("ui.next.model.keyMissing");
    showNames(); fillBudget();
  };
  var previous = provider.value;
  provider.addEventListener("change", function () {
    if (previous !== provider.value + "-global" && provider.value !== previous + "-global") {
      if (provider.value === "custom") fillSlot();
      else { vision.value = (config.settings || {}).vision || "auto"; name.value = provider.value === overridesProvider ? saved.model || "" : ""; key.value = ""; }
    }
    key.value = ""; previous = provider.value;
    follow();
  });
  slot.addEventListener("change", function () {
    fillSlot(); follow(); note.textContent = ""; model.test = "";
    if (!slot.value) slotName.focus();
  });
  if (provider.value === "custom") fillSlot();
  follow();
  // Named, because the first-run acceptance drives these four through the window (scripts/onboarding-e2e.mjs).
  provider.id = "set-provider"; key.id = "set-key";
  var form = function () {
    var options = provider.value === "custom" ? { nonStrictTools: wire.value === "openai" && relaxed.checked } : {};
    Object.keys(fields).forEach(function (key) {
      var field = fields[key];
      if (field.type !== "number" && (provider.value !== "custom" || slot.value === "default")) return;
      options[key] = field.type === "checkbox" ? field.checked : field.type === "number" ? (field.value === "" ? null : Number(field.value)) : field.value;
    });
    return {
      options: options, provider: provider.value, model: name.value, baseUrl: address.value, wire: wire.value, key: key.value,
      vision: vision.value, summaryModel: summary.value, searchProvider: searchProvider.value,
      searchKey: searchKey.value, searchWas: searchWas,
      userAgent: userAgent.value, userAgentWas: (config.settings || {}).userAgent || "",
      customModelSlot: slot.value || slotName.value.trim(), createCustomModelSlot: !slot.value,
    };
  };
  [labelled(t("ui.next.config.provider"), provider), slotLabel, slotNameLabel, slotHint, removeSlot, picker.row, refreshList, hint, advanced,
    addressLabel, wireLabel, wireWhy, relaxedLabel, labelled(t("ui.next.model.key"), key), keyNote,
    labelled(t("ui.next.model.vision"), vision), summaryPicker.row, labelled(t("ui.next.model.search"), searchProvider),
    labelled(t("ui.next.model.searchKey"), searchKey), labelled(t("ui.next.model.userAgent"), userAgent), el("p", "why", t("ui.next.model.userAgentNote"))].forEach(function (node) { box.appendChild(node); });
  var acts = el("div", "acts"), save = el("button", "act-primary", t("ui.next.settings.save")), test = el("button", "act", t("ui.next.model.test"));
  var revision = 0;
  var edited = function () { revision++; model.test = ""; note.textContent = ""; };
  box.addEventListener("input", edited);
  box.addEventListener("change", edited);
  save.addEventListener("click", function () {
    if (Object.values(fields).some(function (field) { return field.type === "number" && field.reportValidity && !field.reportValidity(); })) { advanced.open = true; return; }
    revision++;
    if (provider.value === "custom" && !slot.value && !slotName.value.trim()) { toast(t("ui.next.model.customSlotNameRequired")); slotName.focus(); return; }
    if (searchKey.value.trim() && !searchProvider.value) { toast(t("ui.next.model.searchNeedsProvider")); searchProvider.focus(); return; }
    save.disabled = true;
    // Getting started reads /api/setup, which only refresh() reads again: without it the list kept asking for a model (INV-2323).
    postJson("/api/config", modelBody(form(), overridesProvider)).then(function (got) {
      model.note = got.note || t("ui.next.settings.saved2"); model.test = ""; if (typeof agentConfig !== "undefined") agentConfig.presets = null; loadModel(); refresh(); }, function (error) {
      save.disabled = false;
      if (error.data && error.data.saved === true) { failed(error); loadModel(); refresh(); return; }
      note.textContent = t("ui.next.failed", { error: error.message });
    });
  });
  test.addEventListener("click", function () {
    var at = revision, asked = form(), body = { provider: asked.provider };
    if (asked.provider === "custom" && !asked.customModelSlot) { toast(t("ui.next.model.customSlotNameRequired")); slotName.focus(); return; }
    if (asked.model.trim()) body.model = asked.model.trim();
    else if (asked.provider !== "custom" && presetForName().defaultModel) body.model = presetForName().defaultModel;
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
    postJson("/api/config/test", body).then(function (got) {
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

/** Up to three providers to turn to when the first runs out, in order; one with no key is said to be left out. */
function sharedModelEditor(box, data, picks) {
  var shared = (data.sharedModels || []).slice(), list = el("div"), controls = el("details", "fold");
  controls.appendChild(el("summary", "", t("ui.next.model.share") + " · " + shared.length));
  controls.appendChild(el("p", "why", t("ui.next.model.shareHint")));
  var providers = (data.presets || []).filter(function (row) { return row.name !== "custom" && row.name !== "compatible"; });
  var source = selectOf(providers.map(function (row) { return [row.name, row.label]; }), "");
  var input = el("input"), picker = modelPicker(labelled(t("ui.next.config.model"), input), input, "shared-model-names");
  var add = el("button", "act", t("ui.next.model.shareAdd"));
  function fill() {
    var row = providers.find(function (r) { return r.name === source.value; });
    picker.fill(((model.config || {}).presets || []).find(function (r) { return r.name === source.value; }));
    input.value = row && row.model || "";
  }
  function draw() {
    list.replaceChildren();
    controls.firstChild.textContent = t("ui.next.model.share") + " · " + shared.length;
    picks.forEach(function (pick) {
      var value = pick.value;
      Array.from(pick.options).forEach(function (option) { if (option.value.startsWith("shared:")) option.remove(); });
      shared.forEach(function (row) { var node = el("option", "", row.provider + " · " + row.model); node.value = row.id; pick.appendChild(node); });
      pick.value = value || "";
    });
    shared.forEach(function (row) {
      var line = el("div", "acts"), remove = el("button", "act", t("ui.next.doors.remove"));
      line.appendChild(el("span", "", row.provider + " · " + row.model)); line.appendChild(remove);
      remove.addEventListener("click", function () { shared = shared.filter(function (r) { return r.id !== row.id; }); draw(); });
      list.appendChild(line);
    });
  }
  add.addEventListener("click", function () {
    var name = input.value.trim(), id = "shared:" + JSON.stringify([source.value, name]);
    if (!name || !source.value || shared.some(function (row) { return row.id === id; })) return;
    shared.push({ id: id, provider: source.value, model: name }); draw();
  });
  source.addEventListener("change", fill);
  controls.appendChild(list); controls.appendChild(labelled(t("ui.next.config.provider"), source)); controls.appendChild(picker.row);
  controls.appendChild(add); box.appendChild(controls); fill(); draw();
  return function () { return shared.map(function (row) { return row.id; }); };
}

function fallbackBlock() {
  if (!model.fallbacks) return null;
  var box = el("section", "setting"), data = model.fallbacks, picks = [], save = el("button", "act", t("ui.next.settings.save"));
  box.appendChild(el("h2", "group", t("ui.next.model.fallbacks")));
  box.appendChild(el("p", "why", t("ui.next.model.fallbacksNote")));
  [0, 1, 2].forEach(function (index) {
    var rows = [["", t("ui.next.model.noFallback")]].concat((data.presets || []).map(function (preset) {
      return [preset.name, preset.label + " · " + preset.model + " · " + modelKeySource(preset, model.config && model.config.desktop)];
    }));
    (data.sharedModels || []).forEach(function (row) { rows.push([row.id, row.provider + " · " + row.model]); });
    var pick = selectOf(rows, (data.names || [])[index] || "");
    picks.push(pick); box.appendChild(labelled(t("ui.next.model.fallbackN", { n: index + 1 }), pick));
  });
  var shared = sharedModelEditor(box, data, picks);
  (data.lastDay || []).forEach(function (row) {
    box.appendChild(fact(t("ui.next.model.stoodIn", { provider: row.provider, for: row.standingInFor }), t("ui.next.model.rounds", { n: row.rounds })));
  });
  save.addEventListener("click", function () {
    postJson("/api/provider/fallbacks", { sharedModels: shared(), names: picks.map(function (pick) { return pick.value; }).filter(Boolean) }).then(function (got) {
      agentConfig.presets = null; modelReadiness.agent = ""; model.fallbacks = got; toast(t("ui.next.settings.saved2")); render();
    }, failed);
  });
  box.appendChild(save);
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
  var box = el("section", "setting"), zh = "{{@locale}}" === "zh";
  box.appendChild(el("h2", "group", t("ui.next.model.rules")));
  box.appendChild(el("p", "why", t("ui.next.model.rulesNote")));
  model.parts.forEach(function (part) {
    var fold = el("details", "fold"), body = el("div", "fold-body"), text = el("textarea"), acts = el("div", "acts"), save = el("button", "act", t("ui.next.settings.save"));
    var decide = function (decision, extra) {
      postJson("/api/prompt-parts", Object.assign({ key: part.key, decision: decision }, extra || {})).then(function () { toast(t("ui.next.settings.saved2")); loadModel(); }, failed);
    };
    fold.appendChild(el("summary", "", ((zh && part.titleZh) || part.title) + (part.status === "default" ? "" : " · " + t("ui.next.model.rule." + part.status))));
    body.appendChild(el("p", "why", (zh && part.aboutZh) || part.about || ""));
    text.rows = 10; text.value = part.text;
    save.addEventListener("click", function () { decide("edit", { text: text.value }); });
    acts.appendChild(save);
    if (part.status === "overridden" || part.status === "default-updated") {
      var back = el("button", "act", t(part.status === "overridden" ? "ui.next.model.rule.toDefault" : "ui.next.model.rule.takeNew"));
      back.addEventListener("click", function () { decide("default"); });
      acts.appendChild(back);
    }
    if (part.status === "default-updated") {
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
  var box = el("section", "setting"), key = el("input"), keep = el("button", "act", t("ui.next.settings.save")), row = el("div", "acts");
  box.appendChild(el("h2", "group", t("ui.next.model.judge")));
  box.appendChild(el("p", "why", t("ui.next.model.judgeNote") + " " + t(model.jev.keyPresent ? "ui.next.model.keySet" : "ui.next.model.keyMissing")));
  (model.jev.points || []).forEach(function (point) {
    var pick = selectOf((point.modes || []).map(function (mode) { return [mode, t("ui.next.model.judge." + mode)]; }), point.mode), change = {};
    pick.addEventListener("change", function () {
      change[point.point] = pick.value;
      postJson("/api/jev", { points: change }).then(function (got) { model.jev = got; toast(t("ui.next.settings.saved2")); }, function (error) { failed(error); loadModel(); });
    });
    box.appendChild(labelled(point.label, pick));
  });
  key.type = "password"; key.autocomplete = "off"; key.placeholder = t("ui.next.model.key");
  keep.addEventListener("click", function () {
    if (!key.value.trim()) { key.focus(); return; }
    postJson("/api/jev", { key: key.value.trim() }).then(function (got) { model.jev = got; key.value = ""; toast(t("ui.next.settings.saved2")); render(); }, failed);
  });
  row.appendChild(key); row.appendChild(keep); box.appendChild(row);
  return box;
}

function renderModelPane(view) {
  if (model.config === null) { view.appendChild(el("p", "empty", t("ui.next.auto.reading"))); loadModel(); return; }
  if (model.error) { view.appendChild(el("p", "why", model.error)); return; }
  [restsBlock(), modelForm(), fallbackBlock(), rulesBlock(), judgeBlock()].forEach(function (block) { if (block) view.appendChild(block); });
}
`;
