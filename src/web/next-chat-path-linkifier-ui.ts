export const NEXT_CHAT_PATH_LINKIFIER_JS = `
var workspacePathRoots = new Map();
var workspacePathRootRequests = new Map();

function linkifyWorkspacePaths(target, boxId) {
  if (!target || !boxId || typeof openSandboxFile !== "function") return;
  var textNodes = workspacePathTextNodes(target);
  if (textNodes.length === 0 || !textNodes.some(function (textNode) {
    return workspacePathCandidate(textNode.nodeValue || "", workspacePathInInlineCode(textNode));
  })) return;
  workspacePathRoot(boxId).then(function (root) {
    if (!root || target.isConnected === false) return;
    var agent = next.agents[chat.agentId];
    if (!agent || agent.boxId !== boxId) return;
    textNodes.forEach(function (textNode) {
      if (!textNode.parentNode || !workspacePathContains(target, textNode)) return;
      workspacePathReplaceText(textNode, root, boxId);
    });
  }, function () {});
}

function workspacePathRoot(boxId) {
  if (workspacePathRoots.has(boxId)) return Promise.resolve(workspacePathRoots.get(boxId));
  if (workspacePathRootRequests.has(boxId)) return workspacePathRootRequests.get(boxId);
  var request = getJson("/api/files?boxId=" + encodeURIComponent(boxId)).then(function (listing) {
    var root = listing && typeof listing.root === "string" ? listing.root.replace(/\\/+$/, "") : "";
    if (root.length > 1 && root.charAt(0) === "/") workspacePathRoots.set(boxId, root);
    workspacePathRootRequests.delete(boxId);
    return root.length > 1 && root.charAt(0) === "/" ? root : "";
  }, function () {
    workspacePathRootRequests.delete(boxId);
    return "";
  });
  workspacePathRootRequests.set(boxId, request);
  return request;
}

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

function workspacePathReplaceText(textNode, root, boxId) {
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
      var agent = next.agents[chat.agentId];
      if (agent && agent.boxId === boxId && typeof openSandboxFile === "function") openSandboxFile(match.path);
    });
    fragment.appendChild(link);
    cursor = match.end;
  });
  fragment.appendChild(document.createTextNode(text.slice(cursor)));
  textNode.parentNode.replaceChild(fragment, textNode);
}
`;
