/**
 * Giving an agent a file in its conversation (INV-2492). Conventions followed, as every mainstream chat product does it:
 *   - three ways in, one path: "+" beside the message box → "Upload a file…", a file dropped on the conversation, a file or a
 *     screenshot pasted into the box. A drag that carries no file is left alone;
 *   - chosen files are small chips above the message box until sent: name, size, upload progress, × to remove (or cancel while
 *     it uploads), and on a failure the reason with Retry; any type, up to 200 MB (a picture 10 MB);
 *   - they go with the next message, with or without words; with files and no words the button is Send, never Stop;
 *   - sent, they are in the person's own bubble: a picture as a thumbnail, any other file as a card, each opening the file.
 *
 * Each file uploads as soon as it is chosen (`POST /api/upload`, upload-routes.ts — the phone's path under it): the server
 * decides where it lands and checks again what the page checks first (size, kind, count). The message names the uploads
 * (`attachments`), and the agent is told each file's path, type and size. Nothing here names a path to the server.
 */
import { PAGE_FILE_MAX_BYTES } from "./conversation-uploads.ts";
import { NEXT_PASTED_CSS } from "./next-pasted-ui.ts";

export const NEXT_ATTACH_CSS = `${NEXT_PASTED_CSS}
.attachrow { max-width: 780px; margin: 0 auto 6px; display: flex; flex-wrap: wrap; gap: 6px; }
.attachrow[hidden] { display: none; }
.achip { display: inline-flex; align-items: center; gap: 6px; max-width: 280px; padding: 4px 6px 4px 8px; border: 1px solid var(--border-strong); border-radius: 10px; background: var(--surface); font-size: 12.5px; }
.achip .nm { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 500; }
.achip .sz { color: var(--muted); white-space: nowrap; } .achip-bad { border-color: var(--warn); background: var(--warn-soft); } .achip-bad .sz { color: var(--warn); white-space: normal; }
.achip img { width: 28px; height: 28px; object-fit: cover; border-radius: 6px; flex: none; }
.achip button { border: 0; background: none; cursor: pointer; color: var(--muted); font: inherit; padding: 0 4px; } .achip button:hover { color: var(--text); }
.achip .retry { color: var(--text); text-decoration: underline; }
.attachnote { max-width: 780px; margin: 0 auto 6px; font-size: 12.5px; color: var(--muted); display: flex; gap: 8px; align-items: center; }
.attachnote[hidden] { display: none; }
main.dropping { position: relative; }
main.dropping::after {
  content: attr(data-drop); position: absolute; inset: 8px; display: flex; align-items: center; justify-content: center; border: 2px dashed var(--text);
  border-radius: 14px; background: color-mix(in srgb, var(--surface) 88%, transparent); font-size: 15px; z-index: 40; pointer-events: none;
}
.msg-me .handed { display: flex; flex-wrap: wrap; align-items: flex-start; gap: 6px; margin-top: 6px; } .msg-me .handed:first-child { margin-top: 0; }
.msg-me .handed a { display: inline-flex; align-items: center; gap: 6px; color: inherit; text-decoration: none; font-size: 13px; line-height: 20px; max-width: 100%; }
.msg-me .handed a:hover { text-decoration: underline; }
.msg-me .handed .file-type-icon { flex: none; width: 16px; height: 16px; }
.msg-me .handed .file-type-icon--pdf { color: var(--bad); }
.msg-files { display: flex; align-items: center; flex-wrap: wrap; gap: 4px 12px; margin-top: 8px; }
.msg-files .handed { min-width: 0; max-width: 100%; }
.msg-files .msg-time { margin: 0 0 0 auto; }
.msg-me .handed a span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; } .msg-me .handed a .sz { color: var(--muted); flex: none; }
.msg-me .handed a.pic { padding: 0; background: none; } .msg-me .handed img { display: block; max-width: 180px; max-height: 140px; border-radius: 8px; }
`;

