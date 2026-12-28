/**
 * The agent's computer, beside its conversation (INV-1825).
 *
 * Closed by default: a person talks to an agent and looks at its screen when they want to see what
 * it is doing, or at its files when they want what it made. Detail level of docs/99 §6 — one
 * button in the conversation's header, and the same desktop and file endpoints the classic page uses.
 */
export const NEXT_SCREEN_JS = `
var screen2 = {
  places: {}, says: {}, wanted: null, layerFrame: 0, // what is open beside each agent's conversation, and what is being said there (next-beside-ui.ts)
  over: false, // it lies over the conversation: the window does not hold both (next-side-fit-ui.ts)
  turns: 0, // how often what the pane shows was changed (sideSpot, next-place-ui.ts)
  popping: false, poppingTimer: 0, stepping: false, // the browser's back, tied to the pane's (next-place-ui.ts)
  agentId: "", at: {}, folds: {}, drawnKey: "", seek: null, via: null, fileBox: "", fileBoxOf: "", // whose pane it is, where each thing in it was left, what a file was opened from
  open: false, tab: "desktop", filesOf: "session", box: "", dir: "", root: "", entries: [], error: "", filesRequest: 0,
  mine: {}, recording: {}, pinned: {}, preview: "", previewRequest: 0, previewRaw: false,
  previewLoading: false, previewError: "", previewTruncated: false, previewObjectUrl: "", previewObjectUrlUsed: false, text: null, reviewRef: "", reviewOpen: {}, reviewSig: ""
};

/** The sandbox the open agent lives in: the one its Desktop tab shows, so both tabs ask the server about the same one (INV-2493). */
function screenBox() {
  if (screen2.fileBox && screen2.fileBoxOf === chat.agentId) return screen2.fileBox; // a file of a teammate's, whose sandbox is another
  var agent = next.agents[chat.agentId]; return (agent && agent.boxId) || boxes.own || "";
}
function fileHref(path) { return "/api/file?boxId=" + encodeURIComponent(screen2.box) + "&path=" + encodeURIComponent(path); }

function loadFiles(dir, recoverPreviewParent) {
  var box = screenBox(), request = ++screen2.filesRequest;
  if (box !== screen2.box) {
    revokePreviewObjectUrl();
    screen2.box = box; screen2.root = ""; screen2.entries = []; screen2.preview = ""; screen2.text = null; screen2.previewReady = false;
    screen2.previewRequest++; screen2.previewRaw = false; screen2.previewLoading = false; screen2.previewError = ""; screen2.previewFailure = ""; screen2.previewTruncated = false; dir = "";
  }
  if (screen2.preview) selectScreenFile(screen2.preview);
  screen2.dir = dir; screen2.entries = []; screen2.error = ""; screen2.errorCode = ""; screen2.loading = true;
  var known = boxById(box);
  if (known && known.connected === false) screen2.loading = false;
  renderScreen();
  if (!screen2.loading) return;
  getJson("/api/files?boxId=" + encodeURIComponent(box) + (dir ? "&dir=" + encodeURIComponent(dir) : "")).then(function (got) {
    if (request !== screen2.filesRequest || screen2.box !== box || screenBox() !== box) return;
    screen2.dir = got.path || dir || got.root; screen2.root = got.root; screen2.entries = got.entries || []; screen2.loading = false;
    renderScreen();
  }, function (error) {
    if (request !== screen2.filesRequest || screen2.box !== box || screenBox() !== box) return;
    if (error && error.data && typeof error.data.root === "string") screen2.root = error.data.root;
    if (recoverPreviewParent && error && error.status === 404 && dir && dir !== screen2.root) {
      loadFiles(screen2.root || "");
      return;
    }
    screen2.loading = false; screen2.errorCode = error && error.data && error.data.code || (error && (error.status === 503 || error instanceof TypeError) ? "file-unavailable" : "");
    screen2.error = fileErrorText(screen2.errorCode, error && error.status, error && error.message); renderScreen();
  });
}

/** "boxId" is the sandbox the path is in, where that is not this agent's; "beside" says it was pressed in a session on the right, which its back then leads to. */
function openSandboxFile(path, boxId, beside) {
  var own = (next.agents[chat.agentId] || {}).boxId || boxes.own || "", box = boxId || own;
  if (!box || typeof path !== "string" || !path.startsWith("/") || path.endsWith("/") || path.indexOf("\\0") >= 0) return false;
  revokePreviewObjectUrl();
  screen2.via = beside && typeof besideShown === "function" ? besideShown() : null;
  screen2.fileBox = box === own ? "" : box; screen2.fileBoxOf = chat.agentId;
  var parent = path.slice(0, path.lastIndexOf("/")) || "/";
  if (box !== screen2.box) {
    screen2.box = box; screen2.root = ""; screen2.entries = []; screen2.error = ""; screen2.errorCode = ""; screen2.loading = false;
  }
  screen2.open = true; screen2.tab = "files"; screen2.filesOf = "all"; screen2.preview = path; screen2.text = null; screen2.previewReady = false;
  screen2.error = ""; screen2.errorCode = "";
  screen2.previewRequest++; screen2.previewRaw = false; screen2.previewLoading = false; screen2.previewError = ""; screen2.previewTruncated = false;
  screen2.previewFailure = "";
  loadFiles(parent, true);
  return true;
}

function selectScreenFile(path) {
  revokePreviewObjectUrl();
  screen2.preview = path; screen2.text = null; screen2.previewReady = false; screen2.previewRequest++;
  screen2.previewRaw = false; screen2.previewLoading = false; screen2.previewError = ""; screen2.previewFailure = ""; screen2.previewTruncated = false;
}

/** The session a file was opened from, while it is still open for the agent in the middle. */
function fileVia() { return screen2.via && screen2.via.home === chat.agentId && besideHolds(screen2.via) ? screen2.via : null; }
/** The way back from one file: to the session it was opened from, on its own tab, else to the files. */
function previewBack() {
  var via = fileVia(), name = screen2.preview.split("/").pop();
  var back = el("button", "file", "‹ " + (via ? t("ui.next.screen.backTo", { where: besideName(via) }) : name));
  if (via) back.title = name;
  back.addEventListener("click", closeScreenFile);
  return back;
}
function closeScreenFile() {
  var via = fileVia(), away = !!screen2.fileBox;
  screen2.via = null; screen2.fileBox = ""; selectScreenFile("");
  if (via) { screen2.tab = via.tab; renderScreen(); }
  else if (away) loadFiles("");
  else renderScreen();
}

function keepPreviewContext(rendered) {
  rendered.querySelectorAll("a[href]").forEach(function (link) {
    var href = (link.getAttribute("href") || "").toLowerCase();
    if (href.indexOf("http://") === 0 || href.indexOf("https://") === 0 || href.indexOf("//") === 0) { link.target = "_blank"; link.rel = "noopener noreferrer"; }
  });
}

function resolvePreviewImages(rendered) {
  var origin = "http://sandbox.invalid", parent = screen2.preview.slice(0, screen2.preview.lastIndexOf("/") + 1);
  var base = origin + parent.split("/").map(function (segment) { return encodeURIComponent(segment); }).join("/");
  rendered.querySelectorAll("img[src]").forEach(function (image) {
    var src = image.getAttribute("src") || "", colon = src.indexOf(":"), slash = src.indexOf("/");
    if (!src || src.charAt(0) === "/" || src.charAt(0) === "#" || src.charAt(0) === "?" || (colon >= 0 && (slash < 0 || colon < slash))) return;
    var url;
    try { url = new URL(src, base); } catch (error) { return; }
    if (url.origin !== origin) return;
    var path;
    try { path = decodeURIComponent(url.pathname); } catch (error) { return; }
    image.setAttribute("src", fileHref(path) + url.hash);
  });
}

/** A file from the person's machine into the folder being looked at; the agent finds it there. */
function uploadFile(file, folder, box) {
  var path = folder.replace(/\\/$/, "") + "/" + file.name;
  screen2.uploads = (screen2.uploads || Promise.resolve()).then(async function () {
    var base64 = await new Promise(function (resolve, reject) {
      var reader = new FileReader();
      reader.onload = function () { resolve(String(reader.result).split(",")[1] || ""); };
      reader.onerror = reader.onabort = function () { reject(reader.error || new Error(file.name)); };
      reader.readAsDataURL(file);
    });
    // Check the destination again, including earlier files in this batch. Not an atomic create.
    var listing = await getJson("/api/files?boxId=" + encodeURIComponent(box) + "&dir=" + encodeURIComponent(folder));
    if (listing.entries.some(function (item) { return item.name === file.name; }) && !window.confirm(t("ui.next.screen.replace", { path: path }))) return;
    await postJson("/api/file", { path: path, base64: base64 });
    toast(t("ui.next.screen.uploaded", { name: file.name }));
    if (screenBox() === box && screen2.box === box && screen2.dir === folder && !screen2.preview) loadFiles(folder);
  }).catch(failed);
  return screen2.uploads;
}

/** How a file can be shown without leaving the page: as a picture, Markdown, text, or not at all. */
function previewKind(name) {
  var ext = (/\\.([A-Za-z0-9]+)$/.exec(name) || ["", ""])[1].toLowerCase();
  if (["png", "jpg", "jpeg", "gif", "webp", "svg"].indexOf(ext) >= 0) return "image";
  if (["md", "markdown", "mdown", "mkd"].indexOf(ext) >= 0) return "markdown";
  if (["txt", "log", "json", "jsonl", "csv", "tsv", "yaml", "yml", "xml", "html", "css", "js", "ts", "py", "sh", "sql", "toml", "ini", "env"].indexOf(ext) >= 0) return "text";
  return ext ? "other" : "text";
}

function fileErrorText(code, status, fallback) {
  if (code === "work-browsing-needs-update") return fallback || t("ui.next.screen.previewFailed");
  if (code === "file-too-large" || status === 413) return t("ui.next.screen.fileTooLarge");
  if (code === "file-not-found" || status === 404) return t("ui.next.screen.fileNotFound");
  if (code === "file-access-denied" || status === 403) return t("ui.next.screen.fileAccessDenied");
  if (code === "file-unavailable" || code === "box-unavailable" || code === "box-not-running" || status === 503) return t("ui.next.screen.fileUnavailable");
  if (code === "file-read-failed") return t("ui.next.screen.previewFailed");
  return fallback || t("ui.next.screen.previewFailed");
}

function fileResponseCode(status) {
  if (status === 404) return "file-not-found";
  if (status === 403) return "file-access-denied";
  if (status === 413) return "file-too-large";
  if (status === 503) return "file-unavailable";
  return "";
}

function revokePreviewObjectUrl() {
  var url = screen2.previewObjectUrl, used = screen2.previewObjectUrlUsed;
  screen2.previewObjectUrl = ""; screen2.previewObjectUrlUsed = false;
  if (!url) return;
  if (used) setTimeout(function () { URL.revokeObjectURL(url); }, 60000);
  else URL.revokeObjectURL(url);
}

/** One file, looked at in place: what it holds when that can be shown, and always the way back. */
function previewBlock() {
  var box = el("div", "files"), path = screen2.preview, name = path.split("/").pop(), href = fileHref(path), kind = previewKind(name);
  var acts = el("div", "acts");
  box.appendChild(previewBack());
  if (fileVia()) box.appendChild(el("div", "group", name));
  if (screen2.previewError) {
    box.appendChild(el("p", "why", screen2.previewError));
    if (screen2.previewFailure === "file-render-failed") {
      var download = el("a", "act", t("ui.next.template.download"));
      download.href = href + "&download=1"; acts.appendChild(download); box.appendChild(acts);
    } else if (screen2.previewFailure !== "file-not-found" && screen2.previewFailure !== "file-too-large") {
      var retry = el("button", "act", t("ui.next.screen.retryFile"));
      retry.addEventListener("click", function () {
        revokePreviewObjectUrl();
        screen2.previewRequest++; screen2.previewLoading = false; screen2.previewReady = false;
        screen2.previewError = ""; screen2.previewFailure = ""; screen2.text = null; renderScreen();
      });
      box.appendChild(retry);
    }
    return box;
  }
  var appendActions = function (markdownMode) {
    if (markdownMode) {
      var mode = el("button", "act", t(screen2.previewRaw ? "ui.next.screen.showRendered" : "ui.next.screen.showRaw"));
      mode.addEventListener("click", function () { screen2.previewRaw = !screen2.previewRaw; renderScreen(); });
      acts.appendChild(mode);
    }
    var open = el("a", "act", t("ui.next.screen.openFile")), keep = el("a", "act", t("ui.next.template.download"));
    open.href = href + "&download=0"; open.target = "_blank"; open.rel = "noopener"; keep.href = href + "&download=1";
    acts.appendChild(open); acts.appendChild(keep); box.appendChild(acts);
  };
  var appendBinaryActions = function (url) {
    var open = el("a", "act", t("ui.next.screen.openFile")), keep = el("a", "act", t("ui.next.template.download"));
    var rememberUse = function () { if (screen2.preview === path && screen2.previewObjectUrl === url) screen2.previewObjectUrlUsed = true; };
    open.href = url; open.target = "_blank"; open.rel = "noopener";
    keep.href = url; keep.download = name;
    [open, keep].forEach(function (link) { ["click", "auxclick", "contextmenu"].forEach(function (event) { link.addEventListener(event, rememberUse); }); });
    acts.appendChild(open); acts.appendChild(keep); box.appendChild(acts);
  };
  if (kind === "image") {
    var picture = el("img"), boxId = screen2.box, previewRequest = screen2.previewRequest;
    var currentImage = function () { return screen2.preview === path && screen2.box === boxId && screenBox() === boxId && screen2.previewRequest === previewRequest; };
    picture.alt = name;
    picture.addEventListener("load", function () {
      if (!currentImage() || screen2.previewReady) return;
      screen2.previewReady = true; renderScreen();
    });
    picture.addEventListener("error", function () {
      if (!currentImage()) return;
      fetch(href).then(function (response) {
        if (response.ok) return response.blob().then(function () {
          if (!currentImage()) return;
          screen2.previewFailure = "file-render-failed"; screen2.previewError = t("ui.next.screen.imagePreviewFailed"); renderScreen();
        });
        return response.text().then(function (text) {
          var body; try { body = JSON.parse(text); } catch (error) {}
          var problem = new Error(body && body.error ? body.error : String(response.status));
          problem.code = body && body.code || fileResponseCode(response.status);
          problem.status = response.status; throw problem;
        });
      }).catch(function (error) {
        if (!currentImage()) return;
        var code = error && error.code;
        if (!code && error && error.status === 404) code = "file-not-found";
        else if (!code && error && error.status === 403) code = "file-access-denied";
        else if (!code && error && error.status === 413) code = "file-too-large";
        else if (!code && error && error.status === 503) code = "file-unavailable";
        else if (!code) code = error instanceof TypeError ? "file-unavailable" : "file-read-failed";
        screen2.previewFailure = code;
        screen2.previewError = fileErrorText(code, error && error.status, error instanceof TypeError ? t("ui.next.screen.fileUnavailable") : error && error.message); renderScreen();
      });
    });
    picture.src = href;
    if (screen2.previewReady) appendActions(false);
    box.appendChild(picture);
    if (!screen2.previewReady) box.appendChild(el("p", "why", t("ui.next.auto.reading")));
  } else if (kind === "text" || kind === "markdown") {
    if (screen2.text === null) {
      if (!screen2.previewLoading) {
        var boxId = screen2.box, previewRequest = screen2.previewRequest;
        screen2.previewLoading = true;
        fetch(href, { headers: { accept: "application/json", "accept-language": "{{@locale}}" } }).then(function (response) {
          return response.text().then(function (text) {
            if (!response.ok) {
              var body; try { body = JSON.parse(text); } catch (error) {}
              var problem = new Error(body && body.error ? body.error : String(response.status));
              problem.code = body && body.code || fileResponseCode(response.status);
              problem.status = response.status; throw problem;
            }
            return text;
          });
        }).then(function (text) {
          if (screen2.preview !== path || screen2.box !== boxId || screenBox() !== boxId || screen2.previewRequest !== previewRequest) return;
          screen2.previewTruncated = text.length > 200000;
          screen2.text = screen2.previewTruncated ? text.slice(0, 200000) + "\\n…" : text; screen2.previewLoading = false; renderScreen();
        }).catch(function (error) {
          if (screen2.preview !== path || screen2.box !== boxId || screenBox() !== boxId || screen2.previewRequest !== previewRequest) return;
          var code = error && error.code;
          if (!code && error && error.status === 404) code = "file-not-found";
          else if (!code && error && error.status === 403) code = "file-access-denied";
          else if (!code && error && error.status === 503) code = "file-unavailable";
          else if (!code) code = error instanceof TypeError ? "file-unavailable" : "file-read-failed";
          screen2.previewLoading = false; screen2.previewFailure = code;
          screen2.previewError = fileErrorText(code, error && error.status, error instanceof TypeError ? t("ui.next.screen.fileUnavailable") : error && error.message); renderScreen();
        });
      }
      box.appendChild(el("p", "why", t("ui.next.auto.reading")));
    } else {
      appendActions(kind === "markdown");
      if (kind === "markdown" && !screen2.previewRaw && typeof markdown !== "undefined" && markdown) {
        var rendered = el("div", "report"); rendered.innerHTML = markdown.render(screen2.text); keepPreviewContext(rendered); resolvePreviewImages(rendered); box.appendChild(rendered);
      } else { var shown = el("pre", "raw"); shown.textContent = screen2.text; box.appendChild(shown); }
    }
  } else {
    var boxId = screen2.box, previewRequest = screen2.previewRequest;
    var currentFile = function () { return screen2.preview === path && screen2.box === boxId && screenBox() === boxId && screen2.previewRequest === previewRequest; };
    if (screen2.previewReady) appendBinaryActions(screen2.previewObjectUrl);
    else {
      if (!screen2.previewLoading) {
        screen2.previewLoading = true;
        fetch(href, { headers: { accept: "application/json", "accept-language": "{{@locale}}" } }).then(function (response) {
          if (response.ok) return response.blob();
          return response.text().then(function (text) {
            var body; try { body = JSON.parse(text); } catch (error) {}
            var problem = new Error(body && body.error ? body.error : String(response.status));
            problem.code = body && body.code || fileResponseCode(response.status);
            problem.status = response.status; throw problem;
          });
        }).then(function (blob) {
          if (!currentFile()) return;
          screen2.previewObjectUrl = URL.createObjectURL(blob); screen2.previewObjectUrlUsed = false;
          screen2.previewLoading = false; screen2.previewReady = true; renderScreen();
        }).catch(function (error) {
          if (!currentFile()) return;
          revokePreviewObjectUrl();
          var code = error && error.code || fileResponseCode(error && error.status);
          if (!code) code = error instanceof TypeError ? "file-unavailable" : "file-read-failed";
          screen2.previewLoading = false; screen2.previewFailure = code;
          screen2.previewError = fileErrorText(code, error && error.status, error instanceof TypeError ? t("ui.next.screen.fileUnavailable") : error && error.message); renderScreen();
        });
      }
      box.appendChild(el("p", "why", t("ui.next.auto.reading")));
    }
    box.appendChild(el("p", "why", t("ui.next.screen.noPreview")));
  }
  if (screen2.previewTruncated) box.appendChild(el("p", "why", t("ui.next.screen.previewTruncated")));
  return box;
}

function filesParentButton() {
  if (!screen2.dir || !screen2.root || screen2.dir === screen2.root) return null;
  var up = el("button", "file", "‹ " + screen2.dir.slice(screen2.root.length));
  up.addEventListener("click", function () { loadFiles(screen2.dir.replace(/\\/[^\\/]+\\/?$/, "") || screen2.root); });
  return up;
}

function filesBlock() {
  var box = el("div", "files"), sandbox = boxById(screen2.box);
  if (sandbox && sandbox.connected === false) return offlineScreen(sandbox, true);
  box.appendChild(el("p", "why", t("ui.next.screen.filesNote")));
  if (screen2.error) {
    if (screen2.preview) {
      if (screen2.errorCode === "file-access-denied" && screen2.root) return previewBlock();
      box.appendChild(previewBack());
    } else {
      var errorUp = filesParentButton();
      if (errorUp) box.appendChild(errorUp);
    }
    box.appendChild(el("p", "why", screen2.error));
    if (screen2.errorCode !== "file-not-found") {
      var retryFiles = el("button", "act", t("ui.next.screen.retryFile"));
      retryFiles.addEventListener("click", function () { loadFiles(screen2.dir, !!screen2.preview); });
      box.appendChild(retryFiles);
    }
    return box;
  }
  if (screen2.loading) { box.appendChild(el("p", "why", t("ui.next.auto.reading"))); return box; }
  if (screen2.preview) return previewBlock();
  // A file sent from here lands in the installation's own sandbox (POST /api/file): offered only beside that one's files.
  if (screen2.box === boxes.own) {
    var pick = el("button", "act", t("ui.next.screen.upload")), input = el("input");
    input.type = "file"; input.multiple = true; input.hidden = true;
    input.addEventListener("change", function () { Array.prototype.forEach.call(input.files, function (file) { uploadFile(file, screen2.dir, screen2.box); }); input.value = ""; });
    pick.addEventListener("click", function () { input.click(); });
    box.appendChild(pick); box.appendChild(input);
  }
  var up = filesParentButton();
  if (up) box.appendChild(up);
  screen2.entries.slice().sort(function (a, b) { return String(b.modified || "").localeCompare(String(a.modified || "")); }).forEach(function (entry) {
    var path = screen2.dir.replace(/\\/$/, "") + "/" + entry.name, row;
    if (entry.type === "directory") {
      row = el("button", "file");
      row.addEventListener("click", function () { loadFiles(path); });
      row.appendChild(fileTypeIcon(entry.name, "directory"));
      row.appendChild(el("span", "file-name", entry.name + "/")); row.appendChild(el("span", "file-size", ""));
    } else {
      row = el("button", "file");
      row.addEventListener("click", function () { selectScreenFile(path); renderScreen(); });
      row.appendChild(fileTypeIcon(entry.name, entry.type));
      row.appendChild(el("span", "file-name", entry.name)); row.appendChild(el("span", "file-size", bytes(entry.size || 0)));
    }
    box.appendChild(row);
  });
  if (screen2.entries.length === 0) box.appendChild(el("p", "why", t("ui.next.screen.empty")));
  return box;
}

function offlineScreen(box, files) {
  var state = el("section", "screen-offline"), actions = el("div", "acts");
  state.appendChild(el("h2", "group", t("ui.next.screen.offline")));
  state.appendChild(el("p", "", t(files ? "ui.next.screen.offlineFiles" : "ui.next.screen.offlineNote", { name: box.name })));
  if (files && screen2.preview) state.appendChild(previewBack());
  if (box.id === boxes.own && canOperateInstallation() && !(boxes.state && boxes.state.backend === "kubernetes")) {
    var start = el("button", "act-primary", t(boxes.starting ? "ui.next.box.starting" : "ui.next.box.start"));
    start.disabled = boxes.starting;
    start.addEventListener("click", startBox);
    actions.appendChild(start);
    if (boxes.failed) state.appendChild(el("p", "", t("ui.next.box.failed", { why: boxes.failed })));
  }
  var computers = el("button", "act", t("ui.next.screen.computers"));
  computers.addEventListener("click", function () { screen2.open = false; navigateView("boxes"); });
  actions.appendChild(computers); state.appendChild(actions);
  return state;
}

/** The agent the pane is of changed: its own tab comes back, and what the address asked for is opened once its agent is known. */
function screenArrive() {
  if (chat.agentId && screen2.agentId !== chat.agentId) {
    var left = screen2.agentId ? besidePlace(screen2.agentId) : null, come = besidePlace(chat.agentId);
    screen2.agentId = chat.agentId;
    if (left) {
      left.tab = screen2.tab; left.files = sideFilesLeave();
      screen2.tab = come.tab || "desktop"; sideFilesCome(come.files);
    }
  }
  var want = screen2.wanted;
  if (!want || !next.agents[chat.agentId]) return;
  screen2.wanted = null; sideOpenWanted(want);
}
/** What the pane shows, by name, so each thing in it is come back to where it was left. The first folder is one place, before and after the listing names it. */
function screenKey(agent) {
  var top = besideTop(agent), dir = screen2.dir === screen2.root ? "" : screen2.dir;
  return [agent.id, screen2.tab, top ? top.id : screen2.tab !== "files" ? "" : screen2.filesOf === "all" ? screen2.preview || dir : "session"].join("|");
}

/**
 * Keeps what the reader looks at where it is while the middle changes width: the thing they pressed, else the first message on
 * screen. Somebody at the end stays at the end, which the thread does by itself (next-dock-ui.ts).
 */
function holdMiddle() {
  if (next.view !== "chat" || typeof chatScroll === "undefined" || chatScroll.mode === "follow") return null;
  var view = $("view"), box = view.getBoundingClientRect(), shows = function (node) { var at = node.getBoundingClientRect(); return at.bottom > box.top + 1 && at.top < box.bottom; };
  var pressed = document.activeElement, node = pressed && view.contains(pressed) && shows(pressed) ? pressed : Array.prototype.filter.call(view.querySelectorAll("[data-entry-key]"), shows)[0];
  if (!node) return null;
  if (node === pressed) chatStay(); // they are at what they pressed, not on the way to the end (INV-3544)
  var top = node.getBoundingClientRect().top;
  return function () { view.scrollTop += node.getBoundingClientRect().top - top; };
}

/** Draws the pane, and what goes with it: the box a timed task is told things in, the marks on what is open, and the address. */
function renderScreen() {
  var body = $("screen-body"), beside = typeof besideTop === "function";
  if (beside) screenArrive();
  if (beside && screen2.drawnKey && body.clientHeight) screen2.at[screen2.drawnKey] = body.scrollTop;
  var agent = next.agents[chat.agentId], key = beside && agent && screen2.open && next.view === "chat" ? screenKey(agent) : "";
  var turned = key !== screen2.drawnKey, press = beside ? store.ui.answerPress : null;
  if (press && !turned && body.contains(press.on)) { press.redraw = true; return; } // Send is held down here: its button stays until the click is over (holdAnswerPress)
  if (turned) {
    screen2.turns++;
    if (screen2.drawnKey) screen2.folds[screen2.drawnKey] = keepEdits(body).open;
    // A desktop edit can replace or remove the file while its tab is away. Retain the path, never the old bytes.
    if (key && screen2.tab === "files" && screen2.filesOf === "all" && screen2.preview && !besideTop(agent)) selectScreenFile(screen2.preview);
    screen2.drawnKey = key; screen2.seek = key && screen2.at[key] ? { top: screen2.at[key], until: Date.now() + 2000 } : null;
    if (key) body.scrollTop = 0;
  }
  var hold = beside && $("screen").hidden === !!key ? holdMiddle() : null; // opening or closing the pane wraps the conversation's lines again
  drawScreen();
  if (!beside) return;
  if (hold) hold();
  if (turned && screen2.folds[key]) restoreEdits(body, { fields: {}, open: screen2.folds[key], focusedFold: "" });
  if (screen2.seek) { // a list still being read is not long enough yet: tried again as it fills, for a moment
    body.scrollTop = screen2.seek.top;
    if (body.scrollTop >= screen2.seek.top - 1 || Date.now() > screen2.seek.until) screen2.seek = null;
  }
  sideCover(!!key); besideSayDraw(); besideMarks(); if (agent) sideTabMarks(agent); renderSideChips();
  if (!screen2.stepping && !sideHistory()) rememberPlace();
}
function drawScreen() {
  var pane = $("screen"), agent = next.agents[chat.agentId], body = $("screen-body");
  var shown = screen2.open && next.view === "chat" && !!agent;
  pane.hidden = !shown;
  $("screen-toggle").hidden = next.view !== "chat" || !agent;
  $("screen-toggle").setAttribute("aria-pressed", String(shown));
  if (!shown) { body.replaceChildren(); return; }
  if (typeof sideTabCounts === "function") sideTabCounts(agent);
  document.querySelectorAll("[data-screen]").forEach(function (button) {
    button.setAttribute("aria-pressed", String(button.dataset.screen === screen2.tab));
  });
  var open = typeof besideTop === "function" ? besideTop(agent) : null;
  if (open) { if (open.stale) besideRead(open); besideDraw(body, open); return; } // a session opened from this tab, over its list (next-beside-ui.ts)
  // The same four tabs for every agent (INV-3301).
  if (screen2.tab === "routines") { body.replaceChildren(routinesTab(agent)); return; }
  if (screen2.tab === "out") { body.replaceChildren(dispatchedTab(agent)); return; }
  if (screen2.tab === "files") {
    // Files is two readings of one question (INV-3301): what this conversation changed and delivered, and everything in the sandbox.
    var which = filesWhich();
    if (screen2.filesOf === "session") {
      var sig = typeof reviewSignature === "function" ? reviewSignature(agent) : "";
      if (body.lastChild && body.lastChild.className === "review-pane" && screen2.reviewSig === sig) return;
      var savedScroll = body.scrollTop || 0;
      screen2.reviewSig = sig;
      body.replaceChildren(which, typeof reviewBlock === "function" ? reviewBlock(agent) : el("p", "empty", t("ui.next.review.empty")));
      body.scrollTop = savedScroll;
      return;
    }
    if (screen2.box !== screenBox()) loadFiles("");
    if (screen2.preview && fileVia()) body.replaceChildren(filesBlock()); else body.replaceChildren(which, filesBlock()); // one file, read from a session: not the list
    return;
  }
  var box = boxById(agent.boxId);
  if (box && box.connected === false) { body.replaceChildren(offlineScreen(box)); return; }
  // The frame is kept while it shows the same desktop: setting it again restarts the connection.
  var frame = body.querySelector("iframe"), wanted = agent.desktopUrl ? agent.desktopUrl + "&embedded=1" : "";
  if (!wanted) { body.replaceChildren(el("p", "empty", t("ui.next.screen.none"))); return; }
  if (!frame || frame.getAttribute("src") !== wanted) {
    frame = el("iframe"); frame.setAttribute("src", wanted); frame.title = t("ui.next.screen.desktop");
    frame.setAttribute("allow", "clipboard-read; clipboard-write");
    var full = el("a", "why", t("ui.next.screen.full")); full.href = agent.desktopUrl; full.target = "_blank"; full.rel = "noopener";
    var controls = el("div", "screen-controls");
    controls.hidden = true;
    controls.appendChild(full); controls.appendChild(el("div", "desk"));
    frame.addEventListener("load", function () {
      var doc = frame.contentDocument;
      controls.hidden = !doc || doc.URL === "about:blank" || !!doc.documentElement.dataset.desktopState;
    });
    body.replaceChildren(frame, controls);
  }
  body.querySelector(".desk").replaceWith(deskControls(agent));
}

/**
 * The person's hands on the agent's desktop. Taking over tells the box first, so the agent's next
 * write is refused rather than typed into the person's hands; handing back is when it learns from
 * what was shown (INV-404, INV-406).
 */
function deskControls(agent) {
  var box = el("div", "desk"), id = agent.id, mine = !!screen2.mine[id], recording = !!screen2.recording[id];
  var control = function (controller) { return postJson("/api/desktop/control", { agent: id, controller: controller }); };
  var hold = el("button", mine ? "act-primary" : "act", t(mine ? "ui.next.desk.handBack" : "ui.next.desk.take"));
  hold.addEventListener("click", function () {
    hold.disabled = true;
    control(mine ? "agent" : "user").then(function () {
      screen2.mine[id] = !mine;
      if (!mine) window.open(agent.desktopUrl, "_blank", "noopener");
      toast(t(mine ? "ui.next.desk.handedBack" : "ui.next.desk.taken", { name: agent.name })); renderScreen();
    }, function (error) { hold.disabled = false; failed(error); });
  });
  var record = el("button", "act", t(recording ? "ui.next.desk.stopRecording" : "ui.next.desk.record"));
  record.addEventListener("click", function () {
    record.disabled = true;
    postJson("/api/record", { agent: id, action: recording ? "stop" : "start" }).then(function (got) {
      screen2.recording[id] = !recording;
      toast(t(recording ? "ui.next.desk.recorded" : "ui.next.desk.recordingNow", { file: (got && got.file) || "" })); renderScreen();
    }, function (error) { record.disabled = false; failed(error); });
  });
  var text = el("input"), paste = el("button", "act", t("ui.next.desk.paste")), copy = el("button", "act", t("ui.next.desk.copy"));
  text.placeholder = t("ui.next.desk.pastePlaceholder");
  text.setAttribute("aria-label", text.placeholder);
  paste.addEventListener("click", function () {
    if (!text.value) return;
    postJson("/api/clipboard", { agent: id, text: text.value }).then(function () { text.value = ""; toast(t("ui.next.desk.pasted")); }, failed);
  });
  copy.addEventListener("click", function () {
    postJson("/api/clipboard", { agent: id }).then(function (got) {
      var held = String((got && got.text) || "");
      text.value = held;
      // The press is the gesture the browser wants before it lets a page write the clipboard.
      if (held && navigator.clipboard) navigator.clipboard.writeText(held).then(function () { toast(t("ui.next.msg.copied")); }, function () {});
    }, failed);
  });
  // Kept: the desktop is not reclaimed while idle, for something left open on it on purpose.
  var pinned = !!screen2.pinned[id], pin = el("button", "act", t(pinned ? "ui.next.desk.unpin" : "ui.next.desk.pin"));
  pin.addEventListener("click", function () {
    pin.disabled = true;
    postJson("/api/desktop/pin", { agent: id, pinned: !pinned }).then(function () { screen2.pinned[id] = !pinned; renderScreen(); }, function (error) { pin.disabled = false; failed(error); });
  });
  var hands = el("div", "acts"), clip2 = el("div", "acts");
  hands.appendChild(hold); hands.appendChild(record); hands.appendChild(pin);
  clip2.appendChild(text); clip2.appendChild(paste); clip2.appendChild(copy);
  var recordings = el("button", "act", t("ui.next.archive.recordings")), list = el("div", "fold-body");
  list.hidden = true;
  recordings.addEventListener("click", function () {
    if (!list.hidden) { list.hidden = true; return; }
    recordings.disabled = true;
    getJson("/api/recordings?agent=" + encodeURIComponent(id)).then(function (got) {
      recordings.disabled = false; list.hidden = false; list.replaceChildren();
      (got.recordings || []).forEach(function (item) {
        var link = el("a", "act", item.file);
        link.href = "/recording?agent=" + encodeURIComponent(id) + "&name=" + encodeURIComponent(item.file);
        link.target = "_blank"; link.rel = "noopener";
        var row = el("div", "acts"), save = el("a", "act", t("ui.next.need.download"));
        save.href = link.href; save.download = item.file; save.setAttribute("aria-label", t("ui.next.files.download", { name: item.file }));
        row.appendChild(link); row.appendChild(save); list.appendChild(row);
      });
      if (!list.children.length) list.appendChild(el("p", "why", t("ui.next.archive.empty")));
    }, function (error) { recordings.disabled = false; failed(error); });
  });
  hands.appendChild(recordings); box.appendChild(hands); box.appendChild(list); if (mine) box.appendChild(el("p", "why", t("ui.next.desk.mineNote", { name: agent.name })));
  var clipHint = el("p", "why", t("ui.next.desk.clipboardHint"));
  clipHint.append(el("br"), t("ui.next.desk.terminalCopyHint")); box.appendChild(clipHint); box.appendChild(clip2);
  return box;
}

/** Which files the Files tab shows: this conversation's, or all of the sandbox's. */
function filesWhich() {
  var bar = el("div", "files-which"), mine = el("button", "seg", t("ui.next.screen.ofSession")), all = el("button", "seg", t("ui.next.screen.allFiles"));
  mine.type = "button"; mine.setAttribute("aria-pressed", String(screen2.filesOf === "session"));
  all.type = "button"; all.setAttribute("aria-pressed", String(screen2.filesOf === "all"));
  mine.addEventListener("click", function () { screen2.filesOf = "session"; screen2.reviewSig = ""; renderScreen(); });
  all.addEventListener("click", function () { screen2.filesOf = "all"; loadFiles(screen2.dir); });
  bar.appendChild(mine); bar.appendChild(all);
  return bar;
}

function screenStart() {
  sideFitStart();
  $("screen-toggle").addEventListener("click", function () { screen2.open = !screen2.open; renderScreen(); });
  $("screen-close").addEventListener("click", function () { screen2.open = false; renderScreen(); });
  document.querySelectorAll("[data-screen]").forEach(function (button) {
    button.addEventListener("click", function () { screenTab(button.dataset.screen); });
  });
}
/** A tab pressed: what was open in it is still there. The one already shown, pressed again, goes back to its own list. */
function screenTab(tab) {
  if (tab === "routines" && screen2.sideRead && screen2.sideRead.failed) screen2.sideRead = null;
  if (tab === screen2.tab && screen2.open) {
    besideStack(chat.agentId, tab).length = 0;
    if (tab === "files" && screen2.preview) { screen2.via = null; closeScreenFile(); return; }
  }
  screen2.open = true; screen2.tab = tab;
  if (tab === "out" && typeof sideOutStale === "function") sideOutStale(chat.agentId); // come back to: read again
  if (tab === "files" && screen2.filesOf === "all") loadFiles(screen2.dir); else renderScreen();
}
`;
