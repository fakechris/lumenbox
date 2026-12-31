export const NEXT_CHAT_PATH_LINKIFIER_JS = `
var workspacePathRoots = new Map();
var workspacePathRootRequests = new Map();

/** "whose" is the agent the words are of, where that is not the one in the middle (a session read on the right). */
function linkifyWorkspacePaths(fragment, boxId, whose, owner) {
  // Live Markdown moves the fragment's children into a persistent message before the root lookup returns.
  var target = owner || fragment;
  if (!target || !boxId || typeof openSandboxFile !== "function") return;
  var agentId = whose || chat.agentId, agent = next.agents[agentId];
  if (!agent || agent.boxId !== boxId) return;
  var textNodes = workspacePathTextNodes(fragment);
  var hasPathText = textNodes.some(function (textNode) {
    return workspacePathCandidate(textNode.nodeValue || "", workspacePathInInlineCode(textNode));
  });
  var anchors = workspacePathAnchorNodes(fragment).filter(workspacePathAnchorCandidate);
  if (!hasPathText && anchors.length === 0) return;
  var anchorStates = anchors.map(function (anchor) { return workspacePathAnchorPrepare(anchor, target, agentId, boxId); });
  workspacePathRoot(boxId).then(function (root) {
    if (!workspacePathTargetCurrent(target, agentId, boxId)) {
      anchorStates.forEach(workspacePathAnchorInvalidate);
      return;
    }
    textNodes.forEach(function (textNode) {
      if (!textNode.parentNode || !workspacePathContains(target, textNode)) return;
      workspacePathReplaceText(textNode, root, boxId, agentId, target);
    });
    anchorStates.forEach(function (state) { workspacePathAnchorResolved(state, root); });
  }, function (error) { anchorStates.forEach(function (state) { workspacePathAnchorRejected(state, error); }); });
}

function workspacePathRoot(boxId) {
  if (workspacePathRoots.has(boxId)) return Promise.resolve(workspacePathRoots.get(boxId));
  if (workspacePathRootRequests.has(boxId)) return workspacePathRootRequests.get(boxId);
  var request = getJson("/api/files?boxId=" + encodeURIComponent(boxId)).then(function (listing) {
    var root = workspacePathRootValue(listing);
    if (!root) throw workspacePathFailure();
    workspacePathRoots.set(boxId, root);
    workspacePathRootRequests.delete(boxId);
    return root;
  }).catch(function (error) {
    var root = workspacePathRootValue(error && error.data);
    if (root) {
      workspacePathRoots.set(boxId, root);
      workspacePathRootRequests.delete(boxId);
      return root;
    }
    workspacePathRootRequests.delete(boxId);
    throw error;
  });
  workspacePathRootRequests.set(boxId, request);
  return request;
}

function workspacePathRootValue(value) {
  var root = value && typeof value.root === "string" ? value.root.replace(/\\/+$/, "") : "";
  return root.length > 1 && root.charAt(0) === "/" ? root : "";
}

function workspacePathAnchorNodes(target) {
  var nodes = [];
  function visit(node) {
    if (node !== target && String(node.tagName || "").toLowerCase() === "a") { nodes.push(node); return; }
    var children = node.childNodes || [];
    for (var index = 0; index < children.length; index++) visit(children[index]);
  }
  visit(target);
  return nodes;
}

function workspacePathAnchorCandidate(anchor) {
  if (anchor.dataset && anchor.dataset.delivered) return false;
  var href = anchor.getAttribute("href") || "";
  return href.length > 1 && href.charAt(0) === "/" && !"/?#".includes(href.charAt(1));
}

function workspacePathTargetCurrent(target, agentId, boxId) {
  var agent = next.agents[agentId];
  var onPage = chat.agentId === agentId || !!(target.closest && target.closest("[data-beside]"));
  return target.isConnected !== false && onPage && !!agent && agent.boxId === boxId;
}

function workspacePathAnchorPrepare(anchor, target, agentId, boxId) {
  var state = { anchor: anchor, target: target, agentId: agentId, boxId: boxId, href: anchor.getAttribute("href") || "", phase: "pending", clicked: false, path: "", error: null };
  anchor.setAttribute("href", "#");
  anchor.setAttribute("aria-busy", "true");
  anchor.addEventListener("click", function (event) {
    if (state.phase === "passthrough") return;
    event.preventDefault();
    if (!workspacePathAnchorCurrent(state)) { workspacePathAnchorInvalidate(state); return; }
    if (state.phase === "ready") { workspacePathAnchorOpen(state); return; }
    if (state.phase === "blocked") { if (state.error) workspacePathAnchorReportError(state.error); return; }
    state.clicked = true;
    if (state.phase === "retry") workspacePathAnchorRetry(state);
  });
  anchor.addEventListener("keydown", function (event) {
    if (state.phase !== "ready" || (event.key !== " " && event.key !== "Spacebar")) return;
    event.preventDefault();
    if (!event.repeat) anchor.click();
  });
  return state;
}

function workspacePathAnchorCurrent(state) {
  return workspacePathTargetCurrent(state.target, state.agentId, state.boxId) && workspacePathContains(state.target, state.anchor);
}

function workspacePathAnchorResolved(state, root) {
  if (!workspacePathAnchorCurrent(state)) { workspacePathAnchorInvalidate(state); return; }
  var result = workspacePathAnchorPath(state.href, root);
  if (result.invalid) {
    state.phase = "blocked"; state.error = workspacePathFailure();
    state.anchor.setAttribute("aria-disabled", "true");
    workspacePathAnchorClearBusy(state.anchor);
    workspacePathAnchorSetTitle(state, state.error);
    if (state.clicked) { state.clicked = false; workspacePathAnchorReportError(state.error); }
    return;
  }
  if (!result.path) {
    state.phase = "passthrough";
    state.anchor.setAttribute("href", state.href);
    workspacePathAnchorClearBusy(state.anchor);
    if (state.clicked) {
      state.clicked = false;
      if (typeof window !== "undefined" && window.location && typeof window.location.assign === "function") window.location.assign(state.href);
    }
    return;
  }
  state.phase = "ready"; state.path = result.path;
  state.anchor.className = "workspace-file-path";
  state.anchor.setAttribute("role", "button"); state.anchor.setAttribute("aria-label", result.path);
  state.anchor.removeAttribute("aria-disabled"); state.anchor.removeAttribute("title");
  var doc = /[.](md|pdf)$/i.exec(result.path);
  if (doc) {
    state.anchor.setAttribute("data-document", doc[1].toUpperCase());
    state.anchor.setAttribute("title", result.path);
  }
  workspacePathAnchorClearBusy(state.anchor);
  if (state.clicked) { state.clicked = false; workspacePathAnchorOpen(state); }
}

function workspacePathAnchorPath(href, root) {
  var end = href.length, query = href.indexOf("?"), hash = href.indexOf("#");
  if (query >= 0 && query < end) end = query;
  if (hash >= 0 && hash < end) end = hash;
  var path;
  try { path = decodeURIComponent(href.slice(0, end)); } catch (error) { return href.slice(0, end).indexOf(root + "/") === 0 ? { invalid: true } : {}; }
  var prefix = root + "/";
  if (path.indexOf(prefix) !== 0) return {};
  if (path.indexOf(String.fromCharCode(0)) >= 0 || !workspacePathValid(path, prefix)) return { invalid: true };
  return { path: path };
}

function workspacePathAnchorRejected(state, error) {
  if (!workspacePathAnchorCurrent(state)) { workspacePathAnchorInvalidate(state); return; }
  state.phase = "retry"; state.error = error;
  workspacePathAnchorClearBusy(state.anchor);
  workspacePathAnchorSetTitle(state, error);
  if (state.clicked) { state.clicked = false; workspacePathAnchorReportError(error); }
}

function workspacePathAnchorRetry(state) {
  state.phase = "pending"; state.error = null;
  state.anchor.removeAttribute("title"); state.anchor.setAttribute("aria-busy", "true");
  workspacePathRoot(state.boxId).then(function (root) { workspacePathAnchorResolved(state, root); }, function (error) { workspacePathAnchorRejected(state, error); });
}

function workspacePathAnchorInvalidate(state) {
  state.phase = "blocked";
  state.anchor.setAttribute("aria-disabled", "true");
  workspacePathAnchorClearBusy(state.anchor);
}

function workspacePathAnchorOpen(state) {
  if (!workspacePathAnchorCurrent(state)) { workspacePathAnchorInvalidate(state); return; }
  if (!openWorkspacePath(state.path, state.agentId, state.boxId, state.target)) workspacePathAnchorReportError(workspacePathFailure());
}

/** A delivered file opens its newest kept copy, the one its work's panel lists (next-delivered-ui.ts, INV-2740); any other path, the box's file. */
function openWorkspacePath(path, agentId, boxId, target) {
  return (typeof openDeliveredPath === "function" && openDeliveredPath(path, agentId, boxId)) || openSandboxFile(path, boxId, !!(target && target.closest && target.closest("[data-beside]")));
}

function workspacePathFailure() {
  return new Error(typeof t === "function" ? t("ui.next.screen.previewFailed") : "");
}

function workspacePathAnchorSetTitle(state, error) {
  var message = error && error.message ? error.message : String(error);
  state.anchor.setAttribute("title", typeof t === "function" ? t("ui.next.failed", { error: message }) : message);
}

function workspacePathAnchorClearBusy(anchor) { anchor.removeAttribute("aria-busy"); }

function workspacePathAnchorReportError(error) { if (typeof failed === "function") failed(error); }

function workspacePathTextNodes(target) {
  var nodes = [];
  function visit(node) {
    if (node.nodeType === 3) {
      var parent = node.parentNode;
      while (parent && parent !== target) {
        var ancestor = String(parent.tagName || "").toLowerCase();
        if (ancestor === "a" || ancestor === "pre") return;
        parent = parent.parentNode;
      }
      if (parent === target && node.nodeValue) nodes.push(node);
      return;
    }
    var tag = String(node.tagName || "").toLowerCase();
    if (tag === "a" || tag === "pre") return;
    var children = node.childNodes || [];
    for (var index = 0; index < children.length; index++) visit(children[index]);
  }
  visit(target);
  return nodes;
}

function workspacePathCandidate(text, inlineCode) {
  if (inlineCode) return text.trim().charAt(0) === "/";
  for (var start = 0; start < text.length; start++) {
    if (text.charAt(start) !== "/") continue;
    var before = start > 0 ? text.charAt(start - 1) : "";
    if (before && !workspacePathBoundary(before)) continue;
    var slash = text.indexOf("/", start + 1);
    if (slash <= start + 1) continue;
    var body = slash + 1;
    while (body < text.length && /\\s/.test(text.charAt(body))) body++;
    if (body < text.length) return true;
  }
  return false;
}

function workspacePathContains(target, node) {
  for (var current = node; current; current = current.parentNode) if (current === target) return true;
  return false;
}

function workspacePathBoundary(character) {
  var code = character.charCodeAt(0);
  return /\\s/.test(character) || code === 34 || code === 39 || code === 96 || "([{<“‘,:;!?：，。；！？、（「『".indexOf(character) >= 0;
}

function workspacePathDelimiter(character) {
  var code = character.charCodeAt(0);
  return /\\s/.test(character) || code === 34 || code === 39 || code === 96 || "<>()[]{}，。；：！？、（）「」『』【】,;:!?".indexOf(character) >= 0;
}

function workspacePathFenceRanges(text) {
  var ranges = [], lines = text.split(String.fromCharCode(10)), offset = 0, open = null;
  lines.forEach(function (line, index) {
    var indent = /^ {0,3}/.exec(line)[0].length, code = line.charCodeAt(indent), length = 0;
    while (line.charCodeAt(indent + length) === code) length++;
    var end = offset + line.length + (index < lines.length - 1 ? 1 : 0);
    if (length >= 3 && (code === 96 || code === 126)) {
      if (!open) open = { code: code, length: length, start: offset };
      else if (open.code === code && length >= open.length && line.slice(indent + length).trim() === "") {
        ranges.push({ start: open.start, end: end });
        open = null;
      }
    }
    offset = end;
  });
  if (open) ranges.push({ start: open.start, end: text.length });
  return ranges;
}

function workspacePathMatches(text, root, inlineCode) {
  if (inlineCode) return workspacePathLiteralMatches(text, root);
  var prefix = root + "/", matches = [], fences = workspacePathFenceRanges(text), fenceIndex = 0, from = 0;
  while (from < text.length) {
    var start = text.indexOf(prefix, from);
    if (start < 0) break;
    while (fenceIndex < fences.length && start >= fences[fenceIndex].end) fenceIndex++;
    if (fenceIndex < fences.length && start >= fences[fenceIndex].start) { from = fences[fenceIndex].end; continue; }
    var before = start > 0 ? text.charAt(start - 1) : "";
    if (before && !workspacePathBoundary(before)) { from = start + prefix.length; continue; }
    var end = start + prefix.length, parentheses = 0;
    while (end < text.length) {
      var character = text.charAt(end);
      if (character === "\\n" || character === "\\r") break;
      if (character === "(") { parentheses++; end++; continue; }
      if (character === ")") { if (parentheses === 0) break; parentheses--; end++; continue; }
      if (/\\s/.test(character)) {
        if (parentheses > 0) { end++; continue; }
        break;
      }
      if (workspacePathDelimiter(character)) break;
      end++;
    }
    var path = text.slice(start, end).replace(/[.,;:!?，。；：！？、）】」』”’]+$/, "");
    if (path.length > prefix.length) {
      if (!workspacePathValid(path, prefix)) { from = start + path.length; continue; }
      matches.push({ start: start, end: start + path.length, path: path });
      from = start + path.length;
    } else from = start + prefix.length;
  }
  return matches;
}

function workspacePathLiteralMatches(text, root) {
  var prefix = root + "/", matches = [], start = 0, end = text.length;
  while (start < end && /\\s/.test(text.charAt(start))) start++;
  while (end > start && /\\s/.test(text.charAt(end - 1))) end--;
  if (text.slice(start, start + prefix.length) !== prefix) return matches;
  while (start < end) {
    var pathEnd = end, nextStart = end;
    for (var cursor = start + prefix.length; cursor < end; cursor++) {
      var separator = text.charAt(cursor);
      if (separator !== "," && !/\\s/.test(separator)) continue;
      var next = separator === "," ? cursor + 1 : cursor;
      while (next < end && /\\s/.test(text.charAt(next))) next++;
      if (text.slice(next, next + prefix.length) === prefix) { pathEnd = cursor; nextStart = next; break; }
    }
    var path = text.slice(start, pathEnd);
    if (workspacePathValid(path, prefix)) matches.push({ start: start, end: pathEnd, path: path });
    if (nextStart === end) break;
    start = nextStart;
  }
  return matches;
}

function workspacePathValid(path, prefix) {
  if (path.length <= prefix.length) return false;
  var segments = path.slice(prefix.length).split("/");
  return !segments.some(function (segment) { return segment === "" || segment === "." || segment === ".."; });
}

function workspacePathInInlineCode(node) {
  for (var parent = node.parentNode; parent; parent = parent.parentNode) {
    if (String(parent.tagName || "").toLowerCase() === "code") return true;
  }
  return false;
}

function workspacePathReplaceText(textNode, root, boxId, agentId, target) {
  var text = textNode.nodeValue, matches = workspacePathMatches(text, root, workspacePathInInlineCode(textNode));
  if (matches.length === 0) return;
  var fragment = document.createDocumentFragment(), cursor = 0;
  matches.forEach(function (match) {
    fragment.appendChild(document.createTextNode(text.slice(cursor, match.start)));
    var link = document.createElement("a");
    link.href = "#"; link.className = "workspace-file-path"; link.setAttribute("role", "button"); link.setAttribute("aria-label", match.path);
    link.textContent = match.path;
    link.addEventListener("click", function (event) {
      event.preventDefault();
      if (workspacePathTargetCurrent(target, agentId, boxId) && typeof openSandboxFile === "function") openWorkspacePath(match.path, agentId, boxId, target);
    });
    fragment.appendChild(link);
    cursor = match.end;
  });
  fragment.appendChild(document.createTextNode(text.slice(cursor)));
  textNode.parentNode.replaceChild(fragment, textNode);
}
`;