export const NEXT_ATTACH_JS = `
var attach = { items: [], seq: 0, drag: 0, note: "" };
var ATTACH_MAX = 10, ATTACH_IMAGE_MAX = 10 * 1024 * 1024, ATTACH_FILE_MAX = ${PAGE_FILE_MAX_BYTES}; // the server's one place (conversation-uploads.ts)
var ATTACH_IMAGES = ["image/png", "image/jpeg", "image/gif", "image/webp", "image/heic", "image/heif"];

/** The files waiting to go with this conversation's next message. */
function attachHere() { var key = chatComposer.key; return attach.items.filter(function (item) { return item.key === key; }); }
function attachCount() { return attachHere().length; }

/** What the server would refuse, said before anything is sent: the same rules (conversation-uploads.ts). Any type is taken. */
function attachRefusal(type, size) {
  return size > (ATTACH_IMAGES.indexOf(type) >= 0 ? ATTACH_IMAGE_MAX : ATTACH_FILE_MAX) ? t("ui.attach.tooLarge") : "";
}

function attachBox() { var agent = next.agents[chat.agentId]; return agent ? boxById(agent.boxId) : null; }
function attachStopped() { var box = attachBox(); return !!box && box.connected === false; }

/** Files from the picker, a drop or a paste: each a chip, and each uploading at once unless it would be refused. */
function attachFiles(list) {
  if (!chat.agentId || watchOnly()) return;
  var files = Array.prototype.slice.call(list || []), room = ATTACH_MAX - attachCount();
  attach.note = files.length > room ? t("ui.attach.tooMany", { n: ATTACH_MAX }) : "";
  files.slice(0, Math.max(room, 0)).forEach(function (file) {
    var type = file.type || "application/octet-stream";
    var item = { local: ++attach.seq, key: chatComposer.key, agentId: chat.agentId, conversation: chat.conversation, file: file, name: file.name || "file", size: file.size, type: type };
    if (type.indexOf("image/") === 0 && window.URL && URL.createObjectURL) item.thumb = URL.createObjectURL(file);
    item.refused = attachRefusal(type, file.size);
    attach.items.push(item);
    if (!item.refused) attachUpload(item);
    else { journeyShare(item.key); journeyShare(item.key, "failure", "invalid"); }
  });
  renderAttach(); renderStopSend();
}

/** One upload, with progress and a way to cancel it: XMLHttpRequest, because fetch says neither. */
function attachUpload(item) {
  journeyShare(item.key);
  item.failed = ""; item.progress = 0; item.upload = null; item.placing = false;
  if (attachStopped()) { journeyShare(item.key, "failure", "unavailable"); item.failed = t("ui.attach.stoppedChip"); item.stopped = true; return; }
  item.stopped = false;
  var request = new XMLHttpRequest(), query = "agent=" + encodeURIComponent(item.agentId) + "&conversation=" + encodeURIComponent(item.conversation) + "&name=" + encodeURIComponent(item.name);
  item.request = request;
  request.open("POST", "/api/upload?" + query);
  request.setRequestHeader("content-type", item.type); request.setRequestHeader("accept-language", "{{@locale}}");
  request.upload.onprogress = function (event) { if (event.lengthComputable) { item.progress = Math.floor((event.loaded / event.total) * 100); renderAttach(); } };
  // Every byte is with the server: what is left is putting it in the sandbox, said as such rather than as a stuck 100%.
  request.upload.onload = function () { item.placing = true; renderAttach(); };
  request.onload = function () {
    item.request = null;
    var body = {}; try { body = JSON.parse(request.responseText || "{}"); } catch (error) {}
    if (request.status === 200 && body.id) item.upload = body;
    else { journeyShare(item.key, "failure", "other"); item.failed = body.error || String(request.status); item.stopped = body.code === "box-not-running"; }
    renderAttach(); renderStopSend();
  };
  request.onerror = function () { journeyShare(item.key, "failure", "network"); item.request = null; item.failed = t("ui.next.chat.sendOffline"); renderAttach(); };
  request.send(item.file);
}

function attachDrop(item) {
  if (item.request) item.request.abort();
  if (item.thumb) URL.revokeObjectURL(item.thumb);
  attach.items = attach.items.filter(function (other) { return other !== item; });
  if (!attach.items.some(function (other) { return other.key === item.key; })) journeyShare(item.key, "interrupted", "cancelled");
  renderAttach(); renderStopSend();
}

/** What a send takes: the uploads of this conversation, or why it cannot go yet. Those it takes are cleared by attachSent. */
function attachReady() {
  var here = attachHere();
  if (here.some(function (item) { return item.request; })) return { wait: t("ui.attach.waitUpload") };
  if (here.some(function (item) { return !item.upload; })) return { wait: t("ui.attach.fixFailed") };
  return { ids: here.map(function (item) { return item.upload.id; }), handed: here.map(function (item) { return { path: item.upload.path, name: item.upload.name, mimeType: item.upload.mimeType, sizeBytes: item.upload.sizeBytes }; }) };
}
function attachSent(ids) {
  attach.items.filter(function (item) { return item.upload && ids.indexOf(item.upload.id) >= 0; }).forEach(function (item) { if (item.thumb) URL.revokeObjectURL(item.thumb); });
  attach.items = attach.items.filter(function (item) { return !(item.upload && ids.indexOf(item.upload.id) >= 0); });
  attach.note = ""; renderAttach();
}

function attachChip(item) {
  var chip = el("div", "achip" + (item.refused || item.failed ? " achip-bad" : "")), x = el("button", "", "×");
  chip.title = item.name;
  if (item.thumb) { var picture = el("img"); picture.src = item.thumb; picture.alt = ""; chip.appendChild(picture); }
  chip.appendChild(el("span", "nm", item.name));
  var going = item.placing ? t("ui.attach.placing") : t("ui.attach.uploading", { n: item.progress || 0 });
  var state = item.refused || item.failed || (item.request ? going : bytes(item.size));
  chip.appendChild(el("span", "sz", state));
  if (item.failed) {
    var again = el("button", "retry", t("ui.attach.retry")); again.type = "button";
    again.addEventListener("click", function () { attachUpload(item); renderAttach(); renderStopSend(); });
    chip.appendChild(again);
  }
  x.type = "button"; x.setAttribute("aria-label", t(item.request ? "ui.attach.cancel" : "ui.attach.remove", { name: item.name }));
  x.addEventListener("click", function () { attachDrop(item); });
  chip.appendChild(x);
  return chip;
}

/** The chips, and above them what needs saying: too many, or a sandbox that is not running (with its Start where it has one). */
function renderAttach() {
  var row = $("attach-row"), note = $("attach-note"), here = attachHere(), box = attachBox();
  // The sandbox came back: what failed only because it was not running goes up now.
  if (!attachStopped()) here.forEach(function (item) { if (item.stopped && !item.request) { attachUpload(item); } });
  row.replaceChildren(); row.hidden = here.length === 0;
  here.forEach(function (item) { row.appendChild(attachChip(item)); });
  note.replaceChildren();
  var stopped = here.some(function (item) { return item.stopped; });
  if (stopped) {
    note.appendChild(el("span", "", t("ui.attach.stopped")));
    if (box && box.id === boxes.own && canOperateInstallation() && !(boxes.state && boxes.state.backend === "kubernetes")) {
      var start = el("button", "act", t(boxes.starting ? "ui.next.box.starting" : "ui.next.box.start"));
      start.type = "button"; start.disabled = boxes.starting; start.addEventListener("click", startBox); note.appendChild(start);
    } else note.appendChild(el("span", "", t("ui.attach.stoppedAsk")));
  } else if (attach.note) note.appendChild(el("span", "", attach.note));
  if (here.length) note.appendChild(el("span", "", t("ui.attach.pageOnly")));
  note.hidden = !stopped && !attach.note && !here.length;
}

/** A person's message with what it carried (request-thread.ts withHandedFiles): pictures as thumbnails, files as cards. */
function handedFiles(entry) {
  var list = el("div", "handed"), agent = next.agents[chat.agentId], boxId = agent && agent.boxId;
  entry.handed.forEach(function (file) {
    var link = el("a"), picture = /^image[/]/.test(file.mimeType || "") || /[.](png|jpe?g|gif|webp)$/i.test(file.name);
    var here = file.path.charAt(0) === "/";
    if (here) { link.href = "/api/file?" + (boxId ? "boxId=" + encodeURIComponent(boxId) + "&" : "") + "path=" + encodeURIComponent(file.path); link.target = "_blank"; link.rel = "noopener"; }
    link.title = t("ui.attach.open", { name: file.name });
    if (picture && here) { link.className = "pic"; var img = el("img"); img.src = link.href; img.alt = file.name; img.loading = "lazy"; link.appendChild(img); }
    else {
      link.appendChild(fileTypeIcon(file.name, "file"));
      link.appendChild(el("span", "", file.name));
      if (file.sizeBytes !== undefined) link.appendChild(el("span", "sz", bytes(file.sizeBytes)));
    }
    list.appendChild(link);
  });
  return list;
}

/** Only a drag that carries files is a drop target; text or a link dragged across the page is left alone. */
function carriesFiles(event) { var types = event.dataTransfer && event.dataTransfer.types; return !!types && Array.prototype.indexOf.call(types, "Files") >= 0; }

function attachStart() {
  var main = document.querySelector("main"), input = $("attach-input");
  input.addEventListener("change", function () { attachFiles(input.files); input.value = ""; });
  var dropOk = function (event) { return carriesFiles(event) && next.view === "chat" && !!chat.agentId && !watchOnly(); };
  var leave = function () { attach.drag = 0; main.classList.remove("dropping"); };
  main.addEventListener("dragenter", function (event) {
    if (!dropOk(event)) return;
    event.preventDefault(); attach.drag++;
    main.dataset.drop = t("ui.attach.drop", { name: (next.agents[chat.agentId] || {}).name || "" }); main.classList.add("dropping");
  });
  main.addEventListener("dragover", function (event) { if (dropOk(event)) { event.preventDefault(); event.dataTransfer.dropEffect = "copy"; } });
  main.addEventListener("dragleave", function (event) { if (dropOk(event) && --attach.drag <= 0) leave(); });
  main.addEventListener("drop", function (event) { if (!dropOk(event)) return; event.preventDefault(); leave(); attachFiles(event.dataTransfer.files); $("composer-text").focus(); });
  // A pasted file or screenshot is attached; words pasted with it are pasted as words. Long words alone are the draft's to hold (next-pasted-ui.ts).
  $("composer-text").addEventListener("paste", function (event) {
    var data = event.clipboardData, files = data && data.files && data.files.length ? data.files : null;
    if (!files) return;
    if (!data.getData("text/plain")) event.preventDefault();
    attachFiles(files);
  });
}
`;
