/** Reading a help request is passive. Each response has its own review step and draft. */
export const NEXT_DUTY_JS = `
// Separate each agent and Box even if their routines use the same display name.
function dutySections(list, rows, history) {
  var grouped = new Map();
  rows.forEach(function (item) {
    var key = JSON.stringify([item.for, item.agentId, item.place?.boxId, item.place?.routine || item.duty.process]);
    if (!grouped.has(key)) grouped.set(key, []);
    grouped.get(key).push(item);
  });
  grouped.forEach(function (items) {
    var first = items[0], routine = first.place?.routine || first.duty.process;
    var name = [routine, first.with || first.agentId].filter(Boolean).join(" · ");
    list.appendChild(el("h2", "group", name));
    var chosen = items.filter(function (item) { return item.dutyView && item.dutyView.hidden === history; });
    if (!next.readOnly && chosen.length) {
      var action = history ? "restore" : "archive", n = chosen.length;
      var button = el("button", "act", t("ui.next.inbox." + action, { n: n }));
      button.classList.add("duty-" + action);
      var snapshot = chosen.map(function (item) { return { id: item.ref, snapshot: item.dutyView.snapshot }; });
      button.addEventListener("click", async function () {
        if (button.disabled) return;
        var reviewed = chosen.filter(function (item) {
          var draft = store.ui.forms["duty:" + item.ref + ":" + item.duty.version];
          return history || !draft || (draft.collapsed && !draft.sending && !draft.answer && !draft.ask && !draft.decline && !draft.handoff);
        });
        if (reviewed.length !== chosen.length) { toast(t("ui.next.inbox.hasDraft")); return; }
        var counts = new Map();
        chosen.forEach(function (item) { counts.set(item.duty.kind, (counts.get(item.duty.kind) || 0) + 1); });
        var summary = Array.from(counts, function (pair) { return t("ui.next.duty." + pair[0]) + " (" + pair[1] + ")"; }).join(" · ");
        var times = chosen.map(function (item) { return Date.parse(item.duty.at); }).filter(Number.isFinite).sort(function (a,b) { return a-b; });
        if (times.length) summary += "\\n" + runWhen(times[0]) + " – " + runWhen(times[times.length - 1]);
        if (!window.confirm(t("ui.next.inbox.confirm." + action, { name: name, n: n }) + "\\n" + summary)) return;
        button.disabled = true;
        try { await postJson("/api/exceptions/duty", { action: action, items: snapshot }); }
        catch (error) { failed(error); }
        finally { button.disabled = false; readAgain(["attention", "state"]); }
      });
      list.appendChild(button);
    }
    appendInboxRows(list, items, history);
  });
}

function dutyControls(item, node, open, body, acts, under) {
  var duty = item.duty, key = "duty:" + item.ref + ":" + duty.version;
  function label(name) { return t("ui.next.duty." + name); }
  node.dataset.duty = duty.kind;
  // What the run said it needs, on the row itself (INV-3249); when it said nothing, that is said, not left for the person to find out.
  var request = duty.kind !== "credential" && duty.asked, longRequest = request && request.length > 160;
  if (duty.kind !== "credential" && !duty.question) {
    var preview = longRequest ? Array.from(request).slice(0, 120).join("") + "…" : request;
    body.appendChild(el("div", "duty-asked", preview || t("ui.next.duty.notSaid")));
  }
  // A long alert id is cut for reading; the whole of it is the row's hover.
  var alertId = String(duty.alertId || ""), shortId = alertId.length > 12 ? alertId.slice(0, 8) + "…" : alertId;
  var meta = [item.place?.routine || duty.process, duty.at && new Date(duty.at).toLocaleString(document.documentElement.lang || undefined, { dateStyle: "short", timeStyle: "short" }), alertId && label("alert") + " " + shortId];
  var metaLine = el("div", "duty-meta", meta.filter(Boolean).join(" · "));
  if (alertId) metaLine.title = alertId;
  body.appendChild(metaLine);
  var handle = el("button", "act");
  function expanded(yes) {
    handle.textContent = label(yes ? "collapse" : "handle");
    [open, handle].forEach(function (b) { b.setAttribute("aria-expanded", String(yes)); });
  }
  function option(select, value, name) {
    var opt = el("option", "", name); opt.value = value; select.appendChild(opt);
  }
  function draw(draft) {
    under.replaceChildren();
    expanded(true);
    var action = draft.action, buttons = el("div", "acts");
    function choose(name) { draft.action = name; draw(draft); under.querySelector("textarea, select, button")?.focus(); }
    function button(caption, style, fn) {
      var b = el("button", style, caption);
      b.addEventListener("click", fn); buttons.appendChild(b); return b;
    }
    if (!action) {
      var primary = duty.kind === "input" ? "answer" : duty.kind === "risk" ? "ask" : draft.canRepair ? "resume" : "";
      if ((longRequest || duty.question) && request && request !== duty.question) under.appendChild(el("div", "why", request));
      if (draft.report && draft.report !== request && draft.report !== duty.question) {
        var report = el("details");
        report.appendChild(el("summary", "", label("report")));
        report.appendChild(el("div", "why", draft.report));
        under.appendChild(report);
      }
      var hint = duty.kind === "credential" ? t("ui.next.duty.repair") : duty.kind === "risk" && !duty.asked && !duty.question && !draft.report
        ? t("ui.next.duty.missing") : t("ui.next.duty.guide." + duty.kind);
      under.appendChild(el("div", "why", hint));
      // Every way out is a button that says what it does (INV-3249): a menu named "Other actions" told nobody what would happen.
      var ways = (primary ? [primary] : []).concat(duty.kind === "input" && primary !== "ask" ? ["ask"] : [], duty.kind !== "credential" ? ["decline"] : [],
        draft.choices.length ? ["handoff"] : [], ["dismiss"]);
      buttons.className = "duty-ways";
      ways.forEach(function (name) {
        var way = el("div", "duty-way"), press = el("button", name === primary ? "act-primary" : "act", name === primary ? t("ui.next.duty.start." + name) : label(name));
        press.dataset.dutyWay = name;
        press.addEventListener("click", function () { choose(name); });
        way.appendChild(press); way.appendChild(el("span", "why", t("ui.next.duty.does." + name)));
        buttons.appendChild(way);
      });
    } else {
      var instruction = t("ui.next.duty.confirm." + action);
      under.appendChild(el("div", "why", instruction));
      var field;
      if (action === "handoff") {
        field = el("select"); option(field, "", label("person"));
        draft.choices.forEach(function (p) { option(field, p.id, p.name + " · " + p.id); });
      } else if (action !== "resume" && action !== "dismiss") {
        field = el("textarea"); field.maxLength = 2000; field.placeholder = label("note");
        if (action === "ask" && draft.ask === undefined && duty.kind === "risk") draft.ask = label("riskQuestion");
      }
      if (field) {
        field.setAttribute("aria-label", instruction); field.value = draft[action] || ""; field.dataset.editKey = key + ":" + action;
        field.addEventListener("input", function () { draft[action] = field.value; validate(); });
        under.appendChild(field);
      }
      var submit = button(label(action), action === "dismiss" ? "act-danger" : "act-primary", function () {
        if (draft.sending || submit.disabled) return;
        draft.sending = true; draw(draft);
        var payload = { id: item.ref, version: duty.version, action: action };
        if (action === "handoff") payload.target = field.value;
        else if (field) payload.text = field.value.trim();
        postJson("/api/exceptions/" + (action === "dismiss" ? "dismiss" : "duty"), payload).then(function (result) {
          delete store.ui.forms[key];
          var message = result && result.repaired ? label("repaired") : t("ui.next.duty.saved." + action);
          settle(node, message);
          toast(message);
        }, function (error) { draft.sending = false; failed(error); render(); });
      });
      function validate() { submit.disabled = !!draft.sending || !!(field && action !== "decline" && !field.value.trim()); }
      validate();
      button(label("back"), "act", function () { choose(""); });
    }
    under.appendChild(buttons);
    open.disabled = handle.disabled = !!draft.sending;
    if (draft.sending) under.querySelectorAll("button,select,textarea").forEach(function (b) { b.disabled = true; });
  }
  function toggle() {
    var draft = store.ui.forms[key];
    if (draft && !draft.collapsed) { draft.collapsed = true; expanded(false); under.replaceChildren(); return; }
    open.disabled = handle.disabled = true;
    getJson("/api/exceptions").then(function (data) {
      if (!node.isConnected) return;
      var choices = (data.shifts || {})[item.ref];
      if (!choices) { open.disabled = handle.disabled = false; refresh(); return; }
      draft = store.ui.forms[key] = { ...draft, action: "", collapsed: false, choices: choices, canRepair: data.canRepair };
      draw(draft);
      if (!duty.question && duty.runId && item.place?.routine) {
        var scope = { slug: item.place.routine, boxId: item.place.boxId };
        getJson(runsPath(scope)).then(function (data) {
          var run = (data.runs || []).find(function (r) { return r.run === duty.runId; });
          if (!run?.said || store.ui.forms[key] !== draft || draft.action || draft.collapsed) return;
          draft.report = run.said;
          if (node.isConnected) draw(draft);
        }, function () { /* No matching readable report. Keep the clarification path available. */ });
      }
    }, function (error) { open.disabled = handle.disabled = false; failed(error); });
  }
  var held = store.ui.forms[key];
  if (held && !held.collapsed) draw(held); else expanded(false);
  handle.addEventListener("click", toggle); open.addEventListener("click", toggle); acts.appendChild(handle);
}
`;
