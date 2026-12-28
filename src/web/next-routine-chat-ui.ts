/** The message remembers where the skill was written. Only the scheduler knows its current state. */
export const ROUTINE_CHAT_CSS = `
.msg.rc-message { align-self:stretch; width:100%; }
.routine-card, .routine-editor { color:var(--text); background:var(--surface); border:1px solid var(--border); border-radius:16px; font:inherit; }
.routine-card { display:flex; gap:14px; align-items:center; width:100%; padding:16px 18px; margin:10px 0; text-align:left; cursor:pointer; }
.routine-card:hover { background:var(--bg); }
.routine-card .rc-copy { flex:1; min-width:0; overflow-wrap:anywhere; }
.routine-card small, .routine-editor small { display:block; font-size:13px; opacity:.74; margin-top:4px; overflow-wrap:anywhere; }
.rc-clock { width:19px; height:19px; border:1.5px solid currentColor; border-radius:50%; opacity:.7; flex:none; }
.rc-clock:after { content:""; display:block; margin:3px 0 0 7px; height:6px; width:4px; border:solid currentColor; border-width:0 0 1.5px 1.5px; transform:skewY(24deg); }
.routine-editor { width:min(580px,94vw); max-height:90vh; overflow:auto; padding:22px; box-shadow:0 15px 60px #0002; }
.routine-editor::backdrop { background:#14182035; backdrop-filter:blur(3px); }
.routine-editor header, .routine-editor footer, .routine-editor label { display:flex; align-items:center; justify-content:space-between; gap:8px; }
.routine-editor header { font-size:17px; font-weight:600; margin-bottom:14px; }
.routine-editor input, .routine-editor textarea, .routine-editor label { box-sizing:border-box; display:flex; width:100%; padding:13px 15px; font:inherit; margin:12px 0; }
.routine-editor :is(label,input,textarea,button), .routine-card .rc-open { background:transparent; border:1px solid var(--border); border-radius:11px; color:inherit; }
.routine-editor button, .routine-card .rc-open { padding:7px 13px; font:inherit; font-size:14px; cursor:pointer; }
.routine-editor textarea { resize:vertical; min-height:155px; line-height:1.6; }
.routine-editor select { max-width:64%; font:inherit; color:inherit; background:var(--surface); border:0; }
.routine-editor details { margin-top:14px; }
.routine-editor summary { cursor:pointer; }
.routine-editor footer { margin-top:20px; }
.routine-editor button:disabled { opacity:.45; cursor:default; }
.routine-editor .rc-save { color:var(--surface); background:var(--text); }
.routine-editor [hidden] { display:none; }
.routine-editor .kid button { text-align:left; width:100%; margin-top:6px; overflow-wrap:anywhere; }
`;

