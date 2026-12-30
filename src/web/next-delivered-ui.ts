/**
 * Delivered files on the page (INV-2740, docs/121 §7): one entry per file, the newest delivery with the earlier ones
 * as versions under it, each opened where it stands — the preview the conversation card had, the kept copy shown in
 * the page — with download as a second action. The work panel, the Review tab and the card draw from here, so a
 * file looks and opens the same wherever it is met. A press never relies on the browser's download handling: in the
 * desktop app a download is a save dialog at best, never the file opened.
 *
 * A path in the conversation that names a delivered file opens the newest kept copy (`openDeliveredPath`, called by
 * the workspace-path linkifier); a path nobody delivered opens the box's file, as before.
 */
import { DOCKER_WORK } from "../host/box-paths.ts";
import { deliveredFiles, deliveredWhere } from "../host/delivered-files.ts";

export const NEXT_DELIVERED_JS = `
/** The box's work directory where a record does not say its own (delivered-files.ts). */
var DELIVERED_WORK = ${JSON.stringify(DOCKER_WORK)};
${deliveredWhere.toString()}
${deliveredFiles.toString()}

var PREVIEW_KIND = { png: "image", jpg: "image", jpeg: "image", gif: "image", webp: "image", mp4: "video", webm: "video", md: "text", txt: "text", csv: "text", json: "text", log: "text" };
// A preview node belongs to one surface: appending it on a redraw would move it out of the other. They are kept by surface in the page's store (store.ui.deliveredPreviews, page-store.ts).

function deliverableAddress(taskId, id) { return "/api/tasks/deliverable?task=" + encodeURIComponent(taskId) + "&id=" + encodeURIComponent(id); }

// Match the first visible block, not scrollTop: lines wrap differently in the two views.
function openDeliveryReader(shown, bar, name) {
  var panelBody = shown.closest("#panel-inner"), source = panelBody || shown;
  var dialog = el("dialog", "delivery-reader"), header = el("div", "delivery-bar"), exit = el("button", "act", t("ui.next.delivered.exit"));
  var copy = shown.cloneNode(true);
  dialog.setAttribute("aria-label", name);
  header.append(el("strong", "", name), bar.querySelector("a[download]").cloneNode(true), exit);
  dialog.append(header, copy);
  document.body.appendChild(dialog);
  function align(from, top, to, scroller, inset) {
    var index = Array.from(from.children).findIndex(function (node) { return node.getBoundingClientRect().bottom > top + 1; });
    var before = (from.children[index] || from).getBoundingClientRect(), after = (to.children[index] || to).getBoundingClientRect();
    // Plain text has no block children. Its own bounding box stays still as its contents scroll.
    var fraction = index < 0 ? (top - before.top + from.scrollTop) / Math.max(1, from.scrollHeight) : (top - before.top) / Math.max(1, before.height);
    var offset = index < 0 ? fraction * to.scrollHeight - to.scrollTop : fraction * after.height;
    scroller.scrollTop += after.top + offset - inset;
  }
  function inlineTop() { return panelBody ? panelBody.getBoundingClientRect().top + bar.offsetHeight : shown.getBoundingClientRect().top; }
  dialog.showModal();
  if (panelBody ? shown.getBoundingClientRect().top < inlineTop() : shown.scrollTop > 0) {
    align(shown, inlineTop(), copy, dialog, header.getBoundingClientRect().bottom);
  }
  var start = dialog.scrollTop;
  function close() {
    if (shown.isConnected && dialog.scrollTop !== start) align(copy, header.getBoundingClientRect().bottom, shown, source, inlineTop());
    dialog.close();
    dialog.remove();
  }
  exit.onclick = close;
  dialog.oncancel = function (event) { event.preventDefault(); close(); };
  dialog.onkeydown = function (event) { event.stopPropagation(); };
}

/** The kept copy of one delivery, shown in place: a picture, a recording or a text; anything else says so. Download is under it. */
function deliverablePreview(taskId, file) {
  var address = deliverableAddress(taskId, file.id), kind = PREVIEW_KIND[String(file.name || "").split(".").pop().toLowerCase()];
  var box = el("div", "preview"), save = el("a", "", t("ui.next.need.download"));
  save.href = address; save.setAttribute("download", file.name || "");
  // A text or a picture takes comments where they point (INV-3346, next-comments-ui.ts); a recording does not, yet.
  var state = kind === "text" || kind === "image" ? commentState({ kind: "deliverable", taskId: taskId, deliveryId: file.id, name: file.name }) : null;
  var toggle = el("button", "act", t("ui.next.comments.toggle")), hint = el("div", "why", t(kind === "image" ? "ui.next.comments.hintImage" : "ui.next.comments.hintText"));
  hint.hidden = true; toggle.classList.add("comment-toggle");
  if (state) { state.on = false; state.toggled = null; state.marks = null; } // a preview drawn again starts reading, not commenting
  if (kind === "text") {
    var bar = el("div", "delivery-bar");
    save.classList.add("act");
    bar.appendChild(save); bar.appendChild(toggle);
    var loading = el("div", "delivery-loading why", t("ui.next.delivered.loading"));
    box.appendChild(bar); box.appendChild(loading);
    toggle.disabled = true;
    fetch(address + "&inline=1").then(function (got) { return got.text(); }).then(function (text) {
      var shown = /\\.md$/i.test(file.name) ? rich(text.slice(0, 20000), "report") : el("pre", "", text.slice(0, 20000)), lines = null;
      var expand = el("button", "act", t("ui.next.delivered.expand"));
      expand.onclick = function () { openDeliveryReader(shown, bar, file.name); };
      bar.appendChild(expand);
      toggle.disabled = false;
      box.insertBefore(shown, loading); loading.remove();
      state.toggled = function () {
        expand.hidden = state.on;
        if (!lines) lines = commentableText(state, text.slice(0, 20000), /\\.csv$/i.test(file.name));
        (state.on ? shown : lines).replaceWith(state.on ? lines : shown);
      };
    }, function (error) { loading.remove(); failed(error); });
  } else if (kind) {
    var media = document.createElement(kind === "image" ? "img" : "video");
    media.src = address + "&inline=1"; media.alt = file.name; if (kind === "video") media.controls = true;
    box.appendChild(kind === "image" ? commentablePicture(state, media) : media);
  } else box.appendChild(el("p", "why", t("ui.next.delivered.noPreview")));
  if (kind !== "text") box.appendChild(save);
  if (!state) return box;
  toggle.addEventListener("click", function () {
    state.on = !state.on;
    toggle.textContent = t(state.on ? "ui.next.comments.stop" : "ui.next.comments.toggle"); hint.hidden = !state.on;
    if (state.toggled) state.toggled();
  });
  if (kind !== "text") box.appendChild(toggle);
  box.appendChild(hint); box.appendChild(state.box);
  loadComments(state);
  return box;
}

/** Opens or closes a delivery's preview under a row; the open ones are kept by key so a redraw keeps them open. */
function toggleDelivered(button, under, taskId, file, previews = need.previews) {
  var key = taskId + "/" + file.id, shown = previews[key];
  if (shown) { shown.remove(); delete previews[key]; button.setAttribute("aria-expanded", "false"); return; }
  shown = previews[key] = deliverablePreview(taskId, file);
  if (under.dataset.latestId === file.id) shown.dataset.newest = "true";
  under.appendChild(shown); button.setAttribute("aria-expanded", "true");
}

function deliveredWhen(iso) {
  var at = new Date(iso || "");
  return isNaN(at.getTime()) ? "" : at.toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

/** One file: its row (where it is, what it is, its size) opens it; then download; then its earlier versions, each opened the same way. */
function deliveredEntry(taskId, file, previews, showFolder) {
  var box = el("div", "delivered"), row = el("div", "delivered-row"), open = el("button", "file"), newest = file.newest;
  box.dataset.where = file.where;
  open.setAttribute("aria-expanded", "false");
  documentLabel(open, file.where, newest.size, newest.note, showFolder);
  var save = el("a", "act", t("ui.next.need.download"));
  save.href = deliverableAddress(taskId, newest.id); save.setAttribute("download", newest.name || "");
  row.appendChild(open); row.appendChild(save); box.appendChild(row);
  if (newest.comparisons) {
    var checks = newest.comparisons;
    if (!checks.length) box.appendChild(el("div", "why", t("ui.next.delivered.absent")));
    checks.forEach(function (check) {
      var args = { file: check.entry || newest.name };
      var msg = check.status === "pending" ? t("ui.next.delivered.pending", args) :
        check.mode === "extract" && check.status === "equal" ? t("ui.next.delivered.valuesMatch", args) :
        check.mode === "extract" && check.status === "different" ? t("ui.next.delivered.valuesDiffer", args) :
        check.status === "equal" ? t("ui.next.delivered.equal", args) : check.status === "different" ? t("ui.next.delivered.different", args) :
        check.status === "changed" ? t("ui.next.delivered.changed", args) : t("ui.next.delivered.failed", args);
      box.appendChild(el("div", "why", msg));
    });
  }
  file.said.forEach(function (line) { box.appendChild(el("div", "why", line)); });
  var under = el("div", "embeds");
  under.dataset.latestId = newest.id;
  open.addEventListener("click", function () { toggleDelivered(open, under, taskId, newest, previews); });
  if (file.versions.length) {
    var fold = el("details", "versions");
    fold.appendChild(el("summary", "", t("ui.next.delivered.versions", { n: file.versions.length + 1 })));
    [newest].concat(file.versions).forEach(function (version, index) {
      var line = el("button", "version", [deliveredWhen(version.at), index === 0 ? t("ui.next.delivered.newest") : "", version.note || ""].filter(Boolean).join(" · "));
      line.setAttribute("aria-expanded", "false");
      line.addEventListener("click", function () { toggleDelivered(line, under, taskId, version, previews); });
      fold.appendChild(line);
    });
    box.appendChild(fold);
  }
  box.appendChild(under);
  [newest].concat(file.versions).forEach(function (version) {
    var kept = previews[taskId + "/" + version.id];
    if (!kept) return;
    kept.dataset.newest = String(version === newest);
    under.appendChild(kept);
    if (version === newest) open.setAttribute("aria-expanded", "true");
  });
  return box;
}

/** A task's files as entries into a box, and what is left of its evidence: lines that name no delivered file, as text. */
function deliveredInto(box, task, evidence, surface) {
  if (task.comparison && task.comparison !== "equal") box.appendChild(el("div", "why", t("ui.next.delivered.incomplete")));
  var read = deliveredFiles(task.deliverables || [], evidence || [], DELIVERED_WORK);
  var names = new Map();
  read.files.forEach(function (file) {
    var name = file.where.split("/").pop();
    names.set(name, (names.get(name) || 0) + 1);
  });
  read.files.forEach(function (file) {
    box.appendChild(deliveredEntry(task.id, file, store.ui.deliveredPreviews[surface], names.get(file.where.split("/").pop()) > 1));
  });
  read.evidence.forEach(function (line) { box.appendChild(el("div", "evidence", line)); });
  return read;
}

/**
 * A path in the conversation that was delivered: the newest kept copy, opened on its work's panel. False when nobody
 * delivered it, and the box's file opens as before. Read from the rows the page holds for this agent.
 */
function openDeliveredPath(path, agentId, boxId) {
  var root = (typeof workspacePathRoots !== "undefined" && workspacePathRoots.get(boxId)) || DELIVERED_WORK, best = null;
  taskRows().forEach(function (row) {
    if (row.assigneeId !== agentId) return;
    (row.deliverables || []).forEach(function (item) {
      if (root + "/" + deliveredWhere(item, root) !== path) return;
      if (!best || String(item.at || "") >= String(best.item.at || "")) best = { row: row, item: item };
    });
  });
  if (!best) return false;
  openDeliveredFile(best.row.id, best.item);
  return true;
}

function openDeliveredFile(taskId, file) {
  var key = taskId + "/" + file.id;
  if (!store.ui.deliveredPreviews.panel[key]) store.ui.deliveredPreviews.panel[key] = deliverablePreview(taskId, file);
  openPanel(taskId, store.ui.deliveredPreviews.panel[key]);
}
`;
