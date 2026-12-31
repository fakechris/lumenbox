export const NEXT_FILES_JS = `
var workFiles = { box: "", dir: "", root: "", entries: [], loading: false, error: "", request: 0 };

function filesStopped(box) { return !!box && (box.connected === false || !!box.status && box.status !== "ready"); }

function readWorkFiles(box, dir) {
  var request = ++workFiles.request;
  if (workFiles.box !== box) workFiles.root = "";
  var target = typeof boxById === "function" ? boxById(box) : null;
  workFiles.stopped = filesStopped(target);
  if (workFiles.stopped) {
    workFiles.box = box; workFiles.dir = dir; workFiles.entries = []; workFiles.loading = false;
    workFiles.error = t("ui.attach.stoppedChip");
    return;
  }
  workFiles.box = box; workFiles.dir = dir; workFiles.loading = true; workFiles.error = ""; workFiles.entries = [];
  getJson("/api/files?boxId=" + encodeURIComponent(box) + (dir ? "&dir=" + encodeURIComponent(dir) : "")).then(function (result) {
    if (request !== workFiles.request) return;
    workFiles.root = result.root; workFiles.dir = result.path; workFiles.entries = result.entries;
    workFiles.loading = false; if (next.view === "files") render();
  }, function (error) {
    if (request !== workFiles.request) return;
    workFiles.error = error.message; workFiles.loading = false; if (next.view === "files") render();
  });
}

var WORKSPACE_SYSTEM_FILES = {
  "agents.md": 1, "soul.md": 1, "memory.md": 1, "user.md": 1, "heartbeat.md": 1,
  "identity.md": 1, "tools.md": 1, "bootstrap.md": 1, "claude.md": 1,
};
var WORKSPACE_SYSTEM_DIRS = { "memory": 1, "subagents": 1, ".agentbox": 1, ".lumenbox": 1 };

function isSystemWorkspaceEntry(entry) {
  var name = String((entry && entry.name) || ""), lower = name.toLowerCase(), type = workFileType(entry);
  if (!name) return false;
  if (name.charAt(0) === ".") return true;
  if (type === "directory") return !!WORKSPACE_SYSTEM_DIRS[lower];
  return !!WORKSPACE_SYSTEM_FILES[lower];
}

function workFileRow(entry, active, folder) {
  var path = folder.replace(/\\/$/, "") + "/" + entry.name;
  if (workFileType(entry) === "directory") {
    var open = el("button", "file");
    open.appendChild(fileTypeIcon(entry.name, "directory"));
    open.appendChild(el("span", "file-name", entry.name + "/"));
    open.addEventListener("click", function () { readWorkFiles(active.id, path); render(); });
    return open;
  }
  var row = el("div", "file"), name = el("span", "file-name", entry.name + (entry.type === "file" ? " · " + bytes(entry.size) : ""));
  var keep = el("a", "act", t("ui.next.template.download"));
  row.appendChild(fileTypeIcon(entry.name, workFileType(entry)));
  row.appendChild(name);
  keep.href = "/api/file?boxId=" + encodeURIComponent(active.id) + "&path=" + encodeURIComponent(path);
  keep.setAttribute("aria-label", t("ui.next.files.download", { name: entry.name }));
  row.appendChild(keep);
  return row;
}

function workFileType(entry) {
  if (entry.type === "symlink" && entry.target_in_work === true) return entry.target_type;
  return entry.type;
}

function renderFiles(view) {
  var available = boxes.list, active = boxById(workFiles.box);
  if (!active) {
    var linked = typeof location !== "undefined" && new URLSearchParams(location.search).get("fileBox");
    active = linked ? boxById(linked) : boxById(chat.box) || boxById(boxes.own) || (available.length === 1 && available[0]);
    if (!active) {
      if (workFiles.box) { workFiles.request++; workFiles.box = ""; workFiles.entries = []; }
      if (!available.length) view.appendChild(el("p", "empty", t("ui.next.files.noBoxes")));
      available.forEach(function (box) {
        var button = el("button", "act", box.name);
        button.addEventListener("click", function () { readWorkFiles(box.id, ""); render(); });
        view.appendChild(button);
      });
      return;
    }
    readWorkFiles(active.id, "");
  } else if (workFiles.stopped !== filesStopped(active)) {
    readWorkFiles(active.id, workFiles.dir);
  }
  var list = el("div", "list"), controls = el("div", "acts"), label = el("label", "", t("ui.next.files.box") + " ");
  list.classList.add("setting");
  var select = el("select"), refresh = el("button", "act", t("ui.next.files.refresh"));
  available.forEach(function (box) {
    var pick = el("option", "", box.name); pick.value = box.id; pick.selected = box.id === active.id;
    select.appendChild(pick);
  });
  select.addEventListener("change", function () { readWorkFiles(select.value, ""); render(); });
  refresh.addEventListener("click", function () { readWorkFiles(active.id, workFiles.dir); render(); });
  refresh.disabled = workFiles.loading;
  label.appendChild(select); controls.appendChild(label); controls.appendChild(refresh); list.appendChild(controls);
  var folder = workFiles.dir;
  if (folder && workFiles.root && folder !== workFiles.root) {
    var parent = el("button", "act", t("ui.next.files.parent"));
    parent.addEventListener("click", function () {
      readWorkFiles(active.id, folder.slice(0, folder.lastIndexOf("/")) || workFiles.root); render();
    });
    controls.appendChild(parent);
    list.appendChild(el("p", "why", folder.slice(workFiles.root.length)));
  }
  if (workFiles.loading || workFiles.error) {
    list.appendChild(el("p", "why", workFiles.loading ? t("ui.next.auto.reading") : workFiles.error));
    if (!workFiles.loading && filesStopped(active) && typeof startBox === "function" && (typeof canOperateInstallation !== "function" || canOperateInstallation())) {
      var startRow = el("div", "acts");
      var startBtn = el("button", "act-primary", t(boxes.starting ? "ui.next.box.starting" : "ui.next.box.start"));
      startBtn.disabled = !!boxes.starting;
      startBtn.addEventListener("click", function () { startBox(); });
      startRow.appendChild(startBtn);
      list.appendChild(startRow);
    }
  } else {
    var entries = workFiles.entries.filter(function (entry) {
      var type = workFileType(entry);
      return type === "directory" || type === "file";
    });
    var atRoot = !folder || !workFiles.root || folder.replace(/\\/+$/, "") === workFiles.root.replace(/\\/+$/, "");
    var primary = [], systemEntries = [];
    entries.forEach(function (entry) {
      if (atRoot && isSystemWorkspaceEntry(entry)) systemEntries.push(entry);
      else primary.push(entry);
    });
    if (!primary.length && !systemEntries.length) list.appendChild(el("p", "why", t("ui.next.screen.empty")));
    primary.forEach(function (entry) { list.appendChild(workFileRow(entry, active, folder)); });
    if (systemEntries.length) {
      var sysFold = el("details", "fold"), sysList = el("div", "files-system-list");
      if (sysFold.classList && sysFold.classList.add) sysFold.classList.add("files-system");
      if (sysFold.dataset) sysFold.dataset.foldKey = "files-system";
      sysFold.appendChild(el("summary", "", t("ui.next.files.systemFiles", { n: systemEntries.length })));
      systemEntries.forEach(function (entry) { sysList.appendChild(workFileRow(entry, active, folder)); });
      sysFold.appendChild(sysList);
      list.appendChild(sysFold);
    }
  }
  view.appendChild(list);
}
`;
