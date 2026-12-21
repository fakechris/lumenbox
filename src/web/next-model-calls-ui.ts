export const MODEL_CALLS_JS = `
function callsUrl(agentId, conversation, turnId) {
  return "/api/transcript?" + new URLSearchParams({agent:agentId, conversation:conversation, calls:turnId});
}
function drawCallContext(ctx) {
  var box = el("details", "call-context"), size = ctx.estimates;
  box.appendChild(el("summary", "", t("ui.next.calls.context")));
  box.appendChild(el("div", "why", t("ui.next.calls.estimate", {
    instructions:size.instructions, tools:size.tools, history:size.history, trigger:ctx.trigger
  })));
  var total = size.instructions + size.tools + size.history;
  if (total) {
    var bar = el("div", "context-bar");
    [size.instructions, size.tools, size.history].forEach(function (n) {
      var segment = el("span"); segment.style.width = (100 * n / total) + "%"; bar.appendChild(segment);
    });
    box.appendChild(bar);
  }
  ["personal", "shared"].forEach(function (key) {
    var part = ctx[key];
    box.appendChild(el("div", "why", t("ui.next.calls." + key) + " · " +
      t("ui.next.calls.memory", {body:part.body, index:part.index, excluded:part.excluded ?? "—"})));
  });
  if (ctx.change) {
    var changed = ["system","tools","model"].filter(function (k) { return ctx.change[k]; }).map(function (k) { return t("ui.next.calls." + k); });
    box.appendChild(el("div", "why", t("ui.next.calls.delta", {delta:ctx.change.messageDelta, parts:changed.join(" · ") || "—"})));
  }
  ctx.reductions.forEach(function (r) {
    box.appendChild(el("div", "why", t("ui.next.calls." + r.outcome, {count:r.covers}) +
      (r.outcome !== "notSaved" && r.tokensBefore != null && r.tokensAfter != null ? " · ≈ " + r.tokensBefore + " → " + r.tokensAfter : "")));
  });
  return box;
}
function modelChildren(got) {
  var rows = got.children || [], box = el("details", "call-card");
  box.appendChild(el("summary", "", t("ui.next.calls.children", {count:rows.length})));
  if (!rows.length) { box.appendChild(el("div", "why", t("ui.next.calls.noLinks"))); return box; }
  var start = Math.min.apply(null, rows.map(function (r) { return r.at; }));
  var end = Math.max.apply(null, rows.map(function (r) { return r.at + (r.durationMs || 0); }));
  var scale = 100 / Math.max(1, end - start);
  rows.forEach(function (r) {
    var line = el("div", "why", [r.agentId, r.task, r.fork, r.turnId].filter(Boolean).join(" · "));
    line.appendChild(el("div", "", new Date(r.at).toLocaleString() + " · " +
      (r.durationMs == null ? t("ui.next.calls.unknown") : r.durationMs + " ms")));
    var track = el("div", "context-bar"), mark = el("span");
    mark.style.marginLeft = ((r.at - start) * scale) + "%";
    mark.style.width = ((r.durationMs || 0) * scale) + "%"; mark.style.minWidth = "2px";
    track.appendChild(mark); line.appendChild(track); box.appendChild(line);
    var facts = ["direct","delegated","submitted","received","retrieved"].filter(function (k) { return r[k]; });
    box.appendChild(el("div", "why", facts.map(function (k) { return t("ui.next.calls." + k); }).join(" · ")));
  });
  if (got.truncated) box.appendChild(el("div", "why", t("ui.next.diag.truncated")));
  return box;
}
function drawModelCall(row) {
  var result = row.result || {}, card = el("details", "call-card");
  var metric = function (value, unit) { return typeof value === "number" ? String(value) + (unit || "") : "—"; };
  var purpose = row.purpose ? t("ui.next.calls.purpose." + row.purpose) + " · " : "";
  var title = el("summary", "", purpose + row.provider + " · " + row.model + " · " + t("ui.next.calls." + (result.status || "unknown")));
  card.appendChild(title);
  card.appendChild(el("div", "why", new Date(row.at).toLocaleString() + " · " +
    (row.purpose ? "" : t("ui.next.calls.ordinal", {round:row.round + 1, attempt:row.attempt}) + " · ") + metric(result.durationMs," ms")));
  card.appendChild(el("div", "why", t("ui.next.calls.metrics", {
    input:metric(result.input), output:metric(result.output), read:metric(result.cacheRead), write:result.status === "completed" && result.cacheWrite == null ? t("ui.next.calls.unreported") : metric(result.cacheWrite),
    first:!row.purpose && result.status === "completed" && result.firstTextMs == null ? t("ui.next.calls.noText") : metric(result.firstTextMs," ms")
  })));
  card.appendChild(el("div", "why", [result.responseModel, result.stop, result.failure].filter(Boolean).join(" · ")));
  card.appendChild(el("code", "why", row.id));
  if (row.context) card.appendChild(drawCallContext(row.context));
  ["reads","included"].forEach(function (key) {
    (row[key] || []).forEach(function (item) {
      card.appendChild(el("div", "why", [t("ui.next.calls." + key), item.task, item.file || item.version].filter(Boolean).join(" · ")));
    });
  });
  var view = row.capture;
  if (row.purpose) return card;
  if (!view) card.appendChild(el("div", "why", t("ui.next.calls." + (row.captureReason || "noContent"))));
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
function toggleReplyCalls(time) {
  var button = time.querySelector("button");
  if (!button) return;
  if (time.open || button.nextElementSibling.hidden) button.click();
  time.open = !button.nextElementSibling.hidden;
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
    if (got.calls.length) panel.appendChild(modelChildren(got));
    got.calls.forEach(function (row) { panel.appendChild(drawModelCall(row)); });
  }, function () {
    if (panel.firstChild === pending) pending.textContent = t("ui.next.calls.error");
  });
}
`;