export const ROUTINE_CHAT_JS = `

function routineCardStatus(row, armed) {
  var when = routineCadence(row);
  var timing = routineTiming(row);
  var state = timing.chip ? t(timing.chip) : row.paused ? t("ui.next.auto.paused") : row.mode === "off" ? t("ui.next.auto.mode.chip.off") :
    row.mode === "observe" ? t("ui.next.auto.mode.chip.observe") : t("ui.rc.auto");
  var due = armed && timing.due;
  return [armed ? "" : t("ui.rc.disabled"), state, when, row.running && t("ui.next.auto.outcome.running"),
    row.bufferedWindows && t("ui.next.auto.buffered", { n: row.bufferedWindows }),
    due && t(row.mode === "observe" ? "ui.rc.recordNext" : "ui.next.auto.next", { when: runWhen(due) })].filter(Boolean).join(" · ");
}
function refreshRoutineCards(force) {
  var state = auto.chatCards || (auto.chatCards = { read: 0, timer: null, snapshot: null, at: 0, pending: false });
  if (!force && (state.pending || Date.now() - state.at < 10000)) return;
  var ticket = ++state.read;
  state.pending = true;
  function done(snapshot) {
    if (state.read !== ticket) return;
    state.pending = false; state.snapshot = snapshot; state.at = Date.now();
    document.querySelectorAll(".routine-card").forEach(function (card) { card.showRoutine(snapshot); });
    clearTimeout(state.timer);
    state.timer = setTimeout(function () {
      if (document.querySelector(".routine-card")) refreshRoutineCards(true);
    }, 20000);
  }
  getJson("/api/schedules").then(done, function () { done(null); });
}
function eachEntryWithLatestRoutineCards(entries, visit) {
  // A single request can edit several fields separately. Each card opens the same current task.
  var lastReceipt = new Map();
  function routineKey(entry) {
    var ref = entry.told && entry.routine;
    return ref && entry.turnId && ref.boxId && ref.slug && JSON.stringify([entry.turnId, ref.boxId, ref.slug]);
  }
  entries.forEach(function (entry) {
    var key = routineKey(entry);
    if (key) lastReceipt.set(key, entry);
  });
  entries.forEach(function (entry, index) {
    var key = routineKey(entry);
    if (!key || lastReceipt.get(key) === entry) visit(entry, index);
  });
}
function routineChatCard(entry) {
  var node = el("div", "msg rc-message"), card = el("button", "routine-card"), copy = el("span", "rc-copy"), title = el("b"), status = el("small"), action = el("span", "rc-open");
  var ref = entry.routine, latest;
  card.type = "button"; card.title = entry.text;
  card.append(el("span", "rc-clock"), copy, action); copy.append(title, status); node.appendChild(card);
  card.showRoutine = function (snapshot) {
    latest = snapshot && snapshot.schedules.find(function (r) {
      return r.slug === ref.slug && (r.boxId || snapshot.defaultBox) === ref.boxId && (r.kind === "schedule" || r.kind === "once");
    });
    title.textContent = latest ? latest.name : ref.slug;
    status.textContent = latest ? routineCardStatus(latest, snapshot.armed !== false) : auto.chatCards.pending ? t("ui.next.auto.reading") : t("ui.rc.unavailable");
    action.textContent = t(latest ? "ui.next.act.open" : "ui.next.system.retry");
  };
  card.onclick = function () {
    if (!latest) refreshRoutineCards(true);
    else routineDialog(Object.assign({}, latest, { boxId: ref.boxId }), entry.text);
  };
  refreshRoutineCards(false); card.showRoutine(auto.chatCards.snapshot);
  return node;
}
function routineDialog(row, receipt) {
  var dialog = el("dialog", "routine-editor"), head = el("header", "", t("ui.rc.edit")), close = el("button", "", "×");
  var ref = { slug: row.slug, boxId: row.boxId }, content = el("div", "", t("ui.next.auto.reading")), history = el("details");
  close.setAttribute("aria-label", t("ui.next.act.close")); close.onclick = function () { dialog.close(); };
  head.appendChild(close); dialog.append(head, content, history); dialog.setAttribute("aria-label", t("ui.rc.edit"));
  history.appendChild(el("summary", "", t("ui.rc.history")));
  var list = el("div"), historyPending = false, historyLoaded = false;
  history.appendChild(list);
  function loadHistory() {
    if (!dialog.open || !history.open || historyPending || historyLoaded) return;
    historyPending = true;
    list.textContent = t("ui.next.auto.reading");
    getJson(runsPath(row, 20)).then(function (got) {
      historyPending = false; historyLoaded = true;
      list.textContent = got.runs.length ? "" : t("ui.next.auto.noRuns");
      got.runs.forEach(function (run) { list.appendChild(sideRunRow(null, row, run)); });
      list.addEventListener("click", function (event) { if (event.target.closest("[data-opens]")) dialog.close(); });
    }, function (error) {
      historyPending = false;
      var retryHistory = el("button", "", t("ui.next.system.retry"));
      retryHistory.onclick = loadHistory;
      list.replaceChildren(el("small", "", error instanceof TypeError ? t("ui.rc.historyOffline") : error.message), retryHistory);
    });
  }
  history.ontoggle = loadHistory;
  document.body.appendChild(dialog); dialog.onclose = function () { dialog.remove(); }; dialog.showModal();
  postJson("/api/schedules/editor", ref, undefined, { keepEdits: true }).then(function (data) {
    if (!dialog.open) return;
    if (!data.version) { content.textContent = t("ui.rc.unavailable"); return; }
    var name = el("input"), task = el("textarea"), custom = el("input"), more = el("details"), foot = el("footer"), error = el("small");
    error.setAttribute("role", "alert");
    function input(node, label, value) { node.setAttribute("aria-label", label); node.value = value; }
    input(name, t("ui.next.auto.name"), data.name); input(task, t("ui.next.auto.what"), data.instruction); input(custom, t("ui.next.auto.time.custom"), data.schedule);
    var times = AUTO_TIMES.map(function (pair) { return [pair[1], t("ui.next.auto.time." + pair[0])]; });
    if (data.schedule === "@hourly") times[0][0] = data.schedule;
    var instant = el("input");
    instant.type = "datetime-local";
    instant.step = "any";
    instant.setAttribute("aria-label", t("ui.rc.localTime"));
    var at = Number.isFinite(data.onceAt) && new Date(data.onceAt);
    if (at && Number.isFinite(at.getTime())) {
      instant.value = new Date(at.getTime() - at.getTimezoneOffset() * 60000).toISOString().slice(0, -1);
    }
    var original = instant.value;
    times.push(["once", t("ui.next.auto.time.once")], ["", t("ui.next.auto.time.custom")]);
    var when = selectOf(times, original ? "once" : times.some(function (pair) { return pair[0] === data.schedule; }) ? data.schedule : "");
    var modes = [["auto", t("ui.rc.auto")], ["observe", t("ui.next.auto.mode.chip.observe")]];
    if (data.mode === "off") modes.push(["off", t("ui.next.auto.mode.chip.off")]);
    var mode = selectOf(modes, data.mode), notify = selectOf([["", t("ui.rc.default")], ["changed", t("ui.rc.changed")], ["always", t("ui.rc.always")]], data.notify || "");
    if (data.notify) notify.options[0].disabled = true;
    more.append(el("summary", "", t("ui.rc.more")), labelled(t("ui.rc.mode"), mode));
    if (row.deliver) more.appendChild(labelled(t("ui.rc.notify"), notify));
    var agent = next.agents[data.runnerId], places = receipt ? auto.chatCards.snapshot?.boxes : auto.places;
    var place = (places || []).find(function (item) { return item.id === row.boxId; });
    more.append(el("small", "", [agent && agent.name, place && place.name, row.deliver, data.timezone].filter(Boolean).join(" · ")), el("small", "", receipt));
    var saving = false, save = el("button", "rc-save", t("ui.next.settings.save")), toggle = el("button", "rc-switch", t(data.paused ? "ui.app.turn-on" : "ui.next.auto.pause"));
    function schedule() {
      if (when.value !== "once") return when.value || custom.value.trim();
      // Preserve the exact original instant (including a repeated local hour)
      // when the person only edits the instructions.
      if (original && original === instant.value) return data.schedule;
      var date = new Date(instant.value);
      return Number.isFinite(date.getTime()) ? "@at " + date.toISOString() : "";
    }
    var instantLabel = labelled(t("ui.rc.localTime"), instant);
    function changed() {
      if (saving) return;
      custom.hidden = !!when.value; instantLabel.hidden = when.value !== "once";
      if (due) due.hidden = schedule() !== data.schedule || mode.value !== data.mode;
      var dirty = name.value !== data.name || task.value !== data.instruction || schedule() !== data.schedule || mode.value !== data.mode || notify.value !== (data.notify || "");
      save.disabled = !dirty || !name.value.trim() || !task.value.trim() || !schedule();
      toggle.disabled = dirty;
    }
    function saved() {
      dialog.close();
      invalidateAuto();
      if (document.querySelector(".routine-card")) refreshRoutineCards(true);
      if (next.view === "auto") render();
    }
    function retry() { saving = false; changed(); }
    function busy() { saving = true; save.disabled = toggle.disabled = true; error.textContent = ""; }
    function showWriteError(e) {
      error.textContent = e instanceof TypeError ? t("ui.rc.writeUnknown") : e.message;
    }
    toggle.onclick = function () {
      busy();
      routineSwitch(Object.assign({}, row, { paused: data.paused }), saved, retry, showWriteError);
    };
    save.onclick = function () {
      if (when.value === "once" && schedule() !== data.schedule && !(new Date(instant.value).getTime() > Date.now())) {
        error.textContent = t("ui.next.auto.future"); instant.focus(); return;
      }
      busy();
      postJson("/api/schedules/editor", Object.assign({}, ref, { edit: true, version: data.version, runnerId: data.runnerId, name: name.value.trim(),
        instruction: task.value, schedule: schedule(), mode: mode.value, notify: notify.value || undefined })).then(function (reply) {
          if (reply.ok) saved();
          else { error.textContent = t("ui.rc.unavailable"); retry(); }
        }, function (e) { showWriteError(e); retry(); });
    };
    if (!routineTiming(data).closed) foot.append(toggle);
    foot.append(save); content.replaceChildren(name, task, labelled(t("ui.rc.repeat"), when), instantLabel, custom, more);
    if ((receipt ? auto.chatCards.snapshot?.armed : auto.armed) !== false && row.nextRun && !data.paused && data.mode !== "off" && !data.ended) {
      var due = el("small", "", t(data.mode === "observe" ? "ui.rc.recordNext" : "ui.next.auto.next", { when: runWhen(row.nextRun) }));
      content.insertBefore(due, more);
    }
    if (row.running) content.appendChild(el("small", "", t("ui.rc.busy")));
    content.append(error); dialog.appendChild(foot); content.oninput = changed; changed();
  }, function (e) { content.textContent = e.message; });
}
`;
