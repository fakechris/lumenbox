export const MODEL_CALLS_JS = `
function callsUrl(agentId, conversation, turnId) {
  return "/api/transcript?" + new URLSearchParams({agent:agentId, conversation:conversation, calls:turnId});
}
function drawCallContext(ctx) {
  var box = el("details", "call-context"), size = ctx.estimates;
  var changes = ctx.reductions || [];
  var fmt = function (n) { return n.toLocaleString("en-US"); };
  var heading = t("ui.next.calls.context");
  var event = changes.find(function (r) { return r.outcome === "notSaved" || r.outcome === "trim"; })
    || changes.find(function (r) { return r.outcome === "summary"; });
  var compared = Number.isFinite(ctx.compared) && Number.isFinite(ctx.trigger)
    ? fmt(ctx.compared) + " / " + fmt(ctx.trigger) : "";
  if (event) {
    heading += " · " + t("ui.next.calls." + event.outcome, {count:event.covers});
    if (event.outcome === "summary" && event.tokensBefore != null && event.tokensAfter != null)
      heading += " · ≈ " + fmt(event.tokensBefore) + " → " + fmt(event.tokensAfter);
  } else if (ctx.preparing) heading += " · " + t("ui.next.calls.preparing");
  else if (compared) heading += " · " + compared;
  box.appendChild(el("summary", "", heading));
  if (compared) box.appendChild(el("div", "why", t("ui.next.calls.compared", {ratio:compared})));
  if (ctx.messages != null) box.appendChild(el("div", "why", t("ui.next.calls.sentMessages", {count:ctx.messages})));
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
    var text = part.excluded == null
      ? t("ui.next.calls.memoryBasic", {body:part.body, index:part.index})
      : t("ui.next.calls.memory", {body:part.body, index:part.index, excluded:part.excluded});
    box.appendChild(el("div", "why", t("ui.next.calls." + key) + " · " + text));
  });
  if (ctx.change) {
    var changed = ["system","tools","model"].filter(function (k) { return ctx.change[k]; }).map(function (k) { return t("ui.next.calls." + k); });
    var delta = changed.length
      ? t("ui.next.calls.delta", {delta:ctx.change.messageDelta, parts:changed.join(" · ")})
      : t("ui.next.calls.deltaUnchanged", {delta:ctx.change.messageDelta});
    box.appendChild(el("div", "why", delta));
  }
  changes.forEach(function (r) {
    if (r.check) box.appendChild(el("div", "why", t("ui.next.calls.before", {
      tokens:fmt(r.check.tokens), threshold:fmt(r.check.threshold), entries:r.check.entries, limit:r.check.maxEntries
    })));
    box.appendChild(el("div", "why", t("ui.next.calls." + r.outcome, {count:r.covers}) +
      (r.outcome !== "notSaved" && r.tokensBefore != null && r.tokensAfter != null ? " · ≈ " + r.tokensBefore + " → " + r.tokensAfter : "")));
  });
  return box;
}
function modelChildren(got) {
  // What ran under this turn, each under whoever asked for it: the same executions the usage page's tree shows (INV-3591).
  var rows = got.children || [], box = el("details", "call-card"), timed = rows.filter(function (r) { return r.at != null; });
  box.appendChild(el("summary", "", t("ui.next.calls.children", {count:rows.length})));
  if (!rows.length) box.appendChild(el("div", "why", t("ui.next.calls.noLinks")));
  var start = Math.min.apply(null, timed.map(function (r) { return r.at; }));
  var scale = 100 / Math.max(1, Math.max.apply(null, timed.map(function (r) { return r.until; })) - start);
  rows.forEach(function (r) {
    var who = r.id === "(hidden)" ? t("ui.usage.hidden") : next.agents[r.agent] ? agentName(r.agent) : r.agent;
    var line = el("div", "why", [who, t("ui.usage.role." + r.role), r.engine, r.conversation].filter(Boolean).join(" · "));
    line.style.marginLeft = (r.depth * 16) + "px";
    line.appendChild(el("div", "", (r.at == null ? t("ui.next.calls.noCalls") : new Date(r.at).toLocaleString()) + " · " +
      t("ui.next.calls.used", {calls:r.calls, tokens:r.tokens.toLocaleString()})));
    if (r.at != null) {
      var track = el("div", "context-bar"), mark = el("span");
      mark.style.marginLeft = ((r.at - start) * scale) + "%";
      mark.style.width = ((r.until - r.at) * scale) + "%"; mark.style.minWidth = "2px";
      track.appendChild(mark); line.appendChild(track);
    }
    var named = (r.started || []).map(function (one) { return one.execution; }).filter(Boolean).join(", ");
    if (named || r.unplaced) line.appendChild(el("div", "", [named, r.unplaced ? t("ui.next.calls.unplaced") : ""].filter(Boolean).join(" · ")));
    box.appendChild(line);
  });
  if (got.truncated) box.appendChild(el("div", "why", t("ui.next.diag.truncated")));
  if ((got.received || []).length) box.appendChild(el("div", "why", t("ui.next.calls.received") + " " + got.received.map(function (one) { return one.execution; }).join(", ")));
  return box;
}
function callStepHead(step) {
  return (step && step.phrase && (step.phrase["{{@locale}}"] || step.phrase.en)) || (step && step.name) || "";
}
function callStepShort(step) {
  var head = callStepHead(step), detail = String((step && step.detail) || "").replace(/\\s+/g, " ").trim();
  if (!detail) return head;
  return head + " " + (detail.length > 24 ? detail.slice(0, 23) + "…" : detail);
}
function roundPreview(activity) {
  if (!activity) return "";
  if (activity.tools.length === 1) return callStepShort(activity.tools[0]);
  if (activity.tools.length > 1) return t("ui.next.calls.roundSteps", {first:callStepHead(activity.tools[0]), count:activity.tools.length});
  if (activity.texts.length) return t(activity.texts[0].opening || activity.texts[0].aside ? "ui.next.calls.note" : "ui.next.calls.reply");
  return "";
}
function turnActivity(agentId, conversation, turnId) {
  if (!turnId || typeof chat === "undefined" || !Array.isArray(chat.entries)) return [];
  if (agentId !== chat.agentId || conversation !== chat.conversation) return [];
  var items = [];
  chat.entries.forEach(function (item) {
    if (!item || typeof item !== "object") return;
    if (item.kind === "text" && item.role === "assistant" && item.turnId === turnId && item.text) {
      items.push({kind:"text", text:item.text, at:item.at, callId:item.callId || "", opening:!!item.opening, aside:!!item.aside});
      return;
    }
    if (item.kind === "tools" && Array.isArray(item.tools)) {
      var tools = item.tools.filter(function (tool) { return tool && tool.turnId === turnId; }).map(function (tool) {
        return tool.at || !item.at ? tool : Object.assign({at:item.at}, tool);
      });
      if (tools.length) items.push({kind:"tools", tools:tools, at:item.at});
    }
  });
  return items;
}
// What a call said and asked for is filed under it by id (INV-3587): the entry names its call, or the step's own id is one
// the call recorded. An entry with neither, or whose call is no longer on record, is listed as not linked, never placed by its time.
function groupCallActivity(calls, items) {
  var byCall = {}, unmatched = [], known = {}, asked = {};
  (calls || []).forEach(function (row) {
    if (!row || !row.id) return;
    known[row.id] = true;
    (row.tools || []).forEach(function (tool) { if (tool && tool.use) asked[tool.use] = asked[tool.use] === undefined ? row.id : null; });
  });
  function under(callId) { return byCall[callId] || (byCall[callId] = {texts:[], tools:[]}); }
  (items || []).forEach(function (item) {
    if (item.kind === "text") {
      if (item.callId && known[item.callId]) under(item.callId).texts.push(item); else unmatched.push(item);
      return;
    }
    var loose = [];
    item.tools.forEach(function (tool) {
      var callId = tool.callId && known[tool.callId] ? tool.callId : !tool.callId && tool.toolUseId ? asked[tool.toolUseId] : null;
      if (callId) under(callId).tools.push(tool); else loose.push(tool);
    });
    if (loose.length) unmatched.push({kind:"tools", tools:loose, at:item.at});
  });
  return {byCall:byCall, unmatched:unmatched};
}
function drawCallStepFallback(step) {
  var item = el("li", step.isError ? "bad" : "");
  item.appendChild(el("b", "", callStepHead(step)));
  var detail = String(step.detail || "");
  if (detail) item.appendChild(el("span", "", " " + detail));
  if (typeof step.result === "string" && step.result) item.appendChild(el("pre", "step-full", step.result));
  return item;
}
function drawActivityList(texts, tools, keyPrefix) {
  var box = el("div", "call-activity");
  if (box.classList && box.classList.add) box.classList.add("fold");
  texts.forEach(function (item) {
    var row = el("div", "call-text");
    row.appendChild(el("b", "", t(item.opening || item.aside ? "ui.next.calls.note" : "ui.next.calls.reply")));
    var text = String(item.text || "").trim();
    if (text.length > 240) {
      var more = el("details", "step");
      more.appendChild(el("summary", "", text.slice(0, 239) + "…"));
      more.appendChild(el("pre", "step-full", text));
      row.appendChild(more);
    } else {
      row.appendChild(el("div", "call-text-body", text));
    }
    box.appendChild(row);
  });
  if (tools.length) {
    var list = el("ul", "call-steps");
    tools.forEach(function (tool, index) {
      var key = keyPrefix + ":" + (tool.toolUseId || index);
      list.appendChild(typeof stepLine === "function" ? stepLine(tool, key) : drawCallStepFallback(tool));
    });
    box.appendChild(list);
  }
  return box;
}
function drawUnmatchedActivity(items, turnId) {
  var texts = [], tools = [];
  items.forEach(function (item) {
    if (item.kind === "text") texts.push(item);
    else tools = tools.concat(item.tools);
  });
  var count = texts.length + tools.length;
  var box = el("details", "call-card");
  box.appendChild(el("summary", "", t("ui.next.calls.otherActivity", {count:count})));
  box.appendChild(drawActivityList(texts, tools, "call-other:" + turnId));
  return box;
}
function callMetricsLine(row, result) {
  var parts = [];
  if (!row.purpose) {
    if (typeof result.firstTextMs === "number") parts.push(t("ui.next.calls.metricFirst", {value:result.firstTextMs + " ms"}));
    else if (result.status === "completed") parts.push(t(result.stop === "tool_use" ? "ui.next.calls.toolsOnly" : "ui.next.calls.noText"));
  }
  if (typeof result.input === "number") parts.push(t("ui.next.calls.metricInput", {value:String(result.input)}));
  if (typeof result.output === "number") parts.push(t("ui.next.calls.metricOutput", {value:String(result.output)}));
  if (typeof result.cacheRead === "number") parts.push(t("ui.next.calls.metricCacheRead", {value:String(result.cacheRead)}));
  if (typeof result.cacheWrite === "number") parts.push(t("ui.next.calls.metricCacheWrite", {value:String(result.cacheWrite)}));
  else if (result.status === "completed") parts.push(t("ui.next.calls.metricCacheWrite", {value:t("ui.next.calls.unreported")}));
  return parts.join(" · ");
}
function prefixLine(p) {
  if (p.state !== "compared") return t("ui.next.calls.prefix." + p.state);
  var data = { seconds: Math.round(p.gapMs / 1000), added: p.added, removed: p.removed,
    commonTools: p.commonTools, before: p.before, after: p.after, index: p.common + 1 };
  var parts = [t("ui.next.calls.prefix." + (p.sameTurn ? "within" : "across"), data)];
  if (p.annotationAt) parts.push(t("ui.next.calls.prefix.annotation", { index:p.annotationAt }));
  (p.changes.length ? p.changes : p.annotationAt ? [] : ["same"]).forEach(function (change) {
    if (change === "system" && p.systemBlock) parts.push(t("ui.next.calls.prefix.systemBlock", {block:p.systemBlock}));
    else parts.push(t("ui.next.calls.prefix." + change, data));
  });
  if (p.changes.some(function (c) { return ["toolSet", "toolOrder", "toolDefinition", "keyOrder"].includes(c); }))
    parts.push(t("ui.next.calls.prefix.toolPrefix", data));
  if (p.message) {
    var m = p.message;
    var category = function (kind) { return t("ui.next.calls.prefix.kind." + kind); };
    var detail = m.from === m.to ? category(m.from) : category(m.from) + " → " + category(m.to);
    parts.push(m.block ? t("ui.next.calls.prefix.block", {block:m.block, detail:detail}) : detail);
    if (m.shorterResult) parts.push(t("ui.next.calls.prefix.shorter"));
  }
  parts.push(t("ui.next.calls.prefix.notice"));
  return parts.join(" · ");
}

function drawModelCall(row, activity) {
  var result = row.result || {}, card = el("details", "call-card");
  var head = row.purpose
    ? [t("ui.next.calls.purpose." + row.purpose), row.provider, row.model, t("ui.next.calls." + (result.status || "unknown"))]
    : [typeof row.round === "number" ? t("ui.next.calls.round", {round:row.round + 1}) : "", roundPreview(activity),
        row.provider, row.model, t("ui.next.calls." + (result.status || "unknown"))];
  card.appendChild(el("summary", "", head.filter(Boolean).join(" · ")));
  var meta = [new Date(row.at).toLocaleString()];
  if (!row.purpose && typeof row.round === "number") meta.push(t("ui.next.calls.ordinal", {round:row.round + 1, attempt:row.attempt || 1}));
  if (typeof result.durationMs === "number") meta.push(result.durationMs + " ms");
  card.appendChild(el("div", "why", meta.join(" · ")));
  var metrics = callMetricsLine(row, result);
  if (metrics) card.appendChild(el("div", "why", metrics));
  if (result.prefix) card.appendChild(el("div", "why", prefixLine(result.prefix)));
  var outcome = [result.responseModel, result.stop, result.failure].filter(Boolean).join(" · ");
  if (outcome) card.appendChild(el("div", "why", outcome));
  if (row.id) card.appendChild(el("code", "why", row.id));
  if (activity && (activity.texts.length || activity.tools.length)) {
    card.appendChild(el("div", "why", t("ui.next.calls.activity")));
    card.appendChild(drawActivityList(activity.texts, activity.tools, "call-step:" + (row.id || row.at)));
  }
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
  var targetAgent = agentId || chat.agentId, targetConversation = entry.conversation || chat.conversation;
  getJson(callsUrl(targetAgent, targetConversation, entry.turnId)).then(function (got) {
    if (panel.firstChild !== pending) return;
    panel.replaceChildren();
    if (typeof contextEntry === "function") contextEntry(targetAgent, targetConversation).forEach(function (node) { panel.appendChild(node); });
    if (typeof timelineEntry === "function") timelineEntry(callsUrl(targetAgent, targetConversation, entry.turnId) + "&timeline=1").forEach(function (node) { panel.appendChild(node); });
    if (got.partial) panel.appendChild(el("div", "why", t("ui.next.calls.partial")));
    else if (!got.calls.length) panel.appendChild(el("div", "why", t("ui.next.calls.none")));
    if (got.calls.length) panel.appendChild(modelChildren(got));
    var paired = groupCallActivity(got.calls, turnActivity(targetAgent, targetConversation, entry.turnId));
    got.calls.forEach(function (row) { panel.appendChild(drawModelCall(row, paired.byCall[row.id])); });
    if (paired.unmatched.length) panel.appendChild(drawUnmatchedActivity(paired.unmatched, entry.turnId));
  }, function () {
    if (panel.firstChild === pending) pending.textContent = t("ui.next.calls.error");
  });
}
`;
