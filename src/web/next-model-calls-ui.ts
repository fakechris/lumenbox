export const MODEL_CALLS_JS = `
function callsUrl(agentId, conversation, turnId) {
  return "/api/transcript?" + new URLSearchParams({agent:agentId, conversation:conversation, calls:turnId});
}
function drawModelCall(row) {
  var result = row.result || {}, card = el("details", "call-card");
  var metric = function (value, unit) { return typeof value === "number" ? String(value) + (unit || "") : "—"; };
  var title = el("summary", "", row.provider + " · " + row.model + " · " + t("ui.next.calls." + (result.status || "unknown")));
  card.appendChild(title);
  card.appendChild(el("div", "why", new Date(row.at).toLocaleString() + " · " +
    t("ui.next.calls.ordinal", {round:row.round + 1, attempt:row.attempt}) + " · " + metric(result.durationMs," ms")));
  card.appendChild(el("div", "why", t("ui.next.calls.metrics", {
    input:metric(result.input), output:metric(result.output), read:metric(result.cacheRead), write:metric(result.cacheWrite),
    first:metric(result.firstTextMs," ms")
  })));
  card.appendChild(el("div", "why", [result.responseModel, result.stop, result.failure].filter(Boolean).join(" · ")));
  card.appendChild(el("code", "why", row.id));
  var view = row.capture;
  if (!view) card.appendChild(el("div", "why", t("ui.next.calls.noContent")));
  else {
    card.appendChild(el("div", "why", t("ui.next.calls.filtered")));
    if (view.failed) card.appendChild(el("div", "why", t("ui.next.calls.partial")));
    ["assembled", "wire", "response"].forEach(function (key) {
      var part = view[key], section = el("details", "");
      var status = key === "wire" && view.status ? " · HTTP " + view.status : "";
      section.appendChild(el("summary", "", t("ui.next.calls." + key) + status));
      if (part?.truncated) section.appendChild(el("div", "why", t("ui.next.diag.truncated")));
      section.appendChild(el("pre", "raw", part ? part.text : t("ui.next.calls.unknownPart")));
      card.appendChild(section);
    });
  }
  return card;
}
function showModelCalls(button, entry, agentId) {
  var panel = button.nextElementSibling;
  if (!panel.hidden) { panel.hidden = true; panel.replaceChildren(); return; }
  panel.hidden = false;
  var pending = el("div", "why", t("ui.next.calls.loading"));
  panel.replaceChildren(pending);
  getJson(callsUrl(agentId || chat.agentId, entry.conversation || chat.conversation, entry.turnId)).then(function (got) {
    if (panel.firstChild !== pending) return;
    panel.replaceChildren();
    if (got.partial) panel.appendChild(el("div", "why", t("ui.next.calls.partial")));
    else if (!got.calls.length) panel.appendChild(el("div", "why", t("ui.next.calls.none")));
    got.calls.forEach(function (row) { panel.appendChild(drawModelCall(row)); });
  }, function () {
    if (panel.firstChild === pending) pending.textContent = t("ui.next.calls.error");
  });
}
`;
