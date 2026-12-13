export const CLASSIC_MODEL_SETTINGS_JS = String.raw`
function renderClassicModelPresets(select, presets) {
  var selected = select.value;
  select.replaceChildren(...presets.map(p => new Option(p.label + " · " + p.model, p.name)));
  if (selected) select.value = selected;
}

function bindClassicModelSettings(select, config, slots) {
  select.savedModel = { provider: config.modelOverridesProvider || config.provider, model: config.model, baseUrl: config.baseUrl };
  select.customSlot = slots.find(slot => slot.name === (config.customModelSlot || "default")) || {};
  select.onchange = function () {
    var slot = select.value === "custom" ? select.customSlot :
      select.value === select.savedModel.provider ? select.savedModel : {};
    $("setmodel").value = slot.model || "";
    $("setbase").value = slot.baseUrl || "";
    $("setkey").value = "";
    settingsProviderChanged();
  };
  select.onchange();
}

function classicModelBody(select, probe) {
  var body = { provider: select.value };
  var model = $("setmodel").value.trim(), key = $("setkey").value.trim();
  var sameProvider = body.provider === select.savedModel.provider;
  var base = body.provider === "custom" ? $("setbase").value.trim() : "";
  if (model || !probe) body.model = model || null;
  if (probe ? base : body.provider === "custom" || !sameProvider) body.baseUrl = base || null;
  if (key) body.key = key;
  return body;
}

function rememberClassicModel(select, body) {
  select.savedModel = {
    provider: body.provider, model: body.model,
    baseUrl: "baseUrl" in body ? body.baseUrl : select.savedModel.baseUrl
  };
  if (body.provider === "custom") select.customSlot = select.savedModel;
}
`;
