const clipboardPermissions = new Set(["clipboard-read", "clipboard-sanitized-write", "deprecated-sync-clipboard-read"]);

function originOf(url) {
  return URL.canParse(url) ? new URL(url).origin : undefined;
}

function restrictClipboard(session, origin) {
  const allowed = (contents, permission, requester, embedder) =>
    // Electron otherwise grants permissions by default. Only narrow clipboard access here.
    !clipboardPermissions.has(permission) ||
    (originOf(contents?.getURL()) === origin && originOf(requester) === origin &&
      (embedder === undefined || originOf(embedder) === origin));

  session.setPermissionCheckHandler((contents, permission, requestingOrigin, details) =>
    allowed(contents, permission, requestingOrigin, details.embeddingOrigin));
  session.setPermissionRequestHandler((contents, permission, callback, details) =>
    callback(allowed(contents, permission, details.requestingUrl)));
}

module.exports = { restrictClipboard };
