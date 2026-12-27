export const MESSAGE_IMAGE_CSS = `
.message-image { width: min(580px,94vw); max-height: 88vh; padding: 20px; color: var(--text); background: var(--surface); border: 1px solid var(--border); border-radius: 16px; }
.message-image[open] { display: flex; flex-direction: column; gap: 12px; }
.message-image::backdrop { background: rgba(15,20,30,.42); }
.message-image h2 { font-size: 18px; margin: 0; }
.message-image .image-note { color: var(--soft); font-size: 13px; line-height: 1.5; }
.message-image .image-list { overflow: auto; overscroll-behavior: contain; }
.message-image label { display: flex; align-items: flex-start; gap: 10px; padding: 12px; border-bottom: 1px solid var(--border); cursor: pointer; }
.message-image label:has(:checked) { background: var(--rail); }
.message-image label span { display: -webkit-box; -webkit-line-clamp: 4; -webkit-box-orient: vertical; overflow: hidden; overflow-wrap: anywhere; }
.message-image .image-actions { display: flex; gap: 8px; justify-content: flex-end; flex-wrap: wrap; }
.message-image textarea { width: 100%; background: var(--bg); color: var(--text); border: 1px solid var(--border); border-radius: 8px; padding: 10px; font: inherit; resize: vertical; }
.message-image .image-editor { margin: 0 0 12px; }
.message-image .image-editor button { margin: 4px 6px 0 0; }
.message-image canvas { width: 100%; display: block; }
`;

