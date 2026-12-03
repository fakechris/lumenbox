const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

/** One credential for the child hostd, the shell event stream and the initial UI cookie. */
function desktopAuth(env = process.env) {
  let token = env.AGENTBOX_UI_TOKEN;
  if (token !== undefined && !token.trim()) throw new Error("The configured LumenBox UI token is empty.");
  if (!token) {
    const file = env.LUMENBOX_UI_TOKEN_FILE || path.join(env.AGENTBOX_HOME || path.join(os.homedir(), ".agentbox"), "ui-token");
    if (env.LUMENBOX_UI_TOKEN_FILE || fs.existsSync(file)) {
      try { token = fs.readFileSync(file, "utf8").trim(); }
      catch { throw new Error("The configured LumenBox UI token file cannot be read."); }
      if (!token) throw new Error("The configured LumenBox UI token file is empty.");
    } else {
      // No token yet: make one rather than serve without (INV-1543). Loopback is not isolation:
      // a box reaches this web as host.docker.internal, from 127.0.0.1 on OrbStack, and a shell
      // can claim any Host. Same format and mode as the CLI's (src/box/docker.ts tokenFile).
      token = require("node:crypto").randomBytes(32).toString("hex");
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, `${token}\n`, { mode: 0o600, flag: "wx" });
    }
  }
  if (token && /[\r\n]/.test(token)) throw new Error("The LumenBox UI token must be a single line.");
  const bootstrapUrl = base => token ? `${base}?token=${encodeURIComponent(token)}` : base;
  const reloadUrl = (currentUrl, base) => {
    if (!token) return currentUrl || base;
    try {
      const url = new URL(currentUrl);
      if (url.origin === new URL(base).origin) {
        url.searchParams.set("token", token);
        return url.toString();
      }
    } catch {}
    return bootstrapUrl(base);
  };
  return {
    token,
    headers: token ? { authorization: `Bearer ${token}` } : {},
    bootstrapUrl,
    reloadUrl,
  };
}

/**
 * Keeps the personal desktop window authenticated to its own loopback server even if the
 * 30-day bootstrap cookie expires while the app stays open (manual reload, SSE reconnect,
 * background fetch). Scoped strictly to the personal origin and main window.
 */
function attachPersonalAuth(ses, origin, getToken, getWebContentsId) {
  ses.webRequest.onBeforeSendHeaders({ urls: [`${origin}/*`] }, (details, callback) => {
    const token = getToken();
    const headers = { ...details.requestHeaders };
    const hasAuth = Object.keys(headers).some(k => k.toLowerCase() === "authorization");
    if (token && !hasAuth && details.webContentsId === getWebContentsId()) {
      headers.Authorization = `Bearer ${token}`;
    }
    callback({ requestHeaders: headers });
  });
}

module.exports = { attachPersonalAuth, desktopAuth };