export const MESSAGE_IMAGE_JS = String.raw`
function messageCanvas(rows) {
  var canvas = el("canvas"), ctx = canvas.getContext("2d"), y = 28;
  var segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });
  var words = new Intl.Segmenter(undefined, { granularity: "word" });
  var font = "18px system-ui, sans-serif";
  ctx.font = font;
  var cards = rows.map(function (row) {
    var lines = [], top = y;
    function push(line) {
      lines.push(line); y += 29;
      if (y > 14900) throw new RangeError();
    }
    for (var paragraph of row.text.split(/\r\n?|\n/)) {
      var line = "";
      for (var word of words.segment(paragraph)) {
        if (line && ctx.measureText(line + word.segment).width > 450) { push(line); line = ""; }
        if (ctx.measureText(word.segment).width <= 450) { line += word.segment; continue; }
        for (var part of segmenter.segment(word.segment)) {
          if (line && ctx.measureText(line + part.segment).width > 450) { push(line); line = ""; }
          line += part.segment;
        }
      }
      push(line);
    }
    y += 80;
    return { top: top, height: y - top - 16, lines: lines, row: row };
  });
  canvas.width = 1080; canvas.height = 2 * (y + 12);
  ctx.scale(2, 2);
  ctx.fillStyle = "#f4f5f7"; ctx.fillRect(0, 0, 540, y + 12);
  cards.forEach(function (card) {
    var person = card.row.kind === "person";
    ctx.fillStyle = person ? "#e0ecff" : "#ffffff";
    ctx.beginPath(); ctx.roundRect(24, card.top, 492, card.height, 16); ctx.fill();
    ctx.fillStyle = person ? "#315c9c" : "#546173"; ctx.font = "600 14px system-ui, sans-serif";
    ctx.fillText(card.row.label, 44, card.top + 29);
    ctx.fillStyle = "#182537"; ctx.font = font;
    card.lines.forEach(function (line, i) { ctx.fillText(line, 44, card.top + 59 + i * 29, 452); });
  });
  return canvas;
}

function openMessageImage() {
  var target = chatTarget(), query = new URLSearchParams({ image: "1", agent: chat.agentId, conversation: chat.conversation });
  var dialog = el("dialog", "message-image"), heading = el("h2"), note = el("div", "image-note"), list = el("div", "image-list"), actions = el("div", "image-actions");
  var rows = [], selected = new Set(), controller = new AbortController();
  var title = t("ui.next.image.title");
  dialog.setAttribute("aria-label", title); note.setAttribute("role", "status");
  dialog.append(heading, note, list, actions);
  function button(label, fn, main) {
    var b = el("button", main ? "act-primary image-main" : "act", label);
    b.onclick = fn;
    return b;
  }
  function stage(name, hint) {
    heading.textContent = name; note.textContent = hint;
    list.replaceChildren(); actions.replaceChildren(button(t("ui.next.act.cancel"), function () { dialog.close(); }));
  }
  function read(ids) {
    var params = new URLSearchParams(query);
    ids.forEach(function (id) { params.append("message", id); });
    return getJson("/api/transcript?" + params, controller.signal).then(function (data) {
      if (!dialog.open || target !== chatTarget() || !Array.isArray(data.items)) throw new Error();
      return data.items;
    });
  }
  function unavailable(error) {
    if (!dialog.open) return;
    var status = error && error.status;
    var key = status === 403 ? "denied" : status === 404 ? "changed" : "unavailable";
    stage(title, status === 401 ? "" : t("ui.next.image." + key));
    if (status === 401) list.append(signInAgainNotice(t("ui.next.image.signedOut")));
    if (selected.size) list.append(el("p", "", t("ui.next.image.reapply")));
    rows = []; selected.clear();
    if (status === 401) return;
    actions.append(button(t("ui.next.system.retry"), load, true));
  }
  function load() {
    selected.clear(); stage(title, t("ui.next.image.loading"));
    read([]).then(function (items) {
      rows = items.map(function (row) {
        return { original: row, kind: row.kind, text: row.text, label: row.kind === "person" ? t("ui.next.image.person") : t("ui.next.image.agent") };
      });
      choose();
    }).catch(unavailable);
  }
  function picked() { return rows.filter(function (row) { return selected.has(row); }); }
  function choose() {
    stage(title, rows.length ? t("ui.next.image.choose") : t("ui.next.image.empty"));
    if (!rows.length) return;
    var nextButton = button("", edit, true);
    function count() {
      nextButton.disabled = !selected.size;
      nextButton.textContent = t("ui.next.image.edit", { n: selected.size });
    }
    rows.forEach(function (row) {
      var label = el("label"), box = el("input");
      box.type = "checkbox"; box.checked = selected.has(row);
      box.onchange = function () {
        if (box.checked && selected.size >= 50) { box.checked = false; note.textContent = t("ui.next.image.limit"); return; }
        if (box.checked) selected.add(row); else selected.delete(row);
        note.textContent = t("ui.next.image.choose"); count();
      };
      label.append(box, el("span", "", row.label + " · " + row.text)); list.append(label);
    });
    count(); actions.append(nextButton); list.scrollTop = list.scrollHeight;
  }
  function edit() {
    stage(title, t("ui.next.image.maskHint"));
    picked().forEach(function (row) {
      var section = el("div", "image-editor"), area = el("textarea");
      area.readOnly = true; area.value = row.text; area.rows = Math.min(8, 2 + Math.floor(row.text.length / 42));
      area.setAttribute("aria-label", row.label);
      section.append(el("strong", "", row.label), area, button(t("ui.next.image.mask"), function () {
        if (area.selectionStart === area.selectionEnd) { area.focus(); note.textContent = t("ui.next.image.select"); return; }
        area.setRangeText("•••"); row.text = area.value; note.textContent = t("ui.next.image.maskHint");
      }), button(t("ui.next.image.reset"), function () { area.value = row.text = row.original.text; }));
      list.append(section);
    });
    actions.append(button(t("ui.next.image.chooseAgain"), choose), button(t("ui.next.image.preview"), preview, true));
    list.scrollTop = 0;
  }
  function preview() {
    var chosen = picked(), canvas;
    try { canvas = messageCanvas(chosen); } catch { note.textContent = t("ui.next.image.long"); return; }
    stage(t("ui.next.image.preview"), t("ui.next.image.review"));
    list.append(canvas); list.scrollTop = 0;
    var back = button(t("ui.next.image.change"), edit);
    var save = button(t("ui.next.image.save"), function () {
      save.disabled = back.disabled = true;
      canvas.toBlob(function (blob) {
        if (!dialog.open) return;
        if (!blob) { save.disabled = back.disabled = false; note.textContent = t("ui.next.image.long"); return; }
        read(chosen.map(function (row) { return row.original.id; })).then(function (fresh) {
          if (fresh.length !== chosen.length || chosen.some(function (row, i) {
            return row.original.id !== fresh[i].id || row.original.kind !== fresh[i].kind || row.original.text !== fresh[i].text;
          })) return unavailable({ status: 404 });
          var link = el("a"), url = URL.createObjectURL(blob);
          link.href = url; link.download = "LumenBox.png"; dialog.append(link); link.click(); dialog.close();
          setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
        }).catch(unavailable);
      }, "image/png");
    }, true);
    actions.append(back, save);
  }
  dialog.onclose = function () { controller.abort(); dialog.remove(); };
  document.body.append(dialog); dialog.showModal(); load();
}
`;
